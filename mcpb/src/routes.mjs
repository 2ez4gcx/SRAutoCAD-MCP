// Runs of pipes and ducts for the ventilation, air conditioning and fire protection plans (mm): routes along the axes
// that keep clear of stairs, walls and each other, a network with the flow on every piece and its fittings, the open
// sides of a building, and points spread over a room so that every spot of it is within reach. Pure geometry.
import { inside } from './interior.mjs';
import { add, dist, dot, len, mul, r2, routeLength, sub, unit } from './mep.mjs';

const key = (p) => `${Math.round(p[0])},${Math.round(p[1])}`;
const same = (a, b) => Math.abs(a[0] - b[0]) < 1 && Math.abs(a[1] - b[1]) < 1;

/** The box of an outline: [x0, y0, x1, y1]. */
export const boxOf = (poly) => [Math.min(...poly.map((p) => p[0])), Math.min(...poly.map((p) => p[1])), Math.max(...poly.map((p) => p[0])), Math.max(...poly.map((p) => p[1]))];

/** Area (m2) of an outline. */
export function areaOf(poly) {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += (poly[j][0] - poly[i][0]) * (poly[j][1] + poly[i][1]);
  return Math.abs(s) / 2e6;
}

/** The largest rectangle [x0, y0, x1, y1] of an outline with its sides on the corners of the outline, within a box. */
export function rectIn(poly, box = boxOf(poly)) {
  const cut = (k) => [...new Set([box[k], box[k + 2], ...poly.map((p) => p[k]).filter((v) => v > box[k] && v < box[k + 2])])].sort((a, b) => a - b);
  const xs = cut(0), ys = cut(1);
  const full = xs.slice(1).map((x, i) => ys.slice(1).map((y, j) => inside([(xs[i] + x) / 2, (ys[j] + y) / 2], poly)));
  let best = null;
  for (let i0 = 0; i0 < full.length; i0++) for (let i1 = i0; i1 < full.length; i1++) for (let j0 = 0; j0 < ys.length - 1; j0++) for (let j1 = j0; j1 < ys.length - 1; j1++) {
    const s = (xs[i1 + 1] - xs[i0]) * (ys[j1 + 1] - ys[j0]);
    if (best && s <= best.s) continue;
    if (full.slice(i0, i1 + 1).every((c) => c.slice(j0, j1 + 1).every(Boolean))) best = { s, b: [xs[i0], ys[j0], xs[i1 + 1], ys[j1 + 1]] };
  }
  return best?.b ?? box;
}

/**
 * An outline without some boxes (the wells of the stairs, the part of another room): {poly, open: the pieces of its edge
 * that are no wall [[a, b], ...]}; the part around p, else the largest. null where that leaves no plain outline (a hole
 * in it, sides that do not run along the axes, or a good part of the room cut off).
 */
