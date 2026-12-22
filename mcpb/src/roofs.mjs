// Pitched roofs as planes, exactly: a gable or hip roof over its rectangle (overhang included) is the lowest of its
// slope planes (a hip roof of two pitches: pitch on the long sides, pitch_end on the ends), a flat roof one level plane;
// where several roofs meet, the roof is the highest of them. From that: each slope's plan where it is the roof, its
// area on the slope, and the lines where two slopes meet - ridges and hips of one roof, valleys where two roofs meet
// (the highest of two planes is a V) - with their true lengths. Pure computation, mm and degrees.

const DEG = Math.PI / 180;
const EPS = 1e-9;

/** The planes of a roof of the model ({type, ridge, pitch, pitch_end?, overhang, thickness, base, region}). */
export function roofPlanes(R, sides = null) {
  const [[x0, y0], [x1, y1]] = R.region, ov = R.overhang ?? 0;
  // the overhang of each side (none where the side runs into another roof)
  const o = { x0: ov, x1: ov, y0: ov, y1: ov, ...(sides || {}) };
  const X0 = x0 - o.x0, X1 = x1 + o.x1, Y0 = y0 - o.y0, Y1 = y1 + o.y1;
  const rect = [[X0, Y0], [X1, Y0], [X1, Y1], [X0, Y1]];
  if (R.type === 'flat') return { rect, planes: [{ a: 0, b: 0, c: R.base + R.thickness, pitch: 0, side: 'flat' }] };
  const tp = Math.tan(R.pitch * DEG), tq = Math.tan((R.pitch_end ?? R.pitch) * DEG);
  // the eave: the top of the slope at the outer edge of the overhang, as the elevations draw it (the long sides keep
  // the overhang of the roof for the height, so a trimmed end does not move the slopes)
  const e = R.base - ov * tp;
  const along = R.ridge === 'x';
  const planes = [];
  // the long sides (falling away from the ridge across it)
  // the slopes are placed by the full-overhang outline (eave height e there), whatever the side's own overhang
  const F0 = { X0: x0 - ov, X1: x1 + ov, Y0: y0 - ov, Y1: y1 + ov };
  if (along) planes.push({ a: 0, b: tp, c: e - F0.Y0 * tp, pitch: R.pitch, side: 'y0' }, { a: 0, b: -tp, c: e + F0.Y1 * tp, pitch: R.pitch, side: 'y1' });
  else planes.push({ a: tp, b: 0, c: e - F0.X0 * tp, pitch: R.pitch, side: 'x0' }, { a: -tp, b: 0, c: e + F0.X1 * tp, pitch: R.pitch, side: 'x1' });
  if (R.type === 'hip') {
    const pe = R.pitch_end ?? R.pitch;
    if (along) planes.push({ a: tq, b: 0, c: e - F0.X0 * tq, pitch: pe, side: 'x0' }, { a: -tq, b: 0, c: e + F0.X1 * tq, pitch: pe, side: 'x1' });
    else planes.push({ a: 0, b: tq, c: e - F0.Y0 * tq, pitch: pe, side: 'y0' }, { a: 0, b: -tq, c: e + F0.Y1 * tq, pitch: pe, side: 'y1' });
  }
  return { rect, planes };
}

const zOf = (P, p) => P.a * p[0] + P.b * p[1] + P.c;
const samePlane = (P, Q) => Math.abs(P.a - Q.a) < 1e-9 && Math.abs(P.b - Q.b) < 1e-9 && Math.abs(P.c - Q.c) < 1e-3;
const inRect = (r, p) => p[0] >= r[0][0] - 1e-6 && p[0] <= r[2][0] + 1e-6 && p[1] >= r[0][1] - 1e-6 && p[1] <= r[2][1] + 1e-6;

/** Height of the top of a roof over a plan point (the lowest of its planes), or null outside it. */
export function roofTopAt(R, p) {
  const { rect, planes } = roofPlanes(R);
  if (!inRect(rect, p)) return null;
  return Math.min(...planes.map((P) => zOf(P, p)));
}

