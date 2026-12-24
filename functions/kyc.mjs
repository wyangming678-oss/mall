// 实名认证 KYC（文档U，档A 人工审核）：平台向用户收证件、后台人工肉眼核对。
// 口径（2026-11-24「现在开始开发」⇒ 按文档U §10 建议默认冻结，任一被否决只改本文件常量、不改表结构）：
//   U13=T2 出金合规 + T3 信任徽章；U14=闸门只挂「提现申请」与「分期下单」两处（注册/普通购物绝不挂）；
//   U15=不接任何第三方 KYC/OCR API（本文件无任何出网调用）；U16=审核通过当刻删除证件原图；
//   U17=明文姓名与证件号**永不入库**（只存 masked + 不可逆摘要）；U18=kyc.review 默认只给 super_admin。
// 状态机 UNVERIFIED（无行）→ PENDING → APPROVED / REJECTED，每步 CAS(=PENDING)，与 withdrawals.mjs 同构。
// 证件图的归属绑定（文档U 未定，本文件的实现选择，写死在此免得后人为它加表）：
//   fileUpload 不把上传结果记账（现网无 upload 登记表），故 submit 侧做两道闸：
//   ① 键形必须是 kycdocs/<uuid>.(png|jpg|webp)（uuid 由服务端生成、只在上传响应里回给上传者，猜不出来）；
//      前缀用 6 字节的 kycdocs 而非 kyc：file/upload 的 prefix 校验下限是 4 字符，改它等于动所有上传的共用契约。
//   ② 该键若已被任何一笔 kyc_verifications 引用过 ⇒ 拒绝（挡住「拿别人的键提交」与重放）。
//   真正的读取隔离在 files.mjs 的 assertKycAccess（属主 或 持 kyc.review）。
import { AppError } from "./errors.mjs";
import { adminGuard, writeAudit } from "./permissions.mjs";
import { getMergedConfig } from "./config.mjs";
import { emit } from "./notify.mjs";
import { storageClient, signedUrlForKey } from "./files.mjs";
import { envValue } from "./storage.mjs";
import { nowIso, pageParams, pageResult, vEnum, vStr, vUuid } from "./validate.mjs";

const COLS = "id,user_id,status,doc_type,issuing_country,name_masked,id_number_masked,id_number_hash,"
  + "birth_date,doc_front_key,doc_back_key,review_note,reviewed_by,reviewed_at,expire_at,created_at,updated_at";
