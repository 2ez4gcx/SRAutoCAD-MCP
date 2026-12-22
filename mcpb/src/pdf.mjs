// A small PDF reader for drawings: the pages, their vector paths and their text, with the layer (optional content
// group) each belongs to. What a plotted drawing needs: the cross-reference table or stream (and its earlier versions),
// object streams, Flate/ASCIIHex/ASCII85 streams with PNG predictors, the content operators that draw (paths, colours,
// line widths, the transformation matrix, form XObjects, marked content) and the text operators with the fonts: the
// text of a font is its ToUnicode map, else its encoding, else - a font given by glyph ids with no map (Identity-H, as
// AutoCAD plots TrueType text) - the cmap of the font program, embedded or the system font of that name. Text typed for
// the legacy Vietnamese fonts (VNI, TCVN3) is turned into Unicode. Encrypted files are not read. Pure computation on a
// Buffer, except the system fonts read from the Windows fonts folder.
import fs from 'node:fs';
import path from 'node:path';
import { unzlibSync, inflateSync } from 'fflate';
import { decodeVni, decodeTcvn3 } from './vnfont.mjs';

// ---------------------------------------------------------------- lexer
class Name {
  constructor(n) {
    this.n = n;
  }
}
class Ref {
  constructor(num, gen) {
    this.num = num;
    this.gen = gen;
  }
}
const isName = (v, n) => v instanceof Name && (n === undefined || v.n === n);
const WS = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
const DELIM = new Uint8Array(256);
for (const c of '()<>[]{}/%') DELIM[c.charCodeAt(0)] = 1;

/** A tokenizer over bytes. Values: numbers, Name, strings (Uint8Array in a {s} box), arrays, dicts (Map), Ref, booleans, null; operators as {op}. */
class Lexer {
  constructor(buf, pos = 0, end = buf.length) {
    this.b = buf;
    this.p = pos;
    this.end = end;
  }
  skip() {
    const b = this.b;
    for (;;) {
      while (this.p < this.end && WS[b[this.p]]) this.p++;
      if (this.p < this.end && b[this.p] === 37) {
        while (this.p < this.end && b[this.p] !== 10 && b[this.p] !== 13) this.p++;
      } else return;
    }
  }
  word() {
    const b = this.b, s = this.p;
    while (this.p < this.end && !WS[b[this.p]] && !DELIM[b[this.p]]) this.p++;
    return latin1(b, s, this.p);
  }
  /** The next token, or undefined at the end. */
  token() {
    this.skip();
    if (this.p >= this.end) return undefined;
    const b = this.b, c = b[this.p];
    if (c === 47) {
      // name, with #xx escapes
      this.p++;
      const w = this.word();
      return new Name(w.includes('#') ? w.replace(/#([0-9a-fA-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))) : w);
    }
    if (c === 40) return { s: this.literal() };
    if (c === 60) {
      if (b[this.p + 1] === 60) {
        this.p += 2;
        return { open: '<<' };
      }
      return { s: this.hex() };
    }
    if (c === 62 && b[this.p + 1] === 62) {
      this.p += 2;
      return { close: '>>' };
    }
    if (c === 91) {
      this.p++;
      return { open: '[' };
    }
    if (c === 93) {
      this.p++;
      return { close: ']' };
    }
    if (c === 123 || c === 125) {
      this.p++;
      return { op: String.fromCharCode(c) };
    }
    if (DELIM[c]) {
      this.p++;
      return { op: String.fromCharCode(c) };
    }
    const w = this.word();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) return Number(w);
    if (/^[+-]?\d*\.?\d*[eE]?/.test(w) && w !== '' && !Number.isNaN(Number(w)) && /\d/.test(w)) return Number(w);
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null') return null;
    if (w === '') {
      this.p++;
      return { op: '?' };
    }
    return { op: w };
  }
  literal() {
    const b = this.b, out = [];
    let depth = 1;
    this.p++;
    while (this.p < this.end) {
      let c = b[this.p++];
      if (c === 92) {
        c = b[this.p++];
        const map = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12, 40: 40, 41: 41, 92: 92 };
        if (map[c] !== undefined) out.push(map[c]);
        else if (c >= 48 && c <= 55) {
          let v = c - 48;
          for (let k = 0; k < 2 && b[this.p] >= 48 && b[this.p] <= 55; k++) v = v * 8 + (b[this.p++] - 48);
          out.push(v & 255);
        } else if (c === 13) {
          if (b[this.p] === 10) this.p++;
        } else if (c !== 10) out.push(c);
        continue;
      }
      if (c === 40) depth++;
      else if (c === 41 && --depth === 0) break;
      out.push(c);
    }
    return Uint8Array.from(out);
  }
  hex() {
    const b = this.b;
    this.p++;
    let h = '';
    while (this.p < this.end && b[this.p] !== 62) {
      const c = b[this.p++];
      if (!WS[c]) h += String.fromCharCode(c);
    }
    this.p++;
    if (h.length % 2) h += '0';
    const out = new Uint8Array(h.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
    return out;
  }
  /** A complete value (arrays, dicts and "n g R" references assembled); operators come back as {op}. */
  value(t = this.token()) {
    if (t && t.open === '[') {
      const a = [];
      for (;;) {
        const u = this.token();
        if (u === undefined || u.close === ']') return a;
        a.push(this.value(u));
      }
    }
    if (t && t.open === '<<') {
      const d = new Map();
      for (;;) {
        const k = this.token();
        if (k === undefined || k.close === '>>') return d;
        if (!(k instanceof Name)) continue;
        d.set(k.n, this.value());
      }
    }
    if (typeof t === 'number' && Number.isInteger(t) && t >= 0) {
      // "n g R"
      const save = this.p;
      const g = this.token();
      if (typeof g === 'number' && Number.isInteger(g)) {
        const r = this.token();
        if (r && r.op === 'R') return new Ref(t, g);
      }
      this.p = save;
    }
    return t;
  }
}

function latin1(b, s = 0, e = b.length) {
  let out = '';
  for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, b.subarray(i, Math.min(e, i + 8192)));
  return out;
}

