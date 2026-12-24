// 店铺代发货市场 · Phase A 后台代管（shop-plan §9，镜像 Distribution.tsx）。
// 差价模型：零售价平台定；采购成本价 cost_base 后台设；星级折扣 cost_discount_bp ⇒ 星级越高成本越低、差价越大。
// 中文硬编码（后台页不涉五语）；金额存储单位「分」，录入用「元」；费率用「%」，存储用 bp（万分比）。
import { useCallback, useEffect, useState } from "react";
import { call, newIdem } from "../../api";
import { formatBase } from "../../const";
import { useAdmin } from "../AdminAuth";
import { PageTitle, Toolbar, errText, isConfirmCancel, riskyPost, useBusy } from "../ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const bpOf = (v: string | number) => Math.round(Number(v) * 100);
const centsOf = (v: string | number) => Math.round(Number(v) * 100);
const trim = (s: string) => s.replace(/\.?0+$/, "");
const pctOf = (bp: number | null | undefined) => (bp == null ? "" : trim((Number(bp) / 100).toFixed(2)));
const yuanOf = (base: number | null | undefined) => (base == null ? "" : trim((Number(base) / 100).toFixed(2)));
const timeOf = (s: string | null | undefined) => (s ? new Date(s).toLocaleString("zh-CN") : "—");

const SHOP_STATUS: Record<string, string> = { active: "营业中", suspended: "已冻结", closed: "已关闭" };

interface Tier { star: number; min_sales_base: number; cost_discount_bp: number }
interface Reputation {
  max: number; base: number; per_timeout: number; per_completed: number; per_complaint: number;
  cap_star_below: number; cap_star_below2: number;
}
interface Sla { process_hours: number; auto_confirm_days: number }
interface ShopRules { tiers: Tier[]; reputation: Reputation; sla: Sla }
interface RulesResp { enabled: boolean; rules: ShopRules }
interface Owner { id: string; username: string; nickname: string | null; status: string }
interface ShopView {
  id: string; owner_user_id: string; shop_code: string; name: string; avatar: string | null; bio: string | null;
  status: string; sales_volume_base: number; reputation_score: number; star_override: number | null; balance_base: number;
  created_at: string; updated_at: string; star: number; star_auto: number; star_cap: number; star_capped: boolean;
}
interface ShopItem extends ShopView { owner: Owner | null; product_count: number }
interface ListResp { offset: number; limit: number; has_more: boolean; next_offset: number | null; items: ShopItem[] }
interface DetailProduct {
  id: string; product_id: string; sku_id: string; stock: number; status: string;
  product_title: string | null; product_status: string | null; sku_spec: string | null;
  price_base: number | null; cost_base: number | null; effective_cost: number | null; margin_base: number | null;
}
interface AuditRow { id: string; action: string; detail: Record<string, unknown>; admin_id: string | null; created_at: string }
interface DetailResp { shop: ShopView; owner: Owner | null; products: DetailProduct[]; audit: AuditRow[] }
interface ProdDraft { product_id: string; sku_id: string; stock: string; status: string }

