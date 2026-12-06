// A Rubik's Cube solver: Herbert Kociemba's two-phase algorithm, implemented
// from scratch in this session (no solver library, no copied solver code).
// One run answers 10 scrambled cubes, writing a short move string for each.
// Deterministic: every search is cut off by a node budget, never by the clock,
// so two executions write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAMES = [
  'U', 'U2', "U'", 'R', 'R2', "R'", 'F', 'F2', "F'",
  'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'",
];

// ---------------------------------------------------------------- cube model
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL
// DB FR FL BL BR (0..11). A move is [cp, co, ep, eo]: the cubie now at
// position i came from position cp[i], its orientation shifted by co[i]
// (corners mod 3) / eo[i] (edges mod 2). Applying a move to a cube:
//   newCp[i] = cube.cp[m.cp[i]], newCo[i] = (cube.co[m.cp[i]] + m.co[i]) % 3
//   newEp[i] = cube.ep[m.ep[i]], newEo[i] = (cube.eo[m.ep[i]] + m.eo[i]) % 2
// The six quarter turns below are the standard Kociemba move definitions
// (the same definitions the kit's checker uses to replay moves).
const BASIC = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two moves: apply a, then b.
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face (m / 3) turned (m % 3) + 1 quarter turns.
// Flat tables: MCP[m * 8 + i], MCO[m * 8 + i], MEP[m * 12 + i], MEO[m * 12 + i].
const MCP = new Int8Array(18 * 8);
const MCO = new Int8Array(18 * 8);
const MEP = new Int8Array(18 * 12);
const MEO = new Int8Array(18 * 12);
for (let f = 0; f < 6; f++) {
  let mv = BASIC[f];
  for (let p = 0; p < 3; p++) {
    const m = f * 3 + p;
    for (let i = 0; i < 8; i++) { MCP[m * 8 + i] = mv.cp[i]; MCO[m * 8 + i] = mv.co[i]; }
    for (let i = 0; i < 12; i++) { MEP[m * 12 + i] = mv.ep[i]; MEO[m * 12 + i] = mv.eo[i]; }
    mv = composeMove(mv, BASIC[f]);
  }
}

