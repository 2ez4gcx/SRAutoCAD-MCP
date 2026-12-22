// Strip footings and ribbed rafts (móng băng, móng bè có sườn) for the columns of the preliminary calculation (calc.mjs),
// where pads take too much of the plan or run into each other. A strip runs under a line of columns: a flange that
// spreads the load on the ground and a rib that carries it between the columns; a raft is one flange under the whole
// house with ribs along its column lines. Sized by the ground pressure of a rigid base (mean ≤ R, edge ≤ 1.2 R, TCVN
// 9362:2012), then designed upside down for the net pressure: the flange as a cantilever or as slab panels between the
// ribs, the ribs as continuous beams on the columns (TCVN 5574:2018). No settlement, no soil-structure interaction: the
// engineer designs the foundation with the site investigation. mm, kN, kPa; pure functions.
import { analyseBeam, designSlab, flexure, MESH } from './calc.mjs';
import { num, PlanError } from './plan.mjs';
import { SL, rcCallout as callout, rcDim as dim, rcTitle } from './structure.mjs';
import { TEXT_STYLE } from './standards.mjs';

export const FOUNDATION_TYPES = ['pad', 'strip', 'raft', 'auto'];
/** Cover of the bars of a foundation on lean concrete. */
export const CF = 50;
const GTB = 20; // mean unit weight of the footing and the fill over it, kN/m³
const LINE = 150; // columns within this distance of a line stand on it
const area = (d) => (Math.PI * d * d) / 4;
const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const r1 = (v) => Math.round(v * 10) / 10;
const up = (v, step) => Math.ceil(v / step - 1e-9) * step;

/** Columns gathered on lines along dir ('x' | 'y'): [{c (coordinate across), cols: [{name, u (along), N, size}]}]. */
function lines(cols, dir) {
  const i = dir === 'x' ? 0 : 1, out = [];
  for (const c of [...cols].sort((a, b) => a.at[1 - i] - b.at[1 - i])) {
    let l = out.find((q) => Math.abs(q.c - c.at[1 - i]) <= LINE);
    if (!l) out.push((l = { c: c.at[1 - i], cols: [] }));
    l.cols.push({ name: c.name, u: c.at[i], N: c.N, size: c.size });
  }
  for (const l of out) l.cols.sort((a, b) => a.u - b.u);
  return out;
}

/** Concrete alone in shear (TCVN 5574:2018 8.1.3.3): Q0 at the support, falling by q per m; every section c up to 3 h0. */
function plainShear(Q0, q, h0, mat) {
  const k = (mat.c.Rbt * 1000 * h0) / 1000; // Rbt b h0 per metre, kN
  for (let j = 0; j <= 12; j++) {
    const c = h0 * (0.6 + 0.2 * j);
    if (Q0 - (q * c) / 1000 > k * Math.max(0.5, Math.min(2.5, (1.5 * h0) / c)) + 1e-9) return false;
  }
  return true;
}

/** The lightest mesh for M (kNm/m) in a slab h: {d, spacing, As, ok}. */
function meshFor(M, h, a, mat) {
  const h0 = h - a, As = Math.max((M * 1e6) / (0.9 * mat.s.Rs * h0), 0.001 * 1000 * h0);
  const pick = MESH.find(([d, s]) => (area(d) * 1000) / s >= As) ?? MESH[MESH.length - 1];
  return { d: pick[0], spacing: pick[1], As: Math.round(As), ok: (area(pick[0]) * 1000) / pick[1] >= As };
}

/** Bars of a rib: 2 to 8 of one diameter in one layer that fit the width, the least area with a few large bars preferred. */
function ribBars(As, b, stirrup) {
  let best = null;
  for (const d of [16, 18, 20, 22, 25, 28]) {
    for (let n = 2; n <= 8; n++) {
      if (n * d + (n - 1) * Math.max(30, d) + 2 * (CF + stirrup) > b || n * area(d) < As) continue;
      // no more than 300 between two bars
      if ((b - 2 * (CF + stirrup) - d) / (n - 1) > 300) continue;
      const cost = n * area(d) * (1 + 0.05 * (n - 2));
      if (!best || cost < best.cost - 1) best = { n, d, cost };
    }
  }
  return best && { n: best.n, d: best.d };
}

/**
 * Stirrups of a rib (TCVN 5574:2018 8.1.3, as for the beams: Q ≤ Qb + Qsw with c = 2 h0): two legs, or four from a
 * width of 350, Ø8 or Ø10; {d, legs, support, span}, null where none does.
 */
function ribStirrups(Q, b, H, a, mat) {
  const h0 = H - a, N = Q * 1000, { Rb, Rbt } = mat.c;
  if (N > 0.3 * Rb * b * h0) return null;
  const least = 0.25 * Rbt * b, q = N > 0.5 * Rbt * b * h0 ? Math.max((N - 0.75 * Rbt * b * h0) / (1.5 * h0), least) : least;
  for (const [d, legs] of [[8, 2], [10, 2], ...(b >= 350 ? [[8, 4], [10, 4]] : [])]) {
    const rsw = (d < 10 ? mat.sw : mat.s).Rsw;
    const s = Math.floor(Math.min((rsw * legs * area(d)) / q, N > 0 ? (Rbt * b * h0 * h0) / N : Infinity, h0 / 2, 300) / 50) * 50;
    if (s >= 100) return { d, legs, support: s, span: Math.max(s, Math.min(300, Math.floor((0.75 * h0) / 50) * 50)) };
  }
  return null;
}

/** The forces of a rib on its columns under the net pressure w (kN/m, one value per span), over (m) past its ends. */
function ribForces(L, w, over) {
  // simply supported ends for the spans, held ends for the supports: the worse of the two
  const zero = L.map(() => 0);
  const A = analyseBeam(L, w, zero, [], [0, 0]), B = analyseBeam(L, w, zero, [], [1, 1]);
  const cant = [(w[0] * over[0] ** 2) / 2, (w[w.length - 1] * over[1] ** 2) / 2];
  return {
    top: Math.max(...A.span.map((x) => x.M), ...B.span.map((x) => x.M), 0),
    bottom: Math.max(...A.sup.map((x) => -x), ...B.sup.map((x) => -x), ...cant),
    Q: Math.max(...A.span.map((x) => x.V), ...B.span.map((x) => x.V), w[0] * over[0], w[w.length - 1] * over[1]),
  };
}

