import { PieceType as WasmPiece } from '../wasm/types';
import { PieceType as CorePiece } from '../core/types';

export type MakerEnemyKind =
  | 'soldier'
  | 'cannon'
  | 'chariot'
  | 'horse'
  | 'elephant'
  | 'advisor'
  | 'general';

export type MakerObstacleKind = 'city' | 'statue';

export type MakerHandKind =
  | 'pawn'
  | 'cannon'
  | 'chariot'
  | 'horse'
  | 'elephant'
  | 'advisor'
  | 'general';

export interface PuzzleEnemy {
  type: MakerEnemyKind;
  col: number;
  row: number;
}

export interface PuzzleObstacle {
  type: MakerObstacleKind;
  col: number;
  row: number;
}

export interface PuzzleSpec {
  /** Protocol version (1) */
  v: number;
  /** Rule version (14 = xiangqiblast-v14-piercing-cannon) */
  rv: number;
  cols: number;
  rows: number;
  enemies: PuzzleEnemy[];
  obstacles: PuzzleObstacle[];
  hand: MakerHandKind[];
  maxPieces: number;
  maxTurns: number;
  seed: number;
  templateId?: string;
}

export interface AuthorRecord {
  stars: number;
  turns: number;
  pieces: number;
  score: number;
}

export interface ChallengePayload {
  puzzle: PuzzleSpec;
  author?: AuthorRecord;
  friendResult?: AuthorRecord;
}

export type AnalysisVerdict =
  | 'empty'
  | 'one_piece'
  | 'two_piece'
  | 'unsolved_within_two';

export interface AnalysisResult {
  analysisId: number;
  layoutKey: string;
  verdict: AnalysisVerdict;
  onePieceCount: number;
  twoPieceStrategyCount: number;
  twoPieceTotalCount: number;
  orderSensitiveCount: number;
  originalSolutionValid: boolean | null;
  elapsedMs: number;
  timedOut: boolean;
  fromCache?: boolean;
}

export interface MoveStepSpec {
  piece: MakerHandKind;
  col: number;
  row: number;
}

export type MakerMode = 'edit' | 'trial' | 'challenge';
export type EditSubMode = 'tweak' | 'free';

export interface TemplateDef {
  id: string;
  sourceLevel: number;
  nameKey: string;
  descKey: string;
  tacticTagKey: string;
  puzzle: PuzzleSpec;
  originalSolutions: MoveStepSpec[][];
  editableObstacles?: boolean;
}

export interface FreePresetDef {
  id: string;
  nameKey: string;
  descKey: string;
  cols: number;
  rows: number;
  hand: MakerHandKind[];
  maxPieces: number;
  maxTurns: number;
  palette: (MakerEnemyKind | MakerObstacleKind)[];
  recommendedCount: number;
}

export interface PlaytestTelemetry {
  sessionStartedAt: number;
  firstEditAt: number | null;
  firstValidPuzzleAt: number | null;
  trialStartedAt: number | null;
  trialSolvedAt: number | null;
  shareGeneratedAt: number | null;
  editMovesCount: number;
  trialAttempts: number;
}

export const MAKER_PROTOCOL_VERSION = 1;
export const MAKER_RULE_VERSION = 14;

export const HAND_KIND_TO_WASM: Record<MakerHandKind, WasmPiece> = {
  pawn: WasmPiece.PAWN,
  cannon: WasmPiece.CANNON,
  chariot: WasmPiece.CHARIOT,
  horse: WasmPiece.HORSE,
  elephant: WasmPiece.ELEPHANT,
  advisor: WasmPiece.ADVISOR,
  general: WasmPiece.GENERAL,
};

export const HAND_KIND_TO_CORE: Record<MakerHandKind, CorePiece> = {
  pawn: CorePiece.PAWN,
  cannon: CorePiece.CANNON,
  chariot: CorePiece.CHARIOT,
  horse: CorePiece.HORSE,
  elephant: CorePiece.ELEPHANT,
  advisor: CorePiece.ADVISOR,
  general: CorePiece.GENERAL,
};

export const ENEMY_KIND_TO_CORE: Record<MakerEnemyKind, CorePiece> = {
  soldier: CorePiece.PAWN,
  cannon: CorePiece.CANNON,
  chariot: CorePiece.CHARIOT,
  horse: CorePiece.HORSE,
  elephant: CorePiece.ELEPHANT,
  advisor: CorePiece.ADVISOR,
  general: CorePiece.GENERAL,
};

export const ENEMY_KINDS_ORDER: readonly MakerEnemyKind[] = [
  'soldier',
  'cannon',
  'chariot',
  'horse',
  'elephant',
  'advisor',
  'general',
];

export const OBSTACLE_KINDS_ORDER: readonly MakerObstacleKind[] = [
  'city',
  'statue',
];

export const HAND_KINDS_ORDER: readonly MakerHandKind[] = [
  'pawn',
  'cannon',
  'chariot',
  'horse',
  'elephant',
  'advisor',
  'general',
];

export function clonePuzzle(p: PuzzleSpec): PuzzleSpec {
  return {
    ...p,
    enemies: p.enemies.map((e) => ({ ...e })),
    obstacles: p.obstacles.map((o) => ({ ...o })),
    hand: [...p.hand],
  };
}

/** Canonical deterministic key for caching & stale-trial invalidation. */
export function getLayoutKey(p: PuzzleSpec): string {
  const enemies = [...p.enemies]
    .sort((a, b) => a.row - b.row || a.col - b.col || a.type.localeCompare(b.type))
    .map((e) => `${e.type[0]}${e.col},${e.row}`)
    .join(';');
  const obs = [...p.obstacles]
    .sort((a, b) => a.row - b.row || a.col - b.col || a.type.localeCompare(b.type))
    .map((o) => `${o.type[0]}${o.col},${o.row}`)
    .join(';');
  return `${p.cols}x${p.rows}|h:${p.hand.join(',')}|m:${p.maxPieces}/${p.maxTurns}|e:${enemies}|o:${obs}`;
}

/** Build official campaign JSON consumed directly by the shipped WASM engine. */
export function toEngineConfigJson(p: PuzzleSpec): string {
  // Pad handQueue safely so engine_init always has plenty of pieces if a player
  // takes extra turns or uses hand pieces, while starting hand is strictly p.hand.
  const queue: MakerHandKind[] = [...p.hand];
  while (queue.length < 16) {
    queue.push(p.hand[queue.length % p.hand.length] ?? 'pawn');
  }
  return JSON.stringify({
    levelId: 9001,
    board: { rows: p.rows, cols: p.cols },
    enemies: p.enemies.map((e) => ({ type: e.type, col: e.col, row: e.row })),
    obstacles: p.obstacles.map((o) => ({ type: o.type, col: o.col, row: o.row })),
    handQueue: queue,
    stormQueue: [],
    par: Math.max(1, Math.min(20, p.maxTurns)),
  });
}