export function withoutBoxes(poly, boxes, p = null) {
  const n = poly.length;
  if (poly.some((a, i) => { const b = poly[(i + 1) % n]; return Math.abs(a[0] - b[0]) > 5 && Math.abs(a[1] - b[1]) > 5; })) return null;
  // the sides of a box a little off a wall go to the wall
  const own = [0, 1].map((k) => [...new Set(poly.map((q) => q[k]))].sort((a, b) => a - b));
  const snap = (v, k) => own[k].find((q) => Math.abs(q - v) < 100) ?? Math.max(own[k][0], Math.min(own[k].at(-1), v));
  const cut = boxes.map((b) => b.map((v, i) => snap(v, i % 2))).filter((b) => b[2] - b[0] > 1 && b[3] - b[1] > 1);
  const [xs, ys] = [0, 1].map((k) => [...own[k], ...cut.flatMap((b) => [b[k], b[k + 2]])].sort((a, b) => a - b).filter((v, i, l) => !i || v - l[i - 1] > 6));
  const nx = xs.length - 1, ny = ys.length - 1, id = (i, j) => i * ny + j, room = [], free = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    const c = [(xs[i] + xs[i + 1]) / 2, (ys[j] + ys[j + 1]) / 2];
    room[id(i, j)] = inside(c, poly);
    free[id(i, j)] = room[id(i, j)] && !cut.some((b) => c[0] > b[0] && c[0] < b[2] && c[1] > b[1] && c[1] < b[3]);
  }
  const at = (l, i, j) => i >= 0 && j >= 0 && i < nx && j < ny && l[id(i, j)];
  const parts = [], seen = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
    if (!at(free, i, j) || seen[id(i, j)]) continue;
    const part = { cells: [], s: 0, here: false }, queue = [[i, j]];
    seen[id(i, j)] = true;
    while (queue.length) {
      const [a, b] = queue.pop();
      part.cells.push([a, b]);
      part.s += (xs[a + 1] - xs[a]) * (ys[b + 1] - ys[b]);
      part.here ||= Boolean(p) && p[0] >= xs[a] && p[0] <= xs[a + 1] && p[1] >= ys[b] && p[1] <= ys[b + 1];
      for (const [c, d] of [[a + 1, b], [a - 1, b], [a, b + 1], [a, b - 1]]) if (at(free, c, d) && !seen[id(c, d)]) { seen[id(c, d)] = true; queue.push([c, d]); }
    }
    parts.push(part);
  }
  parts.sort((a, b) => b.here - a.here || b.s - a.s);
  if (!parts.length || parts.slice(1).some((q) => q.s > 1e6)) return null;
  // round the cells of the part, the room on the left
  const mine = [], next = new Map(), open = [];
  for (const [i, j] of parts[0].cells) mine[id(i, j)] = true;
  for (const [i, j] of parts[0].cells) {
    const [x0, x1, y0, y1] = [xs[i], xs[i + 1], ys[j], ys[j + 1]];
    for (const [c, d, a, b] of [[i, j - 1, [x0, y0], [x1, y0]], [i + 1, j, [x1, y0], [x1, y1]], [i, j + 1, [x1, y1], [x0, y1]], [i - 1, j, [x0, y1], [x0, y0]]]) {
      if (at(mine, c, d)) continue;
      if (next.has(key(a))) return null;
      next.set(key(a), b);
      if (at(room, c, d)) open.push([a, b]);
    }
  }
  const first = [xs[parts[0].cells[0][0]], ys[parts[0].cells[0][1]]], out = [];
  const start = next.has(key(first)) ? first : [...next.values()][0];
  let q = start;
  do { out.push(q); q = next.get(key(q)); } while (q && !same(q, start) && out.length <= next.size);
  if (!q || out.length !== next.size) return null;
  const turn = out.filter((b, i) => { const a = out.at(i - 1), c = out[(i + 1) % out.length]; return Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 1; });
  return { poly: turn, open };
}

/** How near p is to one of the pieces of edge [[a, b], ...]. */
export const nearEdges = (p, edges = []) => Math.min(Infinity, ...edges.map(([a, b]) => { const v = sub(b, a), k = Math.max(0, Math.min(1, dot(sub(p, a), v) / (dot(v, v) || 1))); return dist(p, add(a, mul(v, k))); }));

/**
 * The rooms [{name, poly, at: the point of the name, stair: true for a stair}] with each square metre in one of them: names
 * that stand in one space share it out (the stair takes its well, the others what lies nearer to their name), and a room
 * around an open stair leaves out the well (m2: its area with it). wells: the boxes of the stairs. Returns {rooms, shared:
 * [{names, stair}]} - rooms with open: the pieces of their edge where no wall stands.
 */
