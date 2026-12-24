// 后台实名认证审核 AN-KY1/AN-KY2/AN-KY3/AN-KY4（文档U，档A 人工核对）：队列 + 详情看证件图 + 通过/驳回。
// 姓名与证件号后端只落脱敏值与摘要，明文永不到达本页面；证件图是详情接口现取的私有签名地址。
// ⚠ 通过当刻后端即删除原图（U16），故未核对图片前不要点「审核通过」。
import { useCallback, useEffect, useState } from "react";
import { call } from "../../api";
import { useAdmin } from "../AdminAuth";
import { PageTitle, errText, isConfirmCancel, riskyPost } from "../ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtTime } from "../../trade";

const STATUS_TEXT: Record<string, string> = { UNVERIFIED: "未提交", PENDING: "待审核", APPROVED: "已通过", REJECTED: "已驳回" };
const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline"> = {
  PENDING: "secondary", APPROVED: "default", REJECTED: "outline",
};
const DOC_TYPE_TEXT: Record<string, string> = {
  passport: "护照", national_id: "身份证/国民身份证", driver_license: "驾照",
};
const TABS: Array<[string, string]> = [["", "全部"], ["PENDING", "待审核"], ["APPROVED", "已通过"], ["REJECTED", "已驳回"]];

interface KycUser { id: string; username: string; nickname: string; email: string | null; phone: string | null; currency_code: string; balance: number; status: string }
interface KycRow {
  id: string; status: string; doc_type: string; issuing_country: string;
  name_masked: string; id_number_masked: string; birth_date: string | null;
  has_docs: boolean; review_note: string | null; reviewed_at: string | null; created_at: string;
  user?: KycUser | null; duplicate_id?: boolean;
}
interface ListPage { offset: number; limit: number; has_more: boolean; next_offset: number | null; items: KycRow[] }
interface DetailResult extends KycRow {
  doc_urls: Array<{ key: string; url: string | null }>;
  duplicates: Array<{ id: string; status: string; created_at: string; user: Pick<KycUser, "id" | "username" | "nickname"> | null }>;
}

function KycBadge({ status }: { status: string }) {
  return <Badge variant={STATUS_VARIANT[status] ?? "outline"}>{STATUS_TEXT[status] ?? status}</Badge>;
}

function ApproveForm({ id, onDone }: { id: string; onDone: (msg: string) => void }) {
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-lg border bg-muted/30 p-3">
      <span className="flex flex-col gap-1">
        <Label htmlFor="kyc-approve-note">备注（选填，买家可见）</Label>
        <Input id="kyc-approve-note" className="h-8 w-52" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
      </span>
      <Button
        size="sm" disabled={busy}
        onClick={async () => {
          setBusy(true); setError("");
          try {
            const r = await riskyPost<{ docs_removed?: number }>("admin/kyc/approve", {
              id, review_note: note.trim() || undefined,
            }, "确认证件与本人一致，通过并删除原图");
            onDone(r?.docs_removed ? "已通过：证件原图已删除" : "已通过（原图删除未成功，稍后由存储侧补删，审计已记录）");
          } catch (e) {
            if (!isConfirmCancel(e)) setError(errText(e));
          } finally { setBusy(false); }
        }}
      >审核通过</Button>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </div>
  );
}

function RejectForm({ id, onDone }: { id: string; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3">
      <span className="flex flex-col gap-1">
        <Label htmlFor="kyc-reason">驳回原因（≥2 字，买家可见并可重新提交）</Label>
        <Input id="kyc-reason" className="h-8 w-64" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
      </span>
      <Button
        size="sm" variant="outline" className="text-destructive" disabled={busy || reason.trim().length < 2}
        onClick={async () => {
          setBusy(true); setError("");
          try {
            await riskyPost("admin/kyc/reject", { id, review_note: reason.trim() }, "驳回该实名申请");
            onDone("已驳回：买家可重新提交，原图按保留期留存备查");
          } catch (e) {
            if (!isConfirmCancel(e)) setError(errText(e));
          } finally { setBusy(false); }
        }}
      >驳回申请</Button>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </div>
  );
}

