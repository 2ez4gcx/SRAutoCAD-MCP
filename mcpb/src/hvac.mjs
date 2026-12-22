// Air conditioning and ventilation of a floor (mm): cooling load and outdoor air by the kind of room, indoor units
// (wall, cassette, ducted) with their outdoor units, refrigerant and condensate pipes, supply ducts with diffusers,
// fresh air, extract fans; the plan, the tables and the quantities. Rooms are outlines, from draw_plan or from a
// drawing by others. Preliminary: an air conditioning engineer checks it.
import { outline, outside } from './cabletray.mjs';
import { centroid, inside } from './interior.mjs';
import { add, branchTree, deg, dist, dot, facePoint, faceU, isOutdoor, labelPlacer, legend, lineE, maskTexts, mergeOptions, mul, polyE, r2, roomFaces, roomKind, routeLength, runMid, sub, textE, unit } from './mep.mjs';
import { areaOf, boxOf, givenSides, nearEdges, nearestIn, openSides, pipeNet, rectIn, router, spotOutside } from './routes.mjs';
import { joinAssumed, ROLE, words } from './standards.mjs';
import { sym } from './symbols.mjs';

export const HVAC_DEFAULTS = {
  ceiling: 2700, slab: null,
  unit: 'auto', outdoor: 'near', fresh: 'auto', exhaust: true, hood: 600,
  // cooling load, BTU/h per m2 of floor
  btu: { bedroom: 600, living: 600, dining: 600, worship: 600, room: 600, office: 600, hotel: 600, meeting: 800, classroom: 800, shop: 800, restaurant: 900, server: 1200 },
  // outdoor air, m3/h a person, and m2 of floor a person
  air: { bedroom: 35, living: 30, dining: 30, worship: 30, room: 30, office: 25, hotel: 35, meeting: 30, classroom: 25, shop: 25, restaurant: 30, server: 25 },
  density: { bedroom: 8, living: 8, dining: 4, worship: 8, room: 10, office: 8, hotel: 10, meeting: 1, classroom: 2, shop: 5, restaurant: 1.4, server: 20 },
  // extract, air changes an hour
  ach: { wc: 10, kitchen: 0, garage: 6, pump: 8 },
  v: { main: 5, branch: 3, exhaust: 4, hood: 10, louvre: 2.5 },
  duct_height: 250, diffuser: 500, diffuser_area: 16, slope: 0.01, clear: 100,
  riser: { in: 1, out: 1, roof: null }, coil: 15, stick: 4, pipe_hanger: 1500, duct_hanger: 2400, duct_piece: 1200,
  waste: { pipe: 0.05, drain: 0.05, duct: 0.1 },
};
const WALL = [9000, 12000, 18000, 24000], CEIL = [18000, 24000, 30000, 36000, 48000];
/** Air of an indoor unit (m3/h): 400 cfm for 12 000 BTU/h. */
const airOf = (btu) => Math.round((btu / 12000) * 680 / 10) * 10;
/** Copper pipes by capacity: [to BTU/h, liquid, gas, longest run (m)]. The maker's table decides. */
const COPPER = [[9500, 6.35, 9.52, 15], [18500, 6.35, 12.7, 20], [24500, 9.52, 15.88, 30], [60000, 9.52, 15.88, 50]];
const copperOf = (btu) => COPPER.find(([m]) => btu <= m) ?? COPPER.at(-1);
const ROUND = [100, 125, 150, 200, 250, 300, 350, 400, 450, 500];
/** Sheet thickness by the longer side. */
const sheetOf = (s) => (s <= 450 ? 0.5 : s <= 750 ? 0.6 : s <= 1100 ? 0.75 : 1);
const EXTRA = [
  ['meeting', words('HỌP', 'HỘI NGHỊ', 'MEETING', 'CONFERENCE', 'BOARDROOM')], ['office', words('GIÁM ĐỐC', 'NHÂN VIÊN', 'KẾ TOÁN', 'DIRECTOR', 'MANAGER', 'OPEN ?SPACE')], ['restaurant', words('NHÀ HÀNG', 'RESTAURANT', 'CAFE', 'COFFEE')],
  ['shop', words('CỬA HÀNG', 'SHOWROOM', 'TRƯNG BÀY', 'SHOPS?', 'RETAIL', 'BÁN HÀNG')], ['classroom', words('LỚP HỌC', 'PHÒNG HỌC', 'CLASSROOMS?')],
  ['hotel', words('KHÁCH SẠN', 'HOTEL', 'GUEST ROOMS?')], ['server', words('MÁY CHỦ', 'SERVER')],
  ['garage', words('GARA', 'GARAGE', 'Ô TÔ', 'ĐỂ XE', 'ĐỖ XE', 'PARKING')], ['pump', words('PHÒNG BƠM', 'PUMP ROOM')],
  ['none', words('KỸ THUẬT', 'TỦ ĐIỆN', 'HỘP GEN', 'THANG MÁY', 'SHAFT', 'ELEVATOR', 'LIFT', 'TECHNICAL', 'ELECTRICAL')],
];
/** The kind of a room for its load and air: those of the other sets, and meeting, shop, restaurant, classroom... */
export function airKind(name) {
  const n = String(name);
  return EXTRA.find(([, re]) => re.test(n))?.[0] ?? roomKind(n);
}
const NAMES = {
  bedroom: ['Phòng ngủ', 'Bedroom'], living: ['Phòng khách, sinh hoạt', 'Living room'], dining: ['Phòng ăn', 'Dining room'], worship: ['Phòng thờ', 'Altar room'], room: ['Phòng', 'Room'],
  office: ['Văn phòng, làm việc', 'Office'], hotel: ['Phòng khách sạn', 'Hotel room'], meeting: ['Phòng họp', 'Meeting room'], classroom: ['Lớp học', 'Classroom'], shop: ['Cửa hàng', 'Shop'],
  restaurant: ['Nhà hàng', 'Restaurant'], server: ['Phòng máy chủ', 'Server room'], wc: ['Vệ sinh', 'WC'], kitchen: ['Bếp', 'Kitchen'], garage: ['Để xe', 'Car park'], pump: ['Phòng bơm', 'Pump room'],
};
export const UNIT_TYPES = ['wall', 'cassette', 'ducted'];
export const SYSTEMS = {
  supply: { role: 'supply_duct', vi: 'cấp lạnh', en: 'supply' }, return: { role: 'return_duct', vi: 'hồi', en: 'return' },
  fresh: { role: 'fresh_duct', vi: 'gió tươi', en: 'fresh air' }, exhaust: { role: 'exhaust_duct', vi: 'hút thải', en: 'extract' },
};
const ductVi = (k) => (k === 'fresh' ? 'Ống gió tươi' : `Ống gió ${SYSTEMS[k].vi}`);
const up = (v) => Math.ceil(v - 1e-6);

/** The size of a duct for q m3/h at most v m/s: {width, height} with height up to hMax, or {dia} of the round series. */
export function ductSize(q, v, { round = false, hMax = 250 } = {}) {
  const A = q / 3600 / v * 1e6;
  if (round) return { dia: ROUND.find((d) => (Math.PI * d * d) / 4 >= A * 0.999) ?? ROUND.at(-1) };
  for (const h of [150, 200, 250, 300, 350, 400, 450, 500]) {
    if (h > hMax) break;
    const w = Math.max(h, up(A / h / 50) * 50);
    if (w <= 2.5 * h) return { width: w, height: h };
  }
  return { width: Math.max(hMax, up(A / hMax / 50) * 50), height: hMax };
}
const sizeText = (s) => (s.dia ? `Ø${s.dia}` : `${s.width}x${s.height}`);
const speed = (q, s) => q / 3600 / ((s.dia ? (Math.PI * s.dia * s.dia) / 4 : s.width * s.height) / 1e6);

/** The straight and mitred runs of a network where the size stays the same, from the root outwards. */
function runsOf(net, size) {
  const degree = new Map();
  for (const f of net.fittings) degree.set(f.node, f.kind);
  const runs = [];
  for (const e of net.edges) {
    const s = size(e), t = sizeText(s), u = unit(sub(e.b, e.a));
    const prev = runs.filter((r) => r.end === e.from && r.text === t && !r.shut);
    const on = prev.find((r) => dot(r.u, u) > 0.99) ?? (degree.get(e.from) === 'elbow' ? prev[0] : null);
    if (on) {
      if (dot(on.u, u) > 0.99) on.path[on.path.length - 1] = e.b; else on.path.push(e.b);
      Object.assign(on, { end: e.to, u, L: on.L + e.L });
    } else runs.push({ path: [e.a, e.b], end: e.to, u, L: e.L, size: s, text: t, q: e.q });
  }
  return runs;
}

/**
 * The design of a floor. rooms: [{name, poly, kind, people, height, unit, btu, load, fresh, exhaust, none}]; M: the plan model
 * (walls and openings) when there is one; wall: the wall units of the electrical set [{room, at, rot, btu}]; fans: the WC
 * fans there [{room, at}]; hobs: [{room, at}]; doors: [{room, at}]; units, ducts, outside: given by the user.
 */
