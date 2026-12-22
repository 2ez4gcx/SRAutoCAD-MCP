// The furniture schedule (bảng thống kê nội thất) from the blocks of a drawing: one row per kind of piece (its name and
// size) with a code, its symbol, size and count, whatever drew the blocks (insert_plan_symbols, draw_furniture_plan,
// the user). Codes stay the same when the schedule is made again; a surveyor's bill is compared by code, else by name.
import { csvRows, numOf } from './imagecheck.mjs';
import { lineE, maskE } from './mep.mjs';
import { PlanError } from './plan.mjs';
import { ROLE } from './standards.mjs';
import { tagSym } from './symbols.mjs';

/** The code group of a piece by the layer it stands on: FN furniture, JN joinery, SN sanitary, EQ equipment. */
export const FURNITURE_LAYERS = { [ROLE.furniture]: 'FN', [ROLE.casework]: 'JN', [ROLE.fixture]: 'SN', [ROLE.equipment]: 'EQ' };
/** The group of a layer: the standard ones and those under them (A-FURN-JOIN, A-EQPM-FIXD), null for the others. */
export function furnitureGroup(layer) {
  const l = up(layer), own = Object.entries(FURNITURE_LAYERS).find(([k]) => l === k);
  if (own) return own[1];
  if (/^[AI]-FURN-(JOIN|CASE|CABN|MILL|BLTN|WARD)/.test(l)) return 'JN';
  if (/^[AI]-FURN(-|$)/.test(l)) return 'FN';
  if (/^[AI]-FLOR-CASE-|^I-FLOR-CASE$/.test(l)) return 'JN';
  if (/^(A-FLOR-FIXT-|P-(SANR-)?FIXT)/.test(l)) return 'SN';
  return /^[AIM]-EQPM(-|$)/.test(l) ? 'EQ' : null;
}
const GROUPS = {
  FN: { vi: 'Đồ nội thất rời', en: 'Loose furniture' }, JN: { vi: 'Đồ gỗ đóng tại chỗ', en: 'Built-in joinery' },
  SN: { vi: 'Thiết bị vệ sinh', en: 'Sanitary fixtures' }, EQ: { vi: 'Thiết bị', en: 'Equipment' },
};
const CODE = /^\s*([A-Z]{2,3})\s*-\s*(\d{1,3})(?:\.(\d{1,3}))?(?![\dA-Za-z])/;
const up = (s) => String(s ?? '').toUpperCase();

/** A name for comparing: no accents, no case, words apart by one space. */
export const plainName = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** "FN-01.2 Desk" -> {base: "FN-01", code: "FN-01.2", rest: "Desk"}; null when the text does not start with a code. */
function codeOf(text) {
  const m = CODE.exec(String(text ?? ''));
  if (!m) return null;
  const base = `${m[1]}-${m[2].padStart(2, '0')}`;
  return { base, code: m[3] ? `${base}.${m[3]}` : base, rest: String(text).slice(m[0].length).replace(/^[\s\-:,.]+/, '').trim() };
}

/** Name and size of a block: "Desk 600x1376x750" -> {label: "Desk", size: [600, 1376, 750]}. */
export function readDescription(text) {
  const m = /^(.*?)\s*(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)(?:\s*x\s*(\d+(?:\.\d+)?))?\s*$/i.exec(String(text ?? '').trim());
  if (!m) return { label: String(text ?? '').trim(), size: null };
  return { label: m[1].trim(), size: [m[2], m[3], m[4]].filter((v) => v !== undefined).map(Number) };
}

const scales = (s) => (Array.isArray(s) ? [Math.abs(s[0]), Math.abs(s[1] ?? s[0]), Math.abs(s[2] ?? 1)] : [1, 1, 1]);

