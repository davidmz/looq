// The metrics body (ARCHITECTURE §3–4) as plain data. No database here.
import { type Condition, isPercent, parseCondition } from './thresholds.ts';

export type FieldType = 'GAUGE' | 'COUNTER';

/** `<f>.max` (ARCHITECTURE §3.3): a number, or the id of another field of the same graph. */
export type MaxSpec = { num: number } | { ref: string };

/** The stored form of a max: the number as text, or the field id (a number never is an id here). */
export const maxText = (m: MaxSpec | null) =>
  m === null ? null : 'num' in m ? String(m.num) : m.ref;

export type Field = {
  key: string;
  label: string;
  type: FieldType;
  /** null is U; undefined: no .value line in this sample. */
  value?: number | null;
  warning: Condition[];
  critical: Condition[];
  max: MaxSpec | null;
};

export type Graph = {
  key: string;
  plugin: string;
  title: string;
  vlabel: string;
  category: string;
  interval: number;
  base: 1000 | 1024;
  stack: boolean;
  /** The fields are shares of their sum, in % (`share yes`). */
  share: boolean;
  fields: Field[];
};

export const REPORT_STATUS = ['OK', 'WARN', 'CRIT'] as const;
export type ReportStatus = (typeof REPORT_STATUS)[number];
export type ReportRow = { cells: string[]; status: ReportStatus };
export type Report = Pick<Graph, 'key' | 'plugin' | 'title' | 'category' | 'interval'> & {
  columns: string[];
  rows: ReportRow[];
  status: ReportStatus;
};

export type Sample = { ts: number; graphs: Graph[]; reports: Report[] };

export type Info = {
  version?: string;
  os?: string;
  osVersion?: string;
  arch?: string;
  hostname?: string;
};

export type Warning = { line: number; message: string };

export type Packet = { info: Info; samples: Sample[]; warnings: Warning[] };

/** A body that cannot be read at all: answered with 400 and the line number. */
export class ParseError extends Error {
  readonly line: number;
  constructor(line: number, message: string) {
    super(message);
    this.line = line;
  }
}

export const ID = /^[a-z0-9_]+$/;
/** Protocol limits (ARCHITECTURE §3.7); fixed in code because they are part of the protocol. */
export const LIMITS = {
  fieldsPerGraph: 100,
  id: 100,
  category: 32,
  title: 200,
  vlabel: 50,
  label: 100,
  conditions: 10,
  hostname: 253,
  osVersion: 200,
  short: 50,
} as const;
/** Larger values are refused, so that rates and sums stay finite. */
export const MAX_VALUE = 1e300;
/** Default plugin period when the graph has no interval line (ARCHITECTURE §3.2). */
export const DEFAULT_INTERVAL = 10;
/** More warnings than this only make the response heavy. */
export const MAX_WARNINGS = 100;

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Cuts to `max` characters (not splitting a surrogate pair). */
const clip = (s: string, max: number) => (s.length <= max ? s : [...s].slice(0, max).join(''));

const validId = (s: string) => s.length <= LIMITS.id && ID.test(s);

const INFO_LIMITS: Record<keyof Info, number> = {
  version: LIMITS.short,
  os: LIMITS.short,
  arch: LIMITS.short,
  osVersion: LIMITS.osVersion,
  hostname: LIMITS.hostname,
};

const INFO_KEYS: Record<string, keyof Info> = {
  '@version': 'version',
  '@os': 'os',
  '@os_version': 'osVersion',
  '@arch': 'arch',
  '@hostname': 'hostname',
};