export function hvacDesign({ name = '', rooms, M = null, wall = [], fans: givenFans = [], hobs = [], doors = [], stairs = [], units: givenUnits = [], ducts: givenDucts = [], outside: givenOutside = null, drains: givenDrains = null, height = 3300, options = {}, lang = 'vi' }) {
  const en = lang === 'en';
  const O = mergeOptions(HVAC_DEFAULTS, options);
  O.slab ??= height - 120;
  const assumed = [], warnings = [];
  const note = (item, value) => assumed.push({ item, value });
  if (!rooms?.length) throw new Error('hvac: no rooms: give rooms [{name, points}] or draw the plan first (draw_plan with rooms)');
  const R = rooms.map((r, i) => {
    if (!Array.isArray(r.poly) || r.poly.length < 3) throw new Error(`hvac: rooms[${i}] (${r.name ?? ''}): an outline of three points or more`);
    const kind = r.kind ?? airKind(r.name);
    if (r.kind && !NAMES[r.kind] && !isOutdoor(r.kind) && !['hall', 'stair', 'storage', 'none'].includes(r.kind)) throw new Error(`hvac: rooms[${i}].kind: one of ${Object.keys(NAMES).join(', ')}, hall, stair, storage, outdoor, none`);
    if (r.unit && ![...UNIT_TYPES, 'none'].includes(r.unit)) throw new Error(`hvac: rooms[${i}].unit: ${UNIT_TYPES.join(', ')} or none`);
    return { ...r, name: String(r.name ?? `${i + 1}`), kind, area: r.m2 ?? areaOf(r.poly), H: r.height ?? O.ceiling, units: [] };
  });
  // the walls of a room: not the open side of a stair, nor the line between two rooms of one space
  const facesOf = (r) => roomFaces(r.poly, M).filter((f) => !r.open?.length || nearEdges(add(f.e.a, mul(f.e.t, f.e.L / 2)), r.open) > 50);
  const polys = Object.fromEntries(R.map((r) => [r.name, r.poly]));
  const open = (n) => isOutdoor(R.find((r) => r.name === n)?.kind);
  let sides = givenOutside ? givenSides(givenOutside, R.map((r) => r.poly)) : openSides(M, polys, open);
  if (!sides.length) {
    const b = boxOf(R.flatMap((r) => r.poly)), w = 200;
    sides = givenSides([[[b[0], b[1] - w], [b[2], b[1] - w]], [[b[2] + w, b[1]], [b[2] + w, b[3]]], [[b[2], b[3] + w], [b[0], b[3] + w]], [[b[0] - w, b[3]], [b[0] - w, b[1]]]], R.map((r) => r.poly));
    note('outside walls', en ? 'all four sides of the plan are open to the air (outside: [[p1, p2], ...] says which)' : 'cả bốn mặt của mặt bằng đều thoáng (outside: [[p1, p2], ...] cho biết mặt nào)');
  }
  const indoors = R.filter((r) => !isOutdoor(r.kind));
  const stairPolys = [...stairs, ...R.filter((r) => r.kind === 'stair').map((r) => r.poly)];
  // the pieces laid and the units and diffusers in the way of what comes after them
  const used = [], blocks = [], mk = (clear = 120) => router({ rooms: R.map((r) => r.poly), avoid: [...stairPolys, ...blocks], used, clear });
  const lay = (path, w = 0) => { for (let i = 1; i < path.length; i++) used.push([path[i - 1], path[i], w]); return path; };
  const block = (p, k) => blocks.push([[p[0] - k, p[1] - k], [p[0] + k, p[1] - k], [p[0] + k, p[1] + k], [p[0] - k, p[1] + k]]);

  // ---- loads and outdoor air
  for (const r of R) {
    const cooled = O.btu[r.kind] && !r.none && r.unit !== 'none';
    const dens = O.density[r.kind];
    if (cooled) {
      r.people = r.people ?? Math.max(r.kind === 'bedroom' ? 2 : 1, Math.round(r.area / dens));
      r.need = r.load ?? r.area * O.btu[r.kind];
      r.fresh = r.fresh ?? r.people * O.air[r.kind];
    } else r.fresh = 0;
    r.window = M ? M.openings.some((op) => { const s = op.s, m = add(s.a, mul(s.d, (op.span.from + op.span.to) / 2)), n = [-s.d[1], s.d[0]]; const p = [add(m, mul(n, s.o2 + 80)), add(m, mul(n, s.o1 - 80))]; const k = p.findIndex((x) => inside(x, r.poly)); if (k < 0) return false; const o = R.find((x) => inside(p[1 - k], x.poly)); return !o || isOutdoor(o.kind); }) : r.windows ?? null;
  }

  // ---- indoor units
  const units = [], terminals = [], ducts = [], fans = [], fits = [];
  const addUnit = (r, type, btu, at, rot, more = {}) => {
    const u = { id: '', room: r?.name ?? '', type, btu, q: airOf(btu), at: at.map(r2), rot, ...more };
    units.push(u);
    r?.units.push(u);
    return u;
  };
  const doorOf = (r) => doors.find((d) => d.room === r.name)?.at ?? null;
  const flowTree = (root, lines, loads, system, sizeBy, extra = {}) => {
    const net = pipeNet(root, lines, loads);
    const runs = runsOf(net, sizeBy);
    for (const x of runs) ducts.push({ system, path: x.path, ...x.size, q: x.q, L: x.L, v: speed(x.q, x.size), ...extra });
    for (const f of net.fittings) {
      const s = f.edges.map((e) => sizeText(sizeBy(e)));
      if (f.kind === 'joint') { if (s[0] !== s[1]) fits.push({ kind: 'reducer', size: `${s[0]} - ${s[1]}`, system }); } else fits.push({ kind: f.kind, size: [...new Set(s)].join(' - '), system });
    }
    return net;
  };
  /** A ducted unit over a part of a room [x0, y0, x1, y1]: the main from the unit, diffusers beside it on flexible duct. */
  const ductedIn = (r, btu, part) => {
    // a room that is not a rectangle: the largest one in it
    const b = rectIn(r.poly, part);
    r.aired = (r.aired ?? 0) + ((b[2] - b[0]) * (b[3] - b[1])) / 1e6;
    const horiz = b[2] - b[0] >= b[3] - b[1], L = horiz ? b[2] - b[0] : b[3] - b[1], W = horiz ? b[3] - b[1] : b[2] - b[0];
    const c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], q = airOf(btu);
    const ref = doorOf(r) ?? sides.map((s) => mul(add(s.a, s.b), 0.5)).sort((p, s) => dist(p, c) - dist(s, c))[0] ?? c;
    const ax = horiz ? 0 : 1, dir = ref[ax] <= c[ax] ? 1 : -1;
    const u = horiz ? [dir, 0] : [0, dir], v = [-u[1], u[0]];
    const o = sub(c, mul(u, L / 2));
    const at = (s, t) => add(add(o, mul(u, s)), mul(v, t));
    const rows = W > 4600 ? 2 : 1, n = Math.max(up(q / O.diffuser), up((L * W) / 1e6 / O.diffuser_area)), cols = up(n / rows);
    const shift = rows === 1 && W >= 2600 ? -Math.min(850, W / 2 - 500) : 0;
    const unitAt = 200 + 350, start = unitAt + 350;
    const unitDev = addUnit(r, 'ducted', btu, at(unitAt, shift), deg(u));
    const step = (L - start - 300) / cols, loads = [], lines = [];
    const far = start + 300 + step * (cols - 0.5);
    lines.push([at(start, shift), at(Math.max(far, start + 400), shift)]);
    let i = 0;
    for (let k = 0; k < cols; k++) for (const t of rows === 2 ? [W / 4, -W / 4] : [0]) {
      const s = start + 300 + step * (k + 0.5), p = at(s, t);
      if (!inside(p, r.poly)) { warnings.push(en ? `${r.name}: a diffuser fell outside the outline and was left out: give this room as two` : `${r.name}: một miệng gió nằm ngoài phòng nên bỏ qua: nên chia phòng này thành hai`); continue; }
      loads.push({ p: t === shift ? at(s, shift) : p, k: i++, under: t === shift });
      if (t !== shift) lines.push([at(s, shift), p]);
    }
    const each = q / Math.max(1, loads.length);
    for (const l of loads) {
      l.q = each;
      terminals.push({ kind: 'diffuser', system: 'supply', at: l.p.map(r2), rot: horiz ? 0 : 90, q: Math.round(each), size: '600x600', room: r.name });
    }
    const axis = (e) => Math.abs(dot(sub(e.b, e.a), v)) < 1;
    const net = pipeNet(at(start, shift), lines, loads);
    const sized = (e) => ductSize(e.q, O.v.main, { hMax: O.duct_height });
    const main = { ...net, edges: net.edges.filter(axis) };
    for (const x of runsOf({ ...main, fittings: [] }, sized)) ducts.push({ system: 'supply', path: x.path, ...x.size, q: x.q, L: x.L, v: speed(x.q, x.size), room: r.name });
    const steps = [...new Set(main.edges.map((e) => sizeText(sized(e))))];
    for (let k = 1; k < steps.length; k++) fits.push({ kind: 'reducer', size: `${steps[k - 1]} - ${steps[k]}`, system: 'supply' });
    fits.push({ kind: 'cap', size: steps.at(-1), system: 'supply' });
    // the flexible pieces from the side of the main to the neck of each diffuser
    for (const e of net.edges.filter((x) => !axis(x))) {
      const s = ductSize(e.q, O.v.branch, { round: true }), L0 = Math.max(200, e.L - 300);
      ducts.push({ system: 'supply', path: [e.a, e.b], ...s, q: e.q, L: L0, v: speed(e.q, s), flex: L0 <= 2000, room: r.name });
      fits.push({ kind: 'collar', size: `Ø${s.dia}`, system: 'supply' });
    }
    const nr = Math.max(1, up(q / 1600));
    for (let k = 0; k < nr; k++) {
      const t = (k % 2 ? 1 : -1) * (950 + 700 * Math.floor(k / 2)) * (shift < 0 && !k ? -1 : 1), p = at(unitAt + 100, shift + t);
      const g = inside(p, r.poly) ? p : at(unitAt + 100, shift - t);
      if (inside(g, r.poly)) terminals.push({ kind: 'return', system: 'return', at: g.map(r2), rot: horiz ? 0 : 90, q: Math.round(q / nr), size: '600x600', room: r.name });
    }
    return unitDev;
  };
  for (const g of givenUnits) {
    const r = R.find((x) => x.name === g.room) ?? (g.at ? R.find((x) => inside(g.at, x.poly)) : null);
    if (!UNIT_TYPES.includes(g.type ?? 'wall')) throw new Error(`hvac: units: type ${UNIT_TYPES.join(', ')}`);
    if (!r) throw new Error(`hvac: units: ${g.room ?? JSON.stringify(g.at)}: no such room`);
    r.given = true;
    const type = g.type ?? 'wall', btu = g.btu ?? (type === 'wall' ? WALL : CEIL).find((s) => s >= (r.need ?? 0)) ?? (type === 'wall' ? WALL : CEIL).at(-1);
    if (type === 'ducted' && !g.at) ductedIn(r, btu, boxOf(r.poly));
    else {
      // a wall unit hangs flat on a wall: the one nearest to the place given, the longest free one without a place
      const spot = (fc) => (g.at ? facePoint(fc, Math.min(fc.F.u1, Math.max(fc.F.u0, faceU(fc, g.at)))) : facePoint(fc, runMid(fc)));
      const faces = type === 'wall' && !(g.at && g.rotation != null) ? facesOf(r) : [];
      const fc = g.at ? faces.map((f) => [f, dist(spot(f), g.at)]).sort((a, b) => a[1] - b[1])[0]?.[0] : faces[0];
      addUnit(r, type, btu, fc ? spot(fc) : g.at ?? centroid(r.poly), g.rotation ?? (fc ? deg(fc.inw) : 0));
    }
  }
  const small = ['bedroom', 'living', 'dining', 'worship', 'room', 'hotel', 'server'];
  const auto = {};
  for (const r of indoors) {
    if (!r.need || r.given) continue;
    const mine = wall.filter((w) => w.room === r.name);
    const type = r.unit ?? (O.unit !== 'auto' ? O.unit : mine.length || (small.includes(r.kind) && r.need <= 48000) || (r.kind === 'office' && r.need <= 24000) ? 'wall' : 'cassette');
    if (!UNIT_TYPES.includes(type)) throw new Error(`hvac: options.unit: auto, ${UNIT_TYPES.join(', ')}`);
    if (!r.unit) (auto[type] ??= []).push(r.name);
    const sizes = type === 'wall' ? WALL : CEIL;
    const n = Math.max(1, up(r.need / (sizes.at(-1) * 1.1)));
    const btu = r.btu ?? sizes.find((s) => s >= (r.need / n) * 0.999) ?? sizes.at(-1);
    if (type === 'wall') {
      if (mine.length && n === 1) addUnit(r, 'wall', r.btu ?? Math.max(btu, mine[0].btu ?? 0), mine[0].at, mine[0].rot);
      else {
        const faces = facesOf(r), d = doorOf(r);
        const far = (fc) => (d ? Math.abs(dot(sub(d, fc.e.a), fc.inw)) : 0);
        const list = faces.filter((fc) => fc.run >= 1100 * (faces.length ? 1 : 0)).sort((a, b) => (far(b) > 300 ? 1 : 0) - (far(a) > 300 ? 1 : 0) || b.run - a.run);
        for (let k = 0; k < n; k++) {
          const fc = list[0] ?? faces[0];
          if (!fc) break;
          const [a, b] = fc.run ? fc.longest : [fc.F.u0, fc.F.u1];
          addUnit(r, 'wall', btu, facePoint(fc, a + ((b - a) * (k + 0.5)) / n), deg(fc.inw));
        }
      }
    } else {
      const b = boxOf(r.poly), horiz = b[2] - b[0] >= b[3] - b[1];
      if (type === 'cassette') {
        // the units share the ceiling as evenly as their number lets them
        const W = b[2] - b[0], H = b[3] - b[1];
        let grid = null;
        for (let nx = 1; nx <= n; nx++) {
          const ny = up(n / nx), cell = [W / nx, H / ny], c = Math.max(cell[0] / cell[1], cell[1] / cell[0]) + (nx * ny - n) * 0.8;
          if (!grid || c < grid.c) grid = { nx, ny, c };
        }
        let left = n;
        for (let j = 0; j < grid.ny; j++) {
          const m = Math.min(grid.nx, up(left / (grid.ny - j)));
          left -= m;
          for (let i = 0; i < m; i++) {
            const p = [b[0] + (W * (i + 0.5)) / m, b[1] + (H * (j + 0.5)) / grid.ny];
            addUnit(r, 'cassette', btu, inside(p, r.poly) ? p : nearestIn(r.poly, p, 700), 0);
          }
        }
      } else for (let k = 0; k < n; k++) ductedIn(r, btu, horiz ? [b[0] + ((b[2] - b[0]) * k) / n, b[1], b[0] + ((b[2] - b[0]) * (k + 1)) / n, b[3]] : [b[0], b[1] + ((b[3] - b[1]) * k) / n, b[2], b[1] + ((b[3] - b[1]) * (k + 1)) / n]);
    }
  }
  units.forEach((u, i) => { u.id = `${en ? 'IU' : 'DL'}-${i + 1}`; });
  for (const d of ducts) lay(d.path, d.dia ?? d.width);

  // ---- outdoor units and refrigerant pipes
  const outdoor = [], pipes = [];
  const where = O.outdoor;
  const drop = O.riser.in + O.riser.out;
  if (units.length) {
    if (where === 'near') {
      for (const u of units) {
        const s = spotOutside(sides, u.at, { half: 500, off: 300, taken: outdoor.map((o) => o.at), gap: 1150 });
        if (!s) continue;
        const o = { id: u.id.replace(/^\D+/, en ? 'OU-' : 'DN-'), at: s.at.map(r2), rot: deg(s.side.n), btu: u.btu, units: [u.id] };
        outdoor.push(o);
        const path = lay(mk()(u.at, s.wall));
        u.pipe = routeLength(path) + dist(s.wall, s.at);
        u.out = o.id;
        pipes.push({ path: [...path, s.at], units: [u.id] });
        if (s.window) warnings.push(en ? `${o.id} hangs beside a window: move it or give options.outdoor` : `${o.id} nằm sát cửa sổ: nên dời chỗ hoặc cho options.outdoor`);
      }
    } else {
      // a row of outdoor units (or the way up to the roof) and one bundle of pipes that branches to the units
      const roof = where === 'roof';
      const c = mul(units.reduce((s, u) => add(s, u.at), [0, 0]), 1 / units.length);
      const wet = R.filter((r) => r.kind === 'wc').sort((a, b) => dist(centroid(a.poly), c) - dist(centroid(b.poly), c))[0];
      const s = Array.isArray(where) ? null : spotOutside(sides, c, { half: 550 * units.length, off: 300 });
      const root = Array.isArray(where) ? where.slice(0, 2) : roof ? (wet ? nearestIn(wet.poly, c, 150) : nearestIn(indoors[0].poly, c, 150)) : s.wall;
      if (!root) throw new Error('hvac: options.outdoor: near, row, roof or [x, y]');
      const lines = branchTree(root, units.map((u) => ({ p: u.at, to: u.id })), mk()).map((t) => lay(t.pts));
      const net = pipeNet(root, lines, units.map((u) => ({ p: u.at, q: 1, id: u.id })));
      for (const l of net.loads) units.find((u) => u.id === l.id).pipe = l.L ?? 0;
      for (const x of runsOf(net, (e) => ({ dia: e.n }))) pipes.push({ path: x.path, units: units.slice(0, x.size.dia).map((u) => u.id), n: x.size.dia, bundle: true });
      units.forEach((u, i) => {
        const id = u.id.replace(/^\D+/, en ? 'OU-' : 'DN-');
        u.out = id;
        if (roof) return outdoor.push({ id, at: null, btu: u.btu, units: [u.id] });
        const dir = s ? s.side.u : [1, 0], n = s ? s.side.n : [0, 1];
        const at = add(add(root, mul(n, s ? 300 : 0)), mul(dir, (i - (units.length - 1) / 2) * 1100));
        u.pipe += dist(root, at);
        return outdoor.push({ id, at: at.map(r2), rot: deg(n), btu: u.btu, units: [u.id] });
      });
      // the pipes run on behind the row
      if (!roof) {
        const n = s ? s.side.n : [0, 1], bk = outdoor.map((o) => sub(o.at, mul(n, s ? 230 : -230)));
        if (bk.length > 1) pipes.push({ path: [bk[0], bk.at(-1)], units: units.map((u) => u.id), bundle: true });
        pipes.push({ path: [root, sub(add(root, mul(n, s ? 300 : 0)), mul(n, s ? 230 : -230))], units: units.map((u) => u.id), bundle: true });
      }
      if (roof) {
        const rise = O.riser.roof ?? 3 * height;
        if (!O.riser.roof) note('refrigerant riser to the roof', en ? `${rise / 1000} m (options.riser.roof in mm)` : `${rise / 1000} m (options.riser.roof tính bằng mm)`);
        for (const u of units) u.pipe += rise;
      }
    }
  }
  for (const u of units) {
    const [, liquid, gas, max] = copperOf(u.btu);
    u.copper = [liquid, gas];
    u.run = (u.pipe ?? 0) + drop * 1000;
    if (u.run > max * 1000) warnings.push(en ? `${u.id}: ${Math.round(u.run / 1000)} m of refrigerant pipe, over about ${max} m for this size: bring the outdoor unit nearer or ask the maker` : `${u.id}: ống gas ${Math.round(u.run / 1000)} m, quá khoảng ${max} m của cỡ máy này: đưa dàn nóng gần hơn hoặc hỏi hãng`);
  }

  for (const r of indoors) if (r.aired && r.area - r.aired > Math.max(8, 0.2 * r.area)) warnings.push(en ? `${r.name}: ${Math.round(r.area - r.aired)} m² of this room, round the corner, have no diffuser: give it as two rooms or place units` : `${r.name}: ${Math.round(r.area - r.aired)} m² ở góc khuất của phòng chưa có miệng gió: nên chia phòng thành hai hoặc tự đặt máy`);

  // ---- the power plan of the same rooms feeds the units it knows of: say where these are others
  for (const r of indoors) {
    const mine = wall.filter((w) => w.room === r.name), say = (l, t) => `${l.length} x ${[...new Set(l.map((u) => `${u.btu}${t && u.type !== 'wall' ? ` ${u.type}` : ''}`))].join(' / ')} BTU/h`;
    const same = (l) => l.map((u) => u.btu).sort().join();
    if (mine.length && r.units.length && (same(mine) !== same(r.units) || r.units.some((u) => u.type !== 'wall'))) warnings.push(en ? `${r.name}: ${say(r.units, true)} here, ${say(mine)} on the power plan: change its air conditioning circuits` : `${r.name}: ở đây ${say(r.units, true)}, mặt bằng điện vẽ ${say(mine)}: sửa mạch điều hòa bên điện cho khớp`);
  }

  // ---- condensate: to the nearest wet room, yard or outside wall, together where the way is the same
  const drains = [];
  // the drain of a unit beside its refrigerant pipes, not on them
  const tray = (u) => { const a = (u.rot * Math.PI) / 180, x = [Math.cos(a), Math.sin(a)]; return add(add(u.at, mul(x, u.type === 'wall' ? 0 : -220)), mul([-x[1], x[0]], u.type === 'wall' ? 300 : 260)); };
  if (units.length) {
    const wet = R.filter((r) => ['wc', 'laundry', 'terrace', 'outdoor'].includes(r.kind));
    const groups = new Map();
    for (const u of units) {
      const cands = givenDrains?.length ? givenDrains.map((p) => ({ p, room: null })) : wet.map((r) => ({ p: nearestIn(r.poly, u.at, 150), room: r.name }));
      if (!cands.length) { const s = spotOutside(sides, u.at, { half: 100, off: 100 }); if (s) cands.push({ p: s.at, room: null, outside: true }); }
      const t = cands.sort((a, b) => Math.abs(a.p[0] - u.at[0]) + Math.abs(a.p[1] - u.at[1]) - Math.abs(b.p[0] - u.at[0]) - Math.abs(b.p[1] - u.at[1]))[0];
      const k = t.room ?? `${Math.round(t.p[0] / 3000)},${Math.round(t.p[1] / 3000)}`;
      if (!groups.has(k)) groups.set(k, { ...t, units: [] });
      groups.get(k).units.push(u);
    }
    for (const g of groups.values()) {
      const u0 = [...g.units].sort((a, b) => dist(b.at, g.p) - dist(a.at, g.p))[0];
      if (g.room) g.p = nearestIn(polys[g.room], u0.at, 150);
      const lines = branchTree(g.p, g.units.map((u) => ({ p: tray(u), to: u.id })), mk()).map((t) => lay(t.pts));
      const net = pipeNet(g.p, lines, g.units.map((u) => ({ p: tray(u), q: u.btu, id: u.id, ceiling: u.type !== 'wall' })));
      const D = (e) => ({ dia: e.n === 1 ? (g.units.find((u) => dist(tray(u), e.b) < 2)?.type === 'wall' || e.q <= 12000 ? 21 : 27) : e.n <= 3 ? 34 : e.n <= 8 ? 42 : 60 });
      const runs = runsOf(net, D), far = Math.max(...net.loads.filter((l) => l.ceiling).map((l) => l.L ?? 0), 0);
      drains.push({ at: g.p.map(r2), room: g.room, runs, elbows: net.fittings.filter((f) => f.kind === 'elbow').length, tees: net.fittings.filter((f) => ['tee', 'cross'].includes(f.kind)).length, units: g.units.map((u) => u.id), fall: far * O.slope });
      const room = O.slab - O.ceiling - 100;
      if (far * O.slope > room) warnings.push(en ? `condensate to ${g.room ?? 'the outside'}: ${Math.round(far * O.slope)} mm of fall, only ${Math.round(room)} mm over the ceiling: a nearer drain or a pump` : `ống nước ngưng về ${g.room ?? 'ngoài nhà'}: cần hạ ${Math.round(far * O.slope)} mm, trên trần chỉ còn ${Math.round(room)} mm: chọn điểm xả gần hơn hoặc dùng bơm`);
    }
  }

  // ---- extract: a fan in every WC, the kitchen hood, rooms with air changes given
  const outlets = [];
  if (O.exhaust) {
    for (const r of indoors) {
      const hood = r.kind === 'kitchen' && O.hood > 0 && !r.exhaust && !O.ach.kitchen;
      const ach = O.ach[r.kind] ?? 0;
      const q = r.exhaust ?? (hood ? O.hood : ach ? Math.max(r.kind === 'wc' ? 40 : 0, Math.round((ach * r.area * r.H) / 1000 / 10) * 10) : 0);
      r.ach = ach || null;
      r.out = q;
      if (!q) continue;
      // a car park is aired by its gate unless its ducts are given
      if (r.kind === 'garage') { warnings.push(en ? `${r.name}: ${q} m³/h (${ach} air changes): openings to the outside or a ducted extract (give ducts)` : `${r.name}: cần ${q} m³/h (${ach} lần/h): cửa, ô thoáng ra ngoài hoặc hệ ống hút riêng (cho ducts)`); continue; }
      const faces = facesOf(r);
      const at = hood ? (hobs.find((h) => h.room === r.name)?.at ?? (faces[0] ? facePoint(faces[0], runMid(faces[0]), 300) : centroid(r.poly))) : (givenFans.find((f) => f.room === r.name)?.at ?? centroid(r.poly));
      const s = spotOutside(sides, at, { half: 200, off: 60, taken: outdoor.filter((o) => o.at).map((o) => o.at), gap: 700 });
      const size = ductSize(q, hood ? O.v.hood : O.v.exhaust, { round: true });
      const fan = { id: '', kind: hood ? 'hood' : 'extract', at: at.map(r2), rot: hood && faces[0] ? deg(faces[0].inw) - 90 : 0, q, room: r.name };
      fans.push(fan);
      if (!s) continue;
      const path = lay(mk(size.dia)(at, s.wall), size.dia);
      ducts.push({ system: 'exhaust', path, ...size, q, L: routeLength(path), v: speed(q, size), room: r.name });
      for (let i = 1; i < path.length - 1; i++) fits.push({ kind: 'elbow', size: `Ø${size.dia}`, system: 'exhaust' });
      terminals.push({ kind: 'cap', system: 'exhaust', at: s.wall.map(r2), rot: deg(s.side.n), q, size: `Ø${size.dia}`, room: r.name });
      outlets.push(s.wall);
      if (routeLength(path) > 12000) warnings.push(en ? `${r.name}: ${Math.round(routeLength(path) / 1000)} m of extract duct: a shaft to the roof is nearer` : `${r.name}: ống hút dài ${Math.round(routeLength(path) / 1000)} m: nên đi vào hộp kỹ thuật lên mái`);
    }
  }

  // ---- fresh air: a fan and ducts for the rooms without a window and those under a ceiling system
  const want = indoors.filter((r) => r.fresh > 0 && r.units.length && (O.fresh === true || (O.fresh === 'auto' && (r.units.some((u) => u.type !== 'wall') || r.window === false))));
  for (const r of indoors) r.mech = want.includes(r);
  if (want.length) {
    const q = want.reduce((s, r) => s + r.fresh, 0);
    const loads = want.flatMap((r) => {
      const du = r.units.filter((u) => u.type === 'ducted');
      if (du.length) return du.map((u) => ({ p: sub(u.at, mul([Math.cos((u.rot * Math.PI) / 180), Math.sin((u.rot * Math.PI) / 180)], 350)), q: r.fresh / du.length, r, box: u.id }));
      const pts = freeSpots(r.poly, Math.max(1, up(r.fresh / 400)), r.units.map((u) => u.at));
      return pts.map((p) => ({ p, q: r.fresh / pts.length, r }));
    });
    const c = mul(loads.reduce((s, l) => add(s, mul(l.p, l.q)), [0, 0]), 1 / q);
    // rather not a fan over a bed or a meeting table
    const quiet = (p) => { const k = R.find((x) => inside(p, x.poly))?.kind; return !k || isOutdoor(k) || k === 'stair' || [[600, 0], [-600, 0], [0, 600], [0, -600]].some((d) => R.find((x) => inside(add(p, d), x.poly))?.kind !== k) ? 6000 : ['bedroom', 'meeting', 'living', 'hotel'].includes(k) ? 5000 : ['hall', 'storage', 'wc', 'kitchen', 'none'].includes(k) ? 0 : 2500; };
    const bias = (p, inner) => quiet(inner) + outlets.reduce((s, o) => s + (dist(o, p) < 5000 ? 4 * (5000 - dist(o, p)) : 0), 0) + outdoor.reduce((s, o) => s + (o.at && dist(o.at, p) < 2000 ? 3 * (2000 - dist(o.at, p)) : 0), 0);
    const s = spotOutside(sides, c, { half: 400, off: 60, bias });
    if (s) {
      const near = Math.min(Infinity, ...outlets.map((o) => dist(o, s.wall)));
      if (near < 4950) warnings.push(en ? `the fresh air intake is ${(near / 1000).toFixed(1)} m from an extract outlet: TCVN 5687:2024 asks for 5 m` : `miệng lấy gió tươi cách miệng thải ${(near / 1000).toFixed(1).replace('.', ',')} m: TCVN 5687:2024 yêu cầu 5 m`);
      const wallT = 200, fanAt = add(s.wall, mul(s.side.n, -(wallT + 900)));
      for (const u of units) if (u.type !== 'wall') block(u.at, 700);
      for (const f of fans) block(f.at, 250);
      const lines = branchTree(fanAt, loads.map((l) => ({ p: l.p, to: l.r.name })), mk(300)).map((t) => lay(t.pts, 300));
      const sized = (e) => ductSize(e.q, e.q > q * 0.45 ? O.v.main : O.v.branch, { hMax: O.duct_height });
      const net = flowTree(fanAt, lines, loads, 'fresh', sized);
      const missed = net.loads.filter((l) => l.L === null);
      if (missed.length) warnings.push(`fresh air: ${missed.map((l) => l.r.name).join(', ')}: no way found`);
      const sz = ductSize(q, O.v.main, { hMax: O.duct_height });
      ducts.push({ system: 'fresh', path: [s.wall, fanAt], ...sz, q, L: dist(s.wall, fanAt), v: speed(q, sz) });
      fans.push({ id: '', kind: 'fresh', at: fanAt.map(r2), rot: deg(mul(s.side.n, -1)), q, room: null });
      const lv = up(q / 3600 / O.v.louvre / 0.5 * 1e6 / 300 / 50) * 50;
      terminals.push({ kind: 'louvre', system: 'fresh', at: s.wall.map(r2), rot: deg(s.side.n), q, size: `${Math.max(300, lv)}x300`, width: Math.max(300, lv), room: null });
      for (const l of loads) if (!l.box) terminals.push({ kind: 'grille', system: 'fresh', at: l.p.map(r2), rot: 0, q: Math.round(l.q), size: '300x300', room: l.r.name });
    }
  }
  for (const f of fans) f.id = `${f.kind === 'fresh' ? (en ? 'FAF' : 'QT') : f.kind === 'hood' ? (en ? 'HD' : 'HM') : (en ? 'EF' : 'QH')}-${fans.filter((x) => x.kind === f.kind).indexOf(f) + 1}`;

  // ---- ducts given by the user
  for (const [i, g] of givenDucts.entries()) {
    if (!SYSTEMS[g.system]) throw new Error(`hvac: ducts[${i}].system: ${Object.keys(SYSTEMS).join(', ')}`);
    if (!Array.isArray(g.path) || g.path.length < 2) throw new Error(`hvac: ducts[${i}].path: two points or more`);
    const s = g.dia ? { dia: g.dia } : g.width ? { width: g.width, height: g.height ?? O.duct_height } : g.flow ? ductSize(g.flow, O.v.main, { round: g.round, hMax: O.duct_height }) : null;
    if (!s) throw new Error(`hvac: ducts[${i}]: give width and height, dia, or flow (m³/h)`);
    ducts.push({ system: g.system, path: g.path.map((p) => [...p]), ...s, q: g.flow ?? null, L: routeLength(g.path), v: g.flow ? speed(g.flow, s) : null, level: g.level, given: true });
    for (let k = 1; k < g.path.length - 1; k++) fits.push({ kind: 'elbow', size: sizeText(s), system: g.system });
  }
  ducts.forEach((d) => {
    const h = d.dia ?? d.height;
    d.level ??= Math.round((O.slab - O.clear - h) / 10) * 10;
    if (!d.flex && d.level < O.ceiling + 20 && inRoomCeiling(d)) d.low = true;
  });
  function inRoomCeiling(d) { return indoors.some((r) => d.path.some((p) => inside(p, r.poly))); }
  const low = ducts.filter((d) => d.low);
  if (low.length) warnings.push(en ? `${low.length} duct(s) (${[...new Set(low.map(sizeText))].join(', ')}) do not fit between the ceiling +${O.ceiling} and the slab or beams +${O.slab}` : `${low.length} đoạn ống gió (${[...new Set(low.map(sizeText))].join(', ')}) không đủ chỗ giữa trần +${O.ceiling} và đáy sàn, dầm +${O.slab}`);
  const cross = crossings(ducts.filter((d) => !d.flex));
  if (cross.length) warnings.push(en ? `ducts cross at ${cross.length} place(s) (${cross.slice(0, 4).map((x) => `[${x.map(Math.round).join(', ')}]`).join(', ')}): one passes over the other, check the height` : `ống gió giao nhau ở ${cross.length} chỗ (${cross.slice(0, 4).map((x) => `[${x.map(Math.round).join(', ')}]`).join(', ')}): cho đi khác cao độ, kiểm tra chiều cao trần kỹ thuật`);

  // ---- what was assumed
  const kinds = [...new Set(R.filter((r) => r.need).map((r) => r.kind))];
  const nm = (k) => NAMES[k]?.[en ? 1 : 0] ?? k;
  if (kinds.length && !options.btu) note(en ? 'cooling load' : 'tải lạnh', kinds.map((k) => `${nm(k)} ${O.btu[k]}`).join(', ') + ' BTU/h.m²');
  if (kinds.length && !options.air) note(en ? 'outdoor air' : 'gió tươi', `${kinds.map((k) => `${nm(k)} ${O.air[k]}`).join(', ')} ${en ? 'm³/h a person (TCVN 5687:2024, table E.1; check it)' : 'm³/h.người (TCVN 5687:2024, bảng E.1; cần đối chiếu lại)'}`);
  const auto2 = R.filter((r) => r.need && !rooms.find((x) => String(x.name) === r.name)?.people);
  if (auto2.length) note(en ? 'people' : 'số người', auto2.map((r) => `${r.name} ${r.people}`).join(', '));
  for (const [t, l] of Object.entries(auto)) if (O.unit === 'auto') note(en ? `${t} units` : { wall: 'máy treo tường', cassette: 'máy cassette âm trần', ducted: 'máy âm trần nối ống gió' }[t], l.join(', '));
  if (options.ceiling === undefined) note(en ? 'ceiling' : 'trần', `+${O.ceiling}`);
  if (options.slab === undefined) note(en ? 'soffit of slab and beams' : 'đáy sàn, dầm', `+${O.slab}`);
  if (units.length && options.outdoor === undefined) note(en ? 'outdoor units' : 'dàn nóng', en ? 'on the outside wall nearest to each indoor unit' : 'treo ở mặt ngoài nhà gần dàn lạnh nhất');
  if (fans.some((f) => f.kind === 'extract')) note(en ? 'WC extract' : 'hút mùi vệ sinh', `${O.ach.wc} ${en ? 'air changes an hour (TCVN 5687:2024, table F.1)' : 'lần/h (TCVN 5687:2024, bảng F.1)'}`);
  if (fans.some((f) => f.kind === 'hood') && options.hood === undefined) note(en ? 'kitchen hood' : 'máy hút mùi bếp', `${O.hood} m³/h`);
  if (ducts.length && !options.v) note(en ? 'air speeds' : 'vận tốc gió', en ? `main ${O.v.main}, branch ${O.v.branch}, extract ${O.v.exhaust} m/s` : `ống chính ${O.v.main}, ống nhánh ${O.v.branch}, ống hút ${O.v.exhaust} m/s`);
  if (units.length) note(en ? 'refrigerant pipes' : 'ống gas', en ? 'sizes usual for the capacity: the maker decides' : 'cỡ ống thường dùng theo công suất: lấy theo hãng');
  if (drains.length && options.slope === undefined) note(en ? 'condensate slope' : 'độ dốc ống nước ngưng', `${O.slope * 100}%`);
  const natural = indoors.filter((r) => r.fresh > 0 && !r.mech);
  if (natural.length) note(en ? 'natural ventilation' : 'thông gió tự nhiên', `${natural.map((r) => r.name).join(', ')}: ${en ? 'fresh air through the windows' : 'lấy gió tươi qua cửa sổ'}`);
  return { name, lang, options: O, rooms: R, units, outdoor, pipes, drains, ducts, terminals, fans, fits, sides, assumed, warnings };
}