/** What one insert is: its name, size (mm), code when it has one, and whether anybody named it. */
function pieceOf(it, descriptions, names) {
  const attrs = it.attributes ?? {};
  const d = readDescription(attrs.KICH_THUOC ? `${attrs.TEN ?? ''} ${attrs.KICH_THUOC}` : descriptions.get(up(it.name)) ?? '');
  const k = scales(it.scale);
  let size = d.size;
  if (!size && it.bounds) {
    // no size written: the extents of a piece that stands square
    const turn = ((Math.round(it.rotation ?? 0) % 180) + 180) % 180;
    const w = it.bounds.max[0] - it.bounds.min[0], h = it.bounds.max[1] - it.bounds.min[1];
    size = turn === 0 ? [w / k[0], h / k[1]] : turn === 90 ? [h / k[0], w / k[1]] : null;
  }
  if (size) size = size.map((v, i) => Math.round(v * k[i]));
  // a block of plan_symbols nobody named is called after its size (ITEM_929X622X391)
  const own = String(it.name).replace(/^SU-/i, '');
  const auto = !d.label && (d.size || /^[A-Z]+_\d+X\d+(X\d+)?(_\d+)?$/i.test(own));
  const given = names.get(up(it.name)) ?? names.get(plainName(d.label));
  const label = given ?? (d.label || (auto ? '' : own.replace(/[_\s]+/g, ' ').trim()));
  const code = attrs.MA ? codeOf(attrs.MA) : codeOf(label);
  return { label: code && codeOf(label)?.rest ? codeOf(label).rest : label, size, code, named: !!label };
}

const mm = (size) => (size ? size.join('x') : '');
const byCode = (a, b) => a.localeCompare(b, 'en', { numeric: true });

/**
 * The schedule of the inserts [{name, layer, rotation, scale, attributes, bounds, view}].
 * descriptions: Map BLOCK NAME -> its description; names {block or name: name to write}; codes {block or name: code};
 * before {key: code}: the codes of the last schedule. Pieces with the same name, size (within 10 mm) and kind of layer are
 * one row, whatever block they are. Returns {rows, pieces [{insert, code}], codes, total, warnings}.
 */