/** Parses a body; a body without @ts is one sample taken at `now` (SERVER.md §3). */
export function parse(body: string, now: number): Packet {
  const info: Info = {};
  const samples: Sample[] = [];
  const warnings: Warning[] = [];
  let lineNo = 0;
  const warn = (message: string) => {
    if (warnings.length < MAX_WARNINGS) warnings.push({ line: lineNo, message });
  };

  let sample: Sample | null = null;
  /** Graphs of the current sample by key. */
  let graphs = new Map<string, Graph>();
  let plugin = '';
  /** null: lines are skipped until the next valid graph line. */
  let graph: Graph | null = null;
  let implicitGraph = false;
  let report: Report | null = null;
  let reportLine = 0;
  let statusColumn = -1;
  /** The reason lines are skipped was already reported. */
  let skipWarned = false;
  /** Fields of each graph by key, and graphs that already lost fields to the limit. */
  const fieldIndex = new Map<Graph, Map<string, Field>>();
  const overLimit = new Set<Graph>();

  const startSample = (ts: number): Sample => {
    const s: Sample = { ts, graphs: [], reports: [] };
    sample = s;
    samples.push(s);
    graphs = new Map();
    plugin = '';
    graph = null;
    implicitGraph = false;
    skipWarned = false;
    return s;
  };

  /** Opens graph `key` for the current plugin, or returns null with a warning. */
  const openGraph = (key: string): Graph | null => {
    skipWarned = true;
    if (!validId(key)) {
      warn(
        `graph id "${clip(key, 40)}" must match [a-z0-9_]+ and be at most ${LIMITS.id} characters, lines skipped until the next graph`,
      );
      return null;
    }
    const s = sample ?? startSample(now);
    const existing = graphs.get(key);
    if (existing) {
      if (existing.plugin === plugin) return existing;
      warn(`graph "${key}" was already sent by plugin "${existing.plugin}", ignored`);
      return null;
    }
    const g: Graph = {
      key,
      plugin,
      title: key,
      vlabel: '',
      category: 'other',
      interval: DEFAULT_INTERVAL,
      base: 1000,
      stack: false,
      share: false,
      fields: [],
    };
    graphs.set(key, g);
    fieldIndex.set(g, new Map());
    s.graphs.push(g);
    return g;
  };

  function finishReport() {
    if (report && report.columns.length === 0 && warnings.length < MAX_WARNINGS) {
      warnings.push({ line: reportLine, message: `report "${report.key}" needs a cols line` });
    }
    report = null;
  }

  for (const raw of body.split('\n')) {
    lineNo++;
    const line = raw.trimEnd();
    if (line === '' || line.startsWith('#')) continue;
    const space = line.indexOf(' ');
    const key = space < 0 ? line : line.slice(0, space);
    const value = space < 0 ? '' : line.slice(space + 1).trim();

    if (key.startsWith('@')) {
      if (key === '@ts') {
        if (!/^\d+$/.test(value)) throw new ParseError(lineNo, `@ts must be unix seconds`);
        finishReport();
        startSample(Number(value));
      } else if (key === '@plugin') {
        finishReport();
        if (!sample) startSample(now);
        plugin = value;
        graph = null;
        implicitGraph = validId(value);
        skipWarned = false;
      } else if (INFO_KEYS[key]) {
        const k = INFO_KEYS[key] as keyof Info;
        info[k] = clip(value, INFO_LIMITS[k]);
      } else {
        warn(`unknown service line ${key}`);
      }
      continue;
    }

    if (key === 'report') {
      finishReport();
      graph = null;
      implicitGraph = false;
      skipWarned = true;
      if (!validId(value)) {
        warn(
          `report id "${clip(value, 40)}" must match [a-z0-9_]+ and be at most ${LIMITS.id} characters`,
        );
        continue;
      }
      const s = sample ?? startSample(now);
      report = {
        key: value,
        plugin,
        title: value,
        category: 'other',
        interval: DEFAULT_INTERVAL,
        columns: [],
        rows: [],
        status: 'OK',
      };
      s.reports.push(report);
      reportLine = lineNo;
      statusColumn = -1;
      continue;
    }
    if (report && key !== 'graph') {
      if (key === 'cols' || key === 'row') {
        const separator = raw.indexOf(' ');
        if (separator < 0) {
          warn(`"${key}" needs a space before the cells`);
          continue;
        }
        const tsv = raw.slice(separator + 1).replace(/\r$/, '');
        if (key === 'cols') {
          if (report.columns.length > 0) {
            warn('a report can only have one cols line');
            continue;
          }
          report.columns = tsv.split('\t', 10).map((cell) => clip(cell, LIMITS.title));
          statusColumn = report.columns.indexOf('STATUS');
        } else if (report.columns.length === 0) {
          warn('a report needs a cols line before its rows');
        } else if (report.rows.length < 50) {
          const values = tsv.split('\t', report.columns.length);
          const cells = report.columns.map((_, i) => clip(values[i] ?? '', LIMITS.title));
          const statusValue = cells[statusColumn];
          let status: ReportStatus = 'OK';
          if (statusValue === 'WARN' || statusValue === 'CRIT') status = statusValue;
          else if (statusValue && statusValue !== 'OK')
            warn('STATUS must be OK, WARN or CRIT, taken as OK');
          if (REPORT_STATUS.indexOf(status) > REPORT_STATUS.indexOf(report.status)) {
            report.status = status;
          }
          report.rows.push({ cells, status });
        }
      } else if (!value) {
        warn(`"${key}" has no value`);
      } else if (!blockAttr(report, key, value, warn)) {
        warn(`unknown report key "${key}"`);
      }
      continue;
    }
    if (value === '') {
      warn(`"${key}" has no value`);
      continue;
    }
    if (key === 'graph') {
      finishReport();
      implicitGraph = false;
      graph = openGraph(value);
      continue;
    }
    if (implicitGraph) {
      graph = openGraph(plugin);
      implicitGraph = false;
    }
    if (!graph) {
      if (!skipWarned) {
        warn(
          plugin
            ? `plugin name "${plugin}" is not a graph id: start its output with a graph line`
            : 'line outside a graph: no @plugin or graph line',
        );
        skipWarned = true;
      }
      continue;
    }

    const dot = key.indexOf('.');
    if (dot < 0) {
      graphAttr(graph, key, value, warn);
      continue;
    }
    const fieldKey = key.slice(0, dot);
    if (!validId(fieldKey)) {
      warn(
        `field id "${clip(fieldKey, 40)}" must match [a-z0-9_]+ and be at most ${LIMITS.id} characters`,
      );
      continue;
    }
    const index = fieldIndex.get(graph) as Map<string, Field>;
    let field = index.get(fieldKey);
    if (!field) {
      if (index.size >= LIMITS.fieldsPerGraph) {
        if (!overLimit.has(graph)) {
          overLimit.add(graph);
          warn(
            `graph "${graph.key}" has more than ${LIMITS.fieldsPerGraph} fields, the rest are dropped`,
          );
        }
        continue;
      }
      field = {
        key: fieldKey,
        label: fieldKey,
        type: 'GAUGE',
        warning: [],
        critical: [],
        max: null,
      };
      index.set(fieldKey, field);
      graph.fields.push(field);
    }
    fieldAttr(field, key.slice(dot + 1), value, warn);
  }

  finishReport();
  for (const s of samples) {
    s.graphs = s.graphs.filter((g) => g.fields.length > 0);
    s.reports = s.reports.filter((r) => r.columns.length > 0);
  }
  // Maxima and conditions in % depend on attributes that may come after them: check at the end.
  const reported = new Set<string>();
  for (const s of samples)
    for (const g of s.graphs)
      checkMax(g, (message) => {
        if (reported.has(message) || warnings.length >= MAX_WARNINGS) return;
        reported.add(message);
        warnings.push({ line: 0, message });
      });
  return { info, samples, warnings };
}

