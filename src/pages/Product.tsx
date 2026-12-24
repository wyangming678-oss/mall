import { useEffect, useState } from "react";
import { call, newIdem } from "../api";
import { usePath, useQuery, Link, navigate, hrefFor } from "../router";
import { useSite } from "../site";
import { formatDisplay, pickLocalized } from "../const";
import { brandText, tagText } from "../tagL10n";
import { CartLoading } from "../components/CartLoading";
import { ProductCover, Stars } from "../components/ProductCard";
import { useAssetUrl } from "../components/BrandMark";
import { useSeo, absUrl } from "../seo";
import { ReviewSection } from "../components/ReviewSection";
import { ImageViewer } from "../components/ImageViewer";
import { ShareSheet } from "../components/ShareSheet";
import { resolveAssetUrl } from "../components/BrandMark";
import { announceCartChange, shopErr } from "../trade";
import type { WishlistStatusResult } from "../trade";
import type { ProductDetailResult, ProductFull, ProductSku } from "../catalog";

/**
 * 抓取批次把规格轴写在 products.extra（后台当通用 jsonb 原样存）。
 * 数据不全 —— 没轴、或有 SKU 对不上属性 —— 就回落到原来那一排芯片，不硬撑。
 */
function readAxes(product: ProductFull, skus: ProductSku[]) {
  const axes = (product.extra?.axes ?? []).filter((a) => a?.name && Array.isArray(a.values) && a.values.length > 0);
  const attrs = product.extra?.sku_attrs ?? {};
  if (!axes.length || !skus.length || skus.some((s) => !attrs[s.spec_name])) return null;
  return { axes, attrs };
}

function SkuRow({ sku, active, onSelect }: { sku: ProductDetailResult["skus"][number]; active: boolean; onSelect: () => void }) {
  const { lang, t, tf } = useSite();
  const oos = sku.available_stock <= 0;
  const spec = pickLocalized(sku.spec_name_i18n, sku.spec_name, lang);
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={oos}
      className={
        "flex flex-col items-start gap-0.5 rounded-xl border px-3 py-2 text-left text-sm transition " +
        (active ? "border-primary bg-accent shadow-sm" : "bg-card hover:border-primary/60") +
        (oos ? " cursor-not-allowed opacity-50" : "")
      }
    >
      <span className="font-medium">{spec}</span>
      <span className="text-xs text-muted-foreground">
        {formatDisplay(sku.price_base)}
        {sku.original_price_base ? <s className="ml-1 opacity-70">{formatDisplay(sku.original_price_base)}</s> : null}
        {" · "}
        {oos ? t("product.oos", "缺货") : tf("product.stock", { n: sku.available_stock }, "库存 {n}")}
      </span>
    </button>
  );
}

