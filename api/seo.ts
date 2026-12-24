// SEO 站级资源：/robots.txt 与 /sitemap.xml 由函数即时生成，而不是打进 public/。
// 原因有二：① 域名可能换（他的站还在迁移），写死会把 Sitemap 指到旧域名；
// ② 商品/分类每天都在变，静态 sitemap 一发布就过期。
// 内容全部是公开数据（status=on 且未删），只读；service key 只留在服务端，不进响应。
// 路由：vercel.json 把 /robots.txt、/sitemap.xml 重写到 /api/seo?kind=...，排在 SPA 兜底之前；
// /product 只在 user-agent 命中爬虫名单时才改写到这里（kind=product），真人仍拿 CDN 上的静态外壳。
import { cronClient } from "../deploy/vercel-env.mjs";
import { envValue, r2Storage, supabaseStorage } from "../functions/storage.mjs";

const PAGE = 1000;
const MAX_URLS = 45000; // 协议上限 50000，留余量

function originOf(req) {
  const raw = String(req.headers["x-forwarded-host"] || req.headers.host || "");
  const host = raw.split(",")[0].trim();
  if (!/^[a-z0-9.-]+(:\d+)?$/i.test(host)) return null;
  const proto = String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
  return `${proto === "http" ? "http" : "https"}://${host}`;
}

function xmlEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

