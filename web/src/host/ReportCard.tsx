import { Button, Card, Table, Text } from '@mantine/core';
import { useId, useState } from 'react';
import type { Category } from '../api/types.ts';
import { fmt, formatTime } from '../i18n/format.ts';
import { useLocale, useT } from '../i18n/i18n.tsx';
import { STATUS_COLOR } from '../ui/theme.ts';
import classes from './ReportCard.module.css';

type Report = Category['reports'][number];
const REPORT_STATUS = { OK: 'ok', WARN: 'warning', CRIT: 'critical' } as const;
const PREVIEW_ROWS = 10;

function ReportStatusDot({ status }: { status: Report['status'] }) {
  const t = useT();
  const state = REPORT_STATUS[status];
  const label = t.status[state];
  return (
    <span
      className={classes.dot}
      data-report-status={state}
      role="img"
      aria-label={label}
      title={label}
      style={{ backgroundColor: `var(--mantine-color-${STATUS_COLOR[state]}-filled)` }}
    />
  );
}

export function ReportCard({ report }: { report: Report }) {
  const { locale, t } = useLocale();
  const [showAll, setShowAll] = useState(false);
  const tableId = useId();
  const preview = report.rows.filter((row, index) => index < PREVIEW_ROWS || row.status !== 'OK');
  const hidden = report.rows.length - preview.length;
  const rows = showAll ? report.rows : preview;
  const columns = report.columns.flatMap((name, index) =>
    name === 'STATUS' ? [] : [{ name, index }],
  );
  return (
    <Card withBorder padding="sm" className={classes.report}>
      <Text component="h2" fw={500} className={classes.heading}>
        {report.title} · {report.rows.length}
        <ReportStatusDot status={report.status} />
      </Text>
      <Text size="xs" c="dimmed">
        {fmt(t.host.reportCheckedAt, { time: formatTime(report.checkedAt, locale) })}
        {report.stale && ` · ${t.host.staleReport}`}
      </Text>
      <Table.ScrollContainer minWidth={0} mt="sm">
        <Table
          id={tableId}
          aria-label={report.title}
          className={classes.table}
          style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
          data={{
            head: columns.length ? columns.map(({ name }) => name) : undefined,
            body: rows.map(({ cells, status }) => {
              const [first, ...rest] = columns.map(({ index }) => cells[index]);
              return [
                <span key="status-marker" className={classes.firstCell}>
                  <ReportStatusDot status={status} />
                  {first}
                </span>,
                ...rest,
              ];
            }),
          }}
        />
      </Table.ScrollContainer>
      {hidden > 0 && (
        <Button
          variant="subtle"
          mt="xs"
          style={{ alignSelf: 'flex-start' }}
          aria-controls={tableId}
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? t.host.showFewerReportRows : fmt(t.host.showMoreReportRows, { count: hidden })}
        </Button>
      )}
    </Card>
  );
}
