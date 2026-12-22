// Cable trays, conduits, wires and data cables of one floor: the trays as drawn (paths of a size and height, power and
// data apart) are joined into a network, every circuit leaves the tray where it passes nearest and reaches its points in
// conduit at right angles, and its cables are measured from the board: along the tray, through the conduit, down to each
// point. From that: tray fill, supports, fittings, conduit sizes by fill, wires by core and size, data cables point by
// point, and the bill of quantities with what to order. Lengths in mm in the model, metres in the bill. Preliminary: an
// electrical engineer checks it; beams, walls and other services in the way are not seen.
import { add, dist, dot, labelPlacer, legend, lineE, maskTexts, mul, polyE, r2, sub, textE, unit } from './mep.mjs';
import { PlanError } from './plan.mjs';
import { ROLE } from './standards.mjs';
import { sym } from './symbols.mjs';

// outside diameter (mm) of single-core Cu/PVC wire by section (mm²), of the data and TV cables, and the inside
// diameter of rigid PVC conduit by size: usual catalogue values, for the fill only
const WIRE_OD = { 1: 2.7, 1.5: 3.0, 2.5: 3.6, 4: 4.1, 6: 4.7, 10: 6.1, 16: 7.1, 25: 8.8, 35: 10, 50: 11.6 };
const CABLE_OD = { cat5e: 5.2, cat6: 6.2, cat6a: 7.5, rg6: 6.9 };
const CONDUIT_ID = { 16: 13, 20: 16.9, 25: 21.6, 32: 28.2, 40: 35.8, 50: 45.4, 63: 58 };

/** What a circuit feeds: its wire, the height of its points, how many of them one circuit (or one conduit run) takes. */
const KINDS = {
  light: { cable: '3x1.5', height: null, max: 12, vi: 'chiếu sáng', en: 'lighting', role: 'light_wire' },
  switch: { cable: '3x1.5', height: 1250, max: 12, vi: 'công tắc', en: 'switches', role: 'light_wire', block: 'MCP_E_CT_1' },
  socket: { cable: '3x2.5', height: 400, max: 8, vi: 'ổ cắm', en: 'sockets', role: 'power_wire', block: 'MCP_E_OC' },
  ac: { cable: '3x2.5', height: null, max: 1, vi: 'điều hòa', en: 'air conditioning', role: 'power_wire', block: 'MCP_E_DH' },
  equipment: { cable: '3x4', height: 400, max: 1, vi: 'thiết bị', en: 'equipment', role: 'power_wire', block: 'MCP_E_OC_CAO' },
  data: { cable: 'Cat6', height: 400, max: 6, vi: 'mạng', en: 'data', role: 'comm', block: 'MCP_E_MANG', system: 'data' },
  tv: { cable: 'RG6', height: 400, max: 6, vi: 'truyền hình', en: 'TV', role: 'comm', block: 'MCP_E_TV', system: 'data' },
};
const SYSTEMS = { power: { vi: 'điện', en: 'power', role: 'tray' }, data: { vi: 'điện nhẹ', en: 'data', role: 'tray_data' } };

const pt = (p) => Array.isArray(p) && p.length >= 2 && p.slice(0, 2).every((v) => typeof v === 'number' && Number.isFinite(v));
const pos = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const m1 = (v) => Math.round(v / 100) / 10;
const turnOf = (a, b) => (Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))) * 180) / Math.PI;
const area = (d) => (Math.PI * d * d) / 4;

/** A cable as written: "3x2.5" = single-core wires (L, N, E...); any other text is one sheathed cable, by its name. */
export function readCable(text, od = null) {
  const m = /^\s*(\d+)\s*x\s*(?:1\s*x\s*)?(\d+(?:[.,]\d+)?)\s*$/i.exec(String(text));
  if (m) {
    const cores = Number(m[1]), size = Number(m[2].replace(',', '.'));
    if (!cores || cores > 5) throw new PlanError(`cable "${text}": 1 to 5 single-core wires, e.g. "3x2.5"`);
    if (!WIRE_OD[size]) throw new PlanError(`cable "${text}": sections are ${Object.keys(WIRE_OD).map(Number).sort((a, b) => a - b).join(', ')} mm²`);
    return { text: `${cores}x1x${size}`, cores, size, area: cores * area(od ?? WIRE_OD[size]) };
  }
  const name = String(text ?? '').trim();
  if (!name) throw new PlanError('cable: "3x2.5" (single-core wires) or a cable by its name ("Cat6", "CXV 4x16")');
  const d = od ?? CABLE_OD[name.toLowerCase().replace(/[\s-]/g, '')];
  return { text: name, cores: 0, size: null, name, area: area(d ?? 15), guessed: !d };
}

/** The names of the wires of a circuit: phase(s), neutral, earth. */
const coreNames = (n) => ({ 1: ['L'], 2: ['L', 'N'], 3: ['L', 'N', 'E'], 4: ['L1', 'L2', 'L3', 'N'], 5: ['L1', 'L2', 'L3', 'N', 'E'] })[n];

/** The nearest point of segment a-b to p: {q, d, t (along, mm)}. */
function foot(p, a, b) {
  const v = sub(b, a), L = Math.hypot(v[0], v[1]) || 1, u = mul(v, 1 / L);
  const t = Math.max(0, Math.min(L, dot(sub(p, a), u)));
  const q = add(a, mul(u, t));
  return { q, d: dist(p, q), t };
}

/** Where a-b and c-d cross inside both (not at their ends), or null. */
function crossing(a, b, c, d) {
  const r = sub(b, a), s = sub(d, c), k = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(k) < 1e-9) return null;
  const w = sub(c, a), t = (w[0] * s[1] - w[1] * s[0]) / k, u = (w[0] * r[1] - w[1] * r[0]) / k;
  const e1 = 5 / Math.hypot(r[0], r[1]), e2 = 5 / Math.hypot(s[0], s[1]);
  return t > e1 && t < 1 - e1 && u > e2 && u < 1 - e2 ? add(a, mul(r, t)) : null;
}

// ---------------------------------------------------------------- the tray network of one system

/**
 * The trays of a system as a graph: vertices, tees, crosses and the places asked for (taps, boards) are nodes; the
 * fittings follow from how the paths meet.
 */
function network(trays) {
  const segs = [];
  for (const T of trays) for (let i = 1; i < T.path.length; i++) segs.push({ T, i, a: T.path[i - 1], b: T.path[i], L: dist(T.path[i - 1], T.path[i]), stops: [] });
  const nodes = [], links = [];
  const node = (p) => {
    let k = nodes.findIndex((q) => dist(q, p) < 1);
    if (k < 0) k = nodes.push([...p]) - 1;
    return k;
  };
  const stop = (s, p) => {
    const f = foot(p, s.a, s.b), k = node(f.q);
    if (!s.stops.some((x) => x.k === k)) s.stops.push({ k, t: f.t });
    return k;
  };
  for (const s of segs) {
    stop(s, s.a);
    stop(s, s.b);
  }
  const fittings = [];
  const fit = (kind, T, at, extra = {}) => fittings.push({ kind, T, at, ...extra });
  for (const T of trays) {
    for (let i = 1; i < T.path.length - 1; i++) {
      const a = turnOf(sub(T.path[i], T.path[i - 1]), sub(T.path[i + 1], T.path[i]));
      if (a > 5) fit('elbow', T, T.path[i], { angle: Math.round(a) });
    }
  }
  // the ends of a path: on another tray (a tee), at the end of another (a corner, a straight joint, a reducer), or free
  const met = new Set();
  const ends = trays.flatMap((T) => [{ T, p: T.path[0], q: T.path[1], id: `${T.id}:0` }, { T, p: T.path.at(-1), q: T.path.at(-2), id: `${T.id}:1` }]);
  for (const e of ends) {
    if (met.has(e.id)) continue;
    const other = ends.find((o) => o.T !== e.T && !met.has(o.id) && dist(o.p, e.p) <= Math.max(o.T.width, e.T.width) / 2 + 20);
    const run = segs.filter((s) => s.T !== e.T).map((s) => ({ s, f: foot(e.p, s.a, s.b) })).filter(({ s, f }) => f.d <= s.T.width / 2 + 20 && f.t > 30 && f.t < s.L - 30).sort((x, y) => x.f.d - y.f.d)[0];
    // a vertex of another path: three arms there too
    const corner = run ? null : segs.filter((s) => s.T !== e.T && s.i > 1).find((s) => dist(s.a, e.p) <= s.T.width / 2 + 20);
    if (run || corner) {
      met.add(e.id);
      const s = run?.s ?? corner, p = run ? run.f.q : corner.a;
      const k = stop(s, p);
      if (node(e.p) !== k) links.push([node(e.p), k, dist(e.p, p)]);
      if (corner) {
        // the elbow there becomes the tee
        const j = fittings.findIndex((x) => x.kind === 'elbow' && x.T === s.T && dist(x.at, p) < 1);
        if (j >= 0) fittings.splice(j, 1);
      }
      // two branches at one place of a tray, one from each side: a cross
      const twin = fittings.find((x) => x.kind === 'tee' && x.T === s.T && dist(x.at, p) < 20);
      if (twin) twin.kind = 'cross';
      else fit('tee', s.T, p, { branch: e.T });
      if (Math.abs(s.T.level - e.T.level) > 1) e.T.steps.push(Math.abs(s.T.level - e.T.level));
    } else if (other) {
      met.add(e.id);
      met.add(other.id);
      if (node(e.p) !== node(other.p)) links.push([node(e.p), node(other.p), dist(e.p, other.p)]);
      const a = turnOf(sub(e.p, e.q), sub(other.q, other.p));
      if (a > 5) fit('elbow', e.T, e.p, { angle: Math.round(a) });
      if (e.T.width !== other.T.width || e.T.height !== other.T.height) fit('reducer', e.T.width >= other.T.width ? e.T : other.T, e.p, { to: e.T.width >= other.T.width ? other.T : e.T });
      if (Math.abs(other.T.level - e.T.level) > 1) e.T.steps.push(Math.abs(other.T.level - e.T.level));
    } else {
      // a third tray that ends where two others already meet
      const third = ends.find((o) => o.T !== e.T && met.has(o.id) && dist(o.p, e.p) <= Math.max(o.T.width, e.T.width) / 2 + 20);
      if (!third) continue;
      met.add(e.id);
      if (node(e.p) !== node(third.p)) links.push([node(e.p), node(third.p), dist(e.p, third.p)]);
      const j = fittings.find((x) => (x.kind === 'elbow' || x.kind === 'tee') && dist(x.at, third.p) <= Math.max(x.T.width, e.T.width) / 2 + 20);
      if (j) {
        j.kind = j.kind === 'elbow' ? 'tee' : 'cross';
        j.branch ??= e.T;
      } else fit('tee', third.T, third.p, { branch: e.T });
      if (Math.abs(third.T.level - e.T.level) > 1) e.T.steps.push(Math.abs(third.T.level - e.T.level));
    }
  }
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const s = segs[i], o = segs[j];
      if (s.T === o.T && Math.abs(s.i - o.i) < 2) continue;
      const x = crossing(s.a, s.b, o.a, o.b);
      // one over the other: they do not join
      if (!x || Math.abs(s.T.level - o.T.level) >= Math.min(s.T.height, o.T.height)) continue;
      stop(s, x);
      stop(o, x);
      fit('cross', s.T, x, { branch: o.T });
    }
  }
  const near = (p, ok = () => true) => segs.filter(ok).map((s) => ({ s, ...foot(p, s.a, s.b) })).sort((a, b) => a.d - b.d)[0];
  /** Shortest ways along the trays from node k: distances and the edge each node is reached by. */
  const ways = (k) => {
    const g = nodes.map(() => []);
    const edges = [];
    const join = (a, b, L, s) => {
      const e = { a, b, L, s };
      edges.push(e);
      g[a].push([b, e]);
      g[b].push([a, e]);
    };
    for (const s of segs) {
      const st = [...s.stops].sort((x, y) => x.t - y.t);
      for (let i = 1; i < st.length; i++) join(st[i - 1].k, st[i].k, st[i].t - st[i - 1].t, s);
    }
    for (const [a, b, L] of links) join(a, b, L, null);
    const d = nodes.map(() => Infinity), via = nodes.map(() => null), done = new Set();
    d[k] = 0;
    for (;;) {
      let u = -1;
      for (let i = 0; i < nodes.length; i++) if (!done.has(i) && d[i] < Infinity && (u < 0 || d[i] < d[u])) u = i;
      if (u < 0) break;
      done.add(u);
      for (const [v, e] of g[u]) if (d[u] + e.L < d[v]) { d[v] = d[u] + e.L; via[v] = [u, e]; }
    }
    return { d, via, edges };
  };
  return { segs, nodes, stop, near, ways, fittings, open: ends.filter((e) => !met.has(e.id)) };
}

