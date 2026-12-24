import { useEffect, useState } from "react";
import { useSite } from "../site";
import { resolveAssetUrl } from "./BrandMark";

// 商品图全屏查看器：详情页点主图/缩略图唤起。
// 只做「看大图 + 多图切换」，不缩放（图源已是原图，缩放交给浏览器双指/右键）。
export function ImageViewer({ keys, index, alt, onIndex, onClose }: {
  keys: (string | null)[];
  index: number;
  alt: string;
  onIndex: (next: number) => void;
  onClose: () => void;
}) {
  const { t } = useSite();
  const [url, setUrl] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const key = keys[index] ?? null;
  const multi = keys.length > 1;

  useEffect(() => {
    let alive = true;
    setUrl(null);
    setBroken(false);
    if (key) void resolveAssetUrl(key).then((u) => { if (alive) setUrl(u); });
    return () => { alive = false; };
  }, [key]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (multi && e.key === "ArrowRight") onIndex((index + 1) % keys.length);
      else if (multi && e.key === "ArrowLeft") onIndex((index - 1 + keys.length) % keys.length);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [index, keys.length, multi, onClose, onIndex]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("product.viewer_aria", "商品图片查看")}
      className="fixed inset-0 z-50 flex flex-col bg-black/85"
      onClick={onClose}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-3 text-white">
        <span className="min-w-0 truncate text-sm">{alt}</span>
        <div className="flex shrink-0 items-center gap-2">
          {multi && <span className="text-xs tabular-nums text-white/75">{index + 1} / {keys.length}</span>}
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close", "关闭")}
            className="grid size-8 place-items-center rounded-md border border-white/40 text-sm hover:bg-white/10"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center px-4 pb-2">
        {url && !broken
          ? <img src={url} alt={alt} className="max-h-full max-w-full object-contain" onError={() => setBroken(true)} />
          : <span className="text-sm text-white/60">{t("product.viewer_empty", "该图片暂时无法显示")}</span>}
        {multi && (
          <>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onIndex((index - 1 + keys.length) % keys.length); }}
              aria-label={t("product.viewer_prev", "上一张")}
              className="absolute left-1 grid size-10 place-items-center rounded-full border border-white/30 text-lg text-white hover:bg-white/10 sm:left-3"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onIndex((index + 1) % keys.length); }}
              aria-label={t("product.viewer_next", "下一张")}
              className="absolute right-1 grid size-10 place-items-center rounded-full border border-white/30 text-lg text-white hover:bg-white/10 sm:right-3"
            >
              ›
            </button>
          </>
        )}
      </div>

      {multi && (
        <div className="flex shrink-0 justify-center gap-2 overflow-x-auto px-4 py-3">
          {keys.map((k, i) => (
            <Thumb key={k ?? `blank-${i}`} index={i} imageKey={k} active={i === index} onPick={() => onIndex(i)} />
          ))}
        </div>
      )}
    </div>
  );
}

function Thumb({ index, imageKey, active, onPick }: { index: number; imageKey: string | null; active: boolean; onPick: () => void }) {
  const { tf } = useSite();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    if (imageKey) void resolveAssetUrl(imageKey).then((u) => { if (alive) setUrl(u); });
    return () => { alive = false; };
  }, [imageKey]);
  return (
    <button
      type="button"
      onClick={(e) => { e.stopPropagation(); onPick(); }}
      aria-label={tf("product.thumb_n", { n: index + 1 }, "第 {n} 张图")}
      className={"size-12 shrink-0 overflow-hidden rounded-md border bg-white/5 p-0.5 " + (active ? "border-white" : "border-white/30 opacity-70 hover:opacity-100")}
    >
      {url ? <img src={url} alt="" className="size-full rounded object-cover" /> : null}
    </button>
  );
}
