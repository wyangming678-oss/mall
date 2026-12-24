// 文档V 分销返佣（实名通过 = 自动成为分销员，卖的是后台已有的货）——本地实现，零迁移。
// 模型（2026-11-24「现在开始开发」⇒ 按文档V §10 建议默认冻结）：
//   归因 = 现网已有的 invite_relations（一人一上级、永久、先到先得，V26）；
//   基数 = orders.actual_paid_amount_base（券/VIP 减免已在里面，V27）；
//   时机 = 订单 COMPLETED 且 status_payment=PAID（V29/V36，见下方偏差 1）；
//   台账 = wallet_txns 本身（txn_type='invite_reward' + idem_key='dist:order:<订单id>'，V33 ⇒ 不加表、不加列、不加流水类型）；
//   出金 = 现网提现（v27 withdrawals，V31：门槛不为分销员特调）。
// 三条红线（V34/§6）：只一级不递归（本文件只查 invite_relations 一行）；只在完结后发；一笔订单一个幂等键。
// ⚠ 与文档V 的两处偏差（都比稿面更严，理由随代码走）：
//   1) V36 写「分期结清才 COMPLETED」——现网实际是文档N D1「付首期即发货」，COMPLETED|INSTALLMENT_ACTIVE|DELIVERED
//      是合法组合（order_state.mjs:22）⇒ 本文件要求 status_payment==='PAID' 才发，并在 payments.settleInstallment
//      结清处再调一次；两处同一个幂等键 ⇒ 只发一笔，谁后到谁发。
//   2) 稿面 §3 把 enabled 放进 distribution_rules；实作只认 switches.distribution 一处（V37），避免两处真相。
// ⚠ 上云前置：现网必须先应用 D19（kyc_verifications 不存在 ⇒ distributionEligible 读表失败 ⇒ 一笔佣都不发）。
import { AppError } from "./errors.mjs";
import { adminGuard, writeAudit } from "./permissions.mjs";
import { changeBalance } from "./wallet.mjs";
import { kycState } from "./kyc.mjs";
import { getMergedConfig, saveConfigKeys, validateDistributionRules, withDistributionRuleDefaults } from "./config.mjs";
import { emit } from "./notify.mjs";
import { pageParams, pageResult, vBool, vUuid } from "./validate.mjs";

// 幂等键前缀：一笔订单一笔返佣；扣回键带 refundId（一笔退款对同一原流水只扣一次）
const GRANT_PREFIX = "dist:order:";
const CLAW_PREFIX = "dist:refund:";
// 返佣与扣回都写 invite_reward（正负号区分、reversal_of 指回原行）：钱包流水与后台筛选已经认这个类型
const TXN_TYPE = "invite_reward";
const LEDGER_SCAN = 200;   // 日/月聚合一次扫的流水行数（测试期一人一天不可能上百笔）
const LEDGER_SCAN_ADMIN = 2000; // 后台列表无分页聚合的扫描上限

const num = (v) => {
  const n = Number(v ?? 0);
  return Number.isSafeInteger(n) ? n : 0;
};
// 站内信给人看，按提现那两条的口径显示两位小数（台账与 remark 仍用分）
const moneyText = (units) => (Number(units ?? 0) / 100).toFixed(2);
const grantKey = (orderId) => `${GRANT_PREFIX}${orderId}`;
const isGrantKey = (v) => String(v ?? "").startsWith(GRANT_PREFIX);
const isClawKey = (v) => String(v ?? "").startsWith(CLAW_PREFIX);
const utcDayStartIso = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getDate())).toISOString(); };
const utcMonthStartIso = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString(); };

// V28 的两层夹住：率 → 单笔上下限（日封顶由调用方再夹一次）
function commissionFor(paidBase, rules) {
  const raw = Math.round((num(paidBase) * num(rules.rate_bp)) / 10000);
  return Math.max(num(rules.per_order_min_base), Math.min(raw, num(rules.per_order_max_base)));
}

// 开关 + 参数。switches.distribution 缺键（现网旧行）= 关，与金币/分期同一套 fail-closed 语义。
// 开关关时不读任何 KYC 表：现网 D19 未应用，那张表还不存在。
// base = 站内信里的金额单位（余额本来就是本位币，提现那两条也带币种，不带代码买家看不出是哪种钱）
async function distConfig(supabase) {
  const { config } = await getMergedConfig(supabase);
  return {
    on: config.switches?.distribution === true,
    rules: withDistributionRuleDefaults(config.distribution_rules),
    base: config.currency?.base ?? "USD",
  };
}