/** Supports of a straight piece: one within `edge` of each end (both sides of every fitting), no two further apart than `step`. */
export function supportsAlong(L, step, edge) {
  if (L <= 2 * edge) return [L / 2];
  const n = Math.max(1, Math.ceil((L - 2 * edge) / step - 1e-9));
  return Array.from({ length: n + 1 }, (_, k) => edge + (k * (L - 2 * edge)) / n);
}

// ---------------------------------------------------------------- conduit: a tree from the tray to the points

/**
 * The conduit of one run: from the tap on the tray to every point, always joining the nearest point not reached yet to
 * the nearest place of what is laid, at right angles along the axes (angle of the trays).
 * Returns the nodes [{p, parent, dev}] (0 = the tap).
 */
function conduitTree(tap, points, axis, across) {
  const c = Math.cos(axis), s = Math.sin(axis);
  const inn = (p) => [p[0] * c + p[1] * s, -p[0] * s + p[1] * c], outw = (p) => [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
  const nodes = [{ p: inn(tap), parent: -1, dev: null }];
  const rest = points.map((x, i) => ({ i, p: inn(x.at) }));
  const man = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
  while (rest.length) {
    let best = null;
    for (const [j, r] of rest.entries()) {
      for (let k = 0; k < nodes.length; k++) {
        const N = nodes[k];
        const f = N.parent < 0 ? { q: N.p, t: 0 } : foot(r.p, nodes[N.parent].p, N.p);
        const d = man(f.q, r.p);
        if (!best || d < best.d - 1) best = { d, j, k, q: f.q };
      }
    }
    const [r] = rest.splice(best.j, 1);
    // the place it joins: a node there, or one put into the piece
    let at = nodes.findIndex((n) => dist(n.p, best.q) < 1);
    if (at < 0) {
      const child = nodes[best.k];
      at = nodes.push({ p: best.q, parent: child.parent, dev: null }) - 1;
      child.parent = at;
    }
    const from = nodes[at].p;
    if (dist(from, r.p) < 1) {
      // on the way: the point sits at that place (two points at one place share the box)
      if (nodes[at].dev === null && at !== 0) nodes[at].dev = [r.i];
      else if (at !== 0) nodes[at].dev.push(r.i);
      else nodes.push({ p: r.p, parent: at, dev: [r.i] });
      continue;
    }
    if (Math.abs(from[0] - r.p[0]) > 1 && Math.abs(from[1] - r.p[1]) > 1) {
      // off the tray square to it; elsewhere straight on from the piece before
      const P = nodes[at].parent >= 0 ? nodes[nodes[at].parent].p : null;
      const alongX = P ? Math.abs(from[0] - P[0]) >= Math.abs(from[1] - P[1]) : !across;
      const bend = alongX ? [r.p[0], from[1]] : [from[0], r.p[1]];
      at = nodes.push({ p: bend, parent: at, dev: null }) - 1;
    }
    nodes.push({ p: r.p, parent: at, dev: [r.i] });
  }
  return nodes.map((n) => ({ ...n, p: outw(n.p).map(r2) }));
}

// ---------------------------------------------------------------- the design

const DEFAULTS = {
  width: 100, height: 100, piece: 2500, support: 1500, edge: 300, rod: 'M10', rod_bar: 3000, tray_fill: 0.4,
  ceiling: 2700, slab: 3300, board_top: 2000, stick: 2920, conduit_min: 20, conduit_fill: 0.4, clamp: 1000,
  flex: 300, tail_board: 1500, tail_device: 200, tail_rack: 3000, tail_outlet: 300, box_cat6: 305, coil: 100, separation: 300, reach: 6000,
  waste: { tray: 0.05, conduit: 0.05, wire: 0.1, data: 0.1 },
};

/**
 * The containment and wiring of a floor.
 * trays [{system 'power' | 'data', path [[x, y]...], width, height, level (its bottom over the floor), cover, id}],
 * boards [{id, system, at, top}] (default: at the start of the first tray of each system), circuits [{id, kind, points
 * [[x, y] | {at, height, cables}], cable, height, max_points, conduit, board, name}], options (DEFAULTS).
 */
export function trayDesign({ trays: givenTrays = [], boards: givenBoards = [], circuits: givenCircuits = [], options = {}, lang = 'vi' }) {
  const en = lang === 'en';
  const assumed = [], warnings = [];
  const m2 = (v) => (en ? String(v) : String(v).replace('.', ','));
  const note = (item, value, n) => assumed.push({ item, value, ...(n ? { note: n } : {}) });
  for (const k of Object.keys(options ?? {})) if (!(k in DEFAULTS)) throw new PlanError(`options: unknown "${k}"; known: ${Object.keys(DEFAULTS).join(', ')}`);
  const O = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options ?? {}).filter(([, v]) => v !== null && v !== undefined)), waste: { ...DEFAULTS.waste, ...(options?.waste ?? {}) } };
  for (const [k, v] of Object.entries(O)) if (k !== 'waste' && k !== 'rod' && !(k === 'flex' ? v >= 0 : pos(v))) throw new PlanError(`options.${k}: a positive number is needed, not ${JSON.stringify(v)}`);
  const said = (k) => options?.[k] !== undefined && options?.[k] !== null;
  const list = (v, what) => {
    if (!Array.isArray(v)) throw new PlanError(`${what}: a list is needed`);
    return v;
  };
  if (!list(givenTrays, 'trays').length) throw new PlanError('trays: at least one, {system: "power" | "data", path: [[x, y], [x, y]...], width: 100, height: 100}');

  // heights not given follow the ones that are: 600 mm between the ceiling and the slab, the trays given under the slab
  if (!said('slab')) O.slab = Math.max(O.slab, said('ceiling') ? O.ceiling + 600 : 0, ...givenTrays.filter((t) => pos(t?.level)).map((t) => t.level + (pos(t.height) ? t.height : O.height) + 250));
  if (!said('ceiling')) O.ceiling = Math.min(O.ceiling, O.slab - 600);
  if (!(O.ceiling > 0 && O.ceiling < O.slab)) throw new PlanError(`options: the ceiling (+${O.ceiling}) must be under the slab (+${O.slab})`);
  const level0 = Math.max(O.ceiling + 100, O.slab - 350);
  const trays = givenTrays.map((t, i) => {
    const at = `trays[${i}]`;
    const system = t.system ?? 'power';
    if (!SYSTEMS[system]) throw new PlanError(`${at}.system: "power" or "data", not "${system}"`);
    if (!Array.isArray(t.path) || t.path.length < 2 || !t.path.every(pt)) throw new PlanError(`${at}.path: two or more points [x, y]`);
    const path = t.path.map((p) => [p[0], p[1]]).filter((p, k, l) => !k || dist(p, l[k - 1]) > 1);
    if (path.length < 2) throw new PlanError(`${at}.path: its points are all the same`);
    for (const k of ['width', 'height', 'level']) if (t[k] != null && !pos(t[k])) throw new PlanError(`${at}.${k}: a positive number of mm`);
    if ((t.level ?? level0) >= O.slab) throw new PlanError(`${at}: its bottom (+${t.level ?? level0}) is not under the slab (+${O.slab}): give options.slab, the soffit over the floor`);
    return { id: String(t.id ?? `${system === 'data' ? 'MD' : 'MC'}${i + 1}`), system, path, width: t.width ?? O.width, height: t.height ?? O.height, level: t.level ?? level0, cover: t.cover !== false, steps: [], area: 0, cables: 0 };
  });
  if (givenTrays.some((t) => t.width == null || t.height == null)) note(en ? 'Tray size' : 'Cỡ máng cáp', `${O.width}x${O.height}`, en ? 'where not given' : 'chỗ không ghi cỡ');
  if (givenTrays.some((t) => t.level == null)) note(en ? 'Bottom of the trays' : 'Cao độ đáy máng', `+${level0}`, en ? `false ceiling +${O.ceiling}, slab soffit +${O.slab}` : `trần giả +${O.ceiling}, đáy sàn trên +${O.slab}`);
  if (!said('ceiling')) note(en ? 'False ceiling' : 'Cao độ trần giả', `+${O.ceiling}`);
  if (!said('slab')) note(en ? 'Soffit of the slab above' : 'Cao độ đáy sàn trên', `+${O.slab}`, en ? 'the threaded rods hang from it' : 'ty ren treo từ đây');
  if (givenTrays.every((t) => t.cover === undefined)) note(en ? 'Tray type' : 'Loại máng', en ? 'powder-coated steel trunking with cover' : 'máng tôn sơn tĩnh điện có nắp');
  if (!said('support')) note(en ? 'Supports' : 'Giá đỡ máng', en ? `every ${O.support} mm at most, ${O.edge} from every end and fitting; 2 rods ${O.rod}` : `cách nhau tối đa ${O.support}, cách đầu máng và phụ kiện ${O.edge}; mỗi bộ 2 ty ren ${O.rod}`);

  const systems = [...new Set(trays.map((t) => t.system))];
  const nets = Object.fromEntries(systems.map((s) => [s, network(trays.filter((t) => t.system === s))]));

  // ---- the boards, on their trays
  const boards = list(givenBoards, 'boards').map((b, i) => {
    if (!b || !pt(b.at)) throw new PlanError(`boards[${i}].at: a point [x, y]`);
    const system = b.system ?? (systems.length === 1 ? systems[0] : 'power');
    if (!SYSTEMS[system]) throw new PlanError(`boards[${i}].system: "power" or "data"`);
    return { id: String(b.id ?? (system === 'data' ? 'RACK' : en ? 'DB' : 'TĐ')), system, at: [b.at[0], b.at[1]], top: b.top ?? O.board_top };
  });
  for (const s of systems) {
    if (boards.some((b) => b.system === s)) continue;
    const T = trays.find((t) => t.system === s);
    const b = { id: s === 'data' ? 'RACK' : en ? 'DB' : 'TĐ', system: s, at: T.path[0], top: O.board_top };
    boards.push(b);
    note(s === 'data' ? (en ? 'Data rack' : 'Vị trí tủ rack') : (en ? 'Distribution board' : 'Vị trí tủ điện'), `[${T.path[0].map(Math.round).join(', ')}]`, en ? `the start of tray ${T.id}` : `đầu máng ${T.id}`);
  }
  if (boards.some((b, i) => !(givenBoards[i]?.top != null))) note(en ? 'Top of the boards' : 'Cao độ đỉnh tủ', `+${O.board_top}`, en ? 'the tray comes down to it' : 'máng đứng xuống tới đỉnh tủ');
  for (const b of boards) {
    const net = nets[b.system];
    if (!net) throw new PlanError(`board ${b.id}: no ${b.system} tray`);
    const f = net.near(b.at);
    b.tray = f.s.T;
    b.gap = f.d;
    b.node = net.stop(f.s, f.q);
    b.foot = f.q;
    b.riser = Math.max(0, f.s.T.level - b.top);
    if (f.d > 1500) warnings.push(en ? `board ${b.id} is ${m1(f.d)} m from the nearest ${b.system} tray: draw the tray to it` : `tủ ${b.id} cách máng gần nhất ${m2(m1(f.d))} m: cần kéo máng tới tủ`);
  }

  // ---- the circuits, split so that none takes more points than it may
  const runs = [];
  const ids = new Set();
  const kindsSeen = new Set();
  for (const [i, c] of list(givenCircuits, 'circuits').entries()) {
    const at = `circuits[${i}]`;
    const kind = c?.kind ?? (c?.system === 'data' ? 'data' : 'socket');
    const K = KINDS[kind];
    if (!K) throw new PlanError(`${at}.kind: one of ${Object.keys(KINDS).join(', ')}`);
    const system = K.system ?? 'power';
    if (!nets[system]) throw new PlanError(`${at}: no ${system} tray to come from`);
    if (!Array.isArray(c.points) || !c.points.length) throw new PlanError(`${at}.points: at least one point`);
    const height = c.height ?? K.height ?? O.ceiling;
    const points = c.points.map((p, j) => {
      const q = pt(p) ? { at: p } : p;
      if (!q || !pt(q.at)) throw new PlanError(`${at}.points[${j}]: [x, y] or {at: [x, y], height, cables}`);
      return { at: [q.at[0], q.at[1]], height: q.height ?? height, cables: Math.max(1, Math.round(q.cables ?? c.cables ?? 1)), ...(typeof q.rotation === 'number' ? { rot: q.rotation } : {}) };
    });
    const cable = readCable(c.cable ?? K.cable, c.od ?? null);
    if (cable.guessed) warnings.push(en ? `cable ${cable.text}: its diameter is not known, 15 mm taken for the fill (od gives it)` : `cáp ${cable.text}: chưa có đường kính ngoài, lấy 15 mm khi tính lấp đầy (khai báo od)`);
    if (system === 'data' && cable.cores) throw new PlanError(`${at}.cable: a data cable by its name ("Cat6"), not "${c.cable}"`);
    const id = String(c.id ?? `${{ light: 'L', switch: 'L', socket: 'S', ac: en ? 'AC' : 'ĐH', equipment: en ? 'EQ' : 'TB', data: 'D', tv: 'TV' }[kind]}${i + 1}`);
    if (ids.has(id)) throw new PlanError(`${at}.id: "${id}" is there twice`);
    ids.add(id);
    const max = c.max_points ?? K.max;
    if (c.max_points === undefined && points.length > max) {
      note(en ? `${id}: points per ${system === 'data' ? 'conduit run' : 'circuit'}` : `${id}: số điểm mỗi ${system === 'data' ? 'tuyến ống' : 'mạch'}`, max, en ? `${points.length} points are divided` : `${points.length} điểm được chia ra`);
    }
    if (!kindsSeen.has(kind)) {
      kindsSeen.add(kind);
      if (!c.cable) note(en ? `Cable: ${K.en}` : `Dây ${K.vi}`, cable.cores ? `Cu/PVC ${cable.text}` : cable.text);
      if (c.height == null && c.points.some((p) => pt(p) || p.height == null)) note(en ? `Height: ${K.en}` : `Cao độ ${K.vi}`, `+${height}`);
    }
    const board = c.board != null ? boards.find((b) => b.id === String(c.board) && b.system === system) : boards.filter((b) => b.system === system).map((b) => [b, dist(b.at, points[0].at)]).sort((a, b) => a[1] - b[1])[0]?.[0];
    if (!board) throw new PlanError(`${at}.board: no ${system} board "${c.board}"`);
    const net = nets[system];
    const W = net.ways(board.node);
    const joined = (ways) => (s) => s.stops.some((x) => Number.isFinite(ways.d[x.k]));
    const own = joined(W), others = boards.filter((b) => b !== board && b.system === system).map((b) => joined(net.ways(b.node)));
    for (const p of points) {
      p.tap = net.near(p.at);
      // the nearest tray belongs to another board: the nearest one of its own board; a tray no board feeds stays, with a warning
      if (!own(p.tap.s) && others.some((o) => o(p.tap.s))) p.tap = net.near(p.at, own);
    }
    // a symbol of a legend, or of another plan, read as a point
    const stray = points.filter((p) => p.tap.d > 20000);
    if (stray.length) warnings.push(en ? `${id}: ${stray.length} points are more than 20 m from any ${system} tray, e.g. [${stray[0].at.map(Math.round).join(', ')}]: a symbol of a legend or of another plan? (window keeps to one plan)` : `${id}: ${stray.length} điểm cách máng gần nhất hơn 20 m, ví dụ [${stray[0].at.map(Math.round).join(', ')}]: có phải ký hiệu trong bảng ghi chú hoặc của mặt bằng khác? (window giới hạn vùng đọc)`);
    const station = (p) => {
      // how far along the trays: to the nearer end of the piece the point taps
      const s = p.tap.s, st = s.stops.map((x) => W.d[x.k] + Math.abs(x.t - p.tap.t));
      return Math.min(...st);
    };
    for (const p of points) p.station = station(p);
    const free = new Set(points);
    const groups = [];
    while (free.size) {
      const seed = [...free].sort((a, b) => a.station - b.station || a.tap.d - b.tap.d)[0];
      const g = [seed];
      free.delete(seed);
      while (g.length < max && free.size) {
        let best = null;
        for (const p of free) {
          const d = Math.min(...g.map((q) => Math.abs(p.at[0] - q.at[0]) + Math.abs(p.at[1] - q.at[1])));
          if (!best || d < best.d) best = { p, d };
        }
        // a circuit given with few points stays whole; a long list breaks where the points are far apart
        if (best.d > O.reach && points.length > max) break;
        g.push(best.p);
        free.delete(best.p);
      }
      groups.push(g);
    }
    groups.forEach((g, k) => runs.push({
      id: groups.length > 1 ? `${id}.${k + 1}` : id, of: id, name: c.name ?? null, kind, system, board, points: g, cable, min: c.conduit ?? O.conduit_min, forced: c.conduit != null,
    }));
  }

  // ---- each run: its tap, its conduit tree, its cables
  const sizes = Object.keys(CONDUIT_ID).map(Number);
  const pick = (a, r) => {
    const fits = (D) => a <= area(CONDUIT_ID[D]) * O.conduit_fill;
    if (r.forced) {
      if (!CONDUIT_ID[r.min]) throw new PlanError(`circuit ${r.of}: conduit sizes are ${sizes.join(', ')}`);
      if (!fits(r.min)) r.tight = true;
      return r.min;
    }
    const D = sizes.find((x) => x >= r.min && fits(x));
    if (!D) r.tight = true;
    return D ?? sizes.at(-1);
  };
  for (const r of runs) {
    const net = nets[r.system];
    // the point nearest to a tray; of several as near, the one the cable comes to first
    const least = Math.min(...r.points.map((p) => p.tap.d));
    const first = r.points.filter((p) => p.tap.d <= least + 50).sort((a, b) => a.station - b.station)[0];
    const T = first.tap.s.T;
    r.tray = T;
    r.tap = first.tap.q;
    r.node = net.stop(first.tap.s, first.tap.q);
    const v = sub(first.tap.s.b, first.tap.s.a);
    // square to the piece of tray it leaves
    const nodes = conduitTree(r.tap, r.points, Math.atan2(v[1], v[0]), true);
    const kids = nodes.map(() => []);
    nodes.forEach((n, k) => n.parent >= 0 && kids[n.parent].push(k));
    const load = (k) => (nodes[k].dev ?? []).reduce((s, d) => s + r.points[d].cables, 0) + kids[k].reduce((s, j) => s + load(j), 0);
    const way = (k) => (nodes[k].parent < 0 ? 0 : dist(nodes[k].p, nodes[nodes[k].parent].p) + way(nodes[k].parent));
    r.edges = nodes.map((n, k) => (n.parent < 0 ? null : { a: nodes[n.parent].p, b: n.p, L: dist(n.p, nodes[n.parent].p), cables: r.system === 'data' ? load(k) : 1 })).filter((e) => e && e.L > 0.5);
    for (const e of r.edges) e.D = pick(r.cable.area * e.cables, r);
    r.boxes = [];
    r.elbows = [];
    nodes.forEach((n, k) => {
      const arms = kids[k].length + (n.parent >= 0 ? 1 : 0);
      if (n.dev || (k > 0 && arms > 2)) r.boxes.push({ at: n.p, dev: !!n.dev });
      else if (k > 0 && arms === 2) {
        const D = r.edges.find((e) => dist(e.b, n.p) < 1)?.D ?? r.min;
        if (turnOf(sub(n.p, nodes[n.parent].p), sub(nodes[kids[k][0]].p, n.p)) > 5) r.elbows.push({ at: n.p, D });
      }
    });
    // down (or up) from the height of the conduit to each point: in the wall, or a flexible conduit to a light
    r.drops = nodes.flatMap((n, k) => (n.dev ?? []).map((d) => {
      const p = r.points[d];
      const dz = Math.abs(T.level - p.height);
      const flex = r.kind === 'light';
      return { at: p.at, flex, L: flex ? dz + O.flex : dz, D: pick(r.cable.area * (r.system === 'data' ? p.cables : 1), r), cables: p.cables, way: way(k) };
    }));
    r.nodes = nodes;
  }
  // the ways along the trays once every tap is a node; the cables of each piece of tray for its fill
  for (const b of boards) b.ways = nets[b.system].ways(b.node);
  for (const r of runs) {
    const W = r.board.ways;
    r.along = W.d[r.node];
    if (!Number.isFinite(r.along)) {
      warnings.push(en ? `${r.id}: tray ${r.tray.id} is not joined to board ${r.board.id}; the straight distance is taken` : `${r.id}: máng ${r.tray.id} chưa nối với tủ ${r.board.id}, tạm lấy khoảng cách thẳng`);
      r.along = Math.abs(r.tap[0] - r.board.foot[0]) + Math.abs(r.tap[1] - r.board.foot[1]);
    } else {
      const n = r.system === 'data' ? r.points.reduce((s, p) => s + p.cables, 0) : 1;
      for (let k = r.node; W.via[k]; k = W.via[k][0]) {
        const e = W.via[k][1];
        e.area = (e.area ?? 0) + n * r.cable.area;
        e.count = (e.count ?? 0) + n * (r.cable.cores || 1);
      }
    }
    const head = r.board.gap + r.board.riser + r.along;
    const tree = r.edges.reduce((s, e) => s + e.L, 0), down = r.drops.reduce((s, d) => s + d.L, 0);
    r.conduit = tree;
    r.length = r.system === 'data'
      ? r.drops.reduce((s, d) => s + d.cables * (O.tail_rack + head + d.way + d.L + O.tail_outlet), 0)
      : O.tail_board + head + tree + down + r.points.length * O.tail_device;
    if (r.tight) warnings.push(en ? `${r.id}: the cables fill more than ${O.conduit_fill * 100}% of the conduit: a bigger size, or fewer points per run` : `${r.id}: dây chiếm quá ${O.conduit_fill * 100}% lòng ống: tăng cỡ ống hoặc giảm số điểm mỗi tuyến`);
  }
  for (const b of boards) {
    for (const e of b.ways.edges) {
      if (!e.s || !e.area) continue;
      // two boards on one tray: their cables add up piece by piece where both pass; the fullest piece counts
      e.s.T.area = Math.max(e.s.T.area, e.area);
      e.s.T.cables = Math.max(e.s.T.cables, e.count);
    }
  }
  if (systems.some((s) => boards.filter((b) => b.system === s && runs.some((r) => r.board === b)).length > 1)) warnings.push(en ? 'more than one board feeds a tray system: the fill of a tray counts the cables of each board apart' : 'có hơn một tủ cấp vào một hệ máng: độ lấp đầy tính riêng cho từng tủ');
  for (const T of trays) {
    T.fill = T.area / (T.width * T.height);
    if (T.fill > O.tray_fill) {
      const need = Math.ceil(T.area / O.tray_fill / T.height / 50) * 50;
      warnings.push(en ? `tray ${T.id} ${T.width}x${T.height} is ${Math.round(T.fill * 100)}% full (at most ${O.tray_fill * 100}%): ${need}x${T.height} is needed` : `máng ${T.id} ${T.width}x${T.height} lấp đầy ${Math.round(T.fill * 100)}% (tối đa ${O.tray_fill * 100}%): cần máng ${need}x${T.height}`);
    }
    if (T.level < O.ceiling) warnings.push(en ? `tray ${T.id} at +${T.level} is under the false ceiling (+${O.ceiling})` : `máng ${T.id} đáy +${T.level} thấp hơn trần giả (+${O.ceiling})`);
    if (T.level + T.height + 50 > O.slab) warnings.push(en ? `tray ${T.id}: no room to open its cover under the slab (+${T.level + T.height} against +${O.slab})` : `máng ${T.id}: không đủ khoảng mở nắp dưới sàn (đỉnh máng +${T.level + T.height}, đáy sàn +${O.slab})`);
  }

  // ---- power and data: apart where they run side by side, one over the other where they cross
  const P = nets.power?.segs ?? [], Dn = nets.data?.segs ?? [];
  const close = new Set();
  for (const s of P) {
    for (const o of Dn) {
      const x = crossing(s.a, s.b, o.a, o.b);
      const dz = Math.max(0, Math.max(s.T.level, o.T.level) - Math.min(s.T.level + s.T.height, o.T.level + o.T.height));
      const lap = Math.min(s.T.level + s.T.height, o.T.level + o.T.height) - Math.max(s.T.level, o.T.level);
      if (x && lap > 0) warnings.push(en ? `trays ${s.T.id} and ${o.T.id} cross at the same height near [${x.map(Math.round).join(', ')}]: raise or lower one` : `máng ${s.T.id} và ${o.T.id} giao nhau cùng cao độ tại [${x.map(Math.round).join(', ')}]: phải nâng hoặc hạ một máng`);
      const u = unit(sub(s.b, s.a)), w = unit(sub(o.b, o.a));
      if (Math.abs(dot(u, w)) < 0.996) continue;
      const t = [dot(sub(o.a, s.a), u), dot(sub(o.b, s.a), u)].sort((a, b) => a - b);
      if (Math.min(s.L, t[1]) - Math.max(0, t[0]) < 500) continue;
      const v = sub(o.a, s.a), side = Math.abs(u[0] * v[1] - u[1] * v[0]) - s.T.width / 2 - o.T.width / 2;
      const gap = Math.hypot(Math.max(0, side), dz), k = `${s.T.id}|${o.T.id}`;
      if (gap >= O.separation - 1 || close.has(k)) continue;
      close.add(k);
      warnings.push(en ? `power tray ${s.T.id} and data tray ${o.T.id} run ${Math.round(gap)} mm apart (${O.separation} wanted, or a metal divider)` : `máng điện ${s.T.id} và máng điện nhẹ ${o.T.id} chạy song song cách nhau ${Math.round(gap)} mm (nên ${O.separation}, hoặc có vách ngăn kim loại)`);
    }
  }

  // ---- supports, joints
  for (const T of trays) {
    T.length = 0;
    T.supports = [];
    T.joints = 0;
    for (let i = 1; i < T.path.length; i++) {
      const a = T.path[i - 1], b = T.path[i], L = dist(a, b), u = unit(sub(b, a));
      T.length += L;
      T.joints += Math.max(0, Math.ceil(L / O.piece - 1e-9) - 1);
      for (const t of supportsAlong(L, O.support, O.edge)) T.supports.push({ at: add(a, mul(u, t)), u });
    }
    T.rod = O.slab - T.level + 50;
  }
  const fittings = systems.flatMap((s) => nets[s].fittings.map((f) => ({ ...f, system: s })));
  const atBoard = (e) => boards.some((b) => b.system === e.T.system && dist(b.foot, e.p) < e.T.width / 2 + 20);
  const caps = systems.flatMap((s) => nets[s].open.filter((e) => !atBoard(e)).map((e) => ({ T: e.T, at: e.p })));
  if (runs.length) {
    if (!said('conduit_min')) note(en ? 'Conduit' : 'Ống luồn dây', `PVC D${O.conduit_min}+`, en ? `the size grows until the wires fill at most ${O.conduit_fill * 100}%; it runs at the height of the tray` : `tăng cỡ để dây chiếm tối đa ${O.conduit_fill * 100}% lòng ống; đi ngang ở cao độ máng`);
    if (!options?.waste) note(en ? 'Waste' : 'Hao hụt', en ? `trays, conduit ${O.waste.tray * 100}%, wires and cables ${O.waste.wire * 100}%` : `máng, ống ${O.waste.tray * 100}%, dây và cáp ${O.waste.wire * 100}%`);
    if (!said('tail_board')) note(en ? 'Spare length of a cable' : 'Dây dự phòng đầu cuối', en ? `${m2(O.tail_board / 1000)} m at the board, ${m2(O.tail_rack / 1000)} m at the rack, ${m2(O.tail_device / 1000)}-${m2(O.tail_outlet / 1000)} m at a point` : `${m2(O.tail_board / 1000)} m ở tủ điện, ${m2(O.tail_rack / 1000)} m ở tủ rack, ${m2(O.tail_device / 1000)}-${m2(O.tail_outlet / 1000)} m ở mỗi điểm`);
  }
  return { options: O, trays, boards, runs, fittings, caps, assumed, warnings, lang };
}

