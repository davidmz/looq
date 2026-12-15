import type { CSSProperties } from 'react';
import { ICON_PATHS, iconKey } from './osIcons.ts';

/** The small icon of an operating system (`runtime.GOOS` as the agent reports it, the Linux and BSD ones by distribution from the version text); nothing for an unknown one. */
export function OsIcon({
  os,
  title,
  size = 16,
  style,
}: {
  os: string | null | undefined;
  title?: string | null;
  size?: number;
  style?: CSSProperties;
}) {
  const key = iconKey(os, title);
  if (!key) return null;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="currentColor"
      role="img"
      aria-label={title || os || undefined}
      data-os={key}
      style={{ flex: 'none', ...style }}
    >
      <title>{title || os}</title>
      <path d={ICON_PATHS[key]} />
    </svg>
  );
}