/** n places on a ceiling away from the units on it, from each other and from the walls. */
function freeSpots(poly, n, busy) {
  const b = boxOf(poly), wall = Math.min(900, (b[2] - b[0]) / 3, (b[3] - b[1]) / 3), c = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2], pts = [];
  for (let k = 0; k < n; k++) {
    let best = null;
    for (let x = b[0] + wall; x <= b[2] - wall + 1; x += 150) for (let y = b[1] + wall; y <= b[3] - wall + 1; y += 150) {
      if (!inside([x, y], poly)) continue;
      const near = Math.min(4000, ...[...busy, ...pts].map((q) => dist(q, [x, y]))), s = near - 0.15 * dist([x, y], c);
      if (!best || s > best.s + 1) best = { p: [x, y], s };
    }
    if (best) pts.push(best.p);
  }
  return pts.length ? pts : [centroid(poly)];
}

/** Where two ducts of different runs cross each other. */
function crossings(ducts) {
  const out = [];
  for (let i = 0; i < ducts.length; i++) for (let j = i + 1; j < ducts.length; j++) {
    for (let a = 1; a < ducts[i].path.length; a++) for (let b = 1; b < ducts[j].path.length; b++) {
      const [p, q] = [ducts[i].path[a - 1], ducts[i].path[a]], [s, t] = [ducts[j].path[b - 1], ducts[j].path[b]];
      const u = sub(q, p), v = sub(t, s), d = u[0] * v[1] - u[1] * v[0];
      if (Math.abs(d) < 1) continue;
      const w = sub(s, p), k = (w[0] * v[1] - w[1] * v[0]) / d, m = (w[0] * u[1] - w[1] * u[0]) / d;
      const e = 60 / Math.hypot(...u), f = 60 / Math.hypot(...v);
      if (k > e && k < 1 - e && m > f && m < 1 - f) out.push(add(p, mul(u, k)));
    }
  }
  return out;
}