// 幂等键找回流水：重复触发时把已有那笔回给调用方（与 coins.txnByIdem 同口径）
async function txnByIdem(supabase, idemKey) {
  const { data } = await supabase.from("wallet_txns").select("id").eq("idem_key", idemKey).maybeSingle();
  return data?.id ?? null;
}

// 该人今日（UTC 自然日）已入账的返佣合计——日封顶用，扣回行不算
async function grantedToday(supabase, userId) {
  const { data, error } = await supabase.from("wallet_txns")
    .select("amount,idem_key,created_at")
    .eq("user_id", userId).eq("txn_type", TXN_TYPE).gte("created_at", utcDayStartIso())
    .order("created_at", { ascending: false }).limit(LEDGER_SCAN);
  if (error) throw new AppError(500, "internal_error");
  return (data ?? []).filter((r) => isGrantKey(r.idem_key) && num(r.amount) > 0)
    .reduce((s, r) => s + num(r.amount), 0);
}

// V25 资格：开关开着 + kyc_verifications 最新行 APPROVED ⇒ 自动是分销员，无需申请。
// preloaded 给已有 cfg 的调用方（买家卡）省一次 site_config 读；发佣侧走自己的 kycState 以便回具体原因。
export async function distributionEligible(supabase, userId, preloaded) {
  const cfg = preloaded ?? await distConfig(supabase);
  if (!cfg.on) return { eligible: false, reason: "switch_off", kyc_status: null, rules: cfg.rules };
  const state = await kycState(supabase, userId);
  return {
    eligible: state.status === "APPROVED",
    reason: state.status === "APPROVED" ? "ok" : "kyc_required",
    kyc_status: state.status,
    rules: cfg.rules,
  };
}

// —— 订单完结 → 直接上级按实付返现金（触发点与 coinOrderReward / inviteOrderCoinReward 并排）——
export async function onOrderCompletedReward(supabase, order) {
  const { on, rules, base } = await distConfig(supabase);
  if (!on) return { granted: false, reason: "switch_off" };
  if (rules.rate_bp <= 0) return { granted: false, reason: "rate_zero" };

  // T2 自动确认传入的行不含全部列 ⇒ 缺什么补读一次（与 invite.payableBase 同口径）
  let row = order;
  if (!row.status_order || !row.status_payment || !Number.isSafeInteger(Number(row.actual_paid_amount_base))) {
    const { data } = await supabase.from("orders")
      .select("id,order_no,user_id,status_order,status_payment,actual_paid_amount_base").eq("id", order.id).maybeSingle();
    if (!data) return { granted: false, reason: "order_missing" };
    row = { ...order, ...data };
  }
  if (row.status_order !== "COMPLETED") return { granted: false, reason: "not_completed" };
  if (row.status_payment !== "PAID") return { granted: false, reason: "not_settled" };
  const paid = num(row.actual_paid_amount_base);
  if (paid <= 0) return { granted: false, reason: "no_amount" };

  // 只查这一行关系，绝不向上递归（V34 红线；bindRelation 已挡自邀，故 inviter!==buyer 恒成立）
  const { data: relation, error: relErr } = await supabase.from("invite_relations")
    .select("id,inviter_id").eq("invitee_id", row.user_id).maybeSingle();
  if (relErr) throw new AppError(500, "internal_error");
  const inviterId = relation?.inviter_id ?? null;
  if (!inviterId) return { granted: false, reason: "no_inviter" };

  // 分销员必须已实名（V25）：未通过 ⇒ 不发佣，返佣卡的引导就落在这一条上
  const kyc = await kycState(supabase, inviterId);
  if (kyc.status !== "APPROVED") return { granted: false, reason: "inviter_not_verified", kyc_status: kyc.status };

  let reward = commissionFor(paid, rules);
  if (reward <= 0) return { granted: false, reason: "zero_reward" };
  const dayUsed = await grantedToday(supabase, inviterId);
  const room = num(rules.daily_max_base) - dayUsed;
  if (room <= 0) return { granted: false, reason: "daily_capped", daily_used: dayUsed, daily_max: num(rules.daily_max_base) };
  let capped = false;
  if (reward > room) { reward = room; capped = true; }

  const idemKey = grantKey(row.id);
  const orderNo = row.order_no ?? row.id;
  const res = await changeBalance(supabase, {
    userId: inviterId, amount: reward, txnType: TXN_TYPE,
    refType: "order", refId: row.id, idemKey,
    remark: `分销返佣 ${orderNo}（实付 ${paid} × ${rules.rate_bp}bp${capped ? "，触达当日上限" : ""}）`,
  });
  if (res.ok) {
    await emit(supabase, {
      userId: inviterId, msgType: "distribution_paid", title: "分销返佣已到账",
      content: `订单 ${orderNo} 已完成，返佣 ${moneyText(reward)} ${base} 已进余额，可在钱包查看并申请提现`,
      refType: "order", refId: row.id,
    });
    return {
      granted: true, reward_base: reward, balance: res.after, txn_id: res.txn_id,
      inviter_id: inviterId, daily_capped: capped,
    };
  }
  if (res.reason === "duplicated") return { granted: false, reason: "duplicated", txn_id: await txnByIdem(supabase, idemKey) };
  return { granted: false, reason: res.reason };
}

