import { useEffect, useState } from "react";
import { useSite } from "../../site";
import { PageTitle, errText, riskyPost, useBusy } from "../ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CurrencyItem } from "../../site";

/** rate_scaled(1e6 缩放) → 「1 本位币 = ? 该币种」的可读数字 */
function perBase(rateScaled: number): string {
  const v = Number(rateScaled) / 1e6;
  return Number.isFinite(v) ? String(Number(v.toFixed(6))) : "0";
}

export default function CurrenciesPage() {
  const { currencies, config, refresh } = useSite();
  const [busy, run] = useBusy();
  const [error, setError] = useState("");
  const [form, setForm] = useState({ code: "", symbol: "", name_zh: "", rate: "1", status: "on" });
  const [existing, setExisting] = useState<CurrencyItem | null>(null);
  const baseCode = config?.currency?.base ?? "";
  const displayCode = config?.currency?.display || baseCode;
  const autoRateNow = config?.currency?.auto_rate !== false;
  const [base, setBase] = useState(baseCode);
  const [display, setDisplay] = useState(displayCode);
  const [autoRate, setAutoRate] = useState(autoRateNow);
  const [baseBusy, runBase] = useBusy();
  const [baseError, setBaseError] = useState("");
  useEffect(() => {
    setBase(config?.currency?.base ?? "");
    setDisplay(config?.currency?.display || config?.currency?.base || "");
    setAutoRate(config?.currency?.auto_rate !== false);
  }, [config?.currency?.base, config?.currency?.display, config?.currency?.auto_rate]);

  async function saveBase() {
    setBaseError("");
    await runBase(async () => {
      try {
        await riskyPost(
          "admin/currency/base",
          { base, display, auto_rate: autoRate },
          `设置本位币 ${base} / 前台展示币种 ${display}（汇率自动更新${autoRate ? "开" : "关"}）`,
        );
        await refresh();
      } catch (e) {
        setBaseError(errText(e));
      }
    });
  }

  function startEdit(c: CurrencyItem) {
    setExisting(c);
    setForm({
      code: c.code,
      symbol: c.symbol,
      name_zh: c.name_i18n?.zh ?? "",
      rate: perBase(c.rate_scaled),
      status: c.status,
    });
  }

  async function save() {
    setError("");
    const rate = Number(form.rate);
    if (!Number.isFinite(rate) || rate <= 0) { setError("汇率需为大于 0 的数字，例如 1500 表示 1 美元 = 1500 比索"); return; }
    try {
      await riskyPost("admin/currency/save", {
        code: form.code.toUpperCase(),
        symbol: form.symbol,
        // 币种 name_i18n 是整键替换保存：只带 zh 会把 en/ja/ko/es 名称抹掉，必须带着原行合并
        name_i18n: { ...(existing?.name_i18n ?? {}), zh: form.name_zh || form.code },
        rate_scaled: Math.round(rate * 1e6),
        status: form.status,
      }, `维护币种 ${form.code.toUpperCase()} 汇率 1 ${baseCode || "本位币"} = ${form.rate}`);
      setExisting(null);
      setForm({ code: "", symbol: "", name_zh: "", rate: "1", status: "on" });
      await refresh();
    } catch (e) {
      setError(errText(e));
    }
  }

  const on = currencies.filter((c) => c.status === "on");
  const editedBase = form.code.toUpperCase() === baseCode;
  const symbolOfCode = (code: string) => currencies.find((c) => c.code === code)?.symbol ?? "";
  const preview = (() => {
    const rate = Number(form.rate);
    return Number.isFinite(rate) && rate > 0 ? `${symbolOfCode(baseCode)}100.00 = ${symbolOfCode(form.code.toUpperCase())}${(100 * rate).toFixed(2)}` : "";
  })();
  const lastRateUpdate = currencies
    .filter((c) => c.code !== baseCode)
    .map((c) => Date.parse(c.updated_at ?? ""))
    .filter((t) => Number.isSafeInteger(t))
    .reduce((max, t) => Math.max(max, t), 0);
  const changed = base !== baseCode || display !== displayCode || autoRate !== autoRateNow;

  return (
    <div className="flex flex-col gap-4">
      <PageTitle
        title="币种与汇率"
        desc="所有商品价格、优惠券、余额都按「本位币」记账；买家看到的是「展示币种」按汇率换算后的金额。开启自动更新后，非本位币汇率每天按公开汇率源刷新一次；关掉后只用手填汇率。"
      />
      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex flex-col gap-3 border p-4">
        <div className="text-sm font-medium">记账与展示</div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="cu-base">记账本位币</Label>
            <select id="cu-base" className="h-9 rounded-md border bg-background px-2 text-sm" value={base} onChange={(e) => setBase(e.target.value)}>
              {on.map((c) => (
                <option key={c.code} value={c.code}>{c.symbol} {c.code}（{c.name_i18n?.zh ?? c.code}）</option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="cu-display">前台展示币种（未登录访客）</Label>
            <select id="cu-display" className="h-9 rounded-md border bg-background px-2 text-sm" value={display} onChange={(e) => setDisplay(e.target.value)}>
              {on.map((c) => (
                <option key={c.code} value={c.code}>{c.symbol} {c.code}（{c.name_i18n?.zh ?? c.code}）</option>
              ))}
            </select>
          </div>
          <Button disabled={baseBusy || !base || !display || !changed} onClick={() => void saveBase()}>
            {baseBusy ? "保存中…" : changed ? "保存" : "已是当前设置"}
          </Button>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input id="cu-auto" type="checkbox" className="size-4 accent-[var(--primary)]" checked={autoRate} onChange={(e) => setAutoRate(e.target.checked)} />
          汇率自动更新（以本位币为基准，每日一次）
        </label>
        <p className="text-xs text-muted-foreground">
          当前记账本位币 <b className="font-mono">{baseCode || "未设置"}</b>，未登录访客看到 <b className="font-mono">{displayCode || "未设置"}</b>；已登录买家看到自己账号的币种（该币种下架时回落本位币）。
          商品后台录入的价格一律是<b>本位币</b>；要换展示币种，只需把对应币种的汇率填对。
          <b>切换本位币后，原本位币的旧汇率会保留，请按新本位币重新填写它的汇率。</b>
          历史订单按下单时的币种与汇率快照展示，不受这里的改动影响。
        </p>
        <p className="text-xs text-muted-foreground">
          最近一次汇率更新：<b className="font-mono">{lastRateUpdate ? new Date(lastRateUpdate).toLocaleString("zh-CN", { hour12: false }) : "—"}</b>
          ；自动更新开启时，手填的非本位币汇率会在下一次更新时被覆盖，要固定手填价请先关掉自动更新。
        </p>
        {baseError && <p className="text-sm text-destructive">{baseError}</p>}
      </div>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>代码</TableHead><TableHead>符号</TableHead><TableHead>名称(zh)</TableHead>
            <TableHead>汇率</TableHead><TableHead>状态</TableHead><TableHead className="text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {currencies.map((c) => (
            <TableRow key={c.code}>
              <TableCell className="font-mono font-medium">
                {c.code}
                {c.code === displayCode && <Badge variant="secondary" className="ml-2">展示</Badge>}
              </TableCell>
              <TableCell>{c.symbol}</TableCell>
              <TableCell>{c.name_i18n?.zh ?? "—"}</TableCell>
              <TableCell className="font-mono">
                {c.code === baseCode ? "1 : 1（本位币）" : `1 ${baseCode} = ${perBase(c.rate_scaled)} ${c.code}`}
              </TableCell>
              <TableCell><Badge variant={c.status === "on" ? "secondary" : "destructive"}>{c.status}</Badge></TableCell>
              <TableCell className="text-right"><Button size="sm" variant="outline" onClick={() => startEdit(c)}>编辑</Button></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <div className="flex flex-wrap items-end gap-3 border p-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="cu-code">币种代码（3 大写）</Label>
          <Input id="cu-code" value={form.code} disabled={!!existing} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} maxLength={3} className="w-24" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="cu-symbol">符号</Label>
          <Input id="cu-symbol" value={form.symbol} onChange={(e) => setForm({ ...form, symbol: e.target.value })} maxLength={8} className="w-20" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="cu-name">中文名称</Label>
          <Input id="cu-name" value={form.name_zh} onChange={(e) => setForm({ ...form, name_zh: e.target.value })} className="w-32" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="cu-rate">1 {baseCode || "本位币"} = ? {form.code || "该币种"}</Label>
          <Input id="cu-rate" type="number" min="0" step="any" value={form.rate} disabled={editedBase}
            onChange={(e) => setForm({ ...form, rate: e.target.value })} className="w-36" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="cu-status">状态</Label>
          <select id="cu-status" className="h-9 rounded-md border bg-background px-2 text-sm" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
            <option value="on">on</option><option value="off">off</option>
          </select>
        </div>
        <Button disabled={busy} onClick={() => void save()}>{existing ? "保存修改" : "新增币种"}</Button>
        {existing && <Button variant="outline" onClick={() => { setExisting(null); setForm({ code: "", symbol: "", name_zh: "", rate: "1", status: "on" }); }}>取消</Button>}
        <p className="w-full text-xs text-muted-foreground">
          {editedBase
            ? "本位币对自身固定 1 : 1，无需填写汇率（保存时后端会自动归一）。"
            : `可填小数；例：1 美元 = 1500 比索就填 1500。${preview ? `换算预览：${preview}` : ""}`}
          {!editedBase && autoRate && " 自动更新开启时，这里手填的汇率会在下一次更新时被覆盖。"}
        </p>
      </div>
    </div>
  );
}