// ---------------------------------------------------------------- the bill of quantities

const up = (v) => Math.ceil(v - 1e-9);

/**
 * The bill: [{head, item} | {stt, item, unit, q, waste, pack, order, order_unit, how}]. q: measured (net); order: what
 * to buy, with the waste, in whole bars, coils and boxes.
 */
export function trayQuantities(D) {
  const en = D.lang === 'en', O = D.options;
  const rows = [];
  let n = 0;
  const head = (item) => rows.push({ head: true, item });
  const row = (item, unitName, q, how, { waste = 0, pack = null, packUnit = null } = {}) => {
    if (!(q > 0)) return;
    const net = unitName === 'm' ? Math.round(q * 10) / 10 : Math.round(q);
    rows.push({ stt: ++n, item, unit: unitName, q: net, waste, pack, order: up((net * (1 + waste)) / (pack ?? 1)), order_unit: packUnit ?? unitName, how });
  };
  // a length in metres inside a text: at most two decimals, a comma in Vietnamese
  const m2 = (v) => { const s = String(Math.round(v * 100) / 100); return en ? s : s.replace('.', ','); };
  const pcs = en ? 'pcs' : 'cái', set = en ? 'set' : 'bộ';
  const group = (list, key) => {
    const g = new Map();
    for (const x of list) g.set(key(x), [...(g.get(key(x)) ?? []), x]);
    return [...g];
  };
  const sum = (l, f) => l.reduce((s, x) => s + f(x), 0);
  const ids = (l) => [...new Set(l)].join(', ');
  // ---- trays
  for (const s of ['power', 'data']) {
    const mine = D.trays.filter((t) => t.system === s);
    if (!mine.length) continue;
    head(en ? `${s.toUpperCase()} TRAYS` : `MÁNG CÁP ${SYSTEMS[s].vi.toUpperCase()}`);
    for (const [size, T] of group(mine, (t) => `${t.width}x${t.height}`)) {
      const flat = sum(T, (t) => t.length) / 1000;
      const down = (sum(D.boards.filter((b) => T.includes(b.tray)), (b) => b.riser) + sum(T, (t) => t.steps.reduce((a, b) => a + b, 0))) / 1000;
      const cover = T.every((t) => t.cover), L = flat + down;
      row(en ? `Cable tray ${size}${cover ? ' with cover' : ''}` : `Máng cáp ${size}${cover ? ' có nắp' : ''}`, 'm', L,
        en ? `centre line of ${ids(T.map((t) => t.id))}: ${m2(flat)} m${down ? ` + ${m2(down)} m vertical` : ''}, fittings not deducted` : `tim máng ${ids(T.map((t) => t.id))}: ${m2(flat)} m${down ? ` + máng đứng ${m2(down)} m` : ''}, không trừ phụ kiện`, { waste: O.waste.tray, pack: O.piece / 1000, packUnit: en ? `bars ${m2(O.piece / 1000)} m` : `thanh ${m2(O.piece / 1000)} m` });
      const F = D.fittings.filter((f) => T.includes(f.T));
      const right = F.filter((f) => f.kind === 'elbow' && Math.abs(f.angle - 90) <= 5), other = F.filter((f) => f.kind === 'elbow' && Math.abs(f.angle - 90) > 5);
      row(en ? `Elbow 90° ${size}` : `Co ngang 90° ${size}`, pcs, right.length, en ? 'turns of the trays' : 'chỗ máng rẽ');
      for (const [a, l] of group(other, (f) => f.angle)) row(en ? `Elbow ${a}° ${size}` : `Co ngang ${a}° ${size}`, pcs, l.length, en ? 'turns of the trays' : 'chỗ máng rẽ');
      const arm = (f) => (f.branch && `${f.branch.width}x${f.branch.height}` !== size ? `${size} - ${f.branch.width}x${f.branch.height}` : size);
      for (const [z, l] of group(F.filter((f) => f.kind === 'tee'), arm)) row(en ? `Tee ${z}` : `Tê ${z}`, pcs, l.length, en ? 'branches' : 'chỗ máng nhánh');
      for (const [z, l] of group(F.filter((f) => f.kind === 'cross'), arm)) row(en ? `Cross ${z}` : `Thập ${z}`, pcs, l.length, en ? 'crossings' : 'chỗ hai máng giao nhau');
      for (const [to, l] of group(F.filter((f) => f.kind === 'reducer'), (f) => `${f.to.width}x${f.to.height}`)) row(en ? `Reducer ${size} - ${to}` : `Côn thu ${size} - ${to}`, pcs, l.length, en ? 'change of size' : 'chỗ đổi cỡ máng');
      const vert = D.boards.filter((b) => T.includes(b.tray) && b.riser > 0).length + 2 * sum(T, (t) => t.steps.length);
      row(en ? `Vertical elbow ${size}` : `Co đứng ${size}`, pcs, vert, en ? 'down to the boards, steps in height' : 'xuống tủ, đổi cao độ');
      row(en ? `End cap ${size}` : `Bịt đầu ${size}`, pcs, D.caps.filter((c) => T.includes(c.T)).length, en ? 'free ends' : 'đầu máng tự do');
      const arms = 2 * (right.length + other.length + vert + F.filter((f) => f.kind === 'reducer').length) + 3 * F.filter((f) => f.kind === 'tee').length + 4 * F.filter((f) => f.kind === 'cross').length;
      const joints = sum(T, (t) => t.joints) + arms;
      row(en ? `Joint plates with bolts ${size}` : `Bộ nối máng kèm bu lông ${size}`, set, joints, en ? `between pieces of ${m2(O.piece / 1000)} m (${joints - arms}) and at the fittings (${arms})` : `giữa các thanh ${m2(O.piece / 1000)} m (${joints - arms}) và ở phụ kiện (${arms})`);
      row(en ? 'Earth bonding jumper of tray joints' : 'Dây nối tiếp địa mối nối máng', pcs, joints, en ? 'one per joint' : 'mỗi mối nối 1 dây');
    }
  }
  const S = D.trays.flatMap((t) => t.supports.map(() => t));
  if (S.length) {
    head(en ? 'SUPPORTS OF THE TRAYS' : 'GIÁ ĐỠ MÁNG CÁP');
    for (const [w, l] of group(S, (t) => t.width)) row(en ? `Bracket (C channel) L=${w + 100} for a ${w} tray` : `Thanh đỡ chữ C L=${w + 100} cho máng rộng ${w}`, pcs, l.length, en ? `every ${O.support} mm at most, ${O.edge} mm from ends and fittings` : `cách nhau tối đa ${O.support}, cách đầu máng và phụ kiện ${O.edge}`);
    for (const [L, l] of group(S, (t) => t.rod)) {
      const c = 2 * l.length, per = Math.floor(O.rod_bar / L);
      const bars = per >= 1 ? up(c / per) : up((c * L) / O.rod_bar);
      rows.push({ stt: ++n, item: en ? `Threaded rod ${O.rod}, L=${L}` : `Ty ren ${O.rod}, L=${L}`, unit: 'm', q: Math.round((c * L) / 100) / 10, waste: null, pack: null, order: bars, order_unit: en ? `bars ${m2(O.rod_bar / 1000)} m` : `cây ${m2(O.rod_bar / 1000)} m`, how: en ? `${l.length} supports x 2; ${per >= 1 ? `${per} from a bar` : 'coupled'}` : `${l.length} bộ x 2 ty; ${per >= 1 ? `mỗi cây cắt được ${per}` : 'nối ty'}` });
    }
    row(en ? `Drop-in anchor ${O.rod}` : `Tắc kê đạn ${O.rod}`, pcs, 2 * S.length, en ? '2 per support' : 'mỗi bộ 2 cái');
    row(en ? `Nuts and washers ${O.rod}` : `Ê cu + long đen ${O.rod}`, set, 4 * S.length, en ? '4 per support' : 'mỗi bộ 4 bộ');
  }
  // ---- conduit
  if (D.runs.length) {
    head(en ? 'CONDUIT' : 'ỐNG LUỒN DÂY');
    const kindName = (r) => (r.system === 'data' ? (en ? 'data' : 'điện nhẹ') : r.kind === 'light' || r.kind === 'switch' ? (en ? 'lighting' : 'chiếu sáng') : (en ? 'power' : 'ổ cắm, thiết bị'));
    const pipes = D.runs.flatMap((r) => [...r.edges.map((e) => ({ r, D: e.D, L: e.L, k: 'run' })), ...r.drops.filter((d) => !d.flex && d.L > 1).map((d) => ({ r, D: d.D, L: d.L, k: 'drop' }))]);
    const rigid = group(pipes, (p) => p.D).sort((a, b) => a[0] - b[0]);
    for (const [dn, l] of rigid) {
      for (const [k, part] of group(l, (p) => kindName(p.r))) {
        const run = sum(part.filter((p) => p.k === 'run'), (p) => p.L) / 1000, drop = sum(part.filter((p) => p.k === 'drop'), (p) => p.L) / 1000;
        row(en ? `Rigid PVC conduit D${dn} - ${k}` : `Ống PVC cứng D${dn} - ${k}`, 'm', run + drop, en ? `${m2(run)} m level + ${m2(drop)} m down to the points` : `đi ngang ${m2(run)} m + xuống điểm ${m2(drop)} m`, { waste: O.waste.conduit, pack: O.stick / 1000, packUnit: en ? `bars ${m2(O.stick / 1000)} m` : `cây ${m2(O.stick / 1000)} m` });
      }
    }
    const flex = D.runs.flatMap((r) => r.drops.filter((d) => d.flex));
    for (const [dn, l] of group(flex, (d) => d.D)) row(en ? `Flexible conduit D${dn} to the lights` : `Ống ruột gà D${dn} xuống đèn`, 'm', sum(l, (d) => d.L) / 1000, en ? `${l.length} lights x ${m2(l[0].L / 1000)} m` : `${l.length} đèn x ${m2(l[0].L / 1000)} m`, { waste: O.waste.conduit });
    for (const [dn, l] of rigid) {
      const el = D.runs.flatMap((r) => r.elbows.filter((e) => e.D === dn)).length, dr = l.filter((p) => p.k === 'drop').length;
      row(en ? `Conduit elbow 90° D${dn}` : `Co ống 90° D${dn}`, pcs, el + dr, en ? `${el} turns + ${dr} drops` : `${el} chỗ rẽ + ${dr} chỗ xuống điểm`);
      row(en ? `Conduit coupler D${dn}` : `Khớp nối trơn D${dn}`, pcs, sum(l, (p) => Math.max(0, up(p.L / O.stick) - 1)) + l.filter((p) => p.k === 'run').length, en ? `joints of bars of ${m2(O.stick / 1000)} m and one per piece` : `mối nối cây ${m2(O.stick / 1000)} m và mỗi đoạn 1 cái`);
      row(en ? `Conduit clamp D${dn}` : `Kẹp đỡ ống D${dn}`, pcs, sum(l, (p) => up(p.L / O.clamp)), en ? `every ${O.clamp} mm` : `cách nhau ${O.clamp}`);
    }
    const boxes = sum(D.runs, (r) => r.boxes.length);
    row(en ? 'Junction box with cover' : 'Hộp chia ngả, hộp nối kèm nắp', pcs, boxes, en ? 'at every point and branch' : 'ở mỗi điểm và mỗi chỗ rẽ nhánh');
    row(en ? 'Conduit to tray connector' : 'Đầu nối ống vào máng', set, D.runs.length, en ? 'one per run' : 'mỗi tuyến ống 1 bộ');
    // ---- wires by core and size, sheathed cables by name
    const wires = D.runs.filter((r) => r.cable.cores);
    if (wires.length) {
      head(en ? 'WIRES Cu/PVC' : 'DÂY DẪN Cu/PVC');
      for (const [size, l] of group(wires, (r) => r.cable.size).sort((a, b) => a[0] - b[0])) {
        const cores = [...new Set(l.flatMap((r) => coreNames(r.cable.cores)))];
        for (const c of cores) {
          const use = l.filter((r) => coreNames(r.cable.cores).includes(c));
          row(en ? `Wire 1x${size} mm², ${c === 'E' ? 'earth (green-yellow)' : c === 'N' ? 'neutral N' : `phase ${c}`}` : `Dây 1x${size} mm², ${c === 'E' ? 'tiếp địa E (vàng xanh)' : c === 'N' ? 'trung tính N' : `pha ${c}`}`, 'm', sum(use, (r) => r.length) / 1000,
            en ? `circuits ${ids(use.map((r) => r.id))}` : `mạch ${ids(use.map((r) => r.id))}`, { waste: O.waste.wire, pack: O.coil, packUnit: en ? `coils ${O.coil} m` : `cuộn ${O.coil} m` });
        }
      }
      row(en ? 'Push-in wire connectors (Wago)' : 'Cút nối dây nhanh (Wago)', pcs, sum(wires, (r) => r.boxes.length * r.cable.cores), en ? 'one per core in every box' : 'mỗi hộp, mỗi lõi 1 cái');
      row(en ? 'Cable lugs at the boards' : 'Đầu cốt ở tủ điện', pcs, sum(wires, (r) => r.cable.cores), en ? 'one per core of every circuit' : 'mỗi mạch, mỗi lõi 1 cái');
    }
    const cables = D.runs.filter((r) => !r.cable.cores);
    if (cables.length) {
      head(en ? 'DATA AND OTHER CABLES' : 'CÁP MẠNG, CÁP KHÁC');
      for (const [name, l] of group(cables, (r) => r.cable.text)) {
        const data = l[0].system === 'data', box = /^cat/i.test(name) ? O.box_cat6 : null;
        const count = sum(l, (r) => (data ? sum(r.points, (p) => p.cables) : 1));
        row(en ? `Cable ${name}` : `Cáp ${name}`, 'm', sum(l, (r) => r.length) / 1000, en ? `${count} cables, each from ${data ? 'the rack to its point' : 'the board'}` : `${count} sợi, mỗi sợi từ ${data ? 'tủ rack tới điểm' : 'tủ điện'}`, { waste: O.waste.data, pack: box, packUnit: box ? (en ? `boxes ${box} m` : `thùng ${box} m`) : null });
        if (/^cat/i.test(name)) {
          row(en ? 'Keystone jack RJ45' : 'Nhân mạng RJ45 (keystone)', pcs, count, en ? 'one per cable at the outlet' : 'mỗi sợi 1 cái ở ổ mạng');
          row(en ? 'Patch panel 24 ports' : 'Thanh đấu nối (patch panel) 24 cổng', pcs, up(count / 24), en ? `${count} cables / 24` : `${count} sợi / 24 cổng`);
          row(en ? 'Patch cord at the rack' : 'Dây nhảy ở tủ rack', pcs, count, en ? 'one per port in use' : 'mỗi cổng dùng 1 sợi');
        }
      }
    }
  }
  return { rows };
}