// —— 退款 → 按「累计退款额 / 实付额」比例扣回（镜像 coins.clawbackOrderCoins 的现网已定口径）——
// 不看总开关：开关关掉只是「不再产生新返佣」，已发出去的仍按退款收回。
// 余额已被花掉 ⇒ 只收现有余额、差额写进 remark，绝不把余额打成负数。
export async function clawbackCommission(supabase, order, { refundId, refundedBase }) {
  const { base } = await distConfig(supabase);   // 只取币种代码用于文案，开关状态这里刻意不看
  const paid = num(order.actual_paid_amount_base);
  if (paid <= 0 || num(refundedBase) <= 0) return { clawed: false, reason: "no_amount" };
  const { data: src, error } = await supabase.from("wallet_txns")
    .select("id,user_id,amount").eq("idem_key", grantKey(order.id)).maybeSingle();
  if (error) throw new AppError(500, "internal_error");
  if (!src || num(src.amount) <= 0) return { clawed: false, reason: "no_reward" };

  const ratio = Math.min(1, num(refundedBase) / paid);
  const target = Math.round(num(src.amount) * ratio);
  const { data: done } = await supabase.from("wallet_txns").select("amount")
    .eq("ref_type", "order_refund").eq("ref_id", order.id).eq("user_id", src.user_id).eq("reversal_of", src.id);
  const already = (done ?? []).reduce((s, r) => s + Math.abs(num(r.amount)), 0);
  const delta = target - already;
  if (delta <= 0) return { clawed: false, reason: "already", ratio, target, already };

  const { data: user } = await supabase.from("users").select("id,balance").eq("id", src.user_id).maybeSingle();
  const take = Math.min(delta, Math.max(0, num(user?.balance)));
  if (take <= 0) return { clawed: false, reason: "empty", ratio, target, short: delta };
  const orderNo = order.order_no ?? order.id;
  const res = await changeBalance(supabase, {
    userId: src.user_id, amount: -take, txnType: TXN_TYPE,
    refType: "order_refund", refId: order.id,
    idemKey: `${CLAW_PREFIX}${refundId}:${src.id}`,
    remark: `订单 ${orderNo} 退款扣回分销返佣${take < delta ? `（余额不足，少收 ${delta - take}）` : ""}`,
    reversalOf: src.id,
  });
  if (!res.ok) return { clawed: false, reason: res.reason, ratio };
  await emit(supabase, {
    userId: src.user_id, msgType: "distribution_clawback", title: "分销返佣已扣回",
    content: `订单 ${orderNo} 发生退款，按比例扣回 ${moneyText(take)} ${base}${take < delta ? `（余额不足，少收 ${moneyText(delta - take)}）` : ""}`,
    refType: "order", refId: order.id,
  });
  return { clawed: true, ratio, clawback_base: take, short: delta - take, txn_id: res.txn_id };
}