// ---------------------------------------------------------------- the plan

const BLOCK = { wall: 'MCP_M_TREO', cassette: 'MCP_M_CASSETTE', ducted: 'MCP_M_AM_TRAN' };
const TERM = { diffuser: 'MCP_M_MG_CAP', return: 'MCP_M_MG_HOI', grille: 'MCP_M_MG_30', cap: 'MCP_M_CHUP', louvre: 'MCP_M_LOUVRE' };
const FAN = { extract: 'MCP_M_QUAT_HUT', hood: 'MCP_M_HUT_MUI', fresh: 'MCP_M_QUAT_ONG' };
const HALF = { MCP_M_TREO: [450, 450], MCP_M_TREO_L: [550, 550], MCP_M_CASSETTE: [475, 475], MCP_M_AM_TRAN: [560, 560], MCP_M_MG_CAP: [300, 300], MCP_M_MG_HOI: [300, 300], MCP_M_MG_30: [150, 150], MCP_M_CHUP: [120, 120], MCP_M_LOUVRE: [200, 200], MCP_M_QUAT_HUT: [150, 150], MCP_M_HUT_MUI: [350, 350], MCP_M_QUAT_ONG: [350, 350], MCP_M_NONG: [430, 430] };
export const HVAC_MODES = ['all', 'ac', 'ventilation'];

