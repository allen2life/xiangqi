import { Application, Container, Graphics, Text } from 'pixi.js';
import { CONFIG } from '../config';
import gsap from 'gsap';
import { Camp, GamePhase, GameResult, PieceType, type Point, type ResolveStep } from '../core/types';
import { BoardRenderer } from '../renderers/BoardRenderer';
import { PieceRenderer } from '../renderers/PieceRenderer';
import { IntersectionRenderer, type PreviewTargetMarker } from '../renderers/IntersectionRenderer';
import { SkillEffectPlayer } from '../effects/SkillEffectPlayer';
import { SHATTER_THEME } from '../effects/themes/ShatterTheme';
import { CharacterShatterPool } from '../effects/CharacterShatterPool';
import { AudioManager, PIECE_HIT_SOUNDS, PIECE_LAUNCH_SOUNDS, getPentatonicRate } from '../audio/AudioManager';
import { WasmTurnManager, type PieceObj } from '../wasm/WasmTurnManager';
import { logicalToScreen, screenToLogical, screenToLogicalMagnetic, setBoardParams } from '../utils/coord';
import { Layout } from '../ui/Layout';
import { renderNow } from '../utils/renderLoop';
import {
  ENEMY_KIND_TO_CORE,
  toEngineConfigJson,
  type AuthorRecord,
  type EditSubMode,
  type MakerEnemyKind,
  type MakerMode,
  type MakerObstacleKind,
  type PuzzleSpec,
} from './types';

export interface MakerSceneCallbacks {
  onPuzzleEdited: (next: PuzzleSpec) => void;
  onBattleStateChanged: (info: {
    hand: PieceObj[];
    selectedIndex: number;
    placedCount: number;
    maxPieces: number;
    turnCount: number;
    maxTurns: number;
    canConfirm: boolean;
    canUndo: boolean;
    isAnimating: boolean;
    enemyRemaining: number;
  }) => void;
  onBattleFinished: (outcome: { won: boolean; record: AuthorRecord }) => void;
  onToast: (msgKey: string, params?: Record<string, string | number>) => void;
  onDragRemoveHint: (visible: boolean) => void;
}

interface EditUnitRef {
  kind: 'enemy' | 'obstacle';
  index: number;
  id: string;
  col: number;
  row: number;
}

export class MakerScene {
  private app: Application;
  private cb: MakerSceneCallbacks;

  private rootLayer = new Container();
  private boardLayer = new Container();
  private pieceLayer = new Container();
  private overlayLayer = new Container();
  private fxLayer = new Container();

  private boardRenderer = new BoardRenderer();
  private intersectionRenderer = new IntersectionRenderer();
  private pieceRenderer = new PieceRenderer();
  private shatterPool = new CharacterShatterPool();
  private effectPlayer: SkillEffectPlayer;

  private editSelectionGfx = new Graphics();
  private editGhostGfx = new Graphics();

  private mode: MakerMode = 'edit';
  private editSubMode: EditSubMode = 'tweak';
  private activePaletteTool: MakerEnemyKind | MakerObstacleKind | 'erase' = 'soldier';

  private puzzle!: PuzzleSpec;
  private editUnits: EditUnitRef[] = [];
  private selectedEditUnit: EditUnitRef | null = null;
  private draggingEditUnit: EditUnitRef | null = null;
  private dragStartScreen: { x: number; y: number } | null = null;
  private dragMoved = false;

  private tm: WasmTurnManager | null = null;
  private isAnimating = false;
  private inputEnabled = true;
  private hoverPoint: Point | null = null;
  private battleTurnsUsed = 0;
  private battlePiecesUsed = 0;

  constructor(app: Application, callbacks: MakerSceneCallbacks) {
    this.app = app;
    this.cb = callbacks;

    this.effectPlayer = new SkillEffectPlayer(SHATTER_THEME, this.shatterPool);
    this.effectPlayer.setShakeTarget(this.rootLayer);

    this.boardLayer.addChild(this.boardRenderer.container);
    this.boardLayer.addChild(this.intersectionRenderer.belowContainer);
    this.pieceLayer.addChild(this.pieceRenderer.container);
    this.overlayLayer.addChild(this.intersectionRenderer.container);
    this.overlayLayer.addChild(this.editSelectionGfx);
    this.overlayLayer.addChild(this.editGhostGfx);

    this.rootLayer.addChild(this.boardLayer, this.pieceLayer, this.overlayLayer, this.fxLayer);
    this.app.stage.addChild(this.rootLayer);

    this.bindCanvasEvents();
  }

