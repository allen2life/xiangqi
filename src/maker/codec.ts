import {
  ENEMY_KINDS_ORDER,
  HAND_KINDS_ORDER,
  MAKER_PROTOCOL_VERSION,
  MAKER_RULE_VERSION,
  OBSTACLE_KINDS_ORDER,
  type AuthorRecord,
  type ChallengePayload,
  type MakerEnemyKind,
  type MakerHandKind,
  type MakerObstacleKind,
  type PuzzleEnemy,
  type PuzzleObstacle,
  type PuzzleSpec,
} from './types';

export type DecodeFailureReason = 'empty' | 'corrupt' | 'version' | 'invalid_board';

export type DecodeResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: DecodeFailureReason };

const MIN_BOARD = 5;
const MAX_BOARD = 10;
const MAX_ENEMIES = 24;
const MAX_OBSTACLES = 16;
const MAX_HAND = 5;

function crc8(bytes: Uint8Array): number {
  let crc = 0x5a;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x80) ? ((crc << 1) ^ 0x31) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array | null {
  if (!str || str.length > 512 || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  const pad = (4 - (str.length % 4)) % 4;
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad);
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    if (toBase64Url(out) !== str) return null;
    return out;
  } catch {
    return null;
  }
}

function writeVarUint(out: number[], value: number): void {
  let v = Math.max(0, Math.floor(value)) >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
}

