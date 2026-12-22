// The slab reinforcement plan (mặt bằng bố trí thép sàn) and the column schedule (bảng thống kê cột) of the preliminary
// calculation (calc.mjs): the bars it designed, with the marks, spacings and counts of the bar schedule (boq.mjs
// rebarGroups), so that the plan, the details and the bill say the same. Pure geometry: returns draw_entities specs.
import { columnGroups, rebarGroups } from './boq.mjs';
import { floorsOf } from './elevation.mjs';
import { labelPlacer, lineE, maskTexts, polyE, textE } from './mep.mjs';
import { num, PlanError } from './plan.mjs';
import { runsOn } from './solids.mjs';
import { dimStyleName, floorTag, TEXT_STYLE, textWidth, viewTitle } from './standards.mjs';
import { framingPlan, kgPerM, rcCallout, rcSection, SL } from './structure.mjs';
import { sym } from './symbols.mjs';

const r2 = (v) => Math.round(v * 100) / 100;
const P = (x, y) => [r2(x), r2(y)];
const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const lv = (mm) => (Math.abs(mm) < 0.5 ? '±0.000' : `${mm > 0 ? '+' : '-'}${(Math.abs(mm) / 1000).toFixed(3)}`);
const LAP = 40; // bar diameters, as the bar schedule counts them

/** The slab of the calculation that a call names: a floor by its number (from 2) or name, or the roof. */
export function slabOf(R, floor) {
  const slabs = R.slabs.filter((S) => S.kind !== 'foundation');
  const key = String(floor ?? '').trim();
  if (/^(roof|mái|mai)$/i.test(key)) return slabs.find((S) => S.kind === 'roof');
  if (/^\d+$/.test(key)) return slabs.filter((S) => S.kind === 'floor')[Number(key) - 2] ?? null;
  return slabs.find((S) => S.name === key) ?? null;
}

/** The longest free part of [lo, hi] off the given intervals. */
function freeRun(lo, hi, cuts) {
  let best = [lo, lo], u = lo;
  for (const [a, b] of [...cuts].filter(([a, b]) => b > lo && a < hi).sort((p, q) => p[0] - q[0]).concat([[hi, hi]])) {
    if (a - u > best[1] - best[0]) best = [u, a];
    u = Math.max(u, b);
  }
  return best;
}

/**
 * Where the bars of a slab go: one bar per panel and layer, one per beam it goes over, one of each kind per balcony:
 * [{mark, bar: {d, s}, layer: bottom | top, axis: x | y, a, b (along), c (across), span: [across from, to], note}].
 * place: where in its panel a bar is drawn (fractions): the bars along X, along Y, those over the beams.
 */