/** Bars and stirrups of a rib b x H for its forces; null where the section is too small. */
function designRib(F, b, H, mat) {
  const a = CF + 20;
  const ft = flexure(F.top, b, H, mat, a), fb = flexure(F.bottom, b, H, mat, a), stirrup = ribStirrups(F.Q, b, H, a, mat);
  if (!ft.ok || !fb.ok || !stirrup) return null;
  const top = ribBars(ft.As, b, stirrup.d), bottom = ribBars(fb.As, b, stirrup.d);
  if (!top || !bottom) return null;
  // bars on the sides of a deep rib, no more than 400 apart (TCVN 5574:2018 10.3.3)
  const side = H > 700 ? { n: 2 * (Math.ceil((H - 2 * CF) / 400) - 1), d: 12 } : null;
  return { top, bottom, stirrup, side, AsTop: Math.round(ft.As), AsBottom: Math.round(fb.As) };
}

/**
 * The section of the ribs: from an eighth of the longest span up, no higher than the ground over the bottom of the
 * foundation (cap); a rib that does not pass is made wider, by 200 at most. {b, H, ok}.
 */
function ribSize(forces, Lmax, b0, hf, cap, opts, mat) {
  const pass = (b, H) => forces.every((F) => designRib(F, b, H, mat));
  const least = Math.max(400, hf + 150), first = Math.max(least, up((Lmax * 1000) / 8, 50));
  const widths = opts.b !== undefined ? [b0] : [0, 50, 100, 150, 200].map((k) => b0 + k);
  if (opts.H !== undefined) {
    const H = num(opts.H, 'footing.H', { positive: true });
    if (H < hf + 100) throw new PlanError(`footing.H ${H}: the rib with the flange must be 100 mm deeper than the flange (${hf}) at least`);
    const b = widths.find((w) => pass(w, H));
    return { b: b ?? widths[widths.length - 1], H, ok: b !== undefined };
  }
  const top = Math.max(least, cap);
  for (const reach of [Math.min(top, Math.max(first, up((Lmax * 1000) / 6, 50))), top]) {
    for (const b of widths) for (let H = Math.min(first, reach); H <= reach; H += 50) if (pass(b, H)) return { b, H, ok: true };
  }
  return { b: widths[widths.length - 1], H: top, ok: false };
}

/** The strips along dir: one under every line of two columns and more. */
function strips(cols, dir, { mat, soil, depth, opts, over }) {
  const found = lines(cols, dir);
  const list = found.filter((l) => l.cols.length > 1), alone = found.filter((l) => l.cols.length < 2).flatMap((l) => l.cols.map((c) => c.name));
  const Hm = depth / 1000, pNet = soil - GTB * Hm;
  const minB = num(opts.B ?? 800, 'footing.B', { positive: true });
  const size = (l, step) => {
    const u0 = l.cols[0].u - over, u1 = l.cols[l.cols.length - 1].u + over, L = (u1 - u0) / 1000;
    const N = sum(l.cols.map((c) => c.N)), Ntc = N / 1.15;
    // the resultant of the loads off the middle of the strip: the pressure is a trapezoid
    const e = Math.abs(sum(l.cols.map((c) => c.N * (c.u - (u0 + u1) / 2))) / N) / 1000, k = 1 + (6 * e) / L;
    let B = pNet > 0 ? Math.max(minB, up(Math.max(Ntc / (L * pNet), (Ntc * k) / (L * (1.2 * soil - GTB * Hm))) * 1000, step)) : Infinity;
    if (!Number.isFinite(B)) B = Infinity;
    return { ...l, dir, u0, u1, L, N, Ntc, e, k, B, Breq: pNet > 0 ? Ntc / (L * pNet) : Infinity };
  };
  let out = [];
  for (const step of [100, 200, 300, 500]) {
    out = list.map((l) => size(l, step));
    if (new Set(out.map((x) => x.B)).size <= 3) break;
  }
  return { out, alone, pNet };
}

/** Flange, rib and bars of strips of one width (the worst of them). */
function stripType(S, mat, opts, cap) {
  const B = S[0].B, across = Math.max(...S.flatMap((s) => s.cols.map((c) => c.size[s.dir === 'x' ? 1 : 0])));
  const b0 = num(opts.b ?? Math.max(300, up(across + 100, 50)), 'footing.b', { positive: true });
  // the net design pressure, its larger edge value over the whole strip
  const p = Math.max(...S.map((s) => (s.N * s.k) / ((B / 1000) * s.L)));
  const c = Math.max(0, (B - b0) / 2000), Mf = (p * c * c) / 2;
  // a flange stiff enough to spread the load: a quarter of its overhang at least
  let hf = num(opts.flange ?? Math.max(250, up(c * 250, 50)), 'footing.flange', { positive: true }), mesh;
  for (; ; hf += 50) {
    mesh = meshFor(Mf, hf, CF + 10, mat);
    if ((mesh.ok && plainShear(p * c, p, hf - CF - 10, mat)) || hf >= 1000) break;
  }
  const flangeOk = mesh.ok && plainShear(p * c, p, hf - CF - 10, mat);
  const forces = S.map((s) => {
    const L = s.cols.slice(1).map((q, i) => (q.u - s.cols[i].u) / 1000), w = L.map(() => p * (B / 1000));
    return { ...ribForces(L, w, [(s.cols[0].u - s.u0) / 1000, (s.u1 - s.cols[s.cols.length - 1].u) / 1000]), Lmax: Math.max(...L) };
  });
  const F = { top: Math.max(...forces.map((f) => f.top)), bottom: Math.max(...forces.map((f) => f.bottom)), Q: Math.max(...forces.map((f) => f.Q)) };
  const Lmax = Math.max(...forces.map((f) => f.Lmax));
  const { b, H } = ribSize([F], Lmax, b0, hf, cap, opts, mat), rib = designRib(F, b, H, mat);
  return { B, b, hf, H, p, c, Mf, mesh, dist: { d: 10, spacing: 200 }, forces: F, rib, ok: !!rib && flangeOk && Number.isFinite(B) };
}

