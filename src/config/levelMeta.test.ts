import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { RECORD_RULESET_ID } from '../core/runBinding';
import { Camp, PieceType } from '../wasm/types';
import path from 'node:path';

vi.mock('../i18n', () => ({
  getLang: vi.fn().mockReturnValue('zh'),
}));

import { CAMPAIGN_LEVEL_COUNT, getFormationName, getFormationTip, getLevelMeta } from './levelMeta';

describe('Campaign level metadata & 20 handcrafted levels', () => {
  it('defines metadata, Chinese/English names and tips for levels 1..20', () => {
    expect(CAMPAIGN_LEVEL_COUNT).toBe(20);
    for (let lv = 1; lv <= CAMPAIGN_LEVEL_COUNT; lv++) {
      const meta = getLevelMeta(lv);
      expect(meta).not.toBeNull();
      expect(meta!.nameZh.length).toBeGreaterThan(0);
      expect(meta!.nameEn.length).toBeGreaterThan(0);
      expect(meta!.tipZh.length).toBeGreaterThan(0);
      expect(meta!.tipEn.length).toBeGreaterThan(0);
      expect(getFormationName(lv)).toBe(meta!.nameZh);
      expect(getFormationTip(lv)).toBe(meta!.tipZh);
    }
    expect(getLevelMeta(21)).toBeNull();
  });

  it('validates all 20 level JSON files have valid bounds, zero coordinate overlaps, and generals in palace', () => {
    const levelsDir = path.resolve(__dirname, '../../engine/levels');
    for (let lv = 1; lv <= CAMPAIGN_LEVEL_COUNT; lv++) {
      const file = path.join(levelsDir, `level_${1000 + lv}.json`);
      expect(fs.existsSync(file)).toBe(true);
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      expect(raw.levelId).toBe(1000 + lv);
      const { cols, rows } = raw.board;
      expect(cols).toBeGreaterThanOrEqual(7);
      expect(rows).toBeGreaterThanOrEqual(7);
      expect(raw.enemies.length).toBeGreaterThan(0);
      expect(raw.handQueue.length).toBeGreaterThanOrEqual(12);

      const used = new Set<string>();
      const cc = Math.floor(cols / 2);
      for (const item of [...raw.enemies, ...raw.obstacles]) {
        expect(item.col).toBeGreaterThanOrEqual(0);
        expect(item.col).toBeLessThan(cols);
        expect(item.row).toBeGreaterThanOrEqual(0);
        expect(item.row).toBeLessThan(rows);
        const key = `${item.col},${item.row}`;
        expect(used.has(key)).toBe(false);
        used.add(key);

        if (item.type === 'general') {
          expect(item.col).toBeGreaterThanOrEqual(cc - 1);
          expect(item.col).toBeLessThanOrEqual(cc + 1);
          expect(item.row).toBeGreaterThanOrEqual(0);
          expect(item.row).toBeLessThanOrEqual(2);
        }
      }
    }
  });
});


// Each token is a piece and zero-based column/row. A slash confirms the turn.
const solutions = [
  'C33', // 1
  'R24', // 2
  'H33', // 3
  'H33 R02', // 4
  'R12 C34', // 5
  'P32 C33', // 6
  'P33 P36', // 7
  'R12 R54', // 8
  'R21 H63 C01 / R00', // 9
  'H44 C46', // 10
  'E37', // 11
  'A48', // 12
  'R51 H02 C32 / R10 H21', // 13
  'R33 C01 H14 / R50 C16 / P32', // 14
  'R31 C02 G46', // 15
  'R52 H31 C30 / R43 C01', // 16
  'R31 C00 C01 / R13 H80 / C03 P30', // 17
  'R22 H42 C00 / R41 C32', // 18
  'R13 C20 H41 / C51 R23 / P30', // 19
  'C03 R32 G47 / C21 H31', // 20
];

