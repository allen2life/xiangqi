import { Application } from 'pixi.js';
import { AudioManager } from '../audio/AudioManager';
import { SaveManager } from '../core/SaveManager';
import { copyToClipboard } from '../ui/utils/domHelpers';
import { PIECE_LABELS } from '../ui/utils/pieceIcons';
import { engineBridge } from '../wasm/EngineBridge';
import { analyzePuzzleWithEngine } from './analyzer';
import {
  buildChallengeUrl,
  compareMakerRecords,
  decodeChallengeToken,
  encodeChallengeToken,
  parseChallengeSearch,
  type DecodeFailureReason,
} from './codec';
import {
  fetchPlazaPuzzles,
  publishPlazaPuzzle,
  reportPlazaAttempt,
  type PlazaSort,
} from './plazaApi';
import { getMakerLang, mt, onMakerLangChange, setMakerLang } from './i18n';
import { MakerScene } from './MakerScene';
import { renderPuzzleShareCard } from './shareCard';
import {
  FREE_PRESETS,
  TEMPLATES,
  createFreePuzzle,
  createPuzzleFromTemplate,
  getTemplateById,
} from './templates';
import {
  clonePuzzle,
  getLayoutKey,
  type AnalysisResult,
  type AuthorRecord,
  type EditSubMode,
  type MakerEnemyKind,
  type MakerHandKind,
  type MakerMode,
  type MakerObstacleKind,
  type PlaytestTelemetry,
  type PuzzleSpec,
} from './types';
import type { PieceObj } from '../wasm/WasmTurnManager';

const HAND_CHAR: Record<MakerHandKind, string> = {
  pawn: '兵',
  cannon: '炮',
  chariot: '車',
  horse: '馬',
  elephant: '相',
  advisor: '仕',
  general: '帥',
};

const FULL_PALETTE: (MakerEnemyKind | MakerObstacleKind | 'erase')[] = [
  'soldier',
  'cannon',
  'chariot',
  'horse',
  'elephant',
  'advisor',
  'general',
  'statue',
  'city',
  'erase',
];

const HAND_POOL: MakerHandKind[] = [
  'cannon',
  'chariot',
  'horse',
  'pawn',
  'elephant',
  'advisor',
  'general',
];

const BOARD_PRESETS: { cols: number; rows: number; label: string }[] = [
  { cols: 7, rows: 7, label: '7×7' },
  { cols: 9, rows: 7, label: '9×7' },
  { cols: 9, rows: 10, label: '9×10' },
];

const PALETTE_CHAR: Record<MakerEnemyKind | MakerObstacleKind | 'erase', string> = {
  soldier: '卒',
  cannon: '砲',
  chariot: '車',
  horse: '馬',
  elephant: '象',
  advisor: '士',
  general: '將',
  statue: '石',
  city: '城',
  erase: '✕',
};

export class MakerApp {
  private scene: MakerScene;
  private mode: MakerMode = 'edit';
  private editSubMode: EditSubMode = 'tweak';
  private currentTemplateId = TEMPLATES[0].id;
  private currentFreePresetId = FREE_PRESETS[0].id;
  private activePaletteTool: MakerEnemyKind | MakerObstacleKind | 'erase' = 'soldier';

  private puzzle: PuzzleSpec = createPuzzleFromTemplate(TEMPLATES[0].id);
  private undoStack: PuzzleSpec[] = [];

  // Challenge state (when opened from a shared link or Puzzle Plaza)
  private challengeAuthor?: AuthorRecord;
  private challengeFriendResult?: AuthorRecord;
  private activePlazaPuzzleId: string | null = null;

  // Author verification binding (prevents sharing modified board with old clear)
  private verifiedLayoutKey: string | null = null;
  private verifiedRecord: AuthorRecord | null = null;

  // Analysis Worker state
  private worker: Worker | null = null;
  private analysisSeq = 0;
  private analysisPending = false;
  private lastAnalysis: AnalysisResult | null = null;
  private analysisTimer: ReturnType<typeof setTimeout> | null = null;

  // Latest battle UI state
  private battleState: {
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
  } | null = null;

  // Lightweight local playtest telemetry (no external tracking)
  private telemetry: PlaytestTelemetry = {
    sessionStartedAt: Date.now(),
    firstEditAt: null,
    firstValidPuzzleAt: null,
    trialStartedAt: null,
    trialSolvedAt: null,
    shareGeneratedAt: null,
    editMovesCount: 0,
    trialAttempts: 0,
  };

  // DOM mounts
  private elTop = document.getElementById('maker-top')!;
  private elBanner = document.getElementById('maker-banner')!;
  private elBottom = document.getElementById('maker-bottom')!;
  private elModal = document.getElementById('maker-modal')!;
  private elToast = document.getElementById('maker-toast')!;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private muted = AudioManager.getInstance().getSfxVolume() <= 0 && AudioManager.getInstance().getBgmVolume() <= 0;
  private prevSfxVol = AudioManager.getInstance().getSfxVolume() || 0.6;
  private prevBgmVol = AudioManager.getInstance().getBgmVolume() || 0.2;
  private onExitToLobby?: () => void;

  constructor(app: Application, opts?: { onExitToLobby?: () => void }) {
    this.onExitToLobby = opts?.onExitToLobby;
    this.scene = new MakerScene(app, {
      onPuzzleEdited: (next) => this.handlePuzzleEdited(next),
      onBattleStateChanged: (info) => {
        this.battleState = info;
        this.renderBottom();
      },
      onBattleFinished: (outcome) => this.handleBattleFinished(outcome),
      onToast: (key, params) => this.showToast(mt(key, params)),
      onDragRemoveHint: (visible) => this.toggleDragRemoveHint(visible),
    });

    this.initWorker();
    onMakerLangChange(() => this.renderAllUI());
    document.documentElement.lang = getMakerLang() === 'en' ? 'en' : 'zh-CN';

    // Expose inspection hook for local playtesting & browser verification
    (window as unknown as Record<string, unknown>).__maker = {
      getState: () => ({
        mode: this.mode,
        editSubMode: this.editSubMode,
        puzzle: this.puzzle,
        analysis: this.lastAnalysis,
        verifiedLayoutKey: this.verifiedLayoutKey,
        verifiedRecord: this.verifiedRecord,
        telemetry: this.telemetry,
      }),
      getCellScreenPoint: (col: number, row: number) => this.scene.getCellScreenPoint(col, row),
    };

    // Route immediately based on URL query (?p=...)
    const parsed = parseChallengeSearch(window.location.search);
    if (parsed === null) {
      this.enterEditMode(false);
    } else if (!parsed.ok) {
      this.enterEditMode(false);
      this.showInvalidLinkModal(parsed.reason);
    } else {
      this.puzzle = clonePuzzle(parsed.data.puzzle);
      this.challengeAuthor = parsed.data.author;
      this.challengeFriendResult = parsed.data.friendResult;
      this.enterChallengeMode();
      if (parsed.data.friendResult) {
        this.showFriendResultModal(parsed.data.friendResult);
      }
    }
  }

  resize(): void {
    this.scene.resize();
  }