export function slabBars(S, wells = [], place = {}) {
  const { x: fx = 0.3, y: fy = 0.32, over: fo = 0.62 } = place;
  const cells = S.loads?.cells ?? [], D = S.design;
  const bx = D?.x ?? { d: 8, s: 200 }, by = D?.y ?? { d: 8, s: 200 }, bt = D?.top ?? { d: 8, s: 200 }, be = { d: 8, s: 200 };
  const tag = S.tag ?? floorTag(S.name, S.name.replace(/\s+/g, '')), id = `S${tag}`;
  const out = [];
  // a bar along an axis at c, kept off the stair wells: the place where it runs longest, the first of the places asked for
  const along = (axis, lo, hi, places) => {
    const i = axis === 'x' ? 0 : 1, runs = places.map((c) => {
      const cuts = wells.filter((w) => c > w[1 - i] - 50 && c < w[3 - i] + 50).map((w) => [w[i], w[2 + i]]);
      const [a, b] = freeRun(lo, hi, cuts);
      return { c, a, b };
    });
    const most = Math.max(...runs.map((r) => r.b - r.a));
    return runs.find((r) => r.b - r.a > most - 1);
  };
  // where a bar over a beam stands: near 0.62 of the length, off the stair wells; null where there is no slab along it
  const spot = (axis, lo, hi, a, b) => {
    const i = axis === 'x' ? 0 : 1;
    return [fo, 0.62, 0.55, 0.7, 0.45, 0.8, 0.35, 0.88, 0.2, 0.1].map((f) => lo + (hi - lo) * f).find((c) => !wells.some((w) => c > w[1 - i] - 100 && c < w[3 - i] + 100 && Math.min(b, w[2 + i]) - Math.max(a, w[i]) > 50)) ?? null;
  };
  for (const [ci, c] of cells.entries()) {
    if ((c.stair ?? 0) >= 0.5) continue;
    // the bars of neighbouring panels stand a little apart, so that their ends over the beam are seen
    const nudge = (ci % 2) * 0.05;
    const wx = c.x1 - c.x0, wy = c.y1 - c.y0, lmin = Math.min(wx, wy);
    const at = (lo, w, fs) => fs.map((f) => lo + w * f);
    const X = along('x', c.x0, c.x1, at(c.y0, wy, [fx + nudge, fx - 0.08, fx + 0.08, 0.75, 0.12, 0.88])), Y = along('y', c.y0, c.y1, at(c.x0, wx, [fy + nudge, fy - 0.08, fy + 0.08, 0.78, 0.12, 0.88]));
    // 100 past the axis of the beam at each end, as the schedule measures them; a bar cut at an opening stops there
    const ends = (r, lo, hi) => [r.a <= lo + 1 ? r.a - 100 : r.a + 30, r.b >= hi - 1 ? r.b + 100 : r.b - 30];
    if (X.b - X.a > 300) { const [a, b] = ends(X, c.x0, c.x1); out.push({ mark: `${id}-1`, bar: bx, layer: 'bottom', axis: 'x', a, b, c: X.c, span: [c.y0, c.y1], cell: c }); }
    if (Y.b - Y.a > 300) { const [a, b] = ends(Y, c.y0, c.y1); out.push({ mark: `${id}-2`, bar: by, layer: 'bottom', axis: 'y', a, b, c: Y.c, span: [c.x0, c.x1], cell: c }); }
    for (const [side, e] of Object.entries(c.e)) {
      if (!e) continue;
      const vertical = side === 'left' || side === 'right', axis = vertical ? 'x' : 'y', edge = { left: c.x0, right: c.x1, bottom: c.y0, top: c.y1 }[side];
      const lo = vertical ? c.y0 : c.x0, hi = vertical ? c.y1 : c.x1;
      if (runsOn(c, side, cells)) {
        // drawn once, from the panel before the beam
        if (side === 'left' || side === 'bottom') continue;
        for (const o of cells.filter((q) => q !== c && (q.stair ?? 0) < 0.5 && Math.abs((vertical ? q.x0 : q.y0) - edge) < 60)) {
          const l = Math.max(lo, vertical ? o.y0 : o.x0), h = Math.min(hi, vertical ? o.y1 : o.x1);
          if (h - l < 100) continue;
          const r = lmin / 4, r1 = Math.min(o.x1 - o.x0, o.y1 - o.y0) / 4, v = spot(axis, l, h, edge - r, edge + r1);
          if (v === null) continue;
          out.push({ mark: `${id}-3`, bar: bt, layer: 'top', axis, a: edge - r, b: edge + r1, c: v, span: [l, h], legs: [r, r1], over: edge });
        }
      } else {
        const r = lmin / 4, low = side === 'left' || side === 'bottom', mid = spot(axis, lo, hi, low ? edge : edge - r, low ? edge + r : edge);
        if (mid === null) continue;
        // the panel's own edge beam: into the panel only
        out.push({ mark: `${id}-4`, bar: be, layer: 'top', axis, a: low ? edge - 80 : edge - r, b: low ? edge + r : edge + 80, c: mid, span: [lo, hi], legs: [r], over: edge });
      }
    }
  }
  (S.balconyDesign ?? []).forEach((b, i) => {
    const bid = `BC${tag}${S.balconyDesign.length > 1 ? `.${i + 1}` : ''}`, [x0, y0, x1, y1] = b.box, horiz = b.horiz ?? (x1 - x0 >= y1 - y0);
    const lo = horiz ? x0 : y0, hi = horiz ? x1 : y1, near = b.axis ?? (horiz ? y0 : x0), mid = horiz ? (y0 + y1) / 2 : (x0 + x1) / 2, dir = mid >= near ? 1 : -1;
    const tip = horiz ? (dir > 0 ? y1 : y0) : (dir > 0 ? x1 : x0), out0 = b.d * 1000, back = Math.max(out0, LAP * b.top.d), axis = horiz ? 'y' : 'x';
    const run = (from, to) => (from < to ? [from, to] : [to, from]);
    const [ta, tb] = run(near - dir * back, tip - dir * 20), [ba, bb] = run(near - dir * 100, tip - dir * 20);
    out.push({ mark: `${bid}-1`, bar: b.top, layer: 'top', axis, a: ta, b: tb, c: lo + (hi - lo) * 0.45, span: [lo, hi], legs: dir > 0 ? [back, out0] : [out0, back], over: near });
    out.push({ mark: `${bid}-2`, bar: b.dist, layer: 'bottom', axis, a: ba, b: bb, c: lo + (hi - lo) * 0.7, span: [lo, hi] });
    out.push({ mark: `${bid}-3`, bar: b.dist, layer: 'bottom', axis: horiz ? 'x' : 'y', a: lo + 20, b: hi - 20, c: (near + tip) / 2, span: run(near, tip), note: 2 });
  });
  return out;
}