// —— D1 我的分销（买家端 /me/invite 的返佣卡）——
// 只回他自己的数；下级身份只到「哪一单成交、返了多少」，永不下级的姓名/手机/地址（§6 红线 2）。
export async function distributionMine(supabase, principal) {
  const uid = principal.id;
  const cfg = await distConfig(supabase);
  const { on, rules } = cfg;
  // 资格口径与发佣侧同一处（V25）；cfg 预先传入，开关关时 distributionEligible 不碰 kyc_verifications
  const gate = await distributionEligible(supabase, uid, cfg);
  const card = {
    switch_on: on,
    eligible: gate.eligible,
    kyc_status: gate.kyc_status ?? "UNKNOWN",
    rate_bp: on ? num(rules.rate_bp) : 0,
    per_order_max_base: num(rules.per_order_max_base),
    daily_max_base: num(rules.daily_max_base),
    today_granted_base: 0, month_granted_base: 0, total_granted_base: 0,
    total_clawback_base: 0, withdrawn_base: 0, pending_count: 0, pending_estimated_base: 0,
    invited_count: 0, recent: [],
  };
  if (!on) return card;

  const dayFrom = utcDayStartIso();
  const monthFrom = utcMonthStartIso();
  const { data: txns, error } = await supabase.from("wallet_txns")
    .select("id,amount,idem_key,ref_id,remark,created_at")
    .eq("user_id", uid).eq("txn_type", TXN_TYPE)
    .order("created_at", { ascending: false }).limit(LEDGER_SCAN * 2);
  if (error) throw new AppError(500, "internal_error");
  const rows = txns ?? [];
  // 同类型还有 invite_rewards 的余额奖励 ⇒ 一律按 idem_key 前缀认分销这一支，不看文案
  for (const t of rows) {
    const amt = num(t.amount);
    if (isGrantKey(t.idem_key) && amt > 0) {
      card.total_granted_base += amt;
      if (String(t.created_at) >= monthFrom) card.month_granted_base += amt;
      if (String(t.created_at) >= dayFrom) card.today_granted_base += amt;
    } else if (isClawKey(t.idem_key)) {
      card.total_clawback_base += Math.abs(amt);
    }
  }
  card.recent = rows.filter((t) => isGrantKey(t.idem_key)).slice(0, 10)
    .map((t) => ({ id: t.id, amount: num(t.amount), remark: t.remark, created_at: t.created_at }));

  const { data: rels } = await supabase.from("invite_relations").select("invitee_id").eq("inviter_id", uid).limit(500);
  const inviteeIds = (rels ?? []).map((r) => r.invitee_id);
  card.invited_count = inviteeIds.length;
  if (inviteeIds.length) {
    // 待入账 = 下级已付款、还没走完收货的单（含分期未结清）；按率估算，实际到账还要过日封顶
    const { data: open } = await supabase.from("orders")
      .select("id,actual_paid_amount_base").in("user_id", inviteeIds).in("status_order", ["PAID", "SHIPPED"]).limit(100);
    card.pending_count = (open ?? []).length;
    card.pending_estimated_base = (open ?? []).reduce((s, o) => s + commissionFor(o.actual_paid_amount_base, rules), 0);
  }
  const { data: wds } = await supabase.from("withdrawals")
    .select("amount_base").eq("user_id", uid).eq("status", "COMPLETED").limit(LEDGER_SCAN);
  card.withdrawn_base = (wds ?? []).reduce((s, r) => s + num(r.amount_base), 0);
  return card;
}

// —— AN-D1 后台：当前参数 + 总开关现值 + 全站已返总额 ——
export async function adminDistributionRules(supabase, request) {
  await adminGuard(supabase, request, "distribution.manage");
  const { on, rules } = await distConfig(supabase);
  const { data, error } = await supabase.from("wallet_txns")
    .select("user_id,amount,idem_key").eq("txn_type", TXN_TYPE).limit(LEDGER_SCAN_ADMIN);
  if (error) throw new AppError(500, "internal_error");
  const grants = (data ?? []).filter((r) => isGrantKey(r.idem_key) && num(r.amount) > 0);
  return {
    enabled: on,
    rules,
    totals: {
      payouts: grants.length,
      paid_out_base: grants.reduce((s, r) => s + num(r.amount), 0),
      distributors: new Set(grants.map((r) => r.user_id)).size,
      scan_capped: (data ?? []).length >= LEDGER_SCAN_ADMIN,
    },
  };
}

// —— AN-D2 后台保存：率/单笔上下限/日封顶 + 总开关（唯一开关入口，V37）——
// ⚠ site_config 是整键替换语义（config.mjs 的 saveConfigKeys）：switches 以现值打底、只覆盖 distribution，
//   所以后台不必十个开关齐发——刻意比「前端齐发」更稳（历史上漏键把别的开关清回默认踩过两次）。
export async function adminSaveDistributionRules(supabase, request, body) {
  const { actor } = await adminGuard(supabase, request, "distribution.manage");
  const rules = validateDistributionRules({
    rate_bp: body.rate_bp,
    per_order_min_base: body.per_order_min_base,
    per_order_max_base: body.per_order_max_base,
    daily_max_base: body.daily_max_base,
  });
  const enabled = vBool(body.enabled ?? false, "enabled");
  const { config } = await getMergedConfig(supabase);
  await saveConfigKeys(supabase, actor.id,
    { distribution_rules: rules, switches: { ...config.switches, distribution: enabled } },
    { note: "distribution.rules.save" });
  await writeAudit(supabase, {
    adminId: actor.id, action: "distribution.rule.save", targetType: "site_config", targetId: null,
    detail: { enabled, ...rules },
    ip: request.headers.get("x-forwarded-for"),
  });
  return { enabled, rules };
}

