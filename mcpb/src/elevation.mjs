// Elevations and sections derived from the same plan description as draw_plan (walls, openings, columns, grids, rooms)
// plus heights and roofs, so plan, elevations and sections always agree. Pure geometry (mm, levels relative to the
// finished floor ±0.000): returns draw_entities specs for the bridge.
//   - view space: the viewer looks along v; u = horizontal position (to the viewer's right), w = depth (away from viewer)
//   - visibility: the nearest wall/column face wins along u; roofs, columns and facade pieces hide what is behind them
//     (line segments are clipped against the convex silhouettes of every nearer element)
import { buildWalls, defaultThickness, findSegment, gridList, num, openingSpan, PlanError, pt, rectAround, segRect, stairWells, straightFlights, uStairGeom, wallRoles } from './plan.mjs';
import { dimStyleName, getDrawingLanguage, ROLE, TEXT_STYLE, viewTitle } from './standards.mjs';
import { roofTopAt } from './roofs.mjs';
import { sym, tagSym } from './symbols.mjs';

const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const len = (a) => Math.hypot(a[0], a[1]);
const unit = (a) => { const l = len(a); return l < 1e-9 ? [0, 0] : [a[0] / l, a[1] / l]; };
const left = (d) => [-d[1], d[0]];
const r3 = (v) => Math.round(v * 1000) / 1000;
const P = (p) => [r3(p[0]), r3(p[1])];
const dist = (a, b) => len(sub(a, b));
const DEG = Math.PI / 180;

export const HEIGHT_DEFAULTS = { ground: -450, floor: 0, top: 3600, door_head: 2400, window_sill: 900, window_head: 2400, slab: 100 };
export const FOUNDATION_DEFAULTS = { depth: 1500, width: 900, height: 350, lean: 100 };
export const SIDES = { bottom: [0, 1], top: [0, -1], left: [1, 0], right: [-1, 0] };

const L = {
  outline: ROLE.elevation_outline, line: ROLE.elevation, cut: ROLE.section, cutHatch: ROLE.section_hatch,
  dims: ROLE.dims, symbol: ROLE.symbol, text: ROLE.text, grid: ROLE.grid, gridTag: ROLE.grid_tag, glass: ROLE.window,
  ceiling: ROLE.ceiling, note: ROLE.note,
};

// ---------------------------------------------------------------- building model

function heightsOf(spec) {
  const src = spec.heights || {};
  const h = { ...HEIGHT_DEFAULTS };
  for (const k of Object.keys(HEIGHT_DEFAULTS)) if (src[k] !== undefined) h[k] = num(src[k], `heights.${k}`);
  h.foundation = { ...FOUNDATION_DEFAULTS };
  for (const k of Object.keys(FOUNDATION_DEFAULTS)) if (src.foundation?.[k] !== undefined) h.foundation[k] = num(src.foundation[k], `heights.foundation.${k}`, { min: 0 });
  h.walls_to_roof = src.walls_to_roof ?? 'end'; // 'end': gable-end walls rise to the roof; 'all': every wall across the ridge (tường thu hồi)
  if (h.top <= h.floor) throw new PlanError('heights.top must be above heights.floor');
  return h;
}

export function buildModel(spec) {
  const walls = buildWalls(spec);
  if (!walls.length) throw new PlanError('the plan has no walls: elevations and sections need the walls of the plan');
  const H = heightsOf(spec);
  for (const w of walls) {
    const hgt = spec.walls?.[w.index]?.height;
    if (hgt !== undefined && hgt !== null) w.height = num(hgt, `walls[${w.index}].height`, { positive: true });
  }
  const openings = (spec.openings || []).map((o, i) => {
    const name = `openings[${i}]`;
    const { s } = findSegment(walls, o, name);
    const span = openingSpan(s, o, name);
    const type = o.type ?? 'door';
    const isWin = type === 'window';
    const sill = num(o.sill ?? (isWin ? H.window_sill : H.floor), `${name}.sill`);
    const head = num(o.head ?? (isWin ? H.window_head : H.door_head), `${name}.head`);
    if (head <= sill) throw new PlanError(`${name}${o.tag ? ` (${o.tag})` : ''}: its head ${head} must be above its sill ${sill} (sill/head of the opening, else heights.window_sill / window_head / door_head)`);
    return { s, span, type, sill, head, tag: o.tag };
  });
  const colSpecs = [...(spec.columns || [])];
  const grids = { x: gridList(spec.grids?.x, 'x'), y: gridList(spec.grids?.y, 'y') };
  if (spec.grid_columns) for (const gx of grids.x) for (const gy of grids.y) colSpecs.push({ at: [gx.at, gy.at], ...spec.grid_columns });
  const columns = colSpecs.map((c, i) => {
    const at = pt(c.at, `columns[${i}].at`);
    const size = c.diameter ? [c.diameter, c.diameter] : Array.isArray(c.size) ? c.size : [c.size ?? 400, c.size ?? 400];
    return { poly: rectAround(at, num(size[0], 'size'), num(size[1], 'size'), c.rotation ?? 0), top: c.height ?? H.top };
  });
  const fullWalls = walls.filter((w) => w.height === undefined || w.height >= H.top - 1);
  const pts = (fullWalls.length ? fullWalls : walls).flatMap((w) => w.segs.flatMap((s) => segRect(s)));
  const bbox = {
    x0: Math.min(...pts.map((p) => p[0])), x1: Math.max(...pts.map((p) => p[0])),
    y0: Math.min(...pts.map((p) => p[1])), y1: Math.max(...pts.map((p) => p[1])),
  };
  const roofSpecs = spec.roofs ?? [{ type: 'gable', ridge: bbox.x1 - bbox.x0 >= bbox.y1 - bbox.y0 ? 'x' : 'y' }];
  const assumed = heightAssumptions(spec);
  if (!spec.roofs) assumed.push({ item: 'roofs', value: `gable over the whole building, ridge along ${roofSpecs[0].ridge}` });
  const roofs = roofSpecs.map((r, i) => {
    const name = `roofs[${i}]`;
    const type = r.type ?? 'gable';
    const defs = type === 'flat' ? [['thickness', 120], ['parapet', 600]] : [['pitch', 30], ['overhang', 500], ['thickness', 150]];
    for (const [k, v] of defs) if (r[k] === undefined) assumed.push({ item: `${name}.${k}`, value: v });
    if (!['gable', 'hip', 'flat'].includes(type)) throw new PlanError(`${name}.type must be gable, hip or flat`);
    const reg = r.region ? [pt(r.region[0], `${name}.region[0]`), pt(r.region[1], `${name}.region[1]`)] : [[bbox.x0, bbox.y0], [bbox.x1, bbox.y1]];
    return {
      type, ridge: r.ridge === 'x' ? 'x' : r.ridge === 'y' ? 'y' : (Math.abs(reg[1][0] - reg[0][0]) >= Math.abs(reg[1][1] - reg[0][1]) ? 'x' : 'y'),
      pitch: num(r.pitch ?? (type === 'flat' ? 0 : 30), `${name}.pitch`, { min: 0 }),
      // a hip roof whose ends are steeper (or flatter) than its long sides
      ...(type === 'hip' && r.pitch_end !== undefined ? { pitch_end: num(r.pitch_end, `${name}.pitch_end`, { positive: true }) } : {}),
      overhang: num(r.overhang ?? (type === 'flat' ? 0 : 500), `${name}.overhang`, { min: 0 }),
      thickness: num(r.thickness ?? (type === 'flat' ? 120 : 150), `${name}.thickness`, { positive: true }),
      parapet: num(r.parapet ?? (type === 'flat' ? 600 : 0), `${name}.parapet`, { min: 0 }),
      base: num(r.base ?? H.top, `${name}.base`),
      region: [[Math.min(reg[0][0], reg[1][0]), Math.min(reg[0][1], reg[1][1])], [Math.max(reg[0][0], reg[1][0]), Math.max(reg[0][1], reg[1][1])]],
    };
  });
  return { walls, H, openings, columns, grids, roofs, bbox, rooms: spec.rooms || [], assumed };
}

// ---------------------------------------------------------------- floors

export const FLOOR_DEFAULTS = { first: 3600, upper: 3300, slab: 120 };

/**
 * Floors of the description. With floors [{name, level, height, walls, openings, columns, rooms, stairs, balconies,
 * parapet, roof | roofs, slab}] each floor is a plan of its own with heights relative to its floor (levels follow from
 * the heights: 3600 for the ground floor, 3300 above unless given); a floor without walls or columns takes those of
 * the floor below; parapet {walls: [ids of walls of the floor below], height: 1000} adds low walls on them (roof
 * terrace); U stairs of a floor arrive on the floor above (drawn going down there). Without floors the plan is a
 * one-storey building.
 */
export function floorsOf(spec) {
  if (!Array.isArray(spec.floors) || !spec.floors.length) {
    return [{ spec, index: 0, level: 0, height: null, name: spec.name ?? null, slab: null, single: true, top: true }];
  }
  const { floors, ...shared } = spec;
  const out = [];
  let level = num(floors[0].level ?? 0, 'floors[0].level');
  let prev = null;
  floors.forEach((f, i) => {
    const name = `floors[${i}]`;
    const height = num(f.height ?? (i === 0 ? FLOOR_DEFAULTS.first : FLOOR_DEFAULTS.upper), `${name}.height`, { positive: true });
    if (i > 0 && f.level !== undefined) level = num(f.level, `${name}.level`);
    const inherit = (k) => (f[k] === undefined || f[k] === 'below' ? (prev ? prev.spec[k] : undefined) : f[k]);
    // walls taken from the floor below keep the thickness they have there (a wall is outer or a partition by the
    // rooms of the floor that defines it, not by those of each floor above)
    const fromBelow = prev && (f.walls === undefined || f.walls === 'below');
    let walls = [...(inherit('walls') || [])];
    if (fromBelow && walls.some((w) => w?.thickness == null)) {
      const td = defaultThickness(prev.spec, wallRoles(prev.spec));
      walls = walls.map((w, k) => (w?.thickness == null ? { ...w, thickness: td(k) } : w));
    }
    if (f.parapet) {
      if (!prev) throw new PlanError(`${name}.parapet: the ground floor has no floor below`);
      const ids = f.parapet.walls;
      const src = prev.spec.walls.map((w, k) => ({ w, id: w.id ?? `W${k + 1}` })).filter((x) => !ids || ids.includes(x.id));
      if (!src.length) throw new PlanError(`${name}.parapet.walls: no wall of the floor below has those ids`);
      const ph = num(f.parapet.height ?? 1000, `${name}.parapet.height`, { positive: true });
      for (const { w, id } of src) walls.push({ ...w, id: `${id}-TC`, height: ph, thickness: f.parapet.thickness ?? w.thickness });
    }
    const isTop = i === floors.length - 1;
    const roofs = f.roofs ?? (f.roof ? [f.roof] : isTop ? (shared.roofs ?? [{ type: 'flat' }]) : []);
    const fs = {
      ...shared, ...f, name: f.name ?? `TẦNG ${i + 1}`, walls, columns: inherit('columns') ?? [], roofs,
      heights: { ...(shared.heights || {}), ...(f.heights || {}), floor: 0, top: height },
      openings: f.openings ?? [], rooms: f.rooms ?? [], stairs: f.stairs ?? [], balconies: f.balconies ?? [],
      levels: f.levels ?? [], entities: f.entities ?? [],
      sections: i === 0 ? (f.sections ?? shared.sections ?? []) : (f.sections ?? []),
      stairs_below: prev ? prev.spec.stairs.filter((st) => st.type === 'u').map((st) => ({ ...st, height: prev.height })) : [],
    };
    // the wells the straight, L and spiral stairs of the floor below open in this floor's slab
    if (prev) {
      try {
        const wells = stairWells(prev.spec.stairs, prev.height);
        if (wells.length) fs.wells_below = wells;
      } catch {
        // a stair the plan of the floor below reports as wrong
      }
    }
    delete fs.floors;
    delete fs.parapet;
    delete fs.roof;
    const slab = num(f.slab ?? (i === 0 ? (fs.heights.slab ?? HEIGHT_DEFAULTS.slab) : FLOOR_DEFAULTS.slab), `${name}.slab`, { positive: true });
    const entry = { spec: fs, index: i, level, height, name: fs.name, slab, top: isTop };
    out.push(entry);
    prev = entry;
    level += height;
  });
  return out;
}