export function shareSpaces(rooms, wells = []) {
  const out = [], shared = [], done = new Set();
  const alike = (a, b) => Math.abs(areaOf(a) - areaOf(b)) < 0.02 && boxOf(a).every((v, i) => Math.abs(v - boxOf(b)[i]) < 5);
  const mid = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], corners = ([x0, y0, x1, y1]) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  for (const r of rooms) {
    if (done.has(r)) continue;
    const group = rooms.filter((q) => !done.has(q) && alike(q.poly, r.poly)), W = wells.filter((b) => inside(mid(b), r.poly)), [X0, Y0, X1, Y1] = boxOf(r.poly);
    group.forEach((q) => done.add(q));
    const st = W.length ? group.find((q) => q.stair) : null, rest = group.filter((q) => q !== st);
    if (!rest.length || (group.length === 1 && !W.length)) { out.push(...group); continue; }
    const k = rest.length > 1 && Math.max(...rest.map((q) => q.at[0])) - Math.min(...rest.map((q) => q.at[0])) < Math.max(...rest.map((q) => q.at[1])) - Math.min(...rest.map((q) => q.at[1])) ? 1 : 0;
    const row = [...rest].sort((a, b) => a.at[k] - b.at[k]), lim = row.slice(1).map((q, i) => (q.at[k] + row[i].at[k]) / 2);
    const strip = (from, to) => (k ? [X0, from, X1, to] : [from, Y0, to, Y1]);
    const cut = row.map((q, i) => withoutBoxes(r.poly, [...W, ...(i ? [strip(k ? Y0 : X0, lim[i - 1])] : []), ...(i < lim.length ? [strip(lim[i], k ? Y1 : X1)] : [])], q.at));
    if (cut.every(Boolean)) {
      row.forEach((q, i) => out.push({ ...q, ...cut[i], ...(group.length === 1 ? { m2: areaOf(r.poly) } : {}) }));
      if (st) { const b = [0, 1, 2, 3].map((i) => (i < 2 ? Math.max([X0, Y0][i], Math.min(...W.map((w) => w[i]))) : Math.min([X1, Y1][i - 2], Math.max(...W.map((w) => w[i]))))); out.push({ ...st, poly: corners(b), open: corners(b).map((p, i, l) => [p, l[(i + 1) % 4]]).filter(([p, q]) => nearEdges(mul(add(p, q), 0.5), r.poly.map((a, i, l) => [a, l[(i + 1) % l.length]])) > 100) }); }
      if (group.length > 1) shared.push({ names: group.map((q) => q.name), stair: st?.name ?? null });
    } else if (group.length > 1) {
      // no plain line between them: one room under all the names
      out.push({ ...rest[0], name: group.map((q) => q.name).join(' + ') });
      shared.push({ names: group.map((q) => q.name), stair: null, joined: true });
    } else out.push(...group);
  }
  return { rooms: rooms.flatMap((r) => out.filter((q) => q.name === r.name)).concat(out.filter((q) => !rooms.some((r) => r.name === q.name))), shared };
}

/** The point of an outline (inside it by off) nearest to p. */
export function nearestIn(poly, p, off = 0) {
  if (inside(p, poly) && !off) return [...p];
  let best = null;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], v = sub(b, a), L = len(v);
    if (L < 1) continue;
    const u = mul(v, 1 / L), m = Math.min(off, L / 2);
    const k = Math.max(m, Math.min(L - m, dot(sub(p, a), u)));
    const q = add(a, mul(u, k)), n = [-u[1], u[0]];
    const w = inside(add(q, mul(n, 5)), poly) ? n : mul(n, -1);
    const at = add(q, mul(w, off));
    if (off && !inside(at, poly)) continue;
    const d = dist(at, p);
    if (!best || d < best.d) best = { at, d };
  }
  return best?.at ?? [...p];
}

/** Length of a-b that runs along (within near, and half the width of the piece) one of the pieces [p, q, width]. */
function along(a, b, segs, near) {
  const L = dist(a, b);
  if (L < 1) return 0;
  const u = mul(sub(b, a), 1 / L), n = [-u[1], u[0]];
  let s = 0;
  for (const [p, q, w = 0] of segs) {
    const v = unit(sub(q, p));
    if (Math.abs(dot(v, n)) > 0.02 || Math.abs(dot(sub(p, a), n)) > near + w / 2) continue;
    const k0 = dot(sub(p, a), u), k1 = dot(sub(q, a), u);
    s += Math.max(0, Math.min(L, Math.max(k0, k1)) - Math.max(0, Math.min(k0, k1)));
  }
  return s;
}

/**
 * A router: route(a, b) gives a path along the axes with few bends, that keeps out of the avoid outlines (stairs,
 * voids), does not run inside a wall (rooms: the outlines of the rooms) and not on the pieces already laid (used:
 * [p, q, width]).
 */