/** The notes of the slab reinforcement plan. */
export function slabRebarNotes(R, S, lang = 'vi') {
  const en = lang === 'en', c = R.names;
  return en ? [
    `Concrete ${c.concrete}; bars Ø < 10 ${c.stirrupSteel}, Ø ≥ 10 ${c.steel}. Slab ${S.slab} thick, cover 20.`,
    'Hooks up or to the left: bottom layer; hooks down or to the right: top layer. One bar stands for its whole panel; its spacing is given.',
    'The marks are those of the bar schedule. L: length of the bar; a + b: length each side of the beam axis.',
    'The bars of the shorter way lie lowest. Laps 40d, staggered; no lap of the bottom bars at midspan or of the top bars over the beams.',
    'Top bars stand on chairs; distribution bars Ø8a250 under them where there is no other bar (not in the table).',
    'Where the edge of an opening has no beam: 2Ø12 along each edge, top and bottom, 40d past the corners (not in the table).',
    'Preliminary design: the structural engineer checks it, calculates it again and signs it before construction.',
  ] : [
    `Bê tông ${c.concrete}; thép Ø < 10 ${c.stirrupSteel}, Ø ≥ 10 ${c.steel}. Sàn dày ${S.slab}, lớp bảo vệ 20.`,
    'Móc quay lên trên hoặc sang trái: thép lớp dưới; móc quay xuống dưới hoặc sang phải: thép lớp trên. Mỗi thanh vẽ đại diện cho cả ô sàn, khoảng cách ghi trên thanh.',
    'Số hiệu thép trùng bảng thống kê cốt thép. L: chiều dài thanh; a + b: chiều dài mỗi bên tính từ trục dầm.',
    'Thép theo phương cạnh ngắn đặt dưới cùng. Nối chồng 40d, so le; không nối thép dưới ở giữa nhịp, không nối thép mũ trên dầm.',
    'Thép mũ đặt trên con kê; thép cấu tạo Ø8a250 giữ thép mũ ở chỗ không có thanh khác (chưa tính trong bảng).',
    'Mép lỗ mở không có dầm: gia cường 2Ø12 mỗi cạnh, lớp trên và lớp dưới, kéo qua góc 40d (chưa tính trong bảng).',
    'Thiết kế sơ bộ: kỹ sư kết cấu kiểm tra, tính toán lại và ký xác nhận trước khi thi công.',
  ];
}

