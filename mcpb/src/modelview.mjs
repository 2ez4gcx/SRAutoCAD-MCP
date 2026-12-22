// What a SketchUp MCP file holds beside its pieces (plan_symbols building / ceiling, elevation_symbols): the walls,
// columns, doors, glass and stairs cut at the height of the plan, the outlines and heights of the ceiling, the floor
// line and title of an elevation, the list of the doors. Pure geometry: returns draw_entities specs. The lines are kept
// with their view as short rows, so an update draws again only those the model changed (linesUpdate).
import { createHash } from 'node:crypto';
import { cadName, placer } from './plansymbols.mjs';
import { ROLE, TEXT_STYLE, textWidth, viewTitle } from './standards.mjs';

export const PARTS = ['pieces', 'building', 'ceiling', 'heights'];
const KNOWN = new Set(['unit', 'model', 'view', 'cut_height', 'how_to', 'symbols', 'instances', 'hidden_pieces', 'building', 'ceiling', 'unnamed', 'origin', 'skipped', 'holders', 'notes', 'files', 'version', 'generator']);

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const pt = (p) => Array.isArray(p) && num(p[0]) && num(p[1]);
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 10);

/** What the file is: 'elevation' (seen from the side), 'ceiling' (a reflected ceiling plan) or 'plan'. */
export const fileKind = (d) => (d?.view && typeof d.view === 'object' ? 'elevation' : d?.ceiling && typeof d.ceiling === 'object' ? 'ceiling' : 'plan');

/** The parts of the file nothing here reads: named in the result, never left out in silence. */
export const unknownParts = (d) => Object.entries(d ?? {}).filter(([k, v]) => !KNOWN.has(k) && v && typeof v === 'object' && (Array.isArray(v) ? v.length : Object.keys(v).length)).map(([k]) => k);

/** The letter of the wall an elevation looks at, as in draw_interior_elevation: A up the plan (+Y), B right, C down, D left. */
export function lookName(look) {
  if (!num(look)) return null;
  const a = ((look % 360) + 360) % 360;
  return { 0: 'B', 90: 'A', 180: 'D', 270: 'C' }[Math.round(a * 100) / 100] ?? `${r1(a)}°`;
}

/** A height above the floor in mm, as SketchUp MCP writes it: +2700. */
const level = (mm) => (Math.abs(mm) < 0.5 ? '±0' : `${mm > 0 ? '+' : '-'}${Math.round(Math.abs(mm))}`);

