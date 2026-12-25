import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { RECORD_RULESET_ID, RECORD_RULESET_HASH_HEX } from '../core/runBinding';
import { checkReplayCompatibility, parseXqbrRecord } from '../ui/controllers/ReplayController';
import { Camp, PieceType } from '../wasm/types';
import path from 'node:path';

vi.mock('../i18n', () => ({
  getLang: vi.fn().mockReturnValue('zh'),
  t: vi.fn((k: string) => k),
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
  'R02 H33', // 4
  'R12 C34', // 5
  'P32 C33', // 6
  'P22 P33 P24', // 7
  'R12 R54', // 8
  'R21 H63 C01 / R00', // 9
  'H44 C46', // 10
  'E37', // 11
  'A48', // 12
  'R51 C60 H32', // 13
  'C72 R42 H02 / C70 R33 P50', // 14
  'R31 C47 G46', // 15
  'H31 R52 C63 / R70', // 16
  'C71 R31 C73 / P60 H52', // 17
  'H42 R21 C10 / R70', // 18
  'R51 H64 C23 / R70', // 19
  'C73 R13 G49 / H21 C11 R52', // 20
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
    it('earns three stars without items and matches formationInspect parity on level ' + (index + 1), () => {
      start(index + 1);
      for (const turn of line.split(' / ')) {
        let predicted: string[] = [];
        let inspected: ReturnType<typeof engine.formationInspect> | null = null;
        for (const [key, x, y] of turn.split(' ')) {
          const type = pieces.indexOf(key);
          const before = engine.getStateHash();
          predicted = engine.formationPreview(type, +x, +y).map(p =>
            [p.step, p.col, p.row, p.origin?.col, p.origin?.row, p.meeting].join());
          inspected = engine.formationInspect(type, +x, +y);
          expect(engine.getStateHash()).toBe(before);
          expect(engine.formationPositions(type)).toContainEqual({ col: +x, row: +y });
          expect(engine.placePiece(type, +x, +y)).toBe(0);
        }
        expect(engine.confirmTurn()).toBe(0);
        const actual = [];
        const actualIntercepts = [];
        for (let step = 0; step < engine.getResolveStepCount(); step++) {
          const source = engine.getResolveStep(step);
          const count = source.targetCount;
          for (let j = 0; j < count; j++) {
            const target = engine.getResolveTarget(step, j);
            if (source.pieceType <= -100) {
              actualIntercepts.push([step, target.col, target.row, source.col, source.row, -source.pieceType - 100].join());
            } else if (target.enemyIndex >= 0) {
              actual.push([step, target.col, target.row, source.col, source.row, source.pieceType===-1].join());
            }
          }
        }
        expect(actual).toEqual(predicted);
        expect(inspected!.hits.map(h => [h.step, h.col, h.row, h.origin.col, h.origin.row, h.meeting].join())).toEqual(actual);
        expect(inspected!.intercepts.map(i => [i.step, i.col, i.row, i.attackerCol, i.attackerRow, i.attackerType].join())).toEqual(actualIntercepts);
      }
      expect(engine.getGameResult()).toBe(1);
      expect(engine.getTotalStars()).toBe(3);
      expect(engine.verifyRecord(engine.exportRecord()).valid).toBe(true);
    });
  });

  it.each([true, false])('level 5 consumes a shielded attack even after restore (Cannon first = %s)', cannonFirst => {
    start(5);
    const cannon = [PieceType.CANNON, 6, 0] as const;
    const chariot = [PieceType.CHARIOT, 1, 2] as const;
    const [first, second] = cannonFirst ? [cannon, chariot] : [chariot, cannon];
    expect(engine.placePiece(first[0], first[1], first[2])).toBe(0);
    const state = engine.exportState();
    start(1);
    expect(engine.importState(state)).toBe(true);
    expect(engine.placePiece(second[0], second[1], second[2])).toBe(0);

    const captures = [[1, 0], [0, 2], [3, 2]];
    if (!cannonFirst) captures.push([3, 0]);
    const last = [PieceType.GENERAL, 3, 6] as const;
    expect(engine.formationPreview(...last).map(p => [p.col, p.row])).toEqual(captures);
    expect(engine.formationInspect(...last).hits.map(p => [p.col, p.row])).toEqual(captures);
    expect(engine.placePiece(...last)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    expect(engine.getResisted()).toEqual(cannonFirst
      ? [{ before: 0, origin: { col: 6, row: 0 }, target: { col: 3, row: 0 } }] : []);
    expect(engine.getResolveStepCount()).toBe(cannonFirst ? 1 : 2);
    expect(engine.getResolveStep(0).pieceType).toBe(PieceType.CHARIOT);
    if (!cannonFirst) expect(engine.getResolveStep(1).pieceType).toBe(PieceType.CANNON);
    expect(engine.getCellCamp(3, 2)).toBe(Camp.NONE);
    expect(engine.getCellCamp(3, 0)).toBe(cannonFirst ? Camp.ENEMY : Camp.NONE);
    expect(engine.getGameResult()).toBe(cannonFirst ? 0 : 1);
    expect(engine.getScore()).toBe(cannonFirst ? 510 : 6410);
  });

  it.each([[13, 'R51 H32 C60'], [17, 'C71 R31 C73 / H52 P60']] as const)(
    'does not retry a Horse that already struck a shield in level %i', (level, line) => {
      start(level);
      for (const turn of line.split(' / ')) {
        for (const [key, x, y] of turn.split(' ')) {
          expect(engine.placePiece(pieces.indexOf(key), +x, +y)).toBe(0);
        }
        expect(engine.confirmTurn()).toBe(0);
      }
      expect(engine.getResisted()).toHaveLength(1);
      expect(engine.getGameResult()).not.toBe(1);
    },
  );

  it('retries a blocked Horse when unsealed and clears safely when Chariot leads, including after restore', () => {
    // Under Scheme D, placing Horse(3,3) directly before clearing (3,2) exposes it to soldier(3,2)
    start(4);
    expect(engine.formationInspect(4, 3, 3).intercepts).toHaveLength(1);
    // Unsealed Horse(3,3) waits while its leg is blocked, survives save/restore, and retries after R(0,2) clears (3,2)
    engine.setUnsealed(true);
    expect(engine.getUnsealed()).toBe(true);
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

  it('level 16 previews two guards on one ray and takes both in a single shot before the Chariot', () => {
    start(16);
    const shot = [PieceType.CANNON, 5, 5] as const;
    const expected = [[5, 1, 0], [5, 0, 0]];
    expect(engine.formationPreview(...shot).map(h => [h.col, h.row, h.step])).toEqual(expected);
    expect(engine.formationInspect(...shot).hits.map(h => [h.col, h.row, h.step])).toEqual(expected);
    expect(engine.placePiece(...shot)).toBe(0);
    expect(engine.placePiece(PieceType.CHARIOT, 0, 0)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    expect(engine.getCellCamp(5, 3)).toBe(Camp.ENEMY);
    expect(engine.getResolveStepCount()).toBe(2);
    expect(engine.getResolveStep(0)).toMatchObject({ pieceType: PieceType.CANNON, targetCount: 2 });
    expect(engine.getResolveTarget(0, 0)).toMatchObject({ col: 5, row: 1 });
    expect(engine.getResolveTarget(0, 1)).toMatchObject({ col: 5, row: 0 });
    expect(engine.getResolveStep(1)).toMatchObject({ pieceType: PieceType.CHARIOT, targetCount: 1 });
    expect(engine.getTotalStars()).toBe(3);
    expect(engine.verifyRecord(engine.exportRecord()).valid).toBe(true);
  });

  it.each([0, 1])('fires through gaps, stops at the next statue, and protects the screen (par=%i)', par => {
    const config = JSON.stringify({
      levelId: 1001, board: { rows: 7, cols: 7 }, par,
      enemies: [2, 4, 6].map(col => ({ type: 'soldier', col, row: 4 })),
      obstacles: [1, 5].map(col => ({ type: 'statue', col, row: 4 })),
      handQueue: ['cannon', 'pawn', 'pawn'],
    });
    expect(engine.init(1, 1, 42, config)).toBe(0);
    expect(engine.getSkillRange(PieceType.CANNON, 0, 4, Camp.PLAYER).map(p => p.col)).toEqual([2, 3, 4, 5]);
    expect(engine.placePiece(PieceType.CANNON, 0, 4)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    expect(engine.getResolveStepCount()).toBe(1);
    expect(engine.getResolveStep(0).targetCount).toBe(3);
    expect([1, 2, 4, 5, 6].map(x => engine.getCellCamp(x, 4)))
      .toEqual([Camp.ENEMY, Camp.NONE, Camp.NONE, Camp.NONE, Camp.ENEMY]);
  });

  it.each([0, 1])('a shield stops only its ray even when another ray removes the last guard (par=%i)', par => {
    const config = JSON.stringify({
      levelId: 1001, board: { rows: 7, cols: 7 }, par,
      enemies: [{ type: 'general', col: 3, row: 0 }, { type: 'soldier', col: 6, row: 0 },
        { type: 'advisor', col: 0, row: 3 }, { type: 'soldier', col: 0, row: 6 }],
      obstacles: [{ type: 'statue', col: 1, row: 0 }, { type: 'statue', col: 0, row: 1 }],
      handQueue: ['cannon', 'pawn', 'pawn'],
    });
    expect(engine.init(1, 1, 42, config)).toBe(0);
    const shot = [PieceType.CANNON, 0, 0] as const;
    expect(engine.getSkillRange(...shot, Camp.PLAYER).filter(p => p.row === 0).map(p => p.col)).toEqual([2, 3]);
    if (par) expect(engine.formationInspect(...shot).hits.map(p => [p.col, p.row])).toEqual([[0, 3], [0, 6]]);
    expect(engine.placePiece(...shot)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    expect(engine.getResisted()).toEqual([{ before: 0, origin: { col: 0, row: 0 }, target: { col: 3, row: 0 } }]);
    expect(engine.getResolveStepCount()).toBe(1);
    expect(engine.getResolveStep(0).targetCount).toBe(2);
    expect(engine.getCellCamp(3, 0)).toBe(Camp.ENEMY);
    expect(engine.getCellCamp(6, 0)).toBe(Camp.ENEMY);
    expect(engine.getGameResult()).not.toBe(1);
  });

  it('level 17 uses the city as screen and stops at the statue beyond it', () => {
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

  it('verifies Level 7 dynamic threats and cross-river sideways captures', () => {
    start(7);
    // Placing directly at (3,3) gets intercepted by enemy soldier at (3,2)
    const direct = engine.formationInspect(PieceType.PAWN, 3, 3);
    expect(direct.intercepts).toEqual([
      { col: 3, row: 3, attackerCol: 3, attackerRow: 2, attackerType: PieceType.PAWN, step: 0 },
    ]);
    expect(direct.hits).toEqual([]);
    // Flanking from (2,2) removes (3,2), rescuing (3,3) and allowing sideways sweep
    expect(engine.placePiece(PieceType.PAWN, 2, 2)).toBe(0);
    const rescued = engine.formationInspect(PieceType.PAWN, 3, 3);
    expect(rescued.intercepts).toEqual([]);
    expect(rescued.hits.length).toBeGreaterThanOrEqual(3);
  });

  it('matches inspect and resolution on intentional sacrifice (Level 14 Turn 2 bait)', () => {
    start(14);
    expect(engine.placePiece(PieceType.CANNON, 7, 2)).toBe(0);
    expect(engine.placePiece(PieceType.CHARIOT, 4, 2)).toBe(0);
    expect(engine.placePiece(PieceType.HORSE, 0, 2)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    // Turn 2: Cannon(7,0) is threatened by enemy Chariot(6,0) and intercepted first
    const insp = engine.formationInspect(PieceType.CANNON, 7, 0);
    expect(insp.intercepts.length).toBe(1);
    expect(engine.placePiece(PieceType.CANNON, 7, 0)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    let actualIntercepts = 0;
    for (let s = 0; s < engine.getResolveStepCount(); s++) {
      if (engine.getResolveStep(s).pieceType <= -100) actualIntercepts++;
    }
    expect(actualIntercepts).toBe(insp.intercepts.length);
  });

  it('ships matching current ruleset hash and populated git version in the browser WASM', () => {
    const expectedHash = createHash('sha256').update(RECORD_RULESET_ID).digest('hex');
    expect(engine.getRulesetHashHex()).toBe(expectedHash);
    expect(engine.getEngineVersion()).not.toBe('unknown');
    expect(engine.getEngineVersion().length).toBeGreaterThan(0);
  });

  it('maintains 3-way consistency across danger points, exact inspect, and confirmTurn across all 20 levels (~3146 candidates)', () => {
    let totalCandidates = 0;
    for (let lv = 1; lv <= CAMPAIGN_LEVEL_COUNT; lv++) {
      const tokensList = solutions[lv - 1].split(' / ');
      // Rebuild stage prefixes up to every piece placement in each turn
      for (let ti = 0; ti < tokensList.length; ti++) {
        const toks = tokensList[ti].split(' ');
        for (let stepIdx = 0; stepIdx < toks.length; stepIdx++) {
          const placedThisTurn = toks.slice(0, stepIdx);
          start(lv);
          // Replay earlier turns
          for (let ptTurn = 0; ptTurn < ti; ptTurn++) {
            for (const tok of tokensList[ptTurn].split(' ')) {
              expect(engine.placePiece(pieces.indexOf(tok[0]), +tok[1], +tok[2])).toBe(0);
            }
            expect(engine.confirmTurn()).toBe(0);
          }
          // Replay placed pieces so far this turn
          for (const tok of placedThisTurn) {
            expect(engine.placePiece(pieces.indexOf(tok[0]), +tok[1], +tok[2])).toBe(0);
          }
          const stageSnap = engine.exportState();
          const inHand = [...new Set(engine.getHand())];
          for (const candType of inHand) {
            expect(engine.importState(stageSnap)).toBe(true);
            const legal = engine.formationPositions(candType);
            if (legal.length === 0) continue;
            const dangerSet = new Set(
              engine.formationInspect(candType, -1, -1).danger.map(p => `${p.col},${p.row}`),
            );
            for (const pos of legal) {
              totalCandidates++;
              expect(engine.importState(stageSnap)).toBe(true);
              const exact = engine.formationInspect(candType, pos.col, pos.row);
              const exactSelf = exact.intercepts.some(it => it.col === pos.col && it.row === pos.row);
              expect(engine.placePiece(candType, pos.col, pos.row)).toBe(0);
              expect(engine.confirmTurn()).toBe(0);
              let actualSelf = false;
              for (let s = 0; s < engine.getResolveStepCount(); s++) {
                const st = engine.getResolveStep(s);
                if (st.pieceType <= -100) {
                  for (let j = 0; j < st.targetCount; j++) {
                    const tgt = engine.getResolveTarget(s, j);
                    if (tgt.col === pos.col && tgt.row === pos.row) actualSelf = true;
                  }
                }
              }
              const key = `${pos.col},${pos.row}`;
              expect(exactSelf, `L${lv} T${ti} step${stepIdx} type${candType} @(${key}) exact vs actual`).toBe(actualSelf);
              expect(dangerSet.has(key), `L${lv} T${ti} step${stepIdx} type${candType} @(${key}) danger vs actual`).toBe(actualSelf);
            }
          }
        }
      }
    }
    expect(totalCandidates).toBeGreaterThan(2500);
  }, 60_000);

  it('prevents cross-turn exhausted/step residue on L4 and L14 and catches L8/L14/L18 danger cases', () => {
    // 1) L4 T1 Horse(3,3) intercepted by Soldier(3,2); T2 0 placed must NOT show Soldier(3,2) exhausted or skip (3,3) danger
    start(4);
    expect(engine.placePiece(PieceType.HORSE, 3, 3)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    const l4T2 = engine.formationInspect(PieceType.PAWN, -1, -1);
    expect(l4T2.exhausted).toEqual([]);
    expect(l4T2.intercepts).toEqual([]);
    expect(l4T2.danger).toContainEqual({ col: 3, row: 3 });
    expect(engine.placePiece(PieceType.PAWN, 3, 3)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    expect(engine.getResolveStep(0).pieceType).toBeLessThanOrEqual(-100);

    // 2) L14 T1 Cannon(1,5) intercepted by Chariot(1,0); T2 must NOT leak exhausted Chariot(1,0)
    start(14);
    expect(engine.placePiece(PieceType.CANNON, 1, 5)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    const l14T2 = engine.formationInspect(PieceType.PAWN, -1, -1);
    expect(l14T2.exhausted).toEqual([]);
    expect(l14T2.danger).toContainEqual({ col: 1, row: 5 });

    // 3) L8: place R(1,2) then select R -> (1,1) MUST be in danger (blocks R(1,2), Soldier(1,0) eats (1,1))
    start(8);
    expect(engine.placePiece(PieceType.CHARIOT, 1, 2)).toBe(0);
    expect(engine.formationInspect(PieceType.CHARIOT, -1, -1).danger).toContainEqual({ col: 1, row: 1 });

    // 4) L14: place C(7,2) + R(4,2) then select H -> the Cannon clears the City and Soldier before the Horse acts
    start(14);
    expect(engine.placePiece(PieceType.CANNON, 7, 2)).toBe(0);
    expect(engine.placePiece(PieceType.CHARIOT, 4, 2)).toBe(0);
    const horseDanger = engine.formationInspect(PieceType.HORSE, -1, -1).danger;
    expect(horseDanger).not.toContainEqual({ col: 2, row: 3 });
    expect(horseDanger).toContainEqual({ col: 1, row: 3 });
    expect(engine.formationInspect(PieceType.HORSE, 2, 3).intercepts).toEqual([]);
    expect(engine.placePiece(PieceType.HORSE, 2, 3)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    expect(engine.getCellCamp(2, 3)).toBe(Camp.PLAYER);
    expect(engine.getCellCamp(2, 2)).toBe(Camp.NONE);

    // 5) L18: place H(4,2) then select R -> (2,2),(3,2),(5,2),(6,2) NOT in danger for R, while H(4,2) becomes doomed
    start(18);
    expect(engine.placePiece(PieceType.HORSE, 4, 2)).toBe(0);
    const l18Danger = engine.formationInspect(PieceType.CHARIOT, -1, -1).danger;
    for (const c of [2, 3, 5, 6]) {
      expect(l18Danger).not.toContainEqual({ col: c, row: 2 });
    }
    const hover22 = engine.formationInspect(PieceType.CHARIOT, 2, 2);
    expect(hover22.intercepts.some(it => it.col === 4 && it.row === 2)).toBe(true);
    expect(hover22.intercepts.some(it => it.col === 2 && it.row === 2)).toBe(false);
  });

  it('verifies real v11 legacy WASM saves and replays against current engine compatibility policy', async () => {
    const prodWasmPath = path.resolve(__dirname, '../../../loongclan/production_wasm/xiangqiblast-engine.wasm');
    if (!fs.existsSync(prodWasmPath)) return;
    const wasmBytes = fs.readFileSync(prodWasmPath);
    let mem!: WebAssembly.Memory;
    const inst = await WebAssembly.instantiate(wasmBytes, {
      env: {
        emscripten_asm_const_int: () => 0,
        platform_store_js: () => {},
        platform_load_js: () => 0,
        emscripten_notify_memory_growth: () => {},
      },
      wasi_snapshot_preview1: {
        proc_exit: () => {},
      },
    });
    const ex = inst.instance.exports as Record<string, (...args: number[]) => number>;
    mem = (inst.instance.exports as { memory: WebAssembly.Memory }).memory;
    ex._initialize();

    const allocStr = (s: string) => {
      const b = Buffer.from(s + '\0', 'utf8');
      const p = ex.malloc(b.length);
      new Uint8Array(mem.buffer).set(b, p);
      return p;
    };
    const oldInit = (mode: string, lv: number, cfg: string, seed: number) => {
      const pm = allocStr(mode), pc = allocStr(cfg);
      const rc = ex.engine_init(pm, lv, pc, seed);
      ex.free(pm); ex.free(pc);
      return rc;
    };
    const oldBind = () => {
      const pu = allocStr('01'.repeat(32)), pn = allocStr('02'.repeat(32));
      const rc = ex.engine_set_record_binding(pu, pn, 1, 0, 2, 0);
      ex.free(pu); ex.free(pn);
      return rc;
    };
    const oldExportState = () => {
      const pp = ex.malloc(4), pl = ex.malloc(4);
      ex.engine_export_state(pp, pl);
      const dv = new DataView(mem.buffer);
      const ptr = dv.getUint32(pp, true), len = dv.getUint32(pl, true);
      const bytes = new Uint8Array(mem.buffer, ptr, len).slice();
      ex.engine_free_buffer(ptr);
      ex.free(pp); ex.free(pl);
      return bytes;
    };
    const oldExportRecord = () => {
      const pl = ex.malloc(4);
      const ptr = ex.engine_export_record(pl);
      const len = new DataView(mem.buffer).getUint32(pl, true);
      const bytes = new Uint8Array(mem.buffer, ptr, len).slice();
      ex.engine_free_buffer(ptr);
      ex.free(pl);
      return bytes;
    };
    const oldImportState = (bytes: Uint8Array) => {
      const p = ex.malloc(bytes.length);
      new Uint8Array(mem.buffer).set(bytes, p);
      const rc = ex.engine_import_state_v4(p, bytes.length);
      ex.free(p);
      return rc;
    };

    // A) Legacy v13 Endless save: v11 restores it, current restores locally + flags legacy, cannot impersonate current
    expect(oldInit('endless', 1, '', 8)).toBe(0);
    expect(oldBind()).toBe(1);
    const v13EndlessState = oldExportState();
    expect(v13EndlessState[0]).toBe(13);
    expect(oldImportState(v13EndlessState)).toBe(1);

    expect(engine.importState(v13EndlessState)).toBe(true);
    expect(engine.isLegacyRecord()).toBe(true);
    expect(engine.formationPar).toBe(0);
    expect(engine.placePiece(6, 3, 0)).toBe(0);
    expect(engine.confirmTurn()).toBe(0);
    engine.forceVictory();
    const resumedRecord = engine.exportRecord();
    expect(engine.verifyRecord(resumedRecord).valid).toBe(false);

    // B) Legacy v13 Campaign L4 & L7 saves: v11 restores both, current safely rejects (even if version byte is spoofed 13->14)
    const levelsDir = path.resolve(__dirname, '../../engine/levels');
    const l4Cfg = fs.readFileSync(path.join(levelsDir, 'level_1004.json'), 'utf8');
    expect(oldInit('campaign', 4, l4Cfg, 42)).toBe(0);
    expect(oldBind()).toBe(1);
    expect(oldExportState()[0]).toBe(13);
    expect(engine.importState(oldExportState())).toBe(false);

    const oldL7Cfg = JSON.stringify({
      levelId: 1007, board: { rows: 7, cols: 7 }, par: 1,
      enemies: [
        { type: 'soldier', col: 3, row: 2 }, { type: 'soldier', col: 2, row: 3 },
        { type: 'soldier', col: 4, row: 3 }, { type: 'soldier', col: 3, row: 5 },
      ],
      handQueue: ['pawn', 'pawn', 'pawn'],
    });
    expect(oldInit('campaign', 7, oldL7Cfg, 42)).toBe(0);
    expect(oldBind()).toBe(1);
    const v13L7State = oldExportState();
    expect(oldImportState(v13L7State)).toBe(1);
    expect(engine.importState(v13L7State)).toBe(false);
    const spoofedL7 = v13L7State.slice();
    spoofedL7[0] = 14;
    expect(engine.importState(spoofedL7)).toBe(false);

    // C) Legacy v11 replays (L4 H33 R02 3-star + Endless win): recognized as unplayable legacy_ruleset, not current
    expect(oldInit('campaign', 4, l4Cfg, 4 * 73856093 + 1)).toBe(0);
    expect(oldBind()).toBe(1);
    expect(ex.engine_place_piece(PieceType.HORSE, 3, 3)).toBe(0);
    expect(ex.engine_place_piece(PieceType.CHARIOT, 0, 2)).toBe(0);
    expect(ex.engine_confirm_turn()).toBe(0);
    expect(ex.engine_get_game_result()).toBe(1);
    expect(ex.engine_get_total_stars()).toBe(3);
    const l4OldRecord = oldExportRecord();
    const l4Parsed = parseXqbrRecord(Buffer.from(l4OldRecord).toString('base64'));
    expect(l4Parsed).not.toBeNull();
    expect(checkReplayCompatibility(l4Parsed, RECORD_RULESET_HASH_HEX)).toEqual({
      playable: false,
      reason: 'legacy_ruleset',
    });

    expect(oldInit('endless', 1, '', 8)).toBe(0);
    expect(oldBind()).toBe(1);
    expect(ex.engine_place_piece(6, 3, 0)).toBe(0);
    expect(ex.engine_confirm_turn()).toBe(0);
    expect(ex.engine_place_piece(4, 1, 2)).toBe(0);
    expect(ex.engine_confirm_turn()).toBe(0);
    expect(ex.engine_get_game_result()).toBe(1);
    const endlessOldRecord = oldExportRecord();
    const endlessParsed = parseXqbrRecord(Buffer.from(endlessOldRecord).toString('base64'));
    expect(checkReplayCompatibility(endlessParsed, RECORD_RULESET_HASH_HEX)).toEqual({
      playable: false,
      reason: 'legacy_ruleset',
    });
  });
});