/** Do two strips side by side leave less than 300 between them? */
const crowded = (S) => S.some((a, i) => S.some((b, j) => j > i && Math.abs(a.c - b.c) - (a.B + b.B) / 2 < 300));

function stripFoundation(cols, dir, ctx) {
  const { out, alone, pNet } = strips(cols, dir, ctx);
  if (!out.length) return null;
  const widths = [...new Set(out.map((s) => s.B))].sort((a, b) => a - b);
  const pre = ctx.lang === 'en' ? 'SF' : 'MB';
  const types = widths.map((B, k) => {
    const mine = out.filter((s) => s.B === B);
    return { mark: `${pre}${k + 1}`, count: mine.length, ...stripType(mine, ctx.mat, ctx.opts, ctx.cap) };
  });
  // the ribs of the strips as deep as each other where they are of one type; the strips themselves
  const list = out.map((s) => {
    const T = types[widths.indexOf(s.B)], box = s.dir === 'x' ? [s.u0, s.c - s.B / 2, s.u1, s.c + s.B / 2] : [s.c - s.B / 2, s.u0, s.c + s.B / 2, s.u1];
    const pm = s.Ntc / ((s.B / 1000) * s.L) + GTB * (ctx.depth / 1000);
    return {
      mark: T.mark, dir: s.dir, c: s.c, u0: s.u0, u1: s.u1, L: s.L, B: s.B, b: T.b, hf: T.hf, H: T.H, box, cols: s.cols.map((c) => c.name), at: s.cols.map((c) => c.u),
      N: r1(s.N), Ntc: r1(s.Ntc), e: Math.round(s.e * 1000), k: s.k, Breq: Math.round(s.Breq * 1000), p: r1(pm), pMax: r1((s.Ntc * s.k) / ((s.B / 1000) * s.L) + GTB * (ctx.depth / 1000)), ok: T.ok,
    };
  });
  return { type: 'strip', dir, types, strips: list, alone, pNet, crowded: crowded(out), ok: types.every((t) => t.ok) };
}

function raftFoundation(cols, ctx) {
  const { mat, soil, depth, opts, over, lang } = ctx;
  const X = lines(cols, 'y').filter((l) => l.cols.length > 1), Y = lines(cols, 'x').filter((l) => l.cols.length > 1); // the ribs along y stand at x = c, those along x at y = c
  if (X.length < 2 || Y.length < 2) return null;
  const xs = cols.map((c) => c.at[0]), ys = cols.map((c) => c.at[1]);
  const box = [Math.min(...xs) - over, Math.min(...ys) - over, Math.max(...xs) + over, Math.max(...ys) + over];
  const bx = (box[2] - box[0]) / 1000, ly = (box[3] - box[1]) / 1000, A = bx * ly, N = sum(cols.map((c) => c.N)), Ntc = N / 1.15;
  const ex = Math.abs(sum(cols.map((c) => c.N * (c.at[0] - (box[0] + box[2]) / 2))) / N) / 1000, ey = Math.abs(sum(cols.map((c) => c.N * (c.at[1] - (box[1] + box[3]) / 2))) / N) / 1000;
  const k = 1 + (6 * ex) / bx + (6 * ey) / ly, own = GTB * (depth / 1000);
  const pm = Ntc / A + own, pMax = (Ntc * k) / A + own, p = (N * k) / A;
  // ---- the plate: panels between the ribs, loaded from below
  const gx = X.map((l) => l.c), gy = Y.map((l) => l.c), cells = [];
  for (let i = 0; i + 1 < gx.length; i++) for (let j = 0; j + 1 < gy.length; j++) cells.push({ x0: gx[i], x1: gx[i + 1], y0: gy[j], y1: gy[j + 1], g: p, p: 0, stair: 0, e: { left: true, right: true, bottom: true, top: true } });
  const short = Math.max(...cells.map((c) => Math.min(c.x1 - c.x0, c.y1 - c.y0)));
  const cant = (p * (over / 1000) ** 2) / 2;
  let hf = num(opts.flange ?? Math.max(250, up(short / 20, 50)), 'footing.flange', { positive: true }), D;
  const fits = () => D.ok && plainShear((p * (short - 300)) / 2000, p, hf - CF - 10, mat);
  for (; ; hf += 50) {
    // span moments pull the upper face, support moments the lower one: the bars of the calculation turned over
    D = designSlab({ slab: hf, loads: { cells } }, mat, { a: [CF, CF + 14, CF + 10], bars: MESH.map(([d, s]) => [d, s]) });
    if (fits() || hf >= 1200) break;
  }
  const bottom = meshFor(Math.max(D.M.top, cant), hf, CF + 14, mat);
  const plateOk = fits() && bottom.ok;
  // ---- the ribs: each takes the triangles and trapezoids of the panels beside it
  const across = Math.max(...cols.flatMap((c) => c.size));
  const b0 = num(opts.b ?? Math.max(300, up(across + 100, 50)), 'footing.b', { positive: true });
  const share = (c, alongX) => {
    const l = (alongX ? c.x1 - c.x0 : c.y1 - c.y0) / 1000, o = (alongX ? c.y1 - c.y0 : c.x1 - c.x0) / 1000;
    const beta = o / (2 * l);
    return l >= o ? ((p * o) / 2) * (1 - 2 * beta ** 2 + beta ** 3) : (5 / 8) * ((p * l) / 2);
  };
  const ribsOf = (list, dir) => list.map((l) => {
    const alongX = dir === 'x', w = l.cols.slice(1).map((c, i) => {
      const [u0, u1] = [l.cols[i].u, c.u];
      const near = cells.filter((q) => (alongX ? Math.min(q.x1, u1) - Math.max(q.x0, u0) : Math.min(q.y1, u1) - Math.max(q.y0, u0)) > 1);
      const sides = [near.filter((q) => (alongX ? q.y1 : q.x1) === l.c), near.filter((q) => (alongX ? q.y0 : q.x0) === l.c)];
      // an edge rib also takes the plate past it
      return sum(sides.map((s) => (s.length ? Math.max(...s.map((q) => share(q, alongX))) : (p * over) / 1000)));
    });
    const u0 = alongX ? box[0] : box[1], u1 = alongX ? box[2] : box[3];
    const L = l.cols.slice(1).map((c, i) => (c.u - l.cols[i].u) / 1000);
    return { dir, c: l.c, u0, u1, L: (u1 - u0) / 1000, spans: L, w, cols: l.cols.map((c) => c.name), at: l.cols.map((c) => c.u), F: ribForces(L, w, [(l.cols[0].u - u0) / 1000, (u1 - l.cols[l.cols.length - 1].u) / 1000]) };
  });
  const ribs = [...ribsOf(Y, 'x'), ...ribsOf(X, 'y')];
  const Lmax = Math.max(...ribs.flatMap((q) => q.spans));
  const { b, H } = ribSize(ribs.map((q) => q.F), Lmax, b0, hf, ctx.cap, opts, mat);
  const pre = lang === 'en' ? 'RB' : 'SM', types = [];
  for (const q of ribs) {
    const rib = designRib(q.F, b, H, mat), key = JSON.stringify([rib && [rib.top, rib.bottom, rib.stirrup]]);
    let t = types.find((x) => x.key === key);
    if (!t) types.push((t = { key, mark: `${pre}${types.length + 1}`, count: 0, b, H, hf, rib, forces: { ...q.F }, ok: !!rib }));
    t.count++;
    for (const f of ['top', 'bottom', 'Q']) t.forces[f] = Math.max(t.forces[f], q.F[f]);
    q.mark = t.mark;
  }
  const held = new Set(ribs.flatMap((q) => q.cols)), alone = cols.filter((c) => !held.has(c.name)).map((c) => c.name);
  return {
    type: 'raft', types: types.map(({ key, ...t }) => t), strips: [], alone, pNet: soil - own,
    raft: {
      mark: lang === 'en' ? 'RAFT' : 'BE', box, B: box[2] - box[0], L: box[3] - box[1], hf, H, b, A, N: r1(N), Ntc: r1(Ntc), ex: Math.round(ex * 1000), ey: Math.round(ey * 1000), p: r1(pm), pMax: r1(pMax), q: r1(p),
      M: { top: { x: D.M.x, y: D.M.y }, bottom: Math.max(D.M.top, cant) }, topX: { d: D.x.d, spacing: D.x.s }, topY: { d: D.y.d, spacing: D.y.s }, bottom: { d: bottom.d, spacing: bottom.spacing },
      ribs: ribs.map((q) => ({ mark: q.mark, dir: q.dir, c: q.c, u0: q.u0, u1: q.u1, L: q.L, cols: q.cols, at: q.at, b, hf, H, w: r1(Math.max(...q.w)) })),
      ok: plateOk && pm <= soil + 1e-6 && pMax <= 1.2 * soil + 1e-6,
    },
    ok: plateOk && types.every((t) => t.ok) && pm <= soil + 1e-6 && pMax <= 1.2 * soil + 1e-6,
  };
}