export function router({ rooms = [], avoid = [], used = [], clear = 120 } = {}) {
  const xs = [...new Set(rooms.flatMap((r) => { const b = boxOf(r); return [b[0] + 300, b[2] - 300, (b[0] + b[2]) / 2]; }))];
  const ys = [...new Set(rooms.flatMap((r) => { const b = boxOf(r); return [b[1] + 300, b[3] - 300, (b[1] + b[3]) / 2]; }))];
  const cost = (pts) => {
    let c = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], L = dist(a, b);
      if (L < 1) continue;
      const n = Math.max(1, Math.ceil(L / 250));
      let wall = 0, bad = 0;
      for (let k = 0; k < n; k++) {
        const p = add(a, mul(sub(b, a), (k + 0.5) / n));
        if (avoid.some((x) => inside(p, x))) bad += L / n;
        else if (rooms.length && !rooms.some((x) => inside(p, x))) wall += L / n;
      }
      // straight through a wall costs its thickness; along inside it, its length
      c += L + 6 * bad + 3 * Math.max(0, wall - 300) + 2 * along(a, b, used, clear);
    }
    return c + 900 * (pts.length - 2);
  };
  return (a, b) => {
    const [ax, ay] = a, [bx, by] = b;
    if (Math.abs(ax - bx) < 1 || Math.abs(ay - by) < 1) return [a, b];
    const list = [[a, [bx, ay], b], [a, [ax, by], b]];
    // also round the outside of the two points: through a corridor beside them
    const apart = (v, p, q) => Math.abs(v - p) > 100 && Math.abs(v - q) > 100;
    for (const x of [...xs, (ax + bx) / 2]) if (apart(x, ax, bx)) list.push([a, [x, ay], [x, by], b]);
    for (const y of [...ys, (ay + by) / 2]) if (apart(y, ay, by)) list.push([a, [ax, y], [bx, y], b]);
    return list.map((p) => ({ p, c: cost(p) })).sort((p, q) => p.c - q.c)[0].p;
  };
}

/**
 * The network of polylines fed from root: every line is cut where another ends on it, the pieces nobody needs go, and
 * each piece carries the sum of the loads [{p, q, ...}] behind it. Returns {edges [{a, b, L, q, n}] (from the root
 * outwards), loads (with L: the length from the root), fittings [{kind: elbow | tee | cross, at, edges}]}.
 */
export function pipeNet(root, lines, loads) {
  const pts = new Map();
  const node = (p) => { const k = key(p); if (!pts.has(k)) pts.set(k, [...p]); return k; };
  const segs = lines.flatMap((l) => l.slice(1).map((p, i) => [l[i], p])).filter(([a, b]) => dist(a, b) >= 1);
  node(root);
  for (const [a, b] of segs) { node(a); node(b); }
  for (const l of loads) node(l.p);
  const links = new Map();
  const link = (a, b, L) => { if (!links.has(a)) links.set(a, new Map()); links.get(a).set(b, L); };
  for (const [a, b] of segs) {
    const u = unit(sub(b, a)), L = dist(a, b);
    const on = [...pts].map(([k, p]) => { const v = sub(p, a); return { k, t: dot(v, u), off: Math.abs(v[0] * u[1] - v[1] * u[0]) }; })
      .filter((x) => x.off < 1.5 && x.t > -1.5 && x.t < L + 1.5).sort((p, q) => p.t - q.t);
    for (let i = 1; i < on.length; i++) {
      if (on[i].k === on[i - 1].k) continue;
      const d = dist(pts.get(on[i].k), pts.get(on[i - 1].k));
      link(on[i].k, on[i - 1].k, d);
      link(on[i - 1].k, on[i].k, d);
    }
  }
  // the shortest way from the root to every node
  const far = new Map([[key(root), 0]]), from = new Map(), done = new Set();
  for (;;) {
    let k = null;
    for (const [n, d] of far) if (!done.has(n) && (k === null || d < far.get(k))) k = n;
    if (k === null) break;
    done.add(k);
    for (const [n, L] of links.get(k) ?? []) {
      const d = far.get(k) + L;
      if (!(far.get(n) <= d + 0.01)) { far.set(n, d); from.set(n, k); }
    }
  }
  const edges = new Map(), out = [];
  for (const l of loads) {
    let k = key(l.p);
    out.push({ ...l, L: far.get(k) ?? null });
    if (!far.has(k)) continue;
    while (from.has(k)) {
      const up = from.get(k), id = `${up}|${k}`;
      if (!edges.has(id)) edges.set(id, { from: up, to: k, a: pts.get(up), b: pts.get(k), L: dist(pts.get(up), pts.get(k)), q: 0, n: 0 });
      const e = edges.get(id);
      e.q += l.q ?? 0;
      e.n++;
      k = up;
    }
  }
  const list = [...edges.values()].sort((p, q) => far.get(p.to) - far.get(q.to));
  const fittings = [];
  const at = new Map();
  for (const e of list) for (const k of [e.from, e.to]) at.set(k, [...(at.get(k) ?? []), e]);
  for (const [k, es] of at) {
    const p = pts.get(k);
    const dirs = es.map((e) => unit(sub(e.from === k ? e.b : e.a, p)));
    if (es.length === 2 && dot(dirs[0], dirs[1]) > -0.99) fittings.push({ kind: 'elbow', at: p, edges: es, node: k });
    else if (es.length === 2) fittings.push({ kind: 'joint', at: p, edges: es, node: k });
    else if (es.length === 3) fittings.push({ kind: 'tee', at: p, edges: es, node: k });
    else if (es.length >= 4) fittings.push({ kind: 'cross', at: p, edges: es, node: k });
  }
  return { edges: list, loads: out, fittings };
}