/** The floors with their models; roof bases become absolute levels and remember their floor. */
export function buildBuilding(spec) {
  return floorsOf(spec).map((f) => {
    const M = buildModel(f.spec);
    // the roofs at their absolute levels; the walls stay relative to their floor (M.level to go between them)
    M.level = f.level;
    for (const R of M.roofs) {
      R.base += f.level;
      R.floor = f.index;
    }
    return { ...f, M, height: f.height ?? M.H.top, slab: f.slab ?? M.H.slab };
  });
}

/** What the building model assumed: per floor (once per item), floor heights and slabs, the roof over the top. */
export function buildingAssumed(spec, B) {
  if (B.length === 1) return B[0].M.assumed;
  const out = [];
  const seen = new Set();
  const push = (a) => {
    const k = `${a.item}|${a.value}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(a);
    }
  };
  spec.floors.forEach((f, i) => {
    if (f.height === undefined) push({ item: `floors[${i}].height`, value: B[i].height, note: B[i].name });
    if (i > 0 && f.slab === undefined) push({ item: `floors[${i}].slab`, value: B[i].slab, note: `${B[i].name}: floor slab` });
    for (const [k, st] of (f.stairs || []).entries()) {
      if (st.type === 'u' && st.risers === undefined) {
        const g = uStairGeom(st, B[i].height, `floors[${i}].stairs[${k}]`);
        push({ item: `floors[${i}].stairs[${k}]`, value: `${g.risers} risers ${Math.round(g.riser)} / going ${Math.round(g.going)}`, note: B[i].name });
      }
    }
  });
  const top = spec.floors[spec.floors.length - 1];
  if (!top.roofs && !top.roof && !spec.roofs) push({ item: 'roof', value: 'flat roof over the top floor' });
  for (const f of B) for (const a of f.M.assumed) push(a.item.startsWith('roofs[') ? { ...a, item: `${f.name}.${a.item}` } : a);
  return out;
}

/** Heights taken from HEIGHT_DEFAULTS because the description does not give them (only those the drawing uses). */
function heightAssumptions(spec) {
  const src = spec.heights || {};
  const ops = spec.openings || [];
  const wins = ops.filter((o) => o.type === 'window');
  const doors = ops.filter((o) => o.type !== 'window');
  const used = {
    ground: true, floor: true, top: true, slab: true,
    door_head: doors.some((o) => o.head === undefined),
    window_sill: wins.some((o) => o.sill === undefined),
    window_head: wins.some((o) => o.head === undefined),
  };
  const out = Object.entries(HEIGHT_DEFAULTS).filter(([k]) => used[k] && src[k] === undefined).map(([k, v]) => ({ item: `heights.${k}`, value: v }));
  if (src.walls_to_roof === undefined && (spec.roofs ?? [{}]).some((r) => (r.type ?? 'gable') === 'gable')) {
    out.push({ item: 'heights.walls_to_roof', value: 'end', note: 'only the gable-end walls rise to the roof' });
  }
  return out;
}

/** Foundation sizes taken from FOUNDATION_DEFAULTS (sections only). */
function foundationAssumptions(spec) {
  const src = spec.heights?.foundation || {};
  return Object.entries(FOUNDATION_DEFAULTS).filter(([k]) => src[k] === undefined).map(([k, v]) => ({ item: `heights.foundation.${k}`, value: v }));
}

function viewOf(v) {
  const r = [v[1], -v[0]];
  return { v, r, u: (p) => dot(p, r), w: (p) => dot(p, v) };
}

/** Height of the roof underside above a plan point (gable or flat roofs covering it), or null. */
function roofUnderside(M, p) {
  let best = null;
  for (const R of M.roofs) {
    const [[x0, y0], [x1, y1]] = R.region;
    const ov = R.overhang;
    if (p[0] < x0 - ov - 1 || p[0] > x1 + ov + 1 || p[1] < y0 - ov - 1 || p[1] > y1 + ov + 1) continue;
    let h;
    if (R.type === 'flat') h = R.base;
    else if (R.type === 'hip') {
      // the lowest of its four slopes (two pitches: the long sides and the ends), less the thickness
      h = (roofTopAt(R, p) ?? R.base) - R.thickness / Math.cos(R.pitch * DEG);
    } else {
      const tan = Math.tan(R.pitch * DEG);
      const half = R.ridge === 'x' ? (y1 - y0) / 2 : (x1 - x0) / 2;
      const off = R.ridge === 'x' ? Math.abs(p[1] - (y0 + y1) / 2) : Math.abs(p[0] - (x0 + x1) / 2);
      h = R.base + (half - off) * tan - R.thickness / Math.cos(R.pitch * DEG);
    }
    if (best === null || h > best) best = h;
  }
  return best;
}

/** Top of a wall at a point of its axis: gable walls (across the ridge) rise to the roof underside. */
function wallTopAt(M, s, p) {
  let top = M.walls[s.wall].height ?? M.H.top;
  for (const R of M.roofs) {
    if (R.type !== 'gable') continue;
    const ridgeDir = R.ridge === 'x' ? [1, 0] : [0, 1];
    if (Math.abs(dot(ridgeDir, s.d)) > 0.5) continue; // wall along the ridge: eave wall
    const [[x0, y0], [x1, y1]] = R.region;
    const inside = p[0] >= x0 - 1 && p[0] <= x1 + 1 && p[1] >= y0 - 1 && p[1] <= y1 + 1;
    if (!inside) continue;
    const edge = R.ridge === 'x' ? Math.min(Math.abs(p[0] - x0), Math.abs(p[0] - x1)) : Math.min(Math.abs(p[1] - y0), Math.abs(p[1] - y1));
    if (M.H.walls_to_roof === 'end' && edge > (s.o2 - s.o1) + 1) continue;
    // the roofs stand at absolute levels in a building, the wall top is relative to its floor
    const u0 = roofUnderside(M, p), u = u0 === null ? null : u0 - (M.level ?? 0);
    if (u !== null && u > top) top = u;
  }
  return top;
}

// ---------------------------------------------------------------- faces and visibility

/** How far a wall face reaches past its axis end into the walls that meet it there (outer corner of an L). */
function endExtension(M, s, p) {
  let e = 0;
  for (const w of M.walls) for (const o of w.segs) {
    if (o === s || Math.abs(cross(o.d, s.d)) < 0.1) continue;
    let touches = dist(o.a, p) < 1 || dist(o.b, p) < 1;
    if (!touches) {
      const t = dot(sub(p, o.a), o.d);
      touches = t > 0 && t < o.L && Math.abs(cross(o.d, sub(p, o.a))) < 1;
    }
    if (touches) e = Math.max(e, Math.abs(o.o1), Math.abs(o.o2));
  }
  return e;
}

/** Wall and column faces turned towards the viewer, in view coordinates. beyond: only faces farther than that depth. */
function faceCandidates(M, V, beyond = -Infinity) {
  const out = [];
  for (const w of M.walls) for (const s of w.segs) {
    const n = left(s.d);
    for (const o of [s.o1, s.o2]) {
      const normal = o === s.o2 ? n : mul(n, -1);
      if (dot(normal, V.v) > -1e-6) continue;
      const ea = endExtension(M, s, s.a);
      const eb = endExtension(M, s, s.b);
      const A = add(add(s.a, mul(n, o)), mul(s.d, -ea));
      const B = add(add(s.b, mul(n, o)), mul(s.d, eb));
      const ua = V.u(A), ub = V.u(B), wa = V.w(A), wb = V.w(B);
      if (Math.abs(ub - ua) < 1 || Math.min(wa, wb) <= beyond + 1) continue;
      out.push(face('wall', ua, wa, ub, wb, { s, o, top: w.height ?? M.H.top }));
    }
  }
  for (const c of M.columns) {
    const poly = c.poly;
    for (let i = 0; i < poly.length; i++) {
      const A = poly[i], B = poly[(i + 1) % poly.length];
      const e = sub(B, A);
      // rectAround is counter-clockwise: the outward normal is on the right of each edge
      const normal = unit([e[1], -e[0]]);
      if (dot(normal, V.v) > -1e-6) continue;
      const ua = V.u(A), ub = V.u(B), wa = V.w(A), wb = V.w(B);
      if (Math.abs(ub - ua) < 1 || Math.min(wa, wb) <= beyond + 1) continue;
      out.push(face('column', ua, wa, ub, wb, { top: c.top }));
    }
  }
  return out;
}

function face(kind, ua, wa, ub, wb, extra) {
  const [u0, w0, u1, w1] = ua <= ub ? [ua, wa, ub, wb] : [ub, wb, ua, wa];
  return { kind, u0, u1, wAt: (u) => w0 + ((w1 - w0) * (u - u0)) / (u1 - u0 || 1), ...extra };
}

/** Nearest face along u: [{u0, u1, c, depth}], consecutive intervals of the same face merged. */
function visiblePieces(cands, uMin = -Infinity, uMax = Infinity) {
  const xs = [...new Set(cands.flatMap((c) => [c.u0, c.u1]).map(r3))].filter((x) => x >= uMin - 1e-6 && x <= uMax + 1e-6);
  if (Number.isFinite(uMin)) xs.push(uMin);
  if (Number.isFinite(uMax)) xs.push(uMax);
  xs.sort((a, b) => a - b);
  const pieces = [];
  for (let i = 0; i + 1 < xs.length; i++) {
    const a = xs[i], b = xs[i + 1];
    if (b - a < 0.5 || a < uMin - 1e-6 || b > uMax + 1e-6) continue;
    const m = (a + b) / 2;
    let best = null, bd = Infinity;
    for (const c of cands) {
      if (c.u0 > m || c.u1 < m) continue;
      const d = c.wAt(m);
      if (d < bd - 1e-6) { bd = d; best = c; }
    }
    if (!best) continue;
    const last = pieces[pieces.length - 1];
    if (last && last.c === best && Math.abs(last.u1 - a) < 1e-6) last.u1 = b;
    else pieces.push({ u0: a, u1: b, c: best });
  }
  for (const p of pieces) p.depth = Math.min(p.c.wAt(p.u0), p.c.wAt(p.u1));
  return pieces;
}

// ---------------------------------------------------------------- hidden-line clipping

const EPS_IN = 0.5; // a line lying on a silhouette edge stays visible

function ccw(poly) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) a += cross(poly[i], poly[(i + 1) % poly.length]);
  return a >= 0 ? poly : [...poly].reverse();
}

/** Parameter interval [t0, t1] of segment a-b strictly inside a convex polygon, or null. */
function insideInterval(a, b, poly) {
  let t0 = 0, t1 = 1;
  const d = sub(b, a);
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const e = sub(q, p);
    const el = len(e);
    if (el < 1e-9) continue;
    const nn = [-e[1] / el, e[0] / el]; // inward normal of a counter-clockwise polygon
    const k = dot(sub(a, p), nn) - EPS_IN;
    const den = dot(d, nn);
    if (Math.abs(den) < 1e-12) {
      if (k < 0) return null;
      continue;
    }
    const t = -k / den;
    if (den > 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    if (t0 >= t1) return null;
  }
  return [t0, t1];
}

function clipSegment(a, b, polys) {
  let parts = [[0, 1]];
  for (const poly of polys) {
    const iv = insideInterval(a, b, poly);
    if (!iv) continue;
    const next = [];
    for (const [s, e] of parts) {
      if (iv[1] <= s || iv[0] >= e) { next.push([s, e]); continue; }
      if (iv[0] > s) next.push([s, iv[0]]);
      if (iv[1] < e) next.push([iv[1], e]);
    }
    parts = next;
    if (!parts.length) break;
  }
  const d = sub(b, a);
  return parts.filter(([s, e]) => (e - s) * len(d) > 1).map(([s, e]) => [add(a, mul(d, s)), add(a, mul(d, e))]);
}

/** Far-to-near: every element's lines minus the silhouettes of all nearer elements; duplicates removed. */
function hiddenLines(elements) {
  const out = [];
  const seen = new Map();
  for (const el of elements) {
    const nearer = elements.filter((o) => o !== el && o.sil && o.depth < el.depth - 1).map((o) => o.sil);
    for (const sg of el.segs) {
      for (const [a, b] of clipSegment(sg.a, sg.b, nearer)) {
        const k1 = `${r3(a[0])},${r3(a[1])}`, k2 = `${r3(b[0])},${r3(b[1])}`;
        const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
        const prev = seen.get(key);
        if (prev) {
          if (sg.layer === L.outline || sg.layer === L.cut) prev.layer = sg.layer; // the heavier line wins
          continue;
        }
        const rec = { a, b, layer: sg.layer };
        seen.set(key, rec);
        out.push(rec);
      }
    }
  }
  return out;
}

const rectPoly = (u0, y0, u1, y1) => ccw([[u0, y0], [u1, y0], [u1, y1], [u0, y1]]);
const segsOfPoly = (poly, layer, closed = true) => {
  const s = [];
  for (let i = 0; i < poly.length - (closed ? 0 : 1); i++) s.push({ a: poly[i], b: poly[(i + 1) % poly.length], layer });
  return s;
};

// ---------------------------------------------------------------- roofs

function roofElement(R, V) {
  const cs = [R.region[0], [R.region[1][0], R.region[0][1]], R.region[1], [R.region[0][0], R.region[1][1]]];
  const us = cs.map(V.u), ws = cs.map(V.w);
  const u0 = Math.min(...us), u1 = Math.max(...us), w0 = Math.min(...ws), w1 = Math.max(...ws);
  const ov = R.overhang, t = R.thickness;
  const ridgeDir = R.ridge === 'x' ? [1, 0] : [0, 1];
  const alongU = Math.abs(dot(ridgeDir, V.r)) > 0.5;
  const segs = [];
  const extra = [];
  let sil;
  let topY;
  if (R.type === 'flat') {
    topY = R.base + t + R.parapet;
    sil = rectPoly(u0 - ov, R.base, u1 + ov, topY);
    segs.push(...segsOfPoly(sil, L.outline));
    if (R.parapet > 0) segs.push({ a: [u0 - ov, R.base + t], b: [u1 + ov, R.base + t], layer: L.line });
  } else {
    const tan = Math.tan(R.pitch * DEG);
    const tv = t / Math.cos(R.pitch * DEG);
    const eaveY = R.base - ov * tan;
    if (R.type === 'hip') {
      // A hip roof from any side: the eave across the whole front, the hips rising to the ridge (a point when the roof
      // is seen along its ridge or is square), the slope in front with its ribs.
      // the outline: the highest point of the roof over each place across the view. One pitch: eaves, hips, ridge by
      // formula; two pitches (pitch_end): from the planes of the roof (roofs.mjs), as the plan, sections and bills
      let prof;
      if (R.pitch_end === undefined) {
        const m = Math.min(u1 - u0, w1 - w0) / 2;
        prof = [[u0 - ov, eaveY], [u0 + m, R.base + m * tan], ...(u1 - m > u0 + m + 1 ? [[u1 - m, R.base + m * tan]] : []), [u1 + ov, eaveY]];
      } else {
        const N = 240, NW = 80, pts = [];
        for (let i = 0; i <= N; i++) {
          const u = u0 - ov + ((u1 - u0 + 2 * ov) * i) / N;
          let z = eaveY;
          for (let k = 0; k <= NW; k++) {
            const w = w0 - ov + ((w1 - w0 + 2 * ov) * k) / NW;
            const zt = roofTopAt(R, [u * V.r[0] + w * V.v[0], u * V.r[1] + w * V.v[1]]);
            if (zt !== null && zt > z) z = zt;
          }
          pts.push([u, z]);
        }
        const sl = (a, b) => (b[1] - a[1]) / (b[0] - a[0]);
        prof = pts.filter((q, i) => i === 0 || i === pts.length - 1 || Math.abs(sl(pts[i - 1], q) - sl(q, pts[i + 1])) > 1e-4);
      }
      topY = Math.max(...prof.map((q) => q[1]));
      sil = ccw(prof);
      segs.push({ a: [u0 - ov, eaveY], b: [u1 + ov, eaveY], layer: L.outline });
      for (let i = 0; i + 1 < prof.length; i++) segs.push({ a: prof[i], b: prof[i + 1], layer: L.outline });
      // the fascia, and the ribs of the front slope up to the outline
      const yAt = (u) => {
        for (let i = 0; i + 1 < prof.length; i++) {
          const [a, b] = [prof[i], prof[i + 1]];
          if (u >= a[0] && u <= b[0]) return a[1] + ((b[1] - a[1]) * (u - a[0])) / Math.max(1e-9, b[0] - a[0]);
        }
        return eaveY;
      };
      const dx = tan > 1e-6 ? tv / tan : 0;
      segs.push({ a: [u0 - ov + dx, eaveY + tv], b: [u1 + ov - dx, eaveY + tv], layer: L.line });
      for (let u = u0 - ov + 300; u < u1 + ov - 150; u += 300) if (yAt(u) > eaveY + tv + 1) segs.push({ a: [u, eaveY + tv], b: [u, yAt(u)], layer: L.line });
    } else if (alongU) {
      // Eaves side: the slope seen from the front, tile ribs every 300 mm.
      topY = R.base + ((w1 - w0) / 2) * tan;
      sil = rectPoly(u0 - ov, eaveY, u1 + ov, topY);
      segs.push(...segsOfPoly(sil, L.outline));
      segs.push({ a: [u0 - ov, eaveY + tv], b: [u1 + ov, eaveY + tv], layer: L.line });
      for (let u = u0 - ov + 300; u < u1 + ov - 150; u += 300) segs.push({ a: [u, eaveY + tv], b: [u, topY], layer: L.line });
    } else {
      // Gable end: the verge triangle, fascia drawn as the parallel inner line.
      // Gable end: only the verge boards stand in front (two bands); the triangle below them is the gable wall or
      // cladding, in the plane of the wall: it hides what is behind it but not the wall itself.
      const um = (u0 + u1) / 2;
      topY = R.base + ((u1 - u0) / 2) * tan;
      const dx = tan > 1e-6 ? tv / tan : 0;
      segs.push({ a: [u0 - ov, eaveY], b: [um, topY], layer: L.outline }, { a: [um, topY], b: [u1 + ov, eaveY], layer: L.outline });
      segs.push({ a: [u0 - ov + dx, eaveY], b: [um, topY - tv], layer: L.line }, { a: [um, topY - tv], b: [u1 + ov - dx, eaveY], layer: L.line });
      segs.push({ a: [u0 - ov, eaveY], b: [u0 - ov + dx, eaveY], layer: L.outline }, { a: [u1 + ov - dx, eaveY], b: [u1 + ov, eaveY], layer: L.outline });
      sil = ccw([[u0 - ov, eaveY], [um, topY], [um, topY - tv], [u0 - ov + dx, eaveY]]);
      extra.push({ depth: w0 - ov, sil: ccw([[um, topY], [u1 + ov, eaveY], [u1 + ov - dx, eaveY], [um, topY - tv]]), segs: [] });
      const yIn = (u) => topY - tv - Math.abs(u - um) * tan;
      if (yIn(u0) < R.base) extra.push({ depth: w0, sil: ccw([[u0, yIn(u0)], [u1, yIn(u1)], [um, topY - tv]]), segs: [] });
      else extra.push({ depth: w0, sil: ccw([[u0, R.base], [u1, R.base], [u1, yIn(u1)], [um, topY - tv], [u0, yIn(u0)]]), segs: [] });
    }
  }
  const main = { depth: w0 - ov, sil, segs };
  return { els: [main, ...extra], depth: w0 - ov, sil, segs, topY, u0: u0 - ov, u1: u1 + ov, alongU, w0, w1, R };
}

// ---------------------------------------------------------------- shared annotation

/** Levels whose marks would overlap (closer than minGap) are left to the higher one; the dimension chain keeps all. */
function spaced(levels, minGap) {
  const kept = [];
  for (const lv of [...levels].sort((a, b) => b - a)) if (!kept.length || kept[kept.length - 1] - lv >= minGap) kept.push(lv);
  return kept;
}

function levelMark(x, y, value, scale, out, side = 'right') {
  out.push(sym(side === 'left' ? 'MCP_COTE_TRAI' : 'MCP_COTE', P([x, y]), { scale, attrs: { COTE: value }, layer: L.symbol }));
}

export const fmtLevel = (mm) => (Math.abs(mm) < 0.5 ? '±0.000' : `${mm > 0 ? '+' : '-'}${(Math.abs(mm) / 1000).toFixed(3)}`);

function gridMarks(M, V, X, y0, scale, out, uFilter) {
  const r = 4.5 * scale;
  const list = [];
  for (const g of M.grids.x) list.push({ label: g.label, p: [g.at, 0], d: [0, 1] });
  for (const g of M.grids.y) list.push({ label: g.label, p: [0, g.at], d: [1, 0] });
  const marks = list.filter((g) => Math.abs(cross(g.d, V.v)) < 0.01).map((g) => ({ label: g.label, u: V.u(g.p) }))
    .filter((g) => !uFilter || uFilter(g.u)).sort((a, b) => a.u - b.u);
  for (const g of marks) {
    out.push({ type: 'line', from: P([X(g.u), y0 + 3 * scale]), to: P([X(g.u), y0 - 2 * r]), layer: L.grid });
    out.push(sym('MCP_TRUC', P([X(g.u), y0 - 3 * r]), { scale, attrs: { SO: String(g.label) }, layer: L.gridTag, half: [4.5, 4.5] }));
  }
  if (marks.length >= 2) {
    out.push({
      type: 'dim_chain', points: marks.map((g) => P([X(g.u), y0])), direction: 'horizontal', at: P([X(marks[0].u), y0 - 0.5 * r]),
      style: dimStyleName(scale), layer: L.dims,
    });
  }
  return marks;
}

function titleBlock(text, cx, y, scale, out) {
  out.push(...viewTitle(text, cx, y, scale, L.text));
}

function segEntities(lines) {
  return lines.map((l) => ({ type: 'line', from: P(l.a), to: P(l.b), layer: l.layer }));
}

function openingLines(op, uA, uB, sillY, headY, layer) {
  const s = [];
  const add4 = (a, b, c, d) => s.push(...segsOfPoly([[a, b], [c, b], [c, d], [a, d]], layer));
  add4(uA, sillY, uB, headY);
  const f = Math.min(50, (uB - uA) / 10);
  add4(uA + f, sillY + (op.type === 'window' ? f : 0), uB - f, headY - f);
  const w = uB - uA;
  if (op.type === 'window') {
    if (w > 900) s.push({ a: [(uA + uB) / 2, sillY + f], b: [(uA + uB) / 2, headY - f], layer });
    if (headY - sillY > 1500) s.push({ a: [uA + f, headY - 450], b: [uB - f, headY - 450], layer });
    add4(uA - 60, sillY - 50, uB + 60, sillY);
  } else if (op.type === 'double_door' || op.type === 'sliding') {
    s.push({ a: [(uA + uB) / 2, sillY], b: [(uA + uB) / 2, headY - f], layer });
  }
  return s;
}

// ---------------------------------------------------------------- elevation

/** Faces grouped by their top (a parapet in front must not hide the taller walls behind it), nearest per group. */
function piecesByHeight(cands, uMin, uMax) {
  const groups = new Map();
  for (const c of cands) {
    const k = Math.round(c.top);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  return [...groups.values()].flatMap((g) => visiblePieces(g, uMin, uMax));
}

/** Parts of [a, b] not covered by the intervals. */
function uncovered(a, b, ivs) {
  let parts = [[a, b]];
  for (const [c, d] of ivs) {
    const next = [];
    for (const [s, e] of parts) {
      if (d <= s || c >= e) { next.push([s, e]); continue; }
      if (c > s) next.push([s, c]);
      if (d < e) next.push([d, e]);
    }
    parts = next;
  }
  return parts.filter(([s, e]) => e - s > 1);
}

/** Balcony of a floor in the view: u range, nearest depth and depth range. */
function balconyInView(bc, V, name) {
  const q0 = pt(bc.region[0], `${name}.region[0]`), q1 = pt(bc.region[1], `${name}.region[1]`);
  const cs = [q0, [q1[0], q0[1]], q1, [q0[0], q1[1]]];
  const us = cs.map(V.u), ws = cs.map(V.w);
  return { u0: Math.min(...us), u1: Math.max(...us), w0: Math.min(...ws), w1: Math.max(...ws), railing: num(bc.railing ?? 1100, `${name}.railing`, { positive: true }) };
}

/**
 * Elevation of one side of the plan: side bottom|top|left|right (the viewer stands on that side of the plan and
 * looks at the building), at = drawing point of the left end of the facade at level ±0.000. With floors, every floor
 * is drawn at its level (floor lines, balconies with railings, parapets, the stair tower and its roof).
 */
export function buildElevation(spec, opts = {}) {
  const B = buildBuilding(spec);
  const M0 = B[0].M;
  const scale = num(opts.scale ?? spec.scale ?? 100, 'scale', { positive: true });
  const side = opts.side ?? 'bottom';
  if (!SIDES[side]) throw new PlanError('side must be bottom, top, left or right (the side of the plan the viewer stands on)');
  const V = viewOf(SIDES[side]);
  const H = M0.H;
  const roofs = B.flatMap((f) => f.M.roofs).map((R) => roofElement(R, V));
  const elements = [];
  const perFloor = B.map((f) => ({ f, pieces: piecesByHeight(faceCandidates(f.M, V)) }));
  const all = perFloor.flatMap((p) => p.pieces);
  if (!all.length) throw new PlanError('no wall faces this side');
  const uMin = Math.min(...all.map((p) => p.u0));
  const uMax = Math.max(...all.map((p) => p.u1));
  const at = opts.at ? pt(opts.at, 'at') : [0, 0];
  const X = (u) => at[0] + (u - uMin);
  const Y = (y) => at[1] + y;
  let wallTop = -Infinity;
  const lowTops = new Set(); // tops of low walls (parapets of a roof terrace) get a level of their own
  const balU = []; // u range of every balcony: the levels and the height chain stand outside them

  // Facade pieces (walls and columns) with their openings, floor by floor.
  for (const { f, pieces } of perFloor) {
    const M = f.M, z = f.level;
    const bottom = f.index === 0 ? M.H.ground : 0;
    const above = perFloor[f.index + 1]?.pieces.map((p) => [p.u0, p.u1]) ?? [];
    for (const pc of pieces) {
      const top = pc.c.top;
      wallTop = Math.max(wallTop, z + top);
      if (top < M.H.top - 1) lowTops.add(z + top);
      const gableEnd = pc.c.kind === 'wall' && roofs.some((rf) => rf.R.floor === f.index && !rf.alongU && rf.R.type === 'gable' && Math.abs(pc.depth - rf.w0) <= (pc.c.s.o2 - pc.c.s.o1) + 1);
      const segs = [
        { a: [pc.u0, z + bottom], b: [pc.u0, z + top], layer: L.outline },
        { a: [pc.u1, z + bottom], b: [pc.u1, z + top], layer: L.outline },
      ];
      if (pc.c.kind === 'wall') segs.push({ a: [pc.u0, z + M.H.floor], b: [pc.u1, z + M.H.floor], layer: L.line }); // plinth / floor line
      if (!gableEnd) {
        // the top edge is part of the outline where no floor above stands on it
        const free = top >= M.H.top - 1 ? uncovered(pc.u0, pc.u1, above) : [[pc.u0, pc.u1]];
        for (const [s, e] of free) segs.push({ a: [s, z + top], b: [e, z + top], layer: L.outline });
        for (const [s, e] of uncovered(pc.u0, pc.u1, free)) segs.push({ a: [s, z + top], b: [e, z + top], layer: L.line });
      }
      elements.push({ depth: pc.depth, sil: rectPoly(pc.u0, z + bottom, pc.u1, z + top), segs });
      if (pc.c.kind !== 'wall') continue;
      for (const op of M.openings.filter((o) => o.s === pc.c.s)) {
        const ua = V.u(add(op.s.a, mul(op.s.d, op.span.from)));
        const ub = V.u(add(op.s.a, mul(op.s.d, op.span.to)));
        const uA = Math.max(Math.min(ua, ub), pc.u0), uB = Math.min(Math.max(ua, ub), pc.u1);
        if (uB - uA < 10) continue;
        elements.push({ depth: pc.depth - 0.01, segs: openingLines(op, uA, uB, z + op.sill, z + op.head, L.line) });
      }
    }
    // Balconies: slab edge (hides what is behind it) and the railing (rails and balusters, see-through).
    (f.spec.balconies || []).forEach((bc, i) => {
      const b = balconyInView(bc, V, `floors[${f.index}].balconies[${i}]`);
      balU.push(b.u0, b.u1);
      const slab = rectPoly(b.u0, z - f.slab, b.u1, z);
      const segs = segsOfPoly(slab, L.outline);
      const rt = z + b.railing;
      segs.push({ a: [b.u0, rt], b: [b.u1, rt], layer: L.line }, { a: [b.u0, rt - 50], b: [b.u1, rt - 50], layer: L.line });
      segs.push({ a: [b.u0, z], b: [b.u0, rt], layer: L.line }, { a: [b.u1, z], b: [b.u1, rt], layer: L.line });
      for (let u = b.u0 + 150; u < b.u1 - 75; u += 150) segs.push({ a: [u, z], b: [u, rt - 50], layer: L.line });
      elements.push({ depth: b.w0, sil: slab, segs });
      wallTop = Math.max(wallTop, rt);
    });
  }
  for (const rf of roofs) elements.push(...rf.els);
  elements.sort((a, b) => b.depth - a.depth);

  const ents = [];
  for (const l of hiddenLines(elements)) ents.push({ type: 'line', from: P([X(l.a[0]), Y(l.a[1])]), to: P([X(l.b[0]), Y(l.b[1])]), layer: l.layer });

  // Ground line with earth hatch.
  const uLo = Math.min(uMin, ...roofs.map((r) => r.u0), ...balU), uHi = Math.max(uMax, ...roofs.map((r) => r.u1), ...balU);
  ents.push({ type: 'line', from: P([X(uLo) - 1000, Y(H.ground)]), to: P([X(uHi) + 1000, Y(H.ground)]), layer: L.outline });
  ents.push({
    type: 'hatch', boundary: [P([X(uLo) - 1000, Y(H.ground)]), P([X(uHi) + 1000, Y(H.ground)]), P([X(uHi) + 1000, Y(H.ground) - 2 * scale]), P([X(uLo) - 1000, Y(H.ground) - 2 * scale])],
    pattern: 'EARTH', scale: 0.15 * scale, layer: L.cutHatch,
  });

  // Levels (right) and the height chain (left): one storey shows the window, several the floor levels.
  const ridge = Math.max(...roofs.map((r) => r.topY), wallTop);
  let heights;
  if (B.length === 1) {
    const visibleOps = M0.openings.filter((o) => all.some((p) => p.c.s === o.s));
    const win = visibleOps.find((o) => o.type === 'window');
    heights = [H.ground, H.floor, ...(win ? [win.sill, win.head] : []), H.top, ridge];
  } else {
    heights = [H.ground, ...B.map((f) => f.level), ...lowTops, wallTop, ridge];
  }
  const uniq = [...new Set(heights.map((v) => Math.round(v)))].sort((a, b) => a - b);
  const xr = X(uHi) + 8 * scale;
  for (const lv of spaced(uniq, 3.2 * scale)) levelMark(xr, Y(lv), fmtLevel(lv), scale, ents);
  ents.push({
    type: 'dim_chain', points: uniq.map((lv) => P([X(uLo), Y(lv)])), direction: 'vertical', at: P([X(uLo) - 12 * scale, Y(uniq[0])]),
    style: dimStyleName(scale), layer: L.dims, total: uniq.length > 2,
  });
  const marks = gridMarks(M0, V, X, Y(H.ground) - 10 * scale, scale, ents);
  const en = (opts.language ?? getDrawingLanguage()) === 'en';
  const label = marks.length >= 2 ? `${en ? '' : ' TRỤC'} ${marks[0].label}-${marks[marks.length - 1].label}` : '';
  titleBlock(opts.title ?? `${en ? 'ELEVATION' : 'MẶT ĐỨNG'}${label}`, (X(uLo) + X(uHi)) / 2, Y(H.ground) - 10 * scale - 9 * 4.5 * scale - 8 * scale, scale, ents);
  return { entities: ents, extent: { min: [X(uLo) - 12 * scale - 10 * scale, Y(H.ground) - 90 * scale], max: [xr + 20 * scale, Y(ridge) + 5 * scale] }, levels: uniq, assumed: buildingAssumed(spec, B) };
}

// ---------------------------------------------------------------- section

const spaceGrids = new WeakMap();

/** Grid over the floor: the cells whose centre lies in a wall are blocked (doors and openings stay closed). */
function spaceGrid(M) {
  let g = spaceGrids.get(M);
  if (g) return g;
  const segs = M.walls.flatMap((w) => w.segs);
  if (!segs.length) return null;
  const pts = segs.flatMap((s) => segRect(s));
  const x0 = Math.min(...pts.map((q) => q[0])), y0 = Math.min(...pts.map((q) => q[1]));
  const x1 = Math.max(...pts.map((q) => q[0])), y1 = Math.max(...pts.map((q) => q[1]));
  let c = Math.max(20, Math.min(50, Math.min(...segs.map((s) => s.o2 - s.o1)) / 2));
  while (((x1 - x0) / c + 4) * ((y1 - y0) / c + 4) > 400000) c *= 1.5;
  const ox = x0 - 2 * c, oy = y0 - 2 * c, nx = Math.ceil((x1 - x0) / c) + 4, ny = Math.ceil((y1 - y0) / c) + 4;
  const blocked = new Uint8Array(nx * ny);
  for (const s of segs) {
    // the segment's rectangle, longer by half its thickness at both ends so that corners close
    const t = s.o2 - s.o1, n = left(s.d), r = segRect(s, -t / 2, s.L + t / 2);
    const i0 = Math.max(0, Math.floor((Math.min(...r.map((q) => q[0])) - ox) / c)), i1 = Math.min(nx - 1, Math.ceil((Math.max(...r.map((q) => q[0])) - ox) / c));
    const j0 = Math.max(0, Math.floor((Math.min(...r.map((q) => q[1])) - oy) / c)), j1 = Math.min(ny - 1, Math.ceil((Math.max(...r.map((q) => q[1])) - oy) / c));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const q = sub([ox + (i + 0.5) * c, oy + (j + 0.5) * c], s.a), u = dot(q, s.d), off = dot(q, n);
      if (u >= -t / 2 && u <= s.L + t / 2 && off >= s.o1 && off <= s.o2) blocked[j * nx + i] = 1;
    }
  }
  // the spaces between the walls, labelled once: comp[k] = the number of the space of cell k (0 in a wall); out =
  // the space that reaches the border of the grid (the open air)
  const comp = new Int32Array(nx * ny);
  let count = 0;
  for (let k0 = 0; k0 < comp.length; k0++) {
    if (blocked[k0] || comp[k0]) continue;
    count++;
    const stack = [k0];
    comp[k0] = count;
    while (stack.length) {
      const k = stack.pop(), i = k % nx;
      for (const m of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx]) {
        if (m < 0 || m >= comp.length || comp[m] || blocked[m]) continue;
        comp[m] = count;
        stack.push(m);
      }
    }
  }
  g = { ox, oy, c, nx, ny, blocked, comp, out: comp[0] };
  spaceGrids.set(M, g);
  return g;
}

/** True when p stands in the open air: a space the walls do not close (or beyond the walls altogether). */
export function isOutside(M, p) {
  const g = spaceGrid(M);
  if (!g) return true;
  const i = Math.floor((p[0] - g.ox) / g.c), j = Math.floor((p[1] - g.oy) / g.c);
  if (i < 0 || j < 0 || i >= g.nx || j >= g.ny) return true;
  const k = j * g.nx + i;
  return !g.blocked[k] && g.comp[k] === g.out;
}

/**
 * Room that p stands in: the nearest label point in the same space as p (reached between the walls, whatever the
 * shape of the room: an L-shaped hall is found from either leg). Where the walls do not close a space, or p is in a
 * wall, the room whose label point is seen from p without crossing a wall axis (nearest first).
 */
export function roomAt(M, p) {
  const g = spaceGrid(M);
  const cell = (q) => {
    const i = Math.floor((q[0] - g.ox) / g.c), j = Math.floor((q[1] - g.oy) / g.c);
    return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? -1 : j * g.nx + i;
  };
  const start = g ? cell(p) : -1;
  // a space open to the outside (it reaches the border of the grid) is not a room
  if (start >= 0 && !g.blocked[start] && g.comp[start] !== g.out) {
    const space = g.comp[start];
    const inSpace = M.rooms.map((r) => ({ r, k: cell(pt(r.at, 'rooms.at')), d: dist(pt(r.at, 'rooms.at'), p) })).filter((x) => x.k >= 0 && g.comp[x.k] === space).sort((a, b) => a.d - b.d);
    if (inSpace.length) return inSpace[0].r;
  }
  const segs = M.walls.flatMap((w) => w.segs);
  const crosses = (a, b) => segs.some((s) => {
    const d1 = cross(sub(b, a), sub(s.a, a)), d2 = cross(sub(b, a), sub(s.b, a));
    const d3 = cross(sub(s.b, s.a), sub(a, s.a)), d4 = cross(sub(s.b, s.a), sub(b, s.a));
    return d1 * d2 < 0 && d3 * d4 < 0;
  });
  return M.rooms
    .map((r) => ({ r, d: dist(pt(r.at, 'rooms.at'), p) }))
    .sort((a, b) => a.d - b.d)
    .find((x) => !crosses(p, pt(x.r.at, 'rooms.at')))?.r;
}

/** True when the segment a-b touches the box [x0, y0, x1, y1]. */
function segHitsBox(a, b, bx) {
  let t0 = 0, t1 = 1;
  const d = sub(b, a);
  for (const [p, q] of [[-d[0], a[0] - bx[0]], [d[0], bx[2] - a[0]], [-d[1], a[1] - bx[1]], [d[1], bx[3] - a[1]]]) {
    if (Math.abs(p) < 1e-9) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
    if (t0 > t1) return false;
  }
  return true;
}

/** Range of u where the cut line crosses a rectangle region (null when it misses). */
function cutThrough(region, V, wc, cu0, cu1) {
  const q0 = region[0], q1 = region[1];
  const cs = [q0, [q1[0], q0[1]], q1, [q0[0], q1[1]]];
  const ws = cs.map(V.w);
  if (wc < Math.min(...ws) || wc > Math.max(...ws)) return null;
  const us = cs.map(V.u);
  const u0 = Math.max(Math.min(...us), cu0), u1 = Math.min(Math.max(...us), cu1);
  return u1 - u0 > 1 ? [u0, u1] : null;
}

/**
 * U stair in a section parallel to its flights: the flight the plane passes through is cut (steps, waist slab,
 * hatched), the half landing is cut, the flight beyond is drawn in outline, the one in front of the plane is left out.
 */
/**
 * A flight (or the quarter landing) of a straight or L stair in a section that runs along it: cut when the plane passes
 * through it (steps, waist, hatched), in outline when it lies beyond; false when the plane crosses it.
 */
function flightSection(fl, z, V, wc, d, cutEls, fills, scale) {
  if (Math.abs(dot(fl.u, d)) < 0.99) return false;
  const ws = [fl.at(0, 0), fl.at(0, fl.w)].map(V.w), w0 = Math.min(...ws), w1 = Math.max(...ws);
  // the waist of the stair (stairs[].waist, else 120)
  const U = (x) => V.u(fl.at(x, fl.w / 2)), t = fl.waist ?? 120, z0 = z + fl.z;
  let poly;
  if (fl.landing) {
    poly = rectPoly(Math.min(U(0), U(fl.run)), z0 - t, Math.max(U(0), U(fl.run)), z0);
  } else {
    const tan = fl.riser / fl.going, tv = t * Math.sqrt(1 + tan * tan), n = fl.risers;
    const pts = [[U(0), z0]];
    for (let k = 0; k < n; k++) {
      pts.push([U(k * fl.going), z0 + (k + 1) * fl.riser]);
      if (k < n - 1) pts.push([U((k + 1) * fl.going), z0 + (k + 1) * fl.riser]);
    }
    // the soffit: parallel to the line of the inner corners of the steps, the waist (measured square to the slope)
    // under it, from the last riser down to where it meets the floor
    pts.push([U((n - 1) * fl.going), z0 + (n - 1) * fl.riser - tv]);
    pts.push([U(tv / tan), z0]);
    poly = ccw(pts);
  }
  if (wc >= w0 - 1 && wc <= w1 + 1) {
    cutEls.push({ depth: wc, segs: segsOfPoly(poly, L.cut) });
    fills.push({ type: 'hatch', boundary: poly, pattern: 'AR-CONC', scale: 0.05 * scale, layer: L.cutHatch });
  } else if (w0 > wc) {
    cutEls.push({ depth: w0, segs: segsOfPoly(poly, L.line) });
  }
  return true;
}

function stairSection(g, z, V, wc, d, cutEls, fills, scale) {
  if (Math.abs(dot(g.u, d)) < 0.99) return false;
  // b of the cut plane (constant along it, the flights being parallel to the cut)
  const pAny = mul(V.v, wc);
  const bCut = dot(pAny, g.n);
  if (bCut < g.b0 - 1 || bCut > g.b1 + 1) return false;
  const U = (a) => V.u(g.at(a, bCut));
  const t = 120;
  const tan = g.riser / g.going;
  const tv = t * Math.sqrt(1 + tan * tan);
  const aL = g.a0 + g.run;
  const zL = z + g.n1 * g.riser;
  const flight = (aStart, dirA, zStart, nRisers) => {
    // steps from aStart going dirA (+1 / -1 in a), rising nRisers risers from zStart; returns the profile polygon
    const pts = [[U(aStart), zStart]];
    for (let k = 0; k < nRisers; k++) {
      const a = aStart + dirA * k * g.going;
      pts.push([U(a), zStart + (k + 1) * g.riser]);
      if (k < nRisers - 1) pts.push([U(a + dirA * g.going), zStart + (k + 1) * g.riser]);
    }
    const aEnd = aStart + dirA * (nRisers - 1) * g.going;
    // the waist: parallel to the line of the inner corners of the steps, tv under it, down to the floor
    pts.push([U(aEnd), zStart + (nRisers - 1) * g.riser - tv]);
    pts.push([U(aStart + (dirA * tv) / tan), zStart]);
    return pts;
  };
  const wBand = (band) => {
    const ws = [g.at(g.a0, band[0]), g.at(g.a0, band[1])].map(V.w);
    return [Math.min(...ws), Math.max(...ws)];
  };
  const parts = [
    { band: g.f1, poly: flight(g.a0, 1, z, g.n1) },
    { band: g.f2, poly: flight(aL, -1, zL, g.n2) },
  ];
  for (const p of parts) {
    const [w0, w1] = wBand(p.band);
    const poly = ccw(p.poly);
    if (wc >= w0 - 1 && wc <= w1 + 1) {
      cutEls.push({ depth: wc, segs: segsOfPoly(poly, L.cut) });
      fills.push({ type: 'hatch', boundary: poly, pattern: 'AR-CONC', scale: 0.05 * scale, layer: L.cutHatch });
    } else if (w0 > wc) {
      cutEls.push({ depth: w0, segs: segsOfPoly(poly, L.line) });
    }
  }
  const land = rectPoly(Math.min(U(aL), U(g.a1)), zL - t, Math.max(U(aL), U(g.a1)), zL);
  cutEls.push({ depth: wc, sil: land, segs: segsOfPoly(land, L.cut) });
  fills.push({ type: 'hatch', boundary: land, pattern: 'AR-CONC', scale: 0.05 * scale, layer: L.cutHatch });
  return true;
}

/**
 * Section along a cut line from -> to (as the plan's section mark), looking to its left (default) or right.
 * at = drawing point of the left end of the cut at level ±0.000. With floors: every floor's walls and openings at
 * its level, the floor slabs (open over the stairwells, out over the balconies), U stairs cut along their flights,
 * parapets and the stair tower roof.
 */
export function buildSection(spec, opts = {}) {
  const B = buildBuilding(spec);
  const M0 = B[0].M;
  const scale = num(opts.scale ?? spec.scale ?? 100, 'scale', { positive: true });
  const a = pt(opts.from, 'from'), b = pt(opts.to, 'to');
  if (dist(a, b) < 1) throw new PlanError('from and to must differ');
  const d = unit(sub(b, a));
  const v = opts.look === 'right' ? mul(left(d), -1) : left(d);
  const V = viewOf(v);
  const H = M0.H;
  const F = H.foundation;
  const wc = V.w(a);
  const cu0 = Math.min(V.u(a), V.u(b)), cu1 = Math.max(V.u(a), V.u(b));
  const at = opts.at ? pt(opts.at, 'at') : [0, 0];
  const cutEls = [];
  const fills = [];
  const notes = [];
  // concrete cut solid (poché), as sections at 1:100 read best; beams of beam_depth under the slabs on the cut walls
  const conc = (boundary) => ({ type: 'hatch', boundary, ...(opts.poche === false ? { pattern: 'AR-CONC', scale: 0.05 * scale } : { pattern: 'SOLID' }), layer: L.cutHatch });
  const beamD = num(opts.beam_depth ?? spec.heights?.beam ?? 300, 'beam_depth', { min: 0 });
  const assumedBeam = opts.beam_depth === undefined && spec.heights?.beam === undefined;

  // Walls crossing the cut, floor by floor.
  const perFloor = B.map((f) => {
    const M = f.M, z = f.level, next = B[f.index + 1];
    const cutWalls = [];
    for (const w of M.walls) for (const s of w.segs) {
      const poly = segRect(s);
      const us = [];
      for (let i = 0; i < 4; i++) {
        const p = poly[i], q = poly[(i + 1) % 4];
        const wp = V.w(p) - wc, wq = V.w(q) - wc;
        if (Math.abs(wp) < 1e-9) us.push(V.u(p));
        if (wp * wq < 0) us.push(V.u(add(p, mul(sub(q, p), wp / (wp - wq)))));
      }
      if (us.length < 2) continue;
      const ua = Math.max(Math.min(...us), cu0), ub = Math.min(Math.max(...us), cu1);
      if (ub - ua < 1) continue;
      const wa = V.w(s.a), wb = V.w(s.b);
      if (Math.abs(wb - wa) < 1e-9) continue; // wall lying in the cut plane
      const along = ((wc - wa) / (wb - wa)) * s.L;
      const pAxis = add(s.a, mul(s.d, Math.max(0, Math.min(s.L, along))));
      const top = wallTopAt(M, s, pAxis);
      // a full-height wall under a floor stops at the underside of its slab
      const topCut = next && w.height === undefined ? top - next.slab : top;
      const op = M.openings.find((o) => o.s === s && along >= o.span.from - 0.5 && along <= o.span.to + 0.5);
      const base = f.index === 0 ? -F.depth + F.height : 0;
      // a full-height wall carries a beam under the slab (or roof) above it
      const beamBot = w.height === undefined && beamD > 0 ? Math.max(topCut - beamD, op ? op.head : -Infinity, base) : topCut;
      const ranges = op ? [[base, op.type === 'window' ? op.sill : M.H.floor], [op.head, beamBot]] : [[base, beamBot]];
      for (const [y0, y1] of ranges) {
        if (y1 - y0 < 1) continue;
        const poly2 = rectPoly(ua, z + y0, ub, z + y1);
        cutEls.push({ depth: wc, sil: poly2, segs: segsOfPoly(poly2, L.cut) });
        fills.push({ type: 'hatch', boundary: poly2, pattern: 'ANSI31', scale: 0.6 * scale, layer: L.cutHatch });
      }
      if (topCut - beamBot > 1) {
        const beam = rectPoly(ua, z + beamBot, ub, z + topCut);
        cutEls.push({ depth: wc, sil: beam, segs: segsOfPoly(beam, L.cut) });
        fills.push(conc(beam));
      }
      if (op) {
        const lt = Math.min(200, beamBot - op.head);
        if (lt > 50) fills.push(conc(rectPoly(ua, z + op.head, ub, z + op.head + lt)));
        if (op.type === 'window') {
          const um = (ua + ub) / 2;
          for (const du of [-15, 15]) fills.push({ type: 'line', from: [um + du, z + op.sill], to: [um + du, z + op.head], layer: L.glass });
        }
      }
      cutWalls.push({ ua, ub, top: z + top, s, low: w.height !== undefined && w.height < M.H.top - 1 });
      if (f.index > 0) continue;
      // Footing under the wall: lean concrete + footing.
      const cx = (ua + ub) / 2;
      const fw = Math.max(F.width, ub - ua);
      const foot = rectPoly(cx - fw / 2, -F.depth, cx + fw / 2, -F.depth + F.height);
      cutEls.push({ depth: wc, sil: foot, segs: segsOfPoly(foot, L.cut) });
      fills.push({ type: 'hatch', boundary: foot, pattern: 'AR-CONC', scale: 0.05 * scale, layer: L.cutHatch });
      if (F.lean > 0) {
        const lean = rectPoly(cx - fw / 2 - 100, -F.depth - F.lean, cx + fw / 2 + 100, -F.depth);
        cutEls.push({ depth: wc, segs: segsOfPoly(lean, L.line) });
        fills.push({ type: 'hatch', boundary: lean, pattern: 'AR-SAND', scale: 0.02 * scale, layer: L.cutHatch });
      }
    }
    cutWalls.sort((p, q) => p.ua - q.ua);
    return { f, cutWalls };
  });
  const cut0 = perFloor[0].cutWalls;
  if (!cut0.length) throw new PlanError('the cut line crosses no wall: put it across the building (the plan\'s section mark)');
  const uMin = cut0[0].ua, uMax = cut0[cut0.length - 1].ub;

  // Ground floor slab and fill between the walls.
  for (let i = 0; i + 1 < cut0.length; i++) {
    const u0 = cut0[i].ub, u1 = cut0[i + 1].ua;
    if (u1 - u0 < 10) continue;
    const slab = rectPoly(u0, H.floor - H.slab, u1, H.floor);
    cutEls.push({ depth: wc, sil: slab, segs: segsOfPoly(slab, L.cut) });
    fills.push(conc(slab));
    if (H.floor - H.slab > H.ground + 10) {
      fills.push({ type: 'hatch', boundary: rectPoly(u0, H.ground, u1, H.floor - H.slab), pattern: 'AR-SAND', scale: 0.03 * scale, layer: L.cutHatch });
    }
  }

  // Upper floor slabs: over the walls of the floor below and this one, out over balconies, open over stairwells.
  let uSpanLo = uMin, uSpanHi = uMax;
  for (const { f, cutWalls } of perFloor.slice(1)) {
    const below = perFloor[f.index - 1].cutWalls;
    const walls2 = [...below, ...cutWalls];
    if (!walls2.length) continue;
    let lo = Math.min(...walls2.map((c) => c.ua)), hi = Math.max(...walls2.map((c) => c.ub));
    (f.spec.balconies || []).forEach((bc) => {
      const r = cutThrough([pt(bc.region[0], 'balcony'), pt(bc.region[1], 'balcony')], V, wc, -Infinity, Infinity);
      if (!r) return;
      lo = Math.min(lo, r[0]);
      hi = Math.max(hi, r[1]);
      // railing post at the free end, cut
      const rail = num(bc.railing ?? 1100, 'railing', { positive: true });
      for (const uEnd of [r[0], r[1]]) {
        if (uEnd > Math.min(...walls2.map((c) => c.ua)) - 1 && uEnd < Math.max(...walls2.map((c) => c.ub)) + 1) continue;
        const post = rectPoly(uEnd - (uEnd === r[0] ? 0 : 50), f.level, uEnd + (uEnd === r[0] ? 50 : 0), f.level + rail);
        cutEls.push({ depth: wc, sil: post, segs: segsOfPoly(post, L.cut) });
      }
    });
    const holes = [];
    for (const st of perFloor[f.index - 1].f.spec.stairs.filter((x) => x.type === 'u')) {
      const r = cutThrough([pt(st.region[0], 'stair'), pt(st.region[1], 'stair')], V, wc, -Infinity, Infinity);
      if (r) holes.push(r);
    }
    // the wells of the straight, L and spiral stairs below
    for (const b of f.spec.wells_below || []) {
      const r = cutThrough([[b[0], b[1]], [b[2], b[3]]], V, wc, -Infinity, Infinity);
      if (r) holes.push(r);
    }
    for (const [u0, u1] of uncovered(lo, hi, holes)) {
      const slab = rectPoly(u0, f.level - f.slab, u1, f.level);
      cutEls.push({ depth: wc, sil: slab, segs: segsOfPoly(slab, L.cut) });
      fills.push(conc(slab));
    }
    uSpanLo = Math.min(uSpanLo, lo);
    uSpanHi = Math.max(uSpanHi, hi);
  }

  // Stairs going up from each floor, cut along their flights.
  for (const { f } of perFloor) {
    (f.spec.stairs || []).filter((st) => st.type === 'u').forEach((st, i) => {
      const r = cutThrough([pt(st.region[0], 'stair'), pt(st.region[1], 'stair')], V, wc, -Infinity, Infinity);
      if (!r) return;
      const g = uStairGeom(st, f.height, `floors[${f.index}].stairs[${i}]`);
      if (!stairSection(g, f.level, V, wc, d, cutEls, fills, scale)) notes.push(`the cut crosses the stair of ${f.name ?? 'the floor'} across its flights: drawn as the open stairwell only`);
    });
    // straight and L stairs: the flights and landings the plane runs along
    for (const fl of straightFlights(f.spec.stairs, f.height)) {
      if (!cutThrough([[fl.box[0], fl.box[1]], [fl.box[2], fl.box[3]]], V, wc, -Infinity, Infinity)) continue;
      if (!flightSection(fl, f.level, V, wc, d, cutEls, fills, scale)) notes.push(`the cut crosses a flight of ${f.name ?? 'the floor'} across it: drawn as the open stairwell only`);
    }
  }

  // Roofs cut by the plane (parapets on the outer cut walls of their own floor).
  let roofTop = Math.max(...perFloor.flatMap((p) => p.cutWalls.map((c) => c.top)));
  const roofList = B.flatMap((f) => f.M.roofs);
  for (const R of roofList) {
    const rf = roofElement(R, V);
    if (wc < rf.w0 - R.overhang || wc > rf.w1 + R.overhang) continue;
    const tan = Math.tan(R.pitch * DEG), tv = R.thickness / Math.cos(R.pitch * DEG);
    const u0 = Math.max(rf.u0, cu0 - R.overhang), u1 = Math.min(rf.u1, cu1 + R.overhang);
    const own = (perFloor[R.floor ?? 0]?.cutWalls ?? cut0).filter((c) => !c.low);
    if (R.type === 'flat') {
      const slab = rectPoly(u0, R.base, u1, R.base + R.thickness);
      cutEls.push({ depth: wc, sil: slab, segs: segsOfPoly(slab, L.cut) });
      fills.push(conc(slab));
      if (R.parapet > 0 && own.length) for (const cw of [own[0], own[own.length - 1]]) {
        const par = rectPoly(cw.ua, R.base + R.thickness, cw.ub, R.base + R.thickness + R.parapet);
        cutEls.push({ depth: wc, sil: par, segs: segsOfPoly(par, L.cut) });
        fills.push({ type: 'hatch', boundary: par, pattern: 'ANSI31', scale: 0.6 * scale, layer: L.cutHatch });
      }
      roofTop = Math.max(roofTop, R.base + R.thickness + R.parapet);
    } else if (R.type === 'hip') {
      // A hip roof cut anywhere: it rises from both eaves at the pitch up to the height the cut reaches (its distance
      // to the nearer of the two other eaves), flat between: the profile of the slopes the plane crosses.
      const U0 = rf.u0 + R.overhang, U1 = rf.u1 - R.overhang;
      const cap = Math.max(0, Math.min(wc - rf.w0, rf.w1 - wc, (U1 - U0) / 2));
      const eaveY = R.base - R.overhang * tan;
      let hy = R.base + cap * tan;
      let prof = [[rf.u0, eaveY], [U0 + cap, hy], ...(U1 - cap > U0 + cap + 1 ? [[U1 - cap, hy]] : []), [rf.u1, eaveY]];
      if (R.pitch_end !== undefined) {
        // two pitches: the top along the cut from the planes, its corners kept
        const at = (u) => [u * V.r[0] + wc * V.v[0], u * V.r[1] + wc * V.v[1]];
        const N = 400, pts = [];
        for (let i = 0; i <= N; i++) {
          const u = rf.u0 + ((rf.u1 - rf.u0) * i) / N, z = roofTopAt(R, at(u));
          if (z !== null) pts.push([u, z]);
        }
        prof = pts.filter((q, i) => i === 0 || i === pts.length - 1 || Math.abs((pts[i + 1][1] - q[1]) / (pts[i + 1][0] - q[0]) - (q[1] - pts[i - 1][1]) / (q[0] - pts[i - 1][0])) > 1e-6);
        hy = Math.max(...prof.map((q) => q[1]));
      }
      for (let i = 0; i + 1 < prof.length; i++) {
        const pa = prof[i], pb = prof[i + 1];
        const quad = ccw([pa, pb, [pb[0], pb[1] - tv], [pa[0], pa[1] - tv]]);
        cutEls.push({ depth: wc, sil: quad, segs: segsOfPoly(quad, L.cut) });
        fills.push({ type: 'hatch', boundary: quad, pattern: 'SOLID', layer: L.cutHatch });
      }
      roofTop = Math.max(roofTop, hy);
    } else if (rf.alongU) {
      // The plane runs parallel to the ridge: the roof is cut along one height.
      const wm = (rf.w0 + rf.w1) / 2;
      const h = R.base + ((rf.w1 - rf.w0) / 2 - Math.abs(wc - wm)) * tan;
      const band = rectPoly(u0, h - tv, u1, h);
      cutEls.push({ depth: wc, sil: band, segs: segsOfPoly(band, L.cut) });
      fills.push({ type: 'hatch', boundary: band, pattern: 'SOLID', layer: L.cutHatch });
      roofTop = Math.max(roofTop, h);
    } else {
      // The plane runs across the ridge: both slopes in profile.
      const um = (rf.u0 + rf.u1) / 2;
      const eaveY = R.base - R.overhang * tan;
      const topY = R.base + ((rf.u1 - rf.u0 - 2 * R.overhang) / 2) * tan;
      for (const [pa, pb] of [[[rf.u0, eaveY], [um, topY]], [[um, topY], [rf.u1, eaveY]]]) {
        const quad = ccw([pa, pb, [pb[0], pb[1] - tv], [pa[0], pa[1] - tv]]);
        cutEls.push({ depth: wc, sil: quad, segs: segsOfPoly(quad, L.cut) });
        fills.push({ type: 'hatch', boundary: quad, pattern: 'SOLID', layer: L.cutHatch });
      }
      roofTop = Math.max(roofTop, topY);
    }
  }

  // Porch: columns outside the cut walls stand on the floor slab, which runs out to their outer faces (cut when the
  // plane passes between the columns, else seen beyond), with the plinth face down to the ground.
  const edges = { lo: uMin, hi: uMax };
  for (const sd of ['lo', 'hi']) {
    const cols = M0.columns.filter((c) => (sd === 'lo' ? Math.max(...c.poly.map(V.u)) < uMin : Math.min(...c.poly.map(V.u)) > uMax));
    if (!cols.length) continue;
    const us = cols.flatMap((c) => c.poly.map(V.u)), ws = cols.flatMap((c) => c.poly.map(V.w));
    const edge = sd === 'lo' ? Math.min(...us) : Math.max(...us);
    const [p0, p1] = sd === 'lo' ? [edge, uMin] : [uMax, edge];
    const slab = rectPoly(p0, H.floor - H.slab, p1, H.floor);
    if (wc >= Math.min(...ws) && wc <= Math.max(...ws)) {
      cutEls.push({ depth: wc, sil: slab, segs: segsOfPoly(slab, L.cut) });
      fills.push(conc(slab));
      if (H.floor - H.slab > H.ground + 10) {
        fills.push({ type: 'hatch', boundary: rectPoly(p0, H.ground, p1, H.floor - H.slab), pattern: 'AR-SAND', scale: 0.03 * scale, layer: L.cutHatch });
      }
    } else {
      cutEls.push({ depth: wc + 1, segs: [{ a: [p0, H.floor], b: [p1, H.floor], layer: L.line }] });
    }
    cutEls.push({ depth: wc, segs: [{ a: [edge, H.ground], b: [edge, H.floor], layer: L.cut }] });
    edges[sd] = edge;
  }
  // The drawing spans the cut walls, the porch, the balconies and the roofs cut by the plane (eaves overhangs).
  const cutRoofs = roofList.map((R) => roofElement(R, V)).filter((rf) => wc >= rf.w0 - rf.R.overhang && wc <= rf.w1 + rf.R.overhang);
  const uLo = Math.min(edges.lo, uSpanLo, ...cutRoofs.map((rf) => Math.max(rf.u0, cu0 - rf.R.overhang)));
  const uHi = Math.max(edges.hi, uSpanHi, ...cutRoofs.map((rf) => Math.min(rf.u1, cu1 + rf.R.overhang)));

  // What is seen beyond the cut, floor by floor: wall faces, columns and their openings (thin lines).
  const beyondEls = [];
  for (const { f } of perFloor) {
    const M = f.M, z = f.level;
    for (const pc of piecesByHeight(faceCandidates(M, V, wc), uLo, uHi)) {
      const top = pc.c.top;
      const segs = [
        { a: [pc.u0, z + M.H.floor], b: [pc.u0, z + top], layer: L.line }, { a: [pc.u1, z + M.H.floor], b: [pc.u1, z + top], layer: L.line },
        { a: [pc.u0, z + top], b: [pc.u1, z + top], layer: L.line },
      ];
      beyondEls.push({ depth: pc.depth, sil: rectPoly(pc.u0, z + M.H.floor, pc.u1, z + top), segs });
      if (pc.c.kind !== 'wall') continue;
      for (const op of M.openings.filter((o) => o.s === pc.c.s)) {
        const ua = V.u(add(op.s.a, mul(op.s.d, op.span.from))), ub = V.u(add(op.s.a, mul(op.s.d, op.span.to)));
        const uA = Math.max(Math.min(ua, ub), pc.u0), uB = Math.min(Math.max(ua, ub), pc.u1);
        if (uB - uA >= 10) beyondEls.push({ depth: pc.depth - 0.01, segs: openingLines(op, uA, uB, z + op.sill, z + op.head, L.line) });
      }
    }
  }
  const elements = [...beyondEls, ...cutEls].sort((p, q) => q.depth - p.depth);
  const X = (u) => at[0] + (u - uMin);
  const Y = (y) => at[1] + y;
  const ents = [];
  const drawn = hiddenLines(elements);
  for (const l of drawn) ents.push({ type: 'line', from: P([X(l.a[0]), Y(l.a[1])]), to: P([X(l.b[0]), Y(l.b[1])]), layer: l.layer });
  for (const fl of fills) {
    if (fl.type === 'hatch') ents.push({ ...fl, boundary: fl.boundary.map((q) => P([X(q[0]), Y(q[1])])) });
    else ents.push({ ...fl, from: P([X(fl.from[0]), Y(fl.from[1])]), to: P([X(fl.to[0]), Y(fl.to[1])]) });
  }

  // Ground outside the building.
  for (const [g0, g1] of [[X(edges.lo) - 15 * scale, X(edges.lo)], [X(edges.hi), X(edges.hi) + 15 * scale]]) {
    ents.push({ type: 'line', from: P([g0, Y(H.ground)]), to: P([g1, Y(H.ground)]), layer: L.outline });
    ents.push({ type: 'hatch', boundary: [P([g0, Y(H.ground)]), P([g1, Y(H.ground)]), P([g1, Y(H.ground) - 3 * scale]), P([g0, Y(H.ground) - 3 * scale])], pattern: 'EARTH', scale: 0.15 * scale, layer: L.cutHatch });
  }

  // Room names between the cut walls of each floor, above the door and window heads when there is room for them.
  const roomsOut = [];
  for (const { f, cutWalls } of perFloor) {
    const M = f.M, z = f.level;
    const headMax = Math.max(M.H.floor, ...M.openings.map((o) => o.head));
    const yRoom = M.H.top - headMax >= 2 * 2.5 * scale ? (headMax + M.H.top - (B[f.index + 1]?.slab ?? 0)) / 2 : M.H.floor + 1400;
    const full = cutWalls.filter((c) => !c.low);
    for (let i = 0; i + 1 < full.length; i++) {
      const u0 = full[i].ub, u1 = full[i + 1].ua;
      if (u1 - u0 < 600) continue;
      const um = (u0 + u1) / 2;
      const pPlan = add(a, mul(V.r, um - V.u(a)));
      const room = roomAt(M, pPlan);
      if (!room || room.label === false) continue;
      roomsOut.push(B.length > 1 ? `${f.name}: ${room.name}` : room.name);
      // the room's ceiling (from its finishes): drop bands at the walls, hangers up to the slab; finish codes
      const cl = opts.ceilings?.[f.index]?.[room.name];
      const tagBoxes = [], ceilSegs = [];
      let yName = yRoom, yCeil = M.H.top - (B[f.index + 1]?.slab ?? 0);
      if (cl?.level) {
        const drop = cl.drop && u1 - u0 > 2 * cl.drop.width + 600 ? cl.drop : null;
        const low = cl.level - (drop?.depth ?? 0);
        const pts = drop
          ? [[u0, low], [u0 + drop.width, low], [u0 + drop.width, cl.level], [u1 - drop.width, cl.level], [u1 - drop.width, low], [u1, low]]
          : [[u0, cl.level], [u1, cl.level]];
        ents.push({ type: 'polyline', points: pts.map((q) => P([X(q[0]), Y(z + q[1])])), layer: L.ceiling });
        for (let k = 1; k < pts.length; k++) ceilSegs.push({ a: [pts[k - 1][0], z + pts[k - 1][1]], b: [pts[k][0], z + pts[k][1]] });
        const under = M.H.top - (B[f.index + 1]?.slab ?? 120);
        if (under - cl.level > 50) {
          const n = Math.max(1, Math.round((u1 - u0) / 1200));
          for (let k = 0; k < n; k++) {
            const uk = u0 + ((k + 0.5) * (u1 - u0)) / n;
            const yk = drop && (uk < u0 + drop.width || uk > u1 - drop.width) ? low : cl.level;
            ents.push({ type: 'line', from: P([X(uk), Y(z + yk)]), to: P([X(uk), Y(z + under)]), layer: L.ceiling });
          }
        }
        // the name well under the ceiling and its tag, clear of both
        yName = Math.min(yRoom, low - 9 * scale);
        yCeil = cl.level;
        if (u1 - u0 > 50 * scale) {
          for (const tag of [cl.code && tagSym(cl.code, [X(u0) + 9 * scale, Y(z + low) - 3.2 * scale], scale, L.note), cl.floor_code && tagSym(cl.floor_code, [X(u0) + 9 * scale, Y(z) + 3.2 * scale], scale, L.note)]) {
            if (!tag) continue;
            ents.push(tag);
            tagBoxes.push(tag.box ?? [tag.at[0] - 5 * scale, tag.at[1] - 2.5 * scale, tag.at[0] + 5 * scale, tag.at[1] + 2.5 * scale]);
          }
        }
      }
      // the name clear of what is seen beyond the cut (door and window outlines, wall ends, the stair) and of the
      // tags: the free place nearest to the middle of the room, between the floor and the ceiling; in two lines
      // where one line finds no free place (between two doors, say), then in smaller letters (beside a door)
      const name = String(room.name);
      const near = [...drawn, ...ceilSegs].filter((l) => Math.max(l.a[0], l.b[0]) > u0 && Math.min(l.a[0], l.b[0]) < u1 && Math.max(l.a[1], l.b[1]) > z && Math.min(l.a[1], l.b[1]) < z + M.H.top);
      const place = (lines, th) => {
        const nw = Math.max(...lines.map((l) => [...l].length), 4) * 0.85 * th + 2 * scale, nh = (lines.length - 1) * 1.6 * th + th + 1.8 * scale;
        const free = (u, y) => {
          const bx = [u - nw / 2, z + y - nh / 2, u + nw / 2, z + y + nh / 2];
          return !near.some((l) => segHitsBox(l.a, l.b, bx)) && !tagBoxes.some((t) => X(bx[0]) < t[2] && t[0] < X(bx[2]) && Y(bx[1]) < t[3] && t[1] < Y(bx[3]));
        };
        if (free(um, yName)) return { u: um, y: yName, lines, th };
        const yLo = M.H.floor + 2 * scale + nh / 2, yHi = yCeil - nh / 2, uLoN = u0 + nw / 2, uHiN = u1 - nw / 2;
        let best = null;
        for (let i = -80; i <= 80; i++) for (let j = -30; j <= 30; j++) {
          const u = um + i * scale, y = yName + j * scale, cost = Math.abs(i) + 1.2 * Math.abs(j);
          if (u < uLoN || u > uHiN || y < yLo || y > yHi || (best && cost >= best.cost) || !free(u, y)) continue;
          best = { u, y, cost, lines, th };
        }
        return best;
      };
      const words = name.split(' ');
      let cutAt = 1;
      for (let k = 1; k < words.length; k++) if (Math.abs(words.slice(0, k).join(' ').length - name.length / 2) < Math.abs(words.slice(0, cutAt).join(' ').length - name.length / 2)) cutAt = k;
      const two = words.length > 1 ? [words.slice(0, cutAt).join(' '), words.slice(cutAt).join(' ')] : null;
      const at2 = place([name], 2.5 * scale) ?? (two && place(two, 2.5 * scale)) ?? place([name], 2 * scale) ?? (two && place(two, 2 * scale)) ?? { u: um, y: yName, lines: [name], th: 2.5 * scale };
      at2.lines.forEach((line, k) => ents.push({
        type: 'text', text: line, at: P([X(at2.u), Y(z + at2.y + ((at2.lines.length - 1) / 2 - k) * 1.6 * at2.th)]), height: at2.th, align: 'middle_center', layer: L.text, style: TEXT_STYLE,
      }));
    }
  }

  // Levels, height chain, grids, title.
  let heights;
  if (B.length === 1) {
    const ops = M0.openings.filter((o) => cut0.some((c) => c.s === o.s));
    heights = [-F.depth, H.ground, H.floor, ...ops.map((o) => o.head), H.top, roofTop];
  } else {
    heights = [-F.depth, H.ground, ...B.map((f) => f.level), Math.max(...perFloor.flatMap((p) => p.cutWalls.map((c) => c.top))), roofTop];
  }
  const uniq = [...new Set(heights.map((x) => Math.round(x)))].sort((p, q) => p - q);
  // levels on both sides: a thin line out from the building to each mark, so it reads which floor it gives
  const xDimL = Math.min(X(uMin) - 18 * scale, X(uLo) - 10 * scale);
  const xr = X(uHi) + 8 * scale, xl = xDimL - 14 * scale;
  for (const lv of spaced(uniq.filter((x) => x >= H.ground - 1), 3.2 * scale)) {
    ents.push({ type: 'line', from: P([X(uHi) + 1.5 * scale, Y(lv)]), to: P([xr, Y(lv)]), layer: L.symbol });
    levelMark(xr, Y(lv), fmtLevel(lv), scale, ents);
    ents.push({ type: 'line', from: P([X(uLo) - 1.5 * scale, Y(lv)]), to: P([xl, Y(lv)]), layer: L.symbol });
    levelMark(xl, Y(lv), fmtLevel(lv), scale, ents, 'left');
  }
  ents.push({
    type: 'dim_chain', points: uniq.map((lv) => P([X(uLo), Y(lv)])), direction: 'vertical', at: P([xDimL, Y(uniq[0])]),
    style: dimStyleName(scale), layer: L.dims, total: uniq.length > 2,
  });
  const yGrid = Y(-F.depth - F.lean) - 8 * scale;
  gridMarks(M0, V, X, yGrid, scale, ents, (u) => u >= edges.lo - 1 && u <= edges.hi + 1);
  const label = opts.label ?? 'A';
  titleBlock(opts.title ?? `${(opts.language ?? getDrawingLanguage()) === 'en' ? 'SECTION' : 'MẶT CẮT'} ${label}-${label}`, (X(uLo) + X(uHi)) / 2, yGrid - 9 * 4.5 * scale - 8 * scale, scale, ents);
  return {
    entities: ents, rooms: roomsOut, levels: uniq, cut_walls: perFloor.reduce((s2, p) => s2 + p.cutWalls.length, 0),
    assumed: [
      ...buildingAssumed(spec, B), ...foundationAssumptions(spec),
      ...(assumedBeam && beamD > 0 ? [{ item: 'heights.beam', value: beamD, note: 'beams under the slabs on the cut walls (poché)' }] : []),
    ],
    notes: notes.length ? notes : undefined,
  };
}