export function hvacPlan(D, { mode = 'all', offset = [0, 0], scale = 100, legendAt = null, hard = [], limit = null } = {}) {
  const en = D.lang === 'en', sc = scale, h = 2 * sc, L = (r) => ROLE[r], text = L('hvac_text');
  const at = (p) => add(p, offset), out = [];
  const ac = mode !== 'ventilation', air = mode !== 'ac';
  const labels = labelPlacer(h, hard, limit);
  const put = (name, p, rot, layer) => {
    const q = at(p), hf = HALF[name] ?? [200, 200];
    out.push(sym(name, q, { scale: 1, rotation: r2(((rot % 360) + 360) % 360), layer, half: hf }));
    labels.taken.push([q[0] - hf[0], q[1] - hf[1], q[0] + hf[0], q[1] + hf[1]]);
  };
  // ---- ducts at their real width, open where they join
  const shown = air ? D.ducts : [];
  const shapes = shown.map((d) => ({ d, ...outline({ path: d.path, width: d.dia ?? d.width }) }));
  for (const s of shapes) {
    const layer = L(SYSTEMS[s.d.system].role);
    if (s.d.flex) {
      out.push(polyE(wave(at(s.d.path[0]), at(s.d.path[1]), s.d.dia), false, layer));
      labels.blockSegment(at(s.d.path[0]), at(s.d.path[1]), s.d.dia / 2);
      continue;
    }
    const others = shapes.filter((o) => o !== s && o.d.system === s.d.system && !o.d.flex).flatMap((o) => o.quads);
    const draw = (a, b) => outside(a, b, others).forEach(([p, q]) => out.push(lineE(at(p), at(q), layer)));
    for (const l of [s.left, s.right]) for (let i = 1; i < l.length; i++) draw(l[i - 1], l[i]);
    draw(s.left[0], s.right[0]);
    draw(s.left.at(-1), s.right.at(-1));
    for (let i = 1; i < s.d.path.length; i++) labels.blockSegment(at(s.d.path[i - 1]), at(s.d.path[i]), (s.d.dia ?? s.d.width) / 2);
  }
  // ---- pipes
  if (ac) {
    for (const p of D.pipes) {
      out.push(polyE(p.path.map(at), false, L('refrigerant')));
      for (let i = 1; i < p.path.length; i++) labels.blockSegment(at(p.path[i - 1]), at(p.path[i]));
    }
    for (const g of D.drains) {
      for (const r of g.runs) {
        out.push(polyE(r.path.map(at), false, L('condensate'), { scale_linetype: true }));
        for (let i = 1; i < r.path.length; i++) labels.blockSegment(at(r.path[i - 1]), at(r.path[i]));
      }
      out.push({ type: 'circle', center: at(g.at).map(r2), radius: r2(0.8 * sc), layer: L('condensate') });
    }
    for (const u of D.units) put(u.type === 'wall' && u.btu > 12000 ? 'MCP_M_TREO_L' : BLOCK[u.type], u.at, u.rot, L('hvac_equipment'));
    for (const o of D.outdoor) if (o.at) put('MCP_M_NONG', o.at, o.rot, L('hvac_equipment'));
  }
  if (air) {
    for (const t of D.terminals) {
      if (t.kind === 'louvre') {
        const n = [Math.cos((t.rot * Math.PI) / 180), Math.sin((t.rot * Math.PI) / 180)], v = [-n[1], n[0]], c = at(t.at);
        const q = (a, b) => add(add(c, mul(v, a)), mul(n, b));
        out.push(polyE([q(-t.width / 2, 0), q(t.width / 2, 0), q(t.width / 2, 80), q(-t.width / 2, 80)], true, L('air_terminal')));
        for (let x = -t.width / 2 + 75; x < t.width / 2 - 1; x += 75) out.push(lineE(q(x, 0), q(x, 80), L('air_terminal')));
      } else put(TERM[t.kind], t.at, t.rot, L('air_terminal'));
    }
    for (const f of D.fans) put(FAN[f.kind], f.at, f.rot, L('hvac_equipment'));
  }
  // ---- labels
  const near = (t, p, r0 = 5, r1 = 26, size = h) => {
    const pl = labels.near(t, at(p), r1 * sc, (r0 / 2) * sc);
    out.push(textE(pl.t, pl.p, size, text, pl.align));
    if (dist(pl.p, at(p)) > 9 * sc) out.push(lineE(at(p), pl.p, text));
  };
  // beside whichever of several like pieces has room
  const nearAny = (t, pts, half) => {
    const cands = [];
    for (const g of [1, 3, 6, 10]) for (const p of pts) {
      const q = at(p), e = half + g * sc;
      cands.push([add(q, [e, 0]), 'middle_left'], [add(q, [-e, 0]), 'middle_right'], [add(q, [0, e + sc]), 'middle_center'], [add(q, [0, -e - sc]), 'middle_center']);
    }
    const pl = labels.place(t, cands, { clear: true });
    if (pl) out.push(textE(t, pl.p, h, text, pl.align)); else near(t, pts[0], 9, 40);
  };
  const num = (v) => String(v).replace(/\B(?=(\d{3})+(?!\d))/g, en ? ',' : '.');
  if (ac) {
    for (const u of D.units) near([`${u.id} ${num(u.btu)} BTU/h`, `${u.id} ${num(u.btu)}`, u.id], u.at);
    for (const o of D.outdoor) if (o.at) near(o.id, o.at);
    for (const p of D.pipes) if (p.bundle && p.n > 1) edgeLabel(p.path, en ? `${p.n} pairs` : `${p.n} cặp ống gas`);
    for (const g of D.drains) {
      const r = [...g.runs].sort((a, b) => b.L - a.L)[0];
      if (r) edgeLabel(r.path, `${en ? 'CD' : 'NN'} Ø${r.size.dia} i=${en ? D.options.slope * 100 : String(D.options.slope * 100).replace('.', ',')}%`, 0, dist(...[...r.path.slice(1).map((p, i) => [r.path[i], p])].sort((a, b) => dist(...b) - dist(...a))[0]) < 12 * sc);
    }
    if (D.options.outdoor === 'roof' && D.pipes[0]) near(en ? 'REFRIGERANT PIPES UP TO THE ROOF' : 'ỐNG GAS LÊN MÁI', D.pipes[0].path[0]);
  }
  if (air) {
    for (const s of shapes.filter((x) => !x.d.flex)) {
      const d = s.d, t = `${sizeText(d)}${d.q ? ` ${num(Math.round(d.q))} m³/h` : ''}`;
      if (d.L >= 700) edgeLabel(d.path, t, d.dia ?? d.width, d.L < 1500);
    }
    const seen = new Set();
    for (const t of D.terminals) {
      if (t.kind === 'cap') continue;
      const k = `${t.room}|${t.kind}`;
      // one label for the diffusers of a room that are all alike
      const all = D.terminals.filter((x) => `${x.room}|${x.kind}` === k);
      if (seen.has(k)) continue;
      seen.add(k);
      const what = { diffuser: en ? 'SD' : 'MGC', return: en ? 'RG' : 'MGH', grille: en ? 'FG' : 'MGT', louvre: en ? 'LOUVRE' : 'LOUVRE' }[t.kind];
      nearAny(`${all.length > 1 ? `${all.length}x` : ''}${what} ${t.size} ${num(t.q)} m³/h`, all.map((x) => x.at), HALF[TERM[t.kind]]?.[0] ?? 200);
    }
    for (const f of D.fans) near([`${f.id} ${num(Math.round(f.q))} m³/h`, f.id], f.at);
  }
  function edgeLabel(path, t, width = 0, optional = false) {
    const list = path.slice(1).map((p, i) => [path[i], p]).sort((a, b) => dist(...b) - dist(...a)).slice(0, 3);
    // along the duct, on either side of it
    const cands = list.flatMap(([a, b]) => [0.5, 0.35, 0.65, 0.2, 0.8].flatMap((f) => {
      const p = at(add(a, mul(sub(b, a), f)));
      const flat = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]), g = width / 2 + 1.7 * sc;
      return flat ? [[add(p, [0, g]), 'middle_center', 0], [add(p, [0, -g]), 'middle_center', 0]] : [[add(p, [-g, 0]), 'middle_center', 90], [add(p, [g, 0]), 'middle_center', 90]];
    }));
    const pl = labels.place(t, cands, { optional: true });
    if (pl) out.push(textE(t, pl.p, h * 0.9, text, pl.align, cands.find((c) => dist(c[0], pl.p) < 0.5)?.[2] ?? 0));
    else if (!optional) {
      // no room beside it: farther off, always with a leader, so that it is not read as the size of the duct next to it
      const c = at(mul(add(...list[0]), 0.5)), far = labels.near(t, c, 26 * sc, Math.max(2.5 * sc, width / 2 + sc));
      out.push(textE(far.t, far.p, h * 0.9, text, far.align), lineE(c, far.p, text));
    }
  }
  let bottom = null;
  if (legendAt) {
    const duct = (role) => (p) => [0.9, -0.9].map((k) => lineE([p[0] - 5 * sc, p[1] + k * sc], [p[0] + 5 * sc, p[1] + k * sc], L(role)));
    // the real-size symbols, drawn to fit a row
    const S = (name, vi, eng, layer = 'hvac_equipment') => ({ draw: (p) => [sym(name, p, { scale: r2(((2.3 * sc) / Math.max(...(HALF[name] ?? [300]))) * 100) / 100, layer: L(layer) })], text: en ? eng : vi });
    const T = (k) => D.terminals.some((t) => t.kind === k), U = (k) => D.units.some((u) => u.type === k), Fn = (k) => D.fans.some((f) => f.kind === k);
    const rows = [
      ...(ac ? [
        ...(U('wall') ? [S('MCP_M_TREO', 'Dàn lạnh treo tường', 'Wall unit')] : []), ...(U('cassette') ? [S('MCP_M_CASSETTE', 'Dàn lạnh cassette âm trần', 'Ceiling cassette')] : []),
        ...(U('ducted') ? [S('MCP_M_AM_TRAN', 'Dàn lạnh âm trần nối ống gió', 'Ducted unit in the ceiling')] : []), ...(D.outdoor.some((o) => o.at) ? [S('MCP_M_NONG', 'Dàn nóng', 'Outdoor unit')] : []),
        ...(D.pipes.length ? [{ line: L('refrigerant'), text: en ? 'Refrigerant pipes (liquid and gas), insulated' : 'Cặp ống gas lỏng, hơi, bọc cách nhiệt' }] : []),
        ...(D.drains.length ? [{ line: L('condensate'), extra: { scale_linetype: true }, text: en ? 'Condensate pipe, to a drain' : 'Ống nước ngưng, dốc về điểm xả' }] : []),
      ] : []),
      ...(air ? [
        ...Object.entries(SYSTEMS).filter(([k]) => D.ducts.some((d) => d.system === k)).map(([k, s]) => ({ draw: duct(s.role), text: en ? `${s.en[0].toUpperCase()}${s.en.slice(1)} duct, at its real width` : `${ductVi(k)}, vẽ đúng bề rộng` })),
        ...(D.ducts.some((d) => d.flex) ? [{ draw: (p) => [polyE(wave([p[0] - 5 * sc, p[1]], [p[0] + 5 * sc, p[1]], 2 * sc), false, L('supply_duct'))], text: en ? 'Flexible duct' : 'Ống gió mềm' }] : []),
        ...(T('diffuser') ? [S('MCP_M_MG_CAP', 'MGC: miệng gió cấp khuếch tán 4 hướng', 'SD: supply diffuser', 'air_terminal')] : []), ...(T('return') ? [S('MCP_M_MG_HOI', 'MGH: miệng gió hồi, hồi qua trần', 'RG: return grille, through the ceiling', 'air_terminal')] : []),
        ...(T('grille') ? [S('MCP_M_MG_30', 'MGT: miệng cấp gió tươi', 'FG: fresh air grille', 'air_terminal')] : []), ...(T('louvre') ? [{ draw: (p) => [polyE([[p[0] - 3 * sc, p[1] - 0.6 * sc], [p[0] + 3 * sc, p[1] - 0.6 * sc], [p[0] + 3 * sc, p[1] + 0.6 * sc], [p[0] - 3 * sc, p[1] + 0.6 * sc]], true, L('air_terminal'))], text: en ? 'Outside louvre with insect screen' : 'Louvre ngoài nhà, có lưới chắn côn trùng' }] : []),
        ...(T('cap') ? [S('MCP_M_CHUP', 'Chụp thải ngoài tường', 'Wall outlet cap', 'air_terminal')] : []),
        ...(Fn('extract') ? [S('MCP_M_QUAT_HUT', 'Quạt hút âm trần', 'Ceiling extract fan')] : []), ...(Fn('hood') ? [S('MCP_M_HUT_MUI', 'Máy hút mùi bếp', 'Kitchen hood')] : []), ...(Fn('fresh') ? [S('MCP_M_QUAT_ONG', 'Quạt cấp gió tươi nối ống', 'Fresh air fan, in line')] : []),
      ] : []),
    ];
    const lg = legend(en ? 'LEGEND' : 'KÝ HIỆU ĐIỀU HÒA, THÔNG GIÓ', rows, legendAt, sc, text, text);
    out.push(...lg.entities);
    bottom = lg.bottom;
  }
  return { entities: maskTexts(out), legendBottom: bottom };
}
/** A flexible duct as a zigzag at its real width. */
function wave(a, b, w) {
  const L = dist(a, b), n = Math.max(2, Math.round(L / (w * 0.45))), u = unit(sub(b, a)), v = [-u[1], u[0]];
  return [a, ...Array.from({ length: n }, (_, i) => add(add(a, mul(u, ((i + 0.5) * L) / n)), mul(v, (i % 2 ? -1 : 1) * w * 0.4))), b];
}

