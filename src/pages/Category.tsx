import { useEffect, useState } from "react";
import { navigate, useQuery } from "../router";
import { useSite } from "../site";
import { pickLocalized } from "../const";
import { brandText } from "../tagL10n";
import { useCatalogBrands, useCatalogCategories, useCatalogProducts } from "../catalog";
import { CartLoading } from "../components/CartLoading";
import { ProductCard } from "../components/ProductCard";
import { ProductToolbar, normalizeSort, type SortValue } from "../components/ProductToolbar";
import { useSeo } from "../seo";

const CHIP = "shrink-0 rounded-md border px-3 py-1 text-sm whitespace-nowrap transition ";
const CHIP_ON = "border-primary bg-primary text-primary-foreground";
const CHIP_OFF = "bg-card hover:border-primary";

export function CategoryPage() {
  const { t, tf, lang, config } = useSite();
  const query = useQuery();
  const active = query.category ?? "";
  const keyword = query.q ?? "";
  const brand = query.brand ?? "";
  const sort = normalizeSort(query.sort);
  const categories = useCatalogCategories();
  const brands = useCatalogBrands(active || null);
  const [brandOpen, setBrandOpen] = useState(false);
  const { items, loading, loaded, error, hasMore, loadMore } = useCatalogProducts({
    category_id: active || null,
    keyword,
    brand,
    sort,
  });

  const activeCat = active
    ? categories.find((c) => c.id === active) ?? categories.flatMap((c) => c.children ?? []).find((c) => c.id === active) ?? null
    : null;
  const activeName = activeCat ? pickLocalized(activeCat.name_i18n, activeCat.name, lang) : "";
  const siteName = config?.brand.site_name ?? "";
  const heading = keyword ? tf("cat.search_title", { kw: keyword }, "搜索：{kw}")
    : brand ? tf("cat.brand_title", { brand }, "品牌：{brand}")
      : activeName || t("cat.all_products", "全部商品");

  const seoParams = new URLSearchParams();
  if (active) seoParams.set("category", active);
  if (keyword) seoParams.set("q", keyword);
  if (brand) seoParams.set("brand", brand);
  const seoQs = seoParams.toString();
  useSeo({
    title: siteName ? `${heading} · ${siteName}` : heading,
    description: keyword ? tf("seo.search_desc", { kw: keyword }, "")
      : brand ? tf("seo.brand_desc", { brand }, "")
        : activeName ? tf("seo.cat_desc", { name: activeName }, "")
          : tf("seo.home_desc", { site: siteName }, ""),
    path: seoQs ? `/category?${seoQs}` : "/category",
    // 关键词/排序都是同一批商品的另一种 URL，收录了只会稀释权重；
    // 分类 id 不存在时页面和「全部商品」同内容，也别收录
    noindex: Boolean(keyword) || sort !== "default" || (Boolean(active) && categories.length > 0 && !activeCat),
  });

  useEffect(() => {
    if (!brandOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setBrandOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [brandOpen]);

  const withSort = (params: URLSearchParams, s = sort) => {
    if (s && s !== "default") params.set("sort", s);
    return params.toString();
  };
  const pick = (id: string) => {
    const params = new URLSearchParams();
    if (id) params.set("category", id);
    const qs = withSort(params);
    navigate(qs ? `/category?${qs}` : "/category");
  };
  const pickBrand = (b: string) => {
    const params = new URLSearchParams();
    if (active) params.set("category", active);
    if (keyword) params.set("q", keyword);
    if (b) params.set("brand", b);
    const qs = withSort(params);
    setBrandOpen(false);
    navigate(qs ? `/category?${qs}` : "/category");
  };
  const pickSort = (s: SortValue) => {
    const params = new URLSearchParams();
    if (active) params.set("category", active);
    if (keyword) params.set("q", keyword);
    if (brand) params.set("brand", brand);
    const qs = withSort(params, s);
    navigate(qs ? `/category?${qs}` : "/category");
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-lg font-bold">{heading}</h1>
        {keyword && (
          <button type="button" onClick={() => navigate("/category")} className="rounded-md border bg-card px-3 py-1 text-sm text-muted-foreground hover:border-primary">{t("cat.clear_keyword", "清除关键词")}</button>
        )}
      </div>

      {/* 分类只有一行高：超宽就横向滑，不再换行堆成墙（品牌那面墙已收进抽屉） */}
      <div className="scrollbar-none flex gap-2 overflow-x-auto pb-1">
        <button type="button" onClick={() => pick("")} className={CHIP + (active === "" ? CHIP_ON : CHIP_OFF)}>
          {t("common.all", "全部")}
        </button>
        {categories.map((c) => (
          <span key={c.id} className="contents">
            <button type="button" onClick={() => pick(c.id)} className={CHIP + (active === c.id ? CHIP_ON : CHIP_OFF)}>
              {pickLocalized(c.name_i18n, c.name, lang)}
            </button>
            {(c.children ?? []).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => pick(s.id)}
                className={CHIP + (active === s.id ? CHIP_ON : "bg-card/60 text-muted-foreground hover:border-primary hover:text-foreground")}
              >
                {pickLocalized(c.name_i18n, c.name, lang)} · {pickLocalized(s.name_i18n, s.name, lang)}
              </button>
            ))}
          </span>
        ))}
      </div>

      {/* 已选中品牌时也要渲染：否则空品牌分类的深链会留下一个没有「清除」入口的筛选态 */}
      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        {(brands.length > 0 || brand) && (
          <>
            <button
              type="button"
              onClick={() => setBrandOpen(true)}
              aria-label={t("cat.pick_brand", "选择品牌")}
              className={"flex min-w-0 items-center gap-1.5 rounded-md border px-3 py-1 text-sm transition " + (brand ? CHIP_ON : CHIP_OFF)}
            >
              <span className="shrink-0">{t("cat.brand", "品牌")}</span>
              <b className={"max-w-[12rem] truncate " + (brand ? "" : "font-normal text-muted-foreground")}>
                {brand ? brandText(brand, lang) : t("cat.all_brands", "全部品牌")}
              </b>
              <span aria-hidden className="shrink-0 text-xs opacity-70">▾</span>
            </button>
            {brand && (
              <button
                type="button"
                onClick={() => pickBrand("")}
                className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                {t("cat.clear_brand", "清除品牌")}
              </button>
            )}
          </>
        )}
        <ProductToolbar sort={sort} onSort={pickSort} />
      </div>

      {brandOpen && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
          onClick={() => setBrandOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={t("cat.pick_brand", "选择品牌")}
        >
          <div className="flex max-h-[86vh] w-full max-w-md flex-col border border-border/70 bg-background" onClick={(e) => e.stopPropagation()}>
            <p className="flex items-center justify-between gap-2 border-b px-4 py-3">
              <b className="text-sm">{t("cat.pick_brand", "选择品牌")}</b>
              <button
                type="button"
                onClick={() => setBrandOpen(false)}
                aria-label={t("common.close", "关闭")}
                className="border px-2 leading-5 text-muted-foreground hover:border-primary hover:text-foreground"
              >
                ×
              </button>
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => pickBrand("")} className={CHIP + (brand === "" ? CHIP_ON : CHIP_OFF)}>
                  {t("cat.all_brands", "全部品牌")}
                </button>
                {brands.map((b) => (
                  <button
                    key={b.brand}
                    type="button"
                    onClick={() => pickBrand(b.brand)}
                    className={CHIP + (brand === b.brand ? CHIP_ON : "bg-card/60 text-muted-foreground hover:border-primary hover:text-foreground")}
                  >
                    {brandText(b.brand, lang)}
                    <span className="ml-1 text-xs opacity-70">{b.products}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {!loaded && !error && (
        <div className="grid place-items-center py-14">
          <CartLoading label={t("home.loading", "正在加载商品…")} />
        </div>
      )}
      {error && <p className="py-10 text-center text-sm text-muted-foreground">{error}</p>}
      {loaded && !error && items.length === 0 && (
        <p className="rounded-2xl border bg-card px-4 py-14 text-center text-sm text-muted-foreground">
          {t("cat.empty", "该分类下还没有上架商品，稍后再来看看")}
        </p>
      )}
      {items.length > 0 && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((p) => <ProductCard key={p.id} item={p} />)}
        </div>
      )}
      {hasMore && !loading && (
        <div className="grid place-items-center">
          <button type="button" onClick={loadMore} className="rounded-md border bg-card px-6 py-1.5 text-sm hover:border-primary">{t("common.loading_more", "加载更多")}</button>
        </div>
      )}
      {loading && loaded && <p className="text-center text-sm text-muted-foreground">{t("common.loading", "加载中…")}</p>}
    </div>
  );
}