/**
 * The strips or the raft under the columns {name, at, N (design, kN), size}: type strip | raft | auto (strips along the
 * way with the fewer lines; the raft where strips would stand within 300 mm of each other). opts: footing of the
 * calculation {direction: x | y, overhang: 300, B (least width), b, H, flange}. Returns {type, types, strips, raft,
 * alone (columns on no strip: they keep their pads), assumed, warnings, notes}.
 */
export function designFoundation({ cols, type, mat, soil, depth, ground = -450, opts = {}, lang = 'vi' }) {
  const over = num(opts.overhang ?? 300, 'footing.overhang', { min: 0 }), en = lang === 'en';
  // the ribs stay under the ground: no deeper than from the bottom of the foundation to the natural ground
  const ctx = { mat, soil, depth, opts, over, lang, cap: Math.floor((depth + ground) / 50) * 50 }, assumed = [], warnings = [], notes = [];
  if (opts.direction !== undefined && !['x', 'y'].includes(opts.direction)) throw new PlanError('footing.direction must be x or y (the way the strips run)');
  if (soil - GTB * (depth / 1000) <= 0) throw new PlanError(`soil pressure ${soil} kPa is used up by the footing and the fill over it at ${depth} mm deep: no strip or raft can be sized`);
  let F = null;
  if (type !== 'raft') {
    const both = (opts.direction ? [opts.direction] : ['x', 'y']).map((d) => stripFoundation(cols, d, ctx)).filter(Boolean);
    // the way that leaves no column alone, then the one with fewer strips (along the house), then with less concrete
    const volume = (s) => sum(s.strips.map((q) => (q.L * (q.B * q.hf + q.b * (q.H - q.hf))) / 1e6));
    F = both.sort((a, b) => a.alone.length - b.alone.length || Number(a.crowded) - Number(b.crowded) || Number(b.ok) - Number(a.ok) || a.strips.length - b.strips.length || volume(a) - volume(b))[0] ?? null;
    if (!F && type === 'strip') throw new PlanError('strip footings need a line of two columns at least: use pads or a raft');
    if (F && type === 'auto' && (F.crowded || !F.ok)) F = raftFoundation(cols, ctx) ?? F;
  }
  if (!F) F = raftFoundation(cols, ctx);
  if (!F) throw new PlanError('a raft needs columns on two lines each way at least: use strip footings');
  const fmt = (v) => (en ? String(v) : String(v).replace('.', ','));
  if (opts.overhang === undefined) assumed.push({ item: 'footing.overhang', value: over, note: 'the foundation past the axes of its end columns; 0 on a site boundary' });
  if (F.type === 'strip') {
    if (opts.direction === undefined) assumed.push({ item: 'footing.direction', value: F.dir, note: 'strips along this axis of the plan; the ground beams tie them the other way' });
    assumed.push({ item: 'strip footings', value: F.types.map((t) => `${t.mark} B=${t.B}, flange ${t.hf}, rib ${t.b}x${t.H}`).join('; '), note: 'rigid base: mean pressure ≤ R, edge ≤ 1.2 R; flange a cantilever, rib a continuous beam on the columns under the net pressure' });
    notes.push(en ? `Strip footings for R = ${soil} kPa: rigid base, mean pressure ≤ R and edge pressure ≤ 1.2 R (TCVN 9362:2012); the flange as a cantilever, the rib as an inverted continuous beam under the net design pressure; no settlement check, no soil-structure interaction.`
      : `Móng băng với R = ${soil} kPa: coi móng cứng, áp lực trung bình ≤ R, áp lực mép ≤ 1,2 R (TCVN 9362:2012); cánh móng tính như công xôn, sườn móng tính như dầm liên tục lật ngược chịu phản lực đất tính toán; chưa kiểm tra lún, chưa xét móng làm việc cùng nền.`);
    if (F.crowded) warnings.push('foundation: strips stand within 300 mm of each other: a raft suits this ground better (footing {type: "raft"})');
    if (F.alone.length) warnings.push(`foundation: columns ${F.alone.join(', ')} stand on no strip (alone on their line): they keep pad footings`);
    for (const s of F.strips) if (s.k > 2) warnings.push(`strip ${s.mark} on ${s.cols.join(', ')}: the loads stand ${s.e} mm off its middle, more than a sixth of its length: part of it lifts; lengthen it at the heavier end`);
  } else {
    const q = F.raft;
    assumed.push({ item: 'raft', value: `${q.B}x${q.L}, plate ${q.hf}, ribs ${q.b}x${q.H}`, note: 'one plate under the bounding box of the columns, ribs along the column lines above it; rigid base: mean pressure ≤ R, edge ≤ 1.2 R' });
    notes.push(en ? `Ribbed raft for R = ${soil} kPa: mean pressure ${fmt(q.p)} kPa, edge ${fmt(q.pMax)} kPa (rigid base, TCVN 9362:2012); the plate as slab panels between the ribs, the ribs as inverted continuous beams under the net design pressure ${fmt(q.q)} kPa; no settlement check, no soil-structure interaction.`
      : `Móng bè có sườn với R = ${soil} kPa: áp lực trung bình ${fmt(q.p)} kPa, áp lực mép ${fmt(q.pMax)} kPa (coi móng cứng, TCVN 9362:2012); bản móng tính theo ô bản giữa các sườn, sườn tính như dầm liên tục lật ngược chịu phản lực đất tính toán ${fmt(q.q)} kPa; chưa kiểm tra lún, chưa xét móng làm việc cùng nền.`);
    if (q.p > soil || q.pMax > 1.2 * soil) warnings.push(`foundation: the raft presses ${q.p} kPa on the ground (edge ${q.pMax}) for R = ${soil}: a larger overhang, a deeper foundation or piles (the engineer designs them)`);
    if (F.alone.length) warnings.push(`foundation: columns ${F.alone.join(', ')} stand between the ribs of the raft: the plate under them must be checked for punching, or given a rib`);
  }
  for (const t of F.types) if (!t.ok) warnings.push(`foundation ${t.mark}: ${t.b}x${t.H} does not pass (bending, shear or bars): a deeper foundation (heights.foundation.depth), more columns or piles; the engineer designs it`);
  const H = Math.max(...F.types.map((t) => t.H));
  if (H - depth > ground) warnings.push(`foundation: ribs ${H} deep on a bottom at ${-depth} reach above the ground (${ground}): a deeper foundation (heights.foundation.depth) or shorter spans between the columns`);
  return { ...F, H, overhang: over, assumed, warnings, notes };
}