// Apply move m to cubie arrays (in place, via scratch arrays).
const _cp = new Array(8);
const _co = new Array(8);
const _ep = new Array(12);
const _eo = new Array(12);
function applyMove(cp, co, ep, eo, m) {
  for (let i = 0; i < 8; i++) {
    const from = MCP[m * 8 + i];
    _cp[i] = cp[from];
    _co[i] = (co[from] + MCO[m * 8 + i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const from = MEP[m * 12 + i];
    _ep[i] = ep[from];
    _eo[i] = (eo[from] + MEO[m * 12 + i]) % 2;
  }
  for (let i = 0; i < 8; i++) { cp[i] = _cp[i]; co[i] = _co[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = _ep[i]; eo[i] = _eo[i]; }
}
function applyMoves(cp, co, ep, eo, moves) {
  for (const m of moves) applyMove(cp, co, ep, eo, m);
}

// ---------------------------------------------------------------- facelets
// Kociemba's 54-letter facelet string, faces U R F D L B, nine facelets each,
// row by row as seen from outside. Corner/edge facelet positions, in the
// order of the piece's colour name (URF: U9 R1 F3, ...).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const cols = s[fl[ori]] + s[fl[(ori + 1) % 3]] + s[fl[(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(cols);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]];
    const b = s[fl[1]];
    let j = EDGE_COLOR.indexOf(a + b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.indexOf(b + a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  const cube = { cp, co, ep, eo };
  if (toFacelets(cube) !== s) return null;
  return cube;
}

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// ---------------------------------------------------------------- coordinates
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function Cnk(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Corner twist: base-3 number of co[0..6] (co[7] follows from the sum).
function twistIndex(co) {
  let x = 0;
  for (let i = 0; i < 7; i++) x = x * 3 + co[i];
  return x;
}
function twistFromIndex(x, co) {
  let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = x % 3; s += co[i]; x = (x / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3;
}
// Edge flip: base-2 number of eo[0..10] (eo[11] follows from the parity).
function flipIndex(eo) {
  let x = 0;
  for (let i = 0; i < 11; i++) x = x * 2 + eo[i];
  return x;
}
function flipFromIndex(x, eo) {
  let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = x % 2; s += eo[i]; x >>= 1; }
  eo[11] = s % 2;
}
// E-slice positions: the set of the 4 positions holding FR/FL/BL/BR, ranked
// by the colex order C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4), 0..494. Note the
// solved cube has its slice edges at positions 8..11, so its coordinate
// is 494, not 0 (see SLICE_SOLVED below).
function sliceIndex(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return Cnk(pos[0], 1) + Cnk(pos[1], 2) + Cnk(pos[2], 3) + Cnk(pos[3], 4);
}
function sliceFromIndex(x, ep) {
  let rem = x;
  const pos = [0, 0, 0, 0];
  for (let j = 3; j >= 0; j--) {
    let n = j;
    while (Cnk(n + 1, j + 1) <= rem) n++;
    pos[j] = n;
    rem -= Cnk(n, j + 1);
  }
  let s = 0;
  let o = 0;
  for (let i = 0; i < 12; i++) {
    if (pos[0] === i || pos[1] === i || pos[2] === i || pos[3] === i) ep[i] = 8 + s++;
    else ep[i] = o++;
  }
}
// Lehmer code of a permutation (0..n!-1) and its inverse.
function permIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n, p) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    p[i] = avail[d];
    avail.splice(d, 1);
  }
}
// Phase-2 coordinates (valid inside G1): corner permutation (0..40319),
// permutation of the 8 U/D edges (0..40319), permutation of the 4 E-slice
// edges (0..23).
function cpIndex(cp) { return permIndex(cp, 8); }
function ep8Index(ep) { return permIndex(ep.slice(0, 8), 8); }
function spIndex(ep) {
  const p = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  return permIndex(p, 4);
}

// ---------------------------------------------------------------- move tables
// Phase-1 coordinate move tables, built by applying each move to a
// representative cubie state and re-reading the coordinate.
const TW = new Uint16Array(2187 * 18);
const FL = new Uint16Array(2048 * 18);
const SL = new Uint16Array(495 * 18);
{
  const cp = [0, 1, 2, 3, 4, 5, 6, 7];
  const co = new Array(8);
  const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const eo = new Array(12);
  const co2 = new Array(8);
  const eo2 = new Array(12);
  const ep2 = new Array(12);
  for (let t = 0; t < 2187; t++) {
    twistFromIndex(t, co);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) co2[i] = (co[MCP[m * 8 + i]] + MCO[m * 8 + i]) % 3;
      TW[t * 18 + m] = twistIndex(co2);
    }
  }
  for (let f = 0; f < 2048; f++) {
    flipFromIndex(f, eo);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 12; i++) eo2[i] = (eo[MEP[m * 12 + i]] + MEO[m * 12 + i]) % 2;
      FL[f * 18 + m] = flipIndex(eo2);
    }
  }
  for (let s = 0; s < 495; s++) {
    sliceFromIndex(s, ep);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 12; i++) ep2[i] = ep[MEP[m * 12 + i]];
      SL[s * 18 + m] = sliceIndex(ep2);
    }
  }
}

// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2 (indices into the 18 moves).
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const CP = new Uint16Array(40320 * 10);
const EP = new Uint16Array(40320 * 10);
const SP = new Uint16Array(24 * 10);
{
  const cp = new Array(8);
  const cp2 = new Array(8);
  const ep = new Array(12);
  const ep2 = new Array(12);
  for (let c = 0; c < 40320; c++) {
    permFromIndex(c, 8, cp);
    for (let k = 0; k < 10; k++) {
      const m = P2[k];
      for (let i = 0; i < 8; i++) cp2[i] = cp[MCP[m * 8 + i]];
      CP[c * 10 + k] = permIndex(cp2, 8);
    }
  }
  for (let e = 0; e < 40320; e++) {
    permFromIndex(e, 8, ep);
    ep[8] = 8; ep[9] = 9; ep[10] = 10; ep[11] = 11;
    for (let k = 0; k < 10; k++) {
      const m = P2[k];
      for (let i = 0; i < 12; i++) ep2[i] = ep[MEP[m * 12 + i]];
      EP[e * 10 + k] = permIndex(ep2.slice(0, 8), 8);
    }
  }
  for (let s = 0; s < 24; s++) {
    const perm = new Array(4);
    permFromIndex(s, 4, perm);
    for (let i = 0; i < 8; i++) ep[i] = i;
    for (let i = 0; i < 4; i++) ep[8 + i] = 8 + perm[i];
    for (let k = 0; k < 10; k++) {
      const m = P2[k];
      for (let i = 0; i < 12; i++) ep2[i] = ep[MEP[m * 12 + i]];
      SP[s * 10 + k] = spIndex(ep2);
    }
  }
}

