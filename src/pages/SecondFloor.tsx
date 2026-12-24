// 商城二楼会场页（文档G）：纯展示层，数据源为 bootstrap 的 second_floor 生效视图。
// present=false 时不可达（首页不挂手势/入口），直接深链回落首页。
// 局部换肤：sf.theme 注入容器 CSS 变量，只影响本子树，不动全局 documentElement。
// 促销专区：只出商品（活动/品牌专区入口与楼层卡不再渲染），价格限定 150,000–300,000 ARS。
import { useEffect, useState, type CSSProperties } from "react";
import { useSite, themeVars } from "../site";
import { Link, RedirectTo, navigate, usePath } from "../router";
import { useAssetUrl } from "../components/BrandMark";
import { useCatalogPinned, useCatalogProducts } from "../catalog";
import { pickLocalized } from "../const";
import { BannerCarousel, moduleTitle } from "./Home";
import { ProductCard } from "../components/ProductCard";
import { ProductToolbar, normalizeSort } from "../components/ProductToolbar";
import { CartLoading } from "../components/CartLoading";

// 分：150,000–300,000 ARS
const PROMO_MIN = 15_000_000;
const PROMO_MAX = 30_000_000;

const inRange = (p: { min_price: number | null }) =>
  p.min_price !== null && p.min_price >= PROMO_MIN && p.min_price <= PROMO_MAX;

export function SecondFloorPage() {
  const { secondFloor, config, ready, lang, t } = useSite();
  const path = usePath();
  const [brand, setBrand] = useState("");
  const [typeId, setTypeId] = useState("");
  const [sort, setSort] = useState<string>("default");

  // 上滑关闭：触摸起始 Y → 结束 Y 明显上移则返回首页（与首页下拉进入对称）
  useEffect(() => {
    if (!secondFloor?.present) return undefined;
    let startY: number | null = null;
    const onStart = (e: TouchEvent) => {
      startY = e.touches[0]?.clientY ?? null;
    };
    const onEnd = (e: TouchEvent) => {
      if (startY === null) return;
      const dy = (e.changedTouches[0]?.clientY ?? startY) - startY;
      startY = null;
      if (dy < -80 && window.scrollY <= 0) navigate("/");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") navigate("/");
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchend", onEnd, { passive: true });
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("keydown", onKey);
    };
  }, [secondFloor?.present]);

  const catalog = useCatalogProducts({
    minPrice: PROMO_MIN,
    maxPrice: PROMO_MAX,
    brand,
    category_id: typeId || null,
    sort,
  });
  const pinned = useCatalogPinned("activity");
  const bg = useAssetUrl(secondFloor?.present ? secondFloor.background_key : null);

  if (!secondFloor || !secondFloor.present) {
    // 未生效或未加载：回落首页，避免空会场（ready 前不跳，等 bootstrap）
    if (ready || path !== "/activity") return <RedirectTo to="/" />;
    return null;
  }

  const modules = secondFloor.modules.slice().sort((a, b) => a.sort - b.sort);
  const moduleOf = (type: string) => modules.find((m) => m.module === type);

  // 勾选「促销专区」投放位的商品排在前面（同样受价格区间约束）
  const pinnedInRange = pinned.filter(inRange);
  const pinnedIds = new Set(pinnedInRange.map((p) => p.id));
  const items = [...pinnedInRange, ...catalog.items.filter((p) => !pinnedIds.has(p.id))];
  const banner = moduleOf("banner");
  const sfLabel = pickLocalized(secondFloor.title_i18n, secondFloor.title, lang);

  return (
    <div
      className="flex min-h-dvh flex-col animate-fade-up"
      style={themeVars(secondFloor.theme) as CSSProperties}
    >
      {/* 会场顶栏：返回 + 标题，直角高对比，活动色由容器 theme 决定 */}
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-border/70 bg-background/95 px-4 py-2.5 backdrop-blur">
        <button
          type="button"
          onClick={() => navigate("/")}
          aria-label={t("common.back_home", "返回首页")}
          className="flex shrink-0 items-center gap-1 py-1 text-sm text-muted-foreground transition hover:text-primary"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M15 6l-6 6 6 6" />
          </svg>
          {t("common.back", "返回")}
        </button>
        <h1 className="min-w-0 flex-1 truncate text-center text-base font-semibold text-foreground">
          {sfLabel || moduleTitle(banner, t, lang) || t("home.activity", "促销专区")}
        </h1>
        <span className="w-12 shrink-0" aria-hidden />
      </header>

      {/* 会场背景：background_key 生效时铺在内容之上顶区，无图则品牌渐变占位 */}
      <div className="relative bg-cover bg-center" style={bg ? { backgroundImage: `url(${bg})` } : undefined}>
        <div className={bg ? "bg-black/25" : "brand-gradient"}>
          <BannerCarousel module={banner} siteName={sfLabel || config?.brand?.site_name || t("home.activity", "促销专区")} />
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-4 py-4 md:gap-5 md:py-6">
        <p className="text-sm text-muted-foreground">{t("sf.promo_note", "本专区仅展示 150,000–300,000 比索的商品。")}</p>
        <ProductToolbar
          brand={brand}
          onBrand={setBrand}
          typeId={typeId}
          onType={setTypeId}
          sort={normalizeSort(sort)}
          onSort={setSort}
        />

        {catalog.error && <p className="py-10 text-center text-sm text-muted-foreground">{catalog.error}</p>}
        {!catalog.loaded && !catalog.error && (
          <div className="grid place-items-center py-14"><CartLoading label={t("home.loading", "正在加载商品…")} /></div>
        )}
        {catalog.loaded && !catalog.error && items.length === 0 && (
          <p className="border-y border-border/70 py-14 text-center text-sm text-muted-foreground">
            {t("sf.empty", "该价位还没有商品，敬请期待。")}
          </p>
        )}
        {items.length > 0 && (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {items.map((p) => <ProductCard key={p.id} item={p} />)}
          </div>
        )}
        {catalog.hasMore && !catalog.loading && (
          <div className="grid place-items-center">
            <button
              type="button"
              onClick={catalog.loadMore}
              className="rounded-md border bg-card px-6 py-1.5 text-sm hover:border-primary"
            >
              {t("common.loading_more", "加载更多")}
            </button>
          </div>
        )}
        {catalog.loading && catalog.loaded && <p className="text-center text-sm text-muted-foreground">{t("common.loading", "加载中…")}</p>}

        {secondFloor.cta.label && (
          <div className="mt-2 flex justify-center border-t border-border/70 pt-5 pb-2">
            <Link
              to={secondFloor.cta.link || "/category"}
              className="brand-gradient px-8 py-2.5 text-sm font-medium text-white shadow-sm transition hover:brightness-105"
            >
              {secondFloor.cta.label}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