/** What stands under a column of the calculation: {mark, H (from the bottom of the foundation to the top of the rib)}. */
export function baseOf(F, name) {
  const s = F.strips.find((q) => q.cols.includes(name));
  if (s) return { kind: 'strip', mark: s.mark, H: s.H };
  if (!F.raft) return null;
  const rib = F.raft.ribs.find((q) => q.cols.includes(name));
  return { kind: 'raft', mark: rib?.mark ?? F.raft.mark, H: rib ? rib.H : F.raft.hf };
}

const across = (q, w) => (q.dir === 'x' ? [q.u0, q.c - w / 2, q.u1, q.c + w / 2] : [q.c - w / 2, q.u0, q.c + w / 2, q.u1]);

/** The concrete of the foundation as boxes from its bottom: [{id, mark, box, z0, z1, dims, lean}]. */
export function foundationBoxes(F) {
  if (!F) return [];
  const out = [];
  F.strips.forEach((s, i) => {
    const id = `${s.mark}#${i + 1}`;
    out.push({ id, mark: s.mark, box: s.box, z0: 0, z1: s.hf, dims: [s.B, s.u1 - s.u0, s.hf], lean: true });
    out.push({ id: `${id}/S`, mark: s.mark, box: across(s, s.b), z0: s.hf, z1: s.H, dims: [s.b, s.u1 - s.u0, s.H - s.hf] });
  });
  if (F.raft) {
    const R = F.raft;
    out.push({ id: R.mark, mark: R.mark, box: R.box, z0: 0, z1: R.hf, dims: [R.B, R.L, R.hf], lean: true });
    R.ribs.forEach((q, i) => out.push({ id: `${q.mark}#${i + 1}`, mark: q.mark, box: across(q, q.b), z0: q.hf, z1: q.H, dims: [q.b, q.u1 - q.u0, q.H - q.hf] }));
  }
  return out;
}

// ---------------------------------------------------------------- the bars of the foundation

const LAP = 40, STOCK = 11700;
const withLaps = (len, d) => len + Math.floor(len / STOCK) * LAP * d;
const W = {
  vi: {
    strip: 'MÓNG BĂNG', raft: 'MÓNG BÈ', rib: 'SƯỜN MÓNG BÈ', cross: 'Thép ngang cánh móng, bẻ móc 150', dist: 'Thép phân bố dọc cánh móng', bottom: 'Thép dưới sườn móng, chạy suốt', top: 'Thép trên sườn móng, chạy suốt',
    tie: 'Đai sườn móng', four: '4 nhánh (2 đai lồng)', side: 'Thép cấu tạo mặt bên sườn', bx: 'Lưới dưới phương X, bẻ móc', by: 'Lưới dưới phương Y, bẻ móc', tx: 'Lưới trên phương X, bẻ móc', ty: 'Lưới trên phương Y, bẻ móc', chair: 'Thép kê lưới trên (chân chó) a1000',
  },
  en: {
    strip: 'STRIP FOOTING', raft: 'RAFT', rib: 'RAFT RIB', cross: 'Cross bars of the flange, 150 hooks', dist: 'Distribution bars along the flange', bottom: 'Rib bottom bars, through', top: 'Rib top bars, through',
    tie: 'Rib stirrups', four: '4 legs (2 stirrups)', side: 'Side bars of the rib', bx: 'Bottom mesh X, hooks', by: 'Bottom mesh Y, hooks', tx: 'Top mesh X, hooks', ty: 'Top mesh Y, hooks', chair: 'Chairs of the top mesh at 1000',
  },
};
const mesh = (m) => `Ø${m.d}a${m.spacing}`;