export function ProductPage() {
  const path = usePath();
  const query = useQuery();
  const id = query.id ?? "";
  const { user, config, lang, t, tf } = useSite();
  const [data, setData] = useState<ProductDetailResult | null>(null);
  const [status, setStatus] = useState<"loading" | "ok" | "error">("loading");
  const [errMsg, setErrMsg] = useState("");
  const [skuIdx, setSkuIdx] = useState(0);
  const [qty, setQty] = useState(1);
  const [galleryIdx, setGalleryIdx] = useState(0);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [cartMsg, setCartMsg] = useState("");
  const [cartErr, setCartErr] = useState("");
  const [adding, setAdding] = useState(false);
  const [favorited, setFavorited] = useState(false);
  const [favBusy, setFavBusy] = useState(false);

  useEffect(() => {
    if (path !== "/product") return;
    setData(null);
    setStatus("loading");
    if (!id) {
      setStatus("error");
      setErrMsg(t("product.missing_id", "缺少商品编号"));
      return;
    }
    let alive = true;
    void call<ProductDetailResult>("catalog/product", { query: { id } })
      .then((r) => { if (alive) { setData(r); setSkuIdx(0); setQty(1); setGalleryIdx(0); setViewerOpen(false); setShareOpen(false); setStatus("ok"); } })
      .catch((e: unknown) => {
        if (!alive) return;
        setErrMsg(e instanceof Error && e.message ? e.message : t("product.load_failed", "商品加载失败"));
        setStatus("error");
      });
    return () => { alive = false; };
  }, [path, id]);

  // A8 收藏初值：仅登录用户回读，未登录一律未收藏
  const favProductId = data?.product.id ?? "";
  useEffect(() => {
    if (status !== "ok" || !favProductId) return;
    if (!user) { setFavorited(false); return; }
    let alive = true;
    void call<WishlistStatusResult>("wishlist/status", { query: { product_id: favProductId }, token: "user" })
      .then((r) => { if (alive) setFavorited(r.favorited); })
      .catch(() => { if (alive) setFavorited(false); });
    return () => { alive = false; };
  }, [status, favProductId, user]);

  // SEO 必须在早返回之前调用（Hook 顺序不能随 loading/error 变），数据没到时传空由 hook 自行跳过
  const seoTitle = data ? pickLocalized(data.product.title_i18n, data.product.title, lang) : "";
  const seoDesc = data ? pickLocalized(data.product.description_i18n, data.product.description, lang) : "";
  const seoCover = useAssetUrl(data?.product.images?.[0] ?? null);
  const seoPrice = data ? Math.min(...data.skus.map((s) => Number(s.price_base))) : NaN;
  useSeo({
    title: seoTitle ? `${seoTitle}${config?.brand.site_name ? ` · ${config.brand.site_name}` : ""}` : undefined,
    description: seoDesc ? seoDesc.replace(/\s+/g, " ") : undefined,
    image: seoCover,
    path: data ? `/product?id=${data.product.id}` : undefined,
    type: "product",
    // 下架/不存在/读失败都落到同一个错误页，别让爬虫把它当成商品收录
    noindex: status === "error",
    jsonLd: !data || !seoTitle ? null : {
      "@context": "https://schema.org",
      "@type": "Product",
      name: seoTitle,
      description: seoDesc.replace(/\s+/g, " ").slice(0, 300) || undefined,
      image: seoCover ? [seoCover] : undefined,
      brand: { "@type": "Brand", name: data.product.brand || config?.brand.site_name || undefined },
      sku: data.skus[0]?.sku_code,
      offers: Number.isFinite(seoPrice) ? {
        "@type": "Offer",
        price: (seoPrice / 100).toFixed(2),
        priceCurrency: config?.currency?.base || undefined,
        availability: data.skus.some((s) => s.available_stock > 0) ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
        url: absUrl(hrefFor(`/product?id=${data.product.id}`)),
      } : undefined,
      aggregateRating: data.product.rating_avg && data.product.rating_count
        ? { "@type": "AggregateRating", ratingValue: data.product.rating_avg, reviewCount: data.product.rating_count }
        : undefined,
    },
  });

  if (status === "loading") {
    return (
      <div className="grid place-items-center py-16">
        <CartLoading label={t("product.loading", "正在加载商品详情…")} />
      </div>
    );
  }
  if (status === "error" || !data) {
    return (
      <div className="mx-auto grid max-w-6xl place-items-center gap-3 px-4 py-16 text-center">
        <p className="text-sm text-muted-foreground">{errMsg}</p>
        <Link to="/category" className="rounded-md brand-gradient px-5 py-1.5 text-sm font-medium text-white shadow-md shadow-primary/40">{t("product.browse_other", "去逛逛其他商品")}</Link>
      </div>
    );
  }

  const { product, skus, category } = data;
  const title = pickLocalized(product.title_i18n, product.title, lang);
  const subtitle = pickLocalized(product.subtitle_i18n, product.subtitle ?? "", lang);
  const desc = pickLocalized(product.description_i18n, product.description, lang);
  const catName = category ? pickLocalized(category.name_i18n, category.name, lang) : null;
  const sku = skus[skuIdx] ?? null;
  const picker = readAxes(product, skus);
  const axes = picker?.axes ?? [];
  const attrsOf = (s: ProductSku | null) => (s && picker ? picker.attrs[s.spec_name] ?? {} : {});
  const curAttrs = attrsOf(sku);
  /** 当前已选规格下，把某根轴换成某个值能命中的 SKU 下标；命不中（原站没这个组合）返回 -1 */
  const skuIdxFor = (axisName: string, value: string) => {
    if (!picker) return -1;
    return skus.findIndex((s) => {
      const at = attrsOf(s);
      return axes.every((a) => (a.name === axisName ? at[a.name] === value : at[a.name] === curAttrs[a.name]));
    });
  };
  // 原站常有缺格的组合（墨黑只配 XL、XL 又只在墨黑下卖），若按「当前组合命不中」就置灰，
  // 选中的值会把另一根轴锁死，两个值各自都点不动 => 永久买不到。故置灰只看「这个值本身有没有有售的规格」，
  // 点下去命不中精确组合时退到含该值的第一个有售规格，让另一根轴跟着挪。
  const canPick = (axisName: string, value: string) =>
    !!picker && skus.some((s) => attrsOf(s)[axisName] === value && s.available_stock > 0);
  const pickIdxFor = (axisName: string, value: string) => {
    const exact = skuIdxFor(axisName, value);
    if (exact >= 0) return exact;
    return skus.findIndex((s) => attrsOf(s)[axisName] === value && s.available_stock > 0);
  };
  // 规格对图：命中当前规格就换成它自己那组图（抓取时按图片组配对），没有对图才用商品总图集
  const specKeys = (sku ? product.extra?.sku_images?.[sku.spec_name] ?? [] : []).filter(Boolean);
  const gallery = (specKeys.length ? specKeys : product.images).filter(Boolean);
  const images = gallery.length ? gallery : [null];
  const gi = Math.min(galleryIdx, images.length - 1);
  // 与商品卡同一口径：后台手填优先，已售留空时函数侧已回落到各规格销量合计
  const rating = typeof product.rating_avg === "number" && product.rating_avg > 0 ? product.rating_avg : null;
  const sold = Number(product.sold_total ?? 0);
  const inst = config?.switches?.installment === true && product.installment?.enabled ? product.installment : null;
  const orderOpen = config?.switches?.order_open !== false;
  const canBuy = !!sku && sku.available_stock >= qty && sku.available_stock > 0;
  // 分享：链接要绝对地址（社媒/系统面板都在站外打开），文案带上当前规格的价格，图片取正在看的那张
  const shareUrl = absUrl(hrefFor(`/product?id=${product.id}`));
  const shareText = sku ? `${title} ${formatDisplay(sku.price_base)}` : title;

  async function addToCart(then: "cart" | "checkout") {
    if (!sku || !canBuy) return;
    if (!user) { navigate("/login"); return; }
    setAdding(true);
    setCartErr("");
    setCartMsg("");
    try {
      const r = await call<{ cart_id: string; merged?: boolean }>("cart/add", {
        method: "POST", token: "user", idem: newIdem(), body: { sku_id: sku.id, quantity: qty },
      });
      announceCartChange();
      if (then === "checkout") navigate(`/checkout?ids=${r.cart_id}`);
      else setCartMsg(r.merged ? t("product.added_merged", "购物车中同款商品数量已累加") : t("product.added", "已加入购物车"));
    } catch (e) {
      setCartErr(shopErr(e));
    } finally {
      setAdding(false);
    }
  }

  async function toggleFav() {
    if (!user) { navigate("/login"); return; }
    if (favBusy) return;
    setFavBusy(true);
    setCartErr("");
    try {
      const r = await call<WishlistStatusResult>("wishlist/toggle", {
        method: "POST", token: "user", idem: newIdem(), body: { product_id: product.id },
      });
      setFavorited(r.favorited);
    } catch (e) {
      setCartErr(shopErr(e));
    } finally {
      setFavBusy(false);
    }
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6">
      <nav className="text-sm text-muted-foreground">
        <Link to="/" className="hover:text-primary">{t("product.breadcrumb_home", "首页")}</Link>
        <span className="mx-1">/</span>
        {category ? (
          <>
            <Link to={`/category?category=${category.id}`} className="hover:text-primary">{catName}</Link>
            <span className="mx-1">/</span>
          </>
        ) : null}
        <span className="text-foreground">{title}</span>
      </nav>

      <div className="grid gap-6 rounded-2xl border bg-card p-4 md:grid-cols-2 sm:p-6">
        <div className="flex min-w-0 flex-col gap-3">
          <button
            type="button"
            onClick={() => setViewerOpen(true)}
            disabled={!images[gi]}
            aria-label={t("product.view_large", "查看大图")}
            className="relative grid aspect-square w-full place-items-center overflow-hidden rounded-2xl border bg-muted transition disabled:cursor-default"
          >
            <ProductCover imageKey={images[gi] ?? null} alt={title} className="size-full object-contain" />
            {images[gi] && (
              <span className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1 rounded-md bg-black/55 px-1.5 py-0.5 text-[11px] text-white">
                <svg viewBox="0 0 24 24" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                  <circle cx="11" cy="11" r="6" />
                  <path d="M20 20l-3.7-3.7M9 11h4M11 9v4" strokeLinecap="round" />
                </svg>
                {t("product.view_large", "查看大图")}
              </span>
            )}
          </button>
          {images.length > 1 && (
            <div className="flex gap-2 overflow-x-auto">
              {images.map((k, i) => (
                <Thumb key={`${sku?.id ?? "x"}-${k ?? i}`} index={i} imageKey={k} active={i === gi} onPick={() => setGalleryIdx(i)} />
              ))}
            </div>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <div>
            {product.brand && (
              <Link to={`/category?brand=${encodeURIComponent(product.brand)}`} className="text-sm font-medium text-primary hover:underline">
                {brandText(product.brand, lang)}
              </Link>
            )}
            <h1 className="text-xl font-bold sm:text-2xl">{title}</h1>
            {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
            <div className="mt-2 flex flex-wrap gap-1">
              {product.tags.map((tag) => (
                <span key={tag} className="rounded-md bg-accent px-2 py-0.5 text-xs text-accent-foreground">{tagText(tag, lang)}</span>
              ))}
            </div>
            {(rating !== null || sold > 0) && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                {rating !== null && (
                  <span className="flex items-center gap-1">
                    <Stars value={rating} />
                    <span className="text-primary">{rating.toFixed(1)}</span>
                    {product.rating_count ? tf("card.rating_n", { n: product.rating_count }, "({n})") : ""}
                  </span>
                )}
                {sold > 0 && <span>{tf("card.sold_n", { n: sold }, "已售 {n}")}</span>}
              </div>
            )}
          </div>

          <div className="rounded-xl bg-muted px-4 py-3">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-2xl font-bold text-primary">{sku ? formatDisplay(sku.price_base) : "—"}</span>
              {sku?.original_price_base && <s className="text-sm text-muted-foreground">{formatDisplay(sku.original_price_base)}</s>}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {sku ? tf("product.available_n", { n: sku.available_stock }, "可售 {n} 件") : t("product.pick_spec", "请选择规格")}
              {user ? tf("product.current_account", { name: user.nickname }, " · 当前账户：{name}") : t("product.login_to_cart", " · 登录后可加入购物车")}
            </p>
            {inst && (
              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-t pt-2 text-xs">
                <span className="font-medium text-primary">{t("installment.detail_title", "支持分期付款")}</span>
                {inst.periods.map((n) => (
                  <span key={n} className="border border-primary/40 px-1.5 py-0.5 text-primary">{tf("installment.period_n", { n }, "{n} 期")}</span>
                ))}
                <span className="text-muted-foreground">{t("installment.detail_pick_hint", "下单结算时选期，首付 30% 即发货")}</span>
              </div>
            )}
          </div>

          {skus.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium">{t("common.spec", "规格")}</p>
              {picker ? (
                // 抓取批次带规格轴：一根轴一行，选完组合自动定位到那条 SKU（颜色/容量分开挑，不铺全排列）
                <div className="flex flex-col gap-2">
                  {axes.map((a) => (
                    <div key={a.name} className="flex flex-wrap items-start gap-x-2 gap-y-1.5">
                      <span className="min-w-14 shrink-0 pt-1.5 text-sm text-muted-foreground">{a.name}</span>
                      <div className="flex flex-wrap gap-2">
                        {a.values.map((v) => {
                          const sellable = canPick(a.name, v);
                          return (
                            <button
                              key={v}
                              type="button"
                              onClick={() => { const idx = pickIdxFor(a.name, v); if (idx >= 0) { setSkuIdx(idx); setQty(1); setGalleryIdx(0); } }}
                              disabled={!sellable}
                              aria-pressed={curAttrs[a.name] === v}
                              className={
                                "rounded-xl border px-3 py-1.5 text-sm transition " +
                                (curAttrs[a.name] === v ? "border-primary bg-accent font-medium shadow-sm" : "bg-card hover:border-primary/60") +
                                (!sellable ? " cursor-not-allowed opacity-40 line-through" : "")
                              }
                            >
                              {v}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                  {axes.some((a) => a.values.some((v) => canPick(a.name, v) && skuIdxFor(a.name, v) < 0)) && (
                    <p className="text-xs text-muted-foreground">{t("product.spec_auto_hint", "选中后另一项会自动换成有售的搭配")}</p>
                  )}
                  {axes.some((a) => a.values.some((v) => !canPick(a.name, v))) && (
                    <p className="text-xs text-muted-foreground">{t("product.spec_greyed_hint", "置灰/划线的选项暂不可选（不售卖或无库存）")}</p>
                  )}
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {skus.map((s, i) => (
                    <SkuRow key={s.id} sku={s} active={i === skuIdx} onSelect={() => { setSkuIdx(i); setQty(1); setGalleryIdx(0); }} />
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
            <span className="font-medium">{t("common.quantity", "数量")}</span>
            <div className="flex items-center rounded-md border">
              <button type="button" className="px-3 py-1 disabled:opacity-40" onClick={() => setQty((q) => Math.max(1, q - 1))} disabled={qty <= 1}>−</button>
              <span className="w-10 text-center">{qty}</span>
              <button type="button" className="px-3 py-1 disabled:opacity-40" onClick={() => setQty((q) => Math.min(999, q + 1))} disabled={!sku || qty >= sku.available_stock}>＋</button>
            </div>
            <span className="font-bold">{t("product.total", "合计")} {sku ? formatDisplay(sku.price_base * qty) : "—"}</span>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={favBusy}
                  onClick={() => void toggleFav()}
                  className={
                    "flex items-center gap-1.5 rounded-xl border px-4 py-2 text-sm font-medium transition disabled:opacity-60 " +
                    (favorited ? "border-primary bg-primary/10 text-primary" : "bg-card text-muted-foreground hover:border-primary/60 hover:text-primary")
                  }
                >
                  <svg viewBox="0 0 24 24" className="size-4" fill={favorited ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" aria-hidden>
                    <path d="M12 20s-7-4.35-9.5-8.5C1 8.5 2.5 5 6 5c2 0 3.2 1.2 4 2.3C10.8 6.2 12 5 14 5c3.5 0 5 3.5 3.5 6.5C19 15.65 12 20 12 20Z" strokeLinejoin="round" />
                  </svg>
                  {favBusy ? t("common.processing", "处理中…") : favorited ? t("product.faved", "已收藏") : t("product.fav", "收藏")}
                </button>
                <button
                  type="button"
                  onClick={() => setShareOpen(true)}
                  className="flex items-center gap-1.5 rounded-xl border bg-card px-4 py-2 text-sm font-medium text-muted-foreground transition hover:border-primary/60 hover:text-primary"
                >
                  <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                    <circle cx="18" cy="5" r="2.4" />
                    <circle cx="6" cy="12" r="2.4" />
                    <circle cx="18" cy="19" r="2.4" />
                    <path d="M8.1 10.9 15.9 6.2M8.1 13.1l7.8 4.7" strokeLinecap="round" />
                  </svg>
                  {t("product.share", "分享")}
                </button>
              </div>
              {user ? (
                <button type="button" onClick={() => navigate("/me/wishlist")} className="text-xs text-primary underline">{t("product.my_fav", "我的收藏")}</button>
              ) : (
                <button type="button" onClick={() => navigate("/login")} className="text-xs text-muted-foreground underline">{t("product.login_to_fav", "登录后收藏")}</button>
              )}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={!canBuy || adding}
                onClick={() => void addToCart("cart")}
                className="flex-1 rounded-xl border bg-card px-4 py-2.5 text-sm font-medium text-primary shadow-sm transition hover:border-primary disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-60"
              >
                {adding ? t("common.processing", "处理中…") : t("product.add_to_cart", "加入购物车")}
              </button>
              <button
                type="button"
                disabled={!canBuy || adding || !orderOpen}
                onClick={() => void addToCart("checkout")}
                className="flex-1 rounded-xl brand-gradient px-4 py-2.5 text-sm font-medium text-white shadow-md shadow-primary/40 transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {t("product.buy_now", "立即下单")}
              </button>
            </div>
            {!user && <p className="text-xs text-muted-foreground">{t("product.login_hint", "登录后即可加购与下单；")}<button type="button" className="text-primary underline" onClick={() => navigate("/login")}>{t("product.login_now", "现在登录")}</button></p>}
            {!orderOpen && <p className="text-xs text-destructive">{t("product.order_closed_hint", "下单功能暂未开放")}</p>}
            {cartMsg && <p className="text-xs text-primary">{cartMsg} · <button type="button" className="underline" onClick={() => navigate("/cart")}>{t("product.view_cart", "查看购物车")}</button></p>}
            {cartErr && <p className="text-xs text-destructive">{cartErr}</p>}
          </div>
        </div>
      </div>

      {(product.description || skus.length > 0) && (
        <section className="rounded-2xl border bg-card p-4 sm:p-6">
          <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
            <span className="h-4 w-1 rounded-md brand-gradient" />
            {t("product.detail_title", "商品详情")}
          </h2>
          {desc
            ? <p className="whitespace-pre-line text-sm leading-relaxed text-foreground/90">{desc}</p>
            : <p className="text-sm text-muted-foreground">{t("product.no_desc", "商家暂未填写图文详情")}</p>}
        </section>
      )}

      <ReviewSection productId={product.id} />

      {shareOpen && (
        <ShareSheet
          title={title}
          text={shareText}
          url={shareUrl}
          imageKey={images[gi] ?? null}
          onClose={() => setShareOpen(false)}
        />
      )}

      {viewerOpen && (
        <ImageViewer
          keys={images}
          index={galleryIdx}
          alt={title}
          onIndex={setGalleryIdx}
          onClose={() => setViewerOpen(false)}
        />
      )}
    </div>
  );
}

function Thumb({ index, imageKey, active, onPick }: { index: number; imageKey: string | null; active: boolean; onPick: () => void }) {
  const { tf } = useSite();
  const [url, setUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    if (imageKey) void resolveAssetUrl(imageKey).then((u) => { if (alive) setUrl(u); });
    return () => { alive = false; };
  }, [imageKey]);
  useEffect(() => setBroken(false), [url]);
  return (
    <button
      type="button"
      onClick={onPick}
      className={"size-16 shrink-0 overflow-hidden rounded-xl border bg-muted p-0.5 transition " + (active ? "border-primary shadow-sm" : "hover:border-primary/60")}
      aria-label={tf("product.thumb_n", { n: index + 1 }, "第 {n} 张图")}
    >
      {url && !broken
        ? <img src={url} alt="" className="size-full rounded-lg object-cover" onError={() => setBroken(true)} />
        : <span className="block size-full rounded-lg bg-muted-foreground/20" />}
    </button>
  );
}