/**
 * The reinforcement plan of one slab over its framing (beams and columns without their names): the bars with their
 * marks, spacings and lengths. Returns {entities, sched (rebarSchedule of the slab), bounds of the plan, crowded}.
 */
export function slabRebarPlan({ R, S, spec, scale = 100, lang = 'vi', title }) {
  if (!S || S.kind === 'foundation') throw new PlanError('no such slab: a floor from 2 up (number or name) or "roof"');
  const sc = scale, en = lang === 'en', h = 2 * sc, F = floorsOf(spec), k = S.kind === 'roof' ? F.length : F.findIndex((f) => f.name === S.name);
  const below = F[k - 1];
  const base = framingPlan({
    spec: below.spec, level: S.level, slab: S.slab, name: S.name, prefix: 'D', scale: sc, lang, column: { sizes: R.design.columns }, balconies: S.balconies ?? [], bare: true,
    title: title ?? (en ? `REINFORCEMENT PLAN - SLAB ${S.name} (${lv(S.level)})` : `MẶT BẰNG THÉP SÀN ${S.name} (${lv(S.level)})`),
  });
  // the bars drawn at several places of their panels: the drawing whose labels have the most room
  let best = null;
  for (const x of [0.3, 0.42, 0.22]) for (const y of [0.32, 0.24, 0.42]) for (const over of [0.62, 0.52, 0.72]) for (const reach of [0.86, 0.75, 0.6]) {
    if (best?.score === 0) break;
    const r = drawBars(base, slabBars(S, base.wells, { x, y, over }), { sc, h, en, reach });
    if (!best || r.score < best.score) best = r;
  }
  const group = rebarGroups(R, lang).find((g) => g.slab === S.name);
  // a label that has no free place crosses a line: the line is masked behind it
  return { entities: maskTexts([...base.entities, ...best.entities]), sched: group?.sched ?? null, bars: best.bars, crowded: best.crowded, plan: base.extent };
}