describe('Formation campaign against the shipped WASM', () => {
  const pieces = ' PCRHEAG';
  let engine: import('../wasm/EngineBridge').EngineBridge;

  beforeAll(async () => {
    const { EngineBridge } = await import('../wasm/EngineBridge');
    const factory = (await import('wasm/xiangqiblast-engine.js')).default;
    const wasmBinary = fs.readFileSync(path.resolve(__dirname, '../../public/xiangqiblast-engine.wasm'));
    engine = new EngineBridge();
    engine.setModule(await factory({ wasmBinary }));
  });
  afterAll(() => engine?.destroy());

  function start(level: number) {
    const cfg = fs.readFileSync(path.resolve(__dirname, '../../public/levels/level_' + (1000 + level) + '.json'), 'utf8');
    expect(engine.init(1, level, level * 73856093 + 1, cfg)).toBe(0);
    expect(engine.setRecordBinding('01'.repeat(32), '02'.repeat(32), 1, 2)).toBe(true);
    expect(engine.formationPar).toBeGreaterThan(0);
  }

  solutions.forEach((line, index) => {
    it('earns three stars without items on level ' + (index + 1), () => {
      start(index + 1);
      for (const turn of line.split(' / ')) {
        let predicted: string[] = [];
        for (const [key, x, y] of turn.split(' ')) {
          const type = pieces.indexOf(key);
          const before = engine.getStateHash();
          predicted = engine.formationPreview(type, +x, +y).map(p =>
            [p.step, p.col, p.row, p.origin?.col, p.origin?.row, p.meeting].join());
          expect(engine.getStateHash()).toBe(before);
          expect(engine.formationPositions(type)).toContainEqual({ col: +x, row: +y });
          expect(engine.placePiece(type, +x, +y)).toBe(0);
        }
        expect(engine.confirmTurn()).toBe(0);
        const actual = [];
        for (let step = 0; step < engine.getResolveStepCount(); step++) {
          const source = engine.getResolveStep(step);
          const count = source.targetCount;
          for (let j = 0; j < count; j++) {
            const target = engine.getResolveTarget(step, j);
            if (target.enemyIndex >= 0) actual.push([step, target.col, target.row, source.col, source.row, source.pieceType===-1].join());
          }
        }
        expect(actual).toEqual(predicted);
      }
      expect(engine.getGameResult()).toBe(1);
      expect(engine.getTotalStars()).toBe(3);
      expect(engine.verifyRecord(engine.exportRecord()).valid).toBe(true);
    });
  });

  it('retries a blocked Horse after the Chariot frees its leg, including after restore', () => {
    start(4);
    expect(engine.formationPreview(4, 3, 3)).toEqual([]);
    expect(engine.placePiece(4, 3, 3)).toBe(0);
    const state = engine.exportState();
    start(2);
    expect(engine.importState(state)).toBe(true);
    expect(engine.formationPreview(3, 0, 2).map(p => p.step)).toEqual([0, 1, 1]);
  });

  it('reports a resisted attack separately without counting the statue as a kill', () => {
    start(1);
    const pos = engine.formationPositions(1).find(p=>p.col===3 && p.row===3);
    expect(pos).toBeDefined();
    expect(engine.placePiece(1,3,3)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    expect(engine.getResisted()).toContainEqual({before:0,origin:{col:3,row:3},target:{col:3,row:2}});
    expect(engine.getResolveStepCount()).toBe(0);
  });

  it('keeps the first cannon screen and stops at the first target beyond it', () => {
    start(17);
    const line = engine.getSkillRange(2, 4, 5, Camp.PLAYER).filter(p => p.col === 4 && p.row < 5);
    expect(line).toEqual([{ col: 4, row: 2 }]);
  });

  it('keeps the Elephant on its bank and the Advisor and General in their palace', () => {
    start(11);
    expect(engine.formationPositions(5).every(p => p.row >= 5)).toBe(true);
    expect(engine.getSkillRange(5, 3, 5, Camp.PLAYER)).toEqual(expect.arrayContaining([{ col: 5, row: 7 }]));
    expect(engine.getSkillRange(5, 3, 5, Camp.PLAYER).every(p => p.row >= 5)).toBe(true);
    for (const type of [6, 7]) {
      expect(engine.formationPositions(type).every(p => p.col >= 3 && p.col <= 5 && p.row >= 7)).toBe(true);
      expect(engine.getSkillRange(type, 3, 7, Camp.PLAYER)).toHaveLength(type === 6 ? 1 : 2);
    }
  });

  it('requires cooperation for the blocked Horse, missing screen and Horse screen puzzles', () => {
    for (const [level, types] of [[4, [4, 3, 1]], [6, [2, 1]], [10, [4, 2]]] as const) {
      start(level);
      for (const type of types) {
        for (const p of engine.formationPositions(type)) {
          start(level);
          expect(engine.placePiece(type, p.col, p.row)).toBe(0);
          expect(engine.confirmTurn()).toBe(0);
          expect(engine.getGameResult()).not.toBe(1);
        }
      }
    }
  });

  it('uses opposite forward directions and unlocks sideways captures across the river', () => {
    start(7);
    expect(engine.getSkillRange(1, 2, 5, Camp.PLAYER)).toEqual([{ col: 2, row: 4 }]);
    expect(engine.getSkillRange(1, 2, 4, Camp.ENEMY)).toEqual([{ col: 2, row: 5 }]);
    expect(engine.getSkillRange(1, 2, 4, Camp.PLAYER)).toHaveLength(3);
    expect(engine.getSkillRange(1, 2, 5, Camp.ENEMY)).toHaveLength(3);
  });

  it('charges a turn for skipping and ends the puzzle at the limit', () => {
    start(6);
    expect(engine.turnLimit).toBe(2);
    engine.skipTurn();
    expect(engine.getGameResult()).toBe(0);
    engine.skipTurn();
    expect(engine.getGameResult()).toBe(2);
  });

  it('ensures every hand piece across all 20 levels has legal attack range and tactical value without penalizing setup combos', () => {
    const NAME_TO_WASM: Record<string, PieceType> = {
      pawn: PieceType.PAWN,
      cannon: PieceType.CANNON,
      chariot: PieceType.CHARIOT,
      horse: PieceType.HORSE,
      elephant: PieceType.ELEPHANT,
      advisor: PieceType.ADVISOR,
      general: PieceType.GENERAL,
      soldier: PieceType.PAWN,
      city: PieceType.CITY,
      statue: PieceType.STATUE,
    };

    const levelsDir = path.resolve(__dirname, '../../engine/levels');
    for (let lv = 1; lv <= CAMPAIGN_LEVEL_COUNT; lv++) {
      const raw = JSON.parse(fs.readFileSync(path.join(levelsDir, `level_${1000 + lv}.json`), 'utf8')) as {
        board: { cols: number; rows: number };
        enemies: Array<{ type: string; col: number; row: number }>;
        obstacles: Array<{ type: string; col: number; row: number }>;
        handQueue: string[];
      };

      // Verify synced encrypted asset loads in WASM and matches board geometry
      start(lv);
      expect(engine.getBoardSize()).toEqual({ cols: raw.board.cols, rows: raw.board.rows });

      const targets = [
        ...raw.enemies,
        ...raw.obstacles.filter(o => o.type === 'city'),
      ];
      const hasEnemyGeneral = raw.enemies.some(e => e.type === 'general');
      const cc = Math.floor(raw.board.cols / 2);
      const inPlayerPalace = (c: number, r: number) =>
        c >= cc - 1 && c <= cc + 1 && r >= raw.board.rows - 3 && r <= raw.board.rows - 1;

      const uniqueHand = [...new Set(raw.handQueue)];
      for (const name of uniqueHand) {
        const pt = NAME_TO_WASM[name];
        const spec = engine.getUnitSpec(pt);
        expect(spec, `level ${lv} piece ${name} spec`).not.toBeNull();

        const positions = engine.formationPositions(pt);
        expect(positions.length, `level ${lv} piece ${name} has placement`).toBeGreaterThan(0);

        let maxRangeLen = 0;
        let hitsTargetDirectly = false;
        for (const pos of positions) {
          const range = engine.getSkillRange(pt, pos.col, pos.row, Camp.PLAYER);
          if (range.length > maxRangeLen) maxRangeLen = range.length;
          if (range.some(r => targets.some(tg => tg.col === r.col && tg.row === r.row))) {
            hitsTargetDirectly = true;
          }
        }

        // 1) Rule-impossible pieces (e.g. Elephant on 7-row boards) have 0 legal attack range everywhere
        expect(maxRangeLen, `level ${lv} ${name} must have >0 attack range`).toBeGreaterThan(0);

        // 2) Zone-locked pieces cannot cross river/palace even via multi-piece setups
        if (name === 'elephant') {
          const southTargets = targets.filter(tg => tg.row >= 5);
          expect(southTargets.length, `level ${lv} elephant needs south-bank target`).toBeGreaterThan(0);
          expect(hitsTargetDirectly, `level ${lv} elephant must reach a south-bank target`).toBe(true);
        } else if (name === 'advisor') {
          const palaceTargets = targets.filter(tg => inPlayerPalace(tg.col, tg.row));
          expect(palaceTargets.length, `level ${lv} advisor needs palace target`).toBeGreaterThan(0);
          expect(hitsTargetDirectly, `level ${lv} advisor must reach a palace target`).toBe(true);
        } else if (name === 'general') {
          const palaceTargets = targets.filter(tg => inPlayerPalace(tg.col, tg.row));
          expect(hasEnemyGeneral || (palaceTargets.length > 0 && hitsTargetDirectly),
            `level ${lv} general needs Kings Meeting or palace target`).toBe(true);
        } else {
          // 3) Free-placement pieces (pawn/horse/chariot/cannon) may rely on setup/screens (e.g. L2 cannon, L4 horse, L6 pawn)
          const killableExists = [...raw.enemies, ...raw.obstacles].some(tg => {
            const tSpec = engine.getUnitSpec(NAME_TO_WASM[tg.type]);
            return tSpec !== null && spec!.attack >= tSpec.defense;
          });
          expect(killableExists, `level ${lv} ${name} needs at least one breakable target`).toBe(true);
        }
      }
    }

    // Ensure key tactical designs were preserved rather than stripped to pass checks
    const readHand = (lv: number) =>
      (JSON.parse(fs.readFileSync(path.join(levelsDir, `level_${1000 + lv}.json`), 'utf8')) as { handQueue: string[] }).handQueue;
    expect(readHand(2)).toContain('cannon');
    expect(readHand(5).slice(0, 3)).toContain('general');
    expect(readHand(11).slice(0, 3)).toContain('elephant');
    expect(readHand(12).slice(0, 3)).toContain('advisor');
    expect(readHand(15).slice(0, 3)).toContain('general');
    expect(readHand(20).slice(0, 3)).toContain('general');
  });

  it('preserves Level 10 horse-cannon cooperation without locking a single unique solution', () => {
    const l10 = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../engine/levels/level_1010.json'), 'utf8')
    ) as { handQueue: string[] };
    expect(l10.handQueue.slice(0, 3)).toContain('horse');
    expect(l10.handQueue.slice(0, 3)).toContain('cannon');
    expect(l10.handQueue).not.toContain('elephant');

    // Two Horses alone (skipping Cannon) cannot clear Level 10 on Turn 1
    start(10);
    const activeHorseSpots = engine.formationPositions(PieceType.HORSE).filter(
      p => engine.formationPreview(PieceType.HORSE, p.col, p.row).length > 0
    );
    let twoHorseWins = 0;
    for (let i = 0; i < activeHorseSpots.length; i++) {
      for (let j = i + 1; j < activeHorseSpots.length; j++) {
        start(10);
        if (engine.placePiece(PieceType.HORSE, activeHorseSpots[i].col, activeHorseSpots[i].row) !== 0) continue;
        if (engine.placePiece(PieceType.HORSE, activeHorseSpots[j].col, activeHorseSpots[j].row) !== 0) continue;
        if (engine.confirmTurn() === 0 && engine.getGameResult() === 1) twoHorseWins++;
      }
    }
    expect(twoHorseWins).toBe(0);

    // At least one legal Horse + Cannon opening wins Level 10 without forcing a specific square
    start(10);
    const cannonSpots = engine.formationPositions(PieceType.CANNON);
    let horseCannonWins = 0;
    for (const hp of activeHorseSpots) {
      for (const cp of cannonSpots) {
        if (hp.col === cp.col && hp.row === cp.row) continue;
        start(10);
        if (engine.placePiece(PieceType.HORSE, hp.col, hp.row) !== 0) continue;
        if (engine.placePiece(PieceType.CANNON, cp.col, cp.row) !== 0) continue;
        if (engine.confirmTurn() === 0 && engine.getGameResult() === 1) {
          horseCannonWins++;
          break;
        }
      }
      if (horseCannonWins > 0) break;
    }
    expect(horseCannonWins).toBeGreaterThan(0);
  });

  it('ships matching v11 ruleset hash and populated git version in the browser WASM', () => {
    const expectedHash = createHash('sha256').update(RECORD_RULESET_ID).digest('hex');
    expect(engine.getRulesetHashHex()).toBe(expectedHash);
    expect(engine.getEngineVersion()).not.toBe('unknown');
    expect(engine.getEngineVersion().length).toBeGreaterThan(0);
  });
});
