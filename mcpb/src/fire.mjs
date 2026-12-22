// Fire alarm and fire fighting of a floor (mm): detectors, call points, sounders and their wiring (TCVN 7568-14:2025);
// sprinklers with their pipes and hose cabinets (TCVN 7336:2021); extinguishers, exit signs and emergency lights
// (TCVN 3890:2023, TCVN 13456:2022); the plan, the count and the thresholds of QCVN 10:2025/BCA. A layout for the
// architect's set and the estimate: a qualified fire protection firm designs it and the police approve it.
import { inside, centroid } from './interior.mjs';
import { add, branchTree, chain, deg, dist, dot, isOutdoor, labelPlacer, legend, lineE, maskTexts, mergeOptions, mul, polyE, r2, roomKind, routeLength, sub, textE, unit } from './mep.mjs';
import { areaOf, boxOf, coverRoom, nearEdges, nearestIn, pipeNet, router } from './routes.mjs';
import { joinAssumed, ROLE, words } from './standards.mjs';
import { sym } from './symbols.mjs';

export const FIRE_DEFAULTS = {
  smoke: { radius: 7200, spacing: 10200, wall: 5100, clear: 500 },
  heat: { radius: 3600, spacing: 7200, wall: 3600, clear: 300 },
  call_spacing: 45000, sounder_reach: 20000, zone_area: 2000,
  hazard: 1, pressure: 'low', head_spacing: null, riser: null, panel: null,
  hose: 20000, jet: 6000,
  extinguisher_area: 150, extinguisher_reach: 20000,
  sign_spacing: 25000, light_spacing: 8000, far_room: 13000,
  heights: { call: 1400, sounder: 2400, sign: 2300, light: 2300, hose: 1200, extinguisher: 1000, panel: 1500 },
  waste: { wire: 0.1, pipe: 0.05 }, ceiling: 2700,
};
/** TCVN 7336:2021, table 1: density l/s.m2, flow l/s, area m2, minutes, the most between two heads mm. */
export const HAZARD = { 1: [0.08, 10, 60, 30, 4000], 2: [0.12, 30, 120, 60, 4000], 3: [0.24, 60, 120, 60, 4000] };
/** TCVN 7336:2021, table B.3: the heads a pipe may feed, below and from 0.5 MPa. */
const PIPES = [25, 32, 40, 50, 65, 80, 100, 125, 150];
const HEADS = { low: [2, 3, 5, 10, 20, 36, 75, 140, Infinity], high: [3, 5, 9, 18, 28, 46, 80, 150, Infinity] };
export const headPipe = (n, pressure = 'low') => PIPES[HEADS[pressure].findIndex((m) => n <= m)];

const SHAFT = words('HỘP GEN', 'HỘP KỸ THUẬT', 'THANG MÁY', 'SHAFT', 'ELEVATOR', 'LIFT', 'DUCT');
const TECH = words('KỸ THUẬT', 'TỦ ĐIỆN', 'PHÒNG ĐIỆN', 'PHÒNG BƠM', 'MÁY CHỦ', 'SERVER', 'TECHNICAL', 'ELECTRICAL', 'PUMP ROOM', 'PLANT');
const PARK = words('GARA', 'GARAGE', 'Ô TÔ', 'ĐỂ XE', 'ĐỖ XE', 'PARKING');
export const kindOf = (name) => (SHAFT.test(name) ? 'shaft' : TECH.test(name) ? 'tech' : PARK.test(name) ? 'garage' : roomKind(name));
const man = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
const up = (v) => Math.ceil(v - 1e-6);

/**
 * What QCVN 10:2025/BCA asks for by use, storeys, floor area (m2) and height (m): {alarm, sprinkler, hose}: true, false
 * or null (not in the table read: look it up). The thresholds come from published summaries: check the original.
 */
export function fireNeeds({ occupancy = 'house', storeys = null, area = null, height = null } = {}) {
  const T = {
    apartment: { alarm: [5, 700], sprinkler: { h: 30 }, hose: [5, 1500] }, hotel: { alarm: [3, 700], sprinkler: { h: 25, a: 5000 } },
    office: { alarm: [5, 500], sprinkler: { h: 25, a: 5000 } }, restaurant: { alarm: [null, 500], sprinkler: { h: 25, a: 5000 } },
    shop: { alarm: [3, 300], sprinkler: { h: 25, a: 3500 } }, shophouse: { alarm: [7, null] }, house: { alarm: false, sprinkler: false, hose: false },
  }[occupancy];
  if (!T) throw new Error('fire: occupancy: house, shophouse, apartment, hotel, office, restaurant or shop');
  const pair = (t) => (t === undefined ? null : t === false ? false : (t[0] && storeys >= t[0]) || (t[1] && area >= t[1]) ? true : (t[0] && storeys === null) || (t[1] && area === null) ? null : false);
  const spk = (t) => (t === undefined ? null : t === false ? false : (t.h && height >= t.h) || (t.a && area >= t.a) ? true : (t.h && height === null) || (t.a && area === null) ? null : false);
  return { alarm: pair(T.alarm), sprinkler: spk(T.sprinkler), hose: pair(T.hose) };
}

/**
 * The layout of a floor. rooms: [{name, poly, kind, detector: smoke | heat | none, sprinkler}]; doors: those of the plan model
 * (floorDoors); exits: [[x, y] | {at}] given by the user; stairs: outlines of flights; lights: [{at}] and grilles [{at}]
 * already on the ceiling; ground: this floor leads outside; sprinklers: false leaves them out.
 */
