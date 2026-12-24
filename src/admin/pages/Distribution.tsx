// 后台分销返佣 AN-D1/AN-D2/AN-D3/AN-D4（文档V）：参数与总开关 + 分销员列表 + 某人成交明细。
// 资格不看申请：switches.distribution 开着 + 该人实名认证通过 = 自动是分销员，本页没有「开通」按钮。
// 开关只认这一处（AN-D2 一并写 switches.distribution），返佣台账复用钱包流水，故明细即 wallet_txns 的分销那两支。
import { useCallback, useEffect, useState } from "react";
import { call } from "../../api";
import { baseUnit, formatBase } from "../../const";
import { useAdmin } from "../AdminAuth";
import { PageTitle, Toolbar, errText, isConfirmCancel, riskyPost, useBusy } from "../ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtTime } from "../../trade";

const PAGE = 20;
const RATE_MAX_BP = 10000;

interface DistRules { rate_bp: number; per_order_min_base: number; per_order_max_base: number; daily_max_base: number }
interface RulesResult {
  enabled: boolean;
  rules: DistRules;
  totals: { payouts: number; paid_out_base: number; distributors: number; scan_capped: boolean };
}
interface DistributorRow {
  distributor_id: string; username: string; nickname: string; user_status: string;
  balance_base: number; invited_count: number; kyc_status: string; orders: number;
  granted_base: number; clawed_base: number; net_base: number; last_at: string;
}
interface ListPage { offset: number; limit: number; has_more: boolean; next_offset: number | null; items: DistributorRow[]; total_distributors: number }
interface LedgerRow {
  id: string; amount: number; balance_before: number; balance_after: number; ref_type: string;
  ref_id: string | null; reversal_of: string | null; remark: string; idem_key: string; created_at: string;
  kind: "grant" | "clawback"; order_no: string | null; order_status: string | null; order_paid_base: number;
}
interface OrdersPage { offset: number; limit: number; has_more: boolean; next_offset: number | null; items: LedgerRow[] }

// 表单以「%」和「元」录入，提交换算成 bp 与分（后端只认整数）
interface Draft { enabled: boolean; rate_pct: string; min_yuan: string; max_yuan: string; daily_yuan: string }
const toDraft = (enabled: boolean, r: DistRules): Draft => ({
  enabled,
  rate_pct: String(r.rate_bp / 100),
  min_yuan: (r.per_order_min_base / 100).toFixed(2),
  max_yuan: (r.per_order_max_base / 100).toFixed(2),
  daily_yuan: (r.daily_max_base / 100).toFixed(2),
});
const bpOf = (v: string): number => Math.round(Number(v) * 100);
const centsOf = (v: string): number => Math.round(Number(v) * 100);
// formatBase 把符号放最前，负数会变成 "$-200"；扣回与净额一律自己带负号
const money = (cents: number) => (cents < 0 ? `-${formatBase(-cents)}` : formatBase(cents));

function draftError(d: Draft): string {
  const rate = Number(d.rate_pct);
  if (!Number.isFinite(rate) || rate < 0 || rate > RATE_MAX_BP / 100) return `返佣比例需为 0–${RATE_MAX_BP / 100} 之间的数字（填 0 表示暂停发佣）`;
  if (Math.round(rate * 1000) !== rate * 1000) return "返佣比例最多两位小数（后台按基点记账）";
  for (const [label, v] of [["单笔下限", d.min_yuan], ["单笔封顶", d.max_yuan], ["每日封顶", d.daily_yuan]] as const) {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return `${label}需为不小于 0 的数字（0 表示不限）`;
  }
  if (centsOf(d.min_yuan) > centsOf(d.max_yuan)) return "单笔返佣下限不得大于封顶";
  return "";
}

const KYC_TEXT: Record<string, string> = { APPROVED: "已实名", PENDING: "审核中", REJECTED: "已驳回", UNVERIFIED: "未提交", UNKNOWN: "未查" };
const ORDER_STATUS_TEXT: Record<string, string> = {
  PENDING_PAYMENT: "待付款", PAID: "已付款", SHIPPED: "已发货", COMPLETED: "已完成",
  REFUNDING: "退款中", REFUNDED: "已退款", CANCELLED: "已取消", INSTALLMENT_ACTIVE: "分期履约中",
};

