// Vercel Node 函数共用的环境读取 + cron 客户端（搬家 Phase 3：后端从 Deno Deploy 迁到 Vercel）。
// 与 deploy/deno-deploy.ts 同口径，只是运行环境从 Deno 换成 Node：env 从 process.env 读，
// 权限完全由本仓库代码判定，RLS 对 anon 不放行政策 ⇒ 配了 service_role 就用它连库。
import { createClient } from "@supabase/supabase-js";

// 剥非 ASCII + trim：用户在 Vercel 面板粘贴 env 值时常带零宽/换行等不可见字符，
// 这类脏值会让 new URL / key 校验静默失败 ⇒ 全站 503，且报错原文不显示原因。
const clean = (value) => (typeof value === "string" ? value.replace(/[^\x20-\x7E]/g, "").trim() : value);

const rawEnv = (name) => clean(process.env[name]);

export const serviceKey = rawEnv("SUPABASE_SERVICE_ROLE_KEY") || "";

// 配了 service_role 时，SUPABASE_ANON_KEY 位置直接返回 service key（adapter 只按这一个键连库）。
// 没配 service key 时仍读真实 SUPABASE_ANON_KEY，行为与搬家前一致。
export function env(name) {
  return serviceKey && name === "SUPABASE_ANON_KEY" ? serviceKey : rawEnv(name);
}

// cron 专用：这里刻意只看 service key——anon key 在“默认拒绝”的策略下能让 cron
// 返回成功却一行都读不到，那种静默空跑比让 Vercel 记录一次失败更危险。
export function cronClient() {
  if (!serviceKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY 未配置");
  const url = (rawEnv("SUPABASE_URL") || "").replace(/\/+$/, "");
  if (!/^https?:\/\/[^/?#]+$/.test(url)) throw new Error("SUPABASE_URL 不是纯 origin");
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