export function fireDesign({ name = '', rooms, doors = [], exits: givenExits = null, stairs = [], feet = [], lights = [], grilles = [], ground = false, sprinklers = true, height = null, options = {}, lang = 'vi' }) {
  const en = lang === 'en', O = mergeOptions(FIRE_DEFAULTS, options), assumed = [], warnings = [];
  // of: the sheet an assumption belongs to (none: all of them)
  const note = (item, value, of) => assumed.push({ item, value, ...(of ? { of } : {}) });
  if (!rooms?.length) throw new Error('fire: no rooms: give rooms [{name, points}] or draw the plan first (draw_plan with rooms)');
  if (!HAZARD[O.hazard]) throw new Error('fire: options.hazard: 1, 2 or 3 (TCVN 7336:2021, group of fire hazard)');
  if (!HEADS[O.pressure]) throw new Error('fire: options.pressure: low (under 0.5 MPa) or high');
  const R = rooms.map((r, i) => {
    if (!Array.isArray(r.poly) || r.poly.length < 3) throw new Error(`fire: rooms[${i}] (${r.name ?? ''}): an outline of three points or more`);
    if (r.detector && !['smoke', 'heat', 'none'].includes(r.detector)) throw new Error(`fire: rooms[${i}].detector: smoke, heat or none`);
    return { ...r, name: String(r.name ?? i + 1), kind: r.kind ?? kindOf(String(r.name)), area: r.m2 ?? areaOf(r.poly) };
  });
  const indoors = R.filter((r) => !isOutdoor(r.kind) && r.kind !== 'shaft');
  const area = indoors.reduce((s, r) => s + r.area, 0);
  const kind = (n) => R.find((r) => r.name === n)?.kind;

  // the foot of a stair that opens into a room
  const footIn = (r) => { const f = feet.find((q) => inside(add(q.at, mul(q.out, 400)), r.poly)); return f ? { at: f.at, inw: f.out } : null; };
  // ---- the ways out of the floor: doors to the outside on the ground, doors to a stair elsewhere
  const exits = [];
  const addExit = (at, room, inw, half, to) => exits.push({ at, room, inw, half, to });
  // a terrace, a floor with nothing under its roof: no way out to look for, no device
  if (!indoors.length) {
    // nothing to place
  } else if (givenExits) {
    for (const [i, g] of givenExits.entries()) {
      const at = Array.isArray(g) ? g : g?.at;
      if (!Array.isArray(at)) throw new Error(`fire: exits[${i}]: [x, y] or {at: [x, y]}`);
      const r = [...indoors].filter((x) => x.kind !== 'stair').sort((a, b) => dist(nearestIn(a.poly, at), at) - dist(nearestIn(b.poly, at), at))[0] ?? indoors[0];
      const e = edgeAt(r.poly, at);
      addExit(e.at, r.name, e.inw, (g.width ?? 900) / 2, ground ? 'out' : 'stair');
    }
  } else {
    const toStair = [];
    for (const d of doors) {
      const names = Object.keys(d.sides), half = d.width / 2;
      const outTo = d.outside || names.some((n) => isOutdoor(kind(n)));
      const inn = names.filter((n) => !isOutdoor(kind(n)));
      if (ground && outTo && inn.length === 1) addExit(add(d.mid, mul(d.sides[inn[0]].inw, Math.abs(d.sides[inn[0]].face))), inn[0], d.sides[inn[0]].inw, half, 'out');
      else if (names.length === 2 && names.filter((n) => kind(n) === 'stair').length === 1) {
        const n = names.find((x) => kind(x) !== 'stair');
        if (kind(n) !== 'wc') toStair.push([add(d.mid, mul(d.sides[n].inw, Math.abs(d.sides[n].face))), n, d.sides[n].inw, half, 'stair']);
      }
    }
    // on the ground the way out is the door to the outside, not the stair
    if (!exits.length) for (const e of toStair) addExit(...e);
    // a hall that runs into the stair without a door
    if (!exits.some((e) => !['bedroom', 'wc'].includes(kind(e.room)))) {
      for (const st of R.filter((r) => r.kind === 'stair')) for (const r of indoors.filter((x) => ['hall', 'living', 'room', 'dining'].includes(x.kind))) {
        const e = footIn(r) ?? sharedEdge(r.poly, st.poly);
        if (e && !doors.some((d) => d.sides[r.name] && d.sides[st.name])) addExit(e.at, r.name, e.inw, 450, 'stair');
      }
    }
    if (!exits.length) {
      // an open stair: its foot, on the nearest wall of the room it stands in
      const S = R.find((r) => r.kind === 'stair'), p = stairs[0] ? centroid(stairs[0]) : S ? centroid(S.poly) : null;
      const r = p ? (indoors.find((x) => inside(p, x.poly)) ?? indoors[0]) : null;
      const foot = indoors.map((x) => ({ x, e: footIn(x) })).find((q) => q.e);
      if (foot) addExit(foot.e.at, foot.x.name, foot.e.inw, 450, 'stair');
      else if (r) { const e = edgeAt(r.poly, p); addExit(e.at, r.name, e.inw, 0, 'stair'); }
    }
  }
  if (!exits.length && indoors.length) warnings.push(en ? 'no way out known on this floor: give exits [[x, y], ...], the doors to the stairs or outside (call points, signs and extinguishers start from them)' : 'chưa biết lối thoát của tầng này: cho exits [[x, y], ...] là cửa ra thang hoặc ra ngoài (nút ấn, đèn chỉ dẫn, bình chữa cháy bố trí theo đó)');

  // ---- places on the walls, clear of the doors and of each other
  const onWall = [];
  const doorGaps = [...doors.map((d) => ({ p: d.mid, r: d.width / 2 + 200 })), ...exits.map((e) => ({ p: e.at, r: e.half + 150 }))];
  // the ways out everybody uses: the door of a bedroom to the stair is not one of them when there is a hall
  const ways = exits.filter((e) => kind(e.room) !== 'bedroom').length ? exits.filter((e) => kind(e.room) !== 'bedroom') : exits;
  const wallSpot = (r, near, gap = 450) => {
    let best = null;
    for (let i = 0; i < r.poly.length; i++) {
      const a = r.poly[i], b = r.poly[(i + 1) % r.poly.length], L = dist(a, b);
      if (L < 500) continue;
      const u = unit(sub(b, a)), n = [-u[1], u[0]], inw = inside(add(mul(add(a, b), 0.5), mul(n, 5)), r.poly) ? n : mul(n, -1);
      for (let t = 250; t <= L - 249; t += 100) {
        const p = add(a, mul(u, t));
        // the open side of a stair, the line between two rooms of one space: no wall to hang anything on
        if (r.open?.length && nearEdges(p, r.open) < 200) continue;
        if (onWall.some((q) => dist(q.at, p) < gap || dist(add(q.at, mul(q.inw, 200)), add(p, mul(inw, 200))) < gap) || doorGaps.some((d) => dist(d.p, p) < d.r + 100)) continue;
        const d = dist(p, near);
        if (!best || d < best.d - 0.5) best = { at: p, inw, d };
      }
    }
    if (!best) return null;
    onWall.push(best);
    return { at: best.at.map(r2), rot: deg(best.inw), room: r.name };
  };
  const roomOf = (n) => R.find((r) => r.name === n);
  const halls = indoors.filter((r) => r.kind === 'hall');
  const samples = (r, step = 1000) => { const b = boxOf(r.poly), o = []; for (let x = b[0] + step / 2; x < b[2]; x += step) for (let y = b[1] + step / 2; y < b[3]; y += step) if (inside([x, y], r.poly)) o.push([x, y]); return o.length ? o : [centroid(r.poly)]; };
  /** Devices added where the ways to the nearest one get longer than reach, on the walls of the rooms given first. */
  const spread = (list, reach, pts, first, make) => {
    for (let k = 0; k < 60; k++) {
      const far = pts.filter((p) => !list.some((d) => man(d.at, p) <= reach));
      if (!far.length) return [];
      const cand = first.flatMap((r) => samples(r, 2000).map((p) => ({ r, p }))).map((c) => ({ ...c, n: far.filter((p) => man(c.p, p) <= reach).length })).sort((a, b) => b.n - a.n)[0];
      const c = cand?.n ? cand : { r: indoors.find((r) => inside(far[0], r.poly)), p: far[0] };
      const s = c.r && wallSpot(c.r, c.p);
      if (!s) return far;
      list.push(make(s));
    }
    return [];
  };

  // ---- sprinklers: rows over every room, branch pipes along them, a main from the riser
  const S = O.head_spacing ?? HAZARD[O.hazard][4], heads = [], links = [], dry = [];
  let riser = null, riserIn = null;
  if (O.riser) riser = O.riser.slice(0, 2);
  else if (indoors.length) {
    const c = R.filter((r) => r.kind === 'shaft').concat(R.filter((r) => r.kind === 'stair'))[0];
    const e = ways[0]?.at ?? centroid(indoors[0].poly);
    // no shaft and an open stair: the corner of the walls nearest to it, clear of the doors
    const corners = c && !c.open?.length ? [] : (ways[0] ? [roomOf(ways[0].room), ...halls] : indoors.slice(0, 1)).flatMap((r) => r.poly.flatMap((p, i, l) => {
      const [a, b] = [unit(sub(l.at(i - 1), p)), unit(sub(l[(i + 1) % l.length], p))], q = add(p, mul(add(a, b), 150));
      return Math.abs(dot(a, b)) < 0.1 && inside(q, r.poly) && nearEdges(q, r.open) > 400 && !doorGaps.some((d) => dist(d.p, q) < d.r + 150) ? [{ q, r }] : [];
    })).sort((p, q) => dist(p.q, e) - dist(q.q, e));
    riserIn = corners[0]?.r.poly ?? c?.poly ?? null;
    riser = corners[0]?.q ?? (c ? nearestIn(c.poly, e, c.kind === 'shaft' ? 200 : 150) : add(e, mul(ways[0]?.inw ?? [0, 0], 200)));
  }
  for (const r of sprinklers ? indoors : []) {
    if (r.sprinkler === false || (r.sprinkler !== true && ['wc', 'stair', 'tech'].includes(r.kind))) { if (r.sprinkler !== false) dry.push(r.name); continue; }
    const c = coverRoom(r.poly, { radius: S / Math.SQRT2, spacing: S, wall: S / 2, clear: 300, apart: 1500 });
    if (c.uncovered > 0.002) warnings.push(en ? `${r.name}: ${Math.round(c.uncovered * 100)}% out of reach of the sprinklers` : `${r.name}: còn ${Math.round(c.uncovered * 100)}% ngoài tầm sprinkler`);
    const b = boxOf(r.poly), ax = b[2] - b[0] >= b[3] - b[1] ? 0 : 1;
    const rows = [];
    for (const p of c.points) {
      const row = rows.find((q) => Math.abs(q[0][1 - ax] - p[1 - ax]) < 200);
      if (row) row.push(p); else rows.push([p]);
      heads.push({ at: p, room: r.name });
    }
    rows.forEach((q) => q.sort((a, z) => a[ax] - z[ax]));
    // the pipe across the rows: midway between two heads of the longest one, or through its only head
    const long = [...rows].sort((a, z) => z.length - a.length)[0], k = Math.floor(long.length / 2);
    const cut = long.length > 1 ? (long[k - 1][ax] + long[k][ax]) / 2 : long[0][ax];
    const P = (v, w) => (ax === 0 ? [v, w] : [w, v]);
    const ws = rows.map((q) => q[0][1 - ax]);
    // each row in two pieces that meet on the pipe across them
    for (const q of rows) for (const end of [Math.min(...q.map((p) => p[ax])), Math.max(...q.map((p) => p[ax]))]) if (Math.abs(end - cut) > 1) links.push([P(cut, q[0][1 - ax]), P(end, q[0][1 - ax])]);
    // a head a little off the line of its row
    for (const q of rows) for (const p of q) if (Math.abs(p[1 - ax] - q[0][1 - ax]) > 1) links.push([P(p[ax], q[0][1 - ax]), p]);
    const [w0, w1] = [Math.min(...ws), Math.max(...ws)];
    if (w1 - w0 > 1) links.push([P(cut, w0), P(cut, w1)]);
    r.tap = [P(cut, w0), P(cut, w1)].sort((p, q) => man(p, riser) - man(q, riser))[0];
    if (rows.some((q) => q.some((p) => q.some((z) => z !== p && dist(p, z) < 1500)))) warnings.push(en ? `${r.name}: two heads are closer than 1.5 m` : `${r.name}: có hai đầu phun gần nhau dưới 1,5 m`);
  }
  let net = null;
  const taps = indoors.filter((r) => r.tap);
  if (heads.length) {
    // a riser nearly in line with a row of heads moves into line: one pipe instead of two side by side
    for (const r of riserIn ? taps : []) for (const k of [0, 1]) {
      const moved = riser.map((v, i) => (i === k ? r.tap[k] : v)), d = Math.abs(r.tap[k] - riser[k]);
      if (d > 1 && d < 250 && inside(moved, riserIn)) riser = moved;
    }
    // the main keeps to the corridor where there is one
    const route = router({ rooms: (halls.length ? [...halls, ...indoors] : indoors).map((r) => r.poly), avoid: R.filter((r) => r.kind === 'stair').map((r) => r.poly) });
    const lines = branchTree(riser, taps.map((r) => ({ p: r.tap, to: r.name })), route).map((t) => t.pts);
    net = pipeNet(riser, [...lines, ...links], heads.map((h) => ({ p: h.at, q: 1 })));
    const lost = net.loads.filter((l) => l.L === null).length;
    if (lost) warnings.push(`sprinklers: ${lost} heads without a pipe`);
  }
  const pipes = net ? net.edges.map((e) => ({ a: e.a, b: e.b, L: e.L, n: e.n, dn: headPipe(e.n, O.pressure) })) : [];
  if (heads.length > 800) warnings.push(en ? `${heads.length} heads: more than one control valve (at most 800 heads each)` : `${heads.length} đầu phun: cần hơn một cụm van (mỗi cụm tối đa 800 đầu)`);
  const clash = heads.filter((h) => [...lights, ...grilles].some((x) => dist(x.at, h.at) < 350)).length;
  if (clash) warnings.push(en ? `${clash} sprinkler(s) meet a light or a grille: shift the light or grille` : `${clash} đầu phun trùng đèn hoặc miệng gió: dời đèn, miệng gió`);

  // ---- fire alarm
  const detectors = [], calls = [], sounders = [];
  const auto = { smoke: [], heat: [], none: [] };
  for (const r of indoors) {
    const type = r.detector ?? (r.kind === 'wc' && r.area < 3.5 ? 'none' : ['kitchen', 'wc', 'garage', 'laundry'].includes(r.kind) ? 'heat' : 'smoke');
    if (!r.detector) auto[type].push(r.name);
    r.det = type;
    if (type === 'none') continue;
    const S = O[type];
    const c = coverRoom(r.poly, { ...S, avoid: [...lights.map((l) => ({ p: l.at, r: 350 })), ...heads.map((l) => ({ p: l.at, r: 600 })), ...grilles.map((g) => ({ p: g.at, r: (type === 'heat' ? 600 : 400) + 300 }))] });
    if (c.uncovered > 0.002) warnings.push(en ? `${r.name}: ${Math.round(c.uncovered * 100)}% of the ceiling stays out of reach of the detectors` : `${r.name}: còn ${Math.round(c.uncovered * 100)}% trần ngoài tầm đầu báo`);
    for (const p of c.points) detectors.push({ kind: type, at: p, room: r.name });
  }
  for (const e of ways) {
    const r = roomOf(e.room);
    const s = wallSpot(r, add(e.at, mul([-e.inw[1], e.inw[0]], e.half + 350)));
    if (s) calls.push(s);
  }
  spread(calls, O.call_spacing / 2, halls.flatMap((r) => samples(r)), halls, (s) => s);
  for (const c of calls) { const s = wallSpot(roomOf(c.room), c.at, 350); if (s) sounders.push(s); }
  spread(sounders, O.sounder_reach, indoors.flatMap((r) => samples(r, 1500)), halls.length ? halls : indoors.filter((r) => !['wc', 'stair'].includes(r.kind)), (s) => s);
  const main = ways.find((e) => e.to === 'out') ?? ways[0];
  let panel = null;
  if (main || (O.panel && indoors.length)) {
    if (O.panel) { const r = indoors.find((x) => inside(O.panel, x.poly)) ?? indoors[0], e = edgeAt(r.poly, O.panel); panel = { at: e.at.map(r2), rot: deg(e.inw), room: r.name }; onWall.push(e); } else panel = wallSpot(roomOf(main.room), add(main.at, mul([-main.inw[1], main.inw[0]], main.half + 1500)), 700);
  }
  const here = O.panel || ground;
  const zones = Math.max(1, up(area / O.zone_area));
  if (zones > 1) warnings.push(en ? `${Math.round(area)} m²: at least ${zones} detection zones (at most ${O.zone_area} m² each, TCVN 7568-14)` : `${Math.round(area)} m²: tối thiểu ${zones} vùng báo cháy (mỗi vùng không quá ${O.zone_area} m², TCVN 7568-14)`);
  // the detectors on one loop, the call points and sounders on another
  const wires = [];
  if (panel) {
    const polys = R.map((r) => r.poly), used = [], route = router({ rooms: polys, avoid: stairs, used });
    const loop = (list, id) => {
      let p = panel.at;
      const paths = [];
      for (const d of chain(panel.at, list)) {
        const w = route(p, d.at);
        for (let i = 1; i < w.length; i++) used.push([w[i - 1], w[i]]);
        paths.push(w);
        p = d.at;
      }
      if (paths.length) wires.push({ id, paths, L: paths.reduce((s, w) => s + routeLength(w), 0), points: list.length });
    };
    loop(detectors, 'detectors');
    loop([...calls, ...sounders], 'alarm');
  }

  // ---- hose cabinets by the ways out
  const hoses = [], pts = indoors.flatMap((r) => samples(r, 1500));
  const reach = O.hose + O.jet;
  for (const e of ways.filter((x) => x.to === 'stair' || ground).slice(0, 1)) { const s = wallSpot(roomOf(e.room), add(e.at, mul(e.inw, 600)), 800); if (s) hoses.push(s); }
  spread(hoses, reach, pts, halls.length ? halls : indoors.filter((r) => !['wc', 'stair'].includes(r.kind)), (s) => s);

  // ---- extinguishers, exit signs, emergency lights
  const bottles = [], signs = [], lamps = [];
  for (const e of ways) { const s = wallSpot(roomOf(e.room), add(e.at, mul([-e.inw[1], e.inw[0]], -(e.half + 350)))); if (s) bottles.push(s); }
  for (const r of indoors.filter((x) => ['kitchen', 'garage', 'tech'].includes(x.kind))) { const d = doors.find((x) => x.sides[r.name]); const s = wallSpot(r, d ? d.mid : centroid(r.poly)); if (s) bottles.push(s); }
  const placesB = halls.length ? halls : indoors.filter((r) => !['wc', 'stair', 'bedroom'].includes(r.kind));
  spread(bottles, O.extinguisher_reach, pts, placesB, (s) => s);
  while (bottles.length < up(area / O.extinguisher_area) && bottles.length < 60) {
    const r = [...placesB].sort((a, b) => b.area - a.area)[0] ?? indoors[0];
    const far = samples(r, 1000).sort((p, q) => Math.min(...bottles.map((x) => dist(x.at, q)), 1e9) - Math.min(...bottles.map((x) => dist(x.at, p)), 1e9))[0];
    const s = wallSpot(r, far);
    if (!s) break;
    bottles.push(s);
  }
  for (const e of ways) signs.push({ at: e.at.map(r2), rot: deg(e.inw), room: e.room, over: true });
  spread(signs, O.sign_spacing / 2, halls.flatMap((r) => samples(r)), halls, (s) => {
    // the arrow along the wall points to the nearest way out, of its own room first
    const own = ways.filter((e) => e.room === s.room), to = [...(own.length ? own : ways)].sort((p, q) => dist(p.at, s.at) - dist(q.at, s.at))[0], a = (s.rot * Math.PI) / 180;
    return { ...s, dir: true, back: Boolean(to) && dot([-Math.sin(a), Math.cos(a)], sub(to.at, s.at)) < 0 };
  });
  const lampRooms = indoors.filter((r) => ['hall', 'stair', 'garage', 'tech'].includes(r.kind) || farFrom(r) > O.far_room);
  function farFrom(r) { const ds = doors.filter((d) => d.sides[r.name]).map((d) => d.mid); const from = ds.length ? ds : exits.filter((e) => e.room === r.name).map((e) => e.at); return from.length ? Math.max(...r.poly.map((p) => Math.min(...from.map((q) => dist(p, q))))) : 0; }
  for (const r of lampRooms) {
    const mine = [];
    const first = exits.find((e) => e.room === r.name);
    const s = wallSpot(r, first ? add(first.at, mul(first.inw, 1500)) : centroid(r.poly));
    if (s) mine.push(s);
    // one for every stretch of light_spacing that has none yet
    for (const p of coverRoom(r.poly, { spacing: O.light_spacing, radius: O.light_spacing }).points) {
      if (mine.some((x) => dist(x.at, p) < O.light_spacing * 0.6)) continue;
      const x = wallSpot(r, p);
      if (x) mine.push(x);
    }
    lamps.push(...mine);
  }

  // ---- what was assumed
  if (auto.smoke.length) note(en ? 'smoke detectors' : 'đầu báo khói', auto.smoke.join(', '), 'alarm');
  if (auto.heat.length) note(en ? 'heat detectors' : 'đầu báo nhiệt', auto.heat.join(', '), 'alarm');
  if (auto.none.length) note(en ? 'no detector (WC under 3.5 m²)' : 'không đặt đầu báo (vệ sinh dưới 3,5 m²)', auto.none.join(', '), 'alarm');
  if (!givenExits && exits.length) note(en ? 'ways out' : 'lối thoát', exits.map((e) => `${e.room} (${e.to === 'out' ? (en ? 'to the outside' : 'ra ngoài') : (en ? 'to the stair' : 'ra thang')})`).join(', '));
  if (heads.length && options.hazard === undefined) note(en ? 'fire hazard group' : 'nhóm nguy cơ cháy', en ? `${O.hazard} (homes, offices, hotels, schools: TCVN 7336:2021)` : `${O.hazard} (nhà ở, văn phòng, khách sạn, trường học: TCVN 7336:2021)`, 'water');
  if (heads.length && options.head_spacing === undefined) note(en ? 'sprinklers' : 'đầu phun sprinkler', en ? `at most ${S / 1000} m apart, ${S / 2000} m from walls` : `cách nhau tối đa ${S / 1000} m, cách tường tối đa ${S / 2000} m`, 'water');
  if (dry.length) note(en ? 'no sprinklers in' : 'không đặt sprinkler ở', dry.join(', '), 'water');
  if (heads.length && !O.riser) note(en ? 'sprinkler riser' : 'trục đứng chữa cháy', `[${riser.map(Math.round).join(', ')}]`, 'water');
  if (heads.length && options.pressure === undefined) note(en ? 'pressure at the head' : 'áp lực tại đầu phun', en ? 'under 0.5 MPa (pipes by table B.3)' : 'dưới 0,5 MPa (cỡ ống theo bảng B.3)', 'water');
  if (options.hose === undefined) note(en ? 'hose and jet' : 'cuộn vòi và tia nước', `${O.hose / 1000} m + ${O.jet / 1000} m`, 'water');
  if (options.extinguisher_area === undefined) note(en ? 'extinguishers' : 'bình chữa cháy', en ? `one per ${O.extinguisher_area} m², at most ${O.extinguisher_reach / 1000} m to walk` : `${O.extinguisher_area} m² một bình, đi tối đa ${O.extinguisher_reach / 1000} m`, 'escape');
  if (options.sounder_reach === undefined) note(en ? 'sounders' : 'chuông', en ? `one within ${O.sounder_reach / 1000} m of every spot (the level is measured on site: 65 dBA, 75 dBA where people sleep)` : `mọi điểm cách chuông không quá ${O.sounder_reach / 1000} m (đo mức âm tại chỗ: 65 dBA, phòng ngủ 75 dBA)`, 'alarm');
  if (options.light_spacing === undefined) note(en ? 'emergency lights' : 'đèn sự cố', en ? `every ${O.light_spacing / 1000} m in corridors (1 lux on the way out: checked with the lamp chosen)` : `cách nhau ${O.light_spacing / 1000} m ở hành lang (1 lux trên đường thoát: kiểm tra theo đèn chọn)`, 'escape');
  return { name, lang, options: O, rooms: R, area, exits, detectors, calls, sounders, panel, here, zones, wires, heads, pipes, net, riser, hoses, bottles, signs, lamps, spacing: S, ground, height, assumed, warnings };
}