/** The bars over the framing with their labels; score: how many labels cross something, stand off their bar or off the plan. */
function drawBars(base, bars, { sc, h, en, reach }) {
  const out = [], labels = labelPlacer(h, base.taken), { min, max } = base.outline;
  const hook = 1.6 * sc;
  for (const [a, b] of base.drawn) labels.blockSegment(a, b);
  for (const b of bars) {
    const at = (u, v) => (b.axis === 'x' ? [u, v] : [v, u]), up = b.axis === 'x' ? 1 : -1, s = b.layer === 'bottom' ? up : -up;
    out.push(polyE([at(b.a, b.c + s * hook), at(b.a, b.c), at(b.b, b.c), at(b.b, b.c + s * hook)], false, SL.bar));
    labels.blockSegment(at(b.a, b.c), at(b.b, b.c));
    for (const u of [b.a, b.b]) labels.blockSegment(at(u, b.c), at(u, b.c + s * hook));
  }
  // how far the bars of a panel reach across it: a thin line with a stroke at each end, a dot on the bar
  for (const b of bars.filter((q) => q.cell)) {
    if (b.b - b.a < 22 * sc || b.span[1] - b.span[0] < 22 * sc) continue;
    const at = (u, v) => (b.axis === 'x' ? [u, v] : [v, u]), u = b.a + (b.b - b.a) * reach, i = b.axis === 'x' ? 0 : 1;
    let [v0, v1] = [b.span[0] + 1.5 * sc, b.span[1] - 1.5 * sc];
    // it stops at a stair well, as the bars do
    for (const w of base.wells ?? []) {
      if (u < w[i] - 50 || u > w[i + 2] + 50) continue;
      if (w[3 - i] <= b.c) v0 = Math.max(v0, w[3 - i] + 0.8 * sc); else if (w[1 - i] >= b.c) v1 = Math.min(v1, w[1 - i] - 0.8 * sc);
    }
    if (v1 - v0 < 6 * sc) continue;
    out.push(lineE(at(u, v0), at(u, v1), SL.text), { type: 'circle', center: P(...at(u, b.c)), radius: r2(0.5 * sc), layer: SL.text });
    for (const v of [v0, v1]) out.push(lineE(at(u - 0.8 * sc, v - 0.8 * sc), at(u + 0.8 * sc, v + 0.8 * sc), SL.text));
    labels.blockSegment(at(u, v0), at(u, v1));
  }
  let crowded = 0, score = 0;
  const put = (b, t, side) => {
    const at = (u, v) => (b.axis === 'x' ? [u, v] : [v, u]), rot = b.axis === 'x' ? 0 : 90, s = (b.axis === 'x' ? 1 : -1) * side;
    const w = textWidth(t, h), len = b.b - b.a, us = [];
    // along the bar while the text fits on it; a short bar over a beam: from the face of the beam on, past its end
    for (const f of [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82, 0.1, 0.9]) if (w < 2 * len * Math.min(f, 1 - f)) us.push(b.a + len * f);
    if (b.over !== undefined) for (const d of [130, 180, 260, 400]) us.push(...(b.over - b.a > b.b - b.over ? [b.over - d - w / 2, b.over + d + w / 2] : [b.over + d + w / 2, b.over - d - w / 2]));
    for (const d of [0.8, 3]) us.push(b.b + d * sc + w / 2, b.a - d * sc - w / 2);
    us.push(b.a + len / 2);
    const q = labels.place(t, [1.8, 2.2].flatMap((off) => us.map((u) => [at(u, b.c + s * off * sc), 'middle_center', rot])));
    const v = b.axis === 'x' ? q.p[0] : q.p[1];
    if (q.crowded) crowded++;
    score += (q.crowded ? 10 : 0) + (v < b.a || v > b.b ? 1 : 0) + (q.p[0] < min[0] || q.p[0] > max[0] || q.p[1] < min[1] || q.p[1] > max[1] ? 3 : 0);
    out.push(textE(t, q.p, h, SL.text, 'middle_center', rot));
  };
  const cm = (v) => Math.round(v / 10) * 10;
  for (const b of bars) {
    put(b, `${b.mark} Ø${b.bar.d}a${b.bar.s}`, 1);
    put(b, b.legs ? b.legs.map(cm).join(' + ') : `L=${cm(b.b - b.a)}${b.note === 2 ? (en ? ', 2 LAYERS' : ', 2 LỚP') : ''}`, -1);
  }
  return { entities: out, bars, crowded, score };
}

// ---------------------------------------------------------------- the column schedule

/** The bars of a column on the faces of its section: rcSection groups that give n bars, corners first. */
export function columnBarFaces(n, d, [b, h]) {
  if (n <= 4) return [{ face: 'corners', d, n: 4 }];
  // rows on the short faces, the rest on the long ones
  const wide = b > h, rest = n - 4, across = n === 6 ? 0 : Math.max(1, Math.round((rest / 4) * (wide ? 1.01 : 0.99))), along = rest / 2 - across;
  const row = 2 + (wide ? Math.max(along, across) : Math.min(along, across)), side = rest / 2 - (row - 2);
  return [{ face: 'bottom', d, n: row }, { face: 'top', d, n: row }, ...(side > 0 ? [{ face: 'sides', d, n: side }] : [])];
}

/** The columns by mark and height: [{id, mark, size, bars, names, N, top, bottom, storeys, on, count, kg (of one)}]. */
export function columnTypes(R, lang = 'vi', tie = { d: 6, spacing: 150 }) {
  const rows = rebarGroups(R, lang, { tie }).flatMap((g) => g.sched.rows), out = [];
  for (const g of columnGroups(R)) {
    g.subs.forEach((s, i) => {
      const id = g.subs.length > 1 ? `${g.mark}${String.fromCharCode(97 + i)}` : g.mark;
      const list = R.columns.filter((c) => c.mark === g.mark && c.top === s.top && c.bottom === s.bottom && c.storeys === s.storeys && (c.on ?? '') === (s.on ?? ''));
      const mine = rows.filter((r) => r.mark === `${id}-1` || r.mark === `${id}-2`);
      out.push({ id, mark: g.mark, size: g.size, bars: g.bars, names: list.map((c) => c.name).sort((a, b) => String(a).localeCompare(String(b), 'en', { numeric: true })), N: Math.max(...list.map((c) => c.N)), top: s.top, bottom: s.bottom, storeys: s.storeys, on: s.on ?? null, count: s.count, columns: list, kg: r2(sum(mine.map((r) => (r.n * r.length * kgPerM(r.d)) / 1000))) });
    });
  }
  return out;
}