/** The bill as a table for a drawn sheet or a CSV file. */
export function trayTable(Q, lang = 'vi', title = null) {
  const en = lang === 'en';
  const pc = (w) => (w ? `${Math.round(w * 100)}%` : '');
  return {
    title: title ?? (en ? 'QUANTITIES AND WHAT TO ORDER' : 'KHỐI LƯỢNG VÀ SỐ LƯỢNG ĐẶT HÀNG'),
    widths: [10, 82, 12, 20, 15, 16, 24, 88],
    rows: [en ? ['No.', 'ITEM', 'UNIT', 'QUANTITY', 'WASTE', 'ORDER', 'ORDER UNIT', 'MADE UP OF'] : ['STT', 'HẠNG MỤC', 'ĐVT', 'KHỐI LƯỢNG', 'HAO HỤT', 'ĐẶT HÀNG', 'ĐVT ĐẶT HÀNG', 'DIỄN GIẢI'],
      ...Q.rows.map((r) => (r.head ? ['', r.item, '', '', '', '', '', ''] : [r.stt, r.item, r.unit, r.q, pc(r.waste), r.order, r.order_unit, r.how]))],
  };
}

/** The circuits: what each takes, its conduit and its length. */
export function circuitTable(D) {
  const en = D.lang === 'en';
  return {
    title: en ? 'CIRCUITS AND DATA RUNS' : 'BẢNG MẠCH VÀ TUYẾN CÁP',
    widths: [18, 22, 16, 34, 20, 24, 24],
    rows: [en ? ['CIRCUIT', 'BOARD', 'POINTS', 'CABLE', 'CONDUIT', 'ON TRAY (m)', 'CABLE (m)'] : ['MẠCH', 'TỦ', 'SỐ ĐIỂM', 'DÂY, CÁP', 'ỐNG', 'TRÊN MÁNG (m)', 'CHIỀU DÀI (m)'],
      ...D.runs.map((r) => [r.id, r.board.id, r.points.length, `${r.cable.cores ? 'Cu/PVC ' : ''}${r.system === 'data' ? `${r.points.reduce((s, p) => s + p.cables, 0)}x` : ''}${r.cable.text}`,
        [...new Set(r.edges.map((e) => `D${e.D}`))].sort().join(', ') || '-', m1(r.along), m1(r.length)])],
  };
}