const inLoop = (p, l) => {
  let c = false;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) if ((l[i][1] > p[1]) !== (l[j][1] > p[1]) && p[0] < ((l[j][0] - l[i][0]) * (p[1] - l[i][1])) / (l[j][1] - l[i][1]) + l[i][0]) c = !c;
  return c;
};
const area = (l) => Math.abs(l.reduce((s, p, i) => { const q = l[(i + 1) % l.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;

/** Closed outlines as regions, each an outline with its holes: [[outer, hole, ...], ...] (a wall round a room has the room as a hole). */
export function regionsOf(loops) {
  const list = loops.map((l) => ({ l, a: area(l) })).filter((x) => x.a > 1).sort((p, q) => q.a - p.a);
  const holds = (o, x) => o.a > x.a && x.l.filter((p) => inLoop(p, o.l)).length * 2 > x.l.length;
  for (const x of list) x.up = list.filter((o) => o !== x && holds(o, x));
  const outer = list.filter((x) => x.up.length % 2 === 0);
  for (const o of outer) o.holes = [];
  for (const x of list) if (x.up.length % 2) x.up.filter((o) => o.up.length === x.up.length - 1).sort((p, q) => p.a - q.a)[0]?.holes.push(x.l);
  return outer.map((o) => [o.l, ...o.holes]);
}

const boxOf = (pts) => pts.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
/** The extents of polylines and texts, or null. */
export function linesBox(specs) {
  const b = boxOf(specs.flatMap((e) => e.points ?? (e.at ? [e.at] : [])));
  return Number.isFinite(b[0]) ? b : null;
}
export const joinBox = (a, b) => (!a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);

/** The place of a door inside a wall drawn whole there, as a hole of its hatch; null where the wall stops at the door. */
function gapIn(region, o, put, rotation) {
  const solid = (p) => region.filter((l) => inLoop(p, l)).length % 2 === 1, c = put(o.at), a = (((o.rotation ?? 0) + rotation) * Math.PI) / 180;
  if (!solid(c)) return null;
  const at = (x, y) => [r1(c[0] + x * Math.cos(a) - y * Math.sin(a)), r1(c[1] + x * Math.sin(a) + y * Math.cos(a))];
  for (const k of [0.98, 0.9, 0.8, 0.6, 0.4]) {
    const x = o.width / 2, y = ((o.thickness ?? 100) / 2) * k, r = [at(-x, -y), at(x, -y), at(x, y), at(-x, y)];
    if (r.every(solid)) return r;
  }
  return null;
}

/**
 * The lines of the file, placed as its pieces are (offset, rotation, layers: see planSymbolBlocks).
 * scale: of the plot (the texts and the hatch); hatch: false leaves the cut walls and columns open.
 * A door in a wall the model does not cut there leaves a gap in the hatch (uncut: how many such doors).
 * Returns {building [specs], hatches [specs], ceiling [specs], levels [{text, at, room}], doors [{kind, at, rotation,
 * width, height, leaf?, name?}], counts {wall: n, ...}, dropped, unread}.
 */
export function modelLines(data, { offset, rotation, layers = {}, scale = 50, hatch = true, lang = 'vi' } = {}) {
  // whole tenths of a mm: a line read back from the drawing is the same line
  const at = placer({ offset, rotation }), put = (p) => at(p).map(r1), layerOf = (l, d) => cadName(layers[l] ?? l ?? d, d);
  let dropped = 0;
  const lines = (list, d) => (Array.isArray(list) ? list : []).flatMap((e) => {
    const points = (Array.isArray(e?.points) ? e.points : []).filter(pt).map(put).filter((p, i, l) => !i || p[0] !== l[i - 1][0] || p[1] !== l[i - 1][1]);
    if (points.length < 2 || (e.type && !['polyline', 'lwpolyline', 'line'].includes(e.type))) { dropped++; return []; }
    return [{ kind: e.kind ?? null, spec: { type: 'polyline', points, closed: !!e.closed && points.length > 2, layer: layerOf(e.layer, d) } }];
  });
  const openings = (Array.isArray(data.building?.openings) ? data.building.openings : []).filter((o) => pt(o?.at) && num(o.width) && num(o.height));
  const b = lines(data.building?.entities, ROLE.wall), c = lines(data.ceiling?.entities, ROLE.ceiling);
  const counts = {};
  for (const e of b) counts[e.kind ?? 'other'] = (counts[e.kind ?? 'other'] ?? 0) + 1;
  const hatches = [], gaps = new Set();
  if (hatch) {
    for (const [kind, layer, how] of [['wall', 'A-WALL-PATT', { pattern: 'ANSI31', scale: r2(0.6 * scale) }], ['column', 'S-COLS-PATT', { pattern: 'SOLID', scale: 1 }]]) {
      for (const boundaries of regionsOf(b.filter((e) => e.kind === kind && e.spec.closed).map((e) => e.spec.points))) {
        const holes = kind === 'wall' ? openings.flatMap((o) => { const g = gapIn(boundaries, o, at, rotation ?? 0); if (g) gaps.add(o); return g ? [g] : []; }) : [];
        hatches.push({ type: 'hatch', boundaries: [...boundaries, ...holes], ...how, layer: layerOf(layer) });
      }
    }
  }
  const slab = lang === 'en' ? ' (SLAB)' : ' (SÀN)';
  const levels = (Array.isArray(data.ceiling?.levels) ? data.ceiling.levels : []).filter((l) => num(l?.height) && pt(l.at)).map((l) => ({
    text: `${level(l.height)}${num(l.height_max) ? `~${level(l.height_max)}` : ''}${l.slab ? slab : ''}`, at: put(l.at), room: num(l.room) ? l.room : 0, layer: layerOf(data.ceiling.level_layer, ROLE.symbol),
  }));
  const doors = openings.map((o) => ({
    kind: o.kind ?? 'door', at: put(o.at), rotation: r1((num(o.rotation) ? o.rotation : 0) + (rotation ?? 0)), width: o.width, height: o.height, ...(num(o.thickness) ? { thickness: o.thickness } : {}),
    ...(num(o.leaf) ? { leaf: o.leaf } : {}), ...(num(o.sill) ? { sill: o.sill } : {}), ...(o.name ? { name: String(o.name).slice(0, 80) } : {}),
  }));
  return { building: b.map((e) => e.spec), hatches, ceiling: c.map((e) => e.spec), levels, doors, counts, dropped, uncut: gaps.size, unread: num(data.building?.unread) ? data.building.unread : 0 };
}

/** Whether a segment runs into a box. */
function crosses([p, q], b) {
  let t0 = 0, t1 = 1;
  for (const i of [0, 1]) {
    const d = q[i] - p[i];
    if (Math.abs(d) < 1e-9) { if (p[i] <= b[i] || p[i] >= b[i + 2]) return false; continue; }
    const u = (b[i] - p[i]) / d, v = (b[i + 2] - p[i]) / d;
    t0 = Math.max(t0, Math.min(u, v));
    t1 = Math.min(t1, Math.max(u, v));
  }
  return t0 < t1;
}

/**
 * The heights of the ceiling as texts, each in the free space the file gives round its place (room: a radius), clear of
 * the texts already there (hard: boxes) and of the lines round it (lines: point lists). A height with no room is left
 * out and named. before: the rows kept with the view: a height that still fits stays where it was written.
 * Returns {entities, left_out}.
 */
export function heightTexts(levels, scale, { hard = [], lines = [], before = [] } = {}) {
  const taken = [...hard], entities = [], left = [];
  const segs = lines.flatMap((l) => l.slice(1).map((p, i) => [l[i], p]));
  for (const l of levels) {
    let done = false;
    const was = before.find((r) => r[0] === 'T' && r[1] === l.text && Math.hypot(r[3] - l.at[0], r[4] - l.at[1]) <= l.room);
    for (const k of [2.5, 1.8]) {
      const h = k * scale, w = textWidth(l.text, h), spare = [Math.max(0, l.room - w / 2), Math.max(0, l.room - h)];
      if (w / 2 > l.room) continue;
      const spots = [[0, 0], [0, 1], [0, -1], [1, 0], [-1, 0], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]].map(([x, y]) => [r1(l.at[0] + x * spare[0] * 0.7), r1(l.at[1] + y * spare[1] * 0.7)]);
      for (const at of [...(was ? [[was[3], was[4]]] : []), ...spots]) {
        const b = [at[0] - w / 2, at[1] - h / 2, at[0] + w / 2, at[1] + h / 2], stays = was && at[0] === was[3] && at[1] === was[4];
        if ((!stays && taken.some((t) => t[0] < b[2] && t[2] > b[0] && t[1] < b[3] && t[3] > b[1])) || segs.some((s) => crosses(s, b))) continue;
        taken.push(b);
        entities.push({ type: 'text', text: l.text, at, height: r2(h), align: 'middle_center', layer: l.layer, style: TEXT_STYLE });
        done = true;
        break;
      }
      if (done) break;
    }
    if (!done) left.push({ height: l.text, at: l.at.map(Math.round) });
  }
  return { entities, left_out: left };
}

/** The title under a view and, for an elevation, its floor line. box: the extents of what is drawn; floor: its level on the drawing. */
export function frameOf({ kind, box, floor = 0, title, scale, lang }) {
  const out = [];
  if (kind === 'elevation') out.push({ type: 'polyline', points: [[r1(box[0] - 10 * scale), r1(floor)], [r1(box[2] + 10 * scale), r1(floor)]], closed: false, layer: ROLE.elevation_outline });
  if (title) {
    const y = Math.min(box[1], kind === 'elevation' ? floor : Infinity) - 14 * scale;
    out.push(...viewTitle(title, (box[0] + box[2]) / 2, y, scale, ROLE.text, lang).map((e) => (e.type === 'line' ? { type: 'polyline', points: [e.from.map(r1), e.to.map(r1)], closed: false, layer: e.layer } : e)));
  }
  return out;
}

// ---------------------------------------------------------------- the model changed: only the lines that changed

const shape = (points, closed, n) => sha(`${closed ? 1 : 0}|${n}|${points.slice(0, 500).map((p) => `${r1(p[0])},${r1(p[1])}`).join(' ')}`);
/** A spec as the row kept with its view: ['P', shape, layer] | ['T', text, layer, x, y] | ['H', shape, layer, x0, y0, x1, y1]. */
export function lineRow(e) {
  if (e.type === 'text') return ['T', e.text, e.layer, r1(e.at[0]), r1(e.at[1])];
  if (e.type === 'hatch') return ['H', sha(e.boundaries.map((l) => shape(l, true, l.length)).join('|') + `|${e.pattern}|${e.scale}`), e.layer, ...boxOf(e.boundaries.flat()).map(r1)];
  return ['P', shape(e.points, e.closed, e.points.length), e.layer];
}
const idOf = (r) => r.map((v) => (num(v) ? Math.round(v) : String(v))).join('|').toUpperCase();

/** The live entities of a view, to be claimed by the rows: a polyline by its shape, a hatch by its extents, a text by what it says (the nearest one). */
function claims(live) {
  const polys = new Map(), rest = { T: [], H: [] }, left = new Set(live);
  for (const e of live) {
    const t = String(e.type).toUpperCase();
    if (/POLYLINE$/.test(t) && Array.isArray(e.points)) {
      const k = shape(e.points, e.closed, e.vertices ?? e.points.length);
      polys.set(k, [...(polys.get(k) ?? []), e]);
    } else if (t === 'TEXT') rest.T.push(e);
    else if (t === 'HATCH') rest.H.push(e);
  }
  const box = (e) => (e.bounds ? [...e.bounds.min.slice(0, 2), ...e.bounds.max.slice(0, 2)] : Array.isArray(e.boundaries) ? boxOf(e.boundaries.flat()) : null);
  const claim = (row) => {
    let e = null;
    if (row[0] === 'P') e = polys.get(row[1])?.shift() ?? null;
    else if (row[0] === 'T') {
      const d = (x) => Math.hypot(x.at[0] - row[3], x.at[1] - row[4]);
      for (const x of rest.T) if (left.has(x) && x.text === row[1] && (!e || d(x) < d(e))) e = x;
    } else e = rest.H.find((x) => left.has(x) && box(x)?.every((v, k) => Math.abs(v - row[3 + k]) < 2)) ?? null;
    if (e) left.delete(e);
    return e;
  };
  return { claim, left };
}

/**
 * What to do so that the lines of a view follow the model again. before: the rows kept with the view; live: what the
 * view holds in the drawing now (no inserts; with points, text, bounds); now: the specs of the model as it is.
 * hand 'keep': a line the model did not change stays as it is in the drawing, also when it was changed or erased there;
 * 'discard': the drawing becomes the model again. Returns {draw [specs], erase [handles], changes {same, added,
 * removed}, edited (lines of the model changed or erased by hand and left so), missing (lines to take away that were
 * changed by hand: they stay)}.
 */
export function linesUpdate({ before = [], live = [], now = [], hand = 'keep' }) {
  const { claim, left: free } = claims(live), left = new Map();
  for (const r of before) left.set(idOf(r), [...(left.get(idOf(r)) ?? []), r]);
  const same = [], added = [];
  for (const spec of now) {
    const row = lineRow(spec), l = left.get(idOf(row));
    if (l?.length) { l.pop(); same.push([spec, row]); } else added.push([spec, row]);
  }
  const removed = [...left.values()].flat();
  const draw = [], erase = [];
  let edited = 0, missing = 0;
  for (const [spec, row] of same) if (!claim(row)) { if (hand === 'discard') draw.push(spec); else edited++; }
  for (const row of removed) { const e = claim(row); if (e) erase.push(e.handle); else missing++; }
  for (const [spec, row] of added) if (!claim(row)) draw.push(spec);
  if (hand === 'discard') { erase.push(...[...free].map((e) => e.handle)); missing = 0; }
  return { draw, erase, changes: { same: same.length, added: added.length, removed: removed.length }, edited, missing };
}

// ---------------------------------------------------------------- the doors of the model as types of a schedule

/**
 * The doors of the SketchUp files drawn in the drawing, by set (views: as parseViews gives them). A ceiling plan repeats the
 * doors of its plan: it counts only where no plan was drawn; a door two sets have at one place counts once.
 */
export function doorSets(views) {
  const all = views.filter((v) => v.tool === 'insert_plan_symbols' && v.entities > 0 && Array.isArray(v.extra?.doors) && v.extra.doors.length);
  const plans = all.filter((v) => (v.extra.kind ?? 'plan') === 'plan'), seen = [];
  return (plans.length ? plans : all).map((v) => ({
    id: v.id, name: v.args?.name ?? '', scale: v.args?.scale ?? 50,
    doors: v.extra.doors.filter((d) => {
      if (seen.some((s) => Math.hypot(s.at[0] - d.at[0], s.at[1] - d.at[1]) < 50 && Math.abs(s.width - d.width) < 50)) return false;
      seen.push(d);
      return true;
    }),
  })).filter((s) => s.doors.length);
}

const TAG = /^\s*([A-ZĐ]{1,3}\s*-?\s*\d{1,3}[a-z]?)(?![\p{L}\d])/u;
/**
 * The doors and windows of a model as the types of a door schedule. sets: [{name (floor), doors [as modelLines gives them]}].
 * Doors within tol mm of each other in width and height are one type; a tag in the name of a door ("DR-01 Cửa gỗ") is
 * kept, the others are numbered D1, D2 ... (S1 ... windows). How a door opens is not in the model: assumed from its
 * width and its leaf. Returns {types, assumed, pieces [{code, insert {at, bounds}}] (for the tags on the plan)}.
 */
export function modelDoorTypes(sets, { tol = 10 } = {}) {
  const types = [], pieces = [];
  for (const s of sets) {
    for (const o of s.doors ?? []) {
      if (!['door', 'window'].includes(o.kind)) continue;
      const own = TAG.exec(String(o.name ?? ''))?.[1].replace(/\s+/g, '') ?? null;
      const type = o.kind === 'window' ? 'window' : o.width > 1100 && !(o.leaf >= 0.7 * o.width) ? 'double_door' : 'door';
      let t = types.find((x) => x.type === type && x.own === own && Math.abs(x.w - o.width) <= tol && Math.abs(x.h - o.height) <= tol);
      if (!t) types.push(t = { own, type, w: Math.round(o.width), h: Math.round(o.height), sill: Math.round(o.sill ?? (type === 'window' ? 900 : 0)), noSill: type === 'window' && !num(o.sill), count: 0, floors: new Map(), uses: new Set([null]) });
      t.count++;
      t.floors.set(s.name ?? '', (t.floors.get(s.name ?? '') ?? 0) + 1);
      const a = ((o.rotation ?? 0) * Math.PI) / 180, e = [Math.abs(Math.cos(a)), Math.abs(Math.sin(a))], th = o.thickness ?? 100;
      const hx = (e[0] * o.width + e[1] * th) / 2, hy = (e[1] * o.width + e[0] * th) / 2;
      pieces.push({ t, insert: { at: o.at, bounds: { min: [o.at[0] - hx, o.at[1] - hy], max: [o.at[0] + hx, o.at[1] + hy] } } });
    }
  }
  types.sort((a, b) => (a.type === 'window') - (b.type === 'window') || b.count - a.count || b.w - a.w || b.h - a.h);
  const used = new Set(types.map((t) => t.own).filter(Boolean)), n = { D: 0, S: 0 };
  for (const t of types) {
    const k = t.type === 'window' ? 'S' : 'D';
    if (t.own) t.tag = t.own; else do t.tag = `${k}${++n[k]}`; while (used.has(t.tag));
  }
  const assumed = types.flatMap((t) => [
    ...(t.type === 'window' ? [] : [{ item: `${t.tag} (${t.w}x${t.h}) opens`, value: t.type === 'double_door' ? 'two leaves' : 'one leaf' }]),
    ...(t.noSill ? [{ item: `${t.tag} sill`, value: t.sill }] : []),
  ]);
  return { types, assumed, pieces: pieces.map((p) => ({ code: p.t.tag, insert: p.insert })) };
}
