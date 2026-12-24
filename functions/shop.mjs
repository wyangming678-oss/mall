// 店铺代发货市场（shop-plan V2）——Phase A：admin 后台代管地基 + 纯函数（星级/成本折扣）。
// 经济模型是「差价」不是「返佣」：零售价 price_base 平台固定；采购成本价 cost_base（admin 设在 product_skus）；
//   星级折扣 cost_discount_bp ⇒ effective_cost = round(cost_base × (10000 − discount)/10000)；margin = price − effective_cost。
//   星级越高折扣越大、进货越便宜、差价利润越高（DS5）。营业额定「上限星」，信誉分定「封顶星」，effective=min(两者)，star_override 后台可锁（DS7）。
// ⚠ Phase A 只实现 admin 侧 + 纯函数；payShopPurchase/settleShopOrder/scanShopSla 依赖 order_items.shop_id（Phase B 才 ALTER），
//   故推迟到 B，避免引用不存在列的死代码。
// ⚠ 采购成本价默认 DS4 方案甲（product_skus.cost_base）；若改方案乙（side 表 sku_costs）需同步改本文件读法。
// 红线：switches.shops 关时买家侧整链路 no-op（B 起）；admin CRUD 不受开关限（要先建店填规则才能开）；手动调信誉/星级/状态一律写 audit_logs。
import { AppError } from "./errors.mjs";
import { adminGuard, writeAudit } from "./permissions.mjs";
import { kycState } from "./kyc.mjs";
import { getMergedConfig, saveConfigKeys, validateShopRules, withShopRuleDefaults } from "./config.mjs";
import { pageParams, pageResult, vBool, vEnum, vInt, vStr, vUuid, nowIso } from "./validate.mjs";

const SHOPS_COLS = "id,owner_user_id,shop_code,name,avatar,bio,status,sales_volume_base,reputation_score,star_override,balance_base,created_at,updated_at";
const SHOP_PRODUCT_COLS = "id,shop_id,product_id,sku_id,stock,status,created_at,updated_at";
const USER_COLS = "id,username,nickname,status";
const SHOP_STATUS = ["active", "suspended", "closed"];
const PRODUCT_STATUS = ["on", "off"];
const SHOP_CODE_RE = /^[A-Za-z0-9_-]{2,40}$/;
const MAX_PRODUCTS = 200;   // 单次全量覆盖选品的条目上限

const num = (v) => {
  const n = Number(v ?? 0);
  return Number.isSafeInteger(n) ? n : 0;
};

// —— 纯函数：星级（DS6 门槛 + DS7 信誉封顶 + star_override 锁定）——
// star_auto：营业额落到最高一档门槛；star_cap：信誉低于阈值时封顶（<cap_star_below→3★、<cap_star_below2→2★，硬编码 3/2 见 DS7）；
// effective = star_override ?? min(star_auto, star_cap)。override 存在时不受信誉封顶（后台手动锁星优先）。
export function starOf(shop, rules) {
  const tiers = [...(rules?.tiers ?? [])].sort((a, b) => num(a.min_sales_base) - num(b.min_sales_base));
  const sales = num(shop?.sales_volume_base);
  let starAuto = 1;
  for (const t of tiers) if (sales >= num(t.min_sales_base)) starAuto = num(t.star) || starAuto;
  starAuto = Math.max(1, Math.min(5, starAuto));

  const rep = num(shop?.reputation_score);
  const r = rules?.reputation ?? {};
  let starCap = 5;
  if (rep < num(r.cap_star_below)) starCap = Math.min(starCap, 3);
  if (rep < num(r.cap_star_below2)) starCap = Math.min(starCap, 2);

  const rawOverride = shop?.star_override;
  const override = rawOverride != null && Number.isSafeInteger(Number(rawOverride))
    ? Math.max(1, Math.min(5, Number(rawOverride))) : null;
  const star = override ?? Math.min(starAuto, starCap);
  return { star, star_auto: starAuto, star_cap: starCap, star_override: override, capped: override == null && starCap < starAuto };
}

// —— 纯函数：某星级的实际采购成本（DS5 差价模型核心）——cost_base 未设（null）⇒ 该 SKU 不可代发，返回 null。
export function effectiveCost(costBase, star, rules) {
  if (costBase == null) return null;
  const tiers = rules?.tiers ?? [];
  const tier = tiers.find((t) => num(t.star) === num(star)) ?? tiers[num(star) - 1] ?? null;
  const discount = num(tier?.cost_discount_bp);
  return Math.round(num(costBase) * (10000 - discount) / 10000);
}