export function hvacNotes(D, mode = 'all') {
  const O = D.options, en = D.lang === 'en', c = (v) => (en ? String(v) : String(v).replace('.', ','));
  const ac = mode !== 'ventilation' && D.units.length, air = mode !== 'ac' && (D.ducts.length || D.fans.length);
  return (en ? [
    `Heights from the finished floor: ceiling +${O.ceiling}, slab and beams +${O.slab}.`,
    ...(ac ? ['Refrigerant pipes in copper, each insulated on its own; sizes, longest run and gas charge by the maker of the units.',
      `Condensate pipes in uPVC, insulated in the ceiling, fall ${O.slope * 100}% to the drain, with a trap at the drain; the fall is tested with water before the ceiling closes.`,
      'Each unit has its own circuit (see the electrical set).'] : []),
    ...(air ? [`Ducts in galvanised sheet; supply ducts insulated; flexible ducts no longer than 2 m (TCVN 5687:2024).`,
      'Outside intakes at least 2 m over the ground and 5 m from extract outlets (TCVN 5687:2024, 6.4).',
      'Fire dampers where a duct passes a fire wall, a floor or a shaft; WC doors with a 10 mm gap under them.'] : []),
    'Preliminary plan: an air conditioning engineer checks loads, sizes and positions, and co-ordinates them with beams, lights and sprinklers.',
  ] : [
    `Cao độ tính từ mặt sàn hoàn thiện: trần +${O.ceiling}, đáy sàn, đáy dầm +${O.slab}.`,
    ...(ac ? ['Ống gas bằng đồng, bọc cách nhiệt riêng từng ống; cỡ ống, chiều dài tối đa và lượng gas nạp theo hãng máy.',
      `Ống nước ngưng uPVC, đoạn trong trần bọc cách nhiệt, dốc ${c(O.slope * 100)}% về điểm xả, có bẫy nước; thử nước trước khi đóng trần.`,
      'Mỗi máy một mạch điện riêng (xem bộ bản vẽ điện).'] : []),
    ...(air ? ['Ống gió tôn tráng kẽm, ống cấp lạnh bọc cách nhiệt; ống gió mềm dài không quá 2 m (TCVN 5687:2024).',
      'Miệng lấy gió ngoài cao hơn mặt đất tối thiểu 2 m, cách miệng thải tối thiểu 5 m (TCVN 5687:2024, mục 6.4).',
      'Lắp van chặn lửa ở chỗ ống gió qua tường ngăn cháy, qua sàn, vào hộp kỹ thuật; cửa phòng vệ sinh hở chân 10 mm.'] : []),
    'Bản vẽ sơ bộ: kỹ sư điều hòa thông gió kiểm tra tải, cỡ ống, vị trí và phối hợp với dầm, đèn, chữa cháy.',
  ]);
}

