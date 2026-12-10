// Joins delay sections to Väylä's track register and ranks single-track intervals as passing-loop candidates.
import { sectionCost } from './analysis.js';

/** Editable defaults for the passing-loop appraisal. */
export const LOOP_DEFAULTS = Object.freeze({
  hours: 18,          // operating window per day used for utilisation
  uicLimit: 0.6,      // UIC 406 guidance: ~60 % daily capacity consumption on mixed-traffic lines
  reduction: 0.4,     // share of the interval's delay cost a mid-interval loop is assumed to remove
  capex: 12e6,        // rough cost of a new passing loop / crossing station, €
  tolKm: 1.5,         // matching tolerance between a section and an interval's geometry
});

const KM_LON_EQ = 111.32;
// Length of one degree of latitude (km) at latitude phi (WGS84 series).
const kmLat = phi => { const r = phi * Math.PI / 180; return 111.13292 - 0.55982 * Math.cos(2 * r) + 0.001175 * Math.cos(4 * r); };
/** Approximate distance in km between two [lat, lon] points (local equirectangular). */
export function distKm(p, q) {
  const k = Math.cos(((p[0] + q[0]) / 2) * Math.PI / 180) * KM_LON_EQ;
  return Math.hypot((p[0] - q[0]) * kmLat((p[0] + q[0]) / 2), (p[1] - q[1]) * k);
}

function distToPolyline(p, geom) {
  const k = Math.cos(p[0] * Math.PI / 180) * KM_LON_EQ;
  const kl = kmLat(p[0]);
  const X = q => [(q[1] - p[1]) * k, (q[0] - p[0]) * kl]; // p at origin
  let best = Infinity;
  for (let i = 0; i < geom.length - 1; i++) {
    const [ax, ay] = X(geom[i]), [bx, by] = X(geom[i + 1]);
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return geom.length === 1 ? distKm(p, geom[0]) : best;
}

/**
 * Map<sectionKey, interval>: a section matches the interval whose geometry passes within tolKm of
 * both its stations and its midpoint (so halts inside an interval match it too).
 */
export function matchSections(sections, stations, intervals, tolKm = LOOP_DEFAULTS.tolKm) {
  const byPair = new Map(intervals.map(iv => [[iv.a, iv.b].sort().join('|'), iv]));
  const pad = tolKm / 100; // degrees, generous for the bbox prefilter
  const boxes = intervals.map(iv => {
    const la = iv.geom.map(g => g[0]), lo = iv.geom.map(g => g[1]);
    return [Math.min(...la) - pad, Math.max(...la) + pad, Math.min(...lo) - pad * 2, Math.max(...lo) + pad * 2];
  });
  const out = new Map();
  for (const s of sections.values()) {
    const direct = byPair.get([s.from, s.to].sort().join('|'));
    if (direct) { out.set(s.key, direct); continue; }
    const A = stations.get(s.from), B = stations.get(s.to);
    if (!A || !B) continue;
    const pts = [[A.lat, A.lon], [B.lat, B.lon], [(A.lat + B.lat) / 2, (A.lon + B.lon) / 2]];
    let best = null, bestD = Infinity;
    intervals.forEach((iv, i) => {
      const [la0, la1, lo0, lo1] = boxes[i];
      if (pts.some(([la, lo]) => la < la0 || la > la1 || lo < lo0 || lo > lo1)) return;
      const ds = pts.map(p => distToPolyline(p, iv.geom));
      if (Math.max(...ds) > tolKm) return;
      const d = ds[0] + ds[1] + ds[2];
      if (d < bestD) { bestD = d; best = iv; }
    });
    if (best) out.set(s.key, best);
  }
  return out;
}

const clamp01 = x => Math.max(0, Math.min(1, x));

/**
 * Rank single-track intervals as passing-loop candidates.
 * Score (0–100) = 40·min(U/UIC limit, 1) + 30·€ percentile + 20·amplification + 10·capacity-cause share.
 */
export function loopCandidates(analysis, matches, intervals, assumptions, stations, opts = {}) {
  const o = { ...LOOP_DEFAULTS, ...opts };
  const days = analysis.kpis.days || 1;
  const groups = new Map();
  for (const s of analysis.sections.values()) {
    const iv = matches.get(s.key);
    if (!iv || iv.tracks !== 1) continue;
    let g = groups.get(iv.id);
    if (!g) groups.set(iv.id, g = { interval: iv, secs: [] });
    g.secs.push(s);
  }
  const rows = [...groups.values()].map(({ interval: iv, secs }) => {
    const start = iv.geom[0];
    const dirMax = { fwd: 0, rev: 0 };
    let occ = 0, eur = 0, bN = 0, bSum = 0, cap = 0, causes = 0, created = 0;
    for (const s of secs) {
      const A = stations.get(s.from), B = stations.get(s.to);
      const from = A && [A.lat, A.lon], to = B && [B.lat, B.lon];
      const dir = from && to ? (distKm(from, start) < distKm(to, start) ? 'fwd' : 'rev') : 'fwd';
      dirMax[dir] = Math.max(dirMax[dir], s.n);
      occ += s.n * (s.meanSched || 0);
      eur += sectionCost(s, assumptions);
      created += s.created;
      if (s.beta != null) { bN += s.n; bSum += s.n * s.beta; }
      for (const [b, c] of Object.entries(s.causeMix || {})) { causes += c; if (b === 'capacity') cap += c; }
    }
    const trainsPerDay = (dirMax.fwd + dirMax.rev) / days;
    const utilisation = occ / days / (o.hours * 3600);
    const eurPerYear = eur / days * 365;
    const benefitPerYear = eurPerYear * o.reduction;
    return {
      interval: iv, sections: secs.map(s => s.key), trainsPerDay, utilisation, eurPerYear, benefitPerYear,
      createdMinPerDay: created / 60 / days, beta: bN ? bSum / bN : null, capacityShare: causes ? cap / causes : 0,
      paybackYears: benefitPerYear > 0 ? o.capex / benefitPerYear : null,
    };
  });
  const sortedEur = rows.map(r => r.eurPerYear).sort((a, b) => a - b);
  const pct = v => rows.length > 1 ? sortedEur.lastIndexOf(v) / (rows.length - 1) : 1;
  for (const r of rows) {
    const parts = {
      utilisation: 40 * Math.min(r.utilisation / o.uicLimit, 1),
      cost: 30 * pct(r.eurPerYear),
      amplification: 20 * clamp01(((r.beta ?? 0.9) - 0.9) / 0.4),
      capacityCauses: 10 * r.capacityShare,
    };
    r.scoreParts = parts;
    r.score = Math.round(parts.utilisation + parts.cost + parts.amplification + parts.capacityCauses);
  }
  return rows.sort((a, b) => b.score - a.score || b.eurPerYear - a.eurPerYear);
}

/** Share of delay created vs share of route-km, single track vs multi-track. */
export function trackSummary(analysis, matches, intervals) {
  const acc = { single: { created: 0, km: 0 }, multi: { created: 0, km: 0 } };
  for (const iv of intervals) if (iv.tracks >= 1) acc[iv.tracks === 1 ? 'single' : 'multi'].km += iv.km;
  for (const s of analysis.sections.values()) {
    const iv = matches.get(s.key);
    if (iv && iv.tracks >= 1) acc[iv.tracks === 1 ? 'single' : 'multi'].created += s.created;
  }
  const C = acc.single.created + acc.multi.created || 1, K = acc.single.km + acc.multi.km || 1;
  const f = k => ({ km: acc[k].km, createdShare: acc[k].created / C, kmShare: acc[k].km / K });
  return { single: f('single'), multi: f('multi') };
}