/** The middle of the longest stretch of a room along another outline (a stair at most 350 mm behind the edge). */
function sharedEdge(poly, other) {
  let best = null;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], L = dist(a, b);
    if (L < 600) continue;
    const u = unit(sub(b, a)), n = [-u[1], u[0]], inw = inside(add(mul(add(a, b), 0.5), mul(n, 5)), poly) ? n : mul(n, -1);
    const on = [];
    for (let t = 50; t < L; t += 100) if (inside(add(add(a, mul(u, t)), mul(inw, -350)), other)) on.push(t);
    if (on.length >= 6 && (!best || on.length > best.n)) best = { at: add(a, mul(u, (on[0] + on.at(-1)) / 2)), inw, n: on.length };
  }
  return best;
}

/** The point of an outline nearest to p with the inward normal of its edge. */
function edgeAt(poly, p) {
  let best = null;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], L = dist(a, b);
    if (L < 1) continue;
    const u = unit(sub(b, a)), t = Math.max(0, Math.min(L, dot(sub(p, a), u))), q = add(a, mul(u, t)), n = [-u[1], u[0]];
    if (!best || dist(q, p) < best.d) best = { at: q, d: dist(q, p), inw: inside(add(add(a, mul(u, L / 2)), mul(n, 5)), poly) ? n : mul(n, -1) };
  }
  return best;
}

