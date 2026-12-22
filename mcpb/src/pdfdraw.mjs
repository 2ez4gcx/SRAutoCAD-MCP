// A PDF page made into a drawing again, from what pdf.mjs reads: the lines at their real size, the dimensions as
// dimensions, the text as text.
//  - Scale: a page of a drawing is plotted at a scale; the scale comes from the dimensions whose printed value is real
//    text (the value over the length measured between their arrows, the most common ratio), else from the scale
//    AutoCAD writes in the page (/VP Measure), else 1:1 in paper mm. Drawing units are mm.
//  - Dimensions: a dimension line ending in arrows, ticks or dots at both ends (a chain: marks along it), with the
//    extension lines from the points it measures, becomes a DIMENSION measuring those points; its printed value is
//    checked against the length (a value that does not match is kept as the dimension's text and listed).
//  - Text: every text of the page becomes TEXT in the style of its font (Arial or SimSun for Chinese), Vietnamese of the
//    legacy fonts in Unicode. Text the plot turned into lines or filled outlines (SHX fonts, text exploded) cannot be
//    read from the file: the small shapes on the text layers are grouped into blocks of text, drawn as they are and
//    listed with their place, for Claude to read on a screenshot and type again (retype_pdf_text).
//  - Everything else: lines and polylines (circles as circles), filled areas as solid hatches, on the layer the PDF
//    gives (its optional content groups: the layers of the plotted drawing), colour and line weight as plotted.
// Pure computation: page units are PDF points (1/72 inch), y up.

const PT_MM = 25.4 / 72;
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const len = (v) => Math.hypot(v[0], v[1]);
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];

/** Text read as a length: "5000", "5.000", "1,200", "~3600"; null if it is not a plain number. */
export function dimValue(s) {
  const t = String(s ?? '').trim().replace(/^[~≈±]/, '').replace(/\s/g, '');
  if (!/^\d{1,3}([.,]\d{3})+$|^\d+([.,]\d+)?$/.test(t)) return null;
  if (/^\d{1,3}([.,]\d{3})+$/.test(t)) return Number(t.replace(/[.,]/g, ''));
  return Number(t.replace(',', '.'));
}

const bbox = (pts) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  }
  return [x0, y0, x1, y1];
};
const inBox = (p, b) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];

/** Dimension layers by their names. */
export const DIM_LAYER = /dim|kich.?th|ktc|cota/i;

/** The layers whose small shapes are text by default: names of text, notes, annotation and dimension layers. */
export const TEXT_LAYER = /text|txt|chu|note|anno|ghi.?ch|label|tag|dim|kich.?th|ktc|title|ten/i;

/** The pieces of a page the analysis works on: one item per sub-path, with its extent. */
function pieces(page, region) {
  const out = [];
  page.paths.forEach((p, pi) => {
    p.subs.forEach((s, si) => {
      const b = s.circle ? [s.circle.center[0] - s.circle.radius, s.circle.center[1] - s.circle.radius, s.circle.center[0] + s.circle.radius, s.circle.center[1] + s.circle.radius] : bbox(s.pts);
      // a region takes what lies in it (a little over its edge at most): not the sheet's frame around it
      if (region) {
        const mx = (region[2] - region[0]) * 0.05, my = (region[3] - region[1]) * 0.05;
        if (b[0] < region[0] - mx || b[2] > region[2] + mx || b[1] < region[1] - my || b[3] > region[3] + my) return;
      }
      out.push({ pi, si, path: p, sub: s, box: b, size: Math.max(b[2] - b[0], b[3] - b[1]), used: false });
    });
  });
  return out;
}

/** A filled small triangle (an arrowhead): its tip and the direction it points. */
function arrowOf(q, maxSize) {
  if (!q.path.fill || q.sub.circle || q.size > maxSize || q.size <= 0) return null;
  let pts = q.sub.pts.slice();
  if (pts.length > 3 && len(sub(pts[0], pts[pts.length - 1])) < 1e-3) pts = pts.slice(0, -1);
  // the points with distinct places
  const uniq = [];
  for (const p of pts) if (!uniq.some((u) => len(sub(u, p)) < 1e-3)) uniq.push(p);
  if (uniq.length !== 3) return null;
  // the tip: the corner with the smallest angle
  let best = null;
  for (let i = 0; i < 3; i++) {
    const a = uniq[i], b = uniq[(i + 1) % 3], c = uniq[(i + 2) % 3];
    const u = sub(b, a), v = sub(c, a);
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(u, v) / (len(u) * len(v) || 1))));
    if (!best || ang < best.ang) best = { ang, tip: a, base: [(b[0] + c[0]) / 2, (b[1] + c[1]) / 2] };
  }
  if (best.ang > (50 * Math.PI) / 180) return null;
  const d = sub(best.tip, best.base), L = len(d);
  if (L <= 0) return null;
  return { kind: 'arrow', at: best.tip, dir: [d[0] / L, d[1] / L], length: L };
}

