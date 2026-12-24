// Storage 适配层（文档S §7 的 C 类缺口）。
// 平台注入模块 ./_qoder/storage.mjs 不在仓库里，脱离平台后必然 import 失败，所以搬家前先把这条分支补出来。
// 契约与平台模块逐字一致，files.mjs 的调用点因此一行不动：
//   upload(key, bytes, {contentType}) → 服务 JSON，失败即 throw（不存在 { data, error } 包装）
//   createSignedUrl(key, ttl)        → { signedUrl }
//   remove([key])                    → 服务 JSON
// 只实现这三个方法：全仓库没有 download 调用点（文档S §7 同一口径），不预先补没用的接口。
// 后端选择：MALL_STORAGE_BACKEND=r2 → R2（Cloudflare）；=supabase → Supabase；
// 不配 ⇒ 走平台模块（旧平台行为）。配了但凭据不合法 ⇒ 同一个 503，绝不静默回落。
import { createHash, createHmac } from "node:crypto";
import { AppError } from "./errors.mjs";

// 环境变量在 Deno（两种入口都是）读 Deno.env，本地 node 冒烟读 process.env。
// 读不到一律按「未配置」处理：Deno 缺 --allow-env 时 Deno.env.get 会 throw，这里必须吞掉。
export function envValue(name) {
  try {
    const fromDeno = globalThis.Deno?.env?.get?.(name);
    if (fromDeno !== undefined && fromDeno !== "") return fromDeno;
    return globalThis.process?.env?.[name];
  } catch {
    return undefined;
  }
}

const BUCKET_SHAPE = /^[a-z0-9][a-z0-9._-]{1,62}[a-z0-9]$/;
const unavailable = () => new AppError(503, "internal_error", "文件存储运行时不可用");

// 逐段编码：既挡住 ../ 这类越权路径，又保留 products/<uuid>.webp 的层级。
function encodeKey(key) {
  const parts = String(key).split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw new Error("storage_key_invalid");
  return parts.map((part) => encodeURIComponent(part)).join("/");
}

// files.mjs 的 signUrl 靠错误文案把「对象不存在」分流成 404、其余留 502，
// 所以这里必须把 404 写成它能识别的样子，不能只丢一个 status。
function providerError(status, text) {
  const missing = status === 404 || /not\s*found|does\s*not\s*exist|no\s*such/i.test(text);
  return missing ? new Error(`storage object not found (${status})`) : new Error(`storage_http_${status} ${text.slice(0, 160)}`);
}

export function supabaseStorage() {
  const raw = String(envValue("SUPABASE_URL") ?? "").trim().replace(/\/+$/, "");
  // 后端持 service key 直连（既定方案）；没配则回落 anon key，与数据库侧同一口径。
  const token = String(envValue("SUPABASE_SERVICE_ROLE_KEY") || envValue("SUPABASE_ANON_KEY") || "").trim();
  const bucket = String(envValue("MALL_STORAGE_BUCKET") ?? "").trim();
  let origin;
  try {
    origin = new URL(raw);
  } catch {
    throw unavailable();
  }
  if (!["http:", "https:"].includes(origin.protocol) || origin.pathname !== "/"
    || origin.username || origin.password || origin.search || origin.hash
    || !token || !BUCKET_SHAPE.test(bucket)) throw unavailable();

  const root = `${origin.origin}/storage/v1/object`;
  const auth = { apikey: token, authorization: `Bearer ${token}` };
  const read = async (response) => {
    const text = await response.text().catch(() => "");
    if (!response.ok) throw providerError(response.status, text);
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text };
    }
  };

  return {
    async upload(key, bytes, options) {
      const response = await globalThis.fetch(`${root}/${bucket}/${encodeKey(key)}`, {
        method: "POST",
        // 对象键里已含 uuid，不存在同名覆盖的正当场景，所以 upsert 关死。
        headers: { ...auth, "content-type": String(options?.contentType ?? "application/octet-stream"), "x-upsert": "false" },
        body: bytes,
      });
      return read(response);
    },
    async createSignedUrl(key, ttlSeconds) {
      const response = await globalThis.fetch(`${root}/sign/${bucket}/${encodeKey(key)}`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ expiresIn: Number(ttlSeconds) }),
      });
      const payload = await read(response);
      // 服务端字段名是 signedURL，平台契约是 signedUrl ⇒ 归一发生在这一层，不在 files.mjs。
      const url = payload?.signedURL ?? payload?.signedUrl ?? null;
      if (!url) throw new Error("storage_sign_empty");
      // Supabase 的 sign 接口返回的是相对路径（/object/sign/<桶>/<键>?token=…），老平台同源可解；
      // 独立域名部署后前端会按自身 origin 解析这条路径而 404（Vercel 没有 /object/sign 路由）。
      // 故在此补成 Supabase 自己的绝对地址：与上面 minting 用的 POST 路径同形（${root}/sign/… + ?token=）。
      // 已是绝对 URL（某些 SDK 版本直接给全址）则原样返回。
      const text = String(url);
      const signed = /^https?:\/\//i.test(text)
        ? text
        : `${origin.origin}/storage/v1${text.startsWith("/") ? text : `/${text}`}`;
      return { signedUrl: signed };
    },
    async remove(keys) {
      const response = await globalThis.fetch(`${root}/${bucket}`, {
        method: "DELETE",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ prefixes: (Array.isArray(keys) ? keys : [keys]).map((k) => String(k)) }),
      });
      return read(response);
    },
  };
}