// ---------------------------------------------------------------- the plan

export const FIRE_MODES = ['alarm', 'water', 'escape'];
const DEV = {
  smoke: ['MCP_F_KHOI', 'fire_alarm', 'Đầu báo khói', 'Smoke detector'], heat: ['MCP_F_NHIET', 'fire_alarm', 'Đầu báo nhiệt', 'Heat detector'],
  call: ['MCP_F_NUT', 'fire_alarm', 'Nút ấn báo cháy', 'Manual call point'], sounder: ['MCP_F_CHUONG', 'fire_alarm', 'Chuông kèm đèn báo cháy', 'Sounder with strobe'],
  panel: ['MCP_F_TU', 'fire_alarm', 'Tủ trung tâm báo cháy', 'Fire alarm panel'], head: ['MCP_F_SPK', 'sprinkler', 'Đầu phun sprinkler hướng xuống', 'Pendent sprinkler'],
  valve: ['MCP_F_VAN', 'fire_pipe', 'Van chặn có giám sát, công tắc dòng chảy', 'Supervised valve and flow switch'], hose: ['MCP_F_HONG', 'fire_equipment', 'Tủ chữa cháy vách tường (van, cuộn vòi, lăng)', 'Hose cabinet (valve, hose, nozzle)'],
  bottle: ['MCP_F_BINH', 'fire_equipment', 'Bình chữa cháy bột ABC', 'ABC powder extinguisher'], sign: ['MCP_F_LOI_RA', 'exit_light', 'Đèn EXIT trên cửa thoát', 'Exit sign over the way out'], dir: ['MCP_F_EXIT', 'exit_light', 'Đèn chỉ hướng thoát nạn', 'Direction sign to the way out'], back: ['MCP_F_EXIT_P', 'exit_light', '', ''], lamp: ['MCP_F_SU_CO', 'exit_light', 'Đèn chiếu sáng sự cố', 'Emergency light'],
};

