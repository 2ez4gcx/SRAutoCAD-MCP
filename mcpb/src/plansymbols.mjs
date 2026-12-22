// The plan symbols of SketchUp MCP plan_symbols (its JSON file) as blocks and inserts for AutoCAD: one block per kind of
// piece, one insert per piece at its place, turn and mirror, on its layer. Two common points put the model on the plan
// (alignment). When the model changes, only the pieces that changed are drawn again (symbolUpdate): what the drawing was
// given last time, what stands in it now and what the model says now are compared, so a piece moved, erased or copied
// by hand in the drawing stays as the user left it.
import { createHash } from 'node:crypto';
import { PlanError } from './plan.mjs';

const BAD = /[<>\\/":;?*|,=`]/g;

/** A block or layer name AutoCAD takes: no reserved characters, no ends of spaces, at most 255 characters. */
export function cadName(s, fallback = 'SYMBOL') {
  const n = String(s ?? '').replace(BAD, '_').replace(/\s+/g, ' ').trim().slice(0, 255);
  return n || fallback;
}

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const r1 = (v) => Math.round(v * 10) / 10;
const r4 = (v) => Math.round(v * 10000) / 10000;
const r3 = (v) => Math.round(v * 1000) / 1000;
/** A point turned about the origin (degrees); right angles are exact. */
function turned(p, a) {
  const q = ((a % 360) + 360) % 360;
  const [c, s] = q === 0 ? [1, 0] : q === 90 ? [0, 1] : q === 180 ? [-1, 0] : q === 270 ? [0, -1] : [Math.cos((q * Math.PI) / 180), Math.sin((q * Math.PI) / 180)];
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
}
const pt = (p) => Array.isArray(p) && p.length >= 2 && num(p[0]) && num(p[1]);
/** Points of the model on the drawing: turned about the origin of the model (rotation, degrees), then moved (offset). */
export function placer({ offset, rotation } = {}) {
  const [dx, dy] = pt(offset) ? offset : [0, 0], rot = num(rotation) ? rotation : 0;
  return (p) => { const q = turned(p, rot); return [r3(q[0] + dx), r3(q[1] + dy)]; };
}

/** The entity specs of a symbol, as define_block takes them: what is not a known drawable spec is left out. */
function symbolEntities(list, layerOf) {
  const out = [];
  let dropped = 0;
  for (const e of Array.isArray(list) ? list : []) {
    if (!e || typeof e !== 'object') { dropped++; continue; }
    const layer = e.layer && e.layer !== '0' ? layerOf(e.layer) : '0';
    if ((e.type === 'polyline' || e.type === 'lwpolyline') && Array.isArray(e.points)) {
      const points = e.points.filter(pt).map((p) => [p[0], p[1]]);
      if (points.length < 2) { dropped++; continue; }
      out.push({ type: 'polyline', points, closed: !!e.closed, ...(Array.isArray(e.bulges) ? { bulges: e.bulges } : {}), layer });
    } else if (e.type === 'line' && pt(e.from) && pt(e.to)) {
      out.push({ type: 'line', from: [e.from[0], e.from[1]], to: [e.to[0], e.to[1]], layer });
    } else if (e.type === 'circle' && pt(e.center) && num(e.radius) && e.radius > 0) {
      out.push({ type: 'circle', center: [e.center[0], e.center[1]], radius: e.radius, layer });
    } else if (e.type === 'arc' && pt(e.center) && num(e.radius) && num(e.start_angle) && num(e.end_angle)) {
      out.push({ type: 'arc', center: [e.center[0], e.center[1]], radius: e.radius, start_angle: e.start_angle, end_angle: e.end_angle, layer });
    } else dropped++;
  }
  return { entities: out, dropped };
}

/**
 * Where the model goes on the plan, from common points: {model: [[x, y], [x, y]], plan: [[x, y], [x, y]]}, the same two
 * places (two grid crossings, two corners of the building) in the model and in the drawing. Returns {rotation (degrees),
 * offset [dx, dy] (after the turn about the origin), error (mm: how far the two points miss), notes}. One pair gives the
 * offset, with rotation (degrees) when the model is turned. Two pairs whose distances do not agree are not the same places:
 * an error, with the scale when it looks like a unit (inches, metres).
 */
export function alignment({ model, plan, rotation = null } = {}) {
  const ok = (l) => Array.isArray(l) && (l.length === 1 || l.length === 2) && l.every(pt);
  if (!ok(model) || !ok(plan) || model.length !== plan.length)
    throw new PlanError('align: give model and plan the same one or two points each, [x, y]: {model: [[0, 0], [8000, 0]], plan: [[1200, 500], [9200, 500]]}');
  const notes = [];
  let rot = num(rotation) ? rotation : 0;
  if (model.length === 2) {
    const [a, b] = model, [c, d] = plan;
    const lm = Math.hypot(b[0] - a[0], b[1] - a[1]), lp = Math.hypot(d[0] - c[0], d[1] - c[1]);
    const far = Math.max(lm, lp);
    if (far < 500 || !lm || !lp) throw new PlanError(`align: the two points are ${Math.round(Math.min(lm, lp))} mm apart: take two places far from each other (the ends of a facade, two grid crossings)`);
    if (Math.abs(lm - lp) > Math.max(20, lp * 0.002)) {
      const k = lp / lm;
      const unit = [[25.4, 'inches'], [1 / 25.4, 'mm on a plan in inches'], [1000, 'metres'], [0.001, 'mm on a plan in metres'], [10, 'cm'], [0.1, 'mm on a plan in cm']].find(([v]) => Math.abs(k / v - 1) < 0.01);
      throw new PlanError(`align: the two points are ${Math.round(lm)} mm apart in the model and ${Math.round(lp)} on the plan (${unit ? `the model looks like ${unit[1]}` : 'they are not the same two places, or one was read wrong'}): nothing was moved`);
    }
    rot = ((Math.atan2(d[1] - c[1], d[0] - c[0]) - Math.atan2(b[1] - a[1], b[0] - a[0])) * 180) / Math.PI;
  }
  rot = ((rot % 360) + 360) % 360;
  // points read a few mm off must not leave the furniture a hair off the square
  const square = Math.round(rot / 90) * 90;
  if (Math.abs(rot - square) > 1e-6 && Math.abs(rot - square) < 0.1) notes.push(`turn ${r3(rot)}° taken as ${square % 360}°`);
  if (Math.abs(rot - square) < 0.1) rot = square % 360;
  const mid = (l) => [l.reduce((t, p) => t + p[0], 0) / l.length, l.reduce((t, p) => t + p[1], 0) / l.length];
  const m = turned(mid(model), rot), q = mid(plan);
  const offset = [q[0] - m[0], q[1] - m[1]];
  const error = Math.max(...model.map((p, i) => {
    const t = turned(p, rot);
    return Math.hypot(t[0] + offset[0] - plan[i][0], t[1] + offset[1] - plan[i][1]);
  }));
  if (error > 1) notes.push(`the two points miss by ${r1(error)} mm: the difference is shared between them`);
  return { rotation: rot, offset: offset.map(r3), error: r1(error), notes };
}

/**
 * Blocks and inserts from the data of plan_symbols.
 * opts: prefix (put before every block name, so pieces of two models never share a name), offset [dx, dy] (moves every
 * insert), rotation (degrees about the origin of the model, before the offset), layers {from: to} (renames layers: the default layers, tag names or A-FURN-CUT), tag_layers (the tag of the
 * model as the layer of its pieces, where it has one), only [symbol names] (just these kinds), nameFor(name, shape code)
 * (the name to use where another file drew another shape under this one).
 */
export function planSymbolBlocks(data, opts = {}) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.symbols) || !Array.isArray(data.instances))
    throw new Error('not a plan_symbols file: it has no symbols and instances');
  const warnings = [];
  if (data.unit && String(data.unit).toLowerCase() !== 'mm') warnings.push(`the file is in ${data.unit}, not mm: check the size after the insert`);
  const prefix = opts.prefix ?? '';
  const rename = opts.layers ?? {};
  const layerOf = (l) => cadName(rename[l] ?? l, 'A-FURN');
  const [dx, dy] = pt(opts.offset) ? opts.offset : [0, 0];
  const rot = num(opts.rotation) ? opts.rotation : 0;
  const only = Array.isArray(opts.only) && opts.only.length ? new Set(opts.only) : null;

  const names = new Map();
  const used = new Set();
  const blocks = [];
  let dropped = 0;
  for (const s of data.symbols) {
    if (!s || !s.name || (only && !only.has(s.name))) continue;
    if (names.has(s.name)) { warnings.push(`symbol ${s.name} is in the file twice: the first is used`); continue; }
    // two names that become the same once cleaned get a number
    const r = symbolEntities(s.entities, layerOf);
    dropped += r.dropped;
    if (!r.entities.length) {
      // AutoCAD takes no empty block: the kind and its pieces are left out
      warnings.push(`symbol ${s.name} has nothing to draw: it and its pieces are left out`);
      names.set(s.name, null);
      continue;
    }
    let n = cadName(prefix + s.name);
    for (let i = 2; used.has(n.toUpperCase()); i++) n = cadName(`${prefix}${s.name}_${i}`);
    const base = pt(s.base) ? [s.base[0], s.base[1]] : [0, 0];
    n = opts.nameFor?.(n, shapeCode({ base, entities: r.entities })) ?? n;
    used.add(n.toUpperCase());
    names.set(s.name, n);
    blocks.push({
      name: n, base, entities: r.entities,
      description: [s.label, Array.isArray(s.size) ? s.size.map((v) => Math.round(v)).join('x') : null].filter(Boolean).join(' ').slice(0, 250) || undefined,
    });
  }
  if (dropped) warnings.push(`${dropped} entities of the symbols were not lines, polylines, circles or arcs and were left out`);

  const inserts = [];
  const counts = new Map();
  const byLayer = {};
  let missing = 0;
  for (const it of data.instances) {
    if (!it || (only && !only.has(it.symbol))) continue;
    const name = names.get(it.symbol);
    if (name === null) continue;
    if (!name || !pt(it.at)) { missing++; continue; }
    const layer = layerOf(opts.tag_layers && it.tag ? it.tag : (it.layer ?? 'A-FURN'));
    // the scale as the file gives it: a mirrored piece is [1, -1] with its turn worked out for that
    const scale = Array.isArray(it.scale) && it.scale.length >= 2 && it.scale.every(num) && it.scale[0] && it.scale[1]
      ? [it.scale[0], it.scale[1]] : num(it.scale) && it.scale ? it.scale : 1;
    // a turn of the whole model adds to the turn of the piece, mirrored or not (the mirror comes first in an insert)
    const at = turned(it.at, rot);
    const turn = (num(it.rotation) ? it.rotation : 0) + rot;
    inserts.push({ type: 'block', name, at: [r3(at[0] + dx), r3(at[1] + dy)], rotation: rot ? r4(((turn % 360) + 360) % 360) : turn, scale, layer });
    counts.set(name, (counts.get(name) ?? 0) + 1);
    byLayer[layer] = (byLayer[layer] ?? 0) + 1;
  }
  if (missing) warnings.push(`${missing} pieces name no symbol of the file or have no place, and were left out`);
  const used2 = blocks.filter((b) => counts.has(b.name));
  if (used2.length < blocks.length) warnings.push(`${blocks.length - used2.length} symbols have no piece: defined, not inserted`);

  const layers = new Set(Object.keys(byLayer));
  for (const b of blocks) for (const e of b.entities) if (e.layer !== '0') layers.add(e.layer);
  return {
    blocks, inserts, layers: [...layers],
    summary: {
      symbols: blocks.length, pieces: inserts.length, by_layer: byLayer,
      by_symbol: [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
      unnamed: Array.isArray(data.unnamed) && data.unnamed.length ? data.unnamed.reduce((s, u) => s + (u.count ?? 1), 0) : undefined,
    },
    warnings,
  };
}