/** A short stroke (a tick) or a small filled dot. */
function markOf(q, maxSize) {
  if (q.size > maxSize) return null;
  if (q.sub.circle && q.path.fill) return { kind: 'dot', at: q.sub.circle.center, length: q.sub.circle.radius * 2 };
  if (q.path.stroke && !q.path.fill && q.sub.pts.length === 2) {
    const [a, b] = q.sub.pts;
    const d = sub(b, a), L = len(d);
    if (L <= 0) return null;
    return { kind: 'tick', at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], dir: [d[0] / L, d[1] / L], length: L, a, b };
  }
  // a thick tick drawn as a filled thin quadrilateral
  if (q.path.fill && !q.sub.circle && q.sub.pts.length >= 4 && q.sub.pts.length <= 5) {
    const pts = q.sub.pts;
    const d1 = len(sub(pts[0], pts[1])), d2 = len(sub(pts[1], pts[2]));
    const long = d1 > d2 ? [pts[0], pts[1]] : [pts[1], pts[2]], short = Math.min(d1, d2);
    const L = Math.max(d1, d2);
    if (short > 0.35 * L) return null;
    const c = [(pts[0][0] + pts[2][0]) / 2, (pts[0][1] + pts[2][1]) / 2];
    const d = sub(long[1], long[0]);
    return { kind: 'tick', at: c, dir: [d[0] / L, d[1] / L], length: L };
  }
  return null;
}

/**
 * The dimensions of a page: [{from, to, at, dir, text, value, measured, parts: [pieces], textItem}] in page units.
 * Lines: 2-point stroked sub-paths. A dimension line has marks (arrow tips, tick centres, dots) on it at both ends,
 * within tol of the line; between two marks one dimension. Extension lines: lines across it through a mark.
 */
