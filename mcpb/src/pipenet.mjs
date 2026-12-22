// The pipes of a plumbing design as a network in 3D, and the fittings it needs counted at its nodes. The runs of the
// plans lie at the height of their system (supply in the wall at +0.3 m over the floor, drainage under the slab at
// -0.4 m, the ground floor's buried pipes at -0.6 m); the vertical pieces join them: the drop to each tap (to +1.1 m),
// the trap arm of each fixture and floor drain (from the floor to the drainage), the soil and waste stacks from under
// the ground floor to over the roof, the supply risers from the tank, the rain downpipes. A branch that ends on another
// pipe of its system splits it there. At every node: one pipe - an end (a fixture, a tap, the tank, a manhole); two -
// an elbow when they turn (90° or 45°), a reducer when the size changes; three - a tee; four - a cross. Lengths along
// the centre lines through the fittings (Phụ lục VI: pipes by their centre line, fittings and valves not deducted).
// Pure computation, mm.

const SUPPLY_Z = 300, TAP_Z = 1100, DRAIN_Z = -400, BURIED_Z = -600, BALCONY_Z = -300;
const key = (p) => p.map((v) => Math.round(v)).join(',');
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len3 = (v) => Math.hypot(v[0], v[1], v[2]);
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The 3D polylines of a design: [{sys, dn, pts: [[x, y, z]...], what}]. */
export function pipeRoutes(design, { ventTop, roofLevel, fixture }) {
  const out = [];
  const floors = design.floors;
  const G = floors[0];
  const zRun = (F, r) => {
    if (r.under) return (G.level ?? 0) + BURIED_Z;
    if (r.roof) return roofLevel + SUPPLY_Z;
    if (r.sys === 'cold' || r.sys === 'hot') return F.level + SUPPLY_Z;
    if (r.sys === 'rain') return F.level + BALCONY_Z;
    return F.level + DRAIN_Z;
  };
  const line = (sys, dn, pts, what) => {
    if (pts.length >= 2) out.push({ sys, dn, pts, what });
  };
  // the run of a floor (of those systems) that passes a plan point: at a vertex or along a segment, within 5 mm
  const runAt = (F, systems, p) => F.runs.find((r) => systems.includes(r.sys) && r.pts.some((q, i) => {
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 5) return true;
    const b = r.pts[i + 1];
    if (!b) return false;
    const d = [b[0] - q[0], b[1] - q[1]], L2 = d[0] * d[0] + d[1] * d[1];
    if (L2 < 1) return false;
    const t = Math.max(0, Math.min(1, ((p[0] - q[0]) * d[0] + (p[1] - q[1]) * d[1]) / L2));
    return Math.hypot(q[0] + d[0] * t - p[0], q[1] + d[1] * t - p[1]) < 5;
  }));
  for (const F of floors) {
    for (const r of F.runs) line(r.sys, r.dn, r.pts.map((p) => [p[0], p[1], zRun(F, r)]), r.to ?? r.from ?? 'run');
    const z0 = F.level;
    // the drops to the taps, the trap arms, the floor drains
    for (const x of F.fixtures) {
      // the drop to the tap from the run that feeds it (at its end, or on the way past it), at that run's height
      const cold = runAt(F, ['cold'], x.supply);
      line('cold', cold?.dn ?? design.options.pipes.fixture, [[x.supply[0], x.supply[1], cold ? zRun(F, cold) : z0 + SUPPLY_Z], [x.supply[0], x.supply[1], z0 + TAP_Z]], 'tap');
      if (x.hotAt) {
        const hot = runAt(F, ['hot'], x.hotAt);
        line('hot', hot?.dn ?? design.options.pipes.hot, [[x.hotAt[0], x.hotAt[1], hot ? zRun(F, hot) : z0 + SUPPLY_Z], [x.hotAt[0], x.hotAt[1], z0 + TAP_Z]], 'tap');
      }
      if (!x.drain) {
        // the trap arm down to the run it joins: under the slab, or into the ground floor's buried pipes
        const fx = fixture(x), r = runAt(F, [fx.sys], x.outlet);
        line(fx.sys, fx.dn, [[x.outlet[0], x.outlet[1], z0], [x.outlet[0], x.outlet[1], r ? zRun(F, r) : z0 + DRAIN_Z]], 'trap');
      }
    }
    for (const d of F.drains || []) {
      if (d.kind === 'floor') {
        const r = runAt(F, ['waste'], d.at);
        line('waste', design.options.pipes.waste, [[d.at[0], d.at[1], z0], [d.at[0], d.at[1], r ? zRun(F, r) : z0 + DRAIN_Z]], 'drain');
      }
      else if (d.kind === 'balcony') line('rain', design.options.pipes.rain, [[d.at[0], d.at[1], z0], [d.at[0], d.at[1], z0 + BALCONY_Z]], 'drain');
    }
  }
  // the stacks of every shaft, under the ground floor to over the roof; the supply risers
  const O = design.options;
  const bottom = (G.level ?? 0) + BURIED_Z;
  for (const g of design.shafts) {
    line('soil', O.pipes.soil, [[g.stacks.soil[0], g.stacks.soil[1], bottom], [g.stacks.soil[0], g.stacks.soil[1], ventTop]], 'stack');
    line('waste', O.pipes.waste_stack, [[g.stacks.waste[0], g.stacks.waste[1], bottom], [g.stacks.waste[0], g.stacks.waste[1], ventTop]], 'stack');
    const lowSupply = Math.min(...floors.filter((F) => F.runs.some((r) => r.sys === 'cold' && !r.under && !r.roof)).map((F) => F.level + SUPPLY_Z), roofLevel + SUPPLY_Z);
    line('cold', O.pipes.riser, [[g.stacks.down[0], g.stacks.down[1], roofLevel + SUPPLY_Z], [g.stacks.down[0], g.stacks.down[1], lowSupply]], 'riser');
    const up = floors.some((F) => F.runs.some((r) => r.to === 'up' && Math.hypot(r.pts[r.pts.length - 1][0] - g.stacks.up[0], r.pts[r.pts.length - 1][1] - g.stacks.up[1]) < 5));
    if (up) line('cold', O.pipes.up, [[g.stacks.up[0], g.stacks.up[1], (G.level ?? 0) + SUPPLY_Z], [g.stacks.up[0], g.stacks.up[1], roofLevel + SUPPLY_Z]], 'riser');
  }
  // the rain downpipes: from under the ground floor to the roof, or to their balcony
  const top = floors[floors.length - 1];
  const seen = new Set();
  for (const F of floors) {
    for (const dp of F.downpipes || []) {
      const k = key(dp.at);
      if (seen.has(k)) continue;
      seen.add(k);
      const upto = dp.from === 'roof' ? top.level : Math.max(...floors.filter((f) => (f.downpipes || []).some((q) => key(q.at) === k)).map((f) => f.level)) + BALCONY_Z;
      line('rain', dp.dn ?? O.pipes.rain, [[dp.at[0], dp.at[1], bottom], [dp.at[0], dp.at[1], upto]], 'downpipe');
    }
  }
  return out;
}