export function firePlan(D, { mode = 'alarm', offset = [0, 0], scale = 100, legendAt = null, hard = [], limit = null, wiring = true } = {}) {
  const en = D.lang === 'en', sc = scale, h = 2 * sc, text = ROLE.fire_text, out = [], H = D.options.heights;
  const at = (p) => add(p, offset), labels = labelPlacer(h, hard, limit);
  const count = {};
  const put = (kind, p, rot = 0, extra = {}) => {
    const [block, role] = DEV[kind], q = at(p);
    count[kind] = (count[kind] ?? 0) + 1;
    out.push(sym(block, q, { scale: sc, rotation: r2(((rot % 360) + 360) % 360), layer: ROLE[role], ...extra }));
    // a symbol on a wall reaches into the room
    const c = Math.cos((rot * Math.PI) / 180), s = Math.sin((rot * Math.PI) / 180), k = ['smoke', 'heat', 'head'].includes(kind) ? 0 : 1.5 * sc, m = [q[0] + c * k, q[1] + s * k], e = kind === 'panel' ? 4.2 * sc : kind === 'hose' ? 3.2 * sc : 2 * sc;
    labels.taken.push([m[0] - e, m[1] - e, m[0] + e, m[1] + e]);
  };
  const line = (pts, layer, extra) => { out.push(polyE(pts.map(at), false, layer, extra)); for (let i = 1; i < pts.length; i++) labels.blockSegment(at(pts[i - 1]), at(pts[i])); };
  const near = (t, p, size = h) => { const pl = labels.near(t, at(p), 22 * sc, 3 * sc); out.push(textE(pl.t, pl.p, size, text, pl.align)); if (pl.far && dist(pl.p, at(p)) > 9 * sc) out.push(lineE(at(p), pl.p, text)); };
  const rows = [];
  if (mode === 'alarm') {
    if (wiring) for (const w of D.wires) for (const p of w.paths) line(p, ROLE.fire_wire, { scale_linetype: true });
    for (const d of D.detectors) put(d.kind, d.at);
    for (const c of D.calls) put('call', c.at, c.rot);
    for (const c of D.sounders) put('sounder', c.at, c.rot);
    if (D.panel) {
      if (D.here) put('panel', D.panel.at, D.panel.rot);
      else out.push({ type: 'circle', center: at(D.panel.at).map(r2), radius: 1.4 * sc, layer: ROLE.fire_alarm });
      near(D.here ? (en ? 'FACP' : 'TTBC') : (en ? 'ALARM RISER, TO THE PANEL' : 'TRỤC BÁO CHÁY VỀ TỦ TRUNG TÂM'), D.panel.at);
    }
    for (const k of ['smoke', 'heat', 'call', 'sounder', 'panel']) if (count[k]) rows.push(k);
  } else if (mode === 'water') {
    const runs = [];
    for (const e of D.pipes) {
      const p = runs.find((r) => r.dn === e.dn && dist(r.pts.at(-1), e.a) < 1 && dot(unit(sub(r.pts.at(-1), r.pts.at(-2))), unit(sub(e.b, e.a))) > 0.99);
      if (p) p.pts[p.pts.length - 1] = e.b; else runs.push({ dn: e.dn, pts: [e.a, e.b] });
    }
    for (const r of runs) line(r.pts, ROLE.fire_pipe);
    for (const x of D.heads) put('head', x.at);
    for (const x of D.hoses) put('hose', x.at, x.rot);
    if (D.heads.length) {
      out.push({ type: 'circle', center: at(D.riser).map(r2), radius: 1.6 * sc, layer: ROLE.fire_pipe });
      const first = runs.find((r) => dist(r.pts[0], r.pts[1]) > 8 * sc);
      if (first) { const u = unit(sub(first.pts[1], first.pts[0])); put('valve', add(first.pts[0], mul(u, 5 * sc)), deg(u)); }
      near((en ? ['SPRINKLER RISER', 'RISER'] : ['TRỤC CHỮA CHÁY', 'TRỤC CC']).map((t) => `${t} DN${D.pipes[0]?.dn ?? 100}`), D.riser);
    }
    // the size of every run long enough to write on
    for (const r of [...runs].sort((a, b) => routeLength(b.pts) - routeLength(a.pts))) {
      const [a, b] = r.pts, L = dist(a, b), t = `DN${r.dn}`;
      if (L < 9 * sc) continue;
      const flat = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]);
      const cands = [0.5, 0.35, 0.65, 0.2, 0.8].flatMap((f) => { const p = at(add(a, mul(sub(b, a), f))); return flat ? [[add(p, [0, 1.9 * sc]), 'middle_center'], [add(p, [0, -1.9 * sc]), 'middle_center']] : [[add(p, [-1.9 * sc, 0]), 'middle_center', 90], [add(p, [1.9 * sc, 0]), 'middle_center', 90]]; });
      const pl = labels.place(t, cands, { optional: true });
      if (pl) out.push(textE(t, pl.p, h * 0.9, text, pl.align, flat ? 0 : 90));
    }
    for (const k of ['head', 'valve', 'hose']) if (count[k]) rows.push(k);
  } else {
    for (const x of D.bottles) put('bottle', x.at, x.rot);
    for (const x of D.signs) put(x.dir ? (x.back ? 'back' : 'dir') : 'sign', x.at, x.rot);
    if (count.back) { count.dir = (count.dir ?? 0) + count.back; delete count.back; }
    for (const x of D.lamps) put('lamp', x.at, x.rot);
    for (const k of ['bottle', 'sign', 'dir', 'lamp']) if (count[k]) rows.push(k);
  }
  let bottom = null;
  if (legendAt) {
    const hgt = { call: H.call, sounder: H.sounder, panel: H.panel, hose: H.hose, bottle: H.extinguisher, sign: H.sign, dir: H.sign, lamp: H.light };
    const T = { alarm: ['KÝ HIỆU BÁO CHÁY', 'FIRE ALARM LEGEND'], water: ['KÝ HIỆU CHỮA CHÁY', 'FIRE FIGHTING LEGEND'], escape: ['KÝ HIỆU BÌNH CHỮA CHÁY, THOÁT NẠN', 'EXTINGUISHERS AND ESCAPE LEGEND'] }[mode];
    const lg = legend(T[en ? 1 : 0], [
      ...rows.map((k) => ({ draw: (p) => [sym(DEV[k][0], sub(p, ['smoke', 'heat', 'head', 'valve'].includes(k) ? [0, 0] : [1.4 * sc, 0]), { scale: k === 'panel' ? r2(sc * 0.6) : sc, layer: ROLE[DEV[k][1]] })], text: `${DEV[k][en ? 3 : 2]}${hgt[k] ? `, ${en ? 'height' : 'cao'} ${hgt[k]}` : ''} (${count[k]})` })),
      ...(mode === 'alarm' && wiring && D.wires.length ? [{ line: ROLE.fire_wire, extra: { scale_linetype: true }, text: en ? 'Fire alarm wiring in conduit' : 'Dây tín hiệu báo cháy luồn ống' }] : []),
      ...(mode === 'water' && D.pipes.length ? [{ line: ROLE.fire_pipe, text: en ? 'Sprinkler pipe, steel' : 'Ống chữa cháy, thép tráng kẽm' }] : []),
    ], legendAt, sc, text, text);
    out.push(...lg.entities);
    bottom = lg.bottom;
  }
  return { entities: maskTexts(out), legendBottom: bottom, count };
}

