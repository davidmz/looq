import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Condition,
  evaluate,
  formatCondition,
  matches,
  parseCondition,
  threshold,
} from './thresholds.ts';

test('conditions parse with or without a space and print normalized', () => {
  const cases: [string, string | null][] = [
    ['>80', '>80'],
    ['>= 90', '>=90'],
    ['  <10 ', '<10'],
    ['<=-5.50', '<=-5.5'],
    ['>1e3', '>1000'],
    ['>.5', '>0.5'],
    ['80', null],
    ['=80', null],
    ['> 80 %', null],
    ['>80%', '>80%'],
    ['<= 12.50%', '<=12.5%'],
    ['>85Gi', '>85Gi'],
    ['< 500M', '<500M'],
    ['>1e3k', '>1000k'],
    ['>2Ti', '>2Ti'],
    ['>85 Gi', null],
    ['>85g', null],
    ['>85GiB', null],
    ['>85m', null],
    ['>5K', null],
    ['>%', null],
    ['>80%%', null],
    ['>1e301', null],
    ['>1e299T', null],
    ['>', null],
    ['>0x10', null],
  ];
  for (const [raw, want] of cases) {
    const c = parseCondition(raw);
    assert.equal(c && formatCondition(c), want, raw);
  }
});

const list = (...raw: string[]) => raw.map((r) => parseCondition(r) as Condition);

test('levels: conditions of a level are OR-ed, critical wins, U is unknown', () => {
  const warning = list('>80', '<10');
  const critical = list('>=90', '<5');
  assert.equal(evaluate(50, warning, critical), 'ok');
  assert.equal(evaluate(85, warning, critical), 'warning');
  assert.equal(evaluate(8, warning, critical), 'warning');
  assert.equal(evaluate(90, warning, critical), 'critical');
  assert.equal(evaluate(3, warning, critical), 'critical');
  assert.equal(evaluate(null, warning, critical), 'unknown');
  assert.equal(evaluate(1e9, [], []), 'ok');
});

test('units: prefixes multiply, Ki is 1024 and k is 1000, % needs a positive max', () => {
  const t = (raw: string, max: number | null = null) =>
    threshold(parseCondition(raw) as Condition, max);
  assert.equal(t('>85Gi'), 85 * 1024 ** 3);
  assert.equal(t('<500M'), 500e6);
  assert.equal(t('>2k'), 2000);
  assert.equal(t('>2Ki'), 2048);
  assert.equal(t('>80%', 200), 160);
  assert.equal(t('>80%'), null);
  assert.equal(t('>80%', 0), null);
  assert.equal(t('>80%', -5), null);
});

test('levels with a max: % follows it, without a max it matches nothing', () => {
  const warning = list('>80%');
  const critical = list('>=90%', '<5');
  assert.equal(evaluate(85, warning, critical, 100), 'warning');
  assert.equal(evaluate(85, warning, critical, 200), 'ok');
  assert.equal(evaluate(9, warning, critical, 10), 'critical');
  assert.equal(evaluate(85, warning, critical, null), 'ok');
  // the absolute condition of the same level still works without a max
  assert.equal(evaluate(3, warning, critical, null), 'critical');
  assert.equal(evaluate(92e9, list('>85Gi'), [], null), 'warning');
  assert.equal(matches(parseCondition('>80%') as Condition, 1e9), false);
});