/**
 * The outside walls that open to the air (a window or a door to the outside, or to a yard, terrace or balcony), as
 * [{a, b, n (outwards), gaps}] on their outer face; gaps: the openings [from, to] measured from a.
 */
export function openSides(M, rooms, isOpen) {
  if (!M) return [];
  const out = new Map();
  for (const op of M.openings) {
    const s = op.s, n = [-s.d[1], s.d[0]], mid = add(s.a, mul(s.d, (op.span.from + op.span.to) / 2));
    for (const [face, sg] of [[s.o2, 1], [s.o1, -1]]) {
      const p = add(mid, mul(n, face + sg * 80)), room = Object.keys(rooms).find((k) => inside(p, rooms[k]));
      if (room && !isOpen(room)) continue;
      const other = add(mid, mul(n, (sg > 0 ? s.o1 - 80 : s.o2 + 80)));
      // a wall between two yards is no side of the house
      if (!Object.keys(rooms).some((k) => !isOpen(k) && inside(other, rooms[k]))) continue;
      const L = s.L ?? dist(s.a, s.b), a = add(s.a, mul(n, face)), b = add(a, mul(s.d, L)), out1 = mul(n, sg);
      const id = `${Math.round(out1[0])},${Math.round(out1[1])},${Math.round(dot(a, out1) / 10)},${key(a)}`;
      if (!out.has(id)) out.set(id, { a, b, n: out1, u: s.d, L, gaps: [], room: room ?? null });
      out.get(id).gaps.push([op.span.from, op.span.to]);
    }
  }
  return [...out.values()];
}

/** Sides given as two points each, turned away from the rooms. */
export function givenSides(sides, polys) {
  return sides.map((s, i) => {
    if (!Array.isArray(s) || s.length < 2 || dist(s[0], s[1]) < 100) throw new Error(`outside[${i}]: give two points [[x, y], [x, y]] along the outside wall`);
    const [a, b] = s, u = unit(sub(b, a)), n = [-u[1], u[0]], mid = mul(add(a, b), 0.5);
    const c = mul(polys.flat().reduce((t, p) => add(t, p), [0, 0]), 1 / Math.max(1, polys.flat().length));
    return { a: [...a], b: [...b], n: dot(sub(mid, c), n) >= 0 ? n : mul(n, -1), u, L: dist(a, b), gaps: [], room: null };
  });
}

/** A free spot on the sides nearest to p: off mm out of the wall, half clear of the openings and of the spots taken. */
export function spotOutside(sides, p, { half = 450, off = 250, taken = [], gap = 1000, bias = () => 0 } = {}) {
  // bias(at, inner): what a spot costs more; inner: 1.1 m inside the wall behind it
  let best = null;
  for (const S of sides) {
    const t0 = dot(sub(p, S.a), S.u);
    for (let k = 0; k <= Math.ceil(S.L / 50); k++) for (const sg of k ? [1, -1] : [1]) {
      const t = t0 + sg * k * 50;
      const at0 = Math.min(S.L - half, Math.max(half, t));
      if (S.L < 2 * half && k) break;
      const u = S.L < 2 * half ? S.L / 2 : at0;
      const wall = add(S.a, mul(S.u, u)), at = add(wall, mul(S.n, off));
      const win = S.gaps.some(([a, b]) => u + half > a && u - half < b) ? 6000 : 0;
      const busy = taken.reduce((s, q) => s + (dist(q, at) < gap ? 12000 : 0), 0);
      const c = Math.abs(p[0] - wall[0]) + Math.abs(p[1] - wall[1]) + win + busy + bias(at, sub(wall, mul(S.n, 1100)));
      if (!best || c < best.c - 0.5) best = { at, wall, side: S, c, window: win > 0, crowded: busy > 0 };
    }
  }
  return best;
}

