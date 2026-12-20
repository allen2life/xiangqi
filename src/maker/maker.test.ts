import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { EngineBridge, type EngineModule } from '../wasm/EngineBridge';
import { analyzePuzzleWithEngine } from './analyzer';
import {
  buildChallengeUrl,
  compareMakerRecords,
  decodeChallengeToken,
  decodeResultToken,
  encodeChallengeToken,
  encodeResultToken,
  parseChallengeSearch,
} from './codec';
import { TEMPLATES, createPuzzleFromTemplate } from './templates';
import { clonePuzzle, type AuthorRecord, type PuzzleSpec } from './types';

describe('Maker challenge codec & validation', () => {
  it('round-trips a puzzle with and without author record without leaking solution', () => {
    const puzzle = createPuzzleFromTemplate('lv2_cross');
    puzzle.enemies[0] = { type: 'soldier', col: 3, row: 1 };
    const author: AuthorRecord = { stars: 3, turns: 1, pieces: 2, score: 1520 };

    const token = encodeChallengeToken(puzzle, author);
    expect(token.length).toBeLessThan(64);
    const decoded = decodeChallengeToken(token);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.data.puzzle.cols).toBe(7);
    expect(decoded.data.puzzle.rows).toBe(7);
    expect(decoded.data.puzzle.enemies).toEqual(puzzle.enemies);
    expect(decoded.data.puzzle.hand).toEqual(puzzle.hand);
    expect(decoded.data.author).toEqual(author);

    const url = buildChallengeUrl('https://example.com/maker/', puzzle, author);
    const parsed = parseChallengeSearch(new URL(url).search);
    expect(parsed && parsed.ok).toBe(true);
  });

  it('round-trips return result token alongside challenge', () => {
    const puzzle = createPuzzleFromTemplate('lv6_cannon');
    const author: AuthorRecord = { stars: 3, turns: 1, pieces: 2, score: 1200 };
    const friend: AuthorRecord = { stars: 3, turns: 1, pieces: 2, score: 1350 };
    const url = buildChallengeUrl('https://example.com/', puzzle, author, friend);
    const parsed = parseChallengeSearch(new URL(url).search);
    expect(parsed && parsed.ok).toBe(true);
    if (!parsed || !parsed.ok) return;
    expect(parsed.data.author).toEqual(author);
    expect(parsed.data.friendResult).toEqual(friend);
    expect(compareMakerRecords(friend, author)).toBeGreaterThan(0);

    const rt = encodeResultToken(friend);
    const rd = decodeResultToken(rt);
    expect(rd.ok).toBe(true);
  });

  it('rejects corrupt tokens, incompatible versions, out-of-bounds and overlapping boards', () => {
    expect(decodeChallengeToken('').ok).toBe(false);
    expect(decodeChallengeToken('not-valid-base64!!!').ok).toBe(false);

    const valid = encodeChallengeToken(createPuzzleFromTemplate('lv2_cross'));
    // Flip a character to break checksum
    const tampered = valid.slice(0, -1) + (valid.endsWith('A') ? 'B' : 'A');
    const resTampered = decodeChallengeToken(tampered);
    expect(resTampered.ok).toBe(false);
    if (!resTampered.ok) expect(resTampered.reason).toBe('corrupt');

    // Out-of-bounds enemy cannot be encoded
    const oob = createPuzzleFromTemplate('lv2_cross');
    oob.enemies[0].col = 9;
    expect(() => encodeChallengeToken(oob)).toThrow();

    // Overlapping enemy cannot be encoded
    const overlap = createPuzzleFromTemplate('lv2_cross');
    overlap.enemies[1] = { ...overlap.enemies[0] };
    expect(() => encodeChallengeToken(overlap)).toThrow();
  });

  it('compares records by stars > turns > pieces > score', () => {
    const base: AuthorRecord = { stars: 3, turns: 1, pieces: 2, score: 1000 };
    expect(compareMakerRecords({ ...base, stars: 2 }, base)).toBeLessThan(0);
    expect(compareMakerRecords({ ...base, turns: 2 }, base)).toBeLessThan(0);
    expect(compareMakerRecords({ ...base, pieces: 1 }, base)).toBeGreaterThan(0);
    expect(compareMakerRecords({ ...base, score: 1200 }, base)).toBeGreaterThan(0);
    expect(compareMakerRecords(base, base)).toBe(0);
  });
});