export function fireNotes(D, mode = 'alarm') {
  const en = D.lang === 'en', O = D.options, H = O.heights, c = (v) => (en ? String(v) : String(v).replace('.', ',')), Z = HAZARD[O.hazard];
  const last = en ? 'Layout for the architectural set and the estimate: a qualified fire protection firm designs it; approval and acceptance by the fire police where QCVN 10:2025/BCA and the law ask for them.'
    : 'Bản vẽ bố trí phục vụ hồ sơ kiến trúc và dự toán: đơn vị đủ năng lực về PCCC thiết kế; thẩm duyệt, nghiệm thu theo QCVN 10:2025/BCA và quy định hiện hành.';
  if (mode === 'alarm') return en ? [
    'Detectors by TCVN 7568-14:2025: smoke, every spot of a flat ceiling within 7.2 m, at most 10.2 m apart, 0.5 to 5.1 m from walls; heat, within 3.6 m, at most 7.2 m apart.',
    `Detectors at least 400 mm (heat 600 mm) from air supply grilles, clear of lights and beams.`,
    `Call points ${H.call} above the floor by the ways out, at most ${O.call_spacing / 1000} m apart; sounders ${H.sounder} above the floor.`,
    'Fire resisting cable in conduit, apart from power cables; the panel has a stand-by battery.', last,
  ] : [
    'Đầu báo theo TCVN 7568-14:2025: đầu báo khói, mọi điểm trần phẳng cách đầu báo không quá 7,2 m, hai đầu cách nhau không quá 10,2 m, cách tường 0,5 đến 5,1 m; đầu báo nhiệt 3,6 m và 7,2 m.',
    'Đầu báo cách miệng gió cấp tối thiểu 400 mm (đầu báo nhiệt 600 mm), tránh đèn và dầm.',
    `Nút ấn cao ${H.call} so với sàn, đặt cạnh lối thoát, cách nhau không quá ${O.call_spacing / 1000} m; chuông, đèn báo cháy cao ${H.sounder}.`,
    'Dây tín hiệu chống cháy luồn ống, đi tách khỏi dây động lực; tủ trung tâm có nguồn dự phòng.', last,
  ];
  if (mode === 'water') return en ? [
    `Sprinklers by TCVN 7336:2021, hazard group ${O.hazard}: at least ${Z[0]} l/s.m² over ${Z[2]} m², ${Z[1]} l/s for ${Z[3]} min (${(Z[1] * Z[3] * 60) / 1000} m³ of water, hoses not included).`,
    `Heads at most ${D.spacing / 1000} m apart and ${D.spacing / 2000} m from walls, at least 1.5 m apart; the heat element 80 to 300 mm below the ceiling.`,
    'Pipe sizes by the number of heads (TCVN 7336:2021, table B.3); the hydraulic calculation decides.',
    `Hose valve ${H.hose} above the floor; hose ${O.hose / 1000} m with a jet of at least ${O.jet / 1000} m; supports at most 4 m apart up to DN50.`, last,
  ] : [
    `Sprinkler theo TCVN 7336:2021, nhóm nguy cơ cháy ${O.hazard}: cường độ phun tối thiểu ${c(Z[0])} l/s.m² trên ${Z[2]} m², ${Z[1]} l/s trong ${Z[3]} phút (${c((Z[1] * Z[3] * 60) / 1000)} m³ nước, chưa kể họng nước vách tường).`,
    `Đầu phun cách nhau không quá ${c(D.spacing / 1000)} m, cách tường không quá ${c(D.spacing / 2000)} m, hai đầu cách nhau tối thiểu 1,5 m; phần tử nhạy nhiệt dưới trần 80 đến 300 mm.`,
    'Cỡ ống theo số đầu phun (TCVN 7336:2021, bảng B.3); tính thủy lực quyết định.',
    `Tâm van họng nước cao ${H.hose} so với sàn; cuộn vòi ${O.hose / 1000} m, tia nước tối thiểu ${O.jet / 1000} m; giá đỡ ống đến DN50 cách nhau không quá 4 m.`, last,
  ];
  return en ? [
    `Extinguishers: one per ${O.extinguisher_area} m² and at most ${O.extinguisher_reach / 1000} m to walk (TCVN 3890:2023, low hazard; TCVN 7435-1).`,
    `Exit signs over every way out and along the escape route at most ${O.sign_spacing / 1000} m apart, 2.0 to 2.7 m high (TCVN 13456:2022).`,
    'Emergency lights: at least 1 lux on the centre line of the escape route, 5 lux at panels and fire equipment, for 120 min.',
    'Signs and lamps on their own circuit with a battery.', last,
  ] : [
    `Bình chữa cháy: ${O.extinguisher_area} m² một bình, đi tới bình không quá ${O.extinguisher_reach / 1000} m (TCVN 3890:2023, nguy hiểm cháy thấp; TCVN 7435-1).`,
    `Đèn chỉ dẫn thoát nạn đặt trên mọi cửa thoát và dọc đường thoát, cách nhau không quá ${O.sign_spacing / 1000} m, cao 2,0 đến 2,7 m (TCVN 13456:2022).`,
    'Đèn sự cố: tối thiểu 1 lux ở tim đường thoát, 5 lux tại tủ điều khiển và phương tiện chữa cháy, duy trì 120 phút.',
    'Đèn chỉ dẫn, đèn sự cố dùng mạch riêng, có pin dự phòng.', last,
  ];
}