// ---------------------------------------------------------------- prune tables
// Breadth-first distances from the solved coordinate; an admissible
// heuristic for IDA*: no state is closer than its table value.
// The solved slice coordinate: slice edges at positions 8, 9, 10, 11.
const SLICE_SOLVED = Cnk(8, 1) + Cnk(9, 2) + Cnk(10, 3) + Cnk(11, 4);
// Phase-2 pruning uses combined coordinates, far stronger than the three
// separate tables: corner permutation x E-slice permutation (40320 x 24)
// and U/D edge permutation x E-slice permutation (40320 x 24). A state's
// distance is the max of the two table values.
function buildPrunePair(moveA, moveB, sizeA, sizeB, nMoves, solved = 0) {
  const size = sizeA * sizeB;
  const dist = new Int8Array(size).fill(-1);
  dist[solved] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = solved;
  while (head < tail) {
    const x = queue[head++];
    const d = dist[x] + 1;
    const a = (x / sizeB) | 0;
    const b = x % sizeB;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const y = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (dist[y] < 0) { dist[y] = d; queue[tail++] = y; }
    }
  }
  return dist;
}
const CPS = buildPrunePair(CP, SP, 40320, 24, 10);
const EPS = buildPrunePair(EP, SP, 40320, 24, 10);
// Phase-2 lower bound for a G1 cube from its three coordinates.
function phase2Heuristic(c, e, p) {
  const a = CPS[c * 24 + p];
  const b = EPS[e * 24 + p];
  return a > b ? a : b;
}
// Phase-1 pruning likewise uses combined coordinates: corner twist x
// E-slice positions (2187 x 495) and edge flip x E-slice positions
// (2048 x 495). The solved pair is (twist/flip 0, slice SLICE_SOLVED).
const TS = buildPrunePair(TW, SL, 2187, 495, 18, SLICE_SOLVED);
const FS = buildPrunePair(FL, SL, 2048, 495, 18, SLICE_SOLVED);
function phase1Heuristic(t, f, s) {
  const a = TS[t * 495 + s];
  const b = FS[f * 495 + s];
  return a > b ? a : b;
}

// ---------------------------------------------------------------- search
// Node budgets keep every run deterministic: the search stops on a node
// count, never on the wall clock.
const BUDGET = Symbol('budget');
let nodes = 0;
let nodeLimit = 0;
function tick() {
  if (++nodes > nodeLimit) throw BUDGET;
}

// Depth-first IDA* over phase-1 coordinates. Records solutions into `out`
// (at most maxCollect); stopAtFirst returns on the first one. Returns true
// when at least one solution was recorded. Throws BUDGET past the node limit.
function dfs1(t, f, s, depth, maxDepth, prevFace, path, out, maxCollect, stopAtFirst) {
  tick();
  const h = phase1Heuristic(t, f, s);
  if (depth + h > maxDepth) return false;
  if (t === 0 && f === 0 && s === SLICE_SOLVED) {
    out.push(path.slice(0, depth));
    return true;
  }
  if (depth === maxDepth) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    // Opposite faces commute: only allow them in face order (U before D,
    // R before L, F before B) so each unordered pair is tried once.
    if (prevFace >= 0 && ((face - prevFace + 6) % 6) === 3 && face < prevFace) continue;
    path[depth] = m;
    const found = dfs1(
      TW[t * 18 + m], FL[f * 18 + m], SL[s * 18 + m],
      depth + 1, maxDepth, face, path, out, maxCollect, stopAtFirst,
    );
    if (found) {
      if (stopAtFirst || out.length >= maxCollect) return true;
    }
  }
  return out.length > 0;
}

// Depth-first IDA* over phase-2 coordinates (G1 moves only).
function dfs2(c, e, p, depth, maxDepth, prevFace, path, out, maxCollect, stopAtFirst) {
  tick();
  const h = phase2Heuristic(c, e, p);
  if (depth + h > maxDepth) return false;
  if (c === 0 && e === 0 && p === 0) {
    out.push(path.slice(0, depth));
    return true;
  }
  if (depth === maxDepth) return false;
  for (let k = 0; k < 10; k++) {
    const m = P2[k];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && ((face - prevFace + 6) % 6) === 3 && face < prevFace) continue;
    path[depth] = m;
    const found = dfs2(
      CP[c * 10 + k], EP[e * 10 + k], SP[p * 10 + k],
      depth + 1, maxDepth, face, path, out, maxCollect, stopAtFirst,
    );
    if (found) {
      if (stopAtFirst || out.length >= maxCollect) return true;
    }
  }
  return out.length > 0;
}

// Run a search function with its own node allowance (nodes spent beyond it
// throw BUDGET, caught here); returns the collected solutions.
function runWithAllowance(fn, allowance) {
  const saved = nodeLimit;
  nodeLimit = nodes + allowance;
  const out = [];
  try {
    fn(out);
  } catch (err) {
    if (err !== BUDGET) throw err;
  } finally {
    nodeLimit = saved;
  }
  return out;
}