export function findDimensions(P, texts, { tol = 0.6, maxMark = 12 } = {}) {
  const lines = P.filter((q) => q.path.stroke && !q.path.fill && !q.sub.circle && q.sub.pts.length === 2 && len(sub(q.sub.pts[1], q.sub.pts[0])) > 1);
  const marks = [];
  for (const q of P) {
    const m = arrowOf(q, maxMark) ?? markOf(q, maxMark);
    if (m) marks.push({ ...m, q });
  }
  // a grid of the marks for the search
  const cell = 8;
  const grid = new Map();
  const gk = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  for (const m of marks) {
    const k = gk(m.at[0], m.at[1]);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(m);
  }
  const near = (p, r) => {
    const out = [];
    const n = Math.ceil(r / cell);
    const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) for (const m of grid.get(`${cx + i},${cy + j}`) ?? []) out.push(m);
    return out;
  };
  // lines by place for the extension lines
  const lgrid = new Map();
  for (const q of lines) {
    for (const p of q.sub.pts) {
      const k = gk(p[0], p[1]);
      if (!lgrid.has(k)) lgrid.set(k, []);
      lgrid.get(k).push(q);
    }
  }
  const linesNear = (p, r) => {
    const out = new Set();
    const n = Math.ceil(r / cell);
    const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
    for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) for (const q of lgrid.get(`${cx + i},${cy + j}`) ?? []) out.add(q);
    return [...out];
  };
  const numeric = texts.map((t, i) => ({ t, i, v: dimValue(t.text) })).filter((x) => x.v !== null && x.v > 0);
  const dims = [];
  const usedText = new Set();
  // first the dimensions with a printed value, then those without (the value drawn as strokes), longest first: a line
  // with a value is never taken as an extension line of one without
  const byLength = [...lines].sort((x, y) => len(sub(y.sub.pts[1], y.sub.pts[0])) - len(sub(x.sub.pts[1], x.sub.pts[0])));
  for (const [pass, list] of [[0, lines], [1, byLength]]) for (const D of list) {
    if (D.used || D.ext) continue;
    const [a, b] = D.sub.pts;
    const L = len(sub(b, a));
    const u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], nrm = [-u[1], u[0]];
    // the marks on this line: within tol of it, from a little before a to a little after b
    const cand = new Set([...near(a, maxMark), ...near(b, maxMark)]);
    if (L > 2 * maxMark) for (let s = maxMark; s < L; s += cell) for (const m of near([a[0] + u[0] * s, a[1] + u[1] * s], cell)) cand.add(m);
    const on = [];
    for (const m of cand) {
      const r = sub(m.at, a), t = dot(r, u), off = Math.abs(dot(r, nrm));
      if (off > tol || t < -maxMark || t > L + maxMark) continue;
      if (m.kind === 'arrow') {
        // an arrow along the line, its tip at an end (or past it: the line stops at the arrow's base)
        if (Math.abs(dot(m.dir, u)) < 0.98) continue;
        const outward = t < L / 2 ? dot(m.dir, u) < 0 : dot(m.dir, u) > 0;
        // the tip at the end of the line, or an arrow's length past it (the line stops at the arrow's base)
        const atEnd = t < L / 2 ? Math.abs(t) <= m.length + tol : Math.abs(t - L) <= m.length + tol;
        if (!atEnd) {
          // arrows inside the line (a chain with arrows) point to their mark
          if (t < -tol || t > L + tol) continue;
        } else if (!outward) continue;
      } else if (m.kind === 'tick') {
        // a tick crosses the line at an angle (an oblique stroke)
        const c = Math.abs(dot(m.dir, u));
        if (c > 0.95 || c < 0.3) continue;
        if (t < -tol - m.length || t > L + tol + m.length) continue;
      } else if (t < -tol - m.length || t > L + tol + m.length) continue;
      on.push({ m, t: m.kind === 'arrow' ? t : dot(sub(m.at, a), u) });
    }
    if (on.length < 2) continue;
    on.sort((x, y) => x.t - y.t);
    // marks at the same place are one
    const ms = [];
    for (const o of on) if (!ms.length || o.t - ms[ms.length - 1].t > tol * 2) ms.push(o);
    if (ms.length < 2) continue;
    // both ends of the line must be marked: the first and last marks near the ends; a short dimension has its arrows
    // outside, pointing in, on a line that goes on past them
    const endTol = Math.max(...ms.map((o) => o.m.length)) + tol * 2;
    const inFirst = ms[0].m.kind === 'arrow' && dot(ms[0].m.dir, u) > 0, inLast = ms[ms.length - 1].m.kind === 'arrow' && dot(ms[ms.length - 1].m.dir, u) < 0;
    const inward = inFirst && inLast && ms.length === 2;
    if (ms[0].t > (inward ? endTol * 4 : endTol) || ms[ms.length - 1].t < L - (inward ? endTol * 4 : endTol)) continue;
    const kinds = new Set(ms.map((o) => o.m.kind));
    if (kinds.size > 1 && !(kinds.size === 2 && kinds.has('arrow') && kinds.has('dot'))) continue;
    // extension lines through each mark: a line across, one end near the mark (or crossing it)
    const parts = [D, ...ms.map((o) => o.m.q)];
    const ext = ms.map((o) => {
      const p = [a[0] + u[0] * o.t, a[1] + u[1] * o.t];
      let best = null;
      for (const q of linesNear(p, maxMark * 2)) {
        // an extension line may serve the dimension next to it too; a dimension line is not one
        if (q === D || q.dimLine || (q.used && !q.ext)) continue;
        const [e0, e1] = q.sub.pts;
        const v = sub(e1, e0), Lv = len(v);
        if (Math.abs(dot(v, u)) / Lv > 0.02) continue;
        // the extension line's own line passes through p
        if (Math.abs(cross(sub(p, e0), v) / Lv) > tol) continue;
        const d0 = dot(sub(e0, p), nrm), d1 = dot(sub(e1, p), nrm);
        // it reaches the dimension line (or passes it a little) and goes away from it
        const nearEnd = Math.min(Math.abs(d0), Math.abs(d1)), farEnd = Math.abs(d0) > Math.abs(d1) ? e0 : e1;
        const passes = d0 * d1 < 0 ? Math.min(Math.abs(d0), Math.abs(d1)) : 0;
        if (nearEnd > maxMark && passes === 0) continue;
        if (passes > maxMark) continue;
        const reach = Math.max(Math.abs(d0), Math.abs(d1));
        if (!best || reach > best.reach) best = { q, far: farEnd, reach };
      }
      return best;
    });
    const spans = [];
    for (let i = 0; i + 1 < ms.length; i++) {
      const pa = [a[0] + u[0] * ms[i].t, a[1] + u[1] * ms[i].t], pb = [a[0] + u[0] * ms[i + 1].t, a[1] + u[1] * ms[i + 1].t];
      const ea = ext[i], eb = ext[i + 1];
      spans.push({ pa, pb, ea, eb, measured: ms[i + 1].t - ms[i].t, mark: ms[i].m.kind, markLen: ms[i].m.length, inward });
    }
    // a dimension has its value printed over it, or it is on a dimension layer with its extension lines (the value
    // drawn as strokes); anything else with two marks (a leader, a level mark, a hatch) is not one
    const anyExt = ext.some(Boolean) && DIM_LAYER.test(D.path.layer ?? '');
    let found = 0;
    const local = [];
    for (const s of spans) {
      // its printed value: a number along the line, over the span, close to the line
      let best = null;
      for (const n of numeric) {
        if (usedText.has(n.i)) continue;
        const t = n.t;
        const ang = (t.angle * Math.PI) / 180, tu = [Math.cos(ang), Math.sin(ang)];
        if (Math.abs(cross(tu, u)) > 0.03) continue;
        const h = t.height || t.size * 0.7;
        const c = [t.x + tu[0] * t.width / 2 - tu[1] * h / 2, t.y + tu[1] * t.width / 2 + tu[0] * h / 2];
        const along = dot(sub(c, s.pa), u), off = Math.abs(dot(sub(c, s.pa), nrm));
        // the value of a short dimension may stand beside it
        const slack = s.inward ? t.width + 2 * h : tol;
        if (along < -slack || along > s.measured + slack || off > Math.max(3 * h, 6)) continue;
        if (!best || off < best.off) best = { n, off };
      }
      if (!best && !anyExt) continue;
      found++;
      local.push({ ...s, text: best?.n });
      if (best) usedText.add(best.n.i);
    }
    if (!found) continue;
    // the first pass takes a line with at least one printed value (with the spans of its chain without one)
    if (pass === 0 && !local.some((x) => x.text)) continue;
    D.used = true;
    D.dimLine = true;
    for (const p of parts) p.used = true;
    for (const e of ext) if (e) {
      e.q.used = true;
      e.q.ext = true;
    }
    for (const s of local) {
      dims.push({
        pa: s.pa, pb: s.pb, u, nrm,
        from: s.ea ? s.ea.far : s.pa, to: s.eb ? s.eb.far : s.pb,
        measured: s.measured, text: s.text ? s.text.t : null, textIndex: s.text ? s.text.i : null, value: s.text ? s.text.v : null,
        layer: D.path.layer, color: D.path.color, width: D.path.width, mark: s.mark, markLen: s.markLen,
      });
    }
  }
  return dims;
}