/** The bill as a live workbook sheet: quantities, waste and pack sizes in yellow, what to order as formulas. */
export function traySheet(Q, lang = 'vi', { title = null, name = null, by = null } = {}) {
  const en = lang === 'en';
  const head = (v) => ({ v, s: 'head' }), t = (v) => ({ v, s: 'text' });
  const rows = [[{ v: title ?? (en ? 'CABLE TRAYS, CONDUIT AND WIRING - BILL OF QUANTITIES' : 'BẢNG KHỐI LƯỢNG MÁNG CÁP, ỐNG LUỒN, DÂY DẪN'), s: 'title' }],
    [{ v: en ? 'Yellow cells: inputs you may change; ORDER = quantity with waste in whole packs. Preliminary: ' + (by ?? 'an electrical engineer') + ' checks it.' : 'Ô màu vàng: số liệu nhập, sửa được; ĐẶT HÀNG = khối lượng cộng hao hụt, làm tròn lên theo quy cách. Sơ bộ: ' + (by ?? 'kỹ sư điện') + ' kiểm tra trước khi đặt hàng.', s: 'note' }], [],
    (en ? ['No.', 'ITEM', 'UNIT', 'QUANTITY', 'WASTE', 'PACK', 'ORDER', 'ORDER UNIT', 'MADE UP OF'] : ['STT', 'HẠNG MỤC', 'ĐVT', 'KHỐI LƯỢNG', 'HAO HỤT', 'QUY CÁCH', 'ĐẶT HÀNG', 'ĐVT ĐẶT HÀNG', 'DIỄN GIẢI']).map(head)];
  for (const r of Q.rows) {
    const k = rows.length + 1;
    if (r.head) rows.push([{ v: '', s: 'section' }, { v: r.item, s: 'section' }, ...Array.from({ length: 7 }, () => ({ v: '', s: 'section' }))]);
    // the rods are cut from bars: the count comes from the cutting, not from the length
    else if (r.waste === null) rows.push([{ v: r.stt, s: 'int' }, t(r.item), t(r.unit), { v: r.q, s: 'input' }, t(''), t(''), { v: r.order, s: 'inputInt' }, t(r.order_unit), t(r.how)]);
    else rows.push([{ v: r.stt, s: 'int' }, t(r.item), t(r.unit), { v: r.q, s: 'input' }, { v: r.waste, s: 'input' }, { v: r.pack ?? 1, s: 'input' }, { f: `ROUNDUP(ROUND(D${k}*(1+E${k})/F${k},6),0)`, s: 'int' }, t(r.order_unit), t(r.how)]);
  }
  return { name: name ?? (en ? 'Trays and wiring' : 'Máng cáp, dây dẫn'), rows, widths: [6, 46, 8, 13, 10, 10, 11, 16, 70], freeze: 5 };
}