// ---------------------------------------------------------------- the count

export function fireTable(D) {
  const en = D.lang === 'en', n = (l, r) => l.filter((x) => x.room === r.name && (!x.floor || x.floor === r.floor)).length || '';
  const rows = D.rooms.filter((r) => !isOutdoor(r.kind) && r.kind !== 'shaft').map((r) => [r.floor ? `${r.floor} ${r.name}` : r.name, Math.round(r.area * 10) / 10, n(D.detectors.filter((d) => d.kind === 'smoke'), r), n(D.detectors.filter((d) => d.kind === 'heat'), r), n(D.calls, r), n(D.sounders, r), n(D.heads, r), n(D.hoses, r), n(D.bottles, r), n(D.signs, r), n(D.lamps, r)]);
  return {
    title: en ? 'DEVICES BY ROOM' : 'THIẾT BỊ THEO PHÒNG', widths: [50, 16, 15, 15, 15, 15, 20, 18, 15, 18, 18],
    rows: [en ? ['ROOM', 'AREA m²', 'SMOKE', 'HEAT', 'CALL', 'SOUNDER', 'SPRINKLER', 'HOSE', 'EXTING.', 'EXIT SIGN', 'EM. LIGHT'] : ['PHÒNG', 'DT m²', 'KHÓI', 'NHIỆT', 'NÚT ẤN', 'CHUÔNG', 'SPRINKLER', 'TỦ VÒI', 'BÌNH', 'EXIT', 'SỰ CỐ'], ...rows],
  };
}