const underOf = (c, lang) => (c.on ? (lang === 'en' ? `beams of ${c.on}` : `dầm sàn ${c.on}`) : c.base ? c.base.mark : c.foot ? c.foot.mark : '-');

/**
 * The column schedule: a section per mark with its bars and ties, and the table: columns, grid positions, levels, bars,
 * ties, the largest load, the steel of one column. Returns {entities, types, warnings}.
 */
export function columnSchedule({ R, scale = 25, lang = 'vi', tie = { d: 6, spacing: 150 }, perRow = 4 }) {
  const sc = num(scale, 'scale', { positive: true }), en = lang === 'en', out = [], warnings = [];
  const types = columnTypes(R, lang, tie);
  if (!types.length) throw new PlanError('no columns in the calculation');
  const marks = [...new Map(types.map((t) => [t.mark, t])).values()];
  const pitch = Math.max(...marks.map((t) => t.size[0])) + 58 * sc, rowH = Math.max(...marks.map((t) => t.size[1])) + 38 * sc;
  marks.forEach((t, i) => {
    const [b, h] = t.size, x0 = (i % perRow) * pitch + 12 * sc, y0 = -Math.floor(i / perRow) * rowH - h;
    // one bar mark for every height of the mark: C1-1, or C1a-1 for C1a
    const id = types.filter((x) => x.mark === t.mark).length > 1 ? `${t.mark}a` : t.mark;
    const s = rcSection({ b, h, cover: R.cover, groups: columnBarFaces(t.bars.n, t.bars.d, t.size), stirrup: { d: tie.d, spacing: tie.spacing, mark: `${id}-2` }, at: [x0, y0], scale: sc, language: lang, title: false, total: { text: `${t.bars.n}Ø${t.bars.d}`, mark: `${id}-1` } });
    out.push(...s.entities);
    warnings.push(...s.warnings.map((w) => `${t.mark}: ${w}`));
    const count = sum(types.filter((x) => x.mark === t.mark).map((x) => x.count)), text = `${en ? 'COLUMN' : 'CỘT'} ${t.mark} (${b}x${h}) - ${en ? 'QTY' : 'SL'}: ${String(count).padStart(2, '0')}`;
    out.push({ type: 'text', text, at: P(x0 + b / 2, y0 - 16 * sc), height: r2(3 * sc), align: 'center', layer: SL.text, style: TEXT_STYLE });
    if (Math.max(b, h) > 400) warnings.push(`${t.mark} ${b}x${h}: a side over 400 mm needs cross ties between its middle bars (not drawn, not in the bar schedule): the engineer details them`);
  });
  const rows = [en ? ['COLUMN', 'QTY', 'AT GRIDS', 'SECTION', 'STANDS ON', 'FROM', 'TO', 'BARS', 'TIES', 'N (kN)', 'STEEL/COLUMN (kg)'] : ['CỘT', 'SL', 'VỊ TRÍ (TRỤC)', 'TIẾT DIỆN', 'ĐẶT TRÊN', 'TỪ CỐT', 'ĐẾN CỐT', 'THÉP DỌC', 'THÉP ĐAI', 'N (kN)', 'THÉP 1 CỘT (kg)']];
  const n1 = (v) => { const s = (Math.round(v * 10) / 10).toFixed(1); return en ? s : s.replace('.', ','); };
  for (const t of types) rows.push([t.id, t.count, t.names.join(', '), t.size.join('x'), [...new Set(t.columns.map((c) => underOf(c, lang)))].sort().join(', '), lv(t.bottom), lv(t.top), `${t.bars.n}Ø${t.bars.d}`, `Ø${tie.d}a${tie.spacing}`, n1(t.N), n1(t.kg)]);
  const y = -Math.ceil(marks.length / perRow) * rowH - 6 * sc;
  out.push({ type: 'table', at: P(0, y), title: en ? 'COLUMN SCHEDULE' : 'BẢNG THỐNG KÊ CỘT', rows, height: r2(2.5 * sc), row_height: r2(7 * sc), col_widths: [en ? 20 : 16, 10, 58, 22, 30, 18, 18, 20, 20, 18, 34].map((w) => r2(w * sc)), layer: SL.text, style: TEXT_STYLE });
  return { entities: out, types, warnings };
}