function readVarUint(bytes: Uint8Array, state: { pos: number }): number | null {
  let result = 0;
  let shift = 0;
  while (state.pos < bytes.length) {
    const b = bytes[state.pos++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return result >>> 0;
    shift += 7;
    if (shift > 28) return null;
  }
  return null;
}

export function validatePuzzleSpec(p: PuzzleSpec): boolean {
  if (!Number.isInteger(p.cols) || !Number.isInteger(p.rows)) return false;
  if (p.cols < MIN_BOARD || p.cols > MAX_BOARD || p.rows < MIN_BOARD || p.rows > MAX_BOARD) return false;
  if (!Array.isArray(p.enemies) || p.enemies.length === 0 || p.enemies.length > MAX_ENEMIES) return false;
  if (!Array.isArray(p.obstacles) || p.obstacles.length > MAX_OBSTACLES) return false;
  if (!Array.isArray(p.hand) || p.hand.length === 0 || p.hand.length > MAX_HAND) return false;
  if (!Number.isInteger(p.maxPieces) || p.maxPieces < 1 || p.maxPieces > p.hand.length) return false;
  if (!Number.isInteger(p.maxTurns) || p.maxTurns < 1 || p.maxTurns > 10) return false;

  const occupied = new Set<string>();
  let generals = 0;
  for (const e of p.enemies) {
    if (!ENEMY_KINDS_ORDER.includes(e.type)) return false;
    if (!Number.isInteger(e.col) || !Number.isInteger(e.row)) return false;
    if (e.col < 0 || e.col >= p.cols || e.row < 0 || e.row >= p.rows) return false;
    const key = `${e.col},${e.row}`;
    if (occupied.has(key)) return false;
    occupied.add(key);
    if (e.type === 'general') generals++;
  }
  if (generals > 1) return false;

  for (const o of p.obstacles) {
    if (!OBSTACLE_KINDS_ORDER.includes(o.type)) return false;
    if (!Number.isInteger(o.col) || !Number.isInteger(o.row)) return false;
    if (o.col < 0 || o.col >= p.cols || o.row < 0 || o.row >= p.rows) return false;
    const key = `${o.col},${o.row}`;
    if (occupied.has(key)) return false;
    occupied.add(key);
  }

  for (const h of p.hand) {
    if (!HAND_KINDS_ORDER.includes(h)) return false;
  }

  return true;
}

function validateRecord(r: AuthorRecord): boolean {
  return (
    Number.isInteger(r.stars) && r.stars >= 1 && r.stars <= 3 &&
    Number.isInteger(r.turns) && r.turns >= 1 && r.turns <= 99 &&
    Number.isInteger(r.pieces) && r.pieces >= 1 && r.pieces <= 99 &&
    Number.isInteger(r.score) && r.score >= 0 && r.score <= 9999999
  );
}

/**
 * Compact binary encoding for a challenge puzzle (+ optional author record).
 * Never encodes any solution or move history.
 *
 * Layout:
 *  [0] version (1)
 *  [1] ruleVersion (14)
 *  [2] flags: bit0=hasAuthor, bit1=hasSeed
 *  [3] (cols << 4) | rows
 *  [4] (maxPieces << 4) | maxTurns
 *  [5] handCount | (enemyCount << 3) ... actually keep simple & clean byte fields:
 *      [5] hand.length, followed by hand kind indices (1 byte each)
 *      [..] enemies.length, followed by pairs: [typeIdx, (col << 4) | row]
 *      [..] obstacles.length, followed by pairs: [typeIdx, (col << 4) | row]
 *      [..] optional seed (varuint)
 *      [..] optional author record: [stars, turns, pieces, score(varuint)]
 *  [last] crc8 checksum over all preceding bytes
 */
export function encodeChallengeToken(puzzle: PuzzleSpec, author?: AuthorRecord): string {
  if (!validatePuzzleSpec(puzzle)) {
    throw new Error('Cannot encode invalid puzzle');
  }
  const hasAuthor = !!author && validateRecord(author);
  const seed = (puzzle.seed >>> 0) || 1;
  const hasSeed = seed !== 1;
  const flags = (hasAuthor ? 1 : 0) | (hasSeed ? 2 : 0);

  const bytes: number[] = [
    MAKER_PROTOCOL_VERSION,
    MAKER_RULE_VERSION,
    flags,
    ((puzzle.cols & 0x0f) << 4) | (puzzle.rows & 0x0f),
    ((puzzle.maxPieces & 0x0f) << 4) | (puzzle.maxTurns & 0x0f),
    puzzle.hand.length,
  ];

  for (const h of puzzle.hand) {
    bytes.push(HAND_KINDS_ORDER.indexOf(h));
  }

  bytes.push(puzzle.enemies.length);
  for (const e of puzzle.enemies) {
    bytes.push(ENEMY_KINDS_ORDER.indexOf(e.type));
    bytes.push(((e.col & 0x0f) << 4) | (e.row & 0x0f));
  }

  bytes.push(puzzle.obstacles.length);
  for (const o of puzzle.obstacles) {
    bytes.push(OBSTACLE_KINDS_ORDER.indexOf(o.type));
    bytes.push(((o.col & 0x0f) << 4) | (o.row & 0x0f));
  }

  if (hasSeed) {
    writeVarUint(bytes, seed);
  }
  if (hasAuthor && author) {
    bytes.push(author.stars & 0xff, author.turns & 0xff, author.pieces & 0xff);
    writeVarUint(bytes, author.score);
  }

  const body = new Uint8Array(bytes);
  const full = new Uint8Array(body.length + 1);
  full.set(body, 0);
  full[body.length] = crc8(body);
  return toBase64Url(full);
}

export function decodeChallengeToken(token: string): DecodeResult<{ puzzle: PuzzleSpec; author?: AuthorRecord }> {
  if (!token) return { ok: false, reason: 'empty' };
  const raw = fromBase64Url(token);
  if (!raw || raw.length < 9) return { ok: false, reason: 'corrupt' };

  const body = raw.subarray(0, raw.length - 1);
  if (crc8(body) !== raw[raw.length - 1]) return { ok: false, reason: 'corrupt' };

  const v = body[0];
  const rv = body[1];
  if (v !== MAKER_PROTOCOL_VERSION || rv !== MAKER_RULE_VERSION) {
    return { ok: false, reason: 'version' };
  }

  const flags = body[2];
  if ((flags & ~0x03) !== 0) return { ok: false, reason: 'version' };

  const cols = (body[3] >> 4) & 0x0f;
  const rows = body[3] & 0x0f;
  const maxPieces = (body[4] >> 4) & 0x0f;
  const maxTurns = body[4] & 0x0f;

  const state = { pos: 5 };
  if (state.pos >= body.length) return { ok: false, reason: 'corrupt' };
  const handLen = body[state.pos++];
  if (handLen < 1 || handLen > MAX_HAND || state.pos + handLen > body.length) {
    return { ok: false, reason: 'invalid_board' };
  }
  const hand: MakerHandKind[] = [];
  for (let i = 0; i < handLen; i++) {
    const idx = body[state.pos++];
    const kind = HAND_KINDS_ORDER[idx];
    if (!kind) return { ok: false, reason: 'invalid_board' };
    hand.push(kind);
  }

  if (state.pos >= body.length) return { ok: false, reason: 'corrupt' };
  const enemyLen = body[state.pos++];
  if (enemyLen < 1 || enemyLen > MAX_ENEMIES || state.pos + enemyLen * 2 > body.length) {
    return { ok: false, reason: 'invalid_board' };
  }
  const enemies: PuzzleEnemy[] = [];
  for (let i = 0; i < enemyLen; i++) {
    const typeIdx = body[state.pos++];
    const packed = body[state.pos++];
    const type = ENEMY_KINDS_ORDER[typeIdx] as MakerEnemyKind | undefined;
    if (!type) return { ok: false, reason: 'invalid_board' };
    enemies.push({ type, col: (packed >> 4) & 0x0f, row: packed & 0x0f });
  }

  if (state.pos >= body.length) return { ok: false, reason: 'corrupt' };
  const obsLen = body[state.pos++];
  if (obsLen > MAX_OBSTACLES || state.pos + obsLen * 2 > body.length) {
    return { ok: false, reason: 'invalid_board' };
  }
  const obstacles: PuzzleObstacle[] = [];
  for (let i = 0; i < obsLen; i++) {
    const typeIdx = body[state.pos++];
    const packed = body[state.pos++];
    const type = OBSTACLE_KINDS_ORDER[typeIdx] as MakerObstacleKind | undefined;
    if (!type) return { ok: false, reason: 'invalid_board' };
    obstacles.push({ type, col: (packed >> 4) & 0x0f, row: packed & 0x0f });
  }

  let seed = 1;
  if (flags & 2) {
    const s = readVarUint(body, state);
    if (s === null || s === 0) return { ok: false, reason: 'corrupt' };
    seed = s;
  }

  let author: AuthorRecord | undefined;
  if (flags & 1) {
    if (state.pos + 3 >= body.length) return { ok: false, reason: 'corrupt' };
    const stars = body[state.pos++];
    const turns = body[state.pos++];
    const pieces = body[state.pos++];
    const score = readVarUint(body, state);
    if (score === null) return { ok: false, reason: 'corrupt' };
    author = { stars, turns, pieces, score };
    if (!validateRecord(author)) return { ok: false, reason: 'corrupt' };
  }

  if (state.pos !== body.length) return { ok: false, reason: 'corrupt' };

  const puzzle: PuzzleSpec = {
    v,
    rv,
    cols,
    rows,
    enemies,
    obstacles,
    hand,
    maxPieces,
    maxTurns,
    seed,
  };
  if (!validatePuzzleSpec(puzzle)) return { ok: false, reason: 'invalid_board' };

  return { ok: true, data: { puzzle, author } };
}

/** Encode a friend's return result token (compact checksummed record). */
export function encodeResultToken(record: AuthorRecord): string {
  if (!validateRecord(record)) throw new Error('Invalid result record');
  const bytes: number[] = [
    MAKER_PROTOCOL_VERSION,
    record.stars & 0xff,
    record.turns & 0xff,
    record.pieces & 0xff,
  ];
  writeVarUint(bytes, record.score);
  const body = new Uint8Array(bytes);
  const full = new Uint8Array(body.length + 1);
  full.set(body, 0);
  full[body.length] = crc8(body);
  return toBase64Url(full);
}

export function decodeResultToken(token: string): DecodeResult<AuthorRecord> {
  if (!token) return { ok: false, reason: 'empty' };
  const raw = fromBase64Url(token);
  if (!raw || raw.length < 6) return { ok: false, reason: 'corrupt' };
  const body = raw.subarray(0, raw.length - 1);
  if (crc8(body) !== raw[raw.length - 1]) return { ok: false, reason: 'corrupt' };
  if (body[0] !== MAKER_PROTOCOL_VERSION) return { ok: false, reason: 'version' };
  const state = { pos: 4 };
  const score = readVarUint(body, state);
  if (score === null || state.pos !== body.length) return { ok: false, reason: 'corrupt' };
  const record: AuthorRecord = {
    stars: body[1],
    turns: body[2],
    pieces: body[3],
    score,
  };
  if (!validateRecord(record)) return { ok: false, reason: 'corrupt' };
  return { ok: true, data: record };
}

export function buildChallengeUrl(baseUrl: string, puzzle: PuzzleSpec, author?: AuthorRecord, friendResult?: AuthorRecord): string {
  const url = new URL(baseUrl);
  url.search = '';
  url.hash = '';
  url.searchParams.set('p', encodeChallengeToken(puzzle, author));
  if (friendResult) {
    url.searchParams.set('r', encodeResultToken(friendResult));
  }
  return url.toString();
}

export function parseChallengeSearch(search: string): DecodeResult<ChallengePayload> | null {
  const params = new URLSearchParams(search);
  if (!params.has('p')) return null;
  const pRes = decodeChallengeToken(params.get('p') ?? '');
  if (!pRes.ok) return pRes;
  let friendResult: AuthorRecord | undefined;
  if (params.has('r')) {
    const rRes = decodeResultToken(params.get('r') ?? '');
    if (!rRes.ok) return rRes;
    friendResult = rRes.data;
  }
  return {
    ok: true,
    data: {
      puzzle: pRes.data.puzzle,
      author: pRes.data.author,
      friendResult,
    },
  };
}

/**
 * Compare two runs by V1.0 baseline priority:
 * stars desc → turns asc → pieces asc → score desc.
 * Returns > 0 if `a` beats `b`, 0 if tie, < 0 if `b` beats `a`.
 */
export function compareMakerRecords(a: AuthorRecord, b: AuthorRecord): number {
  if (a.stars !== b.stars) return a.stars - b.stars;
  if (a.turns !== b.turns) return b.turns - a.turns;
  if (a.pieces !== b.pieces) return b.pieces - a.pieces;
  return a.score - b.score;
}