// 开关 + 规则。switches.shops 缺键（现网旧行）= 关，与 distribution/金币同一套 fail-closed 语义。
async function shopConfig(supabase) {
  const { config } = await getMergedConfig(supabase);
  return {
    on: config.switches?.shops === true,
    rules: withShopRuleDefaults(config.shop_rules),
    base: config.currency?.base ?? "USD",
  };
}

// 店铺对外视图（附带算好的星级明细，前端不必再算）
function shopView(shop, rules) {
  const s = starOf(shop, rules);
  return {
    id: shop.id, owner_user_id: shop.owner_user_id, shop_code: shop.shop_code,
    name: shop.name, avatar: shop.avatar ?? null, bio: shop.bio ?? null, status: shop.status,
    sales_volume_base: num(shop.sales_volume_base), reputation_score: num(shop.reputation_score),
    balance_base: num(shop.balance_base),
    star: s.star, star_auto: s.star_auto, star_cap: s.star_cap, star_override: s.star_override, star_capped: s.capped,
    created_at: shop.created_at, updated_at: shop.updated_at,
  };
}

// —— AN-S1 后台店铺列表（照 adminKycList 形态：range 取 limit+1 行判 has_more）——
export async function adminShops(supabase, request, query) {
  await adminGuard(supabase, request, "shop.manage");
  const { rules } = await shopConfig(supabase);
  const { offset, limit } = pageParams(query);
  let q = supabase.from("shops").select(SHOPS_COLS).order("created_at", { ascending: false }).range(offset, offset + limit);
  if (SHOP_STATUS.includes(query?.status)) q = q.eq("status", query.status);
  const { data, error } = await q;
  if (error) throw new AppError(500, "internal_error");
  const rows = data ?? [];
  const ownerIds = [...new Set(rows.map((r) => r.owner_user_id))];
  const { data: users } = ownerIds.length
    ? await supabase.from("users").select(USER_COLS).in("id", ownerIds) : { data: [] };
  const userById = new Map((users ?? []).map((u) => [u.id, u]));
  const shopIds = rows.map((r) => r.id);
  const { data: prods } = shopIds.length
    ? await supabase.from("shop_products").select("shop_id").in("shop_id", shopIds) : { data: [] };
  const countByShop = new Map();
  for (const p of prods ?? []) countByShop.set(p.shop_id, (countByShop.get(p.shop_id) ?? 0) + 1);
  const items = rows.map((r) => ({
    ...shopView(r, rules),
    owner: userById.get(r.owner_user_id) ?? null,
    product_count: countByShop.get(r.id) ?? 0,
  }));
  return pageResult(items, offset, limit);
}

