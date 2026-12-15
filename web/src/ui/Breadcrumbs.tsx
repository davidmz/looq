import { Anchor, Breadcrumbs as MantineBreadcrumbs, Text } from '@mantine/core';
import { Link } from 'react-router';
import { useT } from '../i18n/i18n.tsx';
import type { Crumb } from './crumbs.ts';

/** A house for the host list, then the given crumbs; the last one is the current page. */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  const t = useT();
  return (
    <MantineBreadcrumbs role="navigation" aria-label={t.nav.path} separator="›" separatorMargin={6}>
      <Anchor component={Link} to="/" className="tap" size="sm" aria-label={t.nav.home}>
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          style={{ verticalAlign: '-2px' }}
        >
          <path d="M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10" />
        </svg>
      </Anchor>
      {items.map((c, i) =>
        c.to && i < items.length - 1 ? (
          <Anchor key={c.label} component={Link} to={c.to} className="tap" size="sm">
            {c.label}
          </Anchor>
        ) : (
          <Text key={c.label} size="sm" c="dimmed" aria-current="page">
            {c.label}
          </Text>
        ),
      )}
    </MantineBreadcrumbs>
  );
}