  private clearAllIntersections(): void {
    this.intersectionRenderer.clearHover();
    this.intersectionRenderer.clearPreviewMarkers();
    this.intersectionRenderer.clearAllSkillRanges();
    this.intersectionRenderer.clearEnemyThreat();
    this.intersectionRenderer.showValidPlacements([]);
    this.intersectionRenderer.showFormationDangerPoints([]);
  }

  setActive(active: boolean): void {
    this.inputEnabled = active;
    this.rootLayer.visible = active;
    if (!active) {
      this.stopAnimations();
      this.hoverPoint = null;
      this.draggingEditUnit = null;
      this.selectedEditUnit = null;
      this.clearAllIntersections();
      document.querySelectorAll('.bonus-title-overlay').forEach((el) => el.remove());
    }
    renderNow();
  }

  setEditSubMode(sub: EditSubMode): void {
    this.editSubMode = sub;
    this.selectedEditUnit = null;
    if (this.puzzle) {
      this.layoutBoard(this.puzzle.cols, this.puzzle.rows);
      this.renderEditBoard();
    }
  }

  setPaletteTool(tool: MakerEnemyKind | MakerObstacleKind | 'erase'): void {
    this.activePaletteTool = tool;
    this.selectedEditUnit = null;
    this.drawEditOverlay();
    renderNow();
  }

  enterEdit(puzzle: PuzzleSpec): void {
    AudioManager.getInstance().stop('victory');
    AudioManager.getInstance().restoreBgm();
    this.stopAnimations();
    this.mode = 'edit';
    this.tm = null;
    this.puzzle = puzzle;
    this.selectedEditUnit = null;
    this.draggingEditUnit = null;
    this.hoverPoint = null;
    this.clearAllIntersections();
    this.layoutBoard(puzzle.cols, puzzle.rows);
    this.renderEditBoard();
  }

  enterBattle(mode: 'trial' | 'challenge', puzzle: PuzzleSpec): void {
    AudioManager.getInstance().stop('victory');
    AudioManager.getInstance().restoreBgm();
    this.stopAnimations();
    this.mode = mode;
    this.puzzle = puzzle;
    this.selectedEditUnit = null;
    this.draggingEditUnit = null;
    this.hoverPoint = null;
    this.editSelectionGfx.clear();
    this.editGhostGfx.clear();

    this.battleTurnsUsed = 0;
    this.battlePiecesUsed = 0;

    const configJson = toEngineConfigJson(puzzle);
    this.tm = new WasmTurnManager(9001, puzzle.seed || 1, configJson);

    this.layoutBoard(puzzle.cols, puzzle.rows);
    this.renderBattleBoard();
    if (this.tm.hand.length > 0) {
      this.selectHandIndex(0);
    } else {
      this.emitBattleState();
    }
  }

  resize(): void {
    if (!this.puzzle) return;
    this.layoutBoard(this.puzzle.cols, this.puzzle.rows);
    if (this.mode === 'edit') {
      this.renderEditBoard();
    } else {
      this.renderBattleBoard();
      this.refreshBattleHighlights();
    }
  }

  private layoutBoard(cols: number, rows: number): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const isNarrow = w < 520;
    const topReserve = this.mode === 'edit' ? (isNarrow ? 156 : 164) : (isNarrow ? 132 : 144);
    const botReserve = this.mode === 'edit'
      ? (this.editSubMode === 'free' ? (isNarrow ? 186 : 184) : (isNarrow ? 150 : 154))
      : (isNarrow ? 176 : 178);

    const availW = Math.min(w - (isNarrow ? 24 : 80), 540);
    const availH = Math.max(190, h - topReserve - botReserve);

    const cellW = availW / (cols + 0.35);
    const cellH = availH / (rows + 0.35);
    const cell = Math.max(26, Math.min(64, Math.floor(Math.min(cellW, cellH))));

    const gridW = cell * (cols - 1);
    const gridH = cell * (rows - 1);
    const originX = Math.round((w - gridW) / 2);
    const originY = Math.round(topReserve + (availH - gridH) / 2);

    Layout.cellSize = cell;
    Layout.boardOrigin = { x: originX, y: originY };
    Layout.boardCols = cols;
    Layout.boardRows = rows;