export function furnitureSchedule({ inserts, descriptions = new Map(), names = {}, codes = {}, before = {}, lang = 'vi' }) {
  const en = lang === 'en';
  const nameOf = new Map(Object.entries(names).flatMap(([k, v]) => [[up(k), String(v)], [plainName(k), String(v)]]));
  const codeFor = new Map(Object.entries(codes).flatMap(([k, v]) => [[up(k), String(v)], [plainName(k), String(v)]]));
  const kinds = new Map();
  for (const it of inserts) {
    const p = pieceOf(it, descriptions, nameOf);
    const group = furnitureGroup(it.layer) ?? codeOf(it.layer)?.base.split('-')[0] ?? 'FN';
    const key = [group, plainName(p.label), (p.size ?? []).map((v) => Math.round(v / 10) * 10).join('x')].join('|');
    if (!kinds.has(key)) {
      const given = codeFor.get(up(it.name)) ?? (p.label ? codeFor.get(plainName(p.label)) : undefined);
      if (given !== undefined && !codeOf(given)) throw new PlanError(`codes: "${given}" is not a code like FN-01`);
      kinds.set(key, { key, group, label: p.label, size: p.size, named: p.named, given: given !== undefined, base: given !== undefined ? codeOf(given).code : p.code?.code ?? codeOf(it.layer)?.base ?? null, qty: 0, blocks: new Map(), layers: new Set(), inserts: [] });
    }
    const r = kinds.get(key);
    r.qty++;
    r.blocks.set(it.name, (r.blocks.get(it.name) ?? 0) + 1);
    r.layers.add(it.layer);
    r.inserts.push(it);
  }
  const order = Object.keys(GROUPS);
  const rank = (g) => (order.indexOf(g) < 0 ? order.length : order.indexOf(g));
  const list = [...kinds.values()].sort((a, b) => rank(a.group) - rank(b.group) || (b.named - a.named) || b.qty - a.qty || a.label.localeCompare(b.label) || mm(a.size).localeCompare(mm(b.size)));
  // the codes given for this call first, then those of the last schedule, then the codes the names carry (several kinds
  // of one code get .1, .2...), then the next free number of the group
  const used = new Set();
  const shared = new Map();
  for (const r of list) if (r.base) shared.set(r.base, (shared.get(r.base) ?? 0) + 1);
  const fromBase = (r) => {
    if (shared.get(r.base) === 1 && !used.has(r.base)) r.code = r.base;
    else for (let k = used.has(r.base) ? 2 : 1; ; k++) if (!used.has(`${r.base}.${k}`)) { r.code = `${r.base}.${k}`; break; }
    used.add(r.code);
  };
  for (const r of list) if (r.given) fromBase(r);
  for (const r of list) {
    const c = before[r.key];
    if (r.code || !c || used.has(c)) continue;
    r.code = c;
    used.add(c);
  }
  for (const r of list) if (!r.code && r.base) fromBase(r);
  const taken = new Set([...used, ...list.map((r) => r.base).filter(Boolean), ...Object.values(before)].map((c) => c.replace(/\..*$/, '')));
  for (const r of list) {
    if (r.code) continue;
    for (let k = 1; ; k++) {
      const c = `${r.group}-${String(k).padStart(2, '0')}`;
      if (!taken.has(c)) { r.code = c; break; }
    }
    taken.add(r.code);
  }
  const rows = list.sort((a, b) => rank(a.group) - rank(b.group) || byCode(a.code, b.code)).map((r) => ({
    code: r.code, description: r.label || (en ? 'Not named in the model' : 'Chưa đặt tên trong mô hình'), size: mm(r.size), qty: r.qty, unit: en ? 'pcs' : 'cái',
    group: GROUPS[r.group]?.[en ? 'en' : 'vi'] ?? r.group, layers: [...r.layers], blocks: [...r.blocks].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })), named: r.named,
  }));
  const warnings = [];
  const bare = rows.filter((r) => !r.named);
  if (bare.length) warnings.push(`${bare.length} kinds (${bare.reduce((s, r) => s + r.qty, 0)} pieces) have no name: give names {block: name}, or name them in the model`);
  const views = [...new Set(inserts.map((i) => i.view).filter(Boolean))];
  if (views.length > 1) warnings.push(`the pieces come from ${views.length} views (${views.slice(0, 6).join(', ')}): if two of them show the same rooms, pass views to count one`);
  return {
    rows, pieces: list.flatMap((r) => r.inserts.map((insert) => ({ insert, code: r.code }))), codes: { ...before, ...Object.fromEntries(list.map((r) => [r.key, r.code])) },
    total: inserts.length, warnings,
  };
}

/** The rows of the drawn table (the symbol of each kind in its cell) and of the CSV (the same without symbols). */
export function scheduleTable(rows, total, lang = 'vi') {
  const en = lang === 'en';
  const head = en ? ['CODE', 'SYMBOL', 'ITEM', 'SIZE WxDxH (mm)', 'UNIT', 'QTY', 'KIND'] : ['MÃ', 'KÝ HIỆU', 'TÊN ĐỒ', 'KÍCH THƯỚC RxSxC (mm)', 'ĐƠN VỊ', 'SỐ LƯỢNG', 'LOẠI'];
  const sum = en ? 'TOTAL' : 'TỔNG CỘNG';
  return {
    drawn: [head, ...rows.map((r) => [r.code, { block: r.blocks[0].name }, r.description, r.size, r.unit, r.qty, r.group]), ['', '', sum, '', '', total, '']],
    csv: [head.filter((_, i) => i !== 1), ...rows.map((r) => [r.code, r.description, r.size, r.unit, r.qty, r.group]), ['', sum, '', '', total, '']],
    widths: [18, 22, 78, 38, 14, 18, 34],
  };
}

