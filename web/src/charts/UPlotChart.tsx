import { Box, Group, Text } from '@mantine/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { GraphData, GraphInfo } from '../api/types.ts';
import { type Locale, useT } from '../i18n/i18n.tsx';
import { buildBands } from './bands.ts';
import {
  axisWidth,
  binaryIncrs,
  formatAxis,
  formatMoment,
  formatTick,
  formatValue,
} from './format.ts';
import type { Range } from './range.ts';
import { scaleCap, yBounds } from './scale.ts';
import {
  align,
  fieldColors,
  fillColor,
  hasSpread,
  lastIndex,
  lastMoment,
  stack,
  swatchStyle,
} from './series.ts';
import { thresholdLines } from './thresholds.ts';

const HEIGHT = 200;
const HEIGHT_DETAIL = 320;
const LINE = { warning: '#f08c00', critical: '#e03131' };
const BAND_FILL = { warning: 'rgba(250, 176, 5, 0.22)', critical: 'rgba(240, 62, 62, 0.22)' };

type Props = {
  info: GraphInfo;
  data: GraphData;
  range: { from: number; to: number };
  /** Current time for open alert intervals; a prop so the component stays pure. */
  now: number;
  locale: Locale;
  dark: boolean;
  /** The detailed view: taller, min/max around the average, selection zoom. */
  detail?: boolean;
  /** Called with the selected window when the mouse selects a part of the chart. */
  onZoom?: (range: Range) => void;
};

/** One graph: a uPlot canvas with alert bands and a legend of values under the cursor. */
let measureCtx: CanvasRenderingContext2D | undefined;
const measure = () => {
  measureCtx ??= document.createElement('canvas').getContext('2d') as CanvasRenderingContext2D;
  return measureCtx;
};