/**
 * Points over a room such that every spot of it is within radius of one, neighbours no more than spacing apart along
 * the axes, wall: the most from a wall, clear: the least. The fewest rows and columns that do; a room that is not a
 * rectangle gets a point more wherever a corner stays out of reach. avoid: [{p, r}] places to keep away from; apart:
 * no two points closer than this where it can be helped.
 */
export function coverRoom(poly, { radius = Infinity, spacing, wall = spacing / 2, clear = 0, avoid = [], apart = 0 }) {
  const [x0, y0, x1, y1] = boxOf(poly), W = x1 - x0, H = y1 - y0;
  const step = Math.max(150, Math.min(400, Math.sqrt(W * H) / 24));
  const tests = [];
  for (let x = x0 + step / 2; x < x1; x += step) for (let y = y0 + step / 2; y < y1; y += step) if (inside([x, y], poly)) tests.push([x, y]);
  for (const c of poly) tests.push(add(c, mul(unit(sub([(x0 + x1) / 2, (y0 + y1) / 2], c)), 20)));
  const ok = (p) => inside(p, poly) && (clear <= 0 || poly.every((a, i) => { const b = poly[(i + 1) % poly.length], v = sub(b, a), L2 = dot(v, v) || 1, k = Math.max(0, Math.min(1, dot(sub(p, a), v) / L2)); return dist(p, add(a, mul(v, k))) >= Math.min(clear, Math.min(W, H) / 2 - 10) - 1; }));
  const bare = (pts) => tests.filter((t) => !pts.some((p) => dist(p, t) <= radius + 1 && Math.abs(p[0] - t[0]) <= Math.max(wall, spacing / 2) + 1 && Math.abs(p[1] - t[1]) <= Math.max(wall, spacing / 2) + 1));
  const nx0 = Math.max(1, Math.ceil(W / Math.min(spacing, 2 * wall) - 1e-6)), ny0 = Math.max(1, Math.ceil(H / Math.min(spacing, 2 * wall) - 1e-6));
  let best = null;
  for (let nx = nx0; nx <= nx0 + 2; nx++) for (let ny = ny0; ny <= ny0 + 2; ny++) {
    const pts = [];
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) pts.push([x0 + (W * (i + 0.5)) / nx, y0 + (H * (j + 0.5)) / ny]);
    const inn = pts.filter(ok), left = bare(inn).length;
    if (!inn.length) continue;
    const c = inn.length + (left ? 1 + left / tests.length : 0);
    if (!best || c < best.c - 1e-9) best = { pts: inn, c, nx, ny };
  }
  const pts = best ? best.pts : [nearestIn(poly, [(x0 + x1) / 2, (y0 + y1) / 2], Math.min(clear || 300, Math.min(W, H) / 3))];
  for (let g = 0; g < 200; g++) {
    const left = bare(pts);
    if (!left.length) break;
    // the spot that takes in most of what is left
    const cands = tests.filter(ok);
    const pick = (cands.length ? cands : tests).map((p) => ({ p, k: left.filter((t) => dist(p, t) <= radius && Math.abs(p[0] - t[0]) <= Math.max(wall, spacing / 2) && Math.abs(p[1] - t[1]) <= Math.max(wall, spacing / 2)).length * (apart && pts.some((q) => dist(p, q) < apart) ? 0.4 : 1) })).sort((a, b) => b.k - a.k)[0];
    if (!pick?.k) break;
    pts.push(pick.p);
  }
  // a point the later ones made needless goes
  for (let i = pts.length - 1; i >= 0 && pts.length > 1; i--) {
    const rest = pts.filter((_, k) => k !== i);
    if (bare(rest).length <= bare(pts).length) pts.splice(i, 1);
  }
  // off what already is on the ceiling, as little as possible and still covering
  const moved = pts.map((p, i) => {
    const hit = (q) => avoid.some((a) => dist(a.p, q) < a.r);
    if (!hit(p)) return p;
    const others = pts.filter((_, k) => k !== i);
    const before = bare(pts).length;
    for (let r = 100; r <= 1600; r += 100) for (let a = 0; a < 360; a += 45) {
      const q = [p[0] + r * Math.cos((a * Math.PI) / 180), p[1] + r * Math.sin((a * Math.PI) / 180)];
      if (ok(q) && !hit(q) && bare([...others, q]).length <= before) return q;
    }
    return p;
  });
  return { points: moved.map((p) => p.map(r2)), uncovered: bare(moved).length / Math.max(1, tests.length) };
}

export { routeLength };
