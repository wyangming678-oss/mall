// 会员每周券包（文档P 会员权益，零迁移）——每周一 T10 给「当前有效会员」各发一组满减券。
// 幂等复用 user_coupons.idem_key 的 UNIQUE 索引（grant:<模板>:<用户>:<周序号>），
// 周序号 = 本周 UTC 周一的 epoch 周数，单调不重复 ⇒ 同一周重跑只会 duplicated，不会重发；跨年第 53 周也不会撞键。
// 不建表、不加列：会员名单读 user_vips，券模板读 coupon_templates，开关读 site_config 的 vip_weekly 键。
import { adminGuard, writeAudit } from "./permissions.mjs";
import { grantCoupon } from "./coupons.mjs";
import { getMergedConfig, saveConfigKeys } from "./config.mjs";
import { nowIso, vStr } from "./validate.mjs";

const WEEK_MS = 7 * 86400 * 1000;
const iso = (ms) => new Date(ms).toISOString();

// 本周锚点：UTC 周一 00:00:00（与全站 UTC 自然日界一致，见文档B §12）
function mondayOf(nowMs) {
  const day = new Date(nowMs).getUTCDay(); // 0=周日
  const shift = day === 1 ? 0 : (day + 6) % 7;
  const midnight = Math.floor(nowMs / 86400000) * 86400000;
  return midnight - shift * 86400000;
}

// 周序号（发放 seq）：单调递增、每周一 +1，用作 idem_key 的一部分
export function weeklySeq(nowMs = Date.now()) {
  return Math.floor(mondayOf(nowMs) / WEEK_MS);
}

export async function vipWeeklyConfig(supabase) {
  const { config } = await getMergedConfig(supabase);
  return config.vip_weekly ?? { enabled: false, coupon_template_ids: [] };
}

// 有效会员名单：status=active 且未过期（过期行由 T6 惰性降级，这里再加一道 expire_at 条件防止漏网）
// 按用户去重：续费/代开会给同一个人留下多条 active 行，不去重就把同一个人列两次。
// 返回 scanned=原始行数；读满一页即视为可能有人被截断（宁可多报也不静默漏发）。
async function activeMemberIds(supabase, nowMs, limit) {
  const { data, error } = await supabase.from("user_vips")
    .select("user_id").eq("status", "active").gt("expire_at", iso(nowMs))
    .order("user_id", { ascending: true }).limit(limit);
  if (error) return { ids: [], scanned: 0, error: true };
  const rows = data ?? [];
  return { ids: [...new Set(rows.map((r) => r.user_id))], scanned: rows.length, error: false };
}

// —— T10：每周一发券包；非周一直接跳过（cron 每天跑一次，见文档 §tasks）——
export async function taskVipWeeklyPack(supabase, nowMs = Date.now(), { limit = 500 } = {}) {
  const cfg = await vipWeeklyConfig(supabase);
  if (!cfg.enabled) return { skipped: "rule_off", issued: 0 };
  if (new Date(nowMs).getUTCDay() !== 1) return { skipped: "not_monday", issued: 0 };
  const templateIds = (cfg.coupon_template_ids ?? []).filter(Boolean);
  if (!templateIds.length) return { skipped: "no_templates", issued: 0 };

  const readSize = limit + 1;
  const { ids, scanned, error } = await activeMemberIds(supabase, nowMs, readSize);
  if (error) return { skipped: "query_failed", issued: 0 };
  const truncated = scanned >= readSize;
  const members = ids.slice(0, limit);
  const seq = weeklySeq(nowMs);

  const counters = { granted: 0, duplicated: 0, coupon_unavailable: 0, quota_reached: 0, other: 0 };
  for (const userId of members) {
    for (const templateId of templateIds) {
      let res;
      try {
        res = await grantCoupon(supabase, {
          templateId, userId, seq, source: "vip_weekly", sourceRefId: null, nowMs,
        });
      } catch {
        counters.other += 1;
        continue;
      }
      if (res.granted) counters.granted += 1;
      else if (res.duplicated) counters.duplicated += 1;
      else if (counters[res.reason] !== undefined) counters[res.reason] += 1;
      else counters.other += 1;
    }
  }
  return {
    skipped: null, week_seq: seq, week_of: iso(mondayOf(nowMs)).slice(0, 10),
    members: members.length, templates: templateIds.length, truncated, ...counters,
    issued: counters.granted,
  };
}

// —— 后台读（权限点 vip.manage）：当前配置 + 可选券模板列表 ——
export async function adminVipWeekly(supabase, request) {
  await adminGuard(supabase, request, "vip.manage");
  const { config } = await getMergedConfig(supabase);
  const { data, error } = await supabase.from("coupon_templates")
    .select("id,name,coupon_type,threshold_amount_base,discount_amount_base,status,valid_until")
    .eq("status", "on").is("deleted_at", null).order("created_at", { ascending: false }).limit(200);
  if (error) return { config: config.vip_weekly, templates: [], templates_error: true };
  return {
    config: config.vip_weekly,
    templates: (data ?? []).map((t) => ({
      id: t.id, name: t.name, coupon_type: t.coupon_type,
      threshold_amount_base: t.threshold_amount_base, discount_amount_base: t.discount_amount_base,
      valid_until: t.valid_until,
    })),
  };
}

// —— 后台存（整键替换：saveConfigKeys 内部走 validators.vip_weekly，字段必须一次发全）——
export async function adminVipWeeklySave(supabase, request, body) {
  const { actor } = await adminGuard(supabase, request, "vip.manage");
  const ids = Array.isArray(body.coupon_template_ids) ? body.coupon_template_ids.map((v) => vStr(v, "coupon_template_id", { max: 36 })) : [];
  await saveConfigKeys(supabase, actor.id, {
    vip_weekly: { enabled: body.enabled === true, coupon_template_ids: ids },
  });
  await writeAudit(supabase, {
    adminId: actor.id, action: "vip.weekly.save", targetType: "site_config", targetId: "vip_weekly",
    detail: { enabled: body.enabled === true, templates: ids.length },
    ip: request.headers.get("x-forwarded-for"),
  });
  const { config } = await getMergedConfig(supabase);
  return { ...config.vip_weekly, saved_at: nowIso() };
}