// ---------------------------------------------------------------- filters
function ascii85(data) {
  const out = [];
  let tuple = 0, n = 0;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === 126) break;
    if (WS[c]) continue;
    if (c === 122 && n === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    tuple = tuple * 85 + (c - 33);
    if (++n === 5) {
      out.push((tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255);
      tuple = 0;
      n = 0;
    }
  }
  if (n > 0) {
    for (let k = n; k < 5; k++) tuple = tuple * 85 + 84;
    const bytes = [(tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255];
    out.push(...bytes.slice(0, n - 1));
  }
  return Uint8Array.from(out);
}

function asciiHex(data) {
  let h = '';
  for (const c of data) {
    if (c === 62) break;
    if (!WS[c]) h += String.fromCharCode(c);
  }
  if (h.length % 2) h += '0';
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}

function flate(data) {
  try {
    return unzlibSync(data);
  } catch {
    return inflateSync(data.subarray(2));
  }
}

/** PNG predictors (10-15) and TIFF predictor 2, per row. */
function predict(data, parms) {
  const pred = parms?.get('Predictor') ?? 1;
  if (pred < 2) return data;
  const colors = parms.get('Colors') ?? 1, bpc = parms.get('BitsPerComponent') ?? 8, columns = parms.get('Columns') ?? 1;
  const bpp = Math.max(1, (colors * bpc) >> 3), row = (colors * bpc * columns + 7) >> 3;
  if (pred === 2) {
    const out = Uint8Array.from(data);
    for (let r = 0; r * row < out.length; r++) for (let i = bpp; i < row; i++) out[r * row + i] = (out[r * row + i] + out[r * row + i - bpp]) & 255;
    return out;
  }
  const rows = Math.floor(data.length / (row + 1));
  const out = new Uint8Array(rows * row);
  let prev = new Uint8Array(row);
  for (let r = 0; r < rows; r++) {
    const f = data[r * (row + 1)], src = data.subarray(r * (row + 1) + 1, (r + 1) * (row + 1));
    const cur = out.subarray(r * row, (r + 1) * row);
    for (let i = 0; i < row; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let v = src[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 255;
    }
    prev = cur;
  }
  return out;
}

// ---------------------------------------------------------------- document
export class PdfDoc {
  constructor(buf) {
    this.b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    this.xref = new Map();
    this.cache = new Map();
    this.trailer = new Map();
    this.readXref();
    if (this.trailer.has('Encrypt')) throw new Error('the PDF is encrypted: save it without a password first');
    this.fontCache = new Map();
  }

  readXref() {
    const b = this.b;
    const tail = latin1(b, Math.max(0, b.length - 2048));
    const m = tail.match(/startxref\s+(\d+)/g);
    let start = m ? Number(m[m.length - 1].match(/\d+/)[0]) : -1;
    const seen = new Set();
    try {
      while (start >= 0 && start < b.length && !seen.has(start)) {
        seen.add(start);
        const lx = new Lexer(b, start);
        const t = lx.token();
        let trailer;
        if (t && t.op === 'xref') trailer = this.readTable(lx);
        else {
          // an xref stream "n g obj << ... >> stream"
          lx.p = start;
          const obj = this.parseObjectAt(start);
          trailer = obj?.dict;
          if (!trailer || !isName(trailer.get('Type'), 'XRef')) throw new Error('bad xref');
          this.readXrefStream(obj);
        }
        for (const [k, v] of trailer) if (!this.trailer.has(k)) this.trailer.set(k, v);
        if (trailer.has('XRefStm')) {
          const o = this.parseObjectAt(trailer.get('XRefStm'));
          if (o?.dict) this.readXrefStream(o);
        }
        start = trailer.has('Prev') ? trailer.get('Prev') : -1;
      }
    } catch {
      // fall through to a scan
    }
    if (!this.trailer.has('Root')) this.scan();
  }

  readTable(lx) {
    for (;;) {
      const t = lx.token();
      if (t && t.op === 'trailer') return lx.value();
      if (typeof t !== 'number') throw new Error('bad xref table');
      const first = t, count = lx.token();
      for (let i = 0; i < count; i++) {
        const off = lx.token(), gen = lx.token(), kind = lx.token();
        const num = first + i;
        if (kind?.op === 'n' && !this.xref.has(num) && off > 0) this.xref.set(num, { off, gen });
      }
    }
  }

  readXrefStream(obj) {
    const d = obj.dict;
    const data = this.streamData(obj);
    const W = d.get('W'), size = d.get('Size');
    const index = d.get('Index') ?? [0, size];
    let p = 0;
    const field = (w) => {
      let v = 0;
      for (let k = 0; k < w; k++) v = v * 256 + data[p++];
      return v;
    };
    for (let s = 0; s < index.length; s += 2) {
      for (let i = 0; i < index[s + 1]; i++) {
        const type = W[0] ? field(W[0]) : 1, a = field(W[1]), c = field(W[2]);
        const num = index[s] + i;
        if (this.xref.has(num)) continue;
        if (type === 1) this.xref.set(num, { off: a, gen: c });
        else if (type === 2) this.xref.set(num, { stm: a, idx: c });
        else this.xref.set(num, { free: true });
      }
    }
  }

  /** A damaged file: find the objects by their "n g obj" headers and the last trailer or catalog. */
  scan() {
    const s = latin1(this.b);
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    let m;
    while ((m = re.exec(s))) this.xref.set(Number(m[1]), { off: m.index, gen: Number(m[2]) });
    const t = s.lastIndexOf('trailer');
    if (t >= 0) {
      const d = new Lexer(this.b, t + 7).value();
      if (d instanceof Map) for (const [k, v] of d) if (!this.trailer.has(k)) this.trailer.set(k, v);
    }
    if (!this.trailer.has('Root')) {
      for (const num of this.xref.keys()) {
        const o = this.get(new Ref(num, 0));
        if (o instanceof Map && isName(o.get('Type'), 'Catalog')) {
          this.trailer.set('Root', new Ref(num, 0));
          break;
        }
      }
    }
  }

  parseObjectAt(off) {
    const lx = new Lexer(this.b, off);
    const n = lx.token(), g = lx.token(), o = lx.token();
    if (typeof n !== 'number' || o?.op !== 'obj') return null;
    const v = lx.value();
    lx.skip();
    if (v instanceof Map && latin1(this.b, lx.p, lx.p + 6) === 'stream') {
      let p = lx.p + 6;
      if (this.b[p] === 13) p++;
      if (this.b[p] === 10) p++;
      let len = v.get('Length');
      if (len instanceof Ref) len = this.get(len);
      if (typeof len !== 'number' || p + len > this.b.length || latin1(this.b, p + len, p + len + 12).indexOf('endstream') < 0) {
        // a wrong /Length: up to "endstream"
        const s = latin1(this.b, p, Math.min(this.b.length, p + 50_000_000));
        const e = s.indexOf('endstream');
        len = e < 0 ? 0 : e;
        while (len > 0 && (this.b[p + len - 1] === 10 || this.b[p + len - 1] === 13)) len--;
      }
      return { dict: v, raw: this.b.subarray(p, p + len) };
    }
    return v;
  }

  /** The object a value refers to (values that are not references come back as they are). */
  get(v) {
    if (!(v instanceof Ref)) return v;
    if (this.cache.has(v.num)) return this.cache.get(v.num);
    const e = this.xref.get(v.num);
    let out = null;
    if (e && !e.free) {
      try {
        if (e.off !== undefined) out = this.parseObjectAt(e.off);
        else if (e.stm !== undefined) out = this.fromObjectStream(e.stm, e.idx, v.num);
      } catch {
        out = null;
      }
    }
    this.cache.set(v.num, out);
    return out;
  }

  fromObjectStream(stm, idx, num) {
    const key = `stm${stm}`;
    let st = this.cache.get(key);
    if (!st) {
      const o = this.get(new Ref(stm, 0));
      const data = this.streamData(o);
      const n = o.dict.get('N'), first = o.dict.get('First');
      const lx = new Lexer(data);
      const offs = [];
      for (let i = 0; i < n; i++) offs.push([lx.token(), lx.token()]);
      st = { data, offs, first };
      this.cache.set(key, st);
    }
    const ent = st.offs.find((x) => x[0] === num) ?? st.offs[idx];
    if (!ent) return null;
    return new Lexer(st.data, st.first + ent[1]).value();
  }

  /** The decoded bytes of a stream object. */
  streamData(o) {
    if (!o?.raw) return new Uint8Array(0);
    let data = o.raw;
    let filters = this.get(o.dict.get('Filter'));
    let parms = this.get(o.dict.get('DecodeParms'));
    if (!filters) return data;
    if (!Array.isArray(filters)) {
      filters = [filters];
      parms = [parms];
    }
    filters.forEach((f, i) => {
      const n = this.get(f)?.n;
      const pm = this.get(Array.isArray(parms) ? parms[i] : parms);
      if (n === 'FlateDecode' || n === 'Fl') data = predict(flate(data), pm instanceof Map ? pm : null);
      else if (n === 'ASCIIHexDecode' || n === 'AHx') data = asciiHex(data);
      else if (n === 'ASCII85Decode' || n === 'A85') data = ascii85(data);
      else throw new Error(`unsupported filter ${n}`);
    });
    return data;
  }

  dict(v) {
    const o = this.get(v);
    if (o instanceof Map) return o;
    if (o?.dict) return o.dict;
    return new Map();
  }

  /** The pages in order: [{dict, resources, box: [x0,y0,x1,y1], rotate}]. */
  pages() {
    if (this._pages) return this._pages;
    const out = [];
    const root = this.dict(this.trailer.get('Root'));
    const walk = (ref, inh, seen = new Set()) => {
      const d = this.dict(ref);
      if (ref instanceof Ref) {
        if (seen.has(ref.num)) return;
        seen.add(ref.num);
      }
      const h = { ...inh };
      for (const k of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) if (d.has(k)) h[k] = d.get(k);
      if (isName(d.get('Type'), 'Pages') || d.has('Kids')) for (const k of this.get(d.get('Kids')) ?? []) walk(k, h, seen);
      else {
        const box = (this.get(h.CropBox) ?? this.get(h.MediaBox) ?? [0, 0, 612, 792]).map((v) => this.get(v));
        out.push({ dict: d, resources: this.dict(h.Resources), box: [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])], rotate: ((this.get(h.Rotate) ?? 0) % 360 + 360) % 360 });
      }
    };
    walk(root.get('Pages'), {});
    this._pages = out;
    return out;
  }

  /** The names of the optional content groups (the layers of a plotted drawing). */
  layers() {
    const root = this.dict(this.trailer.get('Root'));
    const oc = this.dict(root.get('OCProperties'));
    return (this.get(oc.get('OCGs')) ?? []).map((r) => text(this.dict(r).get('Name'))).filter(Boolean);
  }

  /**
   * The measure of a page's viewports (/VP, as AutoCAD writes the scale of a plot): [{box, factor}] - drawing units
   * per PDF unit along x.
   */
  viewports(i) {
    const pg = this.pages()[i];
    return (this.get(pg.dict.get('VP')) ?? []).map((v) => {
      const d = this.dict(v), m = this.dict(d.get('Measure'));
      const x = this.get(m.get('X'))?.[0];
      const xd = x ? this.dict(x) : null;
      const c = xd ? this.get(xd.get('C')) : undefined;
      // C is in the unit U of the label: turned into mm
      const u = String(text(xd?.get('U')) ?? '').trim().toLowerCase().replace(/[^a-z]/g, '');
      const toMm = { m: 1000, cm: 10, in: 25.4, inch: 25.4, inches: 25.4, ft: 304.8, feet: 304.8, foot: 304.8 }[u] ?? 1;
      return { box: (this.get(d.get('BBox')) ?? []).map((n) => this.get(n)), factor: typeof c === 'number' ? c * toMm : null, name: text(d.get('Name')) };
    }).filter((v) => v.box.length === 4);
  }
}