/**
 * The network of routes: the lengths by system and size, and the fittings by node.
 * Returns {lengths: Map 'sys|dn' -> m, fittings: [{sys, kind: elbow90 | elbow45 | tee | cross | reducer | end, size, count}]}.
 */
export function pipeNetwork(routes) {
  // split a pipe where another of its system ends on it (a branch joining it)
  const segs = [];
  for (const r of routes) for (let i = 0; i + 1 < r.pts.length; i++) if (len3(sub3(r.pts[i + 1], r.pts[i])) > 1) segs.push({ sys: r.sys, dn: r.dn, a: r.pts[i], b: r.pts[i + 1] });
  const ends = routes.flatMap((r) => [{ sys: r.sys, p: r.pts[0] }, { sys: r.sys, p: r.pts[r.pts.length - 1] }]);
  const split = [];
  for (const s of segs) {
    const d = sub3(s.b, s.a), L = len3(d);
    const ts = [];
    for (const e of ends) {
      if (e.sys !== s.sys) continue;
      const t = dot3(sub3(e.p, s.a), d) / (L * L);
      if (t <= 1e-6 || t >= 1 - 1e-6) continue;
      const q = [s.a[0] + d[0] * t, s.a[1] + d[1] * t, s.a[2] + d[2] * t];
      if (len3(sub3(q, e.p)) < 5) ts.push(t);
    }
    const all = [0, ...[...new Set(ts.map((t) => Math.round(t * 1e6) / 1e6))].sort((x, y) => x - y), 1];
    for (let i = 0; i + 1 < all.length; i++) {
      const pa = [0, 1, 2].map((k) => s.a[k] + d[k] * all[i]), pb = [0, 1, 2].map((k) => s.a[k] + d[k] * all[i + 1]);
      if (len3(sub3(pb, pa)) > 1) split.push({ ...s, a: pa, b: pb });
    }
  }
  const lengths = new Map();
  const nodes = new Map();
  for (const s of split) {
    const k = `${s.sys}|${s.dn}`;
    lengths.set(k, (lengths.get(k) ?? 0) + len3(sub3(s.b, s.a)) / 1000);
    for (const [p, q] of [[s.a, s.b], [s.b, s.a]]) {
      const nk = `${s.sys}@${key(p)}`;
      const v = sub3(q, p), L = len3(v);
      if (!nodes.has(nk)) nodes.set(nk, { sys: s.sys, arms: [] });
      nodes.get(nk).arms.push({ dir: [v[0] / L, v[1] / L, v[2] / L], dn: s.dn });
    }
  }
  const tally = new Map();
  const count = (sys, kind, size) => {
    const k = `${sys}|${kind}|${size}`;
    tally.set(k, (tally.get(k) ?? 0) + 1);
  };
  for (const n of nodes.values()) {
    // arms in the same direction (a pipe drawn twice) are one
    const arms = n.arms.filter((a, i) => !n.arms.slice(0, i).some((b) => dot3(a.dir, b.dir) > 0.9999));
    const dns = arms.map((a) => a.dn), big = Math.max(...dns), small = Math.min(...dns);
    const size = big === small ? `D${big}` : `D${big}/${small}`;
    if (arms.length === 1) count(n.sys, 'end', `D${big}`);
    else if (arms.length === 2) {
      const turn = 180 - (Math.acos(Math.max(-1, Math.min(1, dot3(arms[0].dir, arms[1].dir)))) * 180) / Math.PI;
      if (turn > 5) count(n.sys, turn >= 67.5 ? 'elbow90' : 'elbow45', `D${big}`);
      if (big !== small) count(n.sys, 'reducer', size);
    } else if (arms.length === 3) count(n.sys, 'tee', size);
    else count(n.sys, 'cross', size);
  }
  const fittings = [...tally.entries()].map(([k, c]) => {
    const [sys, kind, size] = k.split('|');
    return { sys, kind, size, count: c };
  });
  return { lengths, fittings, nodes: nodes.size };
}