/** The stirrups of a rib: close over a quarter of each span at the columns and past the end columns. */
const stirrupCount = (q, st) => {
  const spans = q.at.slice(1).map((u, i) => u - q.at[i]), ends = q.at[0] - q.u0 + (q.u1 - q.at[q.at.length - 1]);
  return sum(spans.map((L) => 2 * Math.ceil(L / 4 / st.support) + Math.ceil(L / 2 / st.span) + 1)) + Math.ceil(Math.max(0, ends - 2 * CF) / st.support);
};

/** Bar schedule groups of the strips or the raft: [{title, rows}] with the marks of the details. */
export function foundationBars(F, lang = 'vi') {
  if (!F) return [];
  const T = W[lang] ?? W.vi, out = [];
  // lengths and counts of the like members of a type taken together: the average length
  const row = (mark, shape, d, parts) => {
    const n = sum(parts.map((x) => x.n)), total = sum(parts.map((x) => x.n * x.length));
    return { mark, shape, d, length: Math.round(total / n), n, members: 1 };
  };
  const ribRows = (t, list, k) => {
    const id = t.mark, r = t.rib, rows = [];
    if (!r) return rows;
    const long = (bar) => list.map((q) => ({ n: bar.n, length: withLaps(q.u1 - q.u0 - 2 * CF + 2 * 15 * bar.d, bar.d) }));
    rows.push(row(`${id}-${k}`, `${T.bottom} ${r.bottom.n}Ø${r.bottom.d}`, r.bottom.d, long(r.bottom)), row(`${id}-${k + 1}`, `${T.top} ${r.top.n}Ø${r.top.d}`, r.top.d, long(r.top)));
    // four legs: two closed stirrups, each two thirds of the width, one over the other
    const four = r.stirrup.legs === 4, w = four ? ((t.b - 2 * CF) * 2) / 3 : t.b - 2 * CF, tie = 2 * (w + t.H - 2 * CF) + 2 * Math.max(75, 10 * r.stirrup.d);
    rows.push(row(`${id}-${k + 2}`, `${T.tie} ${four ? `${T.four} ` : ''}Ø${r.stirrup.d}a${r.stirrup.support}/${r.stirrup.span}`, r.stirrup.d, list.map((q) => ({ n: (four ? 2 : 1) * stirrupCount(q, r.stirrup), length: tie }))));
    if (r.side) rows.push(row(`${id}-${k + 3}`, `${T.side} ${r.side.n}Ø${r.side.d}`, r.side.d, list.map((q) => ({ n: r.side.n, length: withLaps(q.u1 - q.u0 - 2 * CF, r.side.d) }))));
    return rows;
  };
  if (F.type === 'strip') {
    for (const t of F.types) {
      const list = F.strips.filter((s) => s.mark === t.mark);
      out.push({
        title: `${T.strip} ${t.mark} (B=${t.B}, ${lang === 'en' ? 'rib' : 'sườn'} ${t.b}x${t.H})`, rows: [
          row(`${t.mark}-1`, `${T.cross} ${mesh(t.mesh)}`, t.mesh.d, list.map((s) => ({ n: Math.floor((s.u1 - s.u0 - 2 * CF) / t.mesh.spacing) + 1, length: t.B - 2 * CF + 300 }))),
          row(`${t.mark}-2`, `${T.dist} ${mesh(t.dist)}`, t.dist.d, list.map((s) => ({ n: 2 * (Math.floor(Math.max(0, (t.B - t.b) / 2 - CF) / t.dist.spacing) + 1), length: withLaps(s.u1 - s.u0 - 2 * CF, t.dist.d) }))),
          ...ribRows(t, list, 3),
        ],
      });
    }
    return out;
  }
  const R = F.raft, hook = Math.max(150, R.hf - 2 * CF);
  const bars = (mk, shape, m, along, wide) => row(`${R.mark}-${mk}`, `${shape} ${mesh(m)}`, m.d, [{ n: Math.floor((wide - 2 * CF) / m.spacing) + 1, length: withLaps(along - 2 * CF + 2 * hook, m.d) }]);
  out.push({
    title: `${T.raft} ${R.mark} (${R.B}x${R.L}x${R.hf})`, rows: [
      bars(1, T.bx, R.bottom, R.B, R.L), bars(2, T.by, R.bottom, R.L, R.B), bars(3, T.tx, R.topX, R.B, R.L), bars(4, T.ty, R.topY, R.L, R.B),
      row(`${R.mark}-5`, `${T.chair} Ø12`, 12, [{ n: Math.ceil(R.B / 1000) * Math.ceil(R.L / 1000), length: 2 * (R.hf - 2 * CF) + 600 }]),
    ],
  });
  for (const t of F.types) out.push({ title: `${T.rib} ${t.mark} (${t.b}x${t.H})`, rows: ribRows(t, R.ribs.filter((q) => q.mark === t.mark), 1) });
  return out;
}

// ---------------------------------------------------------------- the section of a strip or of a raft at a rib

const P = (x, y) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
const lv = (mm) => (Math.abs(mm) < 0.5 ? '±0.000' : `${mm > 0 ? '+' : '-'}${(Math.abs(mm) / 1000).toFixed(3)}`);

/**
 * The cross-section of a strip footing, or of a raft at one of its ribs (raft: true, the plate cut off on both sides):
 * lean concrete, flange, rib, bars with their marks, stirrup, column stub, levels, dimensions. at: the middle of the rib
 * at the bottom of the foundation. Bars and sizes as designFoundation returns them.
 */