// ---------------------------------------------------------------- tables and quantities

export function loadTable(D) {
  const en = D.lang === 'en', R = D.rooms.filter((r) => r.need);
  const T = { wall: ['treo tường', 'wall'], cassette: ['cassette', 'cassette'], ducted: ['âm trần nối ống', 'ducted'] };
  return {
    title: en ? 'COOLING LOAD AND UNITS' : 'BẢNG TẢI LẠNH VÀ CHỌN MÁY', widths: [44, 36, 18, 22, 24, 22, 60],
    rows: [en ? ['ROOM', 'USE', 'AREA m²', 'BTU/h.m²', 'LOAD BTU/h', 'LOAD kW', 'UNITS'] : ['PHÒNG', 'CÔNG NĂNG', 'DT m²', 'BTU/h.m²', 'TẢI BTU/h', 'TẢI kW', 'MÁY CHỌN'],
      ...R.map((r) => [r.name, NAMES[r.kind]?.[en ? 1 : 0] ?? r.kind, Math.round(r.area * 10) / 10, Math.round(r.need / r.area), Math.round(r.need / 100) * 100, Math.round((r.need / 3412) * 10) / 10,
        [...new Map(r.units.map((u) => [`${u.type}|${u.btu}`, u])).values()].map((u) => `${r.units.filter((x) => x.type === u.type && x.btu === u.btu).length} x ${T[u.type][en ? 1 : 0]} ${u.btu}`).join(', ')])],
  };
}
export function airTable(D) {
  const en = D.lang === 'en', R = D.rooms.filter((r) => r.fresh > 0 || r.out > 0);
  return {
    title: en ? 'VENTILATION' : 'BẢNG THÔNG GIÓ', widths: [44, 20, 18, 26, 26, 24, 66],
    rows: [en ? ['ROOM', 'VOLUME m³', 'PEOPLE', 'FRESH AIR m³/h', 'EXTRACT m³/h', 'CHANGES /h', 'HOW'] : ['PHÒNG', 'THỂ TÍCH m³', 'NGƯỜI', 'GIÓ TƯƠI m³/h', 'HÚT THẢI m³/h', 'LẦN/h', 'CÁCH THÔNG GIÓ'],
      ...R.map((r) => {
        const V = (r.area * r.H) / 1000, q = r.out || r.fresh;
        return [r.name, Math.round(V * 10) / 10, r.people ?? '', r.fresh || '', r.out || '', Math.round((q / V) * 10) / 10,
          r.out ? (r.kind === 'kitchen' ? (en ? 'hood to the outside' : 'máy hút mùi thải ra ngoài') : r.kind === 'garage' ? (en ? 'openings to the outside' : 'cửa, ô thoáng ra ngoài') : (en ? 'extract fan to the outside' : 'quạt hút thải ra ngoài')) : r.mech ? (en ? 'fresh air fan and ducts' : 'quạt cấp gió tươi và ống gió') : (en ? 'windows' : 'cửa sổ')];
      })],
  };
}