// —— AN-S2 后台单店详情：店铺 + 店主 + 选品（含成本/差价）+ 后台操作留痕 ——
// 结算/信誉台账要等 Phase B 才有真实流水；A 阶段的「台账」= audit_logs 里对该店的手动操作历史。
export async function adminShopDetail(supabase, request, query) {
  await adminGuard(supabase, request, "shop.manage");
  const { rules } = await shopConfig(supabase);
  const id = vUuid(query.id ?? query.shop_id, "id");
  const { data: shop, error } = await supabase.from("shops").select(SHOPS_COLS).eq("id", id).maybeSingle();
  if (error) throw new AppError(500, "internal_error");
  if (!shop) throw new AppError(404, "not_found", "店铺不存在");
  const { data: owner } = await supabase.from("users").select(USER_COLS).eq("id", shop.owner_user_id).maybeSingle();
  const view = shopView(shop, rules);

  const { data: spRows } = await supabase.from("shop_products").select(SHOP_PRODUCT_COLS)
    .eq("shop_id", id).order("created_at", { ascending: false });
  const productIds = [...new Set((spRows ?? []).map((r) => r.product_id))];
  const { data: products } = productIds.length
    ? await supabase.from("products").select("id,title,status").in("id", productIds) : { data: [] };
  const productById = new Map((products ?? []).map((p) => [p.id, p]));
  // cost_base 读自 product_skus（DS4 甲）；ALTER 未跑时该列不存在会 500——正好暴露「DDL 没跑」，不静默吞。
  const { data: skus, error: skuErr } = productIds.length
    ? await supabase.from("product_skus").select("id,product_id,spec_name,price_base,cost_base,status").in("product_id", productIds)
    : { data: [], error: null };
  if (skuErr) throw new AppError(500, "internal_error");
  const skuById = new Map((skus ?? []).map((s) => [s.id, s]));
  const skusByProduct = new Map();
  for (const s of skus ?? []) {
    if (!skusByProduct.has(s.product_id)) skusByProduct.set(s.product_id, []);
    skusByProduct.get(s.product_id).push(s);
  }
  const productsView = (spRows ?? []).map((r) => {
    const sku = r.sku_id ? skuById.get(r.sku_id) ?? null : (skusByProduct.get(r.product_id) ?? [])[0] ?? null;
    const priceBase = sku ? num(sku.price_base) : null;
    const costBase = sku && sku.cost_base != null ? num(sku.cost_base) : null;
    const effCost = effectiveCost(costBase, view.star, rules);
    const p = productById.get(r.product_id) ?? null;
    return {
      id: r.id, product_id: r.product_id, sku_id: r.sku_id ?? null,
      stock: num(r.stock), status: r.status,
      product_title: p?.title ?? null, product_status: p?.status ?? null,
      sku_spec: sku?.spec_name ?? null,
      price_base: priceBase, cost_base: costBase, effective_cost: effCost,
      margin_base: priceBase != null && effCost != null ? priceBase - effCost : null,
    };
  });

  const { data: audit } = await supabase.from("audit_logs")
    .select("id,action,detail,admin_id,created_at").eq("target_type", "shop").eq("target_id", id)
    .order("created_at", { ascending: false }).limit(20);
  return { shop: view, owner: owner ?? null, products: productsView, audit: audit ?? [] };
}