function Stars({ n, capped }: { n: number; capped?: boolean }) {
  const k = Math.max(0, Math.min(5, Math.round(n)));
  return (
    <span className="whitespace-nowrap text-amber-600" title={capped ? "信誉封顶，低于营业额自动星级" : undefined}>
      {"★".repeat(k)}<span className="text-muted-foreground">{"☆".repeat(5 - k)}</span>
    </span>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone = status === "active" ? "bg-emerald-700 text-white" : status === "suspended" ? "bg-amber-600 text-white" : "bg-muted text-muted-foreground";
  return <Badge className={tone}>{SHOP_STATUS[status] ?? status}</Badge>;
}

function NumField({ label, value, onChange, step, disabled }: { label: string; value: string; onChange: (v: string) => void; step?: string; disabled?: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <Input className="h-8" type="number" step={step} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function RulesCard() {
  const [busy, run] = useBusy();
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [tiers, setTiers] = useState<Tier[]>([]);
  const [minYuan, setMinYuan] = useState<string[]>([]);
  const [discPct, setDiscPct] = useState<string[]>([]);
  const [rep, setRep] = useState<Reputation | null>(null);
  const [sla, setSla] = useState<Sla | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await run(() => call<RulesResp>("admin/shop/rules", { token: "admin" }));
      if (!r) return;
      setEnabled(r.enabled);
      const ts = [...r.rules.tiers].sort((a, b) => a.star - b.star);
      setTiers(ts);
      setMinYuan(ts.map((t) => yuanOf(t.min_sales_base)));
      setDiscPct(ts.map((t) => pctOf(t.cost_discount_bp)));
      setRep(r.rules.reputation);
      setSla(r.rules.sla);
      setError("");
    } catch (e) { if (!isConfirmCancel(e)) setError(errText(e)); }
  }, [run]);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    if (!rep || !sla) return;
    setSaved("");
    const nextTiers = tiers.map((t, i) => ({
      star: t.star,
      min_sales_base: centsOf(minYuan[i] ?? "0"),
      cost_discount_bp: bpOf(discPct[i] ?? "0"),
    }));
    try {
      await run(() => riskyPost<RulesResp>("admin/shop/rules/save", { enabled, tiers: nextTiers, reputation: rep, sla }, "保存店铺规则与总开关"));
      setSaved("已保存");
      setError("");
      await load();
    } catch (e) { if (!isConfirmCancel(e)) setError(errText(e)); }
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center gap-3">
        <CardTitle className="text-base">店铺规则（差价 / 星级 / 信誉 / SLA）</CardTitle>
        <label className="ml-auto flex items-center gap-2 text-sm">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          总开关（关闭则前台不开放店铺）
        </label>
        <Button size="sm" disabled={busy || !rep} onClick={() => void save()}>{busy ? "处理中…" : "保存规则"}</Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error && <p className="text-sm text-destructive">{error}</p>}
        {saved && <p className="text-sm text-emerald-700">{saved}</p>}

        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">星级门槛与采购成本折扣（营业额达门槛升星；星级越高折扣越大、差价越大）</p>
          <div className="overflow-x-auto border">
            <table className="w-full min-w-[520px] text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5 font-medium">星级</th>
                  <th className="px-3 py-1.5 font-medium">升级营业额门槛（元）</th>
                  <th className="px-3 py-1.5 font-medium">采购成本折扣（%）</th>
                </tr>
              </thead>
              <tbody>
                {tiers.map((t, i) => (
                  <tr key={t.star} className="border-t">
                    <td className="px-3 py-1.5"><Stars n={t.star} /></td>
                    <td className="px-3 py-1.5"><Input className="h-8 w-40" type="number" value={minYuan[i] ?? ""} onChange={(e) => setMinYuan((a) => a.map((v, j) => (j === i ? e.target.value : v)))} /></td>
                    <td className="px-3 py-1.5"><Input className="h-8 w-28" type="number" step="0.01" value={discPct[i] ?? ""} onChange={(e) => setDiscPct((a) => a.map((v, j) => (j === i ? e.target.value : v)))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {rep && (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium">信誉分（满分 {rep.max || 100}；超时未处理扣分，信誉过低封顶星级）</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <NumField label="满分" value={String(rep.max)} onChange={(v) => setRep({ ...rep, max: Math.round(Number(v) || 0) })} />
              <NumField label="初始分" value={String(rep.base)} onChange={(v) => setRep({ ...rep, base: Math.round(Number(v) || 0) })} />
              <NumField label="超时扣分（负）" value={String(rep.per_timeout)} onChange={(v) => setRep({ ...rep, per_timeout: Math.round(Number(v) || 0) })} />
              <NumField label="完成加分" value={String(rep.per_completed)} onChange={(v) => setRep({ ...rep, per_completed: Math.round(Number(v) || 0) })} />
              <NumField label="投诉扣分（负）" value={String(rep.per_complaint)} onChange={(v) => setRep({ ...rep, per_complaint: Math.round(Number(v) || 0) })} />
              <NumField label="信誉＜封 3★" value={String(rep.cap_star_below)} onChange={(v) => setRep({ ...rep, cap_star_below: Math.round(Number(v) || 0) })} />
              <NumField label="信誉＜封 2★" value={String(rep.cap_star_below2)} onChange={(v) => setRep({ ...rep, cap_star_below2: Math.round(Number(v) || 0) })} />
            </div>
          </div>
        )}

        {sla && (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium">处理时效（Phase B 生效：超时扣信誉，买家未确认后台自动确认）</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <NumField label="处理时限（小时）" value={String(sla.process_hours)} onChange={(v) => setSla({ ...sla, process_hours: Math.round(Number(v) || 0) })} />
              <NumField label="自动确认（天）" value={String(sla.auto_confirm_days)} onChange={(v) => setSla({ ...sla, auto_confirm_days: Math.round(Number(v) || 0) })} />
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ShopDetail({ shopId, onClose, onChanged }: { shopId: string; onClose: () => void; onChanged: () => Promise<void> }) {
  const [busy, run] = useBusy();
  const [d, setD] = useState<DetailResp | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [avatar, setAvatar] = useState("");
  const [bio, setBio] = useState("");
  const [status, setStatus] = useState("active");
  const [starOverride, setStarOverride] = useState("");
  const [repScore, setRepScore] = useState("");
  const [reason, setReason] = useState("");
  const [prods, setProds] = useState<ProdDraft[]>([]);
  const [np, setNp] = useState<ProdDraft>({ product_id: "", sku_id: "", stock: "0", status: "on" });
  const [costDraft, setCostDraft] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const r = await run(() => call<DetailResp>("admin/shop/detail", { token: "admin", query: { id: shopId } }));
      if (r) setD(r);
      setError("");
    } catch (e) { if (!isConfirmCancel(e)) setError(errText(e)); }
  }, [run, shopId]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!d) return;
    setName(d.shop.name);
    setCode(d.shop.shop_code);
    setAvatar(d.shop.avatar ?? "");
    setBio(d.shop.bio ?? "");
    setStatus(d.shop.status);
    setStarOverride(d.shop.star_override ? String(d.shop.star_override) : "");
    setRepScore(String(d.shop.reputation_score));
    setReason("");
    setProds(d.products.map((p) => ({ product_id: p.product_id, sku_id: p.sku_id, stock: String(p.stock), status: p.status })));
  }, [d]);

  function updateProd(i: number, patch: Partial<ProdDraft>) {
    setProds((arr) => arr.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  }
  function addProd() {
    if (!np.product_id.trim()) return;
    setProds((arr) => [...arr, { product_id: np.product_id.trim(), sku_id: np.sku_id.trim(), stock: np.stock || "0", status: np.status }]);
    setNp({ product_id: "", sku_id: "", stock: "0", status: "on" });
  }

  async function saveShop() {
    const body: Record<string, unknown> = {
      shop_id: shopId, name: name.trim(), shop_code: code.trim(),
      avatar: avatar.trim() || null, bio: bio.trim() || null, status,
      reputation_score: Math.max(0, Math.round(Number(repScore) || 0)),
      star_override: starOverride.trim() === "" ? null : Math.max(1, Math.min(5, Math.round(Number(starOverride) || 0))),
    };
    if (reason.trim()) body.reason = reason.trim();
    try {
      await run(() => riskyPost("admin/shop/save", body, "保存店铺信息"));
      await load();
      await onChanged();
    } catch (e) { if (!isConfirmCancel(e)) setError(errText(e)); }
  }

  async function saveProducts() {
    const products = prods.map((p) => ({
      product_id: p.product_id.trim(),
      sku_id: p.sku_id.trim() || undefined,
      stock: Math.max(0, Math.round(Number(p.stock) || 0)),
      status: p.status,
    }));
    try {
      await run(() => call("admin/shop/products/save", { method: "POST", token: "admin", idem: newIdem(), body: { shop_id: shopId, products } }));
      await load();
    } catch (e) { if (!isConfirmCancel(e)) setError(errText(e)); }
  }

  async function saveCost(skuId: string) {
    const v = (costDraft[skuId] ?? "").trim();
    const n = Number(v);
    const cost_base = v === "" || !Number.isFinite(n) ? null : Math.round(n * 100);
    try {
      await run(() => call("admin/shop/cost/save", { method: "POST", token: "admin", idem: newIdem(), body: { sku_id: skuId, cost_base } }));
      await load();
    } catch (e) { if (!isConfirmCancel(e)) setError(errText(e)); }
  }

  if (!d) return <Card><CardContent className="py-6 text-sm text-muted-foreground">{error || "加载店铺详情…"}</CardContent></Card>;
  const s = d.shop;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center gap-3">
        <CardTitle className="text-base">{s.name} <span className="text-xs font-normal text-muted-foreground">（{s.shop_code}）</span></CardTitle>
        <Stars n={s.star} capped={s.star_capped} />
        <StatusBadge status={s.status} />
        <Button size="sm" variant="outline" className="ml-auto" onClick={onClose}>返回列表</Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
          <span>卖家：{d.owner ? `${d.owner.nickname ?? d.owner.username}（${d.owner.username}）` : s.owner_user_id}</span>
          <span>营业额：<b className="text-foreground tabular-nums">{formatBase(s.sales_volume_base)}</b>（自动 {s.star_auto}★）</span>
          <span>信誉：<b className="text-foreground tabular-nums">{s.reputation_score}</b>（封顶 {s.star_cap}★）</span>
          <span>余额：<b className="text-foreground tabular-nums">{formatBase(s.balance_base)}</b></span>
          <span>开店：{timeOf(s.created_at)}</span>
        </div>

        <div className="flex flex-col gap-2 border p-3">
          <p className="text-sm font-medium">店铺信息</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">店铺名</Label><Input className="h-8" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">店铺 ID（唯一）</Label><Input className="h-8" value={code} onChange={(e) => setCode(e.target.value)} /></div>
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">头像 URL</Label><Input className="h-8" value={avatar} onChange={(e) => setAvatar(e.target.value)} /></div>
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">状态</Label>
              <select className="h-8 border bg-background px-2 text-sm" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="active">营业中</option><option value="suspended">已冻结</option><option value="closed">已关闭</option>
              </select>
            </div>
            <div className="flex flex-col gap-1 sm:col-span-2"><Label className="text-xs text-muted-foreground">简介</Label><Input className="h-8" value={bio} onChange={(e) => setBio(e.target.value)} /></div>
            <NumField label="锁定星级（1-5，留空=按营业额/信誉自动）" value={starOverride} onChange={setStarOverride} />
            <NumField label="信誉分调整" value={repScore} onChange={setRepScore} />
            <div className="flex flex-col gap-1 sm:col-span-2"><Label className="text-xs text-muted-foreground">调整原因（写入审计）</Label><Input className="h-8" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          </div>
          <div><Button size="sm" disabled={busy} onClick={() => void saveShop()}>{busy ? "处理中…" : "保存店铺信息"}</Button></div>
        </div>

        <div className="flex flex-col gap-2 border p-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">选品与库存（从平台商品库代发，全量覆盖保存）</p>
            <Button size="sm" variant="outline" className="ml-auto" disabled={busy} onClick={() => void saveProducts()}>{busy ? "处理中…" : "保存选品"}</Button>
          </div>
          <div className="overflow-x-auto border">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5 font-medium">商品 / 规格</th>
                  <th className="px-3 py-1.5 text-right font-medium">零售价</th>
                  <th className="px-3 py-1.5 font-medium">采购成本价（元）</th>
                  <th className="px-3 py-1.5 text-right font-medium">实付成本</th>
                  <th className="px-3 py-1.5 text-right font-medium">差价</th>
                  <th className="px-3 py-1.5 font-medium">库存</th>
                  <th className="px-3 py-1.5 font-medium">状态</th>
                  <th className="px-3 py-1.5 font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {prods.length === 0 && <tr className="border-t"><td className="px-3 py-3 text-center text-muted-foreground" colSpan={8}>尚未选品，用下方表单从商品库添加。</td></tr>}
                {prods.map((p, i) => {
                  const info = d.products.find((x) => x.product_id === p.product_id && (!p.sku_id || x.sku_id === p.sku_id));
                  return (
                    <tr key={`${p.product_id}-${p.sku_id}-${i}`} className="border-t">
                      <td className="px-3 py-1.5">
                        <div>{info?.product_title ?? p.product_id}</div>
                        <div className="text-xs text-muted-foreground">{info?.sku_spec ?? (p.sku_id || "默认规格")}</div>
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{info?.price_base != null ? formatBase(info.price_base) : "—"}</td>
                      <td className="px-3 py-1.5">
                        <div className="flex items-center gap-1">
                          <Input className="h-8 w-24" type="number" disabled={!p.sku_id} value={costDraft[p.sku_id] ?? yuanOf(info?.cost_base)} onChange={(e) => setCostDraft((c) => ({ ...c, [p.sku_id]: e.target.value }))} />
                          <Button size="sm" variant="outline" disabled={!p.sku_id || busy} onClick={() => void saveCost(p.sku_id)}>存</Button>
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{info?.effective_cost != null ? formatBase(info.effective_cost) : "—"}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums font-medium">{info?.margin_base != null ? formatBase(info.margin_base) : "—"}</td>
                      <td className="px-3 py-1.5"><Input className="h-8 w-16" type="number" value={p.stock} onChange={(e) => updateProd(i, { stock: e.target.value })} /></td>
                      <td className="px-3 py-1.5">
                        <select className="h-8 border bg-background px-2 text-sm" value={p.status} onChange={(e) => updateProd(i, { status: e.target.value })}>
                          <option value="on">上架</option><option value="off">下架</option>
                        </select>
                      </td>
                      <td className="px-3 py-1.5"><Button size="sm" variant="outline" onClick={() => setProds((arr) => arr.filter((_, j) => j !== i))}>移除</Button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">商品 ID</Label><Input className="h-8 w-44" value={np.product_id} onChange={(e) => setNp({ ...np, product_id: e.target.value })} /></div>
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">SKU ID（可空=默认）</Label><Input className="h-8 w-44" value={np.sku_id} onChange={(e) => setNp({ ...np, sku_id: e.target.value })} /></div>
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">库存</Label><Input className="h-8 w-20" type="number" value={np.stock} onChange={(e) => setNp({ ...np, stock: e.target.value })} /></div>
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">状态</Label>
              <select className="h-8 border bg-background px-2 text-sm" value={np.status} onChange={(e) => setNp({ ...np, status: e.target.value })}>
                <option value="on">上架</option><option value="off">下架</option>
              </select>
            </div>
            <Button size="sm" variant="outline" onClick={addProd}>添加</Button>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">操作台账（近 20 条）</p>
          <div className="overflow-x-auto border">
            <table className="w-full min-w-[520px] text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr><th className="px-3 py-1.5 font-medium">动作</th><th className="px-3 py-1.5 font-medium">操作人</th><th className="px-3 py-1.5 font-medium">时间</th><th className="px-3 py-1.5 font-medium">详情</th></tr>
              </thead>
              <tbody>
                {d.audit.length === 0 && <tr className="border-t"><td className="px-3 py-3 text-center text-muted-foreground" colSpan={4}>暂无记录。</td></tr>}
                {d.audit.map((a) => (
                  <tr key={a.id} className="border-t">
                    <td className="px-3 py-1.5 font-mono text-xs">{a.action}</td>
                    <td className="px-3 py-1.5 text-xs text-muted-foreground">{a.admin_id ?? "—"}</td>
                    <td className="px-3 py-1.5 text-xs text-muted-foreground">{timeOf(a.created_at)}</td>
                    <td className="px-3 py-1.5 text-xs text-muted-foreground">{JSON.stringify(a.detail ?? {}).slice(0, 120)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function ShopsTable() {
  const [busy, run] = useBusy();
  const [page, setPage] = useState<ListResp | null>(null);
  const [error, setError] = useState("");
  const [offset, setOffset] = useState(0);
  const [status, setStatus] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [grantOpen, setGrantOpen] = useState(false);
  const [gOwner, setGOwner] = useState("");
  const [gCode, setGCode] = useState("");
  const [gName, setGName] = useState("");
  const limit = 20;

  const load = useCallback(async () => {
    try {
      const r = await run(() => call<ListResp>("admin/shop/list", { token: "admin", query: { offset, limit, status: status || undefined } }));
      if (r) setPage(r);
      setError("");
    } catch (e) { if (!isConfirmCancel(e)) setError(errText(e)); }
  }, [run, offset, status]);
  useEffect(() => { void load(); }, [load]);

  async function grant() {
    try {
      await run(() => riskyPost("admin/shop/save", { owner_user_id: gOwner.trim(), shop_code: gCode.trim(), name: gName.trim() }, "授予卖家并开店"));
      setGrantOpen(false); setGOwner(""); setGCode(""); setGName("");
      await load();
    } catch (e) { if (!isConfirmCancel(e)) setError(errText(e)); }
  }

  if (selected) return <ShopDetail shopId={selected} onClose={() => setSelected(null)} onChanged={load} />;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center gap-3">
        <CardTitle className="text-base">店铺列表</CardTitle>
        <Toolbar>
          <select className="ml-auto h-8 border bg-background px-2 text-sm" value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }}>
            <option value="">全部状态</option><option value="active">营业中</option><option value="suspended">已冻结</option><option value="closed">已关闭</option>
          </select>
          <Button size="sm" variant="outline" onClick={() => void load()} disabled={busy}>{busy ? "刷新中…" : "刷新"}</Button>
          <Button size="sm" onClick={() => setGrantOpen((v) => !v)}>授予卖家</Button>
        </Toolbar>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error && <p className="text-sm text-destructive">{error}</p>}
        {grantOpen && (
          <div className="flex flex-wrap items-end gap-2 border p-3">
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">卖家用户 ID（须 KYC 通过）</Label><Input className="h-8 w-56" value={gOwner} onChange={(e) => setGOwner(e.target.value)} /></div>
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">店铺 ID（唯一）</Label><Input className="h-8 w-40" value={gCode} onChange={(e) => setGCode(e.target.value)} /></div>
            <div className="flex flex-col gap-1"><Label className="text-xs text-muted-foreground">店铺名</Label><Input className="h-8 w-40" value={gName} onChange={(e) => setGName(e.target.value)} /></div>
            <Button size="sm" disabled={busy} onClick={() => void grant()}>{busy ? "处理中…" : "开店"}</Button>
          </div>
        )}
        <div className="overflow-x-auto border">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-1.5 font-medium">店铺</th>
                <th className="px-3 py-1.5 font-medium">卖家</th>
                <th className="px-3 py-1.5 font-medium">星级</th>
                <th className="px-3 py-1.5 text-right font-medium">信誉</th>
                <th className="px-3 py-1.5 text-right font-medium">营业额</th>
                <th className="px-3 py-1.5 text-right font-medium">选品</th>
                <th className="px-3 py-1.5 text-right font-medium">余额</th>
                <th className="px-3 py-1.5 font-medium">状态</th>
                <th className="px-3 py-1.5 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {(page?.items.length ?? 0) === 0 && <tr className="border-t"><td className="px-3 py-6 text-center text-muted-foreground" colSpan={9}>暂无店铺，点「授予卖家」从 KYC 通过的用户开店。</td></tr>}
              {(page?.items ?? []).map((it) => (
                <tr key={it.id} className="border-t">
                  <td className="px-3 py-1.5"><div className="font-medium">{it.name}</div><div className="text-xs text-muted-foreground">{it.shop_code}</div></td>
                  <td className="px-3 py-1.5 text-xs text-muted-foreground">{it.owner ? (it.owner.nickname ?? it.owner.username) : it.owner_user_id}</td>
                  <td className="px-3 py-1.5"><Stars n={it.star} capped={it.star_capped} /></td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{it.reputation_score}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{formatBase(it.sales_volume_base)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{it.product_count}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{formatBase(it.balance_base)}</td>
                  <td className="px-3 py-1.5"><StatusBadge status={it.status} /></td>
                  <td className="px-3 py-1.5"><Button size="sm" variant="outline" onClick={() => setSelected(it.id)}>管理</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {page && (
          <div className="flex items-center gap-2 text-sm">
            <Button size="sm" variant="outline" disabled={offset === 0 || busy} onClick={() => setOffset((o) => Math.max(0, o - limit))}>上一页</Button>
            <span className="text-muted-foreground">第 {Math.floor(offset / limit) + 1} 页</span>
            <Button size="sm" variant="outline" disabled={!page.has_more || busy} onClick={() => setOffset(page.next_offset ?? offset + limit)}>下一页</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function AdminShopsPage() {
  const { has } = useAdmin();
  if (!has("shop.manage")) {
    return (
      <div className="flex flex-col gap-4">
        <PageTitle title="店铺代发货" desc="店铺代发货市场 · 后台代管" />
        <p className="border bg-muted/40 px-3 py-6 text-sm text-muted-foreground">当前账号缺少「店铺管理（shop.manage）」权限点。</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <PageTitle title="店铺代发货" desc="平台自营商品库代发 · 差价模型 · 星级越高采购成本折扣越大" />
      <RulesCard />
      <ShopsTable />
    </div>
  );
}