// ---------------------------------------------------------------- the plan

/** The pieces of a-b outside the convex quads (strictly inside is cut away). */
export function outside(a, b, quads) {
  const v = sub(b, a), L = Math.hypot(v[0], v[1]);
  if (L < 1) return [];
  let keep = [[0, 1]];
  for (const q of quads) {
    let t0 = 0, t1 = 1;
    for (let i = 0; i < q.length && t0 < t1; i++) {
      const p = q[i], w = sub(q[(i + 1) % q.length], p);
      // inside: to the left of every side (counter-clockwise), by more than 0.5 mm
      const wl = Math.hypot(w[0], w[1]) || 1;
      const f0 = (w[0] * (a[1] - p[1]) - w[1] * (a[0] - p[0])) / wl - 0.5, f1 = (w[0] * (b[1] - p[1]) - w[1] * (b[0] - p[0])) / wl - 0.5;
      if (f0 <= 0 && f1 <= 0) { t1 = t0; break; }
      if (f0 < 0) t0 = Math.max(t0, f0 / (f0 - f1));
      else if (f1 < 0) t1 = Math.min(t1, f0 / (f0 - f1));
    }
    if (t1 - t0 <= 1e-9) continue;
    keep = keep.flatMap(([x, y]) => [[x, Math.min(y, t0)], [Math.max(x, t1), y]].filter(([s, e]) => (e - s) * L > 1));
  }
  return keep.map(([s, e]) => [add(a, mul(v, s)), add(a, mul(v, e))]);
}