// ---------------------------------------------------------------- the model changed: only what changed is drawn again

/** What a block draws, as a short code: a kind whose code changed has another shape in the model now. */
export const shapeCode = (b) => createHash('sha1').update(JSON.stringify([b.base, b.entities])).digest('hex').slice(0, 10);

const scaleOf = (s) => (Array.isArray(s) ? [s[0], s[1] ?? s[0]] : num(s) ? [s, s] : [1, 1]);
const keyOf = (name) => String(name).toUpperCase();
const place = (i) => ({ name: i.name, at: [i.at[0], i.at[1]], rotation: i.rotation ?? 0, scale: scaleOf(i.scale), layer: i.layer });

/** The pieces of a view as they are kept with it: names and layers once, a row [name, x, y, turn, sx, sy, layer] per piece. */
export function packPieces(inserts) {
  const names = [], layers = [];
  const idx = (l, v) => (l.includes(v) ? l.indexOf(v) : l.push(v) - 1);
  return { names, layers, rows: inserts.map((i) => [idx(names, i.name), i.at[0], i.at[1], i.rotation ?? 0, ...scaleOf(i.scale), idx(layers, i.layer)]) };
}
export function unpackPieces(p) {
  if (!p || !Array.isArray(p.rows)) return null;
  return p.rows.map(([n, x, y, rotation, sx, sy, l]) => ({ name: p.names[n], at: [x, y], rotation, scale: [sx, sy], layer: p.layers[l] }));
}