// ---- convex polygons: clip by a half-plane {A x + B y + C >= 0}, area
function clip(poly, A, B, C) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const fp = A * p[0] + B * p[1] + C, fq = A * q[0] + B * q[1] + C;
    if (fp >= -EPS) out.push(p);
    if ((fp >= -EPS) !== (fq >= -EPS)) {
      const t = fp / (fp - fq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  // points that fall on one another (a clip through a vertex) are one
  const u = out.filter((p, i) => Math.hypot(p[0] - out[(i + 1) % out.length][0], p[1] - out[(i + 1) % out.length][1]) > 1e-6);
  return u.length >= 3 ? u : [];
}
const area = (poly) => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return Math.abs(s) / 2;
};
const clipRect = (poly, r) => [[1, 0, -r[0][0]], [-1, 0, r[2][0]], [0, 1, -r[0][1]], [0, -1, r[2][1]]].reduce((q, [A, B, C]) => (q.length ? clip(q, A, B, C) : q), poly);

/** The plan of a plane of a roof: where it is the lowest of the roof's planes, within the roof's rectangle. */
function facePoly(rect, planes, i) {
  let poly = rect.map((p) => [...p]);
  planes.forEach((Q, j) => {
    if (j === i || !poly.length) return;
    // P_i <= Q  <=>  (Q - P_i) >= 0
    poly = clip(poly, Q.a - planes[i].a, Q.b - planes[i].b, Q.c - planes[i].c);
  });
  return poly;
}

/**
 * Where another roof stands over a plane P: its rectangle where every one of its planes is above P (convex). orTie:
 * where they are at the same height too (two pieces of one roof plane: the earlier one is the roof there, once).
 */
function aboveRegion(other, P, orTie = false) {
  let poly = other.rect.map((p) => [...p]);
  for (const Q of other.planes) {
    if (!poly.length) break;
    poly = clip(poly, Q.a - P.a, Q.b - P.b, Q.c - P.c + (orTie ? 1e-3 : -1e-6));
  }
  return poly;
}

/** The area of a convex polygon less the union of convex polygons (inclusion and exclusion over their overlaps). */
function areaLessUnion(poly, cuts) {
  const C = cuts.map((c) => clipConvex(poly, c)).filter((c) => c.length);
  let total = area(poly);
  const rec = (start, cur, sign) => {
    for (let i = start; i < C.length; i++) {
      const next = clipConvex(cur, C[i]);
      if (!next.length) continue;
      total -= sign * area(next);
      rec(i + 1, next, -sign);
    }
  };
  if (C.length <= 12) {
    rec(0, poly, 1);
    return Math.max(0, total);
  }
  // many roofs over one slope (rare): the part under none of them by a 20 mm grid
  const xs = poly.map((q) => q[0]), ys = poly.map((q) => q[1]), st = 20;
  let free = 0;
  for (let x = Math.min(...xs) + st / 2; x < Math.max(...xs); x += st) {
    for (let y = Math.min(...ys) + st / 2; y < Math.max(...ys); y += st) {
      if (insideConvex([x, y], poly) && !C.some((c) => insideConvex([x, y], c))) free += st * st;
    }
  }
  return free;
}
/** Intersection of two convex polygons (the second counter-clockwise or clockwise). */
function clipConvex(a, b) {
  let out = a;
  const s = Math.sign(signedArea(b)) || 1;
  for (let i = 0; i < b.length && out.length; i++) {
    const p = b[i], q = b[(i + 1) % b.length];
    // the inside of edge p->q: left for a counter-clockwise b
    const A = -(q[1] - p[1]) * s, B = (q[0] - p[0]) * s, Cc = -(A * p[0] + B * p[1]);
    out = clip(out, A, B, Cc);
  }
  return out;
}
const signedArea = (poly) => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    s += p[0] * q[1] - q[0] * p[1];
  }
  return s / 2;
};