export function UPlotChart({
  info,
  data,
  range,
  now,
  locale,
  dark,
  detail = false,
  onZoom,
}: Props) {
  const height = detail ? HEIGHT_DETAIL : HEIGHT;
  const t = useT();
  const host = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);

  const aligned = useMemo(() => align(data), [data]);
  const bands = useMemo(
    () => buildBands(data.alerts, range.from, range.to, now),
    [data.alerts, range.from, range.to, now],
  );
  const stacked = info.stack;
  // the top layer is drawn first so the lower ones show over it
  const order = useMemo(() => {
    const idx = aligned.fields.map((_, i) => i);
    return stacked ? idx.reverse() : idx;
  }, [aligned.fields, stacked]);
  const columns = useMemo(() => (stacked ? stack(aligned.ys) : aligned.ys), [aligned.ys, stacked]);
  // rolled-up data has a spread inside each bucket: shade min..max around the average
  const spread = detail && !stacked && hasSpread(aligned);
  const plotted = useMemo<uPlot.AlignedData>(
    () => [
      aligned.xs,
      ...order.map((i) => columns[i] as (number | null)[]),
      ...(spread ? order.map((i) => aligned.mins[i] as (number | null)[]) : []),
      ...(spread ? order.map((i) => aligned.maxs[i] as (number | null)[]) : []),
    ],
    [aligned, columns, order, spread],
  );
  // Drawn only where they fall inside the axis, which the data alone sets: a far threshold never
  // flattens the curve, and shows up once the graph nears it.
  const thresholds = useMemo(
    () => thresholdLines(info.fields, info.stack),
    [info.fields, info.stack],
  );

  const cap = useMemo(() => scaleCap(info), [info]);

  const labels = useMemo(() => {
    // colors follow the declared fields, so they do not shift when a series is absent
    const colors = fieldColors(info.fields.map((f) => f.key));
    return aligned.fields.map((key, i) => {
      const field = info.fields.findIndex((f) => f.key === key);
      return {
        key,
        label: info.fields[field]?.label ?? key,
        color: colors[field >= 0 ? field : i] ?? colors[0] ?? '#8a8a8a',
      };
    });
  }, [aligned.fields, info.fields]);

  // identity of the chart structure: polls make new arrays, but only a real change should rebuild
  const structure = JSON.stringify([order, labels, spread, detail]);

  // live values for the draw hooks, so a poll does not rebuild the chart
  const live = useRef({ plotted, range, bands, thresholds, cap, onZoom });
  live.current = { plotted, range, bands, thresholds, cap, onZoom };

  // biome-ignore lint/correctness/useExhaustiveDependencies: the chart is rebuilt only when its structure or theme changes; data and range arrive through `live`
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const text = dark ? '#a6a7ab' : '#495057';
    const grid = dark ? '#373a40' : '#e9ecef';
    const axis = {
      stroke: text,
      grid: { stroke: grid, width: 1 },
      ticks: { stroke: grid, width: 1 },
      font: '12px Inter, system-ui, sans-serif',
    };
    const opts: uPlot.Options = {
      width: Math.max(el.clientWidth, 200),
      height,
      // room on the right so the last time label is not cut off
      padding: [8, 24, 0, 0],
      legend: { show: false },
      // selection zoom is for the mouse (detail view only): a finger drag must scroll the page
      cursor: { drag: { x: detail, y: false, setScale: false }, points: { size: 7 } },
      scales: {
        x: { time: true, range: () => [live.current.range.from, live.current.range.to] },
        y: { range: (_u, min, max) => yBounds(stacked, min, max, live.current.cap) },
      },
      axes: [
        {
          ...axis,
          size: 28,
          values: (_u, splits, _i, _space, incr) => splits.map((v) => formatTick(v, incr, locale)),
        },
        {
          ...axis,
          ...(info.base === 1024 ? { incrs: binaryIncrs() } : {}),
          // measured, not guessed from the length: wide glyphs such as M were cut off. A separate
          // canvas: setting the font on the chart's own one changes how uPlot draws the labels.
          size: (_u, values) => {
            const ctx = measure();
            ctx.font = axis.font;
            return axisWidth((values ?? []).map((v) => ctx.measureText(v).width));
          },
          values: (_u, splits) => formatAxis(splits, info.base, locale),
        },
      ],
      series: [
        {},
        ...order.map((i) => {
          const color = (labels[i] as { color: string }).color;
          return {
            label: (labels[i] as { label: string }).label,
            stroke: color,
            width: 1.5,
            fill: stacked ? fillColor((labels[i] as { key: string }).key, color) : undefined,
            spanGaps: false,
            points: { show: false },
          } satisfies uPlot.Series;
        }),
        // invisible min and max lines; only the band between them is drawn
        ...(spread
          ? [...order, ...order].map(
              () =>
                ({
                  stroke: 'rgba(0,0,0,0)',
                  width: 1,
                  points: { show: false },
                  spanGaps: false,
                }) satisfies uPlot.Series,
            )
          : []),
      ],
      bands: spread
        ? order.map((i, k) => ({
            series: [1 + 2 * order.length + k, 1 + order.length + k] as [number, number],
            fill: `${(labels[i] as { color: string }).color}33`,
          }))
        : [],
      hooks: {
        drawClear: [
          (u) => {
            const { ctx, bbox } = u;
            for (const b of live.current.bands) {
              const x0 = Math.max(u.valToPos(b.from, 'x', true), bbox.left);
              const x1 = Math.min(u.valToPos(b.to, 'x', true), bbox.left + bbox.width);
              if (x1 <= x0) continue;
              ctx.fillStyle = BAND_FILL[b.state];
              ctx.fillRect(x0, bbox.top, x1 - x0, bbox.height);
            }
          },
        ],
        draw: [
          (u) => {
            const { ctx, bbox } = u;
            ctx.save();
            ctx.setLineDash([6, 4]);
            ctx.lineWidth = 1.5;
            // fainter on the small charts, where the lines are a hint, not the subject
            ctx.globalAlpha = detail ? 1 : 0.55;
            for (const l of live.current.thresholds) {
              const y = u.valToPos(l.value, 'y', true);
              if (y < bbox.top || y > bbox.top + bbox.height) continue;
              ctx.strokeStyle = LINE[l.level];
              ctx.beginPath();
              ctx.moveTo(bbox.left, y);
              ctx.lineTo(bbox.left + bbox.width, y);
              ctx.stroke();
            }
            ctx.restore();
          },
        ],
        setSelect: [
          (u) => {
            const { left, width } = u.select;
            if (width < 6) return;
            const from = Math.round(u.posToVal(left, 'x'));
            const to = Math.round(u.posToVal(left + width, 'x'));
            u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
            live.current.onZoom?.({ from, to });
          },
        ],
        setCursor: [(u) => setCursor(u.cursor.idx ?? null)],
      },
    };
    const u = new uPlot(opts, live.current.plotted, el);
    plot.current = u;
    // uPlot follows the mouse only. A finger gets the same cursor from pointer events; vertical
    // drags still scroll the page (pan-y), horizontal ones scrub along the chart.
    let touching = false;
    const finger = (e: PointerEvent) => {
      touching = e.pointerType !== 'mouse';
      if (!touching) return;
      const r = u.over.getBoundingClientRect();
      u.setCursor({ left: e.clientX - r.left, top: e.clientY - r.top });
    };
    // the browser's compatibility mouseleave after a tap would hide the values the tap showed
    u.over.addEventListener(
      'mouseleave',
      (e) => {
        if (touching) e.stopImmediatePropagation();
      },
      true,
    );
    u.over.style.touchAction = 'pan-y';
    u.over.addEventListener('pointerdown', finger);
    u.over.addEventListener('pointermove', finger);
    const resize = new ResizeObserver(() => {
      const w = Math.max(el.clientWidth, 200);
      if (w !== u.width) u.setSize({ width: w, height });
    });
    resize.observe(el);
    return () => {
      resize.disconnect();
      u.destroy();
      plot.current = null;
    };
  }, [info.key, info.base, stacked, dark, locale, structure, height]);

  // a poll brings new points, a new window and new bands into the same chart
  useEffect(() => {
    plot.current?.setData(plotted);
  }, [plotted]);

  const empty = aligned.xs.length === 0;
  const last = aligned.ys.map(lastIndex);
  const fixed = cursor !== null && cursor < aligned.xs.length;
  return (
    <div>
      <Box
        ref={host}
        data-testid="chart"
        data-bands={bands.length}
        data-points={aligned.xs.length}
        data-spread={spread ? 1 : 0}
        data-thresholds={thresholds.length}
        style={{ width: '100%', minHeight: height, display: empty ? 'none' : undefined }}
      />
      {empty && (
        <Text c="dimmed" ta="center" py="xl" data-testid="chart-empty">
          {t.host.noData}
        </Text>
      )}
      {!empty && info.status !== 'unknown' && (
        <Legend
          base={info.base}
          locale={locale}
          // the line is always there: the cursor's time, else the time the shown values belong to
          moment={fixed ? (aligned.xs[cursor] as number) : lastMoment(aligned.xs, last)}
          items={labels.map((l, i) => {
            const col = aligned.ys[i] as (number | null)[];
            const at = fixed ? cursor : (last[i] as number);
            const v = at >= 0 ? (col[at] ?? null) : null;
            return { ...l, value: v };
          })}
        />
      )}
    </div>
  );
}

function Legend({
  items,
  moment,
  base,
  locale,
}: {
  items: { key: string; label: string; color: string; value: number | null }[];
  moment: number | null;
  base: 1000 | 1024;
  locale: Locale;
}) {
  return (
    <Box mt={4}>
      <Text size="xs" c="dimmed" h={18} data-testid="legend-moment">
        {moment === null ? ' ' : formatMoment(moment, locale)}
      </Text>
      <Group gap="md" data-testid="legend">
        {items.map((it) => (
          <Group key={it.key} gap={6} wrap="nowrap">
            <span aria-hidden style={swatchStyle(it.key, it.color)} />
            <Text size="sm">
              {it.label}{' '}
              <Text span fw={600}>
                {it.value === null ? '–' : formatValue(it.value, base, locale)}
              </Text>
            </Text>
          </Group>
        ))}
      </Group>
    </Box>
  );
}