// —— AN-D3 后台分销员列表：有返佣流水的人 + 下级数 + 实名态（不建视图、不加列，照 adminInviteOverview 形态）——
export async function adminDistributors(supabase, request, query) {
  await adminGuard(supabase, request, "distribution.manage");
  const { offset, limit } = pageParams(query);
  const { data: txns, error } = await supabase.from("wallet_txns")
    .select("user_id,amount,created_at,idem_key").eq("txn_type", TXN_TYPE)
    .order("created_at", { ascending: false }).limit(LEDGER_SCAN_ADMIN);
  if (error) throw new AppError(500, "internal_error");
  const agg = new Map();
  for (const t of txns ?? []) {
    const amt = num(t.amount);
    let slot = agg.get(t.user_id);
    if (!slot) {
      slot = { distributor_id: t.user_id, orders: 0, granted_base: 0, clawed_base: 0, last_at: t.created_at };
      agg.set(t.user_id, slot);
    }
    if (isGrantKey(t.idem_key) && amt > 0) {
      slot.orders += 1;
      slot.granted_base += amt;
    } else if (isClawKey(t.idem_key)) {
      slot.clawed_base += Math.abs(amt);
    }
    if (String(t.created_at) > String(slot.last_at)) slot.last_at = t.created_at;
  }
  const all = [...agg.values()]
    .filter((r) => r.orders > 0)
    .sort((a, b) => String(b.last_at).localeCompare(String(a.last_at)));
  const page = all.slice(offset, offset + limit);
  const ids = page.map((r) => r.distributor_id);
  const { data: users } = ids.length
    ? await supabase.from("users").select("id,username,nickname,status,balance").in("id", ids) : { data: [] };
  const userById = new Map((users ?? []).map((u) => [u.id, u]));
  const items = [];
  for (const r of page) {
    const u = userById.get(r.distributor_id) ?? {};
    const { data: rels } = await supabase.from("invite_relations").select("invitee_id").eq("inviter_id", r.distributor_id).limit(500);
    // D19 未应用的库（现网）读不到表 ⇒ 列表照出，实名态标 UNKNOWN，不让整页 500
    const kyc = await kycState(supabase, r.distributor_id).catch(() => ({ status: "UNKNOWN" }));
    items.push({
      distributor_id: r.distributor_id,
      username: u.username ?? "—", nickname: u.nickname ?? "", user_status: u.status ?? "unknown",
      balance_base: num(u.balance), invited_count: (rels ?? []).length,
      kyc_status: kyc.status, orders: r.orders,
      granted_base: r.granted_base, clawed_base: r.clawed_base, net_base: r.granted_base - r.clawed_base,
      last_at: r.last_at,
    });
  }
  return { ...pageResult(items, offset, limit), total_distributors: all.length };
}

// —— AN-D4 后台某分销员成交明细：他的分销流水（含扣回行）+ 订单号，只读 ——
export async function adminDistributionOrders(supabase, request, query) {
  await adminGuard(supabase, request, "distribution.manage");
  const { offset, limit } = pageParams(query);
  const distributorId = vUuid(query.distributor_id, "distributor_id");
  const { data, error } = await supabase.from("wallet_txns")
    .select("id,amount,balance_before,balance_after,ref_type,ref_id,reversal_of,remark,idem_key,created_at")
    .eq("user_id", distributorId).eq("txn_type", TXN_TYPE)
    .order("created_at", { ascending: false }).limit(LEDGER_SCAN * 2);
  if (error) throw new AppError(500, "internal_error");
  const rows = (data ?? []).filter((t) => isGrantKey(t.idem_key) || isClawKey(t.idem_key));
  const orderIds = [...new Set(rows.map((t) => t.ref_id).filter(Boolean))];
  const { data: orders } = orderIds.length
    ? await supabase.from("orders").select("id,order_no,status_order,status_payment,actual_paid_amount_base").in("id", orderIds)
    : { data: [] };
  const orderById = new Map((orders ?? []).map((o) => [o.id, o]));
  return pageResult(rows.slice(offset, offset + limit).map((t) => {
    const o = orderById.get(t.ref_id);
    return {
      ...t, kind: isGrantKey(t.idem_key) ? "grant" : "clawback",
      order_no: o?.order_no ?? null,
      order_status: o?.status_order ?? null,
      order_paid_base: num(o?.actual_paid_amount_base),
    };
  }), offset, limit);
}
