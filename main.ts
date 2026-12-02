// A 3x3 Rubik's Cube solver for rubiks-cube-solver-01-run-20261129.
//
// Herbert Kociemba's two-phase algorithm, implemented from the algorithm's
// description (kociemba.org, min2phase's Algorithm.md, and the Chinese
// write-ups of it): phase 1 drives the cube into the G1 subgroup with IDA*
// over the twist / flip / UD-slice coordinates, phase 2 finishes inside G1
// with IDA* over the corner / edge / slice permutation coordinates. Every
// lookup table is built at startup by reverse breadth-first search from the
// solved state; nothing is copied in from any existing solver.
//
// Deterministic by construction: the search is bounded by fixed probe
// counts, never by the wall clock, and uses no randomness.
//
// Run: node main.ts  (Node 22.18+, erasable TypeScript syntax only)
//   Reads /input/<id>/cube.txt, writes /output/<id>/solution.txt.
//   MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR stand in for the mounts,
//   exactly as the kit's starter does.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// The cube, as the competition defines it (kit program/generator/subject/
// cube.mjs: the facelet string, the 18 moves, the cubie model). This section
// is the puzzle's definition; everything below it is the solver.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB,
// DR, DF, DL, DB, FR, FL, BL, BR.
// Facelet indices, computed from (face, number) so the table cannot be
// mistranscribed: index = 9 * FACES.indexOf(face) + n - 1.
const fi = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [fi('U', 9), fi('R', 1), fi('F', 3)], [fi('U', 7), fi('F', 1), fi('L', 3)],
  [fi('U', 1), fi('L', 1), fi('B', 3)], [fi('U', 3), fi('B', 1), fi('R', 3)],
  [fi('D', 3), fi('F', 9), fi('R', 7)], [fi('D', 1), fi('L', 9), fi('F', 7)],
  [fi('D', 7), fi('B', 9), fi('L', 7)], [fi('D', 9), fi('R', 9), fi('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [fi('U', 6), fi('R', 2)], [fi('U', 8), fi('F', 2)], [fi('U', 4), fi('L', 2)], [fi('U', 2), fi('B', 2)],
  [fi('D', 6), fi('R', 8)], [fi('D', 2), fi('F', 8)], [fi('D', 4), fi('L', 8)], [fi('D', 8), fi('B', 8)],
  [fi('F', 6), fi('R', 4)], [fi('F', 4), fi('L', 6)], [fi('B', 6), fi('L', 4)], [fi('B', 4), fi('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six face turns (U R F D L B) as cubie permutations and orientation
// changes. Move m: face = m / 3 | 0, power = m % 3 (0 quarter, 1 half,
// 2 counter-quarter); applying the face turn power + 1 times.
const BASIC: { cp: number[]; co: number[]; ep: number[]; eo: number[] }[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

function solvedCubie(): Cubie {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

/** Apply one BASIC face turn to the cubie arrays, in place. */
function faceTurn(c: Cubie, f: number): void {
  const b = BASIC[f];
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let to = 0; to < 8; to++) {
    ncp[to] = c.cp[b.cp[to]];
    nco[to] = (c.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    nep[to] = c.ep[b.ep[to]];
    neo[to] = (c.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

/** Apply move m (0..17) to the cubie, in place. */
function applyMove(c: Cubie, m: number): void {
  const f = (m / 3) | 0;
  const reps = (m % 3) + 1;
  for (let k = 0; k < reps; k++) faceTurn(c, f);
}

function applyMoves(c: Cubie, moves: number[]): void {
  for (const m of moves) applyMove(c, m);
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

/** The facelet string of a cubie cube. */
function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

/** The cubie cube a facelet string names, or null when it names none. */
function fromFacelets(s: string): Cubie | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

/** The inverse cube: the cube that undoes this one. */
function inverseCubie(c: Cubie): Cubie {
  const inv = solvedCubie();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

/** Invert a move list: reverse order, each move inverted (quarter <-> counter, half stays). */
function invertMoves(moves: number[]): number[] {
  const out = new Array<number>(moves.length);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[moves.length - 1 - i];
    out[i] = (m / 3 | 0) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Six-direction search (stage 2): relabel the cube's faces by a whole-cube
// rotation so a different axis (RL or FB) becomes the UD axis, solve with
// the same UD tables (zero new tables), and map the moves back through the
// inverse face map. The relabelling is a group automorphism --
// conj(apply(c, m)) == apply(conj(c), sigma(m)) -- verified in
// exp-six/conj.mjs against this file's own move code, and every mapped
// solution in the ceiling experiment was re-validated with the kit checker.
// ---------------------------------------------------------------------------

// Facelet (face, r, c) as 3D coords (x = R+, y = U+, z = F+); (r, c) is the
// row/col seen from outside the face, "up" = U for side faces, row 0 = B
// side for U, row 0 = F side for D. A sticker is (position, face normal):
// corner stickers share one position, so the normal disambiguates.
function conjCoords(face: string, r: number, c: number): number[] {
  switch (face) {
    case 'U': return [c - 1, 1, r - 1];
    case 'R': return [1, 1 - r, 1 - c];
    case 'F': return [c - 1, 1 - r, 1];
    case 'D': return [c - 1, -1, 1 - r];
    case 'L': return [-1, 1 - r, c - 1];
    default: return [1 - c, 1 - r, -1]; // B
  }
}
const CONJ_NORMAL: Record<string, number[]> = { U: [0, 1, 0], R: [1, 0, 0], F: [0, 0, 1], D: [0, -1, 0], L: [-1, 0, 0], B: [0, 0, -1] };
function conjFaceFromNormal(n: number[]): string {
  if (n[1] === 1) return 'U';
  if (n[1] === -1) return 'D';
  if (n[0] === 1) return 'R';
  if (n[0] === -1) return 'L';
  if (n[2] === 1) return 'F';
  return 'B';
}
function conjIndexOf(face: string, x: number, y: number, z: number): number {
  let r = 0;
  let c = 0;
  switch (face) {
    case 'U': r = z + 1; c = x + 1; break;
    case 'R': r = 1 - y; c = 1 - z; break;
    case 'F': r = 1 - y; c = x + 1; break;
    case 'D': r = 1 - z; c = x + 1; break;
    case 'L': r = 1 - y; c = z + 1; break;
    default: r = 1 - y; c = 1 - x; break; // B
  }
  return 9 * FACES.indexOf(face) + r * 3 + c;
}
// rotZ: +90 deg about the F axis: (x,y,z) -> (-y,x,z); sends R -> U.
// rotXneg: -90 deg about the R axis: (x,y,z) -> (x,z,-y); sends F -> U.
const CONJ_ROT: Record<string, (p: number[]) => number[]> = {
  RL: ([x, y, z]) => [-y, x, z],
  FB: ([x, y, z]) => [x, z, -y],
};
// Face map old -> new for each rotation, from the normal vectors.
const CONJ_FACE_MAP: Record<string, Record<string, string>> = {
  RL: { U: 'L', R: 'U', F: 'F', D: 'R', L: 'D', B: 'B' },
  FB: { U: 'B', R: 'R', F: 'U', D: 'F', L: 'L', B: 'D' },
};
function conjRotationPerm(axis: string): number[] {
  const rot = CONJ_ROT[axis];
  const perm = new Array<number>(54);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const i = 9 * f + r * 3 + c;
        const p = conjCoords(FACES[f], r, c);
        const n = CONJ_NORMAL[FACES[f]];
        const np = rot(p);
        const nn = rot(n);
        perm[i] = conjIndexOf(conjFaceFromNormal(nn), np[0], np[1], np[2]);
      }
    }
  }
  return perm;
}
const CONJ_PERM: Record<string, number[]> = { RL: conjRotationPerm('RL'), FB: conjRotationPerm('FB') };
const CONJ_INV_FACE: Record<string, Record<string, string>> = { UD: { U: 'U', R: 'R', F: 'F', D: 'D', L: 'L', B: 'B' } };
for (const axis of ['RL', 'FB']) {
  const inv: Record<string, string> = {};
  for (const [k, v] of Object.entries(CONJ_FACE_MAP[axis])) inv[v] = k;
  CONJ_INV_FACE[axis] = inv;
}

/** Facelet string of the cube with faces relabelled by the rotation. */
function conjugateFacelets(s: string, axis: string): string {
  if (axis === 'UD') return s;
  const perm = CONJ_PERM[axis];
  const relabel = CONJ_FACE_MAP[axis];
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = relabel[s[i]];
  return out.join('');
}

/** Map a move list from the rotated frame back to the original frame:
 *  face through the inverse face map, power unchanged. */
function mapMovesBack(moves: number[], axis: string): number[] {
  if (axis === 'UD') return moves;
  const inv = CONJ_INV_FACE[axis];
  return moves.map((m) => FACES.indexOf(inv[FACES[(m / 3) | 0]]) * 3 + (m % 3));
}

// ---------------------------------------------------------------------------
// Coordinates. Each is a bijection between a piece of the cube state and a
// small integer, with the solved state at 0.
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const POW2 = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024];

// Binomial coefficients C[n][k] for n <= 12, k <= 4.
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push([1]);
  for (let k = 1; k <= 4; k++) {
    CNK[n][k] = k > n ? 0 : (CNK[n - 1][k - 1] ?? 0) + (CNK[n - 1][k] ?? 0);
  }
}

/** Lehmer code of a permutation of 0..n-1. */
function permToIndex(p: number[]): number {
  let idx = 0;
  for (let i = 0; i < p.length; i++) {
    let c = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[p.length - 1 - i];
  }
  return idx;
}

/** The permutation of 0..n-1 with the given Lehmer code. */
function indexToPerm(idx: number, n: number): number[] {
  const pool: number[] = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const p = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    p[i] = pool.splice(c, 1)[0];
  }
  return p;
}

/** Corner orientations as a base-3 number of the first 7 corners (0..2186). */
function coToTwist(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function twistToCo(t: number): number[] {
  const co = new Array<number>(8);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

/** Edge orientations as a binary number of the first 11 edges (0..2047). */
function eoToFlip(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f: number): number[] {
  const eo = new Array<number>(12);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    sum += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = sum % 2;
  return eo;
}

/**
 * UD-slice coordinate (0..494): which 4 of the 12 edge slots hold the
 * UD-slice edges (FR, FL, BL, BR). Encoded as the combinadic of the four
 * slot positions mirrored (11 - p), so the solved set {8,9,10,11} is 0.
 */
function positionsToSlice(pos: number[]): number {
  const q = [11 - pos[3], 11 - pos[2], 11 - pos[1], 11 - pos[0]];
  return CNK[q[0]][1] + CNK[q[1]][2] + CNK[q[2]][3] + CNK[q[3]][4];
}
function sliceToPositions(s: number): number[] {
  let q3 = 11;
  while (CNK[q3][4] > s) q3--;
  s -= CNK[q3][4];
  let q2 = q3 - 1;
  while (CNK[q2][3] > s) q2--;
  s -= CNK[q2][3];
  let q1 = q2 - 1;
  while (CNK[q1][2] > s) q1--;
  s -= CNK[q1][2];
  const q0 = s;
  return [11 - q3, 11 - q2, 11 - q1, 11 - q0];
}

/** The 4 slots holding UD-slice edges in a cubie cube, sorted. */
function slicePositionsOf(c: Cubie): number[] {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  return pos;
}

// ---------------------------------------------------------------------------
// Move tables, built at startup by decoding a coordinate, applying a move
// to the decoded pieces, and encoding again. twistMove[2187][18] etc.
// ---------------------------------------------------------------------------

function buildTwistMove(): Uint16Array {
  const t = new Uint16Array(2187 * 18);
  for (let v = 0; v < 2187; v++) {
    const co = twistToCo(v);
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0];
      const reps = (m % 3) + 1;
      let cur = co;
      for (let k = 0; k < reps; k++) {
        const nxt = new Array<number>(8);
        for (let to = 0; to < 8; to++) nxt[to] = (cur[b.cp[to]] + b.co[to]) % 3;
        cur = nxt;
      }
      t[v * 18 + m] = coToTwist(cur);
    }
  }
  return t;
}

function buildFlipMove(): Uint16Array {
  const t = new Uint16Array(2048 * 18);
  for (let v = 0; v < 2048; v++) {
    const eo = flipToEo(v);
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0];
      const reps = (m % 3) + 1;
      let cur = eo;
      for (let k = 0; k < reps; k++) {
        const nxt = new Array<number>(12);
        for (let to = 0; to < 12; to++) nxt[to] = (cur[b.ep[to]] + b.eo[to]) % 2;
        cur = nxt;
      }
      t[v * 18 + m] = eoToFlip(cur);
    }
  }
  return t;
}

function buildSliceMove(): Uint16Array {
  const t = new Uint16Array(495 * 18);
  for (let v = 0; v < 495; v++) {
    const pos = sliceToPositions(v);
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0];
      const reps = (m % 3) + 1;
      let cur = pos;
      for (let k = 0; k < reps; k++) {
        // Slot `to` holds a slice edge after the turn iff the edge that was
        // at b.ep[to] was a slice edge.
        const set = new Set<number>(cur);
        const nxt: number[] = [];
        for (let to = 0; to < 12; to++) if (set.has(b.ep[to])) nxt.push(to);
        cur = nxt;
      }
      t[v * 18 + m] = positionsToSlice(cur);
    }
  }
  return t;
}

// Phase-2 moves only: U, U2, U', D, D2, D', R2, F2, L2, B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

/**
 * The full gather arrays of move m (face turn applied power + 1 times):
 * after the move, the cubie now at slot `to` is the one that was at
 * ep[to] (edges) / cp[to] (corners). Restricted coordinates (the 8 U/D
 * edges, the 4 slice edges) must use the composed move, not the single
 * quarter turn: a half turn of R takes slice edges out of the slice and
 * back, so the intermediate state is not a slice state at all.
 */
function movePerms(m: number): { cp: number[]; ep: number[] } {
  const b = BASIC[(m / 3) | 0];
  const reps = (m % 3) + 1;
  let cp = [0, 1, 2, 3, 4, 5, 6, 7];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (let k = 0; k < reps; k++) {
    const ncp = new Array<number>(8);
    const nep = new Array<number>(12);
    for (let to = 0; to < 8; to++) ncp[to] = cp[b.cp[to]];
    for (let to = 0; to < 12; to++) nep[to] = ep[b.ep[to]];
    cp = ncp;
    ep = nep;
  }
  return { cp, ep };
}

function buildCpermMove2(): Uint16Array {
  const t = new Uint16Array(40320 * 10);
  const perms = P2_MOVES.map(movePerms);
  for (let v = 0; v < 40320; v++) {
    const cp = indexToPerm(v, 8);
    for (let j = 0; j < 10; j++) {
      const full = perms[j].cp;
      const nxt = new Array<number>(8);
      for (let to = 0; to < 8; to++) nxt[to] = cp[full[to]];
      t[v * 10 + j] = permToIndex(nxt);
    }
  }
  return t;
}

function buildEpermMove2(): Uint16Array {
  const t = new Uint16Array(40320 * 10);
  const perms = P2_MOVES.map(movePerms);
  for (let v = 0; v < 40320; v++) {
    const ep8 = indexToPerm(v, 8);
    for (let j = 0; j < 10; j++) {
      const full = perms[j].ep;
      const nxt = new Array<number>(8);
      for (let to = 0; to < 8; to++) nxt[to] = ep8[full[to]];
      t[v * 10 + j] = permToIndex(nxt);
    }
  }
  return t;
}

function buildSpermMove2(): Uint16Array {
  const t = new Uint16Array(24 * 10);
  const perms = P2_MOVES.map(movePerms);
  for (let v = 0; v < 24; v++) {
    const sp = indexToPerm(v, 4);
    for (let j = 0; j < 10; j++) {
      const full = perms[j].ep;
      const nxt = new Array<number>(4);
      for (let to = 0; to < 4; to++) nxt[to] = sp[full[8 + to] - 8];
      t[v * 10 + j] = permToIndex(nxt);
    }
  }
  return t;
}

// ---------------------------------------------------------------------------
// Pruning tables: reverse BFS from the solved state. Each entry is the
// shortest distance from that coordinate pair to (0, 0); 255 = unvisited.
// Phase 1 splits into two tables (EO-UD and CO-UD) and takes their max;
// phase 2 into (corner, slice) and (edge, slice) and takes their max.
// ---------------------------------------------------------------------------

function bfsPrune(size: number, moves: number, next: (state: number, m: number) => number): Uint8Array {
  const dist = new Uint8Array(size);
  dist.fill(255);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  dist[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (let m = 0; m < moves; m++) {
      const n = next(s, m);
      if (dist[n] === 255) {
        dist[n] = d;
        queue[tail++] = n;
      }
    }
  }
  return dist;
}

interface Tables {
  twistMove: Uint16Array;
  flipMove: Uint16Array;
  sliceMove: Uint16Array;
  cpermMove2: Uint16Array;
  epermMove2: Uint16Array;
  spermMove2: Uint16Array;
  flipSlicePrun: Uint8Array;
  twistSlicePrun: Uint8Array;
  cpermSlicePrun: Uint8Array;
  epermSlicePrun: Uint8Array;
  // Endgame table: exact phase-2 distances for every G1 state within
  // END_K steps of solved (meet-in-the-middle: the backward ball is built
  // once at startup, the forward search meets it). Open addressing over
  // Float64 keys (packed state + 1; 0 means empty) with Uint8 distances.
  endK: number;
  endKeys: Float64Array;
  endDist: Uint8Array;
  endMask: number;
  endStates: number;
}

const END_K = 7;

/** Pack a G1 state (cperm, eperm, sperm) into one number < 2^53. */
function packG1(c: number, e: number, s: number): number {
  return (c * 40320 + e) * 24 + s;
}
function unpackG1(k: number): [number, number, number] {
  const s = k % 24;
  const e = ((k / 24) | 0) % 40320;
  const c = ((k / (24 * 40320)) | 0);
  return [c, e, s];
}

/** Build the endgame table: BFS from solved over the 10 restricted moves
 *  to depth END_K, recording exact distances. */
function buildEndgame(t: Pick<Tables, 'cpermMove2' | 'epermMove2' | 'spermMove2'>): { keys: Float64Array; dist: Uint8Array; mask: number; states: number } {
  const seen = new Map<number, number>();
  seen.set(0, 0);
  let frontier = [0];
  for (let d = 1; d <= END_K; d++) {
    const next: number[] = [];
    for (const st of frontier) {
      const [c, e, s] = unpackG1(st);
      for (let j = 0; j < 10; j++) {
        const nc = t.cpermMove2[c * 10 + j];
        const ne = t.epermMove2[e * 10 + j];
        const ns = t.spermMove2[s * 10 + j];
        const k = packG1(nc, ne, ns);
        if (!seen.has(k)) { seen.set(k, d); next.push(k); }
      }
    }
    frontier = next;
  }
  let slots = 1;
  while (slots < seen.size * 2) slots *= 2;
  const keys = new Float64Array(slots);
  const dist = new Uint8Array(slots);
  const mask = slots - 1;
  for (const [k, d] of seen) {
    const h = Math.imul((k | 0) ^ ((k / 4294967296) | 0), 0x9e3779b1) >>> 0;
    let i = (h >>> 11) & mask;
    while (keys[i] !== 0) i = (i + 1) & mask;
    keys[i] = k + 1;
    dist[i] = d;
  }
  return { keys, dist, mask, states: seen.size };
}

/** Exact phase-2 distance when the state is within END_K of solved, else -1. */
function endgameDist(t: Tables, c: number, e: number, s: number): number {
  const k = packG1(c, e, s);
  const h = Math.imul((k | 0) ^ ((k / 4294967296) | 0), 0x9e3779b1) >>> 0;
  let i = (h >>> 11) & t.endMask;
  for (let n = 0; n < 64; n++) {
    const stored = t.endKeys[i];
    if (stored === 0) return -1;
    if (stored === k + 1) return t.endDist[i];
    i = (i + 1) & t.endMask;
  }
  return -1;
}

function buildTables(): Tables {
  const twistMove = buildTwistMove();
  const flipMove = buildFlipMove();
  const sliceMove = buildSliceMove();
  const cpermMove2 = buildCpermMove2();
  const epermMove2 = buildEpermMove2();
  const spermMove2 = buildSpermMove2();

  const flipSlicePrun = bfsPrune(2048 * 495, 18, (s, m) => {
    const flip = (s / 495) | 0;
    const slice = s % 495;
    return flipMove[flip * 18 + m] * 495 + sliceMove[slice * 18 + m];
  });
  const twistSlicePrun = bfsPrune(2187 * 495, 18, (s, m) => {
    const twist = (s / 495) | 0;
    const slice = s % 495;
    return twistMove[twist * 18 + m] * 495 + sliceMove[slice * 18 + m];
  });
  const cpermSlicePrun = bfsPrune(40320 * 24, 10, (s, m) => {
    const cperm = (s / 24) | 0;
    const sperm = s % 24;
    return cpermMove2[cperm * 10 + m] * 24 + spermMove2[sperm * 10 + m];
  });
  const epermSlicePrun = bfsPrune(40320 * 24, 10, (s, m) => {
    const eperm = (s / 24) | 0;
    const sperm = s % 24;
    return epermMove2[eperm * 10 + m] * 24 + spermMove2[sperm * 10 + m];
  });

  const end = buildEndgame({ cpermMove2, epermMove2, spermMove2 });

  return { twistMove, flipMove, sliceMove, cpermMove2, epermMove2, spermMove2, flipSlicePrun, twistSlicePrun, cpermSlicePrun, epermSlicePrun, endK: END_K, endKeys: end.keys, endDist: end.dist, endMask: end.mask, endStates: end.states };
}

// ---------------------------------------------------------------------------
// Search. Move pruning: never turn the same face twice in a row, and of two
// commuting opposite faces only one order is tried (the later face must
// have the larger face number), which drops duplicate sequences.
// ---------------------------------------------------------------------------

const FACE_OF = (m: number): number => (m / 3) | 0;
const AXIS_OF = (m: number): number => [0, 1, 2, 0, 1, 2][FACE_OF(m)];

/** True when move m may follow a move on face prevFace (prevFace -1: any). */
function moveAllowed(m: number, prevFace: number): boolean {
  const f = FACE_OF(m);
  if (f === prevFace) return false;
  if (prevFace >= 0 && AXIS_OF(m) === AXIS_OF(prevFace * 3) && f < prevFace) return false;
  return true;
}

interface SearchState {
  tables: Tables;
  probesUsed: number;
  probesMax: number;
  nodes1: number;
  nodesMax: number;
  aborted: boolean;
  best: number[] | null;
  bestLen: number;
  s: CubeStats | null;
  /** Phase-2 memo for this cube: packed G1 state -> exact tail path when
   *  known, or -(max limit proven impossible) when only a failure is
   *  known. Shared across all attempts of one cube. */
  memo: Map<number, number[] | number>;
}

/** Per-cube counters, written as one JSON line to stderr when
 *  MAKEFUN_STATS is set. Never enabled in a graded run: the counters
 *  cannot change the solution, and the default run writes nothing. */
interface CubeStats {
  id: string;
  fallbackLen: number;
  finalLen: number;
  nodes1: number;
  probes: number;
  p2Calls: number;
  tailSum: number;
  tailN: number;
  ttHit: number;
  ttMiss: number;
  epPushed: number;
  epPopped: number;
  memoHit: number;
  memoMiss: number;
  dirBest: number[];
}

function newCubeStats(id: string): CubeStats {
  return { id, fallbackLen: 0, finalLen: 0, nodes1: 0, probes: 0, p2Calls: 0, tailSum: 0, tailN: 0, ttHit: 0, ttMiss: 0, epPushed: 0, epPopped: 0, memoHit: 0, memoMiss: 0, dirBest: [] };
}

function h1Of(t: Tables, twist: number, flip: number, slice: number): number {
  const a = t.flipSlicePrun[flip * 495 + slice];
  const b = t.twistSlicePrun[twist * 495 + slice];
  return a > b ? a : b;
}

function h2Of(t: Tables, cperm: number, eperm: number, sperm: number): number {
  const a = t.cpermSlicePrun[cperm * 24 + sperm];
  const b = t.epermSlicePrun[eperm * 24 + sperm];
  return a > b ? a : b;
}

/** Exact phase-2 distance when the endgame table knows it, else the
 *  split-table lower bound. */
function h2exact(t: Tables, cperm: number, eperm: number, sperm: number): number {
  const d = endgameDist(t, cperm, eperm, sperm);
  return d >= 0 ? d : h2Of(t, cperm, eperm, sperm);
}

/**
 * Phase 2 IDA*: shortest completion of a G1 state within `limit` moves,
 * or null. Depth-first, deepening from the heuristic to the limit.
 */
function searchPhase2(st: SearchState, cperm: number, eperm: number, sperm: number, limit: number): number[] | null {
  const t = st.tables;
  const path: number[] = [];
  const dfs = (c: number, e: number, s: number, g: number, lim: number, prevFace: number): boolean => {
    if (c === 0 && e === 0 && s === 0) return true;
    if (g === lim) return false;
    const h = h2exact(t, c, e, s);
    if (g + h > lim) return false;
    for (let j = 0; j < 10; j++) {
      const m = P2_MOVES[j];
      if (!moveAllowed(m, prevFace)) continue;
      const nc = t.cpermMove2[c * 10 + j];
      const ne = t.epermMove2[e * 10 + j];
      const ns = t.spermMove2[s * 10 + j];
      if (g + 1 + h2exact(t, nc, ne, ns) > lim) continue;
      path.push(m);
      if (dfs(nc, ne, ns, g + 1, lim, FACE_OF(m))) return true;
      path.pop();
    }
    return false;
  };
  for (let lim = h2exact(t, cperm, eperm, sperm); lim <= limit; lim++) {
    path.length = 0;
    if (dfs(cperm, eperm, sperm, 0, lim, -1)) return path.slice();
  }
  return null;
}

/**
 * Exact phase-2 tail for a G1 state within `limit` moves, or null.
 * Memoised: an exact tail path, once found, is reused for every later
 * endpoint that reaches the same G1 state; a failure records the largest
 * limit proven impossible, so a later call with a smaller limit is skipped.
 */
function phase2Exact(st: SearchState, cperm: number, eperm: number, sperm: number, limit: number): number[] | null {
  const key = packG1(cperm, eperm, sperm);
  const known = st.memo.get(key);
  if (known !== undefined) {
    if (st.s !== null) st.s.memoHit++;
    if (Array.isArray(known)) return known.length <= limit ? known.slice() : null;
    if (-known >= limit) return null;
  } else if (st.s !== null) st.s.memoMiss++;
  if (h2exact(st.tables, cperm, eperm, sperm) > limit) {
    const prev = st.memo.get(key);
    st.memo.set(key, prev === undefined || Array.isArray(prev) ? -limit : Math.min(prev, -limit));
    return null;
  }
  const tail = searchPhase2(st, cperm, eperm, sperm, limit);
  if (tail !== null) st.memo.set(key, tail);
  else {
    const prev = st.memo.get(key);
    st.memo.set(key, prev === undefined || Array.isArray(prev) ? -limit : Math.min(prev, -limit));
  }
  return tail;
}

/**
 * One attempt: the best total solution of length at most `maxDepth`,
 * searching phase 1 by increasing depth and probing phase 2 at every G1
 * state reached, until the probe budget runs out. Returns null when no
 * solution within the budget.
 */
function searchMaxDepth(st: SearchState, cube: Cubie, maxDepth: number, bestLenIn: number): number[] | null {
  const t = st.tables;
  const twist0 = coToTwist(cube.co);
  const flip0 = eoToFlip(cube.eo);
  const slice0 = positionsToSlice(slicePositionsOf(cube));
  const path: number[] = [];
  let best: number[] | null = null;
  let bestLen = bestLenIn;
  st.nodes1 = 0;
  st.probesUsed = 0;
  st.aborted = false;

  const probe = (g1len: number): void => {
    if (st.aborted) return;
    const mid = cloneCubie(cube);
    applyMoves(mid, path);
    const cperm = permToIndex(mid.cp);
    const eperm = permToIndex(mid.ep.slice(0, 8));
    const sperm = permToIndex(mid.ep.slice(8, 12).map((x) => x - 8));
    const cap = Math.min(maxDepth, bestLen - 1) - g1len;
    if (cap < 0) return;
    if (h2exact(t, cperm, eperm, sperm) > cap) return;
    if (st.probesUsed >= st.probesMax) { st.aborted = true; return; }
    st.probesUsed++;
    if (st.s !== null) st.s.probes++;
    const tail = phase2Exact(st, cperm, eperm, sperm, cap);
    if (st.s !== null) st.s.p2Calls++;
    if (tail !== null) {
      if (st.s !== null) { st.s.tailSum += tail.length; st.s.tailN++; }
      const total = path.concat(tail);
      if (total.length < bestLen) {
        bestLen = total.length;
        best = total;
      }
    }
  };

  const dfs1 = (twist: number, flip: number, slice: number, g: number, d1: number, prevFace: number): void => {
    if (st.aborted) return;
    if (++st.nodes1 > st.nodesMax) { st.aborted = true; return; }
    if (twist === 0 && flip === 0 && slice === 0) {
      probe(g);
      return;
    }
    if (g === d1) return;
    for (let m = 0; m < 18; m++) {
      if (!moveAllowed(m, prevFace)) continue;
      const nt = t.twistMove[twist * 18 + m];
      const nf = t.flipMove[flip * 18 + m];
      const ns = t.sliceMove[slice * 18 + m];
      if (g + 1 + h1Of(t, nt, nf, ns) > d1) continue;
      path.push(m);
      dfs1(nt, nf, ns, g + 1, d1, FACE_OF(m));
      path.pop();
      if (st.aborted) return;
    }
  };

  const h1 = h1Of(t, twist0, flip0, slice0);
  for (let d1 = h1; d1 <= 12 && !st.aborted; d1++) {
    if (d1 > maxDepth) break;
    path.length = 0;
    dfs1(twist0, flip0, slice0, 0, d1, -1);
  }
  if (st.s !== null) st.s.nodes1 += st.nodes1;
  return best;
}

/** Stage-1 node budget per try (per searchMaxDepth call) in the six-direction
 *  solver. Six tries (3 axes x cube/inverse) share the time the old two
 *  tries had: the ceiling experiment ran each axis at the full 4M cap and
 *  gained a full step (17.62 vs 18.62 on S50), so the split budget is what
 *  buys that gain back inside the 60 s wall. Default 700k/try (~4.2M worst
 *  case per cube, about the old actual spend). Fixed at 700k here;
 *  the experiment copy keeps an env override for A/B tests. */
const PER_TRY_CAP = 700000;

/** A solution this short is good enough: stop spending budget on the cube.
 *  (par is unknowable to the entry, so this fixed target stands in for it.) */
const STOP_LEN = 16;

/**
 * Solve one cube: the v1 legacy pass over the phase-1 space per try, now
 * in six directions (UD / RL / FB axes, each the cube then its inverse),
 * at cap 22, with the endgame table and a per-try phase-2 memo. The pass
 * tightens itself: every probe runs phase 2 with limit best-so-far minus
 * one, so shorter solutions keep coming without re-enumerating phase 1.
 * Falls back to longer caps only when no solution exists at all. Stops
 * spending on the cube once the solution is at most STOP_LEN.
 */
function solveCube(tables: Tables, cube: Cubie, probesPerDepth: number, s: CubeStats | null = null): number[] {
  const st: SearchState = { tables, probesUsed: 0, probesMax: probesPerDepth, nodes1: 0, nodesMax: PER_TRY_CAP, aborted: false, best: null, bestLen: 23, s, memo: new Map() };
  // Six tries: three axes, cube then inverse per axis is NOT the order --
  // diversity first (UD, RL, FB, then the three inverses) so the STOP_LEN
  // early exit can fire as soon as any axis finds a short solution.
  // The phase-2 memo is per-frame: a fresh map per try, because the same
  // packed G1 key names a different physical state under a different
  // relabelling, and a tail path is written in that frame's move names.
  const axisCube = (axis: string): Cubie => {
    const c = fromFacelets(conjugateFacelets(toFacelets(cube), axis));
    if (c === null) throw new Error('conjugation failed');
    return c;
  };
  const tries: { cube: Cubie; mapBack: (m: number[]) => number[] }[] = [];
  for (const axis of ['UD', 'RL', 'FB']) {
    const ac = axisCube(axis);
    tries.push({ cube: ac, mapBack: (m) => mapMovesBack(m, axis) });
  }
  for (const axis of ['UD', 'RL', 'FB']) {
    const ac = axisCube(axis);
    const inv = inverseCubie(ac);
    tries.push({ cube: inv, mapBack: (m) => mapMovesBack(invertMoves(m), axis) });
  }
  let best: number[] | null = null;
  let bestLen = 23;
  const consider = (found: number[] | null, ti: number): void => {
    if (found === null) return;
    if (s !== null && s.fallbackLen === 0) s.fallbackLen = found.length;
    const sol = tries[ti].mapBack(found);
    if (sol.length < bestLen) {
      bestLen = sol.length;
      best = sol;
    }
    if (s !== null && (s.dirBest[ti] === undefined || found.length < s.dirBest[ti])) s.dirBest[ti] = found.length;
  };
  // Core solver: the v1 legacy pass (probe every G1 endpoint in DFS order
  // with exact phase 2), now with the endgame table (h2exact) and the
  // phase-2 memo. The cap-retry loop only runs while no solution exists
  // at all: once a solution is in hand, a null return means "no better
  // solution in this direction", and retrying at a higher cap would just
  // re-run the same pass (the probe cap is bestLen-1, not cap).
  for (let ti = 0; ti < tries.length; ti++) {
    if (bestLen <= STOP_LEN) break;
    st.probesMax = 10000;
    st.nodesMax = PER_TRY_CAP;
    st.memo = new Map();
    let cap = 22;
    let guard = 0;
    while (guard++ < 5) {
      const found = searchMaxDepth(st, tries[ti].cube, cap, bestLen);
      if (found === null) {
        if (best !== null) break;
        cap += 2;
        if (cap > 29) break;
        continue;
      }
      consider(found, ti);
      break;
    }
  }
  if (best === null) throw new Error('no solution found');
  if (s !== null) s.finalLen = best.length;
  return best;
}

// ---------------------------------------------------------------------------
// Entry point: one run over the whole set, tables built once.
// ---------------------------------------------------------------------------

const PROBES_PER_DEPTH = 10000;

function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const wantStats = process.env.MAKEFUN_STATS === '1';
  const tables = buildTables();
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const stats = wantStats ? newCubeStats(id) : null;
    const moves = solveCube(tables, cube, PROBES_PER_DEPTH, stats);
    const check = cloneCubie(cube);
    applyMoves(check, moves);
    if (!isSolved(check)) throw new Error(`${id}: solution does not solve the cube`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
    if (stats !== null) process.stderr.write(JSON.stringify(stats) + '\n');
  }
}

if (process.argv[1] !== undefined && process.argv[1].endsWith('main.ts')) main();

export { buildTables, solveCube, fromFacelets, toFacelets, applyMoves, isSolved, moveName };
