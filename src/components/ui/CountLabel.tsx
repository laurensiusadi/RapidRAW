import type { ReactNode } from 'react';

export default function CountLabel({ children }: { children: ReactNode }) {
  return <span className="shrink-0 whitespace-nowrap text-text-secondary text-xs tabular-nums">{children}</span>;
}