function Detail({ kycId, onBack, onChanged }: { kycId: string; onBack: () => void; onChanged: () => void }) {
  const [data, setData] = useState<DetailResult | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await call<DetailResult>("admin/kyc/detail", { token: "admin", query: { id: kycId } }));
      setError("");
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [kycId]);
  useEffect(() => { void load(); }, [load]);

  if (loading && !data) return <p className="text-sm text-muted-foreground">实名申请详情加载中…</p>;
  if (!data) return <p className="text-sm text-destructive">{error || "实名申请不存在"}</p>;

  const pending = data.status === "PENDING";

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          <span className="font-mono text-sm">{data.id}</span>
          <KycBadge status={data.status} />
          <span className="text-xs font-normal text-muted-foreground">{DOC_TYPE_TEXT[data.doc_type] ?? data.doc_type}</span>
          {data.duplicate_id && <Badge variant="outline">同证件号多账号</Badge>}
        </CardTitle>
        <Button size="sm" variant="ghost" onClick={onBack}>返回列表</Button>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error && <p className="text-sm text-destructive">{error}</p>}
        {notice && <p className="text-sm text-primary">{notice}</p>}

        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <p className="font-medium">申报信息（仅脱敏值）</p>
            <p className="text-muted-foreground">姓名 {data.name_masked}</p>
            <p className="text-muted-foreground">证件号 {data.id_number_masked}</p>
            <p className="text-muted-foreground">签发国家 {data.issuing_country}</p>
            {data.birth_date && <p className="text-muted-foreground">出生日期 {data.birth_date}</p>}
            <p className="text-muted-foreground">提交于 {fmtTime(data.created_at)}</p>
            {data.reviewed_at && <p className="text-muted-foreground">处理于 {fmtTime(data.reviewed_at)}</p>}
            {data.review_note && (
              <p className={data.status === "REJECTED" ? "text-destructive" : "text-muted-foreground"}>审核备注：{data.review_note}</p>
            )}
          </div>
          <div className="flex flex-col gap-1">
            <p className="font-medium">申请人</p>
            <p className="text-muted-foreground">{data.user ? `${data.user.nickname}（${data.user.username}）` : data.id}</p>
            {data.user && <p className="text-muted-foreground">邮箱 {data.user.email ?? "—"} · 手机 {data.user.phone ?? "—"}</p>}
            {data.user && <p className="text-muted-foreground">账号状态 {data.user.status === "active" ? "正常" : "已禁用"}</p>}
            {!!data.duplicates.length && (
              <div className="mt-1 flex flex-col gap-0.5">
                <p className="font-medium">同一证件号的其他申请</p>
                {data.duplicates.map((d) => (
                  <p key={d.id} className="text-xs text-muted-foreground">
                    {d.user ? `${d.user.nickname}（${d.user.username}）` : d.id.slice(0, 8)} · {STATUS_TEXT[d.status] ?? d.status} · {fmtTime(d.created_at)}
                  </p>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">证件照片</p>
          {data.doc_urls.length ? (
            <div className="flex flex-wrap gap-3">
              {data.doc_urls.map((d, i) => (
                <figure key={d.key} className="w-40 border p-1">
                  {d.url
                    ? <img src={d.url} alt={`证件图 ${i + 1}`} className="w-full object-contain" loading="lazy" referrerPolicy="no-referrer" />
                    : <div className="grid h-28 place-items-center text-xs text-muted-foreground">图片已删除或不可读</div>}
                  <figcaption className="truncate pt-1 text-[10px] text-muted-foreground">{i === 0 ? "正面" : "反面"} · {d.key}</figcaption>
                </figure>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">本单已无可读证件图（通过即删，或原图已被清理）。</p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">可执行操作</p>
          {pending ? (
            <div className="flex flex-col gap-2">
              <p className="text-xs text-muted-foreground">请先放大核对证件照片与申报姓名/证件号是否一致：点「审核通过」后原图立即删除且无法找回；如需重新核对请选「驳回」并写清原因。</p>
              <ApproveForm id={data.id} onDone={(msg) => { setNotice(msg); onChanged(); void load(); }} />
              <RejectForm id={data.id} onDone={(msg) => { setNotice(msg); onChanged(); void load(); }} />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {data.status === "APPROVED" ? "已通过，证件原图已按承诺删除，单据终结。" : "已驳回，买家可重新提交，原图在保留期内仍可复查。"}
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default function AdminKycPage() {
  const { has } = useAdmin();
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<KycRow[] | null>(null);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<{ has_more: boolean; next_offset: number | null }>({ has_more: false, next_offset: null });
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setError("");
    call<ListPage>("admin/kycs", { token: "admin", query: { status: status || undefined, offset } })
      .then((r) => {
        if (!alive) return;
        setRows(r.items);
        setPage({ has_more: r.has_more, next_offset: r.next_offset });
      })
      .catch((e: unknown) => { if (alive) { setRows([]); setError(errText(e)); } });
    return () => { alive = false; };
  }, [status, offset, tick]);

  if (!has("kyc.review")) {
    return <p className="text-sm text-muted-foreground">当前账号缺少实名认证审核权限（kyc.review）。</p>;
  }

  if (openId) {
    return (
      <div className="flex flex-col gap-4">
        <PageTitle title="实名认证申请详情" desc="⚠ 高危：审核通过即删除证件原图 / 驳回需写原因（二次确认并写入审计）" />
        <Detail kycId={openId} onBack={() => setOpenId(null)} onChanged={() => setTick((t) => t + 1)} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageTitle title="实名认证" desc="买家提交的证件申请（待审核）：人工核对照片与申报信息后通过或驳回。姓名/证件号只存脱敏值，同一证件号被多个账号使用会标红提示" />

      <div className="flex flex-wrap items-center gap-2">
        {TABS.map(([key, label]) => (
          <Button key={key || "all"} size="sm" variant={status === key ? "default" : "outline"} onClick={() => { setStatus(key); setOffset(0); }}>
            {label}
          </Button>
        ))}
        <Button size="sm" variant="ghost" onClick={() => setTick((t) => t + 1)}>刷新</Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>买家</TableHead><TableHead>证件类型</TableHead><TableHead>姓名</TableHead>
              <TableHead>证件号</TableHead><TableHead>签发国</TableHead><TableHead>状态</TableHead>
              <TableHead>提交时间</TableHead><TableHead>操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(rows ?? []).map((r) => (
              <TableRow key={r.id}>
                <TableCell className="text-sm">{r.user?.nickname ?? "—"}
                  <div className="text-xs text-muted-foreground">{r.user?.username ?? r.id.slice(0, 8)}</div>
                </TableCell>
                <TableCell className="text-sm">
                  {DOC_TYPE_TEXT[r.doc_type] ?? r.doc_type}
                  {!r.has_docs && <div className="text-xs text-muted-foreground">无可读图片</div>}
                </TableCell>
                <TableCell className="text-sm font-mono text-xs">{r.name_masked}</TableCell>
                <TableCell className="text-sm">
                  <span className="font-mono text-xs">{r.id_number_masked}</span>
                  {r.duplicate_id && <div className="text-xs text-destructive">同证件号多账号</div>}
                </TableCell>
                <TableCell className="text-sm">{r.issuing_country}</TableCell>
                <TableCell><KycBadge status={r.status} /></TableCell>
                <TableCell className="text-xs text-muted-foreground">{fmtTime(r.created_at)}</TableCell>
                <TableCell>
                  <Button size="sm" variant="ghost" onClick={() => setOpenId(r.id)}>{r.status === "PENDING" ? "审核" : "详情"}</Button>
                </TableCell>
              </TableRow>
            ))}
            {!rows?.length && (
              <TableRow>
                <TableCell colSpan={8} className="py-8 text-center text-muted-foreground">{rows ? "没有实名申请" : error || "加载中…"}</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center gap-3 text-sm">
        <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 20))}>上一页</Button>
        <span className="text-muted-foreground">第 {Math.floor(offset / 20) + 1} 页</span>
        <Button size="sm" variant="outline" disabled={!page.has_more || page.next_offset === null} onClick={() => setOffset(page.next_offset ?? offset + 20)}>下一页</Button>
      </div>
    </div>
  );
}