/** A PDF text string as JS text (UTF-16BE with a BOM, else PDFDocEncoding read as Latin-1). */
function text(v) {
  if (!v?.s) return v instanceof Name ? v.n : undefined;
  const s = v.s;
  if (s[0] === 0xfe && s[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < s.length; i += 2) out += String.fromCharCode((s[i] << 8) | s[i + 1]);
    return out;
  }
  if (s[0] === 0xef && s[1] === 0xbb && s[2] === 0xbf) return Buffer.from(s.subarray(3)).toString('utf8');
  return latin1(s);
}

// ---------------------------------------------------------------- fonts
const WIN_ANSI = (() => {
  const m = [];
  for (let i = 0; i < 256; i++) m[i] = String.fromCharCode(i);
  const hi = { 128: 0x20ac, 130: 0x201a, 131: 0x192, 132: 0x201e, 133: 0x2026, 134: 0x2020, 135: 0x2021, 136: 0x2c6, 137: 0x2030, 138: 0x160, 139: 0x2039, 140: 0x152, 142: 0x17d, 145: 0x2018, 146: 0x2019, 147: 0x201c, 148: 0x201d, 149: 0x2022, 150: 0x2013, 151: 0x2014, 152: 0x2dc, 153: 0x2122, 154: 0x161, 155: 0x203a, 156: 0x153, 158: 0x17e, 159: 0x178 };
  for (const [k, v] of Object.entries(hi)) m[k] = String.fromCharCode(v);
  return m;
})();
// glyph names of Differences arrays that are not uniXXXX: the ones drawings use
const GLYPH = { space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', period: '.', slash: '/', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`', braceleft: '{', bar: '|', braceright: '}', asciitilde: '~', degree: '°', plusminus: '±', multiply: '×', Oslash: 'Ø', oslash: 'ø', mu: 'µ', twosuperior: '²', threesuperior: '³', endash: '–', emdash: '—', bullet: '•', diameter: 'Ø' };