const turnGap = (a, b) => {
  const d = (((a - b) % 360) + 360) % 360;
  return Math.min(d, 360 - d);
};
const gap = (a, b) => Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]);
/** The same piece at the same place: within 1 mm and 0.2 degrees, the same mirror and size (and layer, when asked). */
const stands = (a, b, layer) => gap(a, b) <= 1 && turnGap(a.rotation, b.rotation) <= 0.2
  && Math.abs(a.scale[0] - b.scale[0]) < 1e-3 && Math.abs(a.scale[1] - b.scale[1]) < 1e-3 && (!layer || String(a.layer).toUpperCase() === String(b.layer).toUpperCase());

/**
 * The pieces of two lists in pairs: those that stand the same (same), then of what is left the nearest of one kind
 * (moved: another place, turn, mirror or layer), then two kinds at one place (swapped); the rest is only in a or in b.
 */
export function matchPieces(a, b, { layer = true, swap = true } = {}) {
  const same = [], moved = [], swapped = [];
  const groups = new Map();
  const put = (l, side) => l.forEach((x) => {
    const k = keyOf(x.name);
    if (!groups.has(k)) groups.set(k, [[], []]);
    groups.get(k)[side].push(x);
  });
  put(a, 0);
  put(b, 1);
  let onlyA = [], onlyB = [];
  for (const [la, lb] of groups.values()) {
    const freeB = new Set(lb), restA = [];
    for (const x of la) {
      const y = [...freeB].find((v) => stands(x, v, layer));
      if (y) {
        freeB.delete(y);
        same.push([x, y]);
      } else restA.push(x);
    }
    const pairs = [];
    for (const x of restA) for (const y of freeB) pairs.push([gap(x, y), x, y]);
    pairs.sort((p, q) => p[0] - q[0]);
    const usedA = new Set();
    for (const [, x, y] of pairs) {
      if (usedA.has(x) || !freeB.has(y)) continue;
      usedA.add(x);
      freeB.delete(y);
      moved.push([x, y]);
    }
    onlyA.push(...restA.filter((x) => !usedA.has(x)));
    onlyB.push(...freeB);
  }
  if (swap) {
    const free = new Set(onlyB);
    onlyA = onlyA.filter((x) => {
      const y = [...free].filter((v) => gap(x, v) <= 50).sort((p, q) => gap(x, p) - gap(x, q))[0];
      if (!y) return true;
      free.delete(y);
      swapped.push([x, y]);
      return false;
    });
    onlyB = [...free];
  }
  return { same, moved, swapped, onlyA, onlyB };
}