/** The part [t0, t1] of the line p + t d inside a convex polygon, or null. */
function lineInConvex(p, d, poly) {
  let t0 = -Infinity, t1 = Infinity;
  const s = Math.sign(signedArea(poly)) || 1;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    // the edge's inward normal, of unit length: a parallel edge is told by the angle, not by the edge's length
    const Le = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (Le < 1e-9) continue;
    const A = (-(b[1] - a[1]) * s) / Le, B = ((b[0] - a[0]) * s) / Le, C = -(A * a[0] + B * a[1]);
    const num = A * p[0] + B * p[1] + C, den = A * d[0] + B * d[1];
    if (Math.abs(den) < 1e-9) {
      if (num < -1e-6) return null;
      continue;
    }
    const t = -num / den;
    if (den > 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
  }
  return t1 - t0 > 1e-6 ? [t0, t1] : null;
}
const lessIntervals = ([a, b], cuts) => {
  let parts = [[a, b]];
  for (const [c, d] of cuts) parts = parts.flatMap(([x, y]) => (d <= x || c >= y ? [[x, y]] : [...(c > x ? [[x, c]] : []), ...(d < y ? [[d, y]] : [])]));
  return parts;
};

/**
 * The roof of a floor as planes: faces [{roof, side, pitch, poly (its plan), plan (m², where it is the roof), slope
 * (m², on the slope)}] and lines [{kind: ridge | hip | valley, roof (or [i, j] for a valley), plan (m), length (m, true)}].
 * roofs: the roofs of the model (elevation.mjs buildModel). Flat roofs take part (a slope meeting a terrace).
 */
/** The overhang of each side of each roof: none where the side lies inside another roof (it runs into it). */
export function roofSides(roofs) {
  return roofs.map((r, i) => {
    const [[x0, y0], [x1, y1]] = r.region, out = {};
    // a side runs into another pitched roof when that roof spans the side's whole length and goes on past it (the
    // side inside it, or two pieces of one roof that abut): no overhang there
    const into = (side) => roofs.some((o, j) => {
      if (j === i || o.type === 'flat') return false;
      const [[X0, Y0], [X1, Y1]] = o.region;
      if (side === 'x0') return y0 >= Y0 - 1 && y1 <= Y1 + 1 && X0 < x0 - 1 && X1 >= x0 - 1;
      if (side === 'x1') return y0 >= Y0 - 1 && y1 <= Y1 + 1 && X1 > x1 + 1 && X0 <= x1 + 1;
      if (side === 'y0') return x0 >= X0 - 1 && x1 <= X1 + 1 && Y0 < y0 - 1 && Y1 >= y0 - 1;
      return x0 >= X0 - 1 && x1 <= X1 + 1 && Y1 > y1 + 1 && Y0 <= y1 + 1;
    });
    for (const side of ['x0', 'x1', 'y0', 'y1']) if (into(side)) out[side] = 0;
    return out;
  });
}

