import { test, assert, eq, approx } from './harness.js';
import { distKm, matchSections, loopCandidates, trackSummary, LOOP_DEFAULTS } from '../src/infra.js';

// A straight single-track interval X–Y running north along lon 25, lat 61.0 → 61.2 (~22 km),
// with a halt H in the middle; and a double-track interval Y–Z further north.
const stations = new Map([
  ['X', { lat: 61.0, lon: 25.0 }], ['H', { lat: 61.1, lon: 25.0 }], ['Y', { lat: 61.2, lon: 25.0 }],
  ['Z', { lat: 61.4, lon: 25.0 }], ['FAR', { lat: 62.5, lon: 27.0 }],
]);
const intervals = [
  { id: 'i1', a: 'X', b: 'Y', tracks: 1, km: 22.2, line: '001', midKm: '001 km 11+100', mid: [61.1, 25.0], geom: [[61.0, 25.0], [61.1, 25.0], [61.2, 25.0]] },
  { id: 'i2', a: 'Y', b: 'Z', tracks: 2, km: 22.2, line: '001', midKm: '001 km 33+300', mid: [61.3, 25.0], geom: [[61.2, 25.0], [61.4, 25.0]] },
];
const sec = (from, to, o = {}) => ({ key: `${from}-${to}`, from, to, n: 40, meanSched: 600, created: 4000, createdByCat: { Commuter: 4000 }, beta: 1.0, causeMix: {}, ...o });

test('distKm measures great-circle-ish distance', () => {
  approx(distKm([61.0, 25.0], [61.1, 25.0]), 11.14, 0.02); // 1° lat ≈ 111.4 km at 61°N
});

test('matchSections finds intervals by geometry, including halts inside an interval', () => {
  const sections = new Map([['X-H', sec('X', 'H')], ['H-Y', sec('H', 'Y')], ['Y-Z', sec('Y', 'Z')], ['X-FAR', sec('X', 'FAR')]]);
  const m = matchSections(sections, stations, intervals);
  eq(m.get('X-H').id, 'i1'); eq(m.get('H-Y').id, 'i1'); eq(m.get('Y-Z').id, 'i2');
  assert(!m.has('X-FAR'), 'far section must not match');
});

test('loopCandidates aggregates single-track intervals only, both directions', () => {
  const sections = new Map([
    ['X-H', sec('X', 'H', { n: 40, meanSched: 300 })], ['H-Y', sec('H', 'Y', { n: 40, meanSched: 300 })],
    ['Y-H', sec('Y', 'H', { n: 30, meanSched: 300, beta: 1.3 })], ['H-X', sec('H', 'X', { n: 30, meanSched: 300, beta: 1.3 })],
    ['Y-Z', sec('Y', 'Z')],
  ]);
  const analysis = { kpis: { days: 1 }, sections };
  const m = matchSections(sections, stations, intervals);
  const c = loopCandidates(analysis, m, intervals, { vot: 15, loads: { 'Long-distance': 250, Commuter: 150 }, freightPerMin: 2 }, stations);
  eq(c.length, 1); eq(c[0].interval.id, 'i1');
  eq(c[0].trainsPerDay, 70);                       // 40 one way + 30 the other, halts not double-counted
  approx(c[0].utilisation, 70 * 600 / (LOOP_DEFAULTS.hours * 3600), 1e-9); // each train occupies the whole interval
  approx(c[0].beta, (40 * 2 * 1.0 + 30 * 2 * 1.3) / 140, 1e-9);           // run-weighted
  assert(c[0].score > 0 && c[0].score <= 100, 'score in range');
  assert(c[0].eurPerYear > 0 && c[0].benefitPerYear === c[0].eurPerYear * LOOP_DEFAULTS.reduction, 'benefit = share of delay cost');
});

test('trackSummary splits delay created by track count', () => {
  const sections = new Map([['X-H', sec('X', 'H', { created: 300 })], ['Y-Z', sec('Y', 'Z', { created: 100 })]]);
  const s = trackSummary({ sections }, matchSections(sections, stations, intervals), intervals);
  approx(s.single.createdShare, 0.75, 1e-9); approx(s.single.kmShare, 0.5, 1e-9);
});

test('loopCandidates on empty input', () => {
  eq(loopCandidates({ kpis: { days: 1 }, sections: new Map() }, new Map(), intervals, { vot: 15, loads: {}, freightPerMin: 2 }, stations).length, 0);
});