/**
 * The columns in elevation, one per mark and height: the storeys with the beams that meet it, the bars with their laps
 * over every floor, the ties, what it stands on, levels and heights. Returns {entities}.
 */
export function columnElevations({ R, scale = 50, lang = 'vi', tie = { d: 6, spacing: 150 } }) {
  const sc = num(scale, 'scale', { positive: true }), en = lang === 'en', out = [], types = columnTypes(R, lang, tie);
  const T = (text, x, y, hh, align = 'left') => out.push({ type: 'text', text, at: P(x, y), height: r2(hh), align, layer: SL.text, style: TEXT_STYLE });
  const line = (a, b, layer) => out.push(lineE(a, b, layer));
  const pitch = Math.max(...types.map((t) => t.size[0])) + 72 * sc, y0 = Math.min(...types.map((t) => t.bottom));
  types.forEach((t, i) => {
    const x = i * pitch + 38 * sc, [b] = t.size, c = t.columns[0], xl = x - b / 2, xr = x + b / 2, cover = R.cover + tie.d;
    // the beams that meet the column at each level it goes through, the deepest of them
    const at = R.slabs.filter((S) => S.level > t.bottom + 1 && S.level <= t.top + 1).map((S) => {
      const meet = (S.members ?? []).filter((m) => {
        const v = [c.at[0] - m.A[0], c.at[1] - m.A[1]], u = v[0] * m.d[0] + v[1] * m.d[1];
        return u > -150 && u < m.L + 150 && Math.abs(m.d[0] * v[1] - m.d[1] * v[0]) < 150;
      });
      return { S, h: Math.max(...meet.map((m) => m.h), S.slab || 0, 100) };
    }).sort((p, q) => p.S.level - q.S.level);
    const wing = 9 * sc;
    // the concrete: the sides of the column between the beams, the beams cut off on both sides
    let from = t.bottom;
    for (const { S, h } of at) {
      line([xl, from], [xl, S.level - h], SL.conc);
      line([xr, from], [xr, S.level - h], SL.conc);
      for (const s of [-1, 1]) {
        const e = s < 0 ? xl : xr, z = e + s * wing;
        line([e, S.level - h], [z, S.level - h], SL.conc);
        line([z, S.level - h - sc], [z, S.level + sc], SL.symb);
      }
      line([xl - wing, S.level], [xr + wing, S.level], SL.conc);
      from = S.level;
    }
    // what it stands on: the pad, the strip, the raft or the beam, cut off on both sides
    const under = c.foot ? c.foot.H : c.base ? c.base.H : 400;
    line([xl - wing, t.bottom], [xr + wing, t.bottom], SL.conc);
    line([xl - wing, t.bottom - under], [xr + wing, t.bottom - under], SL.conc);
    for (const z of [xl - wing, xr + wing]) line([z, t.bottom - under - sc], [z, t.bottom + sc], SL.symb);
    const name = [...new Set(t.columns.map((q) => underOf(q, lang)))].sort().join(', ');
    T(c.on ? name.toUpperCase() : `${en ? 'FOUNDATION' : 'MÓNG'} ${name}`, x, t.bottom - under - 4.5 * sc, 2.2 * sc, 'center');
    // the bars: into the foundation with a bend, lapped over every floor above the ground floor
    const bl = xl + cover + t.bars.d / 2, br = xr - cover - t.bars.d / 2, foot = t.bottom - under + 100, lap = LAP * t.bars.d;
    const cuts = at.filter((q) => q.S.kind !== 'foundation').slice(0, -1).map((q) => q.S.level);
    for (const [u, s] of [[bl, -1], [br, 1]]) {
      out.push(polyE(c.on ? [[u, foot], [u, (cuts[0] ?? t.top - lap) + (cuts.length ? lap : lap - 30)]] : [[u + s * Math.min(300, wing), foot], [u, foot], [u, cuts.length ? cuts[0] + lap : t.top - 30]], false, SL.bar));
      // the bars of the next storey stand beside the ends of those below
      cuts.forEach((z, k) => line([u - s * (k % 2 ? 0 : 0.7) * sc, z], [u - s * (k % 2 ? 0 : 0.7) * sc, k + 1 < cuts.length ? cuts[k + 1] + lap : t.top - 30], SL.bar));
    }
    for (let z = t.bottom + 50; z < t.top - 40; z += tie.spacing) line([xl + R.cover, z], [xr - R.cover, z], SL.tie);
    // levels and heights on the left, the bars on the right
    const zs = [t.bottom, ...at.map((q) => q.S.level)], xd = xl - wing - 3 * sc;
    for (const z of zs) out.push(sym('MCP_COTE_TRAI', [xl - wing - 13 * sc, z], { scale: sc, attrs: { COTE: lv(z) }, layer: SL.symb }));
    if (zs.length > 1) out.push({ type: 'dim_chain', points: zs.map((z) => P(xd, z)), direction: 'vertical', at: P(xd - 4 * sc, zs[0]), total: false, style: dimStyleName(sc), layer: SL.dims });
    const storeys = [t.bottom, ...cuts, t.top];
    storeys.slice(1).forEach((z, k) => {
      const lo = storeys[k], mid = lo + (z - lo) * 0.55, id = t.id;
      rcCallout(out, [br, mid], [xr + 5 * sc, mid + 3 * sc], `${t.bars.n}Ø${t.bars.d}`, k ? '' : `${id}-1`, sc);
      rcCallout(out, [xr - R.cover - 0.6 * sc, mid - 4 * sc], [xr + 5 * sc, mid - 6 * sc], `Ø${tie.d}a${tie.spacing}`, k ? '' : `${id}-2`, sc);
    });
    for (const z of cuts) {
      line([xr + 2.5 * sc, z], [xr + 2.5 * sc, z + lap], SL.dims);
      for (const q of [z, z + lap]) line([xr + 1.7 * sc, q - 0.8 * sc], [xr + 3.3 * sc, q + 0.8 * sc], SL.dims);
      T(`${en ? 'LAP' : 'NỐI'} ${lap}`, xr + 4 * sc, z + lap / 2 - 1.1 * sc, 2.2 * sc);
    }
    T(`${en ? 'COLUMN' : 'CỘT'} ${t.id} (${t.size.join('x')}) - ${en ? 'QTY' : 'SL'}: ${String(t.count).padStart(2, '0')}`, x, y0 - 1200 - 6 * sc, 3 * sc, 'center');
    T(t.names.length > 4 ? `${t.names.slice(0, 4).join(', ')}...` : t.names.join(', '), x, y0 - 1200 - 11 * sc, 2.2 * sc, 'center');
  });
  const cx = ((types.length - 1) * pitch) / 2 + 38 * sc;
  out.push(...viewTitle(en ? 'COLUMN DETAILS' : 'CHI TIẾT CỘT', cx, y0 - 1200 - 24 * sc, sc, SL.text, lang));
  return { entities: out, types };
}
