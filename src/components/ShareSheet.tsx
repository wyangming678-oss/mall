import { useEffect, useState } from "react";
import { useSite } from "../site";
import { resolveAssetUrl } from "./BrandMark";
import { SocialIcon } from "./SocialIcon";

/** 社媒直达分享：URL 拼法各家公开 intent，无需 App Key，客户端一行跳转 */
const TARGETS = [
  { name: "WhatsApp", link: (url: string, text: string) => `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}` },
  { name: "Telegram", link: (url: string, text: string) => `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}` },
  { name: "Facebook", link: (url: string) => `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}` },
  { name: "X", link: (url: string, text: string) => `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}` },
];

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

/** 文件名只留安全字符，避免标题里的 / \ : ? 把下载名搞坏 */
function fileName(title: string, ext: string): string {
  const base = title.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${base || "product"}.${ext}`;
}

export function ShareSheet({ title, text, url, imageKey, onClose }: { title: string; text: string; url: string; imageKey: string | null; onClose: () => void }) {
  const { t } = useSite();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const canNative = typeof navigator !== "undefined" && typeof navigator.share === "function";

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function shareNative() {
    try {
      await navigator.share({ title, text, url });
    } catch (e) {
      // 用户自己关掉系统面板不算失败
      if (!(e instanceof DOMException && e.name === "AbortError")) setNotice(t("share.failed", "分享未完成，请重试"));
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setNotice(t("share.copied", "链接已复制"));
    } catch {
      // 非安全上下文或浏览器拒绝写剪贴板时，链接框仍可手动全选复制
      setNotice(t("share.copy_failed", "复制失败，请长按下方链接手动复制"));
    }
  }

  async function saveImage() {
    setBusy(true);
    setNotice("");
    let imageUrl: string | null = null;
    let fetched = false;
    try {
      // 图片地址按当前看的那张现签，没图/签不到都只提示，不给一个点了没反应的按钮
      imageUrl = imageKey ? await resolveAssetUrl(imageKey) : null;
      if (!imageUrl) {
        setNotice(t("share.no_image", "该商品暂无图片"));
        return;
      }
      const blob = await (await fetch(imageUrl)).blob();
      fetched = true;
      const name = fileName(title, EXT[blob.type] ?? "jpg");
      const file = new File([blob], name, { type: blob.type || "image/jpeg" });
      if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title, text });
      } else {
        const href = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = href;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(href), 2000);
        setNotice(t("share.image_saved", "图片已保存"));
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
      if (imageUrl && !fetched) {
        // 图片存储地址没开跨源许可时 fetch 会被浏览器拦下：把原图开出来，让他长按/右键保存
        window.open(imageUrl, "_blank", "noopener,noreferrer");
        setNotice(t("share.image_opened", "图片已打开，长按或右键即可保存"));
      } else {
        setNotice(t("share.image_failed", "图片保存失败，请稍后再试"));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("share.title", "分享商品")}
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4"
    >
      {/* min-w-0：标题那行不换行，不给它的话 Safari 会按整条标题算出面板最小宽度，把面板顶出屏幕 */}
      <div className="flex max-h-[86vh] w-full min-w-0 max-w-md flex-col border bg-card" onClick={(e) => e.stopPropagation()}>
        <p className="flex items-center justify-between gap-2 border-b px-4 py-3">
          <b className="text-sm text-foreground">{t("share.title", "分享商品")}</b>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close", "关闭")}
            className="border px-2 leading-5 text-muted-foreground hover:border-primary hover:text-foreground"
          >
            ×
          </button>
        </p>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <p className="min-w-0 truncate text-xs text-muted-foreground">{title}</p>

          <div className="mt-3 grid grid-cols-4 gap-2">
            {TARGETS.map((item) => (
              <button
                key={item.name}
                type="button"
                onClick={() => window.open(item.link(url, text), "_blank", "noopener,noreferrer")}
                aria-label={item.name}
                title={item.name}
                className="grid h-12 place-items-center border bg-background text-foreground transition hover:border-primary"
              >
                <SocialIcon name={item.name} />
              </button>
            ))}
          </div>

          {canNative && (
            <button type="button" onClick={shareNative} className="mt-2 w-full brand-gradient px-3 py-2 text-sm font-medium text-white transition hover:brightness-105">
              {t("share.more", "更多应用")}
            </button>
          )}

          <div className="mt-3 flex items-stretch gap-2">
            <input
              readOnly
              value={url}
              aria-label={t("share.link", "商品链接")}
              onFocus={(e) => e.currentTarget.select()}
              className="h-9 min-w-0 flex-1 border bg-background px-2 text-xs text-muted-foreground outline-none focus:border-primary"
            />
            <button type="button" onClick={copyLink} className="h-9 shrink-0 border bg-background px-3 text-sm transition hover:border-primary hover:text-primary">
              {t("share.copy", "复制链接")}
            </button>
          </div>

          <button
            type="button"
            onClick={saveImage}
            disabled={busy}
            className="mt-2 w-full border bg-background px-3 py-2 text-sm transition hover:border-primary hover:text-primary disabled:opacity-50"
          >
            {t("share.image", "保存图片")}
          </button>

          {notice && (
            <p role="status" className="mt-2 text-xs text-muted-foreground">
              {notice}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