/** A ToUnicode CMap: code -> text, and the byte lengths of its codes. */
function parseCMap(data) {
  const map = new Map();
  const lens = new Set();
  const s = latin1(data);
  const hexToBytes = (h) => h.replace(/\s/g, '');
  const toStr = (h) => {
    h = hexToBytes(h);
    let out = '';
    for (let i = 0; i + 3 < h.length + 0; i += 4) out += String.fromCharCode(parseInt(h.substr(i, 4), 16));
    if (h.length === 2) out = String.fromCharCode(parseInt(h, 16));
    return out;
  };
  for (const blk of s.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) for (const m of blk[1].matchAll(/<([0-9a-fA-F\s]+)>\s*<[0-9a-fA-F\s]+>/g)) lens.add(hexToBytes(m[1]).length / 2);
  for (const blk of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]*)>/g)) {
      const k = parseInt(hexToBytes(m[1]), 16);
      map.set(k, toStr(m[2]));
      lens.add(hexToBytes(m[1]).length / 2);
    }
  }
  for (const blk of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>\s*(<[0-9a-fA-F\s]*>|\[[^\]]*\])/g)) {
      const a = parseInt(hexToBytes(m[1]), 16), b = parseInt(hexToBytes(m[2]), 16);
      lens.add(hexToBytes(m[1]).length / 2);
      if (b - a > 65535) continue;
      if (m[3][0] === '[') {
        const items = [...m[3].matchAll(/<([0-9a-fA-F\s]*)>/g)].map((x) => toStr(x[1]));
        for (let k = a; k <= b; k++) map.set(k, items[k - a] ?? '');
      } else {
        const base = toStr(m[3].slice(1, -1));
        for (let k = a; k <= b; k++) map.set(k, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (k - a)));
      }
    }
  }
  return { map, lens };
}

/** The glyph id -> Unicode map of a TrueType/OpenType font program (cmap formats 4 and 12), the font of a collection by name. */
export function glyphUnicode(buf, want) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o) => dv.getUint16(o), u32 = (o) => dv.getUint32(o);
  let offsets = [0];
  if (latin1(b, 0, 4) === 'ttcf') {
    const n = u32(8);
    offsets = [];
    for (let i = 0; i < n; i++) offsets.push(u32(12 + i * 4));
  }
  const tables = (o) => {
    const t = {};
    const n = u16(o + 4);
    for (let i = 0; i < n; i++) t[latin1(b, o + 12 + i * 16, o + 16 + i * 16)] = u32(o + 12 + i * 16 + 8);
    return t;
  };
  const psName = (o, t) => {
    if (t.name === undefined) return '';
    const base = t.name, count = u16(base + 2), strs = base + u16(base + 4);
    for (let i = 0; i < count; i++) {
      const r = base + 6 + i * 12;
      if (u16(r + 6) !== 6 && u16(r + 6) !== 1) continue;
      const pid = u16(r), len = u16(r + 8), off = strs + u16(r + 10);
      let s = '';
      if (pid === 3 || pid === 0) for (let k = 0; k + 1 < len; k += 2) s += String.fromCharCode(u16(off + k));
      else s = latin1(b, off, off + len);
      if (s) return s;
    }
    return '';
  };
  let o = offsets[0];
  if (offsets.length > 1 && want) {
    const w = want.toLowerCase().replace(/[^a-z0-9]/g, '');
    o = offsets.find((x) => psName(x, tables(x)).toLowerCase().replace(/[^a-z0-9]/g, '') === w) ?? o;
  }
  const t = tables(o);
  const out = new Map();
  if (t.cmap === undefined) return out;
  const c = t.cmap, n = u16(c + 2);
  const subs = [];
  for (let i = 0; i < n; i++) subs.push({ pid: u16(c + 4 + i * 8), eid: u16(c + 6 + i * 8), off: c + u32(c + 8 + i * 8) });
  const rank = (s) => (s.pid === 3 && s.eid === 10 ? 0 : s.pid === 0 && s.eid >= 4 ? 1 : s.pid === 3 && s.eid === 1 ? 2 : s.pid === 0 ? 3 : 9);
  for (const s of subs.sort((x, y) => rank(x) - rank(y))) {
    if (rank(s) === 9) continue;
    const f = u16(s.off);
    const put = (code, gid) => {
      if (gid && !out.has(gid)) out.set(gid, String.fromCodePoint(code));
    };
    if (f === 4) {
      const segs = u16(s.off + 6) / 2, ends = s.off + 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2, ranges = deltas + segs * 2;
      for (let i = 0; i < segs; i++) {
        const e = u16(ends + i * 2), st = u16(starts + i * 2), d = dv.getInt16(deltas + i * 2), ro = u16(ranges + i * 2);
        for (let code = st; code <= e && code !== 0xffff; code++) {
          let gid;
          if (ro === 0) gid = (code + d) & 0xffff;
          else {
            const g = u16(ranges + i * 2 + ro + (code - st) * 2);
            gid = g ? (g + d) & 0xffff : 0;
          }
          put(code, gid);
        }
      }
    } else if (f === 12) {
      const groups = u32(s.off + 12);
      for (let i = 0; i < groups; i++) {
        const g = s.off + 16 + i * 12, st = u32(g), e = u32(g + 4), sg = u32(g + 8);
        for (let code = st; code <= e && code - st < 70000; code++) put(code, sg + code - st);
      }
    }
    if (out.size) break;
  }
  return out;
}

