import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Star } from 'lucide-react';
import clsx from 'clsx';
import { useFolderPreview, useInView, usePreviewThumbnails, type FolderPreview } from '../../../store/folderPreviews';
import { modalRoot } from '../../../utils/modalRoot';

const BANNER_HEIGHT = 60;
const PEEK_WIDTH = 288;
const PEEK_HEIGHT = 216;
const CAPTION_SHADOW = '0 1px 2px rgba(0, 0, 0, 0.7)';

/** Fills its slot and fades in once decoded; the slot's size never depends on it. */
function PreviewImage({ url }: { url?: string }) {
  const [loaded, setLoaded] = useState(false);
  if (!url) return null;
  return (
    <img
      src={url}
      alt=""
      draggable={false}
      decoding="async"
      onLoad={() => setLoaded(true)}
      className={clsx(
        'w-full h-full object-cover transition-opacity duration-200',
        loaded ? 'opacity-100' : 'opacity-0',
      )}
    />
  );
}

interface FolderBannerProps {
  /** Undefined while the folder's picks load: the banner keeps its size and shows no slots yet. */
  preview?: FolderPreview;
  name: string;
  count?: number;
  trailing?: ReactNode;
}

/** A justified row of the folder's preview photos with its name and count over a gradient. */
export function FolderBanner({ preview, name, count, trailing }: FolderBannerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const thumbnails = usePreviewThumbnails(preview?.picks, inView);

  return (
    <div ref={ref} className="relative h-15 overflow-hidden rounded-md bg-surface">
      <div className="absolute inset-0 flex flex-wrap gap-0.5 overflow-hidden">
        {preview?.picks.map((pick, index) => (
          <div
            key={pick.path}
            className="h-full overflow-hidden bg-card-active"
            style={{ flex: `${pick.aspect} 1 ${pick.aspect * BANNER_HEIGHT}px` }}
          >
            <PreviewImage url={thumbnails[index]} />
          </div>
        ))}
      </div>
      <div className="absolute inset-0 bg-linear-to-t from-black/80 via-black/35 via-50% to-transparent" />
      <div
        className="absolute inset-x-0 bottom-0 flex items-center gap-2 pb-1 pl-2 pr-1 text-white"
        style={{ textShadow: CAPTION_SHADOW }}
      >
        <span className="min-w-0 flex-1 truncate select-none">{name}</span>
        {count !== undefined && <span className="shrink-0 text-xs tabular-nums text-white/85">{count}</span>}
        {trailing ?? <div className="w-1 h-5 shrink-0" aria-hidden="true" />}
      </div>
    </div>
  );
}

interface FolderPeekProps {
  path: string;
  name: string;
  count?: number;
  anchor: DOMRect;
}

/** Eight preview photos beside a hovered folder row. */
export function FolderPeek({ path, name, count, anchor }: FolderPeekProps) {
  const preview = useFolderPreview(path, true);
  const thumbnails = usePreviewThumbnails(preview?.picks, true);
  if (!preview?.picks.length) return null;

  const left = Math.min(anchor.right + 16, window.innerWidth - PEEK_WIDTH - 8);
  const top = Math.max(8, Math.min(anchor.top - 10, window.innerHeight - PEEK_HEIGHT - 8));

  return createPortal(
    <div
      className="fixed z-50 pointer-events-none rounded-lg border border-border-color/50 bg-surface/95 p-2.5 shadow-xl backdrop-blur-md"
      style={{ left, top, width: PEEK_WIDTH }}
    >
      <div className="flex items-baseline gap-2 px-0.5 pb-2 text-sm font-medium text-text-primary">
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {count !== undefined && <span className="text-xs font-normal tabular-nums text-text-secondary">{count}</span>}
      </div>
      <div className="grid grid-cols-4 gap-1">
        {preview.picks.map((pick, index) => (
          <div key={pick.path} className="relative aspect-square overflow-hidden rounded-md bg-card-active">
            <PreviewImage url={thumbnails[index]} />
            {pick.rating > 0 && (
              <Star
                size={10}
                className="absolute right-1 bottom-1 fill-white text-white drop-shadow-[0_0_2px_rgba(0,0,0,0.9)]"
              />
            )}
          </div>
        ))}
      </div>
      {preview.starred > 0 && (
        <div className="flex items-center gap-1.5 px-0.5 pt-2 text-xs tabular-nums text-text-secondary">
          <Star size={12} className="fill-current" />
          {preview.starred}
        </div>
      )}
    </div>,
    modalRoot(),
  );
}