/** The schedule as a workbook sheet: a yellow unit price per row, the amounts and the total as formulas. */
export function scheduleSheet(rows, lang = 'vi') {
  const en = lang === 'en';
  const head = (v) => ({ v, s: 'head' });
  const out = [
    [{ v: en ? 'FURNITURE SCHEDULE' : 'BẢNG THỐNG KÊ NỘI THẤT', s: 'title' }],
    [{ v: en ? 'Counted from the blocks of the drawing. Yellow cells: unit prices to fill in; amounts and totals follow.' : 'Đếm từ block trong bản vẽ. Ô màu vàng: đơn giá cần điền; thành tiền và tổng tự tính theo.', s: 'note' }], [],
    (en ? ['CODE', 'ITEM', 'SIZE WxDxH (mm)', 'UNIT', 'QTY', 'UNIT PRICE', 'AMOUNT', 'KIND'] : ['MÃ', 'TÊN ĐỒ', 'KÍCH THƯỚC RxSxC (mm)', 'ĐƠN VỊ', 'SỐ LƯỢNG', 'ĐƠN GIÁ', 'THÀNH TIỀN', 'LOẠI']).map(head),
  ];
  const first = out.length + 1;
  for (const r of rows) {
    const k = out.length + 1;
    out.push([{ v: r.code, s: 'text' }, { v: r.description, s: 'text' }, { v: r.size, s: 'text' }, { v: r.unit, s: 'text' }, { v: r.qty, s: 'int' }, { v: 0, s: 'input' }, { f: `E${k}*F${k}`, s: 'num2' }, { v: r.group, s: 'text' }]);
  }
  const last = out.length;
  out.push([{ v: '', s: 'bold' }, { v: en ? 'TOTAL' : 'TỔNG CỘNG', s: 'bold' }, null, null, { f: `SUM(E${first}:E${last})`, s: 'bold' }, null, { f: `SUM(G${first}:G${last})`, s: 'boldNum' }, null]);
  return { name: en ? 'Furniture' : 'Nội thất', rows: out, widths: [11, 52, 24, 9, 11, 16, 18, 24], freeze: 5 };
}

const QTY_HEAD = /^(so luong|khoi luong|sl|kl|qty|quantity|count|q ty)\b/;
/** The rows of another bill: [{code, name, qty, cells}], from rows or CSV text; the quantity column by its header, else the last number. */
function billRows({ rows = null, csv = null, qty_column = null }) {
  const out = [];
  for (const r of rows || []) {
    const qty = numOf(r.qty ?? r.quantity ?? r.count ?? r.so_luong);
    if (Number.isFinite(qty)) out.push({ code: codeOf(r.code ?? r.tag ?? '') ?? codeOf(r.name ?? r.description), name: String(r.name ?? r.description ?? r.item ?? ''), qty });
  }
  if (!csv) return out;
  const R = csvRows(csv);
  let col = typeof qty_column === 'number' ? qty_column : null, from = 0;
  const want = typeof qty_column === 'string' ? plainName(qty_column) : null;
  if (col === null) {
    for (const [i, r] of R.entries()) {
      const k = r.findIndex((c) => (want ? plainName(c) === want : QTY_HEAD.test(plainName(c))));
      if (k < 0) continue;
      col = k;
      from = i + 1;
      break;
    }
    if (want && col === null) throw new PlanError(`compare_with: no column named "${qty_column}" in the CSV`);
  }
  for (const r of R.slice(from)) {
    const nums = r.map(numOf);
    const qty = col !== null ? nums[col] : [...nums].reverse().find((v) => Number.isFinite(v));
    if (!Number.isFinite(qty)) continue;
    const texts = r.filter((c, i) => i !== col && String(c).trim() && !Number.isFinite(nums[i]));
    const c = texts.map(codeOf).find(Boolean) ?? null;
    // the name: the longest text that is not the code
    const name = [...texts].filter((t) => !(c && codeOf(t) && !codeOf(t).rest)).sort((a, b) => b.length - a.length)[0] ?? '';
    if (c || name) out.push({ code: c, name, qty });
  }
  return out;
}

/**
 * The schedule against another bill of the same furniture: row by row by code (the code as written, else all the rows of
 * its base code together), else by name (the same words, or one name inside the other when only one row fits).
 */
