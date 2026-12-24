// T11 自动汇率：以站点本位币为基准，每日从 open.er-api.com 拉一次各开通币种汇率并写回 currencies.rate_scaled。
// 免费源无 Key、每日更新；拉取失败或返回异常时保留旧汇率，不阻断其余任务。
import { AppError } from "./errors.mjs";
import { getMergedConfig } from "./config.mjs";

const FX_ENDPOINT = "https://open.er-api.com/v6/latest/";
const REFRESH_INTERVAL_MS = 18 * 3600 * 1000;
const FETCH_TIMEOUT_MS = 8000;

export async function taskRefreshExchangeRates(supabase, nowMs) {
  const { config } = await getMergedConfig(supabase);
  if (config.currency?.auto_rate === false) return 0;
  const base = String(config.currency?.base ?? "").toUpperCase();
  if (!base) return 0;

  const { data, error } = await supabase.from("currencies")
    .select("code,rate_scaled,status,updated_at").eq("status", "on").neq("code", base);
  if (error) throw new AppError(500, "internal_error");
  const rows = data ?? [];
  if (!rows.length) return 0;

  // 节流以「最新一次汇率写入」为准：成功后所有行都会被刷新，因此无需额外状态表
  const latest = rows.reduce((max, row) => {
    const t = Date.parse(row.updated_at ?? 0);
    return Number.isSafeInteger(t) && t > max ? t : max;
  }, 0);
  if (latest && nowMs - latest < REFRESH_INTERVAL_MS) return 0;

  const rates = await fetchRates(base);
  const at = new Date(nowMs).toISOString();
  let updated = 0;
  for (const row of rows) {
    const code = String(row.code ?? "").toUpperCase();
    const rate = Number(rates[code]);
    if (!Number.isFinite(rate) || rate <= 0) continue;
    const scaled = Math.round(rate * 1e6);
    if (!Number.isSafeInteger(scaled) || scaled < 1 || scaled > 1e15) continue;
    const { error: upErr } = await supabase.from("currencies")
      .update({ rate_scaled: scaled, updated_at: at }).eq("code", code).eq("status", "on");
    if (!upErr) updated += 1;
  }
  return updated;
}

async function fetchRates(base) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${FX_ENDPOINT}${encodeURIComponent(base)}`, { signal: controller.signal });
    if (!res.ok) throw new AppError(502, "fx_unavailable");
    const body = await res.json().catch(() => null);
    if (!body || body.result !== "success" || body.base_code !== base
      || !body.rates || typeof body.rates !== "object") {
      throw new AppError(502, "fx_unavailable");
    }
    return body.rates;
  } catch (error) {
    if (error?.code === "fx_unavailable") throw error;
    throw new AppError(502, "fx_unavailable");
  } finally {
    clearTimeout(timer);
  }
}