// —— R2（Cloudflare S3 兼容端点）：SigV4 自签名，不引 SDK（零新依赖，凭据只走 Vercel 环境变量）——
// env：R2_ACCOUNT_ID（32 位十六进制）/ R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / MALL_STORAGE_BUCKET（与
// supabase 后端共用：R2 桶取名 mall-assets 即可零改动切换）。region 固定 "auto"、service 固定 "s3"。
export function r2Storage() {
  const accountId = String(envValue("R2_ACCOUNT_ID") ?? "").trim();
  const accessKey = String(envValue("R2_ACCESS_KEY_ID") ?? "").trim();
  const secretKey = String(envValue("R2_SECRET_ACCESS_KEY") ?? "").trim();
  const bucket = String(envValue("MALL_STORAGE_BUCKET") ?? "").trim();
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !accessKey || !secretKey || !BUCKET_SHAPE.test(bucket)) {
    throw unavailable();
  }
  const host = `${accountId.toLowerCase()}.r2.cloudflarestorage.com`;
  const endpoint = (path) => `https://${host}${path}`;

  const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
  const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
  const amzDate = (ms = Date.now()) => {
    const d = new Date(ms);
    const p = (n, w = 2) => String(n).padStart(w, "0");
    return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  };
  const signingKey = (shortDate) =>
    hmac(hmac(hmac(hmac(`AWS4${secretKey}`, shortDate), "auto"), "s3"), "aws4_request");

  // header 签名（PUT / DELETE / HEAD）。canonical 请求逐字对 SigV4 规范：
  // METHOD\n URI\n 空query\n 逐个 canonical header（各带\n）\n signedHeaders\n payloadHash
  function signHeaders(method, path, payloadHash, extraHeaders = {}) {
    const amz = amzDate();
    const scope = `${amz.slice(0, 8)}/auto/s3/aws4_request`;
    const headers = { host, "x-amz-content-sha256": payloadHash, "x-amz-date": amz };
    const canonical = [
      method, path, "",
      Object.entries(headers).map(([k, v]) => `${k}:${v}\n`).join(""),
      Object.keys(headers).join(";"),
      payloadHash,
    ].join("\n");
    const toSign = ["AWS4-HMAC-SHA256", amz, scope, sha256Hex(canonical)].join("\n");
    const signature = createHmac("sha256", signingKey(amz.slice(0, 8))).update(toSign).digest("hex");
    return {
      url: endpoint(path),
      headers: {
        ...extraHeaders,
        ...headers,
        authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${Object.keys(headers).join(";")}, Signature=${signature}`,
      },
    };
  }

  // 预签名 query GET（浏览器直拉图片用）。注意 X-Amz-Credential 里的 / 也要编码。
  function presignGet(path, ttlSeconds) {
    const amz = amzDate();
    const scope = `${amz.slice(0, 8)}/auto/s3/aws4_request`;
    const expires = Math.min(604800, Math.max(1, Math.floor(Number(ttlSeconds) || 300)));
    const params = [
      ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
      ["X-Amz-Credential", `${accessKey}/${scope}`],
      ["X-Amz-Date", amz],
      ["X-Amz-Expires", String(expires)],
      ["X-Amz-SignedHeaders", "host"],
    ];
    const query = params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
    const canonical = ["GET", path, query, `host:${host}\n`, "host", "UNSIGNED-PAYLOAD"].join("\n");
    const toSign = ["AWS4-HMAC-SHA256", amz, scope, sha256Hex(canonical)].join("\n");
    const signature = createHmac("sha256", signingKey(amz.slice(0, 8))).update(toSign).digest("hex");
    return `${endpoint(path)}?${query}&X-Amz-Signature=${signature}`;
  }

  async function read(response) {
    const text = await response.text().catch(() => "");
    if (!response.ok) throw providerError(response.status, text);
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text };
    }
  }

  return {
    async upload(key, bytes, options) {
      const path = `/${bucket}/${encodeKey(key)}`;
      const body = bytes;
      const { url, headers } = signHeaders("PUT", path, sha256Hex(body), {
        "content-type": String(options?.contentType ?? "application/octet-stream"),
        "content-length": String(body.byteLength),
      });
      const response = await globalThis.fetch(url, { method: "PUT", headers, body });
      return read(response);
    },
    async createSignedUrl(key, ttlSeconds, options) {
      const path = `/${bucket}/${encodeKey(key)}`;
      // R2 预签名是纯数学、不查对象存在性：不先 HEAD，缺失对象会签出一个浏览器才 404 的死链，
      // 破坏 B1 的 file/url→404 契约（前端靠它回落占位图）。
      // options.skipProbe 只给公开内容桶（brand/products/announcements）用：这些键是目录/装修里的
      // 公开图，浏览器 <img> 已有 onError 占位兜底，批量签名时省掉每键一次 HEAD（一屏 20 图 ≈ 2.6s）。
      if (!options?.skipProbe) {
        const probe = await globalThis.fetch(endpoint(path), {
          method: "HEAD",
          headers: signHeaders("HEAD", path, sha256Hex("")).headers,
        });
        if (!probe.ok) {
          const text = await probe.text().catch(() => "");
          throw providerError(probe.status, text);
        }
      }
      return { signedUrl: presignGet(path, ttlSeconds) };
    },
    async remove(keys) {
      // S3 语义：DELETE 不存在的对象也 204，天然幂等。
      for (const k of Array.isArray(keys) ? keys : [keys]) {
        const path = `/${bucket}/${encodeKey(k)}`;
        const { url, headers } = signHeaders("DELETE", path, sha256Hex(""));
        await read(await globalThis.fetch(url, { method: "DELETE", headers }));
      }
      return { removed: true };
    },
  };
}