const FONTS_DIR = path.join(process.env.WINDIR || 'C:/Windows', 'Fonts');
// PostScript names AutoCAD writes -> the Windows font files
const SYSTEM_FONTS = {
  arialmt: 'arial.ttf', arial: 'arial.ttf', 'arial-boldmt': 'arialbd.ttf', 'arial-italicmt': 'ariali.ttf', 'arial-bolditalicmt': 'arialbi.ttf',
  arialnarrow: 'arialn.ttf', simsun: 'simsun.ttc', nsimsun: 'simsun.ttc', simhei: 'simhei.ttf', mingliu: 'mingliu.ttc', pmingliu: 'mingliu.ttc',
  microsoftyahei: 'msyh.ttc', timesnewromanpsmt: 'times.ttf', timesnewroman: 'times.ttf', 'timesnewromanps-boldmt': 'timesbd.ttf',
  tahoma: 'tahoma.ttf', calibri: 'calibri.ttf', verdana: 'verdana.ttf', couriernewpsmt: 'cour.ttf', msgothic: 'msgothic.ttc', mspgothic: 'msgothic.ttc',
  isocpeur: 'isocpeur.ttf', romans: null,
};
const systemFontCache = new Map();

/** The glyph -> Unicode map of the installed font of that PostScript name, or null. */
export function systemGlyphs(base, dir = FONTS_DIR) {
  const name = String(base ?? '').replace(/^[A-Z]{6}\+/, '').split(/[,]/)[0];
  const key = name.toLowerCase().replace(/[\s_]/g, '');
  if (systemFontCache.has(key)) return systemFontCache.get(key);
  let res = null;
  const files = [SYSTEM_FONTS[key], SYSTEM_FONTS[key.replace(/-.*$/, '')], `${name}.ttf`, `${name.replace(/-.*$/, '')}.ttf`].filter(Boolean);
  for (const f of files) {
    const p = path.join(dir, f);
    try {
      if (fs.existsSync(p)) {
        res = glyphUnicode(fs.readFileSync(p), name);
        if (res.size) break;
      }
    } catch {
      res = null;
    }
  }
  systemFontCache.set(key, res);
  return res;
}

/** The legacy Vietnamese encoding a font is made for, by its name: 'vni', 'tcvn3' or null. */
export function fontEncoding(base) {
  const n = String(base ?? '').replace(/^[A-Z]{6}\+/, '');
  if (/^VNI[-_ ]/i.test(n)) return 'vni';
  if (/^\.?Vn[A-Z]/.test(n) || /^Vn(Time|Arial|Avant|Helve|Univers|Couri|Souvir|Tifani)/i.test(n)) return 'tcvn3';
  return null;
}

/** A font of a page: how to read its codes and turn them into text and advances. */
function loadFont(doc, ref) {
  const key = ref instanceof Ref ? ref.num : null;
  if (key !== null && doc.fontCache.has(key)) return doc.fontCache.get(key);
  const d = doc.dict(ref);
  const sub = doc.get(d.get('Subtype'))?.n;
  const base = doc.get(d.get('BaseFont'))?.n ?? '';
  const f = { base, sub, two: false, widths: new Map(), dw: 1000, toUni: null, enc: null, legacy: fontEncoding(base), glyphs: null, capHeight: null, matrix: null, vertical: false };
  const tu = doc.get(d.get('ToUnicode'));
  if (tu?.raw) {
    try {
      f.toUni = parseCMap(doc.streamData(tu));
    } catch {
      f.toUni = null;
    }
  }
  let desc = doc.dict(d.get('FontDescriptor'));
  if (sub === 'Type0') {
    f.two = true;
    const enc = doc.get(d.get('Encoding'));
    if (isName(enc) && /-V$/.test(enc.n)) f.vertical = true;
    const df = doc.dict((doc.get(d.get('DescendantFonts')) ?? [])[0]);
    desc = doc.dict(df.get('FontDescriptor'));
    f.dw = doc.get(df.get('DW')) ?? 1000;
    const W = doc.get(df.get('W')) ?? [];
    for (let i = 0; i < W.length;) {
      const a = doc.get(W[i]), nx = doc.get(W[i + 1]);
      if (Array.isArray(nx)) {
        nx.forEach((w, k) => f.widths.set(a + k, doc.get(w)));
        i += 2;
      } else {
        const b = nx, w = doc.get(W[i + 2]);
        for (let k = a; k <= b && k - a < 70000; k++) f.widths.set(k, w);
        i += 3;
      }
    }
    // glyph ids with no map: the font program's cmap, else the system font
    const needGlyphs = !f.toUni || f.toUni.map.size === 0;
    if (needGlyphs) {
      const ff = doc.get(desc.get('FontFile2')) ?? doc.get(desc.get('FontFile3'));
      if (ff?.raw) {
        try {
          f.glyphs = glyphUnicode(doc.streamData(ff), base.replace(/^[A-Z]{6}\+/, ''));
        } catch {
          f.glyphs = null;
        }
      }
      const sys = systemGlyphs(base);
      if (sys) f.sysGlyphs = sys;
      if (!f.glyphs) f.glyphs = sys;
    }
  } else {
    const first = doc.get(d.get('FirstChar')) ?? 0;
    const widths = doc.get(d.get('Widths'));
    (widths ?? []).forEach((w, k) => f.widths.set(first + k, doc.get(w)));
    f.noWidths = !widths; // a standard font: Arial advances
    f.dw = doc.get(desc.get('MissingWidth')) ?? 500;
    const enc = doc.get(d.get('Encoding'));
    const table = [...WIN_ANSI];
    const encDict = enc instanceof Map ? enc : null;
    if (encDict) {
      let code = 0;
      for (const v of doc.get(encDict.get('Differences')) ?? []) {
        const x = doc.get(v);
        if (typeof x === 'number') code = x;
        else if (x instanceof Name) {
          const g = x.n;
          table[code++] = /^uni[0-9A-F]{4}$/.test(g) ? String.fromCharCode(parseInt(g.slice(3), 16)) : GLYPH[g] ?? (g.length === 1 ? g : table[code - 1] ?? '');
        }
      }
    }
    f.enc = table;
    if (sub === 'Type3') {
      f.matrix = (doc.get(d.get('FontMatrix')) ?? [0.001, 0, 0, 0.001, 0, 0]).map((v) => doc.get(v));
    }
  }
  const ch = doc.get(desc.get('CapHeight'));
  f.capHeight = typeof ch === 'number' && ch > 0 ? ch / 1000 : null;
  const asc = doc.get(desc.get('Ascent'));
  f.ascent = typeof asc === 'number' && asc > 0 ? asc / 1000 : null;
  if (key !== null) doc.fontCache.set(key, f);
  return f;
}