function blockAttr(
  g: Pick<Graph, 'title' | 'category' | 'interval'>,
  key: string,
  value: string,
  warn: (m: string) => void,
): boolean {
  switch (key) {
    case 'title':
      if (value.length > LIMITS.title) warn(`title is cut to ${LIMITS.title} characters`);
      g.title = clip(value, LIMITS.title);
      return true;
    case 'category':
      if (value.length <= LIMITS.category && ID.test(value)) g.category = value;
      else
        warn(
          `category "${clip(value, 40)}" must match [a-z0-9_]+ and be at most ${LIMITS.category} characters, using "other"`,
        );
      return true;
    case 'interval': {
      const n = Number(value);
      if (/^\d+$/.test(value) && Number.isSafeInteger(n) && n > 0) g.interval = n;
      else warn(`interval "${value}" must be a positive number of seconds`);
      return true;
    }
    default:
      return false;
  }
}

function graphAttr(g: Graph, key: string, value: string, warn: (m: string) => void) {
  if (blockAttr(g, key, value, warn)) return;
  switch (key) {
    case 'vlabel':
      g.vlabel = clip(value, LIMITS.vlabel);
      return;
    case 'base':
      if (value === '1000' || value === '1024') g.base = Number(value) as 1000 | 1024;
      else warn(`base "${value}" must be 1000 or 1024, using 1000`);
      return;
    case 'stack':
      if (value === 'yes' || value === 'no') g.stack = value === 'yes';
      else warn(`stack "${value}" must be yes or no`);
      return;
    case 'share':
      if (value === 'yes' || value === 'no') g.share = value === 'yes';
      else warn(`share "${value}" must be yes or no`);
      return;
    default:
      warn(`unknown graph key "${key}"`);
  }
}