describe('WASM Puzzle Analyzer & Level 2 180-layout regression', () => {
  let engine: EngineBridge;

  beforeAll(async () => {
    const factory = (await import('wasm/xiangqiblast-engine.js')).default;
    const wasmBinary = fs.readFileSync(
      path.resolve(__dirname, '../../public/xiangqiblast-engine.wasm'),
    );
    const mod = (await factory({ wasmBinary })) as EngineModule;
    engine = new EngineBridge();
    engine.setModule(mod);
  });

  it('matches the 180 single-pawn-move layouts on Level 2 (7 one-piece, 131 two-piece, 42 unsolved)', () => {
    const base = createPuzzleFromTemplate('lv2_cross');
    let onePiece = 0;
    let twoPiece = 0;
    let unsolved = 0;
    let totalMs = 0;
    let maxMs = 0;

    for (let idx = 0; idx < base.enemies.length; idx++) {
      const others = new Set(
        base.enemies
          .filter((_, i) => i !== idx)
          .map((e) => `${e.col},${e.row}`),
      );
      const orig = base.enemies[idx];
      for (let r = 0; r < base.rows; r++) {
        for (let c = 0; c < base.cols; c++) {
          if (c === orig.col && r === orig.row) continue;
          if (others.has(`${c},${r}`)) continue;

          const variant: PuzzleSpec = clonePuzzle(base);
          variant.enemies[idx] = { type: 'soldier', col: c, row: r };
          const res = analyzePuzzleWithEngine(engine, variant, {
            originalSolutions: TEMPLATES[0].originalSolutions,
            budgetMs: 0,
            maxStrategies: 2,
          });
          totalMs += res.elapsedMs;
          if (res.elapsedMs > maxMs) maxMs = res.elapsedMs;
          if (res.verdict === 'one_piece') onePiece++;
          else if (res.verdict === 'two_piece') twoPiece++;
          else unsolved++;
        }
      }
    }

    expect(onePiece + twoPiece + unsolved).toBe(180);
    console.log(
      `[Lv2 180-layout regression] 1-piece=${onePiece}, 2-piece=${twoPiece}, unsolved=${unsolved}, avg=${(totalMs / 180).toFixed(1)}ms, max=${maxMs}ms`,
    );
    expect(onePiece).toBe(7);
    expect(twoPiece).toBe(131);
    expect(unsolved).toBe(42);
  }, 60000);

  it('deduplicates commutative 2-piece permutations and detects order-sensitive templates', () => {
    // Base Level 2 is 1-piece solvable
    const lv2Base = analyzePuzzleWithEngine(engine, createPuzzleFromTemplate('lv2_cross'), {
      originalSolutions: TEMPLATES[0].originalSolutions,
    });
    expect(lv2Base.verdict).toBe('one_piece');
    expect(lv2Base.originalSolutionValid).toBe(true);

    // Base Level 4 (horse + chariot) requires 2 pieces and original solution works
    const lv4Base = analyzePuzzleWithEngine(engine, createPuzzleFromTemplate('lv4_horse'), {
      originalSolutions: TEMPLATES[1].originalSolutions,
      maxStrategies: 12,
    });
    expect(lv4Base.verdict).toBe('two_piece');
    expect(lv4Base.originalSolutionValid).toBe(true);
    expect(lv4Base.twoPieceStrategyCount).toBeGreaterThan(0);
    expect(lv4Base.twoPieceStrategyCount).toBeLessThanOrEqual(lv4Base.twoPieceTotalCount);

    // Base Level 6 (cannon + pawn mount) requires 2 pieces
    const lv6Base = analyzePuzzleWithEngine(engine, createPuzzleFromTemplate('lv6_cannon'), {
      originalSolutions: TEMPLATES[2].originalSolutions,
      maxStrategies: 12,
    });
    expect(lv6Base.verdict).toBe('two_piece');
    expect(lv6Base.originalSolutionValid).toBe(true);
  });
});
