// 实名认证页（文档U 档A：后台人工核对证件，无任何第三方 KYC/OCR 出网调用）
// 只做三件事：显示当前状态卡、提交一笔申请（KY1）、撤销正在审核的那笔（KY3）。
// 证件明文永不入库（函数侧只留 masked + 摘要），所以这里的表单值也不写进任何缓存。
import { useEffect, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { ApiError, call, newIdem, uploadImageKey } from "../api";
import { Link, RedirectTo, useQuery } from "../router";
import { useSite } from "../site";
import { fmtDate, shopErr } from "../trade";
import { CartLoading } from "../components/CartLoading";
import { SubHeader } from "../components/SubHeader";
import { KYC_DOC_TYPES, docTypeLabel, kycErrText, kycStatusText, type KycLatest, type KycMine, type KycStatus } from "../kyc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// 与函数侧 kyc.mjs 的校验正则保持一致（前端只做即时反馈，后端仍是权威）
const NAME_RE = /^[A-Za-z][A-Za-z .'-]{1,59}$/;
const ID_NO_RE = /^[A-Za-z0-9]{5,32}$/;
const COUNTRY_RE = /^[A-Za-z][A-Za-z .'-]{1,59}$/;

type Picked = { key: string; preview: string } | null;

const STATUS_CLASS: Record<KycStatus, string> = {
  UNVERIFIED: "border border-muted-foreground/40 text-muted-foreground",
  PENDING: "border border-amber-500/60 text-amber-700",
  APPROVED: "border border-primary text-primary",
  REJECTED: "border border-destructive/60 text-destructive",
};

function Field({ id, label, children, hint }: { id: string; label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function DocPicker({ id, label, picked, busy, onPick, onClear }: {
  id: string; label: string; picked: Picked; busy: boolean; onPick: (e: ChangeEvent<HTMLInputElement>) => void; onClear: () => void;
}) {
  const { t } = useSite();
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-3">
        <label
          htmlFor={`${id}-file`}
          className="grid h-20 w-28 shrink-0 cursor-pointer place-items-center overflow-hidden border bg-muted text-center text-xs text-muted-foreground hover:bg-accent"
        >
          {picked?.preview ? (
            <img src={picked.preview} alt="" className="size-full object-cover" />
          ) : busy ? (
            <span>{t("kyc.uploading", "上传中…")}</span>
          ) : (
            <span>{t("kyc.pick_image", "选择图片")}</span>
          )}
        </label>
        <input id={`${id}-file`} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={onPick} disabled={busy} />
        {picked && (
          <Button type="button" variant="ghost" size="sm" onClick={onClear}>{t("kyc.remove", "移除")}</Button>
        )}
      </div>
    </div>
  );
}

export function RealNamePage() {
  const { user, ready, refresh, t, tf } = useSite();
  const query = useQuery();
  const [mine, setMine] = useState<KycMine | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [uploadBusy, setUploadBusy] = useState<"front" | "back" | null>(null);
  const [docType, setDocType] = useState(KYC_DOC_TYPES[0].value);
  const [realName, setRealName] = useState("");
  const [idNumber, setIdNumber] = useState("");
  const [country, setCountry] = useState("");
  const [birth, setBirth] = useState("");
  const [front, setFront] = useState<Picked>(null);
  const [back, setBack] = useState<Picked>(null);

  useEffect(() => {
    if (!user) return;
    let alive = true;
    setLoading(true);
    call<KycMine>("kyc/mine", { token: "user" })
      .then((r) => { if (alive) setMine(r); })
      .catch((e: unknown) => { if (alive) setError(shopErr(e)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [user]);

  // 离开页面时释放本地预览的 blob 地址（key 在函数侧，不受影响）
  useEffect(() => () => {
    if (front) URL.revokeObjectURL(front.preview);
    if (back) URL.revokeObjectURL(back.preview);
  }, [front, back]);

  if (!ready) return <div className="grid place-items-center py-14"><CartLoading label={t("me.loading", "正在加载账户信息…")} /></div>;
  if (!user) return <RedirectTo to="/login" />;

  const status: KycStatus = mine?.status ?? "UNVERIFIED";
  const latest: KycLatest | null = mine?.latest ?? null;
  const attemptsLeft = mine ? Math.max(mine.attempts_limit - mine.attempts_used, 0) : 0;
  const showForm = Boolean(mine?.enabled) && (status === "UNVERIFIED" || status === "REJECTED") && attemptsLeft > 0;
  // 闸门引导：从提现卡或分期结算跳过来时，先说清「为什么现在要填这个」
  const gateFrom = query.from === "withdraw" ? "withdraw" : query.from === "installment" ? "installment" : "";

  async function pick(which: "front" | "back", e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadBusy(which);
    setError("");
    try {
      const key = await uploadImageKey(file, "kycdocs", "user");
      const preview = URL.createObjectURL(file);
      const setter = which === "front" ? setFront : setBack;
      setter((prev) => { if (prev) URL.revokeObjectURL(prev.preview); return { key, preview }; });
    } catch (err) {
      setError(err instanceof ApiError ? kycErrText(err.code, t) || shopErr(err) : shopErr(err));
    } finally {
      setUploadBusy(null);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setNotice("");
    // 客户端预检只为省一次往返，函数侧 kycSubmit 才是权威
    if (!NAME_RE.test(realName.trim())) { setError(t("kyc.err.name", "姓名请用证件上的拉丁拼写，2–60 个字符")); return; }
    if (!ID_NO_RE.test(idNumber.trim())) { setError(t("kyc.err.id", "证件号为 5–32 位字母或数字")); return; }
    if (!COUNTRY_RE.test(country.trim())) { setError(t("kyc.err.country", "请填写证件签发国家")); return; }
    if (!front) { setError(t("kyc.err.need_front", "请上传证件照片")); return; }
    setBusy(true);
    try {
      await call("kyc/submit", {
        method: "POST", token: "user", idem: newIdem(),
        body: {
          doc_type: docType,
          real_name: realName.trim(),
          id_number: idNumber.trim(),
          issuing_country: country.trim(),
          birth_date: birth || null,
          doc_front_key: front.key,
          doc_back_key: back?.key ?? null,
        },
      });
      setRealName(""); setIdNumber(""); setCountry(""); setBirth("");
      setFront((p) => { if (p) URL.revokeObjectURL(p.preview); return null; });
      setBack((p) => { if (p) URL.revokeObjectURL(p.preview); return null; });
      setNotice(t("kyc.submitted", "已提交，后台人工审核通过后会通知你"));
      const r = await call<KycMine>("kyc/mine", { token: "user" }).catch(() => null);
      if (r) setMine(r);
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? kycErrText(err.code, t) || shopErr(err) : shopErr(err));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!latest) return;
    setError("");
    setBusy(true);
    try {
      await call("kyc/cancel", { method: "POST", token: "user", idem: newIdem(), body: { id: latest.id, confirm: true } });
      setNotice(t("kyc.cancelled", "已撤销，本次申请不计入驳回"));
      const r = await call<KycMine>("kyc/mine", { token: "user" }).catch(() => null);
      if (r) setMine(r);
    } catch (err) {
      setError(err instanceof ApiError ? kycErrText(err.code, t) || shopErr(err) : shopErr(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 px-4 py-6">
      <SubHeader
        title={t("kyc.title", "实名认证")}
        extra={latest ? <span className={`border px-1.5 py-0.5 text-[11px] ${STATUS_CLASS[status]}`}>{kycStatusText(status, t)}</span> : null}
      />

      {loading && <div className="grid place-items-center py-14"><CartLoading label={t("kyc.loading", "正在加载认证状态…")} /></div>}

      {!loading && !mine?.enabled && (
        <p className="border bg-card px-4 py-6 text-center text-sm text-muted-foreground">{t("kyc.closed", "实名认证当前未开放。")}</p>
      )}

      {!loading && gateFrom && (
        <p className="border border-primary/40 bg-primary/5 px-4 py-3 text-sm">
          {gateFrom === "withdraw" ? t("kyc.gate_withdraw", "提现需先完成实名认证。") : t("kyc.gate_installment", "分期下单需先完成实名认证。")}
        </p>
      )}

      {!loading && mine?.enabled && latest && (
        <section className="border bg-card">
          <h2 className="border-b bg-muted/40 px-4 py-2.5 text-sm font-semibold">
            {tf("kyc.latest_title", { n: String(attemptsLeft) }, "最近一次申请（剩余 {n} 次提交机会）")}
          </h2>
          <dl className="divide-y text-sm">
            {[
              [t("kyc.field_status", "状态"), kycStatusText(status, t)],
              [t("kyc.field_doc_type", "证件类型"), docTypeLabel(latest.doc_type, t)],
              [t("kyc.field_name", "姓名"), latest.name_masked],
              [t("kyc.field_id_no", "证件号"), latest.id_number_masked],
              [t("kyc.field_country", "签发国家"), latest.issuing_country],
              ...(latest.birth_date ? [[t("kyc.field_birth", "出生日期"), fmtDate(latest.birth_date)]] : []),
              [t("kyc.field_submitted", "提交时间"), fmtDate(latest.created_at)],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <dt className="shrink-0 text-muted-foreground">{k}</dt>
                <dd className="min-w-0 break-words text-right">{v}</dd>
              </div>
            ))}
          </dl>
          {status === "REJECTED" && latest.review_note && (
            <p className="border-t px-4 py-3 text-sm text-destructive">{tf("kyc.reject_note", { note: latest.review_note }, "驳回原因：{note}")}</p>
          )}
          {status === "APPROVED" && (
            <p className="border-t px-4 py-3 text-xs text-muted-foreground">{t("kyc.approved_note", "认证已通过，证件原图已按约定删除。")}</p>
          )}
          {status === "PENDING" && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
              <p className="text-xs text-muted-foreground">{t("kyc.pending_note", "后台人工核对，一般 1 个工作日内出结果；期间可撤销。")}</p>
              <Button type="button" variant="ghost" size="sm" onClick={() => void cancel()} disabled={busy}>{t("kyc.cancel", "撤销申请")}</Button>
            </div>
          )}
        </section>
      )}

      {!loading && mine?.enabled && attemptsLeft === 0 && status !== "APPROVED" && (
        <p className="border bg-card px-4 py-4 text-sm">
          {t("kyc.used_up", "提交次数已用完。")}{" "}
          <Link to="/me/support" className="text-primary underline">{t("kyc.contact_support", "联系在线客服")}</Link>
        </p>
      )}

      {error && <p className="border border-destructive/50 bg-destructive/5 px-4 py-3 text-sm text-destructive">{error}</p>}
      {notice && <p className="border border-primary/40 px-4 py-3 text-sm text-primary">{notice}</p>}

      {showForm && (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4 border bg-card p-4">
          <h2 className="text-sm font-semibold">{status === "REJECTED" ? t("kyc.resubmit", "重新提交") : t("kyc.start", "提交认证申请")}</h2>

          <Field id="ky-type" label={t("kyc.label_doc_type", "证件类型")}>
            <select
              id="ky-type"
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={docType}
              onChange={(e) => setDocType(e.target.value)}
            >
              {KYC_DOC_TYPES.map((d) => <option key={d.value} value={d.value}>{t(d.key, d.zh)}</option>)}
            </select>
          </Field>

          <Field id="ky-name" label={t("kyc.label_name", "证件姓名（拉丁拼写）")} hint={t("kyc.name_hint", "按证件上的拼音/英文填写，只需字母、空格与连字符。")}>
            <Input id="ky-name" value={realName} onChange={(e) => setRealName(e.target.value)} maxLength={60} autoComplete="off" />
          </Field>

          <Field id="ky-id" label={t("kyc.label_id_no", "证件号")} hint={t("kyc.id_hint", "仅用于后台核对，系统只保存打码后的形态。")}>
            <Input id="ky-id" value={idNumber} onChange={(e) => setIdNumber(e.target.value)} maxLength={32} autoComplete="off" />
          </Field>

          <Field id="ky-country" label={t("kyc.label_country", "签发国家/地区")}>
            <Input id="ky-country" value={country} onChange={(e) => setCountry(e.target.value)} maxLength={60} autoComplete="off" />
          </Field>

          <Field id="ky-birth" label={t("kyc.label_birth", "出生日期（选填）")}>
            <Input id="ky-birth" type="date" value={birth} onChange={(e) => setBirth(e.target.value)} max={new Date().toISOString().slice(0, 10)} />
          </Field>

          <DocPicker id="ky-front" label={t("kyc.label_front", "证件正面")} picked={front} busy={uploadBusy === "front"} onPick={(e) => void pick("front", e)} onClear={() => setFront((p) => { if (p) URL.revokeObjectURL(p.preview); return null; })} />
          <DocPicker id="ky-back" label={t("kyc.label_back", "证件反面（护照可留空）")} picked={back} busy={uploadBusy === "back"} onPick={(e) => void pick("back", e)} onClear={() => setBack((p) => { if (p) URL.revokeObjectURL(p.preview); return null; })} />

          <p className="text-xs text-muted-foreground">{t("kyc.privacy_note", "照片只用于本次人工核对：通过后当场删除原图，驳回后保留有限天数用于复核，不作他用。")}</p>

          <Button type="submit" className="w-full" disabled={busy || uploadBusy !== null}>
            {busy ? t("common.processing", "处理中…") : t("kyc.submit", "提交审核")}
          </Button>
        </form>
      )}
    </div>
  );
}