/** The two sides of a tray path as polylines mitred at its turns, and its pieces as quads (counter-clockwise). */
export function outline(T) {
  const P = T.path, w = T.width / 2;
  const N = P.slice(1).map((p, i) => {
    const u = unit(sub(p, P[i]));
    return [-u[1], u[0]];
  });
  const side = (s) => P.map((p, i) => {
    const a = N[Math.max(0, i - 1)], b = N[Math.min(N.length - 1, i)];
    const c = 1 + dot(a, b);
    // a turn back on itself has no mitre
    return c < 0.2 ? add(p, mul(b, s * w)) : add(p, mul(add(a, b), (s * w) / c));
  });
  const left = side(1), right = side(-1);
  return { left, right, quads: N.map((_, i) => [right[i], right[i + 1], left[i + 1], left[i]]) };
}

/**
 * The plan: trays as their two sides at real width (open where they join), supports, conduits by kind with their boxes,
 * labels, legend. symbols: also the points and boards (a plan of its own); on a drawing that has them they are left out.
 */
export function trayPlan(D, { offset = [0, 0], scale = 100, supports = true, symbols = false, legendAt = null, hard = [], limit = null } = {}) {
  const en = D.lang === 'en', sc = scale, h = 2 * sc;
  const at = (p) => add(p, offset);
  const out = [];
  const LAY = (role) => ROLE[role];
  const labels = labelPlacer(h, hard, limit);
  const shapes = D.trays.map((T) => ({ T, ...outline(T) }));
  for (const s of shapes) {
    const others = shapes.filter((o) => o !== s && o.T.system === s.T.system && Math.abs(o.T.level - s.T.level) < Math.min(o.T.height, s.T.height)).flatMap((o) => o.quads);
    const layer = LAY(SYSTEMS[s.T.system].role);
    const draw = (a, b) => outside(a, b, others).forEach(([p, q]) => out.push(lineE(at(p), at(q), layer)));
    for (const l of [s.left, s.right]) for (let i = 1; i < l.length; i++) draw(l[i - 1], l[i]);
    draw(s.left[0], s.right[0]);
    draw(s.left.at(-1), s.right.at(-1));
    for (const q of s.quads) {
      const xs = q.map((p) => p[0] + offset[0]), ys = q.map((p) => p[1] + offset[1]);
      // the box of a slanting piece is mostly empty: only pieces along the axes keep the labels off
      if (Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) <= s.T.width * 1.5) labels.taken.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
    }
    if (supports) {
      for (const x of s.T.supports) {
        const n = mul([-x.u[1], x.u[0]], s.T.width / 2 + 50);
        out.push(lineE(at(add(x.at, n)), at(sub(x.at, n)), LAY('tray_support')));
      }
    }
  }
  const dash = (r) => (r.system === 'data' ? { scale_linetype: true } : undefined);
  for (const r of D.runs) {
    const layer = LAY(KINDS[r.kind].role);
    for (const e of r.edges) {
      // from the side of the tray it leaves, not from its middle
      const seen = dist(e.a, r.tap) < 1 ? outside(e.a, e.b, shapes.find((s) => s.T === r.tray).quads) : [[e.a, e.b]];
      for (const [p, q] of seen) out.push(lineE(at(p), at(q), layer, dash(r)));
      labels.blockSegment(at(e.a), at(e.b));
    }
    // the boxes (and the symbols on them) keep the labels off
    const q = 0.6 * sc, k = symbols ? 1.8 * sc : q;
    for (const b of r.boxes) {
      const p = at(b.at);
      labels.taken.push([p[0] - k, p[1] - k, p[0] + k, p[1] + k]);
    }
    for (const b of r.boxes) {
      const c = at(b.at);
      // a device drawn with its symbol says where its box is
      if (!symbols || !b.dev) out.push(polyE([[c[0] - q, c[1] - q], [c[0] + q, c[1] - q], [c[0] + q, c[1] + q], [c[0] - q, c[1] + q]], true, layer));
    }
    if (symbols) {
      const K = KINDS[r.kind];
      for (const p of r.points) out.push(K.block ? sym(K.block, at(p.at), { scale: sc, layer, rotation: p.rot ?? 0 }) : { type: 'circle', center: at(p.at).map(r2), radius: 1.1 * sc, layer });
    }
  }
  if (symbols) for (const b of D.boards) out.push(sym(b.system === 'data' ? 'MCP_E_TM' : 'MCP_E_TD', at(b.at), { scale: sc, layer: LAY('elec_equipment'), rotation: b.rot ?? 0 }));
  if (symbols) {
    for (const b of D.boards) {
      const p = at(b.at);
      labels.taken.push([p[0] - 2 * sc, p[1] - 3.4 * sc, p[0] + 2 * sc, p[1] + 3.4 * sc]);
    }
  }
  // ---- labels: the trays along their longest piece, the runs beside their first pieces, the boards
  const text = LAY('elec_text');
  // from the middle outwards, in steps small enough to find a gap between two walls hardly wider than the text
  const along = Array.from({ length: 61 }, (_, i) => 0.5 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.01);
  for (const s of shapes) {
    const T = s.T;
    const [a, b] = T.path.slice(1).map((p, i) => [T.path[i], p]).sort((x, y) => dist(...y) - dist(...x))[0];
    let u = unit(sub(b, a));
    if (u[0] < -1e-6 || (Math.abs(u[0]) <= 1e-6 && u[1] < 0)) u = mul(u, -1);
    const rot = r2((Math.atan2(u[1], u[0]) * 180) / Math.PI), n = [-u[1], u[0]];
    const t = en ? `${T.system.toUpperCase()} TRAY ${T.width}x${T.height}, BOTTOM +${T.level}` : `MÁNG CÁP ${SYSTEMS[T.system].vi.toUpperCase()} ${T.width}x${T.height}, ĐÁY +${T.level}`;
    const cands = [1, -1].flatMap((k) => along.flatMap((f) => [2, 4.5].map((g) => [add(at(add(a, mul(sub(b, a), f))), mul(n, k * (T.width / 2 + g * sc))), 'middle_center', rot])));
    // no room for the whole text: over a line, else its size and level only, before lying on another text
    const short = `${T.width}x${T.height} +${T.level}`;
    const whole = labels.place(t, cands, { clear: true }), brief = whole ? null : labels.place(short, cands, { clear: true });
    const pl = whole ?? brief ?? labels.place(t, cands);
    out.push(textE(brief ? short : t, pl.p, h, text, pl.align, rot));
  }
  for (const r of D.runs) {
    const e = r.edges.slice().sort((x, y) => y.cables - x.cables || y.L - x.L)[0];
    if (!e) continue;
    const t = r.system === 'data' ? `${r.id}: ${e.cables}x${r.cable.text} D${e.D}` : `${r.id}: ${r.cable.text} D${e.D}`;
    const list = [e, ...r.edges.filter((x) => x !== e).sort((x, y) => y.L - x.L).slice(0, 3)];
    const cands = list.flatMap((x) => [0.5, 0.25, 0.75].flatMap((f) => {
      const p = at(add(x.a, mul(sub(x.b, x.a), f)));
      return Math.abs(x.b[0] - x.a[0]) >= Math.abs(x.b[1] - x.a[1]) ? [[add(p, [0, 1.6 * sc]), 'middle_center'], [add(p, [0, -1.6 * sc]), 'middle_center']] : [[add(p, [0.8 * sc, 0]), 'middle_left'], [add(p, [-0.8 * sc, 0]), 'middle_right']];
    }));
    const c = at(mul(add(e.a, e.b), 0.5));
    const pl = labels.place(t, cands, { clear: true }) ?? labels.near([t, r.id], c, 24 * sc, 3 * sc);
    out.push(textE(pl.t ?? t, pl.p, h * 0.9, text, pl.align));
    if (pl.far) out.push(lineE(c, pl.p, text));
  }
  for (const b of D.boards) {
    const pl = labels.near(b.id, at(b.at), 16 * sc, 3 * sc);
    out.push(textE(b.id, pl.p, h, text, pl.align));
    if (pl.far) out.push(lineE(at(b.at), pl.p, text));
  }
  let bottom = null;
  if (legendAt) {
    const both = (role) => (p) => [0.9, -0.9].map((k) => lineE([p[0] - 5 * sc, p[1] + k * sc], [p[0] + 5 * sc, p[1] + k * sc], LAY(role)));
    const kinds = new Set(D.runs.map((r) => KINDS[r.kind].role));
    const rows = [
      ...['power', 'data'].filter((s) => D.trays.some((t) => t.system === s)).map((s) => ({ draw: both(SYSTEMS[s].role), text: en ? `${s === 'data' ? 'Data' : 'Power'} cable tray, at its real width` : `Máng cáp ${SYSTEMS[s].vi}, vẽ đúng bề rộng` })),
      ...(supports ? [{ draw: (p) => [lineE([p[0], p[1] - 1.5 * sc], [p[0], p[1] + 1.5 * sc], LAY('tray_support'))], text: en ? `Support, 2 rods ${D.options.rod}` : `Giá đỡ máng, 2 ty ren ${D.options.rod}` }] : []),
      ...(kinds.has('light_wire') ? [{ line: LAY('light_wire'), text: en ? 'Lighting conduit' : 'Ống luồn dây chiếu sáng' }] : []),
      ...(kinds.has('power_wire') ? [{ line: LAY('power_wire'), text: en ? 'Power conduit' : 'Ống luồn dây ổ cắm, thiết bị' }] : []),
      ...(kinds.has('comm') ? [{ line: LAY('comm'), extra: { scale_linetype: true }, text: en ? 'Data conduit' : 'Ống luồn cáp mạng, điện nhẹ' }] : []),
      ...(D.runs.length ? [{ draw: (p) => [polyE([[p[0] - 0.6 * sc, p[1] - 0.6 * sc], [p[0] + 0.6 * sc, p[1] - 0.6 * sc], [p[0] + 0.6 * sc, p[1] + 0.6 * sc], [p[0] - 0.6 * sc, p[1] + 0.6 * sc]], true, text)], text: en ? 'Junction box' : 'Hộp chia ngả, hộp nối' }] : []),
    ];
    if (symbols) {
      const used = [...new Set(D.runs.map((r) => r.kind))];
      const what = {
        light: ['Đèn', 'Light'], switch: ['Công tắc', 'Switch'], socket: ['Ổ cắm', 'Socket'], ac: ['Điều hòa', 'Air conditioner'], equipment: ['Thiết bị cấp điện riêng', 'Equipment on its own circuit'],
        data: ['Ổ mạng', 'Data outlet'], tv: ['Ổ truyền hình', 'TV outlet'],
      };
      for (const k of used) rows.push({ draw: (p) => [KINDS[k].block ? sym(KINDS[k].block, p, { scale: sc, layer: LAY(KINDS[k].role) }) : { type: 'circle', center: p.map(r2), radius: 1.1 * sc, layer: LAY(KINDS[k].role) }], text: what[k][en ? 1 : 0] });
      for (const s of new Set(D.boards.map((b) => b.system))) rows.push({ draw: (p) => [sym(s === 'data' ? 'MCP_E_TM' : 'MCP_E_TD', p, { scale: sc, layer: LAY('elec_equipment') })], text: s === 'data' ? (en ? 'Data rack' : 'Tủ mạng (rack)') : (en ? 'Distribution board' : 'Tủ điện') });
    }
    const lg = legend(en ? 'LEGEND' : 'KÝ HIỆU MÁNG CÁP, ỐNG LUỒN', rows, legendAt, sc, text, text);
    out.push(...lg.entities);
    bottom = lg.bottom;
  }
  return { entities: maskTexts(out), legendBottom: bottom };
}