// —— AN-S3 后台保存店铺（⚠ highRisk）：带 shop_id=改既有；带 owner_user_id=授予卖家+开店 ——
export async function adminSaveShop(supabase, request, body) {
  const { actor } = await adminGuard(supabase, request, "shop.manage");
  const { rules } = await shopConfig(supabase);
  const now = nowIso();

  if (body.shop_id) {
    const id = vUuid(body.shop_id, "shop_id");
    const { data: existing, error } = await supabase.from("shops").select(SHOPS_COLS).eq("id", id).maybeSingle();
    if (error) throw new AppError(500, "internal_error");
    if (!existing) throw new AppError(404, "not_found", "店铺不存在");
    const patch = { updated_at: now };
    if (body.name !== undefined) patch.name = vStr(body.name, "name", { min: 1, max: 60 });
    if (body.avatar !== undefined) patch.avatar = vStr(body.avatar, "avatar", { max: 300, optional: true });
    if (body.bio !== undefined) patch.bio = vStr(body.bio, "bio", { max: 500, optional: true });
    if (body.status !== undefined) patch.status = vEnum(body.status, "status", SHOP_STATUS);
    if (body.shop_code !== undefined) {
      const code = vStr(body.shop_code, "shop_code", { min: 2, max: 40, pattern: SHOP_CODE_RE });
      if (code !== existing.shop_code) {
        const { data: dup } = await supabase.from("shops").select("id").eq("shop_code", code).maybeSingle();
        if (dup) throw new AppError(409, "shop_code_taken", "店铺ID已被占用", { shop_code: code });
      }
      patch.shop_code = code;
    }
    if (body.star_override !== undefined) {
      patch.star_override = body.star_override === null ? null : vInt(body.star_override, "star_override", { min: 1, max: 5 });
    }
    if (body.reputation_score !== undefined) {
      const max = num(rules.reputation?.max) || 100;
      patch.reputation_score = vInt(body.reputation_score, "reputation_score", { min: 0, max });
    }
    // update().select() 回的是受影响行数组（与 kyc.mjs 同口径），取第 0 行
    const { data: updated, error: uErr } = await supabase.from("shops").update(patch).eq("id", id).select(SHOPS_COLS);
    if (uErr) throw new AppError(500, "internal_error");
    const row = updated?.[0] ?? null;
    if (!row) throw new AppError(404, "not_found", "店铺不存在");
    await writeAudit(supabase, {
      adminId: actor.id, action: "shop.save", targetType: "shop", targetId: id,
      detail: { fields: Object.keys(patch).filter((k) => k !== "updated_at"), reason: body.reason ?? null },
      ip: request.headers.get("x-forwarded-for"),
    });
    return { shop: shopView(row, rules) };
  }

  // 授予卖家 + 开店（新建）
  const ownerId = vUuid(body.owner_user_id, "owner_user_id");
  const { data: user, error: userErr } = await supabase.from("users").select(USER_COLS).eq("id", ownerId).maybeSingle();
  if (userErr) throw new AppError(500, "internal_error");
  if (!user) throw new AppError(404, "not_found", "用户不存在");
  // DS2：只有 KYC 通过的用户能被开店（U15「只后台人审」裁定不变）
  const kyc = await kycState(supabase, ownerId);
  if (kyc.status !== "APPROVED") {
    throw new AppError(409, "kyc_required", "该用户尚未通过实名认证，不能开店", { kyc_status: kyc.status });
  }
  const { data: hasShop } = await supabase.from("shops").select("id").eq("owner_user_id", ownerId).maybeSingle();
  if (hasShop) throw new AppError(409, "shop_exists", "该用户已有店铺", { shop_id: hasShop.id });
  const shopCode = vStr(body.shop_code, "shop_code", { min: 2, max: 40, pattern: SHOP_CODE_RE });
  const { data: dupCode } = await supabase.from("shops").select("id").eq("shop_code", shopCode).maybeSingle();
  if (dupCode) throw new AppError(409, "shop_code_taken", "店铺ID已被占用", { shop_code: shopCode });

  const id = crypto.randomUUID();
  const row = {
    id, owner_user_id: ownerId, shop_code: shopCode,
    name: vStr(body.name, "name", { min: 1, max: 60 }),
    avatar: vStr(body.avatar, "avatar", { max: 300, optional: true }),
    bio: vStr(body.bio, "bio", { max: 500, optional: true }),
    status: vEnum(body.status ?? "active", "status", SHOP_STATUS),
    sales_volume_base: 0,
    reputation_score: num(rules.reputation?.base) || 100,
    star_override: null, balance_base: 0, created_at: now, updated_at: now,
  };
  const { error: insErr } = await supabase.from("shops").insert(row);
  if (insErr) throw new AppError(500, "internal_error");
  await writeAudit(supabase, {
    adminId: actor.id, action: "shop.grant", targetType: "shop", targetId: id,
    detail: { owner_user_id: ownerId, shop_code: shopCode, name: row.name },
    ip: request.headers.get("x-forwarded-for"),
  });
  return { shop: shopView(row, rules) };
}