export function hvacQuantities(D) {
  const en = D.lang === 'en', O = D.options, rows = [];
  let n = 0;
  const head = (item) => rows.push({ head: true, item });
  const row = (item, unitName, q, how, { waste = 0, pack = null, packUnit = null } = {}) => {
    if (!(q > 0)) return;
    const net = ['m', 'm²'].includes(unitName) ? Math.round(q * 10) / 10 : Math.round(q);
    if (!net) return;
    rows.push({ stt: ++n, item, unit: unitName, q: net, waste, pack, order: up((net * (1 + waste)) / (pack ?? 1)), order_unit: packUnit ?? unitName, how });
  };
  const m = (v) => { const s = String(Math.round(v * 100) / 100); return en ? s : s.replace('.', ','); };
  const pcs = en ? 'pcs' : 'cái', set = en ? 'set' : 'bộ';
  const group = (l, f) => { const g = new Map(); for (const x of l) g.set(f(x), [...(g.get(f(x)) ?? []), x]); return [...g]; };
  const sum = (l, f) => l.reduce((s, x) => s + f(x), 0);
  if (D.units.length) {
    head(en ? 'AIR CONDITIONERS' : 'MÁY ĐIỀU HÒA');
    const T = { wall: ['Điều hòa treo tường', 'Wall split air conditioner'], cassette: ['Điều hòa cassette âm trần', 'Cassette air conditioner'], ducted: ['Điều hòa âm trần nối ống gió', 'Ducted air conditioner'] };
    for (const [k, l] of group([...D.units].sort((a, b) => a.btu - b.btu), (u) => `${u.type}|${u.btu}`)) row(`${T[l[0].type][en ? 1 : 0]} ${k.split('|')[1]} BTU/h (${en ? 'indoor and outdoor unit, control' : 'dàn lạnh, dàn nóng, điều khiển'})`, set, l.length, l.map((u) => u.id).join(', '));
    row(en ? 'Bracket or stand of the outdoor unit' : 'Giá đỡ dàn nóng', set, D.outdoor.length, en ? 'one a unit' : 'mỗi dàn nóng 1 bộ');
    row(en ? 'Ceiling hangers of the indoor unit (4 threaded rods M10)' : 'Bộ treo dàn lạnh âm trần (4 ty ren M10)', set, D.units.filter((u) => u.type !== 'wall').length, en ? 'cassette and ducted units' : 'máy cassette, máy nối ống gió');
    head(en ? 'REFRIGERANT PIPES' : 'ỐNG GAS');
    const cu = D.units.flatMap((u) => u.copper.map((d, i) => ({ d, i, u })));
    const why = (l) => `${l.map((x) => `${x.u.id} ${m(x.u.run / 1000)}`).join(', ')} m; ${en ? `with ${m(O.riser.in + O.riser.out)} m vertical each` : `gồm ${m(O.riser.in + O.riser.out)} m đoạn đứng mỗi máy`}`;
    for (const [d, l] of group([...cu].sort((a, b) => a.d - b.d), (x) => x.d)) {
      row(en ? `Copper pipe Ø${m(d)}` : `Ống đồng Ø${m(d)}`, 'm', sum(l, (x) => x.u.run) / 1000, why(l), { waste: O.waste.pipe, pack: O.coil, packUnit: en ? `coils of ${O.coil} m` : `cuộn ${O.coil} m` });
      row(en ? `Pipe insulation Ø${m(d)}` : `Bảo ôn ống Ø${m(d)}`, 'm', sum(l, (x) => x.u.run) / 1000, en ? 'as the pipe' : 'theo chiều dài ống', { waste: O.waste.pipe });
    }
    row(en ? 'Pipe hangers and clamps' : 'Kẹp, ty treo ống gas', pcs, sum(D.units, (u) => up(u.run / O.pipe_hanger)), en ? `every ${O.pipe_hanger} mm` : `cách nhau ${O.pipe_hanger} mm`);
    const dr = D.drains.flatMap((g) => g.runs.map((r) => ({ ...r, g })));
    if (dr.length) {
      head(en ? 'CONDENSATE PIPES' : 'ỐNG NƯỚC NGƯNG');
      for (const [d, l] of group([...dr].sort((a, b) => a.size.dia - b.size.dia), (r) => r.size.dia)) {
        row(en ? `uPVC pipe D${d}` : `Ống uPVC D${d}`, 'm', sum(l, (r) => r.L) / 1000, en ? `level runs to ${[...new Set(l.map((r) => r.g.room ?? 'outside'))].join(', ')}` : `đoạn ngang về ${[...new Set(l.map((r) => r.g.room ?? 'ngoài nhà'))].join(', ')}`, { waste: O.waste.drain, pack: O.stick, packUnit: en ? `bars of ${O.stick} m` : `cây ${O.stick} m` });
        row(en ? `Pipe insulation D${d}` : `Bảo ôn ống D${d}`, 'm', sum(l, (r) => r.L) / 1000, en ? 'as the pipe' : 'theo chiều dài ống', { waste: O.waste.drain });
      }
      row(en ? 'Elbows of condensate pipes' : 'Co ống nước ngưng', pcs, sum(D.drains, (g) => g.elbows) + D.units.length, en ? 'turns, one at each unit' : 'chỗ rẽ và mỗi máy 1 cái');
      row(en ? 'Tees of condensate pipes' : 'Tê ống nước ngưng', pcs, sum(D.drains, (g) => g.tees), en ? 'branches' : 'chỗ rẽ nhánh');
      row(en ? 'Trap at the drain' : 'Bẫy nước ở điểm xả', pcs, D.drains.length, en ? 'one a drain' : 'mỗi điểm xả 1 cái');
    }
  }
  const rigid = D.ducts.filter((d) => !d.flex), flex = D.ducts.filter((d) => d.flex);
  if (D.ducts.length) head(en ? 'DUCTS' : 'ỐNG GIÓ');
  for (const [sys, l0] of group(rigid, (d) => d.system)) {
    for (const [s, l] of group(l0, sizeText)) {
      const d = l[0], per = d.dia ? Math.PI * d.dia : 2 * (d.width + d.height), len1 = sum(l, (x) => x.L) / 1000, big = d.dia ?? Math.max(d.width, d.height);
      row(en ? `${SYSTEMS[sys].en[0].toUpperCase()}${SYSTEMS[sys].en.slice(1)} duct ${s}, sheet ${sheetOf(big)} mm` : `${ductVi(sys)} ${s}, tôn ${m(sheetOf(big))} mm`, 'm', len1, en ? 'centre lines, fittings not deducted' : 'theo tim ống, không trừ phụ kiện', { waste: O.waste.duct });
      row(en ? `  sheet of duct ${s}` : `  diện tích tôn ống ${s}`, 'm²', len1 * per / 1000, `${m(per / 1000)} m x ${m(len1)} m`, { waste: O.waste.duct });
    }
    if (['supply', 'return'].includes(sys)) row(en ? `Duct insulation, ${SYSTEMS[sys].en}` : `Bảo ôn ống gió ${SYSTEMS[sys].vi}`, 'm²', sum(l0, (d) => (d.dia ? Math.PI * (d.dia + 50) : 2 * (d.width + d.height + 100)) * d.L) / 1e6, en ? '25 mm thick, outside of the duct' : 'dày 25 mm, tính mặt ngoài', { waste: O.waste.duct });
  }
  for (const [d, l] of group(flex, (x) => x.dia)) row(en ? `Insulated flexible duct Ø${d}` : `Ống gió mềm có bảo ôn Ø${d}`, 'm', sum(l, (x) => x.L) / 1000, en ? `${l.length} pieces to the diffusers` : `${l.length} đoạn nối miệng gió`, { waste: O.waste.duct });
  const K = { elbow: ['Co', 'Elbow'], tee: ['Tê', 'Tee'], cross: ['Thập', 'Cross'], reducer: ['Côn thu', 'Reducer'], cap: ['Bịt đầu', 'End cap'], collar: ['Cổ trích gót giày', 'Take-off collar'] };
  for (const [k, l] of group(D.fits, (f) => `${f.kind}|${f.size}`)) row(`${K[l[0].kind][en ? 1 : 0]} ${k.split('|')[1]}`, pcs, l.length, [...new Set(l.map((f) => (en ? SYSTEMS[f.system].en : ductVi(f.system).toLowerCase())))].join(', '));
  row(en ? 'Duct hangers (2 threaded rods M8, angle)' : 'Bộ treo ống gió (2 ty M8, thanh đỡ)', set, sum(rigid, (d) => up(d.L / O.duct_hanger)), en ? `every ${O.duct_hanger} mm` : `cách nhau ${O.duct_hanger} mm`);
  if (D.terminals.length || D.fans.length) {
    head(en ? 'GRILLES AND FANS' : 'MIỆNG GIÓ, QUẠT');
    const N = { diffuser: ['Miệng gió cấp khuếch tán', 'Supply diffuser'], return: ['Miệng gió hồi', 'Return grille'], grille: ['Miệng cấp gió tươi', 'Fresh air grille'], cap: ['Chụp thải ngoài tường', 'Wall outlet cap'], louvre: ['Louvre lấy gió có lưới', 'Intake louvre with screen'] };
    for (const [k, l] of group(D.terminals, (t) => `${t.kind}|${t.size}`)) row(`${N[l[0].kind][en ? 1 : 0]} ${k.split('|')[1]}`, pcs, l.length, [...new Set(l.map((t) => t.room).filter(Boolean))].join(', '));
    const Fn = { extract: ['Quạt hút âm trần', 'Ceiling extract fan'], hood: ['Máy hút mùi bếp', 'Kitchen hood'], fresh: ['Quạt cấp gió tươi nối ống', 'Fresh air fan, in line'] };
    for (const [k, l] of group(D.fans, (f) => `${f.kind}|${f.q}`)) row(`${Fn[l[0].kind][en ? 1 : 0]} ${Math.round(Number(k.split('|')[1]))} m³/h`, pcs, l.length, l.map((f) => `${f.id}${f.room ? ` ${f.room}` : ''}`).join(', '));
  }
  return { rows };
}

/** The loads as a live sheet: area x BTU/m2, both in yellow. */
export function loadSheet(D) {
  const en = D.lang === 'en', head = (v) => ({ v, s: 'head' }), t = (v) => ({ v, s: 'text' });
  const rows = [[{ v: en ? 'COOLING LOAD AND FRESH AIR' : 'TẢI LẠNH VÀ GIÓ TƯƠI', s: 'title' }], [{ v: en ? 'Yellow cells: inputs you may change. Preliminary: an air conditioning engineer checks it.' : 'Ô màu vàng: số liệu nhập, sửa được. Sơ bộ: kỹ sư điều hòa thông gió kiểm tra.', s: 'note' }], [],
    (en ? ['ROOM', 'AREA m²', 'BTU/h.m²', 'LOAD BTU/h', 'LOAD kW', 'UNITS BTU/h', 'UNITS / LOAD', 'PEOPLE', 'm³/h A PERSON', 'FRESH AIR m³/h'] : ['PHÒNG', 'DT m²', 'BTU/h.m²', 'TẢI BTU/h', 'TẢI kW', 'MÁY CHỌN BTU/h', 'MÁY / TẢI', 'SỐ NGƯỜI', 'm³/h.NGƯỜI', 'GIÓ TƯƠI m³/h']).map(head)];
  for (const r of D.rooms.filter((x) => x.need)) {
    const k = rows.length + 1;
    rows.push([t(r.name), { v: Math.round(r.area * 100) / 100, s: 'input' }, { v: Math.round((r.need / r.area) * 100) / 100, s: 'input' }, { f: `B${k}*C${k}`, s: 'int' }, { f: `D${k}/3412`, s: 'num2' }, { v: r.units.reduce((s, u) => s + u.btu, 0), s: 'inputInt' }, { f: `F${k}/D${k}`, s: 'num2' }, { v: r.people, s: 'inputInt' }, { v: Math.round((r.fresh / r.people) * 100) / 100, s: 'input' }, { f: `H${k}*I${k}`, s: 'int' }]);
  }
  return { name: en ? 'Loads' : 'Tải lạnh, gió tươi', rows, widths: [30, 10, 11, 13, 10, 15, 12, 10, 14, 15], freeze: 4 };
}

/** The floors of a building as one design, for the bill: rooms and units keep the name of their floor. */
export function joinHvac(list) {
  if (list.length === 1) return list[0];
  const out = { ...list[0], name: '', rooms: [], units: [], outdoor: [], pipes: [], drains: [], ducts: [], terminals: [], fans: [], fits: [] };
  for (const D of list) {
    const tag = (n) => (n ? `${D.name} ${n}` : D.name), units = new Map(D.units.map((u) => [u, { ...u, id: `${u.id} ${D.name}`, room: tag(u.room) }]));
    out.units.push(...units.values());
    out.rooms.push(...D.rooms.map((r) => ({ ...r, name: tag(r.name), units: r.units.map((u) => units.get(u)) })));
    out.outdoor.push(...D.outdoor);
    out.pipes.push(...D.pipes);
    out.drains.push(...D.drains.map((g) => ({ ...g, room: g.room && tag(g.room) })));
    out.ducts.push(...D.ducts);
    out.fits.push(...D.fits);
    out.terminals.push(...D.terminals.map((t) => ({ ...t, room: t.room && tag(t.room) })));
    out.fans.push(...D.fans.map((f) => ({ ...f, id: `${f.id} ${D.name}`, room: f.room })));
  }
  return { ...out, warnings: list.flatMap((D) => D.warnings.map((w) => `${D.name}: ${w}`)), assumed: joinAssumed(list) };
}

export const hvacSummary = (D) => ({
  rooms: D.rooms.filter((r) => r.need || r.out).map((r) => ({ room: r.name, kind: r.kind, area_m2: Math.round(r.area * 10) / 10, load_btu: r.need ? Math.round(r.need) : undefined, units: r.units.map((u) => `${u.id} ${u.type} ${u.btu}`).join(', ') || undefined, people: r.people, fresh_m3h: r.fresh || undefined, extract_m3h: r.out || undefined })),
  outdoor: D.outdoor.map((o) => `${o.id} ${o.btu} BTU/h${o.at ? ` at [${o.at.map(Math.round).join(', ')}]` : ''}`),
  refrigerant_m: Object.fromEntries(D.units.map((u) => [u.id, Math.round(u.run / 100) / 10])),
  condensate: D.drains.map((g) => `${g.units.join(', ')} to ${g.room ?? 'outside'}: ${Math.round(g.runs.reduce((s, r) => s + r.L, 0) / 100) / 10} m`),
  ducts: D.ducts.filter((d) => !d.flex).map((d) => `${d.system} ${sizeText(d)}: ${Math.round(d.L / 100) / 10} m${d.q ? `, ${Math.round(d.q)} m³/h, ${Math.round(d.v * 10) / 10} m/s` : ''}`),
  fans: D.fans.map((f) => `${f.id} ${f.room ?? ''} ${Math.round(f.q)} m³/h`),
  warnings: D.warnings.length ? D.warnings : undefined,
});