/** Turns the symbols of the points and boards beside a wall into the room; walls [{a, b, t}] (centre lines, thickness). */
export function turnFromWalls(D, walls, reach = 450) {
  for (const p of [...D.runs.flatMap((r) => r.points), ...D.boards]) {
    if (p.rot !== undefined) continue;
    const f = walls.map((w) => ({ w, ...foot(p.at, w.a, w.b) })).filter((x) => x.d <= x.w.t / 2 + reach).sort((x, y) => x.d - x.w.t / 2 - (y.d - y.w.t / 2))[0];
    if (!f) continue;
    const v = f.d > 1 ? sub(p.at, f.q) : null;
    if (v) p.rot = Math.round((Math.atan2(v[1], v[0]) * 180) / Math.PI);
  }
}

/** General notes of the plan. */
export function trayNotes(D) {
  const O = D.options;
  return D.lang === 'en' ? [
    `Heights from the finished floor: false ceiling +${O.ceiling}, slab soffit +${O.slab}; the levels of the trays are written on them.`,
    `Supports at most ${O.support} mm apart and ${O.edge} mm from every end, elbow and tee: a C channel on two ${O.rod} rods.`,
    `Data trays and conduits ${O.separation} mm from power, or a metal divider; they cross at right angles, one over the other.`,
    `Every tray joint is bonded; the trays are earthed at the board.`,
    'Positions are co-ordinated with beams, ducts, sprinklers and the ceiling before fixing.',
  ] : [
    `Cao độ tính từ mặt sàn hoàn thiện: trần giả +${O.ceiling}, đáy sàn trên +${O.slab}; cao độ đáy máng ghi trên từng máng.`,
    `Giá đỡ máng cách nhau tối đa ${O.support}mm, cách đầu máng, co, tê ${O.edge}mm: thanh chữ C treo trên 2 ty ren ${O.rod}.`,
    `Máng và ống điện nhẹ cách máng, ống điện ${O.separation}mm hoặc có vách ngăn kim loại; giao nhau vuông góc, khác cao độ.`,
    'Các mối nối máng có dây nối tiếp địa; máng được nối đất tại tủ điện.',
    'Vị trí máng phối hợp với dầm, ống gió, chữa cháy và trần trước khi lắp đặt.',
  ];
}