export function fireQuantities(D, systems = ['alarm', 'water', 'escape']) {
  const en = D.lang === 'en', O = D.options, rows = [];
  let n = 0;
  const head = (item) => rows.push({ head: true, item });
  const row = (item, unitName, q, how, { waste = 0, pack = null, packUnit = null } = {}) => {
    if (!(q > 0)) return;
    const net = unitName === 'm' ? Math.round(q * 10) / 10 : Math.round(q);
    if (!net) return;
    rows.push({ stt: ++n, item, unit: unitName, q: net, waste, pack, order: up((net * (1 + waste)) / (pack ?? 1)), order_unit: packUnit ?? unitName, how });
  };
  const m = (v) => { const s = String(Math.round(v * 100) / 100); return en ? s : s.replace('.', ','); };
  const pcs = en ? 'pcs' : 'cái', set = en ? 'set' : 'bộ', by = (l) => { const g = new Map(); for (const x of l) { const k = x.floor ? `${x.floor}` : x.room; g.set(k, (g.get(k) ?? 0) + 1); } return [...g].map(([k, v]) => `${k}: ${v}`).join(', '); };
  if (systems.includes('alarm') && D.detectors.length) {
    head(en ? 'FIRE ALARM' : 'HỆ THỐNG BÁO CHÁY');
    row(en ? 'Smoke detector with base' : 'Đầu báo khói kèm đế', pcs, D.detectors.filter((d) => d.kind === 'smoke').length, by(D.detectors.filter((d) => d.kind === 'smoke')));
    row(en ? 'Heat detector with base' : 'Đầu báo nhiệt kèm đế', pcs, D.detectors.filter((d) => d.kind === 'heat').length, by(D.detectors.filter((d) => d.kind === 'heat')));
    row(en ? 'Manual call point' : 'Nút ấn báo cháy', pcs, D.calls.length, by(D.calls));
    row(en ? 'Sounder with strobe' : 'Chuông kèm đèn báo cháy', pcs, D.sounders.length, by(D.sounders));
    row(en ? `Fire alarm panel, ${D.zones} zones at least, with battery` : `Tủ trung tâm báo cháy tối thiểu ${D.zones} vùng, kèm ắc quy`, set, D.panel ? 1 : 0, en ? 'one a building' : '1 bộ cho công trình');
    const W = D.wires, L = W.reduce((s, w) => s + w.L, 0) / 1000, drop = ((O.ceiling - O.heights.call) * D.calls.length + (O.ceiling - O.heights.sounder) * D.sounders.length + 300 * D.detectors.length + (D.rise ?? 0)) / 1000;
    row(en ? 'Fire resisting signal cable 2x1.5 mm²' : 'Cáp tín hiệu chống cháy 2x1,5 mm²', 'm', L + drop, en ? `${m(L)} m on the plan + ${m(drop)} m down to the devices${D.rise ? ' and between floors' : ''}` : `${m(L)} m theo mặt bằng + ${m(drop)} m xuống thiết bị${D.rise ? ' và trục tầng' : ''}`, { waste: O.waste.wire });
    row(en ? 'Conduit D20 with boxes and clamps' : 'Ống luồn D20 kèm hộp nối, kẹp', 'm', L + drop, en ? 'as the cable' : 'theo chiều dài cáp', { waste: O.waste.pipe });
  }
  if (systems.includes('water') && (D.heads.length || D.hoses.length)) {
    head(en ? 'FIRE FIGHTING WITH WATER' : 'HỆ THỐNG CHỮA CHÁY BẰNG NƯỚC');
    row(en ? 'Pendent sprinkler DN15, 68 °C, with escutcheon' : 'Đầu phun sprinkler hướng xuống DN15, 68 °C, kèm nắp che', pcs, D.heads.length, by(D.heads));
    const g = new Map();
    for (const e of D.pipes) g.set(e.dn, (g.get(e.dn) ?? 0) + e.L);
    for (const [dn, L] of [...g].sort((a, b) => a[0] - b[0])) row(en ? `Galvanised steel pipe DN${dn}` : `Ống thép tráng kẽm DN${dn}`, 'm', L / 1000, en ? 'centre lines, by the heads behind each piece' : 'theo tim ống, cỡ theo số đầu phun phía sau', { waste: O.waste.pipe, pack: 6, packUnit: en ? 'bars of 6 m' : 'cây 6 m' });
    row(en ? 'Drops to the heads, pipe DN25 or flexible hose' : 'Đoạn nối xuống đầu phun, ống DN25 hoặc ống mềm', pcs, D.heads.length, en ? 'one a head' : 'mỗi đầu phun 1 đoạn');
    row(en ? 'Pipe supports' : 'Giá đỡ ống', set, D.pipes.reduce((s, e) => s + Math.max(1, up(e.L / 4000)), 0), en ? 'every 4 m, at least one a piece' : 'cách nhau 4 m, mỗi đoạn tối thiểu 1 bộ');
    row(en ? 'Supervised valve, flow switch, drain and test valve of a floor' : 'Cụm van tầng: van giám sát, công tắc dòng chảy, van xả, van thử', set, D.heads.length ? (D.floors ?? 1) : 0, en ? 'one a floor' : 'mỗi tầng 1 cụm');
    row(en ? `Hose cabinet: valve DN50, hose ${O.hose / 1000} m, nozzle` : `Tủ chữa cháy vách tường: van DN50, cuộn vòi ${O.hose / 1000} m, lăng phun`, set, D.hoses.length, by(D.hoses));
  }
  if (systems.includes('escape')) {
    head(en ? 'EXTINGUISHERS, ESCAPE LIGHTING' : 'BÌNH CHỮA CHÁY, CHIẾU SÁNG THOÁT NẠN');
    row(en ? 'ABC powder extinguisher 4 kg, with hanger and sign' : 'Bình chữa cháy bột ABC 4 kg, kèm móc treo, bảng nội quy', pcs, D.bottles.length, by(D.bottles));
    row(en ? 'Exit sign over the way out, 120 min battery' : 'Đèn EXIT trên cửa thoát, pin 120 phút', pcs, D.signs.filter((s) => !s.dir).length, by(D.signs.filter((s) => !s.dir)));
    row(en ? 'Direction sign along the route, 120 min battery' : 'Đèn chỉ hướng thoát nạn, pin 120 phút', pcs, D.signs.filter((s) => s.dir).length, by(D.signs.filter((s) => s.dir)));
    row(en ? 'Emergency light, 120 min battery' : 'Đèn chiếu sáng sự cố, pin 120 phút', pcs, D.lamps.length, by(D.lamps));
  }
  return { rows };
}

/** The floors of a building as one design, for the count: every device keeps the name of its floor. */
export function joinFloors(list) {
  if (list.length === 1) return list[0];
  const all = (k) => list.flatMap((D) => D[k].map((x) => ({ ...x, floor: D.name })));
  const out = { ...list[0] };
  for (const k of ['rooms', 'detectors', 'calls', 'sounders', 'wires', 'heads', 'pipes', 'hoses', 'bottles', 'signs', 'lamps']) out[k] = all(k);
  return { ...out, name: '', floors: list.length, rise: list.slice(1).reduce((s, D) => s + (D.height ?? 3300), 0), area: list.reduce((s, D) => s + D.area, 0), zones: list.reduce((s, D) => s + D.zones, 0), panel: list.find((D) => D.panel)?.panel ?? null, warnings: list.flatMap((D) => D.warnings.map((w) => `${D.name}: ${w}`)), assumed: joinAssumed(list) };
}

/** What a design assumed for the given sheets (alarm, water, escape). */
export const fireAssumed = (D, modes = FIRE_MODES) => D.assumed.filter((a) => !a.of || modes.includes(a.of)).map(({ of, ...a }) => a);

export const fireSummary = (D) => {
  const c = {};
  for (const d of D.detectors) c[d.kind] = (c[d.kind] ?? 0) + 1;
  return {
    area_m2: Math.round(D.area), alarm: { smoke: c.smoke ?? 0, heat: c.heat ?? 0, call_points: D.calls.length, sounders: D.sounders.length, zones: D.zones, wire_m: Math.round(D.wires.reduce((s, w) => s + w.L, 0) / 1000) },
    water: { sprinklers: D.heads.length, hose_cabinets: D.hoses.length, riser: D.riser?.map(Math.round), main: D.pipes[0] ? `DN${D.pipes[0].dn}` : undefined },
    escape: { extinguishers: D.bottles.length, exit_signs: D.signs.length, emergency_lights: D.lamps.length },
    exits: D.exits?.map((e) => ({ at: e.at.map(Math.round), room: e.room, to: e.to })), warnings: D.warnings.length ? D.warnings : undefined,
  };
};
