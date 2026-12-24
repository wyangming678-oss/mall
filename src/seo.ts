// 页面级 SEO：标题/描述/canonical/OG/JSON-LD 全部在客户端写进 <head>。
// 这是 SPA 的固有边界——Google 会执行 JS 能读到，但 Facebook/WhatsApp/微信等
// 不执行 JS 的分享抓取只会看到 index.html 里的站点级默认值。要突破得做 SSR/预渲染，
// 那会动到整个 Vite 构建，未获批准前不做。
import { useEffect } from "react";
import { hrefFor } from "./router";

type MetaKind = "name" | "property";

function upsertMeta(kind: MetaKind, key: string, value: string | null) {
  const el = document.head.querySelector<HTMLMetaElement>(`meta[${kind}="${key}"]`);
  if (!value) {
    el?.remove();
    return;
  }
  if (el) el.setAttribute("content", value);
  else {
    const next = document.createElement("meta");
    next.setAttribute(kind, key);
    next.setAttribute("content", value);
    document.head.appendChild(next);
  }
}

function upsertLink(rel: string, href: string | null) {
  const el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!href) {
    el?.remove();
    return;
  }
  if (el) el.setAttribute("href", href);
  else {
    const next = document.createElement("link");
    next.setAttribute("rel", rel);
    next.setAttribute("href", href);
    document.head.appendChild(next);
  }
}

/** 结构化数据：整段替换，避免上一页的 Product 残留到当前页 */
function upsertJsonLd(json: string | null) {
  const el = document.getElementById("seo-jsonld") as HTMLScriptElement | null;
  if (!json) {
    el?.remove();
    return;
  }
  const node = el ?? (() => {
    const next = document.createElement("script");
    next.id = "seo-jsonld";
    next.type = "application/ld+json";
    document.head.appendChild(next);
    return next;
  })();
  node.textContent = json;
}

export interface SeoInput {
  /** 完整标题（页面自己拼站点名，避免这里猜格式） */
  title?: string;
  description?: string;
  /** 已在浏览器里可访问的绝对/相对图片地址；缺省时不输出 og:image */
  image?: string | null;
  /** 应用内路由 + 查询串，如 `/product?id=…`；会补成站内绝对 URL 当 canonical */
  path?: string;
  type?: "website" | "product" | "article";
  jsonLd?: Record<string, unknown> | null;
  /** 搜索结果/筛选态别让爬虫收录，否则同内容会以成百上千个 URL 进索引 */
  noindex?: boolean;
}

// 站点级兜底标题 + 是否有页面接管了标题。
// SiteProvider 的 applyTheme 在父层 effect 里跑，晚于页面自己的 effect，
// 若无条件写 document.title 会把页面标题压回站点名。
let baseTitle = "";
let pageOwnsTitle = false;

export function setBaseTitle(name: string) {
  baseTitle = name;
  if (!pageOwnsTitle) document.title = name;
}

/** 站内相对路径补成绝对 URL：canonical / og:url / og:image / JSON-LD 都要求绝对地址 */
export function absUrl(url: string): string {
  try {
    return new URL(url, window.location.href).toString();
  } catch {
    return url;
  }
}

export function useSeo({ title, description, image, path, type = "website", jsonLd, noindex = false }: SeoInput) {
  const canonical = path ? absUrl(hrefFor(path)) : null;
  const ld = jsonLd ? JSON.stringify(jsonLd) : null;
  const absImage = image ? absUrl(image) : null;
  useEffect(() => {
    pageOwnsTitle = Boolean(title);
    if (title) document.title = title;
    upsertMeta("name", "description", description?.trim() ? description.trim().slice(0, 300) : null);
    upsertMeta("property", "og:type", title ? type : null);
    upsertMeta("property", "og:title", title ?? null);
    upsertMeta("property", "og:description", description?.trim() ? description.trim().slice(0, 300) : null);
    upsertMeta("property", "og:url", canonical);
    upsertMeta("property", "og:image", absImage);
    upsertMeta("name", "twitter:card", absImage ? "summary_large_image" : title ? "summary" : null);
    upsertMeta("name", "twitter:title", title ?? null);
    upsertMeta("name", "twitter:description", description?.trim() ? description.trim().slice(0, 300) : null);
    upsertMeta("name", "twitter:image", absImage);
    upsertMeta("name", "robots", noindex ? "noindex, follow" : null);
    upsertLink("canonical", canonical);
    upsertJsonLd(ld);
    // 离开本页时还回标题，并清掉只对上一页成立的地址类标签，
    // 否则跳到没有 SEO 的页面（购物车/我的）会带着上一页的 canonical。
    return () => {
      pageOwnsTitle = false;
      if (baseTitle) document.title = baseTitle;
      upsertLink("canonical", null);
      upsertMeta("property", "og:url", null);
      upsertMeta("property", "og:type", null);
      upsertMeta("name", "robots", null);
      upsertJsonLd(null);
    };
  }, [title, description, absImage, canonical, type, ld, noindex]);
}