export function compareSchedule(rows, bill, tolerance = 0) {
  const theirs = billRows(bill);
  if (!theirs.length) throw new PlanError('compare_with: no row with a code or a name and a quantity was found');
  const sets = new Map(), onlyThere = [];
  const add = (mine, t, by) => {
    const k = mine.map((r) => r.code).join('+');
    if (!sets.has(k)) sets.set(k, { mine, by, theirs: 0 });
    sets.get(k).theirs += t.qty;
  };
  const total = /^(tong|total|cong|sum)\b/;
  for (const t of theirs) {
    if (!t.code && total.test(plainName(t.name))) continue;
    const exact = t.code ? rows.filter((r) => r.code === t.code.code) : [];
    const base = t.code && !exact.length ? rows.filter((r) => r.code.replace(/\..*$/, '') === t.code.base) : [];
    const n = plainName(t.code ? codeOf(t.name)?.rest ?? t.name : t.name);
    // a code both bills use for other things (they numbered theirs themselves): the name decides
    const same = n ? rows.filter((r) => plainName(r.description) === n) : [];
    if (exact.length && same.length && !same.some((r) => exact.includes(r))) add(same, t, 'name (their code is another piece here)');
    else if (exact.length) add(exact, t, 'code');
    else if (base.length) add(base, t, 'code');
    else if (same.length) add(same, t, 'name');
    else {
      const near = n.length >= 5 ? rows.filter((r) => r.named && plainName(r.description).length >= 5 && (plainName(r.description).includes(n) || n.includes(plainName(r.description)))) : [];
      if (near.length === 1) add(near, t, 'name (part of it)');
      else onlyThere.push({ code: t.code?.code, name: t.name || undefined, qty: t.qty });
    }
  }
  const out = [], seen = new Set();
  for (const s of sets.values()) {
    const ours = s.mine.reduce((a, r) => a + r.qty, 0), d = ours - s.theirs;
    s.mine.forEach((r) => seen.add(r));
    out.push({ code: s.mine.map((r) => r.code).join(', '), description: s.mine.map((r) => r.description).slice(0, 3).join('; '), ours, theirs: s.theirs, difference: d, ok: s.theirs !== 0 ? Math.abs(d / s.theirs) * 100 <= tolerance : d === 0, matched_by: s.by });
  }
  out.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference));
  return {
    tolerance_percent: tolerance, compared: out.length, agree: out.filter((r) => r.ok).length, rows: out,
    only_here: rows.filter((r) => !seen.has(r)).map((r) => ({ code: r.code, description: r.description, size: r.size, qty: r.qty })), only_there: onlyThere,
  };
}

const hits = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const gap = (a, b) => Math.max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3], 0);
/** Pieces of one code standing together (at most `reach` apart): lists of indexes; fewer than three stay single. */
function together(codes, boxes, reach) {
  const seen = new Set(), out = [];
  for (const [k, b] of boxes.entries()) {
    if (!b || seen.has(k)) continue;
    const g = [k];
    seen.add(k);
    for (let i = 0; i < g.length; i++) {
      for (const [j, x] of boxes.entries()) if (x && !seen.has(j) && codes[j] === codes[k] && gap(boxes[g[i]], x) <= reach) { seen.add(j); g.push(j); }
    }
    out.push(...(g.length > 2 ? [g] : g.map((n) => [n])));
  }
  return out;
}
/**
 * The codes on the plan as hexagon tags: in the piece where it fits, else beside it where the plan is free, with a leader
 * when farther off. Three or more pieces of one code side by side (the chairs of a table) share one tag "FN-02 x8".
 * hard: boxes of the texts that are there; soft: boxes of other things on the plan, passed by where there is room; across: a door, whose tag stands off its long sides, not on the wall. A tag never lies on a text or on another tag: one with no room is left out.
 * Returns {entities, tags, together (pieces that share a tag), left_out {code: pieces}}.
 */
