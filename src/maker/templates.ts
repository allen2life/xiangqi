import {
  MAKER_PROTOCOL_VERSION,
  MAKER_RULE_VERSION,
  clonePuzzle,
  type FreePresetDef,
  type PuzzleSpec,
  type TemplateDef,
} from './types';

export const TEMPLATES: readonly TemplateDef[] = [
  {
    id: 'lv2_cross',
    sourceLevel: 2,
    nameKey: 'tpl.lv2.name',
    descKey: 'tpl.lv2.desc',
    tacticTagKey: 'tpl.lv2.tag',
    puzzle: {
      v: MAKER_PROTOCOL_VERSION,
      rv: MAKER_RULE_VERSION,
      cols: 7,
      rows: 7,
      enemies: [
        { type: 'soldier', col: 2, row: 0 },
        { type: 'soldier', col: 2, row: 6 },
        { type: 'soldier', col: 0, row: 4 },
        { type: 'soldier', col: 6, row: 4 },
      ],
      obstacles: [],
      hand: ['chariot', 'pawn', 'pawn'],
      maxPieces: 2,
      maxTurns: 1,
      seed: 1002,
      templateId: 'lv2_cross',
    },
    originalSolutions: [[{ piece: 'chariot', col: 2, row: 4 }]],
  },
  {
    id: 'lv4_horse',
    sourceLevel: 4,
    nameKey: 'tpl.lv4.name',
    descKey: 'tpl.lv4.desc',
    tacticTagKey: 'tpl.lv4.tag',
    puzzle: {
      v: MAKER_PROTOCOL_VERSION,
      rv: MAKER_RULE_VERSION,
      cols: 7,
      rows: 7,
      enemies: [
        { type: 'soldier', col: 3, row: 2 },
        { type: 'soldier', col: 2, row: 1 },
        { type: 'soldier', col: 4, row: 1 },
      ],
      obstacles: [{ type: 'statue', col: 3, row: 1 }],
      hand: ['horse', 'chariot', 'pawn'],
      maxPieces: 2,
      maxTurns: 1,
      seed: 1004,
      templateId: 'lv4_horse',
    },
    originalSolutions: [
      [
        { piece: 'horse', col: 1, row: 3 },
        { piece: 'chariot', col: 4, row: 3 },
      ],
    ],
  },
  {
    id: 'lv6_cannon',
    sourceLevel: 6,
    nameKey: 'tpl.lv6.name',
    descKey: 'tpl.lv6.desc',
    tacticTagKey: 'tpl.lv6.tag',
    puzzle: {
      v: MAKER_PROTOCOL_VERSION,
      rv: MAKER_RULE_VERSION,
      cols: 7,
      rows: 7,
      enemies: [
        { type: 'soldier', col: 3, row: 0 },
        { type: 'soldier', col: 0, row: 3 },
        { type: 'soldier', col: 6, row: 3 },
      ],
      obstacles: [
        { type: 'statue', col: 2, row: 3 },
        { type: 'statue', col: 4, row: 3 },
      ],
      hand: ['cannon', 'pawn', 'pawn'],
      maxPieces: 2,
      maxTurns: 1,
      seed: 1006,
      templateId: 'lv6_cannon',
    },
    originalSolutions: [
      [
        { piece: 'pawn', col: 4, row: 0 },
        { piece: 'cannon', col: 3, row: 3 },
      ],
    ],
  },
  {
    id: 'lv10_guard',
    sourceLevel: 10,
    nameKey: 'tpl.lv10.name',
    descKey: 'tpl.lv10.desc',
    tacticTagKey: 'tpl.lv10.tag',
    puzzle: {
      v: MAKER_PROTOCOL_VERSION,
      rv: MAKER_RULE_VERSION,
      cols: 9,
      rows: 7,
      enemies: [
        { type: 'general', col: 4, row: 0 },
        { type: 'soldier', col: 2, row: 1 },
        { type: 'soldier', col: 6, row: 1 },
        { type: 'soldier', col: 3, row: 2 },
        { type: 'soldier', col: 5, row: 2 },
      ],
      obstacles: [
        { type: 'statue', col: 1, row: 1 },
        { type: 'statue', col: 7, row: 1 },
      ],
      hand: ['horse', 'cannon', 'horse'],
      maxPieces: 2,
      maxTurns: 1,
      seed: 1010,
      templateId: 'lv10_guard',
    },
    originalSolutions: [
      [
        { piece: 'horse', col: 4, row: 4 },
        { piece: 'cannon', col: 4, row: 5 },
      ],
    ],
  },
];

export const FREE_PRESETS: readonly FreePresetDef[] = [
  {
    id: 'free_classic',
    nameKey: 'free.classic.name',
    descKey: 'free.classic.desc',
    cols: 7,
    rows: 7,
    hand: ['chariot', 'pawn', 'pawn'],
    maxPieces: 2,
    maxTurns: 1,
    palette: ['soldier'],
    recommendedCount: 4,
  },
  {
    id: 'free_cannon',
    nameKey: 'free.cannon.name',
    descKey: 'free.cannon.desc',
    cols: 7,
    rows: 7,
    hand: ['cannon', 'pawn', 'pawn'],
    maxPieces: 2,
    maxTurns: 1,
    palette: ['soldier', 'statue'],
    recommendedCount: 4,
  },
  {
    id: 'free_chariot_horse',
    nameKey: 'free.chariotHorse.name',
    descKey: 'free.chariotHorse.desc',
    cols: 7,
    rows: 7,
    hand: ['horse', 'chariot', 'pawn'],
    maxPieces: 2,
    maxTurns: 1,
    palette: ['soldier', 'horse', 'statue'],
    recommendedCount: 4,
  },
];

export function getTemplateById(id: string | undefined): TemplateDef {
  return TEMPLATES.find((tpl) => tpl.id === id) ?? TEMPLATES[0];
}

export function createPuzzleFromTemplate(id?: string): PuzzleSpec {
  return clonePuzzle(getTemplateById(id).puzzle);
}

export function createFreePuzzle(presetId?: string): PuzzleSpec {
  const preset = FREE_PRESETS.find((p) => p.id === presetId) ?? FREE_PRESETS[0];
  return {
    v: MAKER_PROTOCOL_VERSION,
    rv: MAKER_RULE_VERSION,
    cols: preset.cols,
    rows: preset.rows,
    enemies: [],
    obstacles: [],
    hand: [...preset.hand],
    maxPieces: preset.maxPieces,
    maxTurns: preset.maxTurns,
    seed: 2026,
    templateId: preset.id,
  };
}