  activate(fromSearch?: string): void {
    this.scene.setActive(true);
    if (fromSearch !== undefined) {
      const parsed = parseChallengeSearch(fromSearch);
      if (parsed && parsed.ok) {
        this.puzzle = clonePuzzle(parsed.data.puzzle);
        this.challengeAuthor = parsed.data.author;
        this.challengeFriendResult = parsed.data.friendResult;
        this.enterChallengeMode();
        if (parsed.data.friendResult) {
          this.showFriendResultModal(parsed.data.friendResult);
        }
        return;
      }
    }
    this.resize();
    this.renderAllUI();
  }

  deactivate(): void {
    this.closeModal();
    this.scene.setActive(false);
  }

  // ── Web Worker Setup ───────────────────────────────────────────────

  private initWorker(): void {
    try {
      this.worker = new Worker(new URL('./analyzer.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (ev: MessageEvent<AnalysisResult>) => {
        const res = ev.data;
        if (!res || res.analysisId !== this.analysisSeq) return; // Discard stale results
        this.applyAnalysisResult(res);
      };
      this.worker.onerror = () => {
        this.worker = null;
      };
    } catch {
      this.worker = null;
    }
  }

  private scheduleAnalysis(): void {
    if (this.mode !== 'edit') return;
    if (this.analysisTimer) clearTimeout(this.analysisTimer);

    const seq = ++this.analysisSeq;
    this.analysisPending = true;
    this.renderBanner();

    const snapshot = clonePuzzle(this.puzzle);
    const tpl = this.editSubMode === 'tweak' ? getTemplateById(this.currentTemplateId) : null;
    const originalSolutions = tpl?.originalSolutions;

    this.analysisTimer = setTimeout(() => {
      if (seq !== this.analysisSeq) return;
      if (this.worker) {
        this.worker.postMessage({
          analysisId: seq,
          puzzle: snapshot,
          originalSolutions,
          budgetMs: 850,
          maxStrategies: 12,
        });
      } else {
        // Fallback if Web Worker unavailable
        const res = analyzePuzzleWithEngine(engineBridge, snapshot, {
          analysisId: seq,
          originalSolutions,
          budgetMs: 450,
          maxStrategies: 12,
        });
        if (seq === this.analysisSeq) this.applyAnalysisResult(res);
      }
    }, 60);
  }

  private applyAnalysisResult(res: AnalysisResult): void {
    this.analysisPending = false;
    this.lastAnalysis = res;
    if (res.verdict === 'two_piece' && this.telemetry.firstValidPuzzleAt === null) {
      this.telemetry.firstValidPuzzleAt = Date.now();
    }
    this.renderBanner();
    this.renderBottom();
  }

  // ── Mode Transitions ───────────────────────────────────────────────

  private enterEditMode(clearUrl = true): void {
    this.mode = 'edit';
    this.activePlazaPuzzleId = null;
    this.closeModal();
    if (clearUrl && window.location.search) {
      try {
        window.history.replaceState(null, '', window.location.pathname);
      } catch { /* ignore */ }
    }
    this.scene.setEditSubMode(this.editSubMode);
    this.scene.setPaletteTool(this.activePaletteTool);
    this.scene.enterEdit(this.puzzle);
    this.renderAllUI();
    this.scheduleAnalysis();
  }

  private enterTrialMode(): void {
    if (this.puzzle.enemies.length === 0) {
      this.showToast(mt('analysis.empty'));
      return;
    }
    this.mode = 'trial';
    this.closeModal();
    if (this.telemetry.trialStartedAt === null) {
      this.telemetry.trialStartedAt = Date.now();
    }
    this.telemetry.trialAttempts += 1;
    this.scene.enterBattle('trial', this.puzzle);
    this.renderAllUI();
  }

  private enterChallengeMode(): void {
    this.mode = 'challenge';
    this.closeModal();
    this.scene.enterBattle('challenge', this.puzzle);
    this.renderAllUI();
  }

  private handlePuzzleEdited(next: PuzzleSpec): void {
    this.undoStack.push(clonePuzzle(this.puzzle));
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.puzzle = next;

    if (this.telemetry.firstEditAt === null) {
      this.telemetry.firstEditAt = Date.now();
    }
    this.telemetry.editMovesCount += 1;

    // Invalidate previous verification whenever layout changes
    const nextKey = getLayoutKey(next);
    if (this.verifiedLayoutKey && this.verifiedLayoutKey !== nextKey) {
      this.verifiedLayoutKey = null;
      this.verifiedRecord = null;
    }

    this.scheduleAnalysis();
    this.renderBottom();
  }

  private handleUndoEdit(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.puzzle = prev;
    if (this.verifiedLayoutKey !== getLayoutKey(prev)) {
      this.verifiedLayoutKey = null;
      this.verifiedRecord = null;
    }
    this.scene.enterEdit(this.puzzle);
    this.scheduleAnalysis();
    this.renderBottom();
  }

  private handleResetEdit(): void {
    this.undoStack.push(clonePuzzle(this.puzzle));
    this.puzzle = this.editSubMode === 'tweak'
      ? createPuzzleFromTemplate(this.currentTemplateId)
      : createFreePuzzle(this.currentFreePresetId);
    this.verifiedLayoutKey = null;
    this.verifiedRecord = null;
    this.scene.enterEdit(this.puzzle);
    this.scheduleAnalysis();
    this.renderBottom();
  }

  private switchEditSubMode(sub: EditSubMode): void {
    if (this.editSubMode === sub) return;
    this.editSubMode = sub;
    this.undoStack = [];
    this.verifiedLayoutKey = null;
    this.verifiedRecord = null;
    if (sub === 'tweak') {
      this.puzzle = createPuzzleFromTemplate(this.currentTemplateId);
    } else {
      const preset = FREE_PRESETS.find((p) => p.id === this.currentFreePresetId) ?? FREE_PRESETS[0];
      this.activePaletteTool = preset.palette[0] ?? 'soldier';
      this.puzzle = createFreePuzzle(preset.id);
    }
    this.scene.setEditSubMode(sub);
    this.scene.setPaletteTool(this.activePaletteTool);
    this.scene.enterEdit(this.puzzle);
    this.renderAllUI();
    this.scheduleAnalysis();
  }

  private handleBattleFinished(outcome: { won: boolean; record: AuthorRecord }): void {
    if (this.mode === 'trial') {
      if (outcome.won) {
        this.verifiedLayoutKey = getLayoutKey(this.puzzle);
        this.verifiedRecord = outcome.record;
        if (this.telemetry.trialSolvedAt === null) {
          this.telemetry.trialSolvedAt = Date.now();
        }
        this.showTrialVictoryModal(outcome.record);
      } else {
        this.showDefeatModal('trial');
      }
      return;
    }

    if (this.mode === 'challenge') {
      if (this.activePlazaPuzzleId) {
        void reportPlazaAttempt(this.activePlazaPuzzleId, outcome.won);
      }
      if (outcome.won) {
        this.showChallengeVictoryModal(outcome.record);
      } else {
        this.showDefeatModal('challenge');
      }
    }
  }

  // ── UI Rendering ───────────────────────────────────────────────────

  private renderAllUI(): void {
    this.renderTopBar();
    this.renderBanner();
    this.renderBottom();
  }

  private renderTopBar(): void {
    const badgeClass =
      this.mode === 'edit' ? 'mode-edit'
        : this.mode === 'trial' ? 'mode-trial'
          : 'mode-challenge';

    this.elTop.innerHTML = `
      <div class="top-left">
        ${this.onExitToLobby ? `<button type="button" class="icon-btn home-btn" data-act="go-home" aria-label="${mt('btn.home')}" title="${mt('btn.home')}">🏠</button>` : ''}
        <span class="app-brand">${mt('app.title')}</span>
        <span class="mode-pill ${badgeClass}" data-testid="mode-pill">${mt(`mode.${this.mode}`)}</span>
      </div>
      <div class="top-actions">
        ${this.mode === 'edit' ? `
          <div class="seg-switch" role="tablist">
            <button type="button" class="seg-btn ${this.editSubMode === 'tweak' ? 'active' : ''}" data-act="sub-tweak">${mt('submode.tweak')}</button>
            <button type="button" class="seg-btn ${this.editSubMode === 'free' ? 'active' : ''}" data-act="sub-free">${mt('submode.free')}</button>
          </div>
        ` : ''}
        <button type="button" class="icon-btn plaza-btn" data-act="open-plaza" data-testid="btn-plaza" aria-label="${mt('btn.plaza')}" title="${mt('btn.plaza')}">🏛</button>
        <button type="button" class="icon-btn" data-act="toggle-sound" aria-label="${mt('btn.sound')}">${this.muted ? '🔇' : '🔊'}</button>
        <button type="button" class="icon-btn lang-btn" data-act="toggle-lang">${mt('btn.lang')}</button>
      </div>
    `;

    this.elTop.querySelector('[data-act="go-home"]')?.addEventListener('click', () => this.onExitToLobby?.());
    this.elTop.querySelector('[data-act="open-plaza"]')?.addEventListener('click', () => this.showPlazaModal('hot'));
    this.elTop.querySelector('[data-act="sub-tweak"]')?.addEventListener('click', () => this.switchEditSubMode('tweak'));
    this.elTop.querySelector('[data-act="sub-free"]')?.addEventListener('click', () => this.switchEditSubMode('free'));
    this.elTop.querySelector('[data-act="toggle-sound"]')?.addEventListener('click', () => {
      const audio = AudioManager.getInstance();
      this.muted = !this.muted;
      if (this.muted) {
        if (audio.getSfxVolume() > 0) this.prevSfxVol = audio.getSfxVolume();
        if (audio.getBgmVolume() > 0) this.prevBgmVol = audio.getBgmVolume();
        audio.setSfxVolume(0);
        audio.setBgmVolume(0);
      } else {
        audio.setSfxVolume(this.prevSfxVol || 0.6);
        audio.setBgmVolume(this.prevBgmVol || 0.2);
      }
      this.renderTopBar();
    });
    this.elTop.querySelector('[data-act="toggle-lang"]')?.addEventListener('click', () => {
      setMakerLang(getMakerLang() === 'zh' ? 'en' : 'zh');
    });
  }

  private getAnalysisFeedback(): { tone: 'neutral' | 'warn' | 'good' | 'muted'; text: string } {
    if (this.puzzle.enemies.length > 0 && (this.puzzle.maxPieces > 2 || this.puzzle.maxTurns > 1)) {
      return {
        tone: 'neutral',
        text: mt('analysis.multiPiece', { maxPieces: this.puzzle.maxPieces, maxTurns: this.puzzle.maxTurns }),
      };
    }
    if (this.analysisPending) {
      return { tone: 'neutral', text: mt('analysis.checking') };
    }
    const a = this.lastAnalysis;
    if (!a || a.verdict === 'empty') {
      return { tone: 'muted', text: mt('analysis.empty') };
    }
    if (a.verdict === 'one_piece') {
      return { tone: 'warn', text: mt('analysis.one_piece') };
    }
    if (a.verdict === 'two_piece') {
      if (a.originalSolutionValid === false) {
        return { tone: 'good', text: mt('analysis.two_piece_broken') };
      }
      if (a.orderSensitiveCount > 0 && a.twoPieceStrategyCount <= 2) {
        return { tone: 'good', text: mt('analysis.two_piece_order') };
      }
      if (a.twoPieceStrategyCount >= 2) {
        return { tone: 'good', text: mt('analysis.two_piece_multi', { count: a.twoPieceStrategyCount }) };
      }
      return { tone: 'good', text: mt('analysis.two_piece') };
    }
    return { tone: 'muted', text: mt('analysis.unsolved') };
  }

  private renderBanner(): void {
    if (this.mode === 'edit') {
      const fb = this.getAnalysisFeedback();
      const handStr = this.puzzle.hand.map((h) => HAND_CHAR[h]).join('');
      const subHint = this.editSubMode === 'tweak' ? mt('hint.editTweak') : mt('hint.editFree');
      const rulesLabel = `${handStr} · ${this.puzzle.maxPieces}/${this.puzzle.maxTurns} · ${this.puzzle.cols}×${this.puzzle.rows} ⚙`;
      this.elBanner.innerHTML = `
        <div class="verdict-pill tone-${fb.tone}" data-testid="verdict-pill">
          <span class="verdict-dot"></span>
          <span class="verdict-text">${fb.text}</span>
          ${fb.tone === 'good' ? `<span class="ready-tag">${mt('analysis.readyBadge')}</span>` : ''}
        </div>
        <div class="sub-hint-row">
          <span class="sub-hint-text">${subHint}</span>
          <button type="button" class="hand-chip hand-chip-btn" data-act="open-rules" data-testid="btn-rules" title="${mt('btn.rules')}">${rulesLabel}</button>
        </div>
      `;
      this.elBanner.querySelector('[data-act="open-rules"]')?.addEventListener('click', () => this.showRulesModal());
      return;
    }

    if (this.mode === 'trial') {
      this.elBanner.innerHTML = `
        <div class="verdict-pill tone-good">
          <span class="verdict-dot"></span>
          <span class="verdict-text">${mt('hint.trial', { maxPieces: this.puzzle.maxPieces, maxTurns: this.puzzle.maxTurns })}</span>
        </div>
      `;
      return;
    }

    // Challenge mode
    const authorLine = this.challengeAuthor
      ? `<div class="bench-chip">${mt('challenge.authorBench', {
          stars: this.challengeAuthor.stars,
          pieces: this.challengeAuthor.pieces,
          turns: this.challengeAuthor.turns,
          score: this.challengeAuthor.score,
        })}</div>`
      : '';
    const friendLine = this.challengeFriendResult
      ? `<div class="bench-chip friend">${mt('challenge.friendBench', {
          stars: this.challengeFriendResult.stars,
          pieces: this.challengeFriendResult.pieces,
          turns: this.challengeFriendResult.turns,
          score: this.challengeFriendResult.score,
        })}</div>`
      : '';

    this.elBanner.innerHTML = `
      <div class="verdict-pill tone-challenge">
        <span class="verdict-dot"></span>
        <span class="verdict-text">${mt('hint.challenge', { maxPieces: this.puzzle.maxPieces, maxTurns: this.puzzle.maxTurns })}</span>
      </div>
      ${authorLine || friendLine ? `<div class="bench-row">${authorLine}${friendLine}</div>` : ''}
    `;
  }

  private renderBottom(): void {
    if (this.mode === 'edit') {
      const isGood = this.lastAnalysis?.verdict === 'two_piece';
      const hasEnemies = this.puzzle.enemies.length > 0;
      const isVerified = this.verifiedLayoutKey === getLayoutKey(this.puzzle) && !!this.verifiedRecord;

      let paletteHtml = '';
      if (this.editSubMode === 'free') {
        paletteHtml = `
          <div class="palette-row" data-testid="free-palette">
            ${FULL_PALETTE.map((tool) => `
              <button type="button" class="palette-chip ${this.activePaletteTool === tool ? 'active' : ''}" data-tool="${tool}">
                <span class="palette-glyph">${PALETTE_CHAR[tool]}</span>
                <span class="palette-name">${mt(`piece.${tool}`)}</span>
              </button>
            `).join('')}
          </div>
        `;
      }

      this.elBottom.innerHTML = `
        ${paletteHtml}
        <div class="action-row">
          <button type="button" class="ghost-btn" data-act="undo" ${this.undoStack.length === 0 ? 'disabled' : ''}>${mt('btn.undo')}</button>
          <button type="button" class="ghost-btn" data-act="reset">${this.editSubMode === 'free' ? mt('btn.clear') : mt('btn.reset')}</button>
          <button type="button" class="ghost-btn" data-act="presets">${mt('btn.template')}</button>
          ${isVerified
            ? `<button type="button" class="primary-btn glow" data-act="open-share" data-testid="btn-share">${mt('btn.share')}</button>`
            : `<button type="button" class="primary-btn ${isGood || (hasEnemies && this.puzzle.maxPieces > 2) ? 'glow' : ''}" data-act="test-solve" data-testid="btn-test-solve" ${!hasEnemies || this.puzzle.hand.length === 0 ? 'disabled' : ''}>${mt('btn.testSolve')}</button>`
          }
        </div>
      `;

      this.elBottom.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const tool = btn.dataset.tool as MakerEnemyKind | MakerObstacleKind | 'erase';
          this.activePaletteTool = tool;
          this.scene.setPaletteTool(tool);
          this.renderBottom();
        });
      });
      this.elBottom.querySelector('[data-act="undo"]')?.addEventListener('click', () => this.handleUndoEdit());
      this.elBottom.querySelector('[data-act="reset"]')?.addEventListener('click', () => this.handleResetEdit());
      this.elBottom.querySelector('[data-act="presets"]')?.addEventListener('click', () => this.showPresetsModal());
      this.elBottom.querySelector('[data-act="test-solve"]')?.addEventListener('click', () => this.enterTrialMode());
      this.elBottom.querySelector('[data-act="open-share"]')?.addEventListener('click', () => {
        if (this.verifiedRecord) this.showTrialVictoryModal(this.verifiedRecord);
      });
      return;
    }

    // Battle mode (Trial / Challenge)
    const bs = this.battleState;
    const isEn = getMakerLang() === 'en';
    const handCards = (bs?.hand ?? []).map((p, idx) => {
      const label = PIECE_LABELS[p.pieceType] ?? '兵';
      const enSub = isEn ? `<span class="hand-en-label" aria-hidden="true">${mt(`piece.${p.pieceType}`)}</span>` : '';
      const selected = bs?.selectedIndex === idx;
      return `
        <button type="button" class="hand-card ${selected ? 'selected' : ''}" data-hand="${idx}" data-testid="hand-card-${idx}">
          <span class="hand-hanzi">${label}</span>
          ${enSub}
        </button>
      `;
    }).join('');

    this.elBottom.innerHTML = `
      <div class="hand-row">
        <div class="hand-tray">${handCards}</div>
        <div class="quota-pill">${bs ? `${bs.placedCount}/${bs.maxPieces}` : `0/${this.puzzle.maxPieces}`}</div>
      </div>
      <div class="action-row">
        ${this.mode === 'trial'
          ? `<button type="button" class="ghost-btn" data-act="back-edit">${mt('btn.backEdit')}</button>`
          : `<button type="button" class="ghost-btn" data-act="counter">${mt('btn.counterChallenge')}</button>`
        }
        <button type="button" class="ghost-btn" data-act="undo-battle" ${!bs?.canUndo ? 'disabled' : ''}>${mt('btn.undo')}</button>
        <button type="button" class="ghost-btn" data-act="retry-battle">${mt('btn.retry')}</button>
        <button type="button" class="primary-btn ${bs?.canConfirm ? 'glow' : ''}" data-act="confirm-battle" data-testid="btn-confirm" ${!bs?.canConfirm ? 'disabled' : ''}>${mt('btn.confirm')}</button>
      </div>
    `;

    this.elBottom.querySelectorAll<HTMLButtonElement>('[data-hand]').forEach((btn) => {
      btn.addEventListener('click', () => this.scene.selectHandIndex(Number(btn.dataset.hand)));
    });
    this.elBottom.querySelector('[data-act="back-edit"]')?.addEventListener('click', () => this.enterEditMode(false));
    this.elBottom.querySelector('[data-act="counter"]')?.addEventListener('click', () => this.showCounterChallengeModal());
    this.elBottom.querySelector('[data-act="undo-battle"]')?.addEventListener('click', () => this.scene.undoLastPlacement());
    this.elBottom.querySelector('[data-act="retry-battle"]')?.addEventListener('click', () => {
      if (this.mode === 'trial') this.enterTrialMode();
      else this.enterChallengeMode();
    });
    this.elBottom.querySelector('[data-act="confirm-battle"]')?.addEventListener('click', () => {
      void this.scene.confirmBattleTurn();
    });
  }

  // ── Modals ─────────────────────────────────────────────────────────

  private showPresetsModal(): void {
    const isTweak = this.editSubMode === 'tweak';
    const cards = isTweak
      ? TEMPLATES.map((tpl) => `
          <button type="button" class="preset-card ${tpl.id === this.currentTemplateId ? 'active' : ''}" data-tpl="${tpl.id}">
            <div class="preset-head">
              <span class="preset-title">${mt(tpl.nameKey)}</span>
              <span class="preset-tag">${mt(tpl.tacticTagKey)}</span>
            </div>
            <div class="preset-desc">${mt(tpl.descKey)}</div>
          </button>
        `).join('')
      : FREE_PRESETS.map((fp) => `
          <button type="button" class="preset-card ${fp.id === this.currentFreePresetId ? 'active' : ''}" data-free="${fp.id}">
            <div class="preset-head">
              <span class="preset-title">${mt(fp.nameKey)}</span>
            </div>
            <div class="preset-desc">${mt(fp.descKey)}</div>
          </button>
        `).join('');

    this.openModal(`
      <div class="modal-card">
        <div class="modal-title">${isTweak ? mt('submode.tweak') : mt('submode.free')}</div>
        <div class="preset-list">${cards}</div>
        <button type="button" class="ghost-btn full" data-act="close-modal">${mt('btn.close')}</button>
      </div>
    `);

    this.elModal.querySelectorAll<HTMLButtonElement>('[data-tpl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.currentTemplateId = btn.dataset.tpl!;
        this.undoStack = [];
        this.verifiedLayoutKey = null;
        this.verifiedRecord = null;
        this.puzzle = createPuzzleFromTemplate(this.currentTemplateId);
        this.closeModal();
        this.scene.enterEdit(this.puzzle);
        this.renderAllUI();
        this.scheduleAnalysis();
      });
    });

    this.elModal.querySelectorAll<HTMLButtonElement>('[data-free]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.currentFreePresetId = btn.dataset.free!;
        const preset = FREE_PRESETS.find((p) => p.id === this.currentFreePresetId) ?? FREE_PRESETS[0];
        this.activePaletteTool = preset.palette[0] ?? 'soldier';
        this.undoStack = [];
        this.verifiedLayoutKey = null;
        this.verifiedRecord = null;
        this.puzzle = createFreePuzzle(preset.id);
        this.closeModal();
        this.scene.setPaletteTool(this.activePaletteTool);
        this.scene.enterEdit(this.puzzle);
        this.renderAllUI();
        this.scheduleAnalysis();
      });
    });

    this.elModal.querySelector('[data-act="close-modal"]')?.addEventListener('click', () => this.closeModal());
  }

  private showRulesModal(): void {
    const draft = clonePuzzle(this.puzzle);

    const render = () => {
      const handChips = draft.hand.map((h, idx) => `
        <button type="button" class="rule-hand-chip" data-remove-hand="${idx}" title="${mt('piece.erase')}">
          <span class="rule-hand-char">${HAND_CHAR[h]}</span>
          <span class="rule-hand-x">×</span>
        </button>
      `).join('');

      const addButtons = HAND_POOL.map((h) => `
        <button type="button" class="palette-chip rule-add-chip" data-add-hand="${h}" ${draft.hand.length >= 6 ? 'disabled' : ''}>
          <span class="palette-glyph">${HAND_CHAR[h]}</span>
          <span class="palette-name">${mt(`piece.${h}`)}</span>
        </button>
      `).join('');

      const boardBtns = BOARD_PRESETS.map((b) => `
        <button type="button" class="seg-btn rule-seg ${draft.cols === b.cols && draft.rows === b.rows ? 'active' : ''}" data-board="${b.cols}x${b.rows}">${b.label}</button>
      `).join('');

      this.openModal(`
        <div class="modal-card rules-modal" data-testid="rules-modal">
          <div class="modal-title">${mt('rules.title')}</div>

          <div class="rule-section">
            <div class="rule-label">${mt('rules.board')}</div>
            <div class="rule-seg-row">${boardBtns}</div>
          </div>

          <div class="rule-section">
            <div class="rule-label">${mt('rules.hand', { count: draft.hand.length })}</div>
            <div class="rule-hand-list">${handChips}</div>
            <div class="rule-add-grid">${addButtons}</div>
          </div>

          <div class="rule-counters">
            <div class="rule-counter">
              <span class="rule-label">${mt('rules.maxPieces')}</span>
              <div class="stepper">
                <button type="button" class="step-btn" data-step="mp-dec" ${draft.maxPieces <= 1 ? 'disabled' : ''}>−</button>
                <span class="step-val" data-testid="rules-max-pieces">${draft.maxPieces}</span>
                <button type="button" class="step-btn" data-step="mp-inc" ${draft.maxPieces >= draft.hand.length ? 'disabled' : ''}>+</button>
              </div>
            </div>
            <div class="rule-counter">
              <span class="rule-label">${mt('rules.maxTurns')}</span>
              <div class="stepper">
                <button type="button" class="step-btn" data-step="mt-dec" ${draft.maxTurns <= 1 ? 'disabled' : ''}>−</button>
                <span class="step-val" data-testid="rules-max-turns">${draft.maxTurns}</span>
                <button type="button" class="step-btn" data-step="mt-inc" ${draft.maxTurns >= 5 ? 'disabled' : ''}>+</button>
              </div>
            </div>
          </div>

          <div class="modal-actions">
            <button type="button" class="primary-btn glow full" data-act="apply-rules">${mt('rules.apply')}</button>
            <button type="button" class="ghost-btn full" data-act="close-modal">${mt('btn.close')}</button>
          </div>
        </div>
      `);

      this.elModal.querySelectorAll<HTMLButtonElement>('[data-board]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const [c, r] = btn.dataset.board!.split('x').map(Number);
          draft.cols = c;
          draft.rows = r;
          render();
        });
      });

      this.elModal.querySelectorAll<HTMLButtonElement>('[data-remove-hand]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (draft.hand.length <= 1) {
            this.showToast(mt('rules.handMin'));
            return;
          }
          draft.hand.splice(Number(btn.dataset.removeHand), 1);
          if (draft.maxPieces > draft.hand.length) draft.maxPieces = draft.hand.length;
          render();
        });
      });

      this.elModal.querySelectorAll<HTMLButtonElement>('[data-add-hand]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (draft.hand.length >= 6) return;
          draft.hand.push(btn.dataset.addHand as MakerHandKind);
          if (draft.maxPieces < draft.hand.length && draft.hand.length <= 3) {
            // Keep author in control; don't silently exceed what they picked
          }
          render();
        });
      });

      this.elModal.querySelector('[data-step="mp-dec"]')?.addEventListener('click', () => {
        draft.maxPieces = Math.max(1, draft.maxPieces - 1);
        render();
      });
      this.elModal.querySelector('[data-step="mp-inc"]')?.addEventListener('click', () => {
        draft.maxPieces = Math.min(draft.hand.length, draft.maxPieces + 1);
        render();
      });
      this.elModal.querySelector('[data-step="mt-dec"]')?.addEventListener('click', () => {
        draft.maxTurns = Math.max(1, draft.maxTurns - 1);
        render();
      });
      this.elModal.querySelector('[data-step="mt-inc"]')?.addEventListener('click', () => {
        draft.maxTurns = Math.min(5, draft.maxTurns + 1);
        render();
      });

      this.elModal.querySelector('[data-act="apply-rules"]')?.addEventListener('click', () => {
        const beforeCount = draft.enemies.length + draft.obstacles.length;
        draft.enemies = draft.enemies.filter((e) => e.col < draft.cols && e.row < draft.rows);
        draft.obstacles = draft.obstacles.filter((o) => o.col < draft.cols && o.row < draft.rows);
        const removed = beforeCount - (draft.enemies.length + draft.obstacles.length);

        this.undoStack.push(clonePuzzle(this.puzzle));
        this.puzzle = draft;
        this.verifiedLayoutKey = null;
        this.verifiedRecord = null;
        this.closeModal();
        this.scene.enterEdit(this.puzzle);
        this.renderAllUI();
        this.scheduleAnalysis();
        if (removed > 0) this.showToast(mt('rules.clamped', { count: removed }));
      });

      this.elModal.querySelector('[data-act="close-modal"]')?.addEventListener('click', () => this.closeModal());
    };

    render();
  }

  private buildWordleReport(record: AuthorRecord, shareUrl: string): string {
    const isEn = getMakerLang() === 'en';
    const stars = '★'.repeat(Math.max(1, record.stars)) + '☆'.repeat(Math.max(0, 3 - record.stars));
    const handEmojis = this.puzzle.hand.slice(0, record.pieces).map((h) => (
      h === 'cannon' ? '🧨'
        : h === 'chariot' ? '🟥'
          : h === 'horse' ? '🐎'
            : h === 'general' ? '👑'
              : '🟨'
    )).join('');
    const title = isEn
      ? `XiangqiBlast ⚔️ ${this.puzzle.cols}×${this.puzzle.rows} Trap`
      : `龙魂象棋 ⚔️ ${this.puzzle.cols}×${this.puzzle.rows} 残局`;
    const stats = isEn
      ? `${stars} · ${record.pieces}/${this.puzzle.maxPieces} pcs · ${record.turns}/${this.puzzle.maxTurns} turn · ${record.score} pts`
      : `${stars} · ${record.pieces}/${this.puzzle.maxPieces}子 · ${record.turns}/${this.puzzle.maxTurns}回合 · ${record.score}分`;
    return `${title}
${stats}
${handEmojis}
${shareUrl}`;
  }

  private getShareHook(record: AuthorRecord): string {
    if (this.lastAnalysis?.originalSolutionValid === false) {
      return mt('share.hookBroken');
    }
    if ((this.lastAnalysis?.twoPieceStrategyCount ?? 0) >= 2) {
      return mt('share.hookMulti', { pieces: record.pieces });
    }
    return mt('share.hookDefault');
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private showPlazaModal(initialSort: PlazaSort = 'hot'): void {
    let sort: PlazaSort = initialSort;
    let loadSeq = 0;

    const renderShell = (bodyHtml: string) => {
      this.openModal(`
        <div class="modal-card plaza-modal" data-testid="plaza-modal">
          <div class="modal-title">🏛 ${mt('plaza.title')}</div>
          <div class="rule-seg-row">
            <button type="button" class="seg-btn rule-seg ${sort === 'hot' ? 'active' : ''}" data-plaza-sort="hot">${mt('plaza.sortHot')}</button>
            <button type="button" class="seg-btn rule-seg ${sort === 'new' ? 'active' : ''}" data-plaza-sort="new">${mt('plaza.sortNew')}</button>
            <button type="button" class="seg-btn rule-seg ${sort === 'hard' ? 'active' : ''}" data-plaza-sort="hard">${mt('plaza.sortHard')}</button>
          </div>
          <div class="plaza-list">${bodyHtml}</div>
          <button type="button" class="ghost-btn full" data-act="close-modal">${mt('btn.close')}</button>
        </div>
      `);

      this.elModal.querySelectorAll<HTMLButtonElement>('[data-plaza-sort]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const nextSort = btn.dataset.plazaSort as PlazaSort;
          if (nextSort === sort) return;
          sort = nextSort;
          void load();
        });
      });
      this.elModal.querySelector('[data-act="close-modal"]')?.addEventListener('click', () => this.closeModal());
    };

    const load = async () => {
      const seq = ++loadSeq;
      renderShell(`<div class="plaza-empty">${mt('plaza.loading')}</div>`);
      try {
        const items = await fetchPlazaPuzzles(sort, 20);
        if (seq !== loadSeq) return;
        if (items.length === 0) {
          renderShell(`<div class="plaza-empty">${mt('plaza.empty')}</div>`);
          return;
        }
        const cards = items.map((item) => {
          const statBadge = item.plays > 0 && item.clear_rate !== null
            ? mt('plaza.stats', { plays: item.plays, rate: item.clear_rate })
            : mt('plaza.newTag');
          const ruleText = `${item.board_size.replace('x', '×')} · ${item.max_pieces}/${item.max_turns}`;
          return `
            <button type="button" class="preset-card plaza-card" data-plaza-id="${this.escapeHtml(item.id)}">
              <div class="preset-head">
                <span class="preset-title">${this.escapeHtml(item.title || `${item.board_size} Trap`)}</span>
                <span class="preset-tag">${ruleText}</span>
              </div>
              <div class="plaza-meta">
                <span>@${this.escapeHtml(item.author_name || '无名弈客')}</span>
                <span class="plaza-rate">${statBadge}</span>
              </div>
            </button>
          `;
        }).join('');

        renderShell(cards);
        this.elModal.querySelectorAll<HTMLButtonElement>('[data-plaza-id]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const item = items.find((i) => i.id === btn.dataset.plazaId);
            if (!item) return;
            const decoded = decodeChallengeToken(item.payload);
            if (!decoded.ok) {
              this.showToast(mt('error.corrupt'));
              return;
            }
            this.puzzle = decoded.data.puzzle;
            this.challengeAuthor = decoded.data.author;
            this.challengeFriendResult = undefined;
            this.activePlazaPuzzleId = item.id;
            this.enterChallengeMode();
          });
        });
      } catch {
        if (seq !== loadSeq) return;
        renderShell(`<div class="plaza-empty">${mt('plaza.error')}</div>`);
      }
    };

    void load();
  }

  private showTrialVictoryModal(record: AuthorRecord): void {
    const shareUrl = buildChallengeUrl(window.location.href, this.puzzle, record);
    const hook = this.getShareHook(record);
    const elapsedSec = this.telemetry.firstEditAt
      ? Math.max(1, Math.round((Date.now() - this.telemetry.firstEditAt) / 1000))
      : null;

    this.openModal(`
      <div class="modal-card victory" data-testid="trial-victory-modal">
        <div class="modal-stars">${'★'.repeat(record.stars)}</div>
        <div class="modal-title">${mt('trial.winTitle')}</div>
        <div class="modal-sub">${mt('trial.winSub')}</div>
        <div class="stat-grid">
          <div class="stat-box"><span class="stat-k">${mt('stat.pieces')}</span><span class="stat-v">${record.pieces}</span></div>
          <div class="stat-box"><span class="stat-k">${mt('stat.turns')}</span><span class="stat-v">${record.turns}</span></div>
          <div class="stat-box"><span class="stat-k">${mt('stat.score')}</span><span class="stat-v">${record.score}</span></div>
          ${elapsedSec !== null ? `<div class="stat-box"><span class="stat-k">${mt('stat.elapsed')}</span><span class="stat-v">${elapsedSec}s</span></div>` : ''}
        </div>
        <div class="share-preview">${hook}</div>
        <div class="plaza-publish-box">
          <div class="plaza-inputs">
            <input type="text" class="plaza-input" data-field="plaza-title" maxlength="40" placeholder="${mt('plaza.titlePlaceholder')}" />
            <input type="text" class="plaza-input" data-field="plaza-author" maxlength="24" placeholder="${mt('plaza.authorPlaceholder')}" value="${this.escapeHtml((typeof localStorage !== 'undefined' && localStorage.getItem('xqb_plaza_author')) || '')}" />
          </div>
          <button type="button" class="secondary-btn full" data-act="publish-plaza" data-testid="btn-publish-plaza">🏛 ${mt('plaza.publishBtn')}</button>
        </div>
        <div class="modal-actions">
          <button type="button" class="primary-btn glow full" data-act="copy-share" data-testid="btn-copy-link">${mt('btn.copyLink')}</button>
          <button type="button" class="secondary-btn full" data-act="copy-report" data-testid="btn-copy-report">${mt('btn.copyReport')}</button>
          ${typeof navigator !== 'undefined' && 'share' in navigator
            ? `<button type="button" class="secondary-btn full" data-act="sys-share">${mt('btn.systemShare')}</button>`
            : ''}
          <button type="button" class="secondary-btn full" data-act="save-card">${mt('btn.saveCard')}</button>
          <button type="button" class="ghost-btn full" data-act="back-edit">${mt('btn.backEdit')}</button>
        </div>
      </div>
    `);

    const shareText = `${mt('app.title')} · ${hook}\n${shareUrl}`;

    const publishBtn = this.elModal.querySelector<HTMLButtonElement>('[data-act="publish-plaza"]');
    publishBtn?.addEventListener('click', async () => {
      if (publishBtn.disabled) return;
      const titleInput = this.elModal.querySelector<HTMLInputElement>('[data-field="plaza-title"]');
      const authorInput = this.elModal.querySelector<HTMLInputElement>('[data-field="plaza-author"]');
      const title = (titleInput?.value || '').trim();
      const rawAuthor = (authorInput?.value || '').trim();
      const authorName = rawAuthor || SaveManager.getNickname() || SaveManager.ensureGuestIdentity().nickname;
      try {
        if (rawAuthor) localStorage.setItem('xqb_plaza_author', rawAuthor);
      } catch { /* ignore */ }
      publishBtn.disabled = true;
      publishBtn.textContent = mt('plaza.publishing');
      try {
        const token = encodeChallengeToken(this.puzzle, record);
        const res = await publishPlazaPuzzle({
          title: title || `${this.puzzle.cols}×${this.puzzle.rows} Trap`,
          author_name: authorName,
          payload: token,
          board_size: `${this.puzzle.cols}x${this.puzzle.rows}`,
          max_pieces: this.puzzle.maxPieces,
          max_turns: this.puzzle.maxTurns,
          enemy_count: this.puzzle.enemies.length,
          author_pieces: record.pieces,
          author_turns: record.turns,
          author_score: record.score,
        });
        publishBtn.textContent = res.created ? mt('plaza.published') : mt('plaza.duplicate');
        this.showToast(res.created ? mt('plaza.published') : mt('plaza.duplicate'));
      } catch {
        publishBtn.disabled = false;
        publishBtn.textContent = `🏛 ${mt('plaza.publishBtn')}`;
        this.showToast(mt('plaza.publishFail'));
      }
    });

    this.elModal.querySelector('[data-act="copy-share"]')?.addEventListener('click', async () => {
      this.telemetry.shareGeneratedAt = Date.now();
      const ok = await copyToClipboard(shareText);
      if (ok) this.showToast(mt('share.copied'));
      else window.prompt(mt('share.manualCopy'), shareUrl);
    });

    this.elModal.querySelector('[data-act="copy-report"]')?.addEventListener('click', async () => {
      this.telemetry.shareGeneratedAt = Date.now();
      const report = this.buildWordleReport(record, shareUrl);
      const ok = await copyToClipboard(report);
      if (ok) this.showToast(mt('share.reportCopied'));
      else window.prompt(mt('share.manualCopy'), report);
    });

    this.elModal.querySelector('[data-act="sys-share"]')?.addEventListener('click', () => {
      this.telemetry.shareGeneratedAt = Date.now();
      void navigator.share({ title: mt('app.title'), text: hook, url: shareUrl }).catch(async (err) => {
        if (err?.name !== 'AbortError') {
          const ok = await copyToClipboard(shareText);
          if (ok) this.showToast(mt('share.copied'));
        }
      });
    });

    this.elModal.querySelector('[data-act="save-card"]')?.addEventListener('click', async () => {
      try {
        const dataUrl = await renderPuzzleShareCard(this.puzzle, shareUrl, hook, record);
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = `xiangqi-trap-${Date.now()}.png`;
        a.click();
        this.showToast(mt('share.cardSaved'));
      } catch {
        this.showToast(mt('share.copied'));
      }
    });

    this.elModal.querySelector('[data-act="back-edit"]')?.addEventListener('click', () => {
      this.enterEditMode(false);
    });
  }

  private showFriendResultModal(friend: AuthorRecord): void {
    let verdictText = '';
    if (this.challengeAuthor) {
      const cmp = compareMakerRecords(friend, this.challengeAuthor);
      verdictText = cmp > 0 ? mt('result.friendWon') : cmp === 0 ? mt('result.tie') : mt('result.authorHeld');
    }

    this.openModal(`
      <div class="modal-card victory" data-testid="friend-result-modal">
        <div class="modal-stars">${'★'.repeat(friend.stars)}</div>
        <div class="modal-title">${mt('result.title')}</div>
        ${verdictText ? `<div class="modal-sub highlight">${verdictText}</div>` : ''}
        <div class="stat-grid">
          <div class="stat-box"><span class="stat-k">${mt('stat.pieces')}</span><span class="stat-v">${friend.pieces}</span></div>
          <div class="stat-box"><span class="stat-k">${mt('stat.turns')}</span><span class="stat-v">${friend.turns}</span></div>
          <div class="stat-box"><span class="stat-k">${mt('stat.score')}</span><span class="stat-v">${friend.score}</span></div>
        </div>
        ${this.challengeAuthor ? `<div class="compare-line">${mt('challenge.authorBench', {
          stars: this.challengeAuthor.stars,
          pieces: this.challengeAuthor.pieces,
          turns: this.challengeAuthor.turns,
          score: this.challengeAuthor.score,
        })}</div>` : ''}
        <div class="modal-actions">
          <button type="button" class="primary-btn glow full" data-act="counter-from-result">${mt('btn.counterChallenge')}</button>
          <button type="button" class="secondary-btn full" data-act="play-from-result">${mt('result.playBoard')}</button>
          ${this.onExitToLobby ? `<button type="button" class="ghost-btn full" data-act="home-from-result">${mt('btn.home')}</button>` : ''}
        </div>
      </div>
    `);

    this.elModal.querySelector('[data-act="counter-from-result"]')?.addEventListener('click', () => {
      this.showCounterChallengeModal();
    });
    this.elModal.querySelector('[data-act="play-from-result"]')?.addEventListener('click', () => {
      this.closeModal();
    });
    this.elModal.querySelector('[data-act="home-from-result"]')?.addEventListener('click', () => {
      this.onExitToLobby?.();
    });
  }

  private showChallengeVictoryModal(record: AuthorRecord): void {
    let verdictText = '';
    if (this.challengeAuthor) {
      const cmp = compareMakerRecords(record, this.challengeAuthor);
      verdictText = cmp > 0 ? mt('challenge.beatAuthor') : cmp === 0 ? mt('challenge.tieAuthor') : mt('challenge.belowAuthor');
    }

    const resultUrl = buildChallengeUrl(window.location.href, this.puzzle, this.challengeAuthor, record);
    const resultHook = mt('share.resultHook', {
      stars: record.stars,
      pieces: record.pieces,
      turns: record.turns,
      score: record.score,
    });

    this.openModal(`
      <div class="modal-card victory" data-testid="challenge-victory-modal">
        <div class="modal-stars">${'★'.repeat(record.stars)}</div>
        <div class="modal-title">${mt('challenge.winTitle')}</div>
        ${verdictText ? `<div class="modal-sub highlight">${verdictText}</div>` : ''}
        <div class="stat-grid">
          <div class="stat-box"><span class="stat-k">${mt('stat.pieces')}</span><span class="stat-v">${record.pieces}</span></div>
          <div class="stat-box"><span class="stat-k">${mt('stat.turns')}</span><span class="stat-v">${record.turns}</span></div>
          <div class="stat-box"><span class="stat-k">${mt('stat.score')}</span><span class="stat-v">${record.score}</span></div>
        </div>
        ${this.challengeAuthor ? `<div class="compare-line">${mt('challenge.authorBench', {
          stars: this.challengeAuthor.stars,
          pieces: this.challengeAuthor.pieces,
          turns: this.challengeAuthor.turns,
          score: this.challengeAuthor.score,
        })}</div>` : ''}
        <div class="modal-actions">
          <button type="button" class="primary-btn glow full" data-act="counter-now" data-testid="btn-counter-challenge">${mt('btn.counterChallenge')}</button>
          <button type="button" class="secondary-btn full" data-act="copy-challenge-report">${mt('btn.copyReport')}</button>
          <button type="button" class="secondary-btn full" data-act="share-result" data-testid="btn-share-result">${mt('btn.shareResult')}</button>
          <button type="button" class="ghost-btn full" data-act="retry-now">${mt('btn.retry')}</button>
        </div>
      </div>
    `);

    this.elModal.querySelector('[data-act="counter-now"]')?.addEventListener('click', () => {
      this.showCounterChallengeModal();
    });

    this.elModal.querySelector('[data-act="copy-challenge-report"]')?.addEventListener('click', async () => {
      const report = this.buildWordleReport(record, resultUrl);
      const ok = await copyToClipboard(report);
      if (ok) this.showToast(mt('share.reportCopied'));
      else window.prompt(mt('share.manualCopy'), report);
    });

    this.elModal.querySelector('[data-act="share-result"]')?.addEventListener('click', async () => {
      const text = `${mt('app.title')} · ${resultHook}\n${resultUrl}`;
      const ok = await copyToClipboard(text);
      if (ok) this.showToast(mt('share.resultCopied'));
      else window.prompt(mt('share.manualCopy'), resultUrl);
    });

    this.elModal.querySelector('[data-act="retry-now"]')?.addEventListener('click', () => {
      this.enterChallengeMode();
    });
  }

  private showDefeatModal(from: 'trial' | 'challenge'): void {
    this.openModal(`
      <div class="modal-card defeat" data-testid="defeat-modal">
        <div class="modal-title">${from === 'trial' ? mt('trial.loseTitle') : mt('challenge.loseTitle')}</div>
        <div class="modal-sub">${from === 'trial' ? mt('trial.loseSub') : mt('challenge.loseSub')}</div>
        <div class="modal-actions">
          <button type="button" class="primary-btn full" data-act="retry-defeat">${mt('btn.retry')}</button>
          ${from === 'trial'
            ? `<button type="button" class="ghost-btn full" data-act="back-edit">${mt('btn.backEdit')}</button>`
            : `<button type="button" class="ghost-btn full" data-act="counter-defeat">${mt('btn.counterChallenge')}</button>`
          }
        </div>
      </div>
    `);

    this.elModal.querySelector('[data-act="retry-defeat"]')?.addEventListener('click', () => {
      if (from === 'trial') this.enterTrialMode();
      else this.enterChallengeMode();
    });
    this.elModal.querySelector('[data-act="back-edit"]')?.addEventListener('click', () => this.enterEditMode(false));
    this.elModal.querySelector('[data-act="counter-defeat"]')?.addEventListener('click', () => this.showCounterChallengeModal());
  }

  private showCounterChallengeModal(): void {
    this.openModal(`
      <div class="modal-card">
        <div class="modal-title">${mt('btn.counterChallenge')}</div>
        <div class="modal-actions">
          <button type="button" class="primary-btn glow full" data-act="remix-board">${mt('btn.remixThis')}</button>
          <button type="button" class="secondary-btn full" data-act="start-fresh">${mt('btn.startFresh')}</button>
          <button type="button" class="ghost-btn full" data-act="close-modal">${mt('btn.close')}</button>
        </div>
      </div>
    `);

    this.elModal.querySelector('[data-act="remix-board"]')?.addEventListener('click', () => {
      this.challengeAuthor = undefined;
      this.challengeFriendResult = undefined;
      this.verifiedLayoutKey = null;
      this.verifiedRecord = null;
      this.undoStack = [];
      this.editSubMode = 'tweak';
      this.enterEditMode(true);
    });

    this.elModal.querySelector('[data-act="start-fresh"]')?.addEventListener('click', () => {
      this.challengeAuthor = undefined;
      this.challengeFriendResult = undefined;
      this.verifiedLayoutKey = null;
      this.verifiedRecord = null;
      this.undoStack = [];
      this.editSubMode = 'tweak';
      this.puzzle = createPuzzleFromTemplate(TEMPLATES[0].id);
      this.enterEditMode(true);
    });

    this.elModal.querySelector('[data-act="close-modal"]')?.addEventListener('click', () => this.closeModal());
  }

  private showInvalidLinkModal(reason: DecodeFailureReason): void {
    const key =
      reason === 'version' ? 'error.version'
        : reason === 'invalid_board' ? 'error.invalid_board'
          : 'error.corrupt';

    this.openModal(`
      <div class="modal-card defeat" data-testid="invalid-link-modal">
        <div class="modal-title">${mt('error.title')}</div>
        <div class="modal-sub">${mt(key)}</div>
        <div class="modal-actions">
          <button type="button" class="primary-btn full" data-act="go-create">${mt('error.goCreate')}</button>
        </div>
      </div>
    `);

    this.elModal.querySelector('[data-act="go-create"]')?.addEventListener('click', () => {
      this.enterEditMode(true);
    });
  }

  private openModal(html: string): void {
    this.elModal.innerHTML = html;
    this.elModal.classList.remove('hidden');
    const victoryCard = this.elModal.querySelector('.modal-card.victory');
    const dock = (window as unknown as { LoongDock?: { renderInline?: (el: HTMLElement, opts?: Record<string, unknown>) => void } }).LoongDock;
    if (victoryCard && dock?.renderInline) {
      const slot = document.createElement('div');
      slot.className = 'loong-inline-slot';
      victoryCard.appendChild(slot);
      dock.renderInline(slot, { excludeAppId: 'xiangqi', limit: 2, lang: getMakerLang() });
    }
  }

  private closeModal(): void {
    this.elModal.classList.add('hidden');
    this.elModal.innerHTML = '';
  }

  private showToast(msg: string): void {
    this.elToast.textContent = msg;
    this.elToast.classList.remove('hidden');
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.elToast.classList.add('hidden');
    }, 2400);
  }

  private toggleDragRemoveHint(visible: boolean): void {
    if (visible) {
      this.elToast.textContent = mt('hint.dragRemove');
      this.elToast.classList.remove('hidden');
    } else if (!this.toastTimer) {
      this.elToast.classList.add('hidden');
    }
  }
}