/** The codes of a string in a font: [code, bytes]. */
function codesOf(f, s) {
  const out = [];
  if (f.two) {
    const lens = f.toUni?.lens;
    if (lens && lens.has(1) && !lens.has(2)) for (const c of s) out.push(c);
    else for (let i = 0; i + 1 < s.length; i += 2) out.push((s[i] << 8) | s[i + 1]);
  } else for (const c of s) out.push(c);
  return out;
}

/** The text of one code. */
function unicodeOf(f, code) {
  if (f.toUni && f.toUni.map.has(code)) return f.toUni.map.get(code);
  if (f.two) return f.glyphs?.get(code) ?? f.sysGlyphs?.get(code) ?? '';
  return f.enc ? f.enc[code] ?? '' : String.fromCharCode(code);
}

/** Text in a legacy font turned into Unicode; combining marks joined to their letters. */
export function fontText(f, raw) {
  let s = raw;
  if (f.legacy === 'vni') s = decodeVni(s);
  else if (f.legacy === 'tcvn3') s = decodeTcvn3(s, /H$/.test(f.base.replace(/^[A-Z]{6}\+/, '').split(/[,-]/)[0]));
  return s.normalize('NFC');
}

// ---------------------------------------------------------------- content
const mul = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function rgbOf(cs, comps) {
  const v = comps.filter((x) => typeof x === 'number');
  if (cs === 'cmyk' || v.length === 4) return [0, 1, 2].map((i) => Math.round(255 * (1 - Math.min(1, v[i] + v[3]))));
  if (v.length >= 3) return v.slice(0, 3).map((x) => Math.round(255 * x));
  if (v.length === 1) return [0, 0, 0].map(() => Math.round(255 * v[0]));
  return [0, 0, 0];
}

/** Flatten a cubic Bézier into points (after p0). */
function bezier(p0, p1, p2, p3, n) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push([u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]);
  }
  return out;
}

/**
 * What a page draws, in PDF units of the page (y up, the page box from its corner, rotation applied):
 * {size: [w, h], paths: [{subs: [{pts, closed, curve?}], stroke, fill, evenOdd, width, color, fillColor, layer}],
 *  texts: [{text, font, size, height, x, y, angle, width, layer}], images, layers}.
 * Circles drawn as four Bézier arcs come back as {circle: {center, radius}} sub-paths.
 */
