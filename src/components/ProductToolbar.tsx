// 商品列表通用筛选条：品牌 / 类型 / 排序。
// 品牌值保持库内原文（只翻显示，见 tagL10n.ts），类型即分类 id（父级带子级前缀）。
import { useSite } from "../site";
import { pickLocalized } from "../const";
import { brandText } from "../tagL10n";
import { useCatalogBrands, useCatalogCategories } from "../catalog";

export const SORT_VALUES = ["default", "price_desc", "price_asc", "sales", "installment"] as const;
export type SortValue = (typeof SORT_VALUES)[number];

export function normalizeSort(v: string | undefined): SortValue {
  return (SORT_VALUES as readonly string[]).includes(v ?? "") ? (v as SortValue) : "default";
}

const SEL = "h-9 min-w-0 flex-1 basis-0 rounded-md border bg-card px-2 text-sm sm:flex-none sm:basis-auto";

interface Props {
  brand?: string;
  onBrand?: (b: string) => void;
  /** 品牌聚合按分类收窄；不传则全站 */
  brandScope?: string | null;
  typeId?: string;
  onType?: (id: string) => void;
  sort: string;
  onSort: (s: SortValue) => void;
}

export function ProductToolbar({ brand, onBrand, brandScope, typeId, onType, sort, onSort }: Props) {
  const { t, lang } = useSite();
  const brands = useCatalogBrands(onBrand ? (brandScope ?? null) : null);
  const categories = useCatalogCategories();

  const types = categories.flatMap((c) => [
    { id: c.id, label: pickLocalized(c.name_i18n, c.name, lang) },
    ...(c.children ?? []).map((s) => ({
      id: s.id,
      label: `${pickLocalized(c.name_i18n, c.name, lang)} · ${pickLocalized(s.name_i18n, s.name, lang)}`,
    })),
  ]);

  const hasBrand = !!onBrand && (brands.length > 0 || !!brand);
  const hasType = !!onType && types.length > 0;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {hasBrand && (
        <select
          value={brand ?? ""}
          onChange={(e) => onBrand?.(e.target.value)}
          aria-label={t("filter.brand", "品牌")}
          className={SEL}
        >
          <option value="">{t("cat.all_brands", "全部品牌")}</option>
          {brands.map((b) => (
            <option key={b.brand} value={b.brand}>{brandText(b.brand, lang)} ({b.products})</option>
          ))}
        </select>
      )}
      {hasType && (
        <select
          value={typeId ?? ""}
          onChange={(e) => onType?.(e.target.value)}
          aria-label={t("filter.type", "类型")}
          className={SEL}
        >
          <option value="">{t("filter.all_types", "全部类型")}</option>
          {types.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
      )}
      <select
        value={sort}
        onChange={(e) => onSort(normalizeSort(e.target.value))}
        aria-label={t("filter.sort", "排序")}
        className={SEL}
      >
        {SORT_VALUES.map((s) => <option key={s} value={s}>{t(`sort.${s}`, s)}</option>)}
      </select>
    </div>
  );
}