async function fetchAll(db, table, select, filters) {
  const rows = [];
  for (let from = 0; from < MAX_URLS; from += PAGE) {
    let q = db.from(table).select(select).is("deleted_at", null).range(from, from + PAGE - 1);
    for (const [col, val] of filters) q = q.eq(col, val);
    const { data, error } = await q;
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return rows;
}

async function sitemap(db, origin) {
  const [products, categories] = await Promise.all([
    fetchAll(db, "products", "id,updated_at", [["status", "on"]]),
    fetchAll(db, "categories", "id,updated_at", [["status", "on"]]),
  ]);
  const url = (loc, lastmod, priority) =>
    `  <url>\n    <loc>${xmlEscape(origin + loc)}</loc>\n`
    + (lastmod ? `    <lastmod>${xmlEscape(String(lastmod).slice(0, 10))}</lastmod>\n` : "")
    + `    <changefreq>daily</changefreq>\n    <priority>${priority}</priority>\n  </url>\n`;
  let body = "";
  body += url("/", null, "1.0");
  for (const c of categories) body += url(`/category?category=${encodeURIComponent(c.id)}`, c.updated_at, "0.8");
  for (const p of products) body += url(`/product?id=${encodeURIComponent(p.id)}`, p.updated_at, "0.6");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}</urlset>\n`;
}

// —— 商品分享卡片 ——————————————————————————————————————————————
// 聊天软件（WhatsApp / Telegram / Facebook / X…）抓 /product?id=… 时只读 HTML 的 head，而所有路由
// 返回的是同一份站点级外壳 ⇒ 发出去的链接是一张没有标题、价格和图片的灰卡。真人不走这条分支
// （vercel.json 只在 user-agent 命中爬虫名单时才改写到这里），所以这里只做一件事：
// 取静态外壳，把 head 里的站点级标签换成这件商品的。
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// og:image 只能给签名地址（存储侧没有公开桶域名可配）。聊天软件首次抓取后就把图存进自家缓存，
// 卡片一旦生成就再也不依赖这条 URL；R2 预签名上限 7 天，足够覆盖首抓。
const OG_IMAGE_TTL_SECONDS = 604800;
const SHELL_TTL_MS = 5 * 60 * 1000;

const escAttr = (value) => String(value ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** 落库文案可能是多行、带标签的详情正文，meta 里只留一行纯文本 */
function plain(text, max) {
  const one = String(text ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

let shellCache = { origin: "", html: "", until: 0 };

async function shellHtml(origin) {
  if (shellCache.origin === origin && Date.now() < shellCache.until) return shellCache.html;
  const response = await globalThis.fetch(`${origin}/`, { headers: { "user-agent": "mall-seo-shell" } });
  const text = await response.text();
  if (!response.ok || !text.includes("</head>")) throw new Error(`shell_unavailable_${response.status}`);
  shellCache = { origin, html: text, until: Date.now() + SHELL_TTL_MS };
  return text;
}

function ogStorage() {
  const backend = String(envValue("MALL_STORAGE_BACKEND") ?? "").trim().toLowerCase();
  try {
    if (backend === "r2") return r2Storage();
    if (backend === "supabase") return supabaseStorage();
  } catch {
    return null;
  }
  return null;
}

/**
 * 用商品的 meta 覆盖外壳的站点级标签。同名标签先整批删掉再插：
 * 一份 HTML 里出现两个 og:title，各平台取第一个还是最后一个并不一致。
 */
export function injectProductHead(shell, meta) {
  const strip = [
    /<title>[\s\S]*?<\/title>/gi,
    /<meta[^>]+(?:property|name)=["'](?:og:|twitter:)[^"']+["'][^>]*>/gi,
    /<meta[^>]+name=["']description["'][^>]*>/gi,
    /<link[^>]+rel=["']canonical["'][^>]*>/gi,
    /<script[^>]+application\/ld\+json[\s\S]*?<\/script>/gi,
  ];
  const html = strip.reduce((acc, re) => acc.replace(re, ""), shell);
  const tags = [`<title>${escAttr(meta.title)}</title>`];
  if (meta.description) tags.push(`<meta name="description" content="${escAttr(meta.description)}">`);
  tags.push(
    `<link rel="canonical" href="${escAttr(meta.url)}">`,
    `<meta property="og:type" content="product">`,
    `<meta property="og:url" content="${escAttr(meta.url)}">`,
    `<meta property="og:title" content="${escAttr(meta.title)}">`,
  );
  if (meta.description) tags.push(`<meta property="og:description" content="${escAttr(meta.description)}">`);
  if (meta.siteName) tags.push(`<meta property="og:site_name" content="${escAttr(meta.siteName)}">`);
  if (meta.image) {
    tags.push(
      `<meta property="og:image" content="${escAttr(meta.image)}">`,
      `<meta name="twitter:image" content="${escAttr(meta.image)}">`,
    );
  }
  tags.push(`<meta name="twitter:card" content="${meta.image ? "summary_large_image" : "summary"}">`);
  if (meta.price !== null && meta.currency) {
    tags.push(
      `<meta property="product:price:amount" content="${escAttr(meta.price)}">`,
      `<meta property="product:price:currency" content="${escAttr(meta.currency)}">`,
    );
  }
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: meta.name,
  };
  if (meta.description) ld.description = meta.description;
  if (meta.image) ld.image = meta.image;
  if (meta.brand) ld.brand = { "@type": "Brand", name: meta.brand };
  if (meta.price !== null && meta.currency) {
    ld.offers = {
      "@type": "Offer",
      price: meta.price,
      priceCurrency: meta.currency,
      availability: meta.inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      url: meta.url,
    };
  }
  if (meta.rating && meta.reviewCount) {
    ld.aggregateRating = { "@type": "AggregateRating", ratingValue: meta.rating, reviewCount: meta.reviewCount };
  }
  tags.push(`<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>`);
  return html.replace("</head>", `    ${tags.join("\n    ")}\n  </head>`);
}

async function productCard(db, id, origin) {
  const { data: product, error } = await db.from("products")
    .select("id,title,subtitle,description,brand,images,rating_avg,rating_count")
    .eq("id", id).eq("status", "on").is("deleted_at", null).maybeSingle();
  if (error) throw error;
  if (!product) return null;

  const [skuResult, configResult] = await Promise.all([
    db.from("product_skus").select("price_base,available_stock")
      .eq("product_id", id).eq("status", "on").is("deleted_at", null)
      .order("price_base", { ascending: true }).limit(1),
    db.from("site_config").select("config_key,config_value").in("config_key", ["brand", "currency"]),
  ]);
  const config: Record<string, any> = {};
  for (const row of configResult.data ?? []) config[row.config_key] = row.config_value ?? {};
  const siteName = plain(config.brand?.site_name, 60);
  // 本位币没读到时宁可不输出价格，也不猜一个币种码：错的 priceCurrency 比没有 price 更难发现。
  const currency = /^[A-Z]{3}$/.test(String(config.currency?.base ?? "")) ? String(config.currency.base) : null;
  const cents = Number(skuResult.data?.[0]?.price_base);
  const price = Number.isFinite(cents) && cents >= 0 ? (cents / 100).toFixed(2) : null;

  const imageKey = (Array.isArray(product.images) ? product.images : [])
    .find((k) => typeof k === "string" && k.startsWith("products/"));
  const storage = imageKey ? ogStorage() : null;
  let image = null;
  if (storage) {
    try {
      // 这里不关 HEAD 探测（和批量取址那条路相反）：一次抓取只签一张图，多一个请求无所谓，
      // 而聊天软件不会重试 404 的图 —— 宁可卡片少一张图，也不能给出一张永远打不开的图。
      image = (await storage.createSignedUrl(imageKey, OG_IMAGE_TTL_SECONDS))?.signedUrl || null;
    } catch {
      image = null; // 缺图只让卡片少一张预览，不能让整个请求 503
    }
  }

  const name = plain(product.title, 90) || "商品";
  return injectProductHead(await shellHtml(origin), {
    name,
    title: siteName ? `${name} · ${siteName}` : name,
    description: plain(product.subtitle || product.description, 200),
    siteName,
    brand: plain(product.brand, 60),
    url: `${origin}/product?id=${encodeURIComponent(id)}`,
    image,
    price,
    currency,
    inStock: Number(skuResult.data?.[0]?.available_stock ?? 0) > 0,
    rating: Number(product.rating_avg) > 0 ? Number(product.rating_avg).toFixed(2) : 0,
    reviewCount: Number(product.rating_count) > 0 ? Number(product.rating_count) : 0,
  });
}

function robots(origin) {
  // 后台与私域页不进索引；接口与静态资源不必抓。
  return [
    "User-agent: *",
    "Allow: /",
    "Disallow: /admin",
    "Disallow: /me",
    "Disallow: /cart",
    "Disallow: /checkout",
    "Disallow: /orders",
    "Disallow: /order",
    "Disallow: /api/",
    "",
    `Sitemap: ${origin}/sitemap.xml`,
    "",
  ].join("\n");
}

export default async function handler(req, res) {
  const kind = String((req.query && req.query.kind) || "");
  const origin = originOf(req);
  if (!origin) {
    res.statusCode = 400;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end("bad host");
    return;
  }
  try {
    if (kind === "robots") {
      res.statusCode = 200;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.setHeader("cache-control", "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400");
      res.end(robots(origin));
      return;
    }
    if (kind === "sitemap") {
      const xml = await sitemap(cronClient(), origin);
      res.statusCode = 200;
      res.setHeader("content-type", "application/xml; charset=utf-8");
      res.setHeader("cache-control", "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400");
      res.end(xml);
      return;
    }
    if (kind === "product") {
      const id = String((req.query && req.query.id) || "");
      if (!UUID.test(id)) {
        res.statusCode = 400;
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.setHeader("cache-control", "no-store");
        res.end("bad product id");
        return;
      }
      const html = await productCard(cronClient(), id, origin);
      if (!html) {
        // 下架/删除的商品对爬虫就是 404（sitemap 也只列在售），真人不受影响：他们不走这条改写。
        res.statusCode = 404;
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.setHeader("cache-control", "public, max-age=0, s-maxage=300, stale-while-revalidate=3600");
        res.end('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>商品不存在或已下架</title></head><body></body></html>');
        return;
      }
      res.statusCode = 200;
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.setHeader("cache-control", "public, max-age=0, s-maxage=3600, stale-while-revalidate=86400");
      res.end(html);
      return;
    }
    res.statusCode = 404;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end("not found");
  } catch {
    // 不把数据库错误原文吐给爬虫
    res.statusCode = 503;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.end("seo_unavailable");
  }
}