export function roofModel(roofs) {
  const sides = roofSides(roofs);
  const R = roofs.map((r, i) => roofPlanes(r, sides[i]));
  const faces = [];
  R.forEach((r, i) => r.planes.forEach((P, k) => {
    const poly = facePoly(r.rect, r.planes, k);
    if (!poly.length) return;
    const cuts = R.flatMap((o, j) => (j === i ? [] : [aboveRegion(o, P, j < i)])).filter((c) => c.length);
    const plan = areaLessUnion(poly, cuts) / 1e6;
    faces.push({ roof: i, k, side: P.side, pitch: P.pitch, poly, plan, slope: plan / Math.cos(P.pitch * DEG), P });
  }));
  const lines = [];
  // the meeting line of two planes, the part of it that is the roof: inside both faces, under no other roof
  const meet = (F, G, kind, roof) => {
    const A = F.P.a - G.P.a, B = F.P.b - G.P.b, C = F.P.c - G.P.c;
    if (Math.hypot(A, B) < 1e-9) return;
    const d = [-B / Math.hypot(A, B), A / Math.hypot(A, B)];
    const p = Math.abs(A) > Math.abs(B) ? [-C / A, 0] : [0, -C / B];
    const iF = lineInConvex(p, d, F.poly), iG = iF && lineInConvex(p, d, G.poly);
    if (!iF || !iG) return;
    const span = [Math.max(iF[0], iG[0]), Math.min(iF[1], iG[1])];
    if (span[1] - span[0] < 1) return;
    const others = R.flatMap((o, j) => (j === F.roof || j === G.roof ? [] : [aboveRegion(o, F.P, j < Math.max(F.roof, G.roof))])).filter((c) => c.length);
    const cuts = others.map((c) => lineInConvex(p, d, c)).filter(Boolean);
    const parts = lessIntervals(span, cuts).filter(([x, y]) => y - x >= 1);
    const plan = parts.reduce((s, [x, y]) => s + (y - x), 0);
    if (plan < 1) return;
    const dz = F.P.a * d[0] + F.P.b * d[1];
    const at = (t) => [p[0] + d[0] * t, p[1] + d[1] * t];
    lines.push({ kind, roof, plan: plan / 1000, length: (plan * Math.sqrt(1 + dz * dz)) / 1000, slope: Math.abs(dz), segs: parts.map(([x, y]) => [at(x), at(y)]) });
  };
  for (let x = 0; x < faces.length; x++) {
    for (let y = x + 1; y < faces.length; y++) {
      const F = faces[x], G = faces[y];
      if (F.roof === G.roof) {
        // two slopes of one roof: a ridge where the line is level, else a hip
        const A = F.P.a - G.P.a, B = F.P.b - G.P.b;
        const dz = Math.hypot(A, B) > 1e-9 ? Math.abs(F.P.a * -B + F.P.b * A) / Math.hypot(A, B) : 0;
        if (F.pitch === 0 || G.pitch === 0) continue;
        meet(F, G, dz < 1e-6 ? 'ridge' : 'hip', F.roof);
      } else if ((F.pitch > 0 || G.pitch > 0) && !samePlane(F.P, G.P)) {
        // two pieces of one roof (each plane of the one is a plane of the other): their meeting is that roof's own
        // ridge or hip, already counted
        const shares = (x, P) => R[x].planes.some((Q) => samePlane(Q, P));
        if (shares(F.roof, G.P) && shares(G.roof, F.P)) continue;
        // where two roofs meet the roof is the higher of them: a V, a valley (water runs along it)
        meet(F, G, 'valley', [F.roof, G.roof]);
      }
    }
  }
  return { faces, lines };
}

/**
 * The roof plan of pitched roofs: the eaves (where a roof's edge is not under another roof), the ridges, hips and
 * valleys, and on each slope an arrow down the fall with its pitch (degrees and %). Entities in plan coordinates.
 */
