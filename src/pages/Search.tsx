// 搜索结果页 /search：顶栏搜索落到这里，页面自带输入框可原地改写关键词
import { useEffect, useState, type FormEvent } from "react";
import { Link, navigate, useQuery } from "../router";
import { useCatalogProducts } from "../catalog";
import { useSite } from "../site";
import { CartLoading } from "../components/CartLoading";
import { ProductCard } from "../components/ProductCard";
import { ProductToolbar, normalizeSort } from "../components/ProductToolbar";
import { useSeo } from "../seo";
import { Input } from "@/components/ui/input";

export function SearchPage() {
  const { t, tf, config } = useSite();
  const query = useQuery();
  const keyword = query.q ?? "";
  const brand = query.brand ?? "";
  const typeId = query.type ?? "";
  const sort = normalizeSort(query.sort);
  const [text, setText] = useState(keyword);
  useEffect(() => { setText(keyword); }, [keyword]);

  const siteName = config?.brand.site_name ?? "";
  const seoTitle = keyword ? tf("cat.search_title", { kw: keyword }, "搜索：{kw}") : t("site.search", "搜索商品");
  useSeo({
    title: siteName ? `${seoTitle} · ${siteName}` : seoTitle,
    description: keyword ? tf("seo.search_desc", { kw: keyword }, "") : undefined,
    path: keyword ? `/search?q=${encodeURIComponent(keyword)}` : "/search",
    // 搜索结果页本身不进索引；站内搜索靠 home 的 SearchAction 发现
    noindex: true,
  });

  const { items, loading, loaded, error, hasMore, loadMore } = useCatalogProducts({
    keyword,
    brand,
    category_id: typeId || null,
    sort,
  });

  function push(next: { kw?: string; brand?: string; type?: string; sort?: string }) {
    const kw = next.kw ?? keyword;
    const b = next.brand ?? brand;
    const ty = next.type ?? typeId;
    const s = next.sort ?? sort;
    const params = new URLSearchParams();
    if (kw.trim()) params.set("q", kw.trim());
    if (b) params.set("brand", b);
    if (ty) params.set("type", ty);
    if (s && s !== "default") params.set("sort", s);
    const qs = params.toString();
    navigate(qs ? `/search?${qs}` : "/search");
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    push({ kw: text.trim() });
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6">
      <form onSubmit={submit} className="flex items-center gap-2">
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("search.placeholder", "搜索商品名称 / 关键词")}
          aria-label={t("site.search", "搜索商品")}
          maxLength={50}
          className="h-10 flex-1"
        />
        <button type="submit" className="h-10 shrink-0 rounded-md brand-gradient px-5 text-sm font-medium text-white">{t("common.search", "搜索")}</button>
      </form>

      <div className="border-y border-border/70 py-2">
        <ProductToolbar
          brand={brand}
          onBrand={(b) => push({ brand: b })}
          typeId={typeId}
          onType={(id) => push({ type: id })}
          sort={sort}
          onSort={(s) => push({ sort: s })}
        />
      </div>

      {keyword ? (
        <p className="text-sm text-muted-foreground">
          {tf("search.results_for", { kw: keyword }, "“{kw}” 的搜索结果")}{loaded && !error ? tf("search.result_count", { n: items.length }, " · 共 {n} 件") : ""}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">{t("search.idle_hint", "输入关键词开始搜索商品。")}</p>
      )}

      {error && <p className="py-10 text-center text-sm text-muted-foreground">{error}</p>}
      {keyword && !loaded && !error && (
        <div className="grid place-items-center py-14"><CartLoading label={t("search.loading", "正在搜索商品…")} /></div>
      )}
      {keyword && loaded && !error && items.length === 0 && (
        <div className="flex flex-col items-center gap-2 border-y border-border/70 py-14 text-center">
          <p className="text-sm text-muted-foreground">{t("search.empty", "没有找到相关商品")}</p>
          <p className="max-w-md text-xs text-muted-foreground">{t("search.empty_hint", "换个关键词试试，或到")} <Link to="/category" className="text-primary underline">{t("home.nav_all_category", "全部分类")}</Link> {t("search.empty_tail", "浏览。")}</p>
        </div>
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