const spot = (i) => [Math.round(i.at[0]), Math.round(i.at[1])];

/**
 * What to do in the drawing so that it follows the model again.
 * before: the pieces the drawing was given last time (null when not known: the live ones stand for them); live: the
 * inserts in the drawing now ({handle, name, at, rotation, scale, layer}); now: the inserts of the model as it is.
 * hand 'keep': a piece the model did not change stays as it is in the drawing, also when it was moved, erased or copied
 * there by hand; 'discard': the drawing becomes the model again.
 * Returns {insert, erase (handles), keep (handles), changes {added, removed, moved, swapped, same}, hand {moved, erased,
 * added, overridden}}.
 */
export function symbolUpdate({ before = null, live, now, hand = 'keep' }) {
  const L = live.map((e) => ({ ...place(e), handle: e.handle })), N = now.map((i) => ({ ...place(i), spec: i }));
  const O = before ? before.map(place) : null;
  const model = matchPieces(O ?? L, N);
  const describe = {
    added: model.onlyB.map((n) => ({ name: n.name, at: spot(n) })),
    removed: model.onlyA.map((o) => ({ name: o.name, at: spot(o) })),
    moved: model.moved.map(([o, n]) => ({
      name: n.name, from: spot(o), to: spot(n), ...(turnGap(o.rotation, n.rotation) > 0.2 ? { turn: [r1(o.rotation), r1(n.rotation)] } : {}),
      ...(String(o.layer).toUpperCase() !== String(n.layer).toUpperCase() ? { layer: [o.layer, n.layer] } : {}),
    })),
    swapped: model.swapped.map(([o, n]) => ({ from: o.name, to: n.name, at: spot(n) })),
    same: model.same.length,
  };
  if (!O || hand === 'discard') {
    // the live pieces against the model: what stands right stays
    const m = O ? matchPieces(L, N, { swap: false }) : model;
    const out = [...m.moved, ...m.swapped];
    return {
      insert: [...out.map(([, n]) => n.spec), ...m.onlyB.map((n) => n.spec)], erase: [...out.map(([l]) => l.handle), ...m.onlyA.map((l) => l.handle)],
      keep: m.same.map(([l]) => l.handle), changes: describe, hand: null,
    };
  }
  // the live insert of every piece given last time: where it was put, else the nearest of its kind (moved by hand)
  const at = matchPieces(O, L, { layer: false, swap: false });
  const liveOf = new Map([...at.same, ...at.moved]);
  const byHand = new Set(at.moved.map(([o]) => o));
  const extra = new Set(at.onlyB);
  const insert = [], erase = [], over = [];
  const go = (o) => {
    const l = liveOf.get(o);
    if (l) erase.push(l.handle);
    if (byHand.has(o)) over.push({ name: o.name, at: spot(l) });
  };
  for (const o of model.onlyA) go(o);
  for (const [o, n] of [...model.moved, ...model.swapped]) {
    go(o);
    insert.push(n.spec);
  }
  for (const n of model.onlyB) {
    // the user already put this piece there by hand (a copy)
    const l = [...extra].find((x) => keyOf(x.name) === keyOf(n.name) && stands(x, n, false));
    if (l) extra.delete(l);
    else insert.push(n.spec);
  }
  const gone = new Set(erase);
  const stay = model.same.map(([o]) => o);
  return {
    insert, erase, keep: L.map((l) => l.handle).filter((h) => !gone.has(h)), changes: describe,
    hand: {
      moved: stay.filter((o) => byHand.has(o)).map((o) => ({ name: o.name, from: spot(o), to: spot(liveOf.get(o)) })),
      erased: stay.filter((o) => !liveOf.has(o)).map((o) => ({ name: o.name, at: spot(o) })),
      added: [...extra].map((l) => ({ name: l.name, at: spot(l) })),
      overridden: over,
    },
  };
}

