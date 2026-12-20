import { EngineBridge } from '../wasm/EngineBridge';
import { GameMode, GameResult } from '../wasm/types';
import {
  HAND_KIND_TO_WASM,
  getLayoutKey,
  toEngineConfigJson,
  type AnalysisResult,
  type MakerHandKind,
  type MoveStepSpec,
  type PuzzleSpec,
} from './types';

export interface AnalyzeOptions {
  analysisId?: number;
  originalSolutions?: MoveStepSpec[][];
  /** Soft time budget in ms for 2-piece exhaustive search (0 = unlimited). */
  budgetMs?: number;
  /** Stop counting after finding enough distinct 2-piece strategies (0 = count all). */
  maxStrategies?: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** Replay a specific single-turn move sequence on the official WASM engine. */
function testMoveSequence(
  engine: EngineBridge,
  configJson: string,
  seed: number,
  moves: MoveStepSpec[],
): boolean {
  if (!moves.length) return false;
  if (engine.init(GameMode.CAMPAIGN, 9001, seed, configJson) !== 0) return false;
  for (const m of moves) {
    const wt = HAND_KIND_TO_WASM[m.piece];
    if (engine.placePiece(wt, m.col, m.row) !== 0) return false;
  }
  engine.confirmTurn();
  return engine.getGameResult() === GameResult.WIN;
}

/** Get unique ordered pairs of hand piece types available in the starting hand. */
function getUniqueOrderedPairs(hand: MakerHandKind[]): [MakerHandKind, MakerHandKind][] {
  const counts = new Map<MakerHandKind, number>();
  for (const h of hand.slice(0, 6)) {
    counts.set(h, (counts.get(h) ?? 0) + 1);
  }
  const types = Array.from(counts.keys());
  const pairs: [MakerHandKind, MakerHandKind][] = [];
  for (const a of types) {
    for (const b of types) {
      if (a === b && (counts.get(a) ?? 0) < 2) continue;
      pairs.push([a, b]);
    }
  }
  return pairs;
}

/**
 * Analyze a custom puzzle using the exact official WASM engine.
 * - Checks 1-piece solutions (exact).
 * - Checks 2-piece solutions (exact within budget) and deduplicates commutative permutations.
 * - Verifies whether original template solutions still work.
 */
export function analyzePuzzleWithEngine(
  engine: EngineBridge,
  puzzle: PuzzleSpec,
  options: AnalyzeOptions = {},
): AnalysisResult {
  const started = nowMs();
  const analysisId = options.analysisId ?? 0;
  const layoutKey = getLayoutKey(puzzle);
  const budgetMs = options.budgetMs ?? 0;
  const maxStrategies = options.maxStrategies ?? 0;
  const seed = puzzle.seed || 1;

  if (!puzzle.enemies.length || !puzzle.hand.length) {
    return {
      analysisId,
      layoutKey,
      verdict: 'empty',
      onePieceCount: 0,
      twoPieceStrategyCount: 0,
      twoPieceTotalCount: 0,
      orderSensitiveCount: 0,
      originalSolutionValid: null,
      elapsedMs: Math.round(nowMs() - started),
      timedOut: false,
    };
  }

  const configJson = toEngineConfigJson(puzzle);
  const rc = engine.init(GameMode.CAMPAIGN, 9001, seed, configJson);
  if (rc !== 0) {
    return {
      analysisId,
      layoutKey,
      verdict: 'unsolved_within_two',
      onePieceCount: 0,
      twoPieceStrategyCount: 0,
      twoPieceTotalCount: 0,
      orderSensitiveCount: 0,
      originalSolutionValid: null,
      elapsedMs: Math.round(nowMs() - started),
      timedOut: false,
    };
  }

  // 1. Collect legal positions for each unique piece type in starting hand (up to 6 cards)
  const startHand = puzzle.hand.slice(0, 6);
  const uniqueTypes = Array.from(new Set(startHand));
  const positionsByType = new Map<MakerHandKind, { col: number; row: number; hits: number }[]>();

  for (const kind of uniqueTypes) {
    const wt = HAND_KIND_TO_WASM[kind];
    const pts = engine.formationPositions(wt);
    // Prioritize positions that hit at least one target for fast early discovery
    const scored = pts.map((pt) => ({
      col: pt.col,
      row: pt.row,
      hits: engine.formationPreview(wt, pt.col, pt.row).length,
    }));
    scored.sort((a, b) => b.hits - a.hits || a.row - b.row || a.col - b.col);
    positionsByType.set(kind, scored);
  }

  // 2. Check whether any original template solution still wins
  let originalSolutionValid: boolean | null = null;
  if (options.originalSolutions && options.originalSolutions.length > 0) {
    originalSolutionValid = false;
    for (const sol of options.originalSolutions) {
      if (testMoveSequence(engine, configJson, seed, sol)) {
        originalSolutionValid = true;
        break;
      }
    }
  }

  // 3. Exact 1-piece search
  let onePieceCount = 0;
  for (const kind of uniqueTypes) {
    const wt = HAND_KIND_TO_WASM[kind];
    const pts = positionsByType.get(kind) ?? [];
    for (const pt of pts) {
      engine.init(GameMode.CAMPAIGN, 9001, seed, configJson);
      if (engine.placePiece(wt, pt.col, pt.row) !== 0) continue;
      engine.confirmTurn();
      if (engine.getGameResult() === GameResult.WIN) {
        onePieceCount++;
      }
    }
  }

  if (onePieceCount > 0) {
    return {
      analysisId,
      layoutKey,
      verdict: 'one_piece',
      onePieceCount,
      twoPieceStrategyCount: 0,
      twoPieceTotalCount: 0,
      orderSensitiveCount: 0,
      originalSolutionValid,
      elapsedMs: Math.round(nowMs() - started),
      timedOut: false,
    };
  }

  // 4. Two-piece search (only if hand has at least 2 pieces and maxPieces >= 2)
  let twoPieceTotalCount = 0;
  let timedOut = false;
  const unorderedToOrders = new Map<string, Set<string>>();

  if (startHand.length >= 2 && puzzle.maxPieces >= 2) {
    const orderedPairs = getUniqueOrderedPairs(startHand);
    const sameTypePairs = new Set<string>();

    outer: for (const [t1, t2] of orderedPairs) {
      const wt1 = HAND_KIND_TO_WASM[t1];
      const wt2 = HAND_KIND_TO_WASM[t2];
      const pts1 = positionsByType.get(t1) ?? [];
      const pts2Base = positionsByType.get(t2) ?? [];
      const isSameType = t1 === t2;

      for (let i = 0; i < pts1.length; i++) {
        if (budgetMs > 0 && nowMs() - started > budgetMs) {
          timedOut = true;
          break outer;
        }
        const p1 = pts1[i];

        for (let j = 0; j < pts2Base.length; j++) {
          const p2 = pts2Base[j];
          if (p2.col === p1.col && p2.row === p1.row) continue;

          const orderKey = `${t1}:${p1.col},${p1.row}>${t2}:${p2.col},${p2.row}`;
          if (isSameType && sameTypePairs.has(orderKey)) continue;

          engine.init(GameMode.CAMPAIGN, 9001, seed, configJson);
          if (engine.placePiece(wt1, p1.col, p1.row) !== 0) continue;
          if (engine.placePiece(wt2, p2.col, p2.row) !== 0) continue;
          engine.confirmTurn();

          if (engine.getGameResult() === GameResult.WIN) {
            twoPieceTotalCount++;
            if (isSameType) sameTypePairs.add(orderKey);

            const a = `${t1}:${p1.col},${p1.row}`;
            const b = `${t2}:${p2.col},${p2.row}`;
            const unorderedKey = a < b ? `${a}|${b}` : `${b}|${a}`;
            let set = unorderedToOrders.get(unorderedKey);
            if (!set) {
              set = new Set();
              unorderedToOrders.set(unorderedKey, set);
            }
            set.add(orderKey);

            if (maxStrategies > 0 && unorderedToOrders.size >= maxStrategies) {
              break outer;
            }
          }
        }
      }
    }
  }

  let orderSensitiveCount = 0;
  for (const orders of unorderedToOrders.values()) {
    if (orders.size === 1) {
      orderSensitiveCount++;
    }
  }

  const twoPieceStrategyCount = unorderedToOrders.size;
  const verdict = twoPieceStrategyCount > 0 ? 'two_piece' : 'unsolved_within_two';

  return {
    analysisId,
    layoutKey,
    verdict,
    onePieceCount: 0,
    twoPieceStrategyCount,
    twoPieceTotalCount,
    orderSensitiveCount,
    originalSolutionValid,
    elapsedMs: Math.round(nowMs() - started),
    timedOut,
  };
}