/** The scale from the dimensions: the most common ratio printed value / measured length (drawing units per page unit). */
export function scaleFromDims(dims) {
  const r = dims.filter((d) => d.value && d.measured > 0).map((d) => d.value / d.measured);
  if (!r.length) return null;
  // cluster within 2 %
  const groups = [];
  for (const v of r.sort((a, b) => a - b)) {
    const g = groups.find((x) => Math.abs(x.v / x.n - v) / v < 0.02);
    if (g) {
      g.v += v;
      g.n++;
    } else groups.push({ v, n: 1 });
  }
  groups.sort((a, b) => b.n - a.n);
  const best = groups[0];
  return { factor: best.v / best.n, agree: best.n, of: r.length, others: groups.slice(1).map((g) => ({ factor: g.v / g.n, count: g.n })) };
}

/** A plot scale near a factor (drawing mm per page point): 1:100 for 35.4. */
export function roundScale(factor) {
  const s = factor / PT_MM;
  const nice = [1, 2, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 600, 750, 1000, 1250, 1500, 2000, 2500, 5000, 10000];
  const best = nice.reduce((b, n) => (Math.abs(Math.log(n / s)) < Math.abs(Math.log(b / s)) ? n : b), nice[0]);
  return Math.abs(best - s) / s < 0.01 ? best : Math.round(s * 100) / 100;
}

/** Groups of small shapes on the text layers: text the plot drew as strokes or outlines. */
export function strokeTextBlocks(P, { layers, maxGlyph = 11.5, gap } = {}) {
  const isText = (l) => (layers ? layers.includes(l ?? '') : TEXT_LAYER.test(l ?? ''));
  const small = P.filter((q) => !q.used && q.size <= maxGlyph && q.size > 0.05 && isText(q.path.layer));
  if (!small.length) return [];
  const sizes = small.map((q) => q.size).sort((a, b) => a - b);
  const h = sizes[Math.floor(sizes.length * 0.75)];
  const g = gap ?? Math.max(0.5, h * 0.45);
  // union-find over the shapes whose boxes come within g of each other (a grid for the search)
  const parent = small.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const cell = Math.max(g * 2, h);
  const grid = new Map();
  small.forEach((q, i) => {
    for (let x = Math.floor((q.box[0] - g) / cell); x <= Math.floor((q.box[2] + g) / cell); x++) {
      for (let y = Math.floor((q.box[1] - g) / cell); y <= Math.floor((q.box[3] + g) / cell); y++) {
        const k = `${x},${y}`;
        for (const j of grid.get(k) ?? []) {
          const o = small[j].box;
          if (q.box[0] - g <= o[2] && o[0] <= q.box[2] + g && q.box[1] - g <= o[3] && o[1] <= q.box[3] + g) parent[find(i)] = find(j);
        }
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(i);
      }
    }
  });
  const groups = new Map();
  small.forEach((q, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(q);
  });
  const out = [];
  for (const items of groups.values()) {
    const box = [Math.min(...items.map((q) => q.box[0])), Math.min(...items.map((q) => q.box[1])), Math.max(...items.map((q) => q.box[2])), Math.max(...items.map((q) => q.box[3]))];
    const w = box[2] - box[0], ht = box[3] - box[1];
    // a lone short shape is not a text (a mark, a dot of a hatch)
    if (items.length < 2 && Math.max(w, ht) < h * 1.5) continue;
    const vertical = ht > w * 1.6 && w < h * 2.2;
    out.push({ items, box, rows: rowsOf(items, vertical), layer: items[0].path.layer, rotation: vertical ? 90 : 0, height: vertical ? w : Math.min(ht, h), color: items[0].path.fill ? items[0].path.fillColor : items[0].path.color });
  }
  out.sort((a, b) => b.box[3] - a.box[3] || a.box[0] - b.box[0]);
  return out;
}

/**
 * The lines of a block of stroke text, top to bottom (left to right for a block turned 90 degrees, its top to the left):
 * the boxes of the shapes that overlap across the line; the marks over and under the letters (Vietnamese tones, dots) join the line they belong to.
 */