/** How many of the new inserts already stand in the drawing at the same place (drawn twice, they would hide each other). */
export function alreadyThere(live, now) {
  return matchPieces(live.map(place), now.map(place), { layer: false, swap: false }).same.length;
}

/** The lines of the pieces at their places, as point lists (a circle or an arc as its box): what a text must keep off. */
export function pieceLines({ blocks, inserts }) {
  const of = new Map(blocks.map((b) => [b.name, b.entities.map((e) => {
    const c = e.center, r = e.radius;
    const p = e.points ?? (e.from ? [e.from, e.to] : [[c[0] - r, c[1] - r], [c[0] + r, c[1] - r], [c[0] + r, c[1] + r], [c[0] - r, c[1] + r], [c[0] - r, c[1] - r]]);
    return (e.closed && e.points ? [...p, p[0]] : p).map((q) => [q[0] - b.base[0], q[1] - b.base[1]]);
  })]));
  return inserts.flatMap((i) => {
    const [sx, sy] = scaleOf(i.scale);
    return (of.get(i.name) ?? []).map((l) => l.map((q) => {
      const t = turned([q[0] * sx, q[1] * sy], i.rotation ?? 0);
      return [t[0] + i.at[0], t[1] + i.at[1]];
    }));
  });
}

/** The extents [x0, y0, x1, y1] of the pieces on the plan (lines and polylines of their blocks at their places), or null. */
export function piecesBounds({ blocks, inserts }) {
  const box = new Map(blocks.map((b) => {
    const p = b.entities.flatMap((e) => (e.points ?? (e.from ? [e.from, e.to] : [[e.center[0] - e.radius, e.center[1] - e.radius], [e.center[0] + e.radius, e.center[1] + e.radius]])));
    const xs = p.map((q) => q[0] - b.base[0]), ys = p.map((q) => q[1] - b.base[1]);
    return [b.name, [xs.reduce((m, v) => Math.min(m, v), Infinity), ys.reduce((m, v) => Math.min(m, v), Infinity), xs.reduce((m, v) => Math.max(m, v), -Infinity), ys.reduce((m, v) => Math.max(m, v), -Infinity)]];
  }));
  let out = null;
  for (const i of inserts) {
    const b = box.get(i.name);
    if (!b) continue;
    const [sx, sy] = scaleOf(i.scale);
    for (const c of [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]]) {
      const t = turned([c[0] * sx, c[1] * sy], i.rotation ?? 0);
      const x = t[0] + i.at[0], y = t[1] + i.at[1];
      out = out ? [Math.min(out[0], x), Math.min(out[1], y), Math.max(out[2], x), Math.max(out[3], y)] : [x, y, x, y];
    }
  }
  return out ? out.map((v) => Math.round(v)) : null;
}