const USER_COLS = "id,username,nickname,email,phone,currency_code,balance,status";
const DOC_STATUS_SET = ["PENDING", "APPROVED", "REJECTED"];
const DOC_TYPES = ["passport", "national_id", "driver_license"];
// U3 最小集：姓名用拉丁字母（证件拉丁转写），挡掉换行/控制符与 | = 之类会破坏展示的字符
const LATIN_NAME_RE = /^[A-Za-z][A-Za-z .'-]{1,59}$/;
const ID_NO_RE = /^[A-Za-z0-9]{5,32}$/;
const COUNTRY_RE = /^[A-Za-z][A-Za-z .'-]{1,59}$/;
const BIRTH_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const KYC_KEY_RE = /^kycdocs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$/;
const SUBMIT_LIMIT_DEFAULT = 5;      // U6：累计提交上限（含被拒），到顶只能走客服
const RETAIN_DAYS_DEFAULT = 7;       // U7：REJECTED 原图自动删期限
const RETAIN_DAYS_MAX = 90;
const NOTE_MAX = 200;               // 驳回原因 2–200 字
// U8 查重摘要的站点盐：没配就用固定字面量——查重是便利性功能不是安全边界，
// 宁可默认能跑，也不要因为漏配环境变量而让证件号完全无法比对（换盐 ⇒ 旧摘要对不上，属可接受退化）。
const SALT_FALLBACK = "mall-kyc-v1";

const sha256Hex = async (text) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const kycSalt = () => String(envValue("MALL_KYC_SALT") ?? "").trim() || SALT_FALLBACK;

// —— 脱敏（U17）：这是全链路唯一能出图的形态，明文只在本函数栈里活到 return 之前 ——
function maskName(raw) {
  const s = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (s.length <= 2) return `${s.slice(0, 1)}***`;
  return `${s.slice(0, 1)}***${s.slice(-1)}`;
}
function maskIdNumber(raw) {
  const s = String(raw ?? "").trim();
  if (s.length <= 4) return "••••";
  return `${s.slice(0, 2)}${"•".repeat(Math.min(Math.max(s.length - 4, 6), 10))}${s.slice(-2)}`;
}
const normalizeIdNumber = (raw) => String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// 站点当前实名态：UNVERIFIED / PENDING / APPROVED / REJECTED。两处闸门与买家状态卡共用这一个读法。
export async function kycState(supabase, userId) {
  const { data, error } = await supabase.from("kyc_verifications").select("id,status,created_at")
    .eq("user_id", userId).is("deleted_at", null).order("created_at", { ascending: false }).limit(1);
  if (error) throw new AppError(500, "internal_error");
  const row = data?.[0] ?? null;
  return { status: row?.status ?? "UNVERIFIED", id: row?.id ?? null, submitted_at: row?.created_at ?? null };
}

// 闸门（U14）：switches.kyc 开着且此人未 APPROVED ⇒ 409 kyc_required。
// 刻意只在两处调用（withdrawApply / 分期下单），其余一律不拦；开关一关两处同时松开，可秒回退。
export async function assertKycApproved(supabase, userId, cfg) {
  if (!cfg.switches?.kyc) return;
  const state = await kycState(supabase, userId);
  if (state.status === "APPROVED") return;
  throw new AppError(409, "kyc_required", "该操作需先完成实名认证", { kyc_status: state.status });
}

// 买家端视图：永不带出 doc_*_key 与 hash（图只在后台详情现取现看）
const publicView = (row) => row && ({
  id: row.id,
  status: row.status,
  doc_type: row.doc_type,
  issuing_country: row.issuing_country,
  name_masked: row.name_masked,
  id_number_masked: row.id_number_masked,
  birth_date: row.birth_date,
  has_docs: Boolean(row.doc_front_key || row.doc_back_key),
  review_note: row.review_note,
  reviewed_at: row.reviewed_at,
  created_at: row.created_at,
});

// 上传登记缺失的兜底：键形 + 未被别人/别的单占用。
async function assertFreshKey(supabase, key, field) {
  if (!KYC_KEY_RE.test(String(key ?? ""))) {
    throw new AppError(400, "kyc_doc_invalid", "证件照片地址无效，请重新上传", { field });
  }
  const { data: used, error } = await supabase.from("kyc_verifications").select("id")
    .or(`doc_front_key.eq.${key},doc_back_key.eq.${key}`).limit(1);
  if (error) throw new AppError(500, "internal_error");
  if (used?.length) throw new AppError(400, "kyc_doc_invalid", "证件照片已被使用，请重新上传", { field });
}

// 通过即删图（U16）：删 R2 对象 + 列置 null。删失败**不翻回审核态**——
// 人已经核过了，图留着只是多一份暴露面，故记审计 + 告警由后台补删，绝不把已通过的买家挡在门外。
async function destroyDocs(supabase, keys) {
  const list = keys.filter(Boolean);
  if (!list.length) return { removed: [], failed: [] };
  const removed = [];
  const failed = [];
  try {
    const storage = await storageClient();
    await storage.remove(list);
    removed.push(...list);
  } catch (cause) {
    failed.push(...list);
    console.warn("kyc_doc_remove_failed", { keys: list, cause: cause?.message ?? String(cause) });
  }
  return { removed, failed };
}

// —— KY1 提交（买家 auth:user；图先走 file/upload 的 kycdocs/ 前缀拿 key）——
export async function kycSubmit(supabase, principal, body) {
  const { config } = await getMergedConfig(supabase);
  if (!config.switches?.kyc) throw new AppError(409, "kyc_disabled", "实名认证未开启", null);
  const cfg = config.kyc ?? {};
  const submitLimit = Number(cfg.submit_limit) || SUBMIT_LIMIT_DEFAULT;

  const docType = vEnum(body.doc_type, "doc_type", DOC_TYPES);
  const realName = vStr(body.real_name, "real_name", { min: 2, max: 60, pattern: LATIN_NAME_RE });
  const idNumber = vStr(body.id_number, "id_number", { min: 5, max: 32, pattern: ID_NO_RE });
  const country = vStr(body.issuing_country, "issuing_country", { min: 2, max: 60, pattern: COUNTRY_RE });
  const birthDate = vStr(body.birth_date, "birth_date", { max: 10, pattern: BIRTH_RE, optional: true });
  const frontKey = vStr(body.doc_front_key, "doc_front_key", { min: 8, max: 80 });
  const backKey = vStr(body.doc_back_key, "doc_back_key", { min: 8, max: 80, optional: true });
  if (backKey && backKey === frontKey) {
    throw new AppError(400, "kyc_doc_invalid", "正反面不能是同一张图", { field: "doc_back_key" });
  }
  await assertFreshKey(supabase, frontKey, "doc_front_key");
  if (backKey) await assertFreshKey(supabase, backKey, "doc_back_key");

  // 同时仅一笔 PENDING（U5，应用层前置查：平台不给业务标识符建 UNIQUE）
  const { data: pending, error: eP } = await supabase.from("kyc_verifications").select("id")
    .eq("user_id", principal.id).eq("status", "PENDING").is("deleted_at", null).limit(1);
  if (eP) throw new AppError(500, "internal_error");
  if (pending?.length) throw new AppError(409, "kyc_pending_exists", "已有实名申请在审核中，请耐心等待", null);

  // 累计提交上限（U6）：APPROVED 不该占额度（已通过还提交 = 换证件，允许但先挡掉重复通过）
  const { data: mine, error: eM } = await supabase.from("kyc_verifications").select("id,status")
    .eq("user_id", principal.id).is("deleted_at", null);
  if (eM) throw new AppError(500, "internal_error");
  const rows = mine ?? [];
  if (rows.some((r) => r.status === "APPROVED")) {
    throw new AppError(409, "kyc_already_approved", "你已完成实名认证，如需变更证件请联系客服", null);
  }
  if (rows.length >= submitLimit) {
    throw new AppError(429, "kyc_submit_limit", "提交次数已达上限，请联系客服处理", { limit: submitLimit });
  }

  const now = nowIso();
  const id = crypto.randomUUID();
  const { error } = await supabase.from("kyc_verifications").insert({
    id,
    user_id: principal.id,
    status: "PENDING",
    doc_type: docType,
    issuing_country: country,
    name_masked: maskName(realName),
    id_number_masked: maskIdNumber(idNumber),
    id_number_hash: await sha256Hex(`${normalizeIdNumber(idNumber)}|${kycSalt()}`),
    birth_date: birthDate ?? null,
    doc_front_key: frontKey,
    doc_back_key: backKey ?? null,
    created_at: now,
    updated_at: now,
  });
  if (error) {
    // 建单失败 ⇒ 把刚塞进去的图删掉，不留孤儿对象（此时图还没被任何行引用，删了不影响别人）
    await destroyDocs(supabase, [frontKey, backKey ?? null]);
    throw new AppError(500, "internal_error");
  }
  return { id, status: "PENDING", submitted_at: now, attempts_left: Math.max(submitLimit - rows.length - 1, 0) };
}

// —— KY2 我的实名状态（只回脱敏字段，永不回证件号/图键）——
export async function kycMine(supabase, principal) {
  const { config } = await getMergedConfig(supabase);
  const cfg = config.kyc ?? {};
  const submitLimit = Number(cfg.submit_limit) || SUBMIT_LIMIT_DEFAULT;
  // 开关关着就绝不查表：现网 D19 未应用前 kyc_verifications 不存在，查一次是一记 500。
  // 「我的」页只在 switches.kyc=true 时才会打这个端点，这里再兜一层给深链直达的情况。
  if (!config.switches?.kyc) {
    return { enabled: false, status: "UNVERIFIED", latest: null, attempts_used: 0, attempts_limit: submitLimit };
  }
  const { data, error } = await supabase.from("kyc_verifications").select(COLS)
    .eq("user_id", principal.id).is("deleted_at", null).order("created_at", { ascending: false }).limit(1);
  if (error) throw new AppError(500, "internal_error");
  const row = data?.[0] ?? null;
  const { count } = await supabase.from("kyc_verifications").select("id", { count: "exact", head: true })
    .eq("user_id", principal.id).is("deleted_at", null);
  return {
    enabled: true,
    status: row?.status ?? "UNVERIFIED",
    latest: publicView(row),
    attempts_used: Number(count ?? 0),
    attempts_limit: submitLimit,
  };
}

// —— KY3 买家撤销 PENDING：软删本行（不记成 REJECTED——那会白占一次额度、还让人背一个被拒状态）——
export async function kycCancel(supabase, principal, body) {
  const id = vUuid(body.id, "id");
  const now = nowIso();
  const { data: flipped } = await supabase.from("kyc_verifications")
    .update({ deleted_at: now, updated_at: now }).eq("id", id).eq("user_id", principal.id)
    .eq("status", "PENDING").is("deleted_at", null).select("id,doc_front_key,doc_back_key");
  if (!flipped?.length) {
    const { data: exist } = await supabase.from("kyc_verifications").select("status").eq("id", id)
      .eq("user_id", principal.id).maybeSingle();
    if (!exist) throw new AppError(404, "not_found", "实名申请不存在");
    throw new AppError(409, "kyc_state_conflict", "该申请已不可撤销", { status: exist.status });
  }
  const row = flipped[0];
  await destroyDocs(supabase, [row.doc_front_key, row.doc_back_key]);
  return { id, status: "UNVERIFIED" };
}

// —— AN-KY1 后台队列（kyc.review）——
export async function adminKycList(supabase, request, query) {
  await adminGuard(supabase, request, "kyc.review");
  const { offset, limit } = pageParams(query);
  let q = supabase.from("kyc_verifications").select(COLS).is("deleted_at", null)
    .order("created_at", { ascending: false }).range(offset, offset + limit);
  if (DOC_STATUS_SET.includes(query?.status)) q = q.eq("status", query.status);
  const { data, error } = await q;
  if (error) throw new AppError(500, "internal_error");
  const rows = data ?? [];
  const userIds = [...new Set(rows.map((r) => r.user_id))];
  const { data: users } = userIds.length
    ? await supabase.from("users").select(USER_COLS).in("id", userIds)
    : { data: [] };
  const byId = Object.fromEntries((users ?? []).map((u) => [u.id, u]));
  // 跨账号复用同一证件：列表先标出来，审核人自己判（U8；判定真伪是人，不是本代码）
  const dupHashes = new Set();
  const byHash = {};
  for (const r of rows) {
    if (!r.id_number_hash) continue;
    (byHash[r.id_number_hash] ??= new Set()).add(r.user_id);
  }
  for (const [hash, set] of Object.entries(byHash)) if (set.size > 1) dupHashes.add(hash);
  return pageResult(rows.map((r) => ({
    ...publicView(r),
    user: byId[r.user_id] ?? null,
    duplicate_id: dupHashes.has(r.id_number_hash),
  })), offset, limit);
}

// —— AN-KY2 后台单笔详情：证件图现取现看（私有签名），其余字段仍只有 masked ——
export async function adminKycDetail(supabase, request, query) {
  const { actor } = await adminGuard(supabase, request, "kyc.review");
  const id = vUuid(query.id, "id");
  const { data: row, error } = await supabase.from("kyc_verifications").select(COLS).eq("id", id)
    .is("deleted_at", null).maybeSingle();
  if (error) throw new AppError(500, "internal_error");
  if (!row) throw new AppError(404, "not_found", "实名申请不存在");
  const { data: user } = await supabase.from("users").select(USER_COLS).eq("id", row.user_id).maybeSingle();
  const keys = [row.doc_front_key, row.doc_back_key].filter(Boolean);
  // 已 adminGuard(kyc.review) 把关，这里只取私有签名（files.mjs 的 assertKycAccess 再兜一道属主/权限）
  const urls = {};
  for (const key of keys) urls[key] = await signedUrlForKey(key);
  // 同一证件号被哪些账号用过（只出 masked + 账号名，绝不出证件号）
  const { data: dupRows } = row.id_number_hash
    ? await supabase.from("kyc_verifications").select("id,user_id,status,created_at")
      .eq("id_number_hash", row.id_number_hash).neq("id", id).is("deleted_at", null).limit(10)
    : { data: [] };
  const dupUserIds = [...new Set((dupRows ?? []).map((r) => r.user_id))];
  const { data: dupUsers } = dupUserIds.length
    ? await supabase.from("users").select("id,username,nickname").in("id", dupUserIds)
    : { data: [] };
  const dupById = Object.fromEntries((dupUsers ?? []).map((u) => [u.id, u]));
  await writeAudit(supabase, {
    adminId: actor.id, action: "kyc.view", targetType: "kyc", targetId: id,
    detail: { user_id: row.user_id, docs: keys.length },
  });
  return {
    ...publicView(row),
    user: user ?? null,
    doc_urls: keys.map((k) => ({ key: k, url: urls[k] ?? null })),
    duplicates: (dupRows ?? []).map((r) => ({
      id: r.id, status: r.status, created_at: r.created_at, user: dupById[r.user_id] ?? null,
    })),
  };
}

// —— AN-KY3 通过（⚠ highRisk；通过当刻删图 U16）——
// 键必须在 CAS 之前读：update(...).select() 回的是**更新后**的行，而这次更新正好把两列置成 null，
// 若照抄 cancel 的写法拿返回值取键，删图会静默拿到 [null,null]——U16 的承诺当场落空、且无人报错。
// CAS 仍然是唯一的赢家通道：只有把 PENDING 翻成 APPROVED 的那一次才会走到删除。
export async function adminKycApprove(supabase, request, body) {
  const { actor } = await adminGuard(supabase, request, "kyc.review");
  const id = vUuid(body.id, "id");
  const note = vStr(body.review_note, "review_note", { min: 2, max: NOTE_MAX, optional: true });
  const { data: target, error: eT } = await supabase.from("kyc_verifications")
    .select("id,user_id,doc_front_key,doc_back_key").eq("id", id).is("deleted_at", null).maybeSingle();
  if (eT) throw new AppError(500, "internal_error");
  if (!target) throw new AppError(404, "not_found", "实名申请不存在");
  const now = nowIso();
  const { data: flipped, error } = await supabase.from("kyc_verifications")
    .update({
      status: "APPROVED", review_note: note, doc_front_key: null, doc_back_key: null,
      expire_at: null, reviewed_by: actor.id, reviewed_at: now, updated_at: now,
    })
    .eq("id", id).eq("status", "PENDING").is("deleted_at", null).select("id");
  if (error) throw new AppError(500, "internal_error");
  if (!flipped?.length) {
    const { data: exist } = await supabase.from("kyc_verifications").select("status").eq("id", id).maybeSingle();
    if (!exist) throw new AppError(404, "not_found", "实名申请不存在");
    throw new AppError(409, "kyc_state_conflict", "该申请已处理", { status: exist.status });
  }
  const del = await destroyDocs(supabase, [target.doc_front_key, target.doc_back_key]);
  await emit(supabase, {
    userId: target.user_id, msgType: "kyc_approved", title: "实名认证已通过",
    content: "实名认证已通过，证件照片已按承诺删除。如需查看状态请到「我的 → 实名认证」。",
    refType: "kyc", refId: id,
  });
  await writeAudit(supabase, {
    adminId: actor.id, action: "kyc.approve", targetType: "kyc", targetId: id,
    detail: { user_id: target.user_id, docs_removed: del.removed, docs_failed: del.failed },
  });
  return { id, status: "APPROVED", docs_removed: del.removed.length, docs_remove_failed: del.failed.length };
}

// —— AN-KY4 驳回（⚠ highRisk；原因必填 2–200 字；原图按保留期留下备查 U7）——
export async function adminKycReject(supabase, request, body) {
  const { actor } = await adminGuard(supabase, request, "kyc.review");
  const id = vUuid(body.id, "id");
  const reason = vStr(body.review_note, "review_note", { min: 2, max: NOTE_MAX });
  const { config } = await getMergedConfig(supabase);
  const retainDays = Math.min(Number(config.kyc?.reject_retain_days) || RETAIN_DAYS_DEFAULT, RETAIN_DAYS_MAX);
  const now = nowIso();
  const expireAt = new Date(Date.now() + retainDays * 86400000).toISOString();
  const { data: flipped, error } = await supabase.from("kyc_verifications")
    .update({ status: "REJECTED", review_note: reason, expire_at: expireAt, reviewed_by: actor.id, reviewed_at: now, updated_at: now })
    .eq("id", id).eq("status", "PENDING").is("deleted_at", null).select("id,user_id,review_note");
  if (error) throw new AppError(500, "internal_error");
  if (!flipped?.length) {
    const { data: exist } = await supabase.from("kyc_verifications").select("status").eq("id", id).maybeSingle();
    if (!exist) throw new AppError(404, "not_found", "实名申请不存在");
    throw new AppError(409, "kyc_state_conflict", "该申请已处理", { status: exist.status });
  }
  const row = flipped[0];
  await emit(supabase, {
    userId: row.user_id, msgType: "kyc_rejected", title: "实名认证未通过",
    content: `实名认证未通过：${reason}。可重新提交（在「我的 → 实名认证」里查看）。`,
    refType: "kyc", refId: id,
  });
  await writeAudit(supabase, {
    adminId: actor.id, action: "kyc.reject", targetType: "kyc", targetId: id,
    detail: { user_id: row.user_id, reason },
  });
  return { id, status: "REJECTED", expire_at: expireAt };
}