function RulesCard({ data, canManage, onSaved }: { data: RulesResult; canManage: boolean; onSaved: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(data.enabled, data.rules));
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, run] = useBusy();
  const patch = (p: Partial<Draft>) => { setDraft((d) => ({ ...d, ...p })); setError(""); setNotice(""); };

  useEffect(() => { setDraft(toDraft(data.enabled, data.rules)); setError(""); }, [data]);

  const save = () => {
    const msg = draftError(draft);
    if (msg) { setError(msg); return; }
    void run(async () => {
      try {
        await riskyPost("admin/distribution/rules/save", {
          enabled: draft.enabled,
          rate_bp: bpOf(draft.rate_pct),
          per_order_min_base: centsOf(draft.min_yuan),
          per_order_max_base: centsOf(draft.max_yuan),
          daily_max_base: centsOf(draft.daily_yuan),
        }, draft.enabled ? "开启分销返佣并保存参数" : "保存分销返佣参数");
        setNotice("已保存：新完结的订单按这套参数返佣，已入账的流水不受影响。");
        onSaved();
      } catch (e) {
        if (!isConfirmCancel(e)) setError(errText(e));
      }
    });
  };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2 text-base">
          分销返佣参数
          <Badge variant={data.enabled ? "default" : "secondary"}>{data.enabled ? "已开启" : "未开启"}</Badge>
        </CardTitle>
        <span className="text-xs text-muted-foreground">
          全站已返 {data.totals.payouts} 笔 · {formatBase(data.totals.paid_out_base)} · 有返佣记录的人 {data.totals.distributors} 个
          {data.totals.scan_capped && "（统计已截断，仅覆盖最近一批流水）"}
        </span>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <label className="flex items-center gap-2 text-sm">
          <input id="dist-on" type="checkbox" className="size-4 accent-[var(--primary)]"
            disabled={!canManage || busy} checked={draft.enabled} onChange={(e) => patch({ enabled: e.target.checked })} />
          开启分销返佣（关闭后不再产生新返佣，已发出去的仍按退款扣回）
        </label>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-1">
            <Label htmlFor="dist-rate">返佣比例（%，按下级实付）</Label>
            <Input id="dist-rate" type="number" min={0} max={100} step={0.01} disabled={!canManage || busy}
              value={draft.rate_pct} onChange={(e) => patch({ rate_pct: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="dist-min">{`单笔下限（${baseUnit()}）`}</Label>
            <Input id="dist-min" type="number" min={0} step={1} disabled={!canManage || busy}
              value={draft.min_yuan} onChange={(e) => patch({ min_yuan: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="dist-max">{`单笔封顶（${baseUnit()}，0 表示不限）`}</Label>
            <Input id="dist-max" type="number" min={0} step={1} disabled={!canManage || busy}
              value={draft.max_yuan} onChange={(e) => patch({ max_yuan: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="dist-daily">{`每人每日封顶（${baseUnit()}，0 表示不限）`}</Label>
            <Input id="dist-daily" type="number" min={0} step={1} disabled={!canManage || busy}
              value={draft.daily_yuan} onChange={(e) => patch({ daily_yuan: e.target.value })} />
          </div>
        </div>

        <p className="text-xs text-muted-foreground">
          结算口径：下级订单走到「已完成」且款项确认为已付（含分期结清）才发佣，只发直接上级一层，不递归。
          返佣直接进余额，出金走「余额提现」，门槛与其他提现一致。买家端在「我的 → 我的邀请」看自己的账。
        </p>
        <p className="text-xs text-muted-foreground">
          资格没有申请入口：实名认证审核通过的人自动成为分销员；未通过的买家在邀请页只会看到去认证的引导。
          开关与参数只在本页改，「装修」页不会动它。
        </p>

        {!canManage && <p className="text-sm text-destructive">当前账号缺少 distribution.manage 权限，只能查看。</p>}
        {error && <p className="text-sm text-destructive">{error}</p>}
        {notice && <p className="text-sm text-primary">{notice}</p>}
        {canManage && (
          <div>
            <Button size="sm" disabled={busy} onClick={save}>保存参数</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function OrderLedger({ distributor, onBack }: { distributor: DistributorRow; onBack: () => void }) {
  const [rows, setRows] = useState<LedgerRow[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState({ has_more: false, next_offset: null as number | null });
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    setError("");
    call<OrdersPage>("admin/distribution/orders", { token: "admin", query: { distributor_id: distributor.distributor_id, offset } })
      .then((r) => { if (!alive) return; setRows(r.items); setPage({ has_more: r.has_more, next_offset: r.next_offset }); })
      .catch((e: unknown) => { if (alive) { setRows([]); setError(errText(e)); } });
    return () => { alive = false; };
  }, [distributor.distributor_id, offset]);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {distributor.nickname || distributor.username} 的分销流水
          <span className="text-xs font-normal text-muted-foreground">
            成交 {distributor.orders} 笔 · 已返 {formatBase(distributor.granted_base)} · 扣回 {formatBase(distributor.clawed_base)} · 净 {money(distributor.net_base)}
          </span>
        </CardTitle>
        <Button size="sm" variant="ghost" onClick={onBack}>返回分销员列表</Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error && <p className="text-sm text-destructive">{error}</p>}
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>时间</TableHead><TableHead>类型</TableHead><TableHead>订单号</TableHead>
                <TableHead>订单状态</TableHead><TableHead>实付</TableHead><TableHead>金额</TableHead>
                <TableHead>余额</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(rows ?? []).map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{fmtTime(r.created_at)}</TableCell>
                  <TableCell><Badge variant={r.kind === "grant" ? "default" : "outline"}>{r.kind === "grant" ? "返佣" : "扣回"}</Badge></TableCell>
                  <TableCell className="font-mono text-xs">{r.order_no ?? "—"}</TableCell>
                  <TableCell className="text-xs">{r.order_status ? ORDER_STATUS_TEXT[r.order_status] ?? r.order_status : "—"}</TableCell>
                  <TableCell className="text-xs">{r.order_paid_base ? formatBase(r.order_paid_base) : "—"}</TableCell>
                  <TableCell className={r.kind === "clawback" ? "text-sm text-destructive" : "text-sm"}>{money(r.amount)}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{formatBase(r.balance_after)}</TableCell>
                </TableRow>
              ))}
              {!rows?.length && (
                <TableRow>
                  <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">{rows ? "还没有分销流水" : error || "加载中…"}</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>上一页</Button>
          <span className="text-muted-foreground">第 {Math.floor(offset / PAGE) + 1} 页</span>
          <Button size="sm" variant="outline" disabled={!page.has_more || page.next_offset === null} onClick={() => setOffset(page.next_offset ?? offset + PAGE)}>下一页</Button>
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminDistributionPage() {
  const { has } = useAdmin();
  const canManage = has("distribution.manage");
  const [rules, setRules] = useState<RulesResult | null>(null);
  const [rows, setRows] = useState<DistributorRow[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState({ has_more: false, next_offset: null as number | null, total: 0 });
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<DistributorRow | null>(null);

  const load = useCallback(async () => {
    try {
      setRules(await call<RulesResult>("admin/distribution/rules", { token: "admin" }));
      setError("");
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!canManage) return;
    let alive = true;
    call<ListPage>("admin/distribution/distributors", { token: "admin", query: { offset } })
      .then((r) => {
        if (!alive) return;
        setRows(r.items);
        setPage({ has_more: r.has_more, next_offset: r.next_offset, total: r.total_distributors });
      })
      .catch((e: unknown) => { if (alive) { setRows([]); setError(errText(e)); } });
    return () => { alive = false; };
  }, [canManage, offset, tick]);

  if (!canManage) {
    return <p className="text-sm text-muted-foreground">当前账号缺少分销返佣管理权限（distribution.manage）。</p>;
  }

  if (open) {
    return (
      <div className="flex flex-col gap-4">
        <PageTitle title="分销成交明细" desc="该分销员的返佣与退款扣回流水（只读，钱包流水即台账）" />
        <OrderLedger distributor={open} onBack={() => setOpen(null)} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageTitle title="分销返佣" desc="实名认证通过的买家自动成为分销员：下级订单完成后按实付比例返现金进余额，退款按比例扣回" />

      {error && <p className="text-sm text-destructive">{error}</p>}
      {!rules ? (
        <p className="text-sm text-muted-foreground">参数加载中…</p>
      ) : (
        <RulesCard data={rules} canManage={canManage} onSaved={() => { setTick((t) => t + 1); void load(); }} />
      )}

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">分销员（{page.total} 人）</CardTitle>
          <Toolbar>
            <Button size="sm" variant="ghost" onClick={() => { setTick((t) => t + 1); void load(); }}>刷新</Button>
          </Toolbar>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {!rules?.enabled && (
            <p className="text-sm text-muted-foreground">分销当前关闭：下面是有历史返佣记录的人，新的订单完结不再产生返佣。</p>
          )}
          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>分销员</TableHead><TableHead>实名</TableHead><TableHead>下级</TableHead>
                  <TableHead>成交</TableHead><TableHead>已返</TableHead><TableHead>扣回</TableHead>
                  <TableHead>净返佣</TableHead><TableHead>当前余额</TableHead><TableHead>最近一笔</TableHead><TableHead>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(rows ?? []).map((r) => (
                  <TableRow key={r.distributor_id}>
                    <TableCell className="text-sm">{r.nickname || "—"}
                      <div className="text-xs text-muted-foreground">
                        {r.username}{r.user_status !== "active" && " · 已禁用"}
                      </div>
                    </TableCell>
                    <TableCell><Badge variant={r.kyc_status === "APPROVED" ? "default" : "secondary"}>{KYC_TEXT[r.kyc_status] ?? r.kyc_status}</Badge></TableCell>
                    <TableCell className="text-sm">{r.invited_count}</TableCell>
                    <TableCell className="text-sm">{r.orders}</TableCell>
                    <TableCell className="text-sm">{formatBase(r.granted_base)}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{r.clawed_base ? `-${formatBase(r.clawed_base)}` : "—"}</TableCell>
                    <TableCell className="text-sm">{money(r.net_base)}</TableCell>
                    <TableCell className="text-sm">{formatBase(r.balance_base)}</TableCell>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{fmtTime(r.last_at)}</TableCell>
                    <TableCell><Button size="sm" variant="ghost" onClick={() => setOpen(r)}>明细</Button></TableCell>
                  </TableRow>
                ))}
                {!rows?.length && (
                  <TableRow>
                    <TableCell colSpan={10} className="py-8 text-center text-muted-foreground">
                      {rows ? (rules?.enabled ? "还没有人产生过返佣" : "分销未开启，也没有历史返佣") : error || "加载中…"}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>上一页</Button>
            <span className="text-muted-foreground">第 {Math.floor(offset / PAGE) + 1} 页</span>
            <Button size="sm" variant="outline" disabled={!page.has_more || page.next_offset === null} onClick={() => setOffset(page.next_offset ?? offset + PAGE)}>下一页</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