    setBoardParams(originX, originY, cell, cols, rows);
    this.boardRenderer.draw(cols, rows);
  }

  // ── Edit Mode ──────────────────────────────────────────────────────

  private renderEditBoard(): void {
    this.pieceRenderer.clear();
    this.editUnits = [];

    const hasGeneral = this.puzzle.enemies.some((e) => e.type === 'general');
    const guards = this.puzzle.enemies.filter((e) => e.type !== 'general');

    this.puzzle.obstacles.forEach((o, i) => {
      const id = `obs_${i}`;
      this.editUnits.push({ kind: 'obstacle', index: i, id, col: o.col, row: o.row });
      this.pieceRenderer.addPiece({
        id,
        pieceType: o.type === 'city' ? PieceType.CITY : PieceType.STATUE,
        position: { col: o.col, row: o.row },
        alive: true,
        active: true,
        camp: Camp.ENEMY,
        isCity: o.type === 'city',
        isStatue: o.type === 'statue',
      });
    });

    this.puzzle.enemies.forEach((e, i) => {
      const id = `enemy_${i}`;
      this.editUnits.push({ kind: 'enemy', index: i, id, col: e.col, row: e.row });
      this.pieceRenderer.addPiece({
        id,
        pieceType: ENEMY_KIND_TO_CORE[e.type],
        position: { col: e.col, row: e.row },
        alive: true,
        active: true,
        camp: Camp.ENEMY,
        isCity: false,
        isStatue: false,
        isShielded: e.type === 'general' && guards.length > 0,
        isRoyalGuard: hasGeneral && e.type !== 'general',
      });
    });

    this.drawEditOverlay();
    renderNow();
  }

  private drawEditOverlay(ghostPos?: Point | null): void {
    this.editSelectionGfx.clear();
    this.editGhostGfx.clear();
    if (this.mode !== 'edit') return;

    const r = Layout.pieceRadius;
    if (this.selectedEditUnit) {
      const p = logicalToScreen(this.selectedEditUnit.col, this.selectedEditUnit.row);
      this.editSelectionGfx
        .circle(p.x, p.y, r + 5)
        .stroke({ width: 3, color: 0xffd700, alpha: 0.95 })
        .circle(p.x, p.y, r + 10)
        .stroke({ width: 1.5, color: 0xffd700, alpha: 0.38 });
    }

    if (ghostPos) {
      const occupied = this.isEditCellOccupied(ghostPos.col, ghostPos.row, this.draggingEditUnit);
      const p = logicalToScreen(ghostPos.col, ghostPos.row);
      const color = occupied ? 0xef5350 : 0x2ecc71;
      this.editGhostGfx
        .circle(p.x, p.y, r + 2)
        .fill({ color, alpha: 0.18 })
        .stroke({ width: 2.5, color, alpha: 0.9 });
    }
  }

  private isEditCellOccupied(col: number, row: number, ignore?: EditUnitRef | null): boolean {
    return this.editUnits.some(
      (u) => u.col === col && u.row === row && (!ignore || u.id !== ignore.id),
    );
  }

  private findEditUnitAt(col: number, row: number): EditUnitRef | undefined {
    return this.editUnits.find((u) => u.col === col && u.row === row);
  }

  private moveEditUnit(unit: EditUnitRef, col: number, row: number): void {
    if (unit.col === col && unit.row === row) return;
    if (this.isEditCellOccupied(col, row, unit)) return;
    const next: PuzzleSpec = {
      ...this.puzzle,
      enemies: this.puzzle.enemies.map((e) => ({ ...e })),
      obstacles: this.puzzle.obstacles.map((o) => ({ ...o })),
      hand: [...this.puzzle.hand],
    };
    if (unit.kind === 'enemy') {
      next.enemies[unit.index].col = col;
      next.enemies[unit.index].row = row;
    } else {
      next.obstacles[unit.index].col = col;
      next.obstacles[unit.index].row = row;
    }
    AudioManager.getInstance().play('place');
    this.puzzle = next;
    this.selectedEditUnit = null;
    this.renderEditBoard();
    const movedContainer = this.pieceRenderer.getContainerAt(col, row);
    if (movedContainer && !this.effectPlayer.reduced) {
      gsap.fromTo(movedContainer.scale, { x: 1.22, y: 1.22 }, { x: 1, y: 1, duration: 0.18, ease: 'back.out(2.5)' });
    }
    this.cb.onPuzzleEdited(next);
  }

  private addEditPiece(tool: MakerEnemyKind | MakerObstacleKind, col: number, row: number): void {
    if (this.isEditCellOccupied(col, row)) return;
    const next: PuzzleSpec = {
      ...this.puzzle,
      enemies: this.puzzle.enemies.map((e) => ({ ...e })),
      obstacles: this.puzzle.obstacles.map((o) => ({ ...o })),
      hand: [...this.puzzle.hand],
    };
    if (tool === 'city' || tool === 'statue') {
      if (next.obstacles.length >= 12) return;
      next.obstacles.push({ type: tool, col, row });
    } else {
      if (next.enemies.length >= 16) return;
      if (tool === 'general' && next.enemies.some((e) => e.type === 'general')) return;
      next.enemies.push({ type: tool, col, row });
    }
    AudioManager.getInstance().play('place');
    this.puzzle = next;
    this.renderEditBoard();
    const added = this.pieceRenderer.getContainerAt(col, row);
    if (added && !this.effectPlayer.reduced) {
      gsap.fromTo(added.scale, { x: 0.4, y: 0.4 }, { x: 1, y: 1, duration: 0.2, ease: 'back.out(2.4)' });
    }
    this.cb.onPuzzleEdited(next);
  }

  private removeEditUnit(unit: EditUnitRef): void {
    const next: PuzzleSpec = {
      ...this.puzzle,
      enemies: this.puzzle.enemies.map((e) => ({ ...e })),
      obstacles: this.puzzle.obstacles.map((o) => ({ ...o })),
      hand: [...this.puzzle.hand],
    };
    if (unit.kind === 'enemy') {
      next.enemies.splice(unit.index, 1);
    } else {
      next.obstacles.splice(unit.index, 1);
    }
    AudioManager.getInstance().play('place');
    this.puzzle = next;
    this.selectedEditUnit = null;
    this.renderEditBoard();
    this.cb.onPuzzleEdited(next);
  }

  // ── Battle Mode (Trial & Challenge) ────────────────────────────────

  private renderBattleBoard(): void {
    if (!this.tm) return;
    this.pieceRenderer.clear();
    const allUnits = [
      ...this.tm.enemyUnits.filter((e) => e.alive),
      ...this.tm.boardPieces.filter((p) => p.alive),
      ...this.tm.placed.filter((p) => p.alive),
    ];
    for (const u of allUnits) {
      this.pieceRenderer.addPiece(u);
    }
    this.refreshOrderBadges();
    renderNow();
  }

  private refreshOrderBadges(): void {
    if (!this.tm) return;
    this.tm.placed.forEach((p, i) => {
      const wrapper = this.pieceRenderer.getContainer(p.id);
      if (!wrapper) return;
      const old = wrapper.getChildByLabel?.('order-badge');
      if (old) { old.removeFromParent(); old.destroy(); }
      const badge = new Container();
      badge.label = 'order-badge';
      const gfx = new Graphics();
      gfx.circle(0, 0, 9).fill({ color: 0xffd700 }).stroke({ width: 1, color: 0xffffff, alpha: 0.55 });
      badge.addChild(gfx);
      const txt = new Text({
        text: `${i + 1}`,
        style: { fontSize: 10, fill: 0x000000, fontFamily: 'Arial', fontWeight: '700' },
      });
      txt.anchor.set(0.5);
      badge.addChild(txt);
      badge.x = Layout.pieceRadius * 0.68;
      badge.y = -Layout.pieceRadius * 0.68;
      wrapper.addChild(badge);
    });
  }

  private haptic(ms: number): void {
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(ms);
      }
    } catch { /* ignore */ }
  }

  private showInterceptPop(col: number, row: number): void {
    const pos = logicalToScreen(col, row);
    const isEn = document.documentElement.lang === 'en';
    const txt = new Text({
      text: isEn ? 'Blocked!' : '拦截!',
      style: { fontSize: 15, fill: CONFIG.COLORS.THREAT_LINE, fontFamily: 'Arial', fontWeight: 'bold', stroke: { color: 0x16090a, width: 3 } },
    });
    txt.anchor.set(0.5);
    txt.x = pos.x;
    txt.y = pos.y - 8;
    this.fxLayer.addChild(txt);
    gsap.to(txt, {
      y: this.effectPlayer.reduced ? txt.y : pos.y - 34,
      alpha: 0,
      duration: this.effectPlayer.reduced ? 0.16 : 0.48,
      ease: 'power2.out',
      onComplete: () => { txt.removeFromParent(); txt.destroy(); },
    });
  }

  private showCalloutTitle(label: string, holdMs = 680): void {
    document.querySelectorAll('.bonus-title-overlay').forEach((el) => el.remove());
    const el = document.createElement('div');
    el.className = 'bonus-title-overlay';
    el.innerHTML = `<div class="bonus-title-card"><div class="bonus-title-name">${label}</div></div>`;
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    window.setTimeout(() => {
      el.classList.remove('show');
      el.classList.add('hide');
      window.setTimeout(() => el.remove(), 520);
    }, holdMs);
  }

  selectHandIndex(index: number): void {
    if (!this.tm || this.isAnimating) return;
    if (index < 0 || index >= this.tm.hand.length) {
      this.tm.selectedHandIndex = -1;
      if (this.tm.phase === GamePhase.PLACE_PIECE) this.tm.phase = GamePhase.SELECT_HAND;
    } else if (this.tm.selectedHandIndex === index) {
      this.tm.selectedHandIndex = -1;
      if (this.tm.phase === GamePhase.PLACE_PIECE) this.tm.phase = GamePhase.SELECT_HAND;
    } else {
      if (this.tm.phase === GamePhase.PLACE_PIECE) this.tm.phase = GamePhase.SELECT_HAND;
      this.tm.selectHand(index);
    }
    this.refreshOrderBadges();
    this.hoverPoint = null;
    this.refreshBattleHighlights();
    this.emitBattleState();
  }

  undoLastPlacement(): void {
    if (!this.tm || this.isAnimating || this.tm.placed.length === 0) return;
    const last = this.tm.placed[this.tm.placed.length - 1];
    if (this.tm.undoLastPlacement()) {
      if (last) this.pieceRenderer.removePiece(last.id);
      AudioManager.getInstance().play('place');
    }
    this.refreshOrderBadges();
    this.hoverPoint = null;
    if (this.tm.selectedHandIndex < 0 && this.tm.hand.length > 0) {
      this.tm.selectHand(0);
    }
    this.refreshBattleHighlights();
    this.emitBattleState();
  }

  async confirmBattleTurn(): Promise<void> {
    if (!this.tm || this.isAnimating || this.tm.placed.length === 0) return;
    this.isAnimating = true;
    this.hoverPoint = null;
    this.clearAllIntersections();
    this.battlePiecesUsed += this.tm.placed.length;
    this.battleTurnsUsed += 1;
    this.emitBattleState();

    const placedSnapshot = [...this.tm.placed];
    const steps: ResolveStep[] = this.tm.confirm();

    const stepTypes = steps.map((s) => {
      if (s.enemyInterceptType) return s.enemyInterceptType;
      if (s.playerPieceIndex >= 0 && placedSnapshot[s.playerPieceIndex]) {
        return placedSnapshot[s.playerPieceIndex].pieceType;
      }
      return PieceType.GENERAL;
    });

    const lastKillIdx = steps.reduce((acc, s, i) => (s.targets.some((t) => t.eid) ? i : acc), -1);
    let combo = 0;

    const audio = AudioManager.getInstance();
    const isEn = document.documentElement.lang === 'en';
    const generals = steps.map((s) =>
      s.targets.some((t) => t.eid && this.tm?.enemyUnits.find((u) => u.id === t.eid)?.pieceType === PieceType.GENERAL),
    );

    await new Promise<void>((resolve) => {
      this.effectPlayer.playSteps(
        this.fxLayer,
        steps,
        stepTypes,
        () => resolve(),
        {
          board: { cols: this.puzzle.cols, rows: this.puzzle.rows },
          lastKill: lastKillIdx,
          at: (pt) => this.pieceRenderer.getContainerAt(pt.col, pt.row),
          onCast: (idx) => {
            const step = steps[idx];
            const st = stepTypes[idx];
            this.pieceRenderer.getContainerAt(step.origin.col, step.origin.row)?.getChildByLabel('order-badge')?.destroy();
            if (step.playerPieceIndex === -1) {
              document.querySelectorAll('.bonus-title-overlay').forEach((el) => el.remove());
              audio.duckBgm();
            }
            audio.playBrush(st, step.playerPieceIndex === -1, step.enemyInterceptType ? 0.85 : getPentatonicRate(combo));
          },
          onLaunch: (idx) => {
            const launchSfx = PIECE_LAUNCH_SOUNDS[stepTypes[idx]];
            if (launchSfx) audio.play(launchSfx);
          },
          onHit: (idx) => {
            const step = steps[idx];
            const st = stepTypes[idx];
            const final = idx === lastKillIdx;
            if (step.enemyInterceptType) {
              audio.play(PIECE_HIT_SOUNDS[st] ?? 'hit-light', { rate: 0.92 });
              this.haptic(6);
              const victimPos = step.targets[0];
              if (victimPos) this.showInterceptPop(victimPos.col, victimPos.row);
              return;
            }
            const kills = step.targets.filter((t) => t.eid).length;
            const kill = kills > 0;
            const meeting = step.playerPieceIndex === -1;
            audio.play(step.targets.length ? (PIECE_HIT_SOUNDS[st] ?? 'hit-light') : 'hit-light', {
              rate: final ? 1 : getPentatonicRate(combo),
            });
            if (kill) audio.play('eliminate', { rate: final ? 1 : getPentatonicRate(combo) });
            if (final) audio.duckBgm();
            this.haptic(meeting ? 24 : final ? 18 : kill ? 7 + Math.min(6, combo * 3) : 4);
            if (kill) combo++;

            if (meeting) {
              this.showCalloutTitle(isEn ? 'Kings Face-Off!' : '将帅照面', 850);
            } else if (generals[idx]) {
              this.showCalloutTitle(isEn ? 'Kingslayer!' : '斩首破局', 820);
            } else if (kill && steps.slice(0, idx).some((prev) =>
              prev.playerPieceIndex >= 0 && prev.playerPieceIndex > step.playerPieceIndex && prev.targets.some((t) => t.eid),
            )) {
              this.showCalloutTitle(isEn ? 'Relay Strike!' : '接力破阵', 680);
            } else if (kills >= 4) {
              this.showCalloutTitle(isEn ? 'Quad Sweep!' : '四杀清场', 720);
            } else if (kills === 3) {
              this.showCalloutTitle(isEn ? 'Triple Strike!' : '三连破阵', 680);
            } else if (kills === 2) {
              this.showCalloutTitle(isEn ? 'Double Strike!' : '一子双杀', 620);
            }
          },
          onRemove: (idx) => {
            const s = steps[idx];
            for (const target of s.targets) {
              if (target.eid) this.pieceRenderer.removePiece(target.eid);
              if (target.aid) this.pieceRenderer.removePiece(target.aid);
            }
          },
        },
      );
    });

    if (!this.tm) return;
    this.tm.afterResolve();
    this.isAnimating = false;
    this.renderBattleBoard();

    const won = this.tm.gameResult === GameResult.WIN;
    const exceededTurns = this.battleTurnsUsed >= this.puzzle.maxTurns && !won;
    const lost = this.tm.gameResult === GameResult.LOSE || exceededTurns;

    if (won || lost) {
      if (won) AudioManager.getInstance().play('victory');
      else AudioManager.getInstance().playDefeat();
      AudioManager.getInstance().restoreBgm();
      const record: AuthorRecord = {
        stars: Math.max(1, Math.min(3, this.tm.totalStars || (won ? 3 : 1))),
        turns: Math.max(1, this.battleTurnsUsed),
        pieces: Math.max(1, this.battlePiecesUsed),
        score: Math.max(0, this.tm.finalScore || this.tm.score),
      };
      this.emitBattleState();
      this.cb.onBattleFinished({ won, record });
    } else {
      if (this.tm.hand.length > 0) this.tm.selectHand(0);
      this.refreshBattleHighlights();
      this.emitBattleState();
    }
  }

  private tryPlaceAt(col: number, row: number): void {
    if (!this.tm || this.isAnimating) return;

    const existing = this.tm.placed.find(
      (p) => p.alive && p.position?.col === col && p.position?.row === row,
    );
    if (existing) {
      if (this.tm.removePlaced(existing.id)) {
        this.pieceRenderer.removePiece(existing.id);
        AudioManager.getInstance().play('place');
        if (this.tm.selectedHandIndex < 0 && this.tm.hand.length > 0) {
          this.tm.selectHand(0);
        }
        this.refreshOrderBadges();
        this.refreshBattleHighlights();
        this.emitBattleState();
      }
      return;
    }

    if (this.tm.selectedHandIndex < 0) return;

    if (this.battlePiecesUsed + this.tm.placed.length >= this.puzzle.maxPieces) {
      this.cb.onToast('trial.tooManyPieces', { max: this.puzzle.maxPieces });
      return;
    }

    const rc = this.tm.placeOnBoard(col, row);
    if (rc !== 0) return;

    const placedPiece = this.tm.placed[this.tm.placed.length - 1];
    if (placedPiece) {
      AudioManager.getInstance().play('place');
      this.pieceRenderer.addPiece(placedPiece);
      const w = this.pieceRenderer.getContainer(placedPiece.id);
      if (w && !this.effectPlayer.reduced) {
        gsap.fromTo(w.scale, { x: 0.45, y: 0.45 }, { x: 1, y: 1, duration: 0.18, ease: 'back.out(2.6)' });
      }
    }

    if (this.tm.hand.length > 0 && this.battlePiecesUsed + this.tm.placed.length < this.puzzle.maxPieces) {
      this.tm.selectHand(0);
    } else {
      this.tm.selectedHandIndex = -1;
    }

    this.refreshOrderBadges();
    this.hoverPoint = null;
    this.refreshBattleHighlights();
    this.emitBattleState();
  }

  private refreshBattleHighlights(): void {
    if (!this.tm) return;
    this.clearAllIntersections();

    const selected = this.tm.selectedHandIndex >= 0 ? this.tm.hand[this.tm.selectedHandIndex] : null;
    if (selected && this.battlePiecesUsed + this.tm.placed.length < this.puzzle.maxPieces) {
      const valid = this.tm.getValidPlacements();
      this.intersectionRenderer.showValidPlacements(valid);

      const baseInspect = this.tm.inspectFormation();
      if (baseInspect.danger.length > 0) {
        this.intersectionRenderer.showFormationDangerPoints(baseInspect.danger);
      }

      if (this.hoverPoint) {
        const isValid = valid.some((v) => v.col === this.hoverPoint!.col && v.row === this.hoverPoint!.row);
        if (isValid) {
          this.intersectionRenderer.showHover(this.hoverPoint.col, this.hoverPoint.row);
          const inspect = this.tm.inspectFormation(selected.pieceType, this.hoverPoint.col, this.hoverPoint.row);
          const markers: PreviewTargetMarker[] = inspect.hits.map((h) => ({
            col: h.col,
            row: h.row,
            kind: 'kill',
          }));
          if (markers.length > 0) {
            this.intersectionRenderer.showPreviewMarkers(this.hoverPoint.col, this.hoverPoint.row, markers, `${markers.length}×`, 0xf5d061);
          }
          if (inspect.intercepts.length > 0) {
            this.intersectionRenderer.showThreatSources(inspect.intercepts);
          }
        }
      }
    }

    renderNow();
  }

  private emitBattleState(): void {
    if (!this.tm) return;
    const aliveEnemies = this.tm.enemyUnits.filter((e) => e.alive && !e.isStatue && !e.isCity).length;
    this.cb.onBattleStateChanged({
      hand: [...this.tm.hand],
      selectedIndex: this.tm.selectedHandIndex,
      placedCount: this.tm.placed.length,
      maxPieces: this.puzzle.maxPieces,
      turnCount: this.battleTurnsUsed,
      maxTurns: this.puzzle.maxTurns,
      canConfirm: !this.isAnimating && this.tm.placed.length > 0,
      canUndo: !this.isAnimating && this.tm.placed.length > 0,
      isAnimating: this.isAnimating,
      enemyRemaining: aliveEnemies,
    });
  }

  // ── Pointer / Touch Events on Canvas ───────────────────────────────

  private bindCanvasEvents(): void {
    const canvas = this.app.canvas;

    const getCanvasXY = (ev: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    };

    const isInsideBoard = (pt: Point | null): pt is Point => {
      if (!pt || !this.puzzle) return false;
      return pt.col >= 0 && pt.col < this.puzzle.cols && pt.row >= 0 && pt.row < this.puzzle.rows;
    };

    canvas.addEventListener('pointerdown', (ev: PointerEvent) => {
      if (!this.inputEnabled || !this.puzzle || this.isAnimating) return;
      const { x, y } = getCanvasXY(ev);
      const pt = (screenToLogicalMagnetic(x, y)?.point ?? null) ?? screenToLogical(x, y);

      if (this.mode === 'edit') {
        if (!isInsideBoard(pt)) {
          this.selectedEditUnit = null;
          this.drawEditOverlay();
          renderNow();
          return;
        }
        const hit = this.findEditUnitAt(pt.col, pt.row);

        if (this.editSubMode === 'free' && this.activePaletteTool === 'erase') {
          if (hit) this.removeEditUnit(hit);
          return;
        }

        if (hit) {
          if (this.editSubMode === 'tweak' && hit.kind === 'obstacle') {
            return;
          }
          this.draggingEditUnit = hit;
          this.dragStartScreen = { x, y };
          this.dragMoved = false;
          try { canvas.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
          this.selectedEditUnit = hit;
          this.drawEditOverlay();
          renderNow();
        } else if (this.selectedEditUnit) {
          this.moveEditUnit(this.selectedEditUnit, pt.col, pt.row);
        } else if (this.editSubMode === 'free' && this.activePaletteTool !== 'erase') {
          this.addEditPiece(this.activePaletteTool, pt.col, pt.row);
        }
        return;
      }

      if (isInsideBoard(pt)) {
        this.hoverPoint = pt;
        this.refreshBattleHighlights();
      }
    });

    canvas.addEventListener('pointermove', (ev: PointerEvent) => {
      if (!this.inputEnabled || !this.puzzle || this.isAnimating) return;
      const { x, y } = getCanvasXY(ev);

      if (this.mode === 'edit') {
        if (!this.draggingEditUnit) return;
        if (this.dragStartScreen) {
          const dist = Math.hypot(x - this.dragStartScreen.x, y - this.dragStartScreen.y);
          if (dist > 8) this.dragMoved = true;
        }
        if (!this.dragMoved) return;

        const w = this.pieceRenderer.getContainer(this.draggingEditUnit.id);
        if (w) {
          w.x = x;
          w.y = y;
        }
        const pt = (screenToLogicalMagnetic(x, y)?.point ?? null);
        const inside = isInsideBoard(pt);
        this.cb.onDragRemoveHint(this.editSubMode === 'free' && !inside);
        this.drawEditOverlay(inside ? pt : null);
        renderNow();
        return;
      }

      const pt = (screenToLogicalMagnetic(x, y)?.point ?? null);
      if (isInsideBoard(pt)) {
        if (!this.hoverPoint || this.hoverPoint.col !== pt.col || this.hoverPoint.row !== pt.row) {
          this.hoverPoint = pt;
          this.refreshBattleHighlights();
        }
      } else if (this.hoverPoint) {
        this.hoverPoint = null;
        this.refreshBattleHighlights();
      }
    });

    const onPointerEnd = (ev: PointerEvent) => {
      if (!this.puzzle || this.isAnimating) return;
      const { x, y } = getCanvasXY(ev);

      if (this.mode === 'edit') {
        if (!this.draggingEditUnit) return;
        const unit = this.draggingEditUnit;
        this.draggingEditUnit = null;
        this.dragStartScreen = null;
        this.cb.onDragRemoveHint(false);

        if (this.dragMoved) {
          const pt = (screenToLogicalMagnetic(x, y)?.point ?? null);
          if (isInsideBoard(pt) && !this.isEditCellOccupied(pt.col, pt.row, unit)) {
            this.moveEditUnit(unit, pt.col, pt.row);
          } else if (this.editSubMode === 'free' && !isInsideBoard(pt)) {
            this.removeEditUnit(unit);
          } else {
            this.renderEditBoard();
          }
        }
        this.dragMoved = false;
        return;
      }

      const pt = (screenToLogicalMagnetic(x, y)?.point ?? null) ?? screenToLogical(x, y);
      if (isInsideBoard(pt)) {
        this.tryPlaceAt(pt.col, pt.row);
      }
    };

    canvas.addEventListener('pointerup', onPointerEnd);
    canvas.addEventListener('pointercancel', onPointerEnd);
  }

  /** Expose board screen coordinate helper for automated E2E testing. */
  getCellScreenPoint(col: number, row: number): { x: number; y: number } {
    const rect = this.app.canvas.getBoundingClientRect();
    const p = logicalToScreen(col, row);
    return { x: rect.left + p.x, y: rect.top + p.y };
  }

  private stopAnimations(): void {
    this.isAnimating = false;
    this.effectPlayer.skip();
  }

  destroy(): void {
    this.stopAnimations();
    this.effectPlayer.destroy();
    this.pieceRenderer.destroy();
  }
}