export function readPage(doc, index, { maxOps = 5_000_000 } = {}) {
  const pg = doc.pages()[index];
  if (!pg) throw new Error(`the PDF has ${doc.pages().length} pages`);
  const [bx0, by0, bx1, by1] = pg.box;
  const w = bx1 - bx0, h = by1 - by0;
  // the page box to the origin, rotated as the page shows
  const rot = { 0: [1, 0, 0, 1, -bx0, -by0], 90: [0, -1, 1, 0, -by0, bx1], 180: [-1, 0, 0, -1, bx1, by1], 270: [0, 1, -1, 0, by1, -bx0] }[pg.rotate] ?? [1, 0, 0, 1, -bx0, -by0];
  const size = pg.rotate === 90 || pg.rotate === 270 ? [h, w] : [w, h];
  const paths = [], texts = [];
  let images = 0, ops = 0;
  const layerNames = new Map();

  const run = (data, resources, ctm0, depth, gs0) => {
    if (depth > 12) return;
    const res = resources instanceof Map ? resources : new Map();
    const fonts = doc.dict(res.get('Font')), xobj = doc.dict(res.get('XObject')), props = doc.dict(res.get('Properties'));
    let gs = gs0 ? { ...gs0, ctm: ctm0 } : { ctm: ctm0, lw: 1, sc: [0, 0, 0], fc: [0, 0, 0], scs: 'rgb', fcs: 'rgb', font: null, fs: 1, tc: 0, tw: 0, tz: 1, tl: 0, ts: 0, tr: 0 };
    const stack = [];
    const oc = []; // marked content: a layer name or null
    const layer = () => {
      for (let i = oc.length - 1; i >= 0; i--) if (oc[i] !== null) return oc[i];
      return null;
    };
    let subs = [], cur = null, start = null;
    let tm = [1, 0, 0, 1, 0, 0], tlm = [1, 0, 0, 1, 0, 0];
    const operands = [];
    const lx = new Lexer(data);
    const pt = (x, y) => apply(gs.ctm, x, y);
    const newSub = (p) => {
      cur = { pts: [p], closed: false, segs: [] };
      subs.push(cur);
      start = p;
    };
    const paint = (stroke, fill, evenOdd, close) => {
      if (close && cur) cur.closed = true;
      if ((stroke || fill) && subs.length) {
        const m = gs.ctm, scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
        const out = [];
        for (const s of subs) {
          if (s.pts.length < 2 && !s.circle) continue;
          out.push(circleOf(s) ?? { pts: s.pts, closed: s.closed });
        }
        if (out.length) paths.push({ subs: out, stroke, fill, evenOdd, width: gs.lw * scale, color: gs.sc, fillColor: gs.fc, layer: layer() });
      }
      subs = [];
      cur = null;
    };
    const showText = (str) => {
      const f = gs.font;
      if (!f) return;
      const codes = codesOf(f, str.s ?? str);
      let raw = '', adv = 0;
      for (const c of codes) {
        raw += unicodeOf(f, c);
        const wd = f.widths.has(c) ? f.widths.get(c) / 1000 : f.noWidths ? arialAdvance(unicodeOf(f, c)) : f.dw / 1000;
        const isSpace = !f.two && c === 32;
        adv += (wd * gs.fs + gs.tc + (isSpace ? gs.tw : 0)) * gs.tz;
      }
      // the text matrix to the page: Tm with the size, then the CTM
      const trm = mul([gs.fs * gs.tz, 0, 0, gs.fs, 0, gs.ts], mul(tm, gs.ctm));
      const [x, y] = apply(trm, 0, 0);
      const ex = apply(mul(tm, gs.ctm), adv, 0);
      const ux = trm[0], uy = trm[1];
      const sizePage = Math.hypot(trm[2], trm[3]);
      const angle = (Math.atan2(uy, ux) * 180) / Math.PI;
      if (raw.trim() || codes.length) {
        const t = fontText(f, raw);
        texts.push({ text: t, raw, font: f.base.replace(/^[A-Z]{6}\+/, ''), legacy: f.legacy, size: sizePage, height: sizePage * (f.capHeight ?? 0.716), x, y, angle, width: Math.hypot(ex[0] - apply(mul(tm, gs.ctm), 0, 0)[0], ex[1] - apply(mul(tm, gs.ctm), 0, 0)[1]), layer: layer(), invisible: gs.tr === 3, missing: !t.trim() && codes.length > 0, color: gs.fc });
      }
      tm = mul([1, 0, 0, 1, adv, 0], tm);
    };
    for (;;) {
      if (++ops > maxOps) throw new Error('the page has too many drawing operations');
      let t = lx.token();
      if (t === undefined) break;
      if (t && (t.open === '[' || t.open === '<<')) {
        operands.push(lx.value(t));
        continue;
      }
      if (!(t && t.op !== undefined)) {
        operands.push(t instanceof Ref ? t : t);
        continue;
      }
      const op = t.op, a = operands;
      switch (op) {
        case 'q': stack.push({ ...gs }); break;
        case 'Q': if (stack.length) gs = stack.pop(); break;
        case 'cm': gs.ctm = mul(a.slice(-6), gs.ctm); break;
        case 'w': gs.lw = a[0]; break;
        case 'RG': case 'rg': case 'K': case 'k': case 'G': case 'g': {
          const v = rgbOf(op.toLowerCase() === 'k' ? 'cmyk' : 'rgb', a);
          if (op === op.toUpperCase()) gs.sc = v;
          else gs.fc = v;
          break;
        }
        case 'SC': case 'SCN': if (a.some((x) => typeof x === 'number')) gs.sc = rgbOf(gs.scs, a); break;
        case 'sc': case 'scn': if (a.some((x) => typeof x === 'number')) gs.fc = rgbOf(gs.fcs, a); break;
        case 'CS': gs.scs = /CMYK/i.test(a[0]?.n ?? '') ? 'cmyk' : 'rgb'; break;
        case 'cs': gs.fcs = /CMYK/i.test(a[0]?.n ?? '') ? 'cmyk' : 'rgb'; break;
        case 'm': newSub(pt(a[0], a[1])); break;
        case 'l': if (!cur) newSub(pt(a[0], a[1])); else { const p = pt(a[0], a[1]); cur.pts.push(p); cur.segs.push('l'); } break;
        case 'c': case 'v': case 'y': {
          if (!cur) newSub(pt(a[a.length - 2], a[a.length - 1]));
          const p0 = cur.pts[cur.pts.length - 1];
          let p1, p2, p3;
          if (op === 'c') [p1, p2, p3] = [pt(a[0], a[1]), pt(a[2], a[3]), pt(a[4], a[5])];
          else if (op === 'v') [p1, p2, p3] = [p0, pt(a[0], a[1]), pt(a[2], a[3])];
          else [p1, p2, p3] = [pt(a[0], a[1]), pt(a[2], a[3]), pt(a[2], a[3])];
          const span = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]) + Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p3[0], p2[1] - p3[1]);
          const n = Math.max(2, Math.min(24, Math.ceil(span / 2)));
          (cur.bez ??= []).push([p0, p1, p2, p3]);
          for (const q of bezier(p0, p1, p2, p3, n)) cur.pts.push(q);
          cur.segs.push('c');
          break;
        }
        case 'h': if (cur) { cur.closed = true; if (start) newSubKeep(); } break;
        case 're': {
          const [x, y, rw, rh] = a;
          newSub(pt(x, y));
          cur.pts.push(pt(x + rw, y), pt(x + rw, y + rh), pt(x, y + rh));
          cur.segs.push('l', 'l', 'l');
          cur.closed = true;
          cur.rect = true;
          break;
        }
        case 'S': paint(true, false, false, false); break;
        case 's': paint(true, false, false, true); break;
        case 'f': case 'F': paint(false, true, false, true); break;
        case 'f*': paint(false, true, true, true); break;
        case 'B': paint(true, true, false, false); break;
        case 'B*': paint(true, true, true, false); break;
        case 'b': paint(true, true, false, true); break;
        case 'b*': paint(true, true, true, true); break;
        case 'n': subs = []; cur = null; break;
        case 'W': case 'W*': break;
        case 'BT': tm = [1, 0, 0, 1, 0, 0]; tlm = [1, 0, 0, 1, 0, 0]; break;
        case 'ET': break;
        case 'Tf': {
          const fr = fonts.get(a[0]?.n);
          gs.font = fr ? loadFont(doc, fr) : null;
          gs.fs = a[1];
          break;
        }
        case 'Tc': gs.tc = a[0]; break;
        case 'Tw': gs.tw = a[0]; break;
        case 'Tz': gs.tz = a[0] / 100; break;
        case 'TL': gs.tl = a[0]; break;
        case 'Ts': gs.ts = a[0]; break;
        case 'Tr': gs.tr = a[0]; break;
        case 'Td': tlm = mul([1, 0, 0, 1, a[0], a[1]], tlm); tm = tlm; break;
        case 'TD': gs.tl = -a[1]; tlm = mul([1, 0, 0, 1, a[0], a[1]], tlm); tm = tlm; break;
        case 'Tm': tlm = a.slice(0, 6); tm = tlm; break;
        case 'T*': tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm); tm = tlm; break;
        case 'Tj': if (a[0]) showText(a[0]); break;
        case "'": tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm); tm = tlm; if (a[0]) showText(a[0]); break;
        case '"': gs.tw = a[0]; gs.tc = a[1]; tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm); tm = tlm; if (a[2]) showText(a[2]); break;
        case 'TJ': {
          for (const item of a[0] ?? []) {
            if (typeof item === 'number') tm = mul([1, 0, 0, 1, (-item / 1000) * gs.fs * gs.tz, 0], tm);
            else if (item?.s) showText(item);
          }
          break;
        }
        case 'BDC': {
          const tag = a[0]?.n, pr = a[1];
          let name = null;
          if (tag === 'OC') {
            const d = pr instanceof Name ? doc.dict(props.get(pr.n)) : pr instanceof Map ? pr : null;
            if (d) {
              name = text(doc.get(d.get('Name'))) ?? null;
              if (!name && d.has('OCGs')) {
                const g = doc.get(d.get('OCGs'));
                const first = Array.isArray(g) ? g[0] : g;
                name = text(doc.dict(first).get('Name')) ?? null;
              }
            }
            if (name) layerNames.set(name, (layerNames.get(name) ?? 0) + 1);
          }
          oc.push(name);
          break;
        }
        case 'BMC': oc.push(null); break;
        case 'EMC': oc.pop(); break;
        case 'Do': {
          const x = doc.get(xobj.get(a[0]?.n));
          if (x?.dict && isName(x.dict.get('Subtype'), 'Form')) {
            const m = (doc.get(x.dict.get('Matrix')) ?? [1, 0, 0, 1, 0, 0]).map((v) => doc.get(v));
            const xr = doc.get(x.dict.get('Resources'));
            const save = gs;
            gs = { ...gs };
            const ocx = x.dict.get('OC');
            let pushed = false;
            if (ocx) {
              const n = text(doc.dict(ocx).get('Name'));
              if (n) {
                oc.push(n);
                pushed = true;
              }
            }
            try {
              runForm(doc.streamData(x), xr instanceof Map ? xr : res, mul(m, gs.ctm), depth + 1, layer(), gs);
            } catch {
              // a broken form is left out
            }
            if (pushed) oc.pop();
            gs = save;
          } else if (x?.dict && isName(x.dict.get('Subtype'), 'Image')) images++;
          break;
        }
        case 'BI': {
          // an inline image: skip to EI
          const s = lx.p;
          const str = latin1(lx.b, s, Math.min(lx.end, s + 10_000_000));
          const e = str.search(/\sEI(\s|$)/);
          lx.p = e < 0 ? lx.end : s + e + 3;
          images++;
          break;
        }
        default: break;
      }
      operands.length = 0;
    }
    function newSubKeep() {
      // after "h" the current point is the start of the closed sub-path; a new segment starts a new sub-path
      const p = start;
      cur = { pts: [p], closed: false, segs: [] };
      subs.push(cur);
    }
  };
  // a form inside the layer of its caller
  const runForm = (data, res, ctm, depth, parentLayer, gs0) => runLayered(data, res, ctm, depth, parentLayer, gs0);
  const runLayered = (data, res, ctm, depth, parentLayer, gs0) => {
    const before = paths.length, tb = texts.length;
    run(data, res, ctm, depth, gs0);
    if (parentLayer) {
      for (let i = before; i < paths.length; i++) paths[i].layer ??= parentLayer;
      for (let i = tb; i < texts.length; i++) texts[i].layer ??= parentLayer;
    }
  };

  let contents = doc.get(pg.dict.get('Contents'));
  const parts = Array.isArray(contents) ? contents.map((c) => doc.get(c)) : [contents];
  const chunks = parts.filter((c) => c?.raw).map((c) => doc.streamData(c));
  const all = new Uint8Array(chunks.reduce((t, c) => t + c.length + 1, 0));
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    all[o + c.length] = 10;
    o += c.length + 1;
  }
  run(all, pg.resources, rot, 0);
  return { size, paths, texts, images, layers: [...layerNames.keys()], viewports: doc.viewports(index).map((v) => ({ ...v, box: boxOnPage(v.box, rot) })) };
}

