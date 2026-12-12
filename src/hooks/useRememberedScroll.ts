import { useLayoutEffect, useRef } from 'react';

/** Keeps a list's scroll position across unmounts and restarts. `ready` turns true once the list has its content. */
export function useRememberedScroll(storageKey: string, ready: boolean, paused = false) {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (ready && scrollRef.current) scrollRef.current.scrollTop = Number(localStorage.getItem(storageKey)) || 0;
  }, [storageKey, ready]);

  const handleScroll = () => {
    // Emptying or filtering the list clamps its scroll, which is not a position the user picked.
    if (ready && !paused && scrollRef.current) localStorage.setItem(storageKey, String(scrollRef.current.scrollTop));
  };

  return { scrollRef, handleScroll };
}