export function rowsOf(items, vertical = false) {
  // across the line: y (x for a turned block, negated so the first line is the one at the left: the top of the text)
  const span = (q) => (vertical ? [-q.box[2], -q.box[0]] : [q.box[1], q.box[3]]);
  const sorted = items.slice().sort((p, q) => span(q)[1] - span(p)[1]);
  const rows = [];
  for (const q of sorted) {
    const [a, b] = span(q);
    const r = rows.find((x) => Math.min(b, x.b) - Math.max(a, x.a) > 0.4 * Math.min(b - a, x.b - x.a));
    if (r) {
      r.a = Math.min(r.a, a);
      r.b = Math.max(r.b, b);
      r.items.push(q);
    } else rows.push({ a, b, items: [q] });
  }
  // thin rows (tone marks, dots) join the nearest row
  const hs = rows.map((r) => r.b - r.a).sort((x, y) => x - y);
  const med = hs[Math.floor(hs.length / 2)] ?? 0;
  for (let i = rows.length - 1; i >= 0 && rows.length > 1; i--) {
    const r = rows[i];
    if (r.b - r.a >= 0.45 * med) continue;
    let best = null;
    for (const o of rows) {
      if (o === r || o.b - o.a < 0.45 * med) continue;
      const gap = Math.max(o.a - r.b, r.a - o.b, 0);
      if (!best || gap < best.gap) best = { o, gap };
    }
    if (!best || best.gap > med * 0.6) continue;
    best.o.a = Math.min(best.o.a, r.a);
    best.o.b = Math.max(best.o.b, r.b);
    best.o.items.push(...r.items);
    rows.splice(i, 1);
  }
  return rows.sort((p, q) => q.b - p.b).map((r) => {
    const xs = r.items.flatMap((q) => [q.box[0], q.box[2]]), ys = r.items.flatMap((q) => [q.box[1], q.box[3]]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  });
}

const CAP_ACCENT = /[ÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴ]/;
const STACKED = /[ằắẳẵặầấẩẫậềếểễệồốổỗộờớởỡợừứửữự]/;
const BELOW = /[gjpqyạặậẹệịọộợụựỵ,;Ọ]/;

/**
 * The TEXT of one line typed for a line of stroke text, from the line's box: the height of its capitals (the box
 * less the marks over capitals and what hangs under the line), the baseline, and the width factor that gives the box's
 * length in Arial (CJK in SimSun at its em). width(text, height) measures a text in Arial.
 */
export function lineText(s, box, { rotation = 0, styles, width, height }) {
  const t = String(s).trim();
  const across = rotation === 90 ? box[2] - box[0] : box[3] - box[1];
  const along = rotation === 90 ? box[3] - box[1] : box[2] - box[0];
  const cjk = CJK.test(t);
  const below = BELOW.test(t) ? 0.21 : 0;
  const above = CAP_ACCENT.test(t) ? 0.3 : STACKED.test(t) ? 0.2 : /[^\x00-\x7F]/.test(t) && /[a-z\u00E0-\u1EF9]/.test(t) ? 0.05 : 0;
  // SimSun in AutoCAD: an em of 1.43 text heights, a character 1 em wide (0.5 for Latin), 0.88 em tall from 0.14
  // under the baseline; the smaller of the heights that fit the line's height and its length
  const ems = [...t].reduce((n, ch) => n + (CJK.test(ch) ? 1 : 0.5), 0);
  // a height given (read on the screenshot) wins; the width factor follows it
  const h = height ?? (cjk ? Math.min(across / 1.26, along / ems / 1.43) : across / (1 + below + above));
  const base = cjk ? 0.14 * h : below * h;
  const at = rotation === 90 ? [box[2] - base, box[1]] : [box[0], box[1] + base];
  const e = { type: 'text', at, text: t, height: Math.round(h * 100) / 100, align: 'left', style: styleFor(t, styles) };
  if (rotation) e.rotation = rotation;
  if (!cjk && width) {
    const wf = along / width(t, h);
    if (Number.isFinite(wf) && Math.abs(wf - 1) > 0.05) e.width_factor = Math.round(Math.min(1.5, Math.max(0.5, wf)) * 100) / 100;
  }
  return e;
}

/** MTEXT of several lines in Arial, the Chinese runs in SimSun. */
export function mixedMtext(s) {
  return String(s).replace(/[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]+/g, (m) => `{\\fSimSun|b0|i0|c134|p2;${m}}`);
}

/** Text of a page joined where the PDF split it in pieces of one font on one line. */
export function joinTexts(texts) {
  const out = [];
  for (const t of texts) {
    if (t.invisible || !t.text.trim()) continue;
    const prev = out[out.length - 1];
    if (prev && prev.font === t.font && Math.abs(prev.size - t.size) < 0.01 * t.size && Math.abs(prev.angle - t.angle) < 0.5 && prev.layer === t.layer) {
      const ang = (t.angle * Math.PI) / 180, u = [Math.cos(ang), Math.sin(ang)];
      const end = [prev.x + u[0] * prev.width, prev.y + u[1] * prev.width];
      const gapAlong = dot(sub([t.x, t.y], end), u), off = Math.abs(cross(u, sub([t.x, t.y], [prev.x, prev.y])));
      if (off < 0.05 * t.size && gapAlong > -0.2 * t.size && gapAlong < 0.6 * t.size) {
        prev.text += (gapAlong > 0.2 * t.size && !/\s$/.test(prev.text) && !/^\s/.test(t.text) ? ' ' : '') + t.text;
        prev.width = dot(sub([t.x + u[0] * t.width, t.y + u[1] * t.width], [prev.x, prev.y]), u);
        continue;
      }
    }
    out.push({ ...t });
  }
  return out;
}

const CJK = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

/** The text style of a text: Chinese, Japanese or Korean in SimSun, the rest in Arial. */
export const styleFor = (s, styles) => (CJK.test(s) ? styles.cjk : styles.latin);

/** A layer name AutoCAD accepts. */
export function layerName(n, fallback) {
  const s = String(n ?? '').replace(/[<>/\\":;?*|,=`]/g, '_').trim().slice(0, 250);
  return s && s !== '0' && s.toUpperCase() !== 'DEFPOINTS' ? s : fallback;
}

/** A line weight (mm) near a plotted width in points; thin lines ByLayer. */
const lwOf = (w) => {
  const mm = w * PT_MM;
  return mm < 0.12 ? null : Math.round(mm * 100) / 100;
};
const isWhite = (c) => !!c && c[0] > 250 && c[1] > 250 && c[2] > 250;
const colorOf = (c) => (c && (c[0] || c[1] || c[2]) && !isWhite(c) ? c : null);

/**
 * The entity specs (draw_entities) of a page: {entities, dims, blocks, texts, scale, report}.
 * opts: {scale? (1:scale), factor? (drawing units per page unit), at? [x, y] (where the page corner goes), region?
 *  [x0, y0, x1, y1] in paper mm from the page's bottom-left, layers?: 'pdf' | 'standard', textLayers?, styles: {latin,
 *  cjk, dim}, roles: {geometry, text, dims, strokes}, keepStrokes?}
 */
export function pageToDrawing(page, opts = {}) {
  const region = opts.region ? opts.region.map((v) => v / PT_MM) : null;
  const P = pieces(page, region);
  const inRegion = (x, y) => !region || inBox([x, y], region);
  // the texts joined first: a value the PDF split in pieces is one number
  const texts = joinTexts(page.texts.filter((t) => inRegion(t.x, t.y) && !t.invisible));
  const dims = opts.dimensions === false ? [] : findDimensions(P, texts);
  // the scale: given, else the dimensions, else the page's viewport measure, else 1:1 paper mm
  const fromDims = scaleFromDims(dims);
  const vp = (page.viewports || []).find((v) => v.factor && (!region || inBox([(region[0] + region[2]) / 2, (region[1] + region[3]) / 2], v.box)));
  let factor, source;
  if (opts.factor) [factor, source] = [opts.factor, 'given'];
  else if (opts.scale) [factor, source] = [opts.scale * PT_MM, 'given'];
  else if (fromDims && fromDims.agree >= 2) [factor, source] = [fromDims.factor, 'dimensions'];
  else if (vp) [factor, source] = [vp.factor, 'pdf'];
  else if (fromDims) [factor, source] = [fromDims.factor, 'dimensions'];
  else [factor, source] = [PT_MM, 'paper'];
  const scale = roundScale(factor);
  // a round scale when the measure is within 1 % of one (the arrows of a plot are not exact)
  if (source !== 'given' && typeof scale === 'number' && Number.isInteger(scale)) factor = scale * PT_MM;
  const at = opts.at ?? [0, 0];
  const org = region ? [region[0], region[1]] : [0, 0];
  const T = (p) => [at[0] + (p[0] - org[0]) * factor, at[1] + (p[1] - org[1]) * factor];
  const roles = { geometry: 'PDF-GEOMETRY', text: 'A-ANNO-TEXT', dims: 'A-ANNO-DIMS', strokes: 'PDF-TEXT-STROKES', ...(opts.roles || {}) };
  const pdfLayers = opts.layers !== 'standard';
  const layerOf = (l, role) => (pdfLayers ? layerName(l, roles[role === 'geometry' ? 'geometry' : role]) : roles[role]);
  const styles = { latin: 'MCP-ARIAL', cjk: 'MCP-SIMSUN', dim: null, ...(opts.styles || {}) };
  const ents = [];
  const style = (e, path, fill) => {
    const c = colorOf(fill ? path.fillColor : path.color);
    if (c) e.color = c;
    const lw = fill ? null : lwOf(path.width);
    if (lw) e.lineweight = lw;
    return e;
  };

  // dimensions
  const dimSpecs = [];
  const mismatched = [];
  for (const d of dims) {
    const horiz = Math.abs(d.u[1]) < 1e-3, vert = Math.abs(d.u[0]) < 1e-3;
    const real = d.measured * factor;
    // a slanted dimension measures along its line (the extension lines may differ in length)
    const e = { type: 'dimension', kind: 'linear', from: T(d.from), to: T(d.to), at: T(d.pa), layer: layerOf(d.layer, 'dims') };
    e.direction = horiz ? 'horizontal' : vert ? 'vertical' : Math.round((Math.atan2(d.u[1], d.u[0]) * 180) / Math.PI * 1000) / 1000;
    if (styles.dim) e.style = styles.dim;
    const c = colorOf(d.color);
    if (c) e.color = c;
    if (d.value !== null) {
      // the dimension shows what the PDF prints (a plot is not exact to the millimetre); a value more than 1 % off
      // the length is listed: a view at another scale, or drawn out of scale
      if (Math.round(real) !== d.value) e.text = d.text.text.trim();
      if (Math.abs(d.value - real) > Math.max(0.01 * d.value, 1)) mismatched.push({ printed: d.text.text.trim(), measured: Math.round(real), at: T(d.pa), paper_mm: d.pa.map((v) => Math.round(v * PT_MM)) });
    }
    dimSpecs.push(e);
  }
  const usedText = new Set(dims.map((d) => d.textIndex).filter((i) => i !== null));

  // stroke text blocks (left as they are, listed to be typed again)
  const blocks = opts.strokeText === false ? [] : strokeTextBlocks(P, { layers: opts.textLayers });
  const blockOf = new Map();
  blocks.forEach((b, i) => {
    for (const q of b.items) blockOf.set(q, i);
  });

  // geometry
  const blockEnts = blocks.map(() => []);
  // a fill is one hatch of its path (holes and islands of its sub-paths), on the layer and in the block of its pieces;
  // a white fill masks what is under it on paper and is left out
  const fills = new Map();
  for (const q of P) {
    if (q.used) continue;
    const p = q.path, s = q.sub;
    const bi = blockOf.get(q);
    const layer = bi !== undefined ? (pdfLayers ? layerName(p.layer, roles.strokes) : roles.strokes) : layerOf(p.layer, 'geometry');
    const list = bi !== undefined ? blockEnts[bi] : ents;
    if (p.fill && !isWhite(p.fillColor)) {
      const loop = s.circle ? circlePts(s.circle) : closedLoop(s.pts);
      if (loop) {
        const k = p;
        if (!fills.has(k)) fills.set(k, new Map());
        const byPlace = fills.get(k), key = `${bi ?? ''}|${layer}`;
        if (!byPlace.has(key)) {
          // in the drawing order of the page: the hatch goes in now, its loops are added as they come
          const h = style({ type: 'hatch', pattern: 'SOLID', boundary: null, layer }, p, true);
          list.push(h);
          byPlace.set(key, { h, loops: [] });
        }
        byPlace.get(key).loops.push(loop.map(T));
      }
    }
    if (s.circle) {
      if (p.stroke || !p.fill) list.push(style({ type: 'circle', center: T(s.circle.center), radius: s.circle.radius * factor, layer }, p, false));
    } else if (p.stroke) {
      const pts = dedupe(s.pts).map(T);
      if (pts.length === 2 && !s.closed) list.push(style({ type: 'line', from: pts[0], to: pts[1], layer }, p, false));
      else if (pts.length >= 2) list.push(style({ type: 'polyline', points: pts, closed: !!s.closed, layer }, p, false));
    }
  }
  for (const byPlace of fills.values()) for (const f of byPlace.values()) {
    // the largest loop outside, the others holes or islands (AutoCAD's normal style alternates them)
    f.loops.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
    f.h.boundary = f.loops[0];
    if (f.loops.length > 1) f.h.boundaries = f.loops.slice(1);
  }

  // text
  const textSpecs = [];
  const joined = texts.filter((t, i) => !usedText.has(i));
  const unreadable = [];
  for (const t of joined) {
    if (t.missing || /[-\u{F0000}-\u{10FFFF}]/u.test(t.text)) {
      unreadable.push({ text: t.text, font: t.font, at: T([t.x, t.y]) });
      continue;
    }
    const e = { type: 'text', at: T([t.x, t.y]), text: t.text.replace(/\s+$/, ''), height: Math.round(t.height * factor * 100) / 100, rotation: Math.round(t.angle * 100) / 100, align: 'left', style: styleFor(t.text, styles), layer: layerOf(t.layer, 'text') };
    // the length the PDF gives it, in Arial: a width factor when Arial is more than 5 % off (a condensed font)
    if (opts.width && !CJK.test(e.text) && t.width > 0 && e.height > 0) {
      const wf = (t.width * factor) / opts.width(e.text, e.height);
      if (Number.isFinite(wf) && Math.abs(wf - 1) > 0.05) e.width_factor = Math.round(Math.min(1.5, Math.max(0.5, wf)) * 100) / 100;
    }
    const c = colorOf(t.color);
    if (c) e.color = c;
    textSpecs.push(e);
  }

  const blocksOut = blocks.map((b, i) => {
    const p0 = T([b.box[0], b.box[1]]), p1 = T([b.box[2], b.box[3]]);
    const rows = b.rows.map((r) => {
      const a = T([r[0], r[1]]), c = T([r[2], r[3]]);
      return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[0], c[0]), Math.max(a[1], c[1])];
    });
    return { id: i + 1, rows, window: [Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.max(p0[0], p1[0]), Math.max(p0[1], p1[1])], height: Math.round(b.height * factor * 0.85 * 100) / 100, rotation: b.rotation, layer: pdfLayers ? layerName(b.layer, roles.text) : roles.text, shapes: b.items.length, entities: blockEnts[i] };
  });

  // the dimension style the page shows: its arrows, their size and the height of the values (paper mm)
  const median = (a) => (a.length ? a.sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
  const markKinds = {};
  for (const d of dims) markKinds[d.mark] = (markKinds[d.mark] ?? 0) + 1;
  const mark = Object.entries(markKinds).sort((a, b) => b[1] - a[1])[0]?.[0];
  const dimStyle = dims.length ? {
    arrow: mark === 'tick' ? 'tick' : mark === 'dot' ? 'dot' : 'closed',
    // a tick's arrow size is its width along the line: its stroke at 45 degrees is that times the square root of 2
    arrow_size: Math.round((median(dims.map((d) => d.markLen)) / (mark === 'tick' ? Math.SQRT2 : 1)) * PT_MM * 100) / 100,
    text_height: Math.round((median(dims.filter((d) => d.text).map((d) => d.text.height)) ?? 2.5 / PT_MM) * PT_MM * 100) / 100,
  } : null;
  // the larger text (titles of the views, with their place on the paper) to find the views of a sheet
  const hs = joined.map((t) => t.height).sort((a, b) => a - b);
  const big = hs.length ? hs[Math.floor(hs.length * 0.8)] : 0;
  const titles = joined.filter((t) => t.height >= big && t.height > 0).sort((x, y) => y.height - x.height).slice(0, 30).map((t) => ({ text: t.text.trim(), paper_mm: [Math.round(t.x * PT_MM), Math.round(t.y * PT_MM)], height_mm: Math.round(t.height * PT_MM * 10) / 10 }));
  // the scales the dimensions give, each with the box of its dimensions on the paper
  const ratios = dims.filter((d) => d.value && d.measured > 0).map((d) => ({ s: roundScale(d.value / d.measured), d }));
  const byScale = new Map();
  for (const r of ratios) {
    const k = String(r.s);
    if (!byScale.has(k)) byScale.set(k, []);
    byScale.get(k).push(r.d);
  }
  const dimensionScales = [...byScale.entries()].map(([k, ds]) => {
    const xs = ds.flatMap((d) => [d.pa[0], d.pb[0]]), ys = ds.flatMap((d) => [d.pa[1], d.pb[1]]);
    return { scale: Number(k) || k, count: ds.length, paper_mm: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map((v) => Math.round(v * PT_MM)) };
  }).sort((a, b) => b.count - a.count);

  const layerStats = {};
  for (const q of P) {
    const k = q.path.layer ?? '(none)';
    layerStats[k] ??= { paths: 0, small: 0 };
    layerStats[k].paths++;
    if (q.size <= 11.5) layerStats[k].small++;
  }
  return {
    entities: ents, dims: dimSpecs, texts: textSpecs, blocks: blocksOut,
    scale: { factor, scale, source, from_dimensions: fromDims ? { scale: roundScale(fromDims.factor), agree: fromDims.agree, of: fromDims.of, others: fromDims.others.map((o) => ({ scale: roundScale(o.factor), count: o.count })) } : null, pdf: vp ? roundScale(vp.factor) : null },
    mismatched, unreadable, layers: layerStats, dimStyle, titles, dimensionScales,
    page_mm: page.size.map((v) => Math.round(v * PT_MM)),
    bounds: [T([region ? region[0] : 0, region ? region[1] : 0]), T(region ? [region[2], region[3]] : page.size)],
  };
}

/** A hatch loop of distinct points with an area, or null (the closing point is the first). */
function closedLoop(pts) {
  const raw = dedupe(pts);
  const loop = raw.length > 2 && len(sub(raw[0], raw[raw.length - 1])) < 1e-3 ? raw.slice(0, -1) : raw;
  return loop.length >= 3 && Math.abs(area(loop)) > 1e-3 ? loop : null;
}

function dedupe(pts) {
  const out = [];
  for (const p of pts) if (!out.length || len(sub(p, out[out.length - 1])) > 1e-3) out.push(p);
  return out;
}

function area(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) a += cross(pts[i], pts[(i + 1) % pts.length]);
  return a / 2;
}

function circlePts(c) {
  const out = [];
  for (let i = 0; i < 24; i++) out.push([c.center[0] + c.radius * Math.cos((i * Math.PI) / 12), c.center[1] + c.radius * Math.sin((i * Math.PI) / 12)]);
  return out;
}