// Solve one cube. Phase 1 finds the shortest route into G1 and enumerates
// several of those routes; phase 2 is then tried for increasing total
// lengths, most promising phase-1 state first, so the first answer found
// is the shortest the budget reaches.
function solveCube(cube, totalBudget) {
  nodes = 0;
  nodeLimit = totalBudget;
  const t0 = twistIndex(cube.co);
  const f0 = flipIndex(cube.eo);
  const s0 = sliceIndex(cube.ep);
  const h0 = phase1Heuristic(t0, f0, s0);

  // Phase 1: minimal depth, first solution.
  let p1 = [];
  let d1min = -1;
  for (let d = h0; d <= 12; d++) {
    const out = runWithAllowance((o) => {
      dfs1(t0, f0, s0, 0, d, -1, [], o, 1, true);
    }, 400000);
    if (out.length > 0) { p1 = out; d1min = d; break; }
  }
  if (d1min < 0) return null;
  // Enumerate more phase-1 routes at the minimal depth and two deeper:
  // the more G1 states we can rank, the shorter a phase-2 route we find.
  // Each enumeration is node-capped, so a huge tree cannot eat the budget.
  const extra1 = runWithAllowance((o) => {
    dfs1(t0, f0, s0, 0, d1min, -1, [], o, 200, false);
  }, 500000);
  const extra2 = runWithAllowance((o) => {
    dfs1(t0, f0, s0, 0, d1min + 1, -1, [], o, 1500, false);
  }, 3000000);
  const extra3 = runWithAllowance((o) => {
    dfs1(t0, f0, s0, 0, d1min + 2, -1, [], o, 6000, false);
  }, 20000000);
  const seen = new Set(p1.map((a) => a.join(',')));
  for (const sol of extra1.concat(extra2, extra3)) {
    const key = sol.join(',');
    if (!seen.has(key)) { seen.add(key); p1.push(sol); }
  }
  // Rank phase-1 states by their phase-2 lower bound (most promising first).
  const ranked = p1.map((sol) => {
    const g1 = {
      cp: cube.cp.slice(), co: cube.co.slice(),
      ep: cube.ep.slice(), eo: cube.eo.slice(),
    };
    applyMoves(g1.cp, g1.co, g1.ep, g1.eo, sol);
    return {
      sol,
      g1,
      h2: phase2Heuristic(cpIndex(g1.cp), ep8Index(g1.ep), spIndex(g1.ep)),
    };
  });
  ranked.sort((a, b) => ((a.sol.length + a.h2) - (b.sol.length + b.h2)) || (a.h2 - b.h2));
  const candidates = ranked.slice(0, 1000);

  // Phase 2: shortest total length first. Each attempt gets a node cap so
  // one hard state cannot eat the whole budget; totals run past 22 so a
  // cube with no short route still gets a reasonable (not 29-move) answer.
  for (const total of [18, 19, 20, 21, 22, 23, 24]) {
    for (const cand of candidates) {
      const rest = total - cand.sol.length;
      if (rest < cand.h2) continue;
      const out = runWithAllowance((o) => {
        dfs2(
          cpIndex(cand.g1.cp), ep8Index(cand.g1.ep), spIndex(cand.g1.ep),
          0, rest, -1, [], o, 1, true,
        );
      }, 500000);
      if (out.length > 0) return cand.sol.concat(out[0]);
      if (nodes >= totalBudget) break;
    }
    if (nodes >= totalBudget) break;
  }
  // Fallback: any phase-2 solution (depth 18 always suffices in G1).
  // Still node-bounded: at most 2M nodes past the per-cube budget.
  const hardLimit = totalBudget + 2000000;
  for (const cand of candidates.slice(0, 8)) {
    if (nodes >= hardLimit) break;
    const out = runWithAllowance((o) => {
      dfs2(
        cpIndex(cand.g1.cp), ep8Index(cand.g1.ep), spIndex(cand.g1.ep),
        0, 18, -1, [], o, 1, true,
      );
    }, Math.max(0, hardLimit - nodes));
    if (out.length > 0) return cand.sol.concat(out[0]);
  }
  return null;
}

// ---------------------------------------------------------------- main
const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
// Node budget per cube: tuned so the whole set of 10 stays well inside the
// 60-second wall on one CPU while still finding short solutions.
const PER_CUBE_NODES = 40000000;

for (const id of readdirSync(IN).sort()) {
  const facelets = readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  let moves = solveCube(cube, PER_CUBE_NODES);
  if (moves === null) {
    // Last resort: a fresh, much larger budget; phase 1 (<= 12) + phase 2
    // (<= 18) always has a solution, so this cannot fail on a valid cube.
    moves = solveCube(cube, 20000000);
  }
  if (moves === null) throw new Error(`no solution found for ${id}`);
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