function boxOnPage(b, rot) {
  const p = apply(rot, b[0], b[1]), q = apply(rot, b[2], b[3]);
  return [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
}

/** A closed sub-path of four Bézier arcs (or two) around one centre: a circle. */
function circleOf(s) {
  // closed by "h", or ending where it starts
  const ends = s.pts.length > 2 && Math.hypot(s.pts[0][0] - s.pts[s.pts.length - 1][0], s.pts[0][1] - s.pts[s.pts.length - 1][1]) < 1e-3;
  if (!(s.closed || ends) || !s.bez || s.bez.length < 2 || s.bez.length > 8 || s.segs.some((x) => x !== 'c' && x !== 'l')) return null;
  if (s.segs.filter((x) => x === 'l').length > 1) return null;
  const pts = s.bez.map((b) => b[0]);
  const xs = s.pts.map((p) => p[0]), ys = s.pts.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const rs = s.pts.map((p) => Math.hypot(p[0] - cx, p[1] - cy));
  const r = rs.reduce((t, v) => t + v, 0) / rs.length;
  if (r <= 0 || rs.some((v) => Math.abs(v - r) > Math.max(0.02 * r, 0.02))) return null;
  if (pts.length < 2) return null;
  return { pts: s.pts, closed: true, circle: { center: [cx, cy], radius: r } };
}

/** Open a PDF file or buffer. */
export function openPdf(src) {
  return new PdfDoc(typeof src === 'string' ? fs.readFileSync(src) : src);
}

/** The advance widths of a TrueType font program: {upem, cap (cap height / em), advance(ch) in em}. */
export function fontMetrics(buf) {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const u16 = (o) => dv.getUint16(o), u32 = (o) => dv.getUint32(o);
  const o = latin1(b, 0, 4) === 'ttcf' ? u32(12) : 0;
  const t = {};
  for (let i = 0; i < u16(o + 4); i++) t[latin1(b, o + 12 + i * 16, o + 16 + i * 16)] = u32(o + 12 + i * 16 + 8);
  if (t.head === undefined || t.hhea === undefined || t.hmtx === undefined) return null;
  const upem = u16(t.head + 18), nh = u16(t.hhea + 34);
  const adv = (gid) => u16(t.hmtx + 4 * Math.min(gid, nh - 1));
  let cap = 0.716;
  if (t['OS/2'] !== undefined && u16(t['OS/2']) >= 2) cap = dv.getInt16(t['OS/2'] + 88) / upem || cap;
  const toGid = new Map();
  for (const [gid, ch] of glyphUnicode(b)) if (!toGid.has(ch)) toGid.set(ch, gid);
  return { upem, cap, advance: (ch) => (toGid.has(ch) ? adv(toGid.get(ch)) / upem : null) };
}

let arialCache;
/** The advance of one character in Arial, in em. */
function arialAdvance(ch) {
  return ch ? arialWidth(ch, 1) * (arialCache?.cap ?? 0.716) : 0.5;
}
/** The width of a text in Arial at an AutoCAD text height (the cap height), width factor 1. */
export function arialWidth(s, height) {
  if (arialCache === undefined) {
    try {
      arialCache = fontMetrics(fs.readFileSync(path.join(FONTS_DIR, 'arial.ttf')));
    } catch {
      arialCache = null;
    }
  }
  const em = height / (arialCache?.cap ?? 0.716);
  let w = 0;
  for (const ch of String(s).normalize('NFC')) {
    const a = arialCache?.advance(ch);
    w += a ?? (/[\u2E80-\u9FFF\uF900-\uFAFF]/.test(ch) ? 1 : ch === ' ' ? 0.278 : 0.556);
  }
  return w * em;
}