export function pitchedRoofPlan(roofs, { scale = 100, lang = 'vi', layers = {} } = {}) {
  const L = { line: layers.line ?? 'A-ELEV-OTLN', text: layers.text ?? 'A-ANNO-TEXT', style: layers.style ?? 'MCP-ARIAL' };
  const r2 = (v) => Math.round(v * 100) / 100, P = (q) => [r2(q[0]), r2(q[1])];
  const sides = roofSides(roofs), M = roofModel(roofs), R = roofs.map((r, i) => roofPlanes(r, sides[i]));
  const out = [];
  const seg = (a, b, ltype) => out.push({ type: 'line', from: P(a), to: P(b), layer: L.line, ...(ltype ? { linetype: ltype } : {}) });
  // the eaves drawn so far: an edge two roofs share (their fronts in one line) is drawn once
  const drawn = [];
  const eave = (a, b) => {
    const L0 = Math.hypot(b[0] - a[0], b[1] - a[1]), d = [(b[0] - a[0]) / L0, (b[1] - a[1]) / L0];
    const cuts = [];
    for (const [p, q] of drawn) {
      // collinear: both ends of the drawn one on the line of this one
      const off = (x) => Math.abs((x[0] - a[0]) * d[1] - (x[1] - a[1]) * d[0]);
      if (off(p) > 1 || off(q) > 1) continue;
      const t0 = (p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1], t1 = (q[0] - a[0]) * d[0] + (q[1] - a[1]) * d[1];
      cuts.push([Math.min(t0, t1), Math.max(t0, t1)]);
    }
    for (const [x, y] of lessIntervals([0, L0], cuts)) {
      if (y - x <= 1) continue;
      const p = [a[0] + d[0] * x, a[1] + d[1] * x], q = [a[0] + d[0] * y, a[1] + d[1] * y];
      seg(p, q);
      drawn.push([p, q]);
    }
  };
  // the eaves: each edge of a roof's rectangle, less where another roof stands over the slope it bounds
  R.forEach((r, i) => {
    for (let k = 0; k < 4; k++) {
      const a = r.rect[k], b = r.rect[(k + 1) % 4], L0 = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const d = [(b[0] - a[0]) / L0, (b[1] - a[1]) / L0];
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const F = M.faces.filter((f) => f.roof === i).find((f) => lineInConvex(mid, d, f.poly));
      const cuts = F ? R.flatMap((o, j) => (j === i ? [] : [aboveRegion(o, F.P, j < i)])).filter((c) => c.length).map((c) => lineInConvex(a, d, c)).filter(Boolean) : [];
      for (const [x, y] of lessIntervals([0, L0], cuts)) if (y - x > 1) eave([a[0] + d[0] * x, a[1] + d[1] * x], [a[0] + d[0] * y, a[1] + d[1] * y]);
    }
  });
  for (const l of M.lines) for (const [a, b] of l.segs) seg(a, b);
  // the falls: an arrow down each slope from the middle of its plan, the pitch beside it
  for (const f of M.faces) {
    if (f.pitch <= 0 || f.plan < 0.5) continue;
    const c = f.poly.reduce((s, q) => [s[0] + q[0] / f.poly.length, s[1] + q[1] / f.poly.length], [0, 0]);
    // under another roof: no arrow
    if (R.some((o, j) => j !== f.roof && aboveRegion(o, f.P, j < f.roof).length && insideConvex(c, aboveRegion(o, f.P, j < f.roof)))) continue;
    const g = Math.hypot(f.P.a, f.P.b), down = [-f.P.a / g, -f.P.b / g], len = 12 * scale;
    const tail = [c[0] - (down[0] * len) / 2, c[1] - (down[1] * len) / 2], head = [c[0] + (down[0] * len) / 2, c[1] + (down[1] * len) / 2];
    out.push({ type: 'line', from: P(tail), to: P(head), layer: L.text });
    const n = [-down[1], down[0]], back = [head[0] - down[0] * 2.5 * scale, head[1] - down[1] * 2.5 * scale];
    out.push({ type: 'polyline', points: [P([back[0] + n[0] * 1.2 * scale, back[1] + n[1] * 1.2 * scale]), P(head), P([back[0] - n[0] * 1.2 * scale, back[1] - n[1] * 1.2 * scale])], layer: L.text });
    const pct = Math.round(Math.tan((f.pitch * Math.PI) / 180) * 100);
    const ang = (Math.atan2(down[1], down[0]) * 180) / Math.PI, rot = ang > 90 || ang < -90 ? ang + 180 : ang;
    out.push({ type: 'text', text: `${String(Math.round(f.pitch * 10) / 10).replace('.', lang === 'en' ? '.' : ',')}° (i=${pct}%)`, at: P([c[0] + n[0] * 2.5 * scale, c[1] + n[1] * 2.5 * scale]), height: r2(2 * scale), rotation: r2(rot), align: 'middle_center', layer: L.text, style: L.style });
  }
  return { entities: out, lines: M.lines.map((l) => ({ kind: l.kind, length: Math.round(l.length * 1000) / 1000 })), area: Math.round(M.faces.reduce((s, f) => s + f.slope, 0) * 1000) / 1000 };
}

function insideConvex(p, poly) {
  const s = Math.sign(signedArea(poly)) || 1;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if (((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) * s < -1e-6) return false;
  }
  return true;
}
