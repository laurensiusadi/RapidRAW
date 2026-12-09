import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { Invokes } from '../types/invokes';

export interface PreviewPick {
  path: string;
  rating: number;
  aspect: number;
}

export interface FolderPreview {
  path: string;
  picks: PreviewPick[];
  starred: number;
}

// ponytail: picks are cached for the session; a rating change shows up after "Refresh Folders" or a restart.
const previews = new Map<string, FolderPreview>();
const thumbnails = new Map<string, string>();

const listeners = new Set<() => void>();
let version = 0;

const notify = () => {
  version += 1;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const requestedFolders = new Set<string>();
const pendingFolders = new Set<string>();
let folderFlush: ReturnType<typeof setTimeout> | null = null;

const flushFolders = async () => {
  folderFlush = null;
  const paths = [...pendingFolders];
  pendingFolders.clear();
  try {
    const result = await invoke<FolderPreview[]>(Invokes.GetFolderPreviews, { paths });
    result.forEach((preview) => previews.set(preview.path, preview));
    notify();
  } catch (error) {
    console.error('Failed to load folder previews:', error);
    paths.forEach((path) => requestedFolders.delete(path));
  }
};

const requestFolderPreview = (path: string) => {
  if (requestedFolders.has(path)) return;
  requestedFolders.add(path);
  pendingFolders.add(path);
  folderFlush ??= setTimeout(flushFolders, 0);
};

let generation = 0;

export const clearFolderPreviews = () => {
  previews.clear();
  requestedFolders.clear();
  generation += 1;
  notify();
};

const MAX_ACTIVE_THUMBNAILS = 4;
const wanted = new Map<string, number>();
const thumbnailQueue: string[] = [];
const loading = new Set<string>();
const failed = new Set<string>();

const pumpThumbnails = () => {
  while (loading.size < MAX_ACTIVE_THUMBNAILS && thumbnailQueue.length > 0) {
    const path = thumbnailQueue.shift()!;
    if (!wanted.has(path) || thumbnails.has(path) || loading.has(path)) continue;
    loading.add(path);
    invoke<string>(Invokes.GetFolderPreviewThumbnail, { path })
      .then((file) => {
        thumbnails.set(path, convertFileSrc(file.replace(/\\/g, '/')));
        notify();
      })
      .catch(() => failed.add(path))
      .finally(() => {
        loading.delete(path);
        pumpThumbnails();
      });
  }
};

const wantThumbnails = (paths: string[]) => {
  paths.forEach((path) => {
    wanted.set(path, (wanted.get(path) ?? 0) + 1);
    if (!thumbnails.has(path) && !loading.has(path) && !failed.has(path) && !thumbnailQueue.includes(path)) {
      thumbnailQueue.push(path);
    }
  });
  pumpThumbnails();
  return () =>
    paths.forEach((path) => {
      const count = (wanted.get(path) ?? 1) - 1;
      if (count > 0) wanted.set(path, count);
      else wanted.delete(path);
    });
};

export function useFolderPreview(path: string, enabled: boolean): FolderPreview | undefined {
  const currentGeneration = useSyncExternalStore(subscribe, () => generation);
  useEffect(() => {
    if (enabled) requestFolderPreview(path);
  }, [path, enabled, currentGeneration]);
  return useSyncExternalStore(subscribe, () => (enabled ? previews.get(path) : undefined));
}

/** Tiny thumbnail URLs for `picks`, loaded only while `active` (on screen), four at a time. */
export function usePreviewThumbnails(picks: PreviewPick[] | undefined, active: boolean) {
  const key = picks?.map((pick) => pick.path).join('\n') ?? '';
  useEffect(() => {
    if (!active || !key) return;
    return wantThumbnails(key.split('\n'));
  }, [key, active]);
  useSyncExternalStore(subscribe, () => version);
  return picks?.map((pick) => thumbnails.get(pick.path)) ?? [];
}

export function useInView(ref: RefObject<Element | null>) {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { rootMargin: '120px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return inView;
}