/** Drops a max that points nowhere, and conditions in % that have no max to be a share of. */
function checkMax(g: Graph, warn: (m: string) => void) {
  const keys = new Set(g.fields.map((f) => f.key));
  for (const f of g.fields) {
    if (f.max && 'ref' in f.max && (f.max.ref === f.key || !keys.has(f.max.ref))) {
      warn(`${g.key}.${f.key}.max "${f.max.ref}" is not another field of the graph, ignored`);
      f.max = null;
    }
    if (f.max || g.stack) continue;
    for (const level of ['warning', 'critical'] as const) {
      const kept = f[level].filter((c) => !isPercent(c));
      if (kept.length === f[level].length) continue;
      f[level] = kept;
      warn(
        `${g.key}.${f.key}.${level}: a condition in % needs ${f.key}.max or "stack yes", not applied`,
      );
    }
  }
}

function fieldAttr(f: Field, attr: string, value: string, warn: (m: string) => void) {
  switch (attr) {
    case 'value':
      if (value === 'U') f.value = null;
      else if (NUMBER.test(value) && Math.abs(Number(value)) <= MAX_VALUE) f.value = Number(value);
      else {
        warn(`${f.key}.value "${value}" is not a number or beyond ±1e300, taken as U`);
        f.value = null;
      }
      return;
    case 'label':
      f.label = clip(value, LIMITS.label);
      return;
    case 'type':
      if (value === 'GAUGE' || value === 'COUNTER') f.type = value;
      else warn(`${f.key}.type "${value}" must be GAUGE or COUNTER`);
      return;
    case 'max':
      if (NUMBER.test(value)) {
        if (Math.abs(Number(value)) <= MAX_VALUE) f.max = { num: Number(value) };
        else warn(`${f.key}.max "${value}" is beyond ±1e300, not set`);
      } else if (validId(value)) f.max = { ref: value };
      else warn(`${f.key}.max "${clip(value, 40)}" is not a number or a field id, not set`);
      return;
    case 'warning':
    case 'critical': {
      const c = parseCondition(value);
      if (c && f[attr].length >= LIMITS.conditions)
        warn(
          `${f.key}.${attr}: more than ${LIMITS.conditions} conditions, the rest are not applied`,
        );
      else if (c) f[attr].push(c);
      else
        warn(`${f.key}.${attr} "${value}" is not a condition like >80, >80% or >85Gi, not applied`);
      return;
    }
    default:
      warn(`unknown field attribute "${f.key}.${attr}"`);
  }
}