export function stripDetail(p) {
  const sc = num(p.scale ?? 25, 'scale', { positive: true }), [cx, yb] = p.at ?? [0, 0], en = p.language === 'en';
  const raft = !!p.raft, b = num(p.b ?? 300, 'b', { positive: true }), H = num(p.H ?? 600, 'H', { positive: true }), hf = num(p.flange ?? 250, 'flange', { positive: true });
  const B = raft ? b + 2 * Math.max(700, 28 * sc) : num(p.B ?? 1200, 'B', { positive: true });
  if (H <= hf) throw new PlanError('H (the rib with the flange) must be more than the flange');
  if (B < b) throw new PlanError('B must be at least the rib width b');
  const depth = num(p.depth ?? 1500, 'depth', { positive: true }), ground = num(p.ground ?? -450, 'ground'), lean = num(p.lean ?? 100, 'lean', { min: 0 });
  const colb = num(p.column?.b ?? 220, 'column.b', { positive: true });
  const m = { d: 12, spacing: 150, ...(p.mesh ?? {}) }, ds = { d: 10, spacing: 200, ...(p.dist ?? {}) }, st = { d: 8, support: 150, span: 200, ...(p.stirrup ?? {}) };
  const bt = { n: 4, d: 20, ...(p.bottom ?? {}) }, tp = { n: 4, d: 20, ...(p.top ?? {}) }, tm = raft ? { d: 12, spacing: 200, ...(p.top_mesh ?? {}) } : null;
  const mark = String(p.name ?? (raft ? 'SM1' : 'MB1')), k0 = raft ? 1 : 3;
  const out = [], line = (x1, y1, x2, y2, layer) => out.push({ type: 'line', from: P(x1, y1), to: P(x2, y2), layer });
  const poly = (pts, layer, closed = false) => out.push({ type: 'polyline', points: pts.map((q) => P(...q)), closed, layer });
  const dot = (x, y, d) => {
    out.push({ type: 'circle', center: P(x, y), radius: d / 2, layer: SL.bar });
    out.push({ type: 'hatch', boundary: Array.from({ length: 12 }, (_, i) => P(x + (d / 2) * Math.cos((i * Math.PI) / 6), y + (d / 2) * Math.sin((i * Math.PI) / 6))), pattern: 'SOLID', layer: SL.bar });
  };
  const x0 = cx - B / 2, x1 = cx + B / 2, yt = yb + H, yf = yb + hf, Y = (l) => yb + l + depth;
  const top = Math.min(Y(0), yt + 30 * sc);
  const edge = raft ? 0 : 100;
  if (lean > 0) {
    const l = [[x0 - edge, yb - lean], [x1 + edge, yb - lean], [x1 + edge, yb], [x0 - edge, yb]];
    poly(l, SL.conc, !raft);
    out.push({ type: 'hatch', boundary: l.map((q) => P(...q)), pattern: 'AR-CONC', scale: 0.04 * sc, layer: SL.concHatch });
  }
  // the outline: the flange, the rib over it; a raft goes on past its break lines
  if (raft) {
    line(x0, yb, x1, yb, SL.conc);
    poly([[x0, yf], [cx - b / 2, yf], [cx - b / 2, yt], [cx + b / 2, yt], [cx + b / 2, yf], [x1, yf]], SL.conc);
    for (const x of [x0, x1]) poly([[x, yb - lean - 2 * sc], [x, yb + hf / 2 - 1.5 * sc], [x - 1.5 * sc, yb + hf / 2 - 0.5 * sc], [x + 1.5 * sc, yb + hf / 2 + 0.5 * sc], [x, yb + hf / 2 + 1.5 * sc], [x, yf + 2 * sc]], SL.symb);
  } else poly([[x0, yb], [x1, yb], [x1, yf], [cx + b / 2, yf], [cx + b / 2, yt], [cx - b / 2, yt], [cx - b / 2, yf], [x0, yf]], SL.conc, true);
  // the stub of the column with its break line
  line(cx - colb / 2, yt, cx - colb / 2, top, SL.conc);
  line(cx + colb / 2, yt, cx + colb / 2, top, SL.conc);
  poly([[cx - colb / 2 - 50, top], [cx - 40, top], [cx - 15, top + 60], [cx + 15, top - 60], [cx + 40, top], [cx + colb / 2 + 50, top]], SL.conc);
  // the flange: cross bars at the bottom (hooked up at the edges), distribution bars over them; a raft: two meshes
  const ym = yb + CF + m.d / 2, hook = Math.min(150, hf - 2 * CF);
  poly(raft ? [[x0, ym], [x1, ym]] : [[x0 + CF, ym + hook], [x0 + CF, ym], [x1 - CF, ym], [x1 - CF, ym + hook]], SL.bar);
  const second = raft ? m : ds, yd = ym + m.d / 2 + second.d / 2;
  for (const sgn of [-1, 1]) for (let x = b / 2 + (raft ? second.spacing / 2 : CF); x <= B / 2 - CF - second.d; x += second.spacing) dot(cx + sgn * x, yd, second.d);
  if (raft) {
    const yu = yf - CF - tm.d / 2;
    line(x0, yu, x1, yu, SL.bar);
    for (const sgn of [-1, 1]) for (let x = b / 2 + tm.spacing / 2; x <= B / 2 - CF; x += tm.spacing) dot(cx + sgn * x, yu - tm.d, tm.d);
  }
  // the rib: stirrup, bars at the bottom and at the top, side bars
  const xa = cx - b / 2 + CF, xb = cx + b / 2 - CF, ya = yd + second.d / 2 + st.d / 2, yc = yt - CF;
  const third = (xb - xa) / 3;
  for (const [l, r] of st.legs === 4 ? [[xa, xb - third], [xa + third, xb]] : [[xa, xb]]) poly([[l, ya], [r, ya], [r, yc], [l, yc]], SL.tie, true);
  const rowOf = (bar, y) => Array.from({ length: bar.n }, (_, i) => [xa + st.d / 2 + bar.d / 2 + ((xb - xa - st.d - bar.d) * i) / Math.max(1, bar.n - 1), y]);
  const low = rowOf(bt, ya + st.d / 2 + bt.d / 2), high = rowOf(tp, yc - st.d / 2 - tp.d / 2);
  for (const [q, bar] of [[low, bt], [high, tp]]) for (const c of q) dot(...c, bar.d);
  const side = p.side ? p.side : H > 700 ? { n: 2 * (Math.ceil((H - 2 * CF) / 400) - 1), d: 12 } : null, rowsSide = side ? side.n / 2 : 0;
  for (let i = 1; i <= rowsSide; i++) for (const x of [xa + st.d / 2 + side.d / 2, xb - st.d / 2 - side.d / 2]) dot(x, ya + ((yc - ya) * i) / (rowsSide + 1), side.d);
  // callouts: the rib on the right from the top down, the flange below
  const xr = cx + Math.max(B / 2, b / 2 + 12 * sc) + 6 * sc;
  callout(out, high[high.length - 1], [xr, yt + 4 * sc], `${tp.n}Ø${tp.d}`, `${mark}-${k0 + 1}`, sc);
  if (side) callout(out, [xb - st.d / 2 - side.d / 2, ya + ((yc - ya) * rowsSide) / (rowsSide + 1)], [xr, yt - 3 * sc], `${side.n}Ø${side.d}`, `${mark}-${k0 + 3}`, sc);
  callout(out, [xb, ya + (yc - ya) * 0.5 + 1], [xr, yt - (side ? 10 : 3) * sc], `${st.legs === 4 ? '2' : ''}Ø${st.d}a${st.support}/a${st.span}`, `${mark}-${k0 + 2}`, sc);
  callout(out, low[low.length - 1], [xr, Math.min(yf + 5 * sc, yt - (side ? 17 : 10) * sc)], `${bt.n}Ø${bt.d}`, `${mark}-${k0}`, sc);
  const yn = yb - lean - 13 * sc, rm = String(p.raft_mark ?? (en ? 'RAFT' : 'BE'));
  if (raft) {
    callout(out, [cx - b / 2 - (B - b) / 5, ym], [cx - b / 2 - (B - b) / 5 - 4 * sc, yn], `Ø${m.d}a${m.spacing}`, `${rm}-1+${rm}-2`, sc, -1);
    callout(out, [cx - b / 2 - (B - b) / 4, yf - CF - tm.d / 2], [cx - b / 2 - 8 * sc, yf + 8 * sc], `Ø${tm.d}a${tm.spacing}`, `${rm}-3+${rm}-4`, sc, -1);
  } else {
    callout(out, [cx - B / 6, ym], [cx - B / 6 - 4 * sc, yn], `Ø${m.d}a${m.spacing}`, `${mark}-1`, sc, -1);
    callout(out, [cx + b / 2 + CF, yd], [cx + b / 2 + CF + 4 * sc, yn], `Ø${ds.d}a${ds.spacing}`, `${mark}-2`, sc);
  }
  // ground, levels, dimensions
  const yg = Y(ground);
  if (yg < top + 1 && yg > yt - 1) {
    line(x0 - 400, yg, cx - colb / 2, yg, SL.ground);
    line(cx + colb / 2, yg, x1 + 400, yg, SL.ground);
  }
  const xl = x0 - (raft ? 26 : 34) * sc;
  for (const [l, y] of [[-depth, yb], [-depth + hf, yf], [-depth + H, yt]]) {
    const t = 2.6 * sc;
    poly([[xl, y], [xl - t / 2, y + t * 0.85], [xl + t / 2, y + t * 0.85]], SL.symb, true);
    line(xl - t * 5, y + t * 0.85, xl + t / 2, y + t * 0.85, SL.symb);
    out.push({ type: 'text', text: lv(l), at: P(xl - t * 0.8, y + t * 1.1), height: 2.2 * sc, align: 'right', layer: SL.symb, style: TEXT_STYLE });
  }
  if (!raft) {
    dim(out, [x0, yb], [x1, yb], -(lean + 26 * sc), sc, 'horizontal');
    if (B > b + 1) dim(out, [x0, yb], [cx - b / 2, yb], -(lean + 19 * sc), sc, 'horizontal');
    if (B > b + 1) dim(out, [cx + b / 2, yb], [x1, yb], -(lean + 19 * sc), sc, 'horizontal');
  }
  dim(out, [cx - b / 2, yb], [cx + b / 2, yb], -(lean + 19 * sc), sc, 'horizontal');
  dim(out, [x0, yb], [x0, yf], 7 * sc, sc, 'vertical');
  dim(out, [x0, yf], [x0, yt], 7 * sc, sc, 'vertical');
  dim(out, [x0, yb], [x0, yt], 14 * sc, sc, 'vertical');
  const name = raft ? (en ? `RAFT AT RIB ${mark}` : `MÓNG BÈ TẠI SƯỜN ${mark}`) : en ? `STRIP FOOTING ${mark}` : `CHI TIẾT MÓNG BĂNG ${mark}`;
  rcTitle(out, p.title ?? `${name} (${raft ? '' : `B=${B}, `}${b}x${H})`, cx, yb - lean - 40 * sc, sc);
  const silent = [['b', b], ['H', H], ['flange', hf], ...(raft ? [] : [['B', B]]), ['depth', depth], ['ground', ground], ['lean', lean], ['column.b', colb], ['mesh', `Ø${m.d}a${m.spacing}`], ['bottom', `${bt.n}Ø${bt.d}`], ['top', `${tp.n}Ø${tp.d}`], ['stirrup', `Ø${st.d}a${st.support}/${st.span}`]];
  return { entities: out, assumed: silent.filter(([key]) => (key === 'column.b' ? p.column?.b === undefined : p[key] === undefined)).map(([item, value]) => ({ item, value })) };
}

/** The details of a designed foundation, one per type: what stripDetail takes. */
export function detailsOf(F, { depth, ground, column = 220, lang = 'vi' }) {
  if (!F) return [];
  return F.types.filter((t) => t.rib).map((t) => ({
    name: t.mark, b: t.b, H: t.H, flange: t.hf, depth, ground, column: { b: column }, language: lang, bottom: t.rib.bottom, top: t.rib.top, stirrup: t.rib.stirrup, ...(t.rib.side ? { side: t.rib.side } : {}),
    ...(F.type === 'strip' ? { B: t.B, mesh: t.mesh, dist: t.dist } : { raft: true, raft_mark: F.raft.mark, mesh: F.raft.bottom, top_mesh: F.raft.topX }),
  }));
}