// —— AN-S4 后台代该店铺设选品 + 库存（全量覆盖）——
// shop_products 无软删列 ⇒ 覆盖时对不在期望集的行硬删（与 admin_roles/role_permissions 的软删语义不同，是刻意选择）。
export async function adminSaveShopProducts(supabase, request, body) {
  const { actor } = await adminGuard(supabase, request, "shop.manage");
  const shopId = vUuid(body.shop_id, "shop_id");
  const { data: shop, error: shopErr } = await supabase.from("shops").select("id").eq("id", shopId).maybeSingle();
  if (shopErr) throw new AppError(500, "internal_error");
  if (!shop) throw new AppError(404, "not_found", "店铺不存在");
  const desired = Array.isArray(body.products) ? body.products : [];
  if (desired.length > MAX_PRODUCTS) throw new AppError(400, "invalid_request", "选品条目过多", { max: MAX_PRODUCTS });

  const norm = new Map();   // 同一 product_id 去重，保留最后一条
  for (const p of desired) {
    const productId = vUuid(p.product_id, "products[].product_id");
    norm.set(productId, {
      product_id: productId,
      sku_id: p.sku_id ? vUuid(p.sku_id, "products[].sku_id") : null,
      stock: vInt(p.stock ?? 0, "products[].stock", { min: 0, max: 1000000000 }),
      status: vEnum(p.status ?? "on", "products[].status", PRODUCT_STATUS),
    });
  }
  const productIds = [...norm.values()].map((x) => x.product_id);
  if (productIds.length) {
    const { data: found } = await supabase.from("products").select("id").in("id", productIds);
    const foundSet = new Set((found ?? []).map((r) => r.id));
    const missing = productIds.filter((pid) => !foundSet.has(pid));
    if (missing.length) throw new AppError(400, "invalid_request", "商品不存在", { field: "products[].product_id", missing });
    const skuIds = [...norm.values()].map((x) => x.sku_id).filter(Boolean);
    if (skuIds.length) {
      const { data: skus } = await supabase.from("product_skus").select("id").in("id", skuIds);
      const skuSet = new Set((skus ?? []).map((r) => r.id));
      const missSku = skuIds.filter((sid) => !skuSet.has(sid));
      if (missSku.length) throw new AppError(400, "invalid_request", "SKU 不存在", { field: "products[].sku_id", missing: missSku });
    }
  }

  const { data: current } = await supabase.from("shop_products").select("id,product_id").eq("shop_id", shopId);
  const now = nowIso();
  const currentByProduct = new Map((current ?? []).map((r) => [r.product_id, r]));
  for (const row of current ?? []) {
    if (!norm.has(row.product_id)) await supabase.from("shop_products").delete().eq("id", row.id);
  }
  for (const item of norm.values()) {
    const ex = currentByProduct.get(item.product_id);
    if (ex) {
      await supabase.from("shop_products")
        .update({ sku_id: item.sku_id, stock: item.stock, status: item.status, updated_at: now }).eq("id", ex.id);
    } else {
      const { error } = await supabase.from("shop_products").insert({
        id: crypto.randomUUID(), shop_id: shopId, ...item, created_at: now, updated_at: now,
      });
      if (error && error.code !== "23505") throw new AppError(500, "internal_error");
    }
  }
  await writeAudit(supabase, {
    adminId: actor.id, action: "shop.products.save", targetType: "shop", targetId: shopId,
    detail: { count: norm.size }, ip: request.headers.get("x-forwarded-for"),
  });
  return { shop_id: shopId, count: norm.size };
}

// —— AN-S5 后台设 SKU 采购成本价 cost_base（DS4 甲；null=清除，该 SKU 不可被代发）——
export async function adminSaveShopCost(supabase, request, body) {
  const { actor } = await adminGuard(supabase, request, "shop.manage");
  const skuId = vUuid(body.sku_id, "sku_id");
  const { data: sku, error } = await supabase.from("product_skus").select("id,product_id").eq("id", skuId).maybeSingle();
  if (error) throw new AppError(500, "internal_error");
  if (!sku) throw new AppError(404, "not_found", "SKU 不存在");
  const costBase = body.cost_base === null ? null : vInt(body.cost_base, "cost_base", { min: 0, max: 999999999999 });
  const { error: uErr } = await supabase.from("product_skus")
    .update({ cost_base: costBase, updated_at: nowIso() }).eq("id", skuId);
  if (uErr) throw new AppError(500, "internal_error");
  await writeAudit(supabase, {
    adminId: actor.id, action: "shop.cost.save", targetType: "product_sku", targetId: skuId,
    detail: { cost_base: costBase, product_id: sku.product_id }, ip: request.headers.get("x-forwarded-for"),
  });
  return { sku_id: skuId, cost_base: costBase };
}

// —— AN-S6 后台读店铺规则 + 总开关现值 ——
export async function adminShopRules(supabase, request) {
  await adminGuard(supabase, request, "shop.manage");
  const { on, rules } = await shopConfig(supabase);
  return { enabled: on, rules };
}

// —— AN-S7 后台保存店铺规则 + 总开关（唯一开关入口，照 adminSaveDistributionRules）——
// ⚠ site_config 整键替换语义：switches 以现值打底、只覆盖 shops，避免漏发把别的开关清回默认（历史踩过）。
export async function adminSaveShopRules(supabase, request, body) {
  const { actor } = await adminGuard(supabase, request, "shop.manage");
  const rules = validateShopRules({ tiers: body.tiers, reputation: body.reputation, sla: body.sla });
  const enabled = vBool(body.enabled ?? false, "enabled");
  const { config } = await getMergedConfig(supabase);
  await saveConfigKeys(supabase, actor.id,
    { shop_rules: rules, switches: { ...config.switches, shops: enabled } },
    { note: "shop.rules.save" });
  await writeAudit(supabase, {
    adminId: actor.id, action: "shop.rule.save", targetType: "site_config", targetId: null,
    detail: { enabled, ...rules }, ip: request.headers.get("x-forwarded-for"),
  });
  return { enabled, rules };
}