export function pieceTags(pieces, scale, { hard = [], soft = [], reach = 1000, across = false } = {}) {
  const boxes = pieces.map((p) => (p.insert.bounds ? [...p.insert.bounds.min.slice(0, 2), ...p.insert.bounds.max.slice(0, 2)] : null));
  const placed = [...hard], out = [], left = {};
  let tags = 0, shared = 0;
  for (const g of together(pieces.map((p) => p.code), boxes, reach)) {
    const text = g.length > 1 ? `${pieces[g[0]].code} x${g.length}` : pieces[g[0]].code;
    const probe = tagSym(text, [0, 0], scale, ROLE.note, 'hex').box;
    const w = probe[2] - probe[0], h = probe[3] - probe[1], e = 0.6 * scale;
    const boxAt = (c) => [c[0] - w / 2, c[1] - h / 2, c[0] + w / 2, c[1] + h / 2];
    const clear = (c) => { const b = boxAt(c); return !placed.some((x) => hits(x, b)); };
    const alone = (c) => { const b = boxAt(c); return !boxes.some((x) => x && hits(x, b)) && !soft.some((x) => hits(x, b)); };
    // the piece in the middle of the group first
    const mids = g.map((k) => [(boxes[k][0] + boxes[k][2]) / 2, (boxes[k][1] + boxes[k][3]) / 2]);
    const c0 = [0, 1].map((i) => mids.reduce((s, m) => s + m[i], 0) / mids.length);
    const order = g.map((k, i) => ({ b: boxes[k], mid: mids[i], d: Math.hypot(mids[i][0] - c0[0], mids[i][1] - c0[1]) })).sort((a, b) => a.d - b.d);
    const cands = [];
    for (const { b, mid } of order) if (b[2] - b[0] >= w && b[3] - b[1] >= h) cands.push({ at: mid, over: true });
    for (const s of [1, 2, 3, 4]) {
      for (const { b, mid } of order) {
        const dx = (b[2] - b[0]) / 2 + w / 2 + e + (s - 1) * (w / 2 + e), dy = (b[3] - b[1]) / 2 + h / 2 + e + (s - 1) * (h + e);
        const upDown = [[0, dy], [0, -dy]], beside = [[dx, 0], [-dx, 0]], tall = b[3] - b[1] > b[2] - b[0];
        for (const [x, y] of across ? (tall ? beside : upDown) : [...upDown, ...beside, ...(s > 1 ? [[dx, dy], [-dx, dy], [dx, -dy], [-dx, -dy]] : [])]) cands.push({ at: [mid[0] + x, mid[1] + y], far: s > 1, to: mid });
      }
    }
    const ok = cands.filter((c) => clear(c.at));
    // on free paper, else over pieces (the mask keeps the code readable), nearest first
    const c = ok.find((x) => x.over || alone(x.at)) ?? (order.some(({ mid }) => clear(mid)) ? { at: order.find(({ mid }) => clear(mid)).mid } : null) ?? ok[0];
    if (!c) {
      left[pieces[g[0]].code] = (left[pieces[g[0]].code] ?? 0) + g.length;
      continue;
    }
    const box = boxAt(c.at), m = 1.8 * scale;
    placed.push(box);
    if (c.far) {
      const v = [c.at[0] - c.to[0], c.at[1] - c.to[1]], t = 1 - Math.min(w / 2 / Math.max(Math.abs(v[0]), 1e-6), h / 2 / Math.max(Math.abs(v[1]), 1e-6));
      if (t > 0) out.push(lineE(c.to, [c.to[0] + v[0] * t, c.to[1] + v[1] * t], ROLE.note));
    }
    // over a piece: the lines of the piece do not run through the code
    if ([...boxes, ...soft].some((x) => x && hits(x, box))) out.push(maskE([[box[0] + m, box[1]], [box[2] - m, box[1]], [box[2], c.at[1]], [box[2] - m, box[3]], [box[0] + m, box[3]], [box[0], c.at[1]]], ROLE.note));
    out.push(tagSym(text, c.at, scale, ROLE.note, 'hex'));
    tags++;
    if (g.length > 1) shared += g.length;
  }
  return { entities: out, tags, together: shared, left_out: left };
}
