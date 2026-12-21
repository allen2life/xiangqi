import { Application, Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import gsap from 'gsap';
import { CONFIG } from '../config';
import { screenToLogical, logicalToScreen, setBoardParams, screenToLogicalMagnetic } from '../utils/coord';
import { Camp, GamePhase, GameResult, PieceType } from '../core/types';
import type { ResolveStep, Point } from '../core/types';
import { SkillEffectPlayer } from '../effects/SkillEffectPlayer';
import { INK_THEME } from '../effects/themes/InkTheme';
import { GOLD_THEME } from '../effects/themes/GoldTheme';
import { SHATTER_THEME } from '../effects/themes/ShatterTheme';
import { CharacterShatterPool } from '../effects/CharacterShatterPool';
import { WasmTurnManager, wasmToTsPiece, TS_PIECE_TO_WASM } from '../wasm/WasmTurnManager';
import type { PieceObj } from '../wasm/WasmTurnManager';
import { Camp as WasmCamp, PieceType as WasmPieceType, PIECE_NAMES as WasmPieceNames } from '../wasm/types';
import type { RecruitSpawn } from '../wasm/types';
import { SaveManager, compareRuns } from '../core/SaveManager';
import { engineBridge, loadEngine } from '../wasm/EngineBridge';
import { getCurrentSealTier, addStar3Wins } from '../ui/sealDefs';
import { preloadPieceIcons } from '../renderers/PieceRenderer';
import { renderNow } from '../utils/renderLoop';
import { TurnStatsRecorder, installTurnStats } from '../utils/turnStats';
// Platform state queried from C++ via engineBridge
import { AudioManager, PIECE_HIT_SOUNDS, PIECE_LAUNCH_SOUNDS, getPentatonicRate } from '../audio/AudioManager';
import { queryRank } from '../cloud/api';
import { t } from '../i18n';
import { ENEMY_PIECE_CHARS } from '../i18n/strings';
import { BoardRenderer } from '../renderers/BoardRenderer';
import { PieceRenderer, getPieceIconTexture } from '../renderers/PieceRenderer';
import { IntersectionRenderer } from '../renderers/IntersectionRenderer';
import type { PreviewTargetMarker } from '../renderers/IntersectionRenderer';
import { createLocalRecordBinding, type RecordBinding } from '../core/runBinding';
import { invitationQuery, parseInvitation, type Invitation } from '../core/challenge';
import { SUMMON_ITEM_TO_PIECE } from '../core/itemCatalog';
import { DomUI } from '../ui/DomUI';
import type { UIBridge, PieceInfo, SettlementData } from '../ui/UIBridge';
import { Layout } from '../ui/Layout';
import { EngineItemType } from '../wasm/types';
import { LoongLamp } from './LoongLamp';
import { DailyController, getTodayDateStr, dailyDateToSeed } from '../ui/controllers/DailyController';
import { CAMPAIGN_LEVEL_COUNT, getFormationName, getFormationTip } from '../config/levelMeta';
import { copyToClipboard } from '../ui/utils/domHelpers';
import { PIECE_LABELS } from '../ui/utils/pieceIcons';
import { FtueController } from '../ui/controllers/FtueController';
import type { ReplayController } from '../ui/controllers/ReplayController';
import { checkReplayCompatibility } from '../ui/controllers/ReplayController';
import type { XqbrRecord } from '../ui/controllers/ReplayController';
import { ReplayPlaybackRunner } from '../ui/controllers/ReplayPlaybackRunner';

// 调试开关：URL 带 debug=1 时点击棋子打印其参数（与 versionWatermark 的 ?debug 约定一致）
const DEBUG_PIECE_CLICK = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('debug');

export class GameScene {
  private app: Application;
  private turnManager!: WasmTurnManager;

  private boardLayer = new Container();
  private forbiddenLayer = new Container();
  private pieceLayer = new Container();
  private intersectionLayer = new Container();
  private previewLayer = new Container();
  private loongFlameLayer = new Container();
  private loongLamp!: LoongLamp;

  private boardRenderer = new BoardRenderer();
  private intersectionRenderer = new IntersectionRenderer();
  private pieceRenderer = new PieceRenderer();
  private shatterPool: CharacterShatterPool | null = null;
  private effectPlayer!: SkillEffectPlayer;
  private boundOnKeyDown: ((e: KeyboardEvent) => void) | null = null;
  private boundOnResize: (() => void) | null = null;
  private boundOnPieceStyleChange: (() => void) | null = null;
  private _resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private currentThemeId: 'ink' | 'gold' | 'shatter' = 'shatter';

  private ui: UIBridge = new DomUI();

  private isAnimating = false;
  private currentLevel = 1;
  private debugMode = false;
  private invitation?: Invitation;
  private visited = false;
  private settled = false;
  /** 每日全球同盘挑战日期 (YYYY-MM-DD)，普通局为 null */
  private dailyChallengeDate: string | null = null;
  /** 本局起始种子（用于免后端同局挑战链接） */
  private currentRunSeed = 0;
  /** 本回合已打出击杀的棋子类型与高光绝杀称号 */


  private lastVictoryCallout = '';
  /** 最近一次结算数据（用于分享回放） */
  private lastSettlementData: SettlementData | null = null;
  private lbTab: 'total' | 'level' = 'total';
  private lbLevel = 1;
  private lbPeriod: 'all' | 'daily' | 'weekly' = 'all';
  private lbGameType = 'main';
  private lbReqSeq = 0;
  /** 是否为闯关模式（true=加载 JSON 手工布局, false=无尽程序生成） */
  private campaignMode = true;
  /** V1-015/V1-016: Replay/challenge seed (undefined = normal deterministic seed) */
  private replaySeed: number | undefined = undefined;
  private replayConfig: string | undefined = undefined;
  /** V1-015: Replay playback runner */
  private replayRunner: ReplayPlaybackRunner | null = null;
  private pendingReplayRecord: XqbrRecord | null = null;
  /** 保存 ReplayController 实例，用于关闭回放时 reshow() 分享面板 */
  private replayCtrl: ReplayController | null = null;
  /** Mobile touch-up placement state */
  private isTouchPlacing = false;
  private activeTouchTarget: Point | null = null;
  private activeLockedTarget: Point | null = null;
  private handDragCleanup: (() => void) | null = null;
  private animScore = 0;
  /** 当前回合内已发生的击杀步数，用于连击音高递增 */
  private comboStep = 0;
  /** 风暴槽动画值：resolve 动画期间逐步增长，afterResolve 后清空回退到引擎值 */
  private animatingStormCharge: number | null = null;
  /** R2：本回合 confirm 前的引擎分（animScore 起步值） */
  private prevTurnScore = 0;
  /** R2：confirm 后引擎权威总分（回合末 snap 目标，保证累计分 == 结算分） */
  private turnNewScore = 0;
  /** R2：本回合每个击杀目标的引擎类别增量（targetId → 分数），替代硬编码 150/200/100/-30 */
  private perKillScore = new Map<string, number>();
  /** 调试模式回合耗时统计（URL 带 debug=1 时启用，window.turnStats() 查看） */
  private turnStats = new TurnStatsRecorder();
  private preserveIncompatibleSave = false;
  private baseFormationInspect: ReturnType<WasmTurnManager['inspectFormation']> | null = null;

  constructor(app: Application) {
    this.app = app;
    this.shatterPool = new CharacterShatterPool();
    this.effectPlayer = new SkillEffectPlayer(SHATTER_THEME, this.shatterPool);
    installTurnStats();
  }

  // ═══════════════════════════════════════════════════════════════════
  //  Lifecycle
  // ═══════════════════════════════════════════════════════════════════

  private get hasInventory(): boolean {
    return !this.campaignMode && !this.invitation && !this.dailyChallengeDate && !this.debugMode && !this.pendingReplayRecord && !this.replayRunner;
  }

  private get runKey(): string {
    return this.invitation ? invitationQuery(this.invitation) : this.dailyChallengeDate ?? '';
  }

  private openRun(level: number, campaign: boolean, invitation?: Invitation, date?: string, debug = false): void {
    this.currentLevel = level;
    this.campaignMode = campaign;
    this.debugMode = debug;
    this.dailyChallengeDate = date ?? null;
    this.invitation = invitation;
    this.replaySeed = invitation?.seed ?? (date ? dailyDateToSeed(date) : undefined);
    this.replayConfig = undefined;
    this.preserveIncompatibleSave = false;
    SaveManager.selectSlot(debug ? 'practice' : invitation ? 'challenge' : date ? 'daily' : campaign ? 'campaign' : 'endless');
    this.ui.hideStartMenu();
    if (campaign && level === 1) void this.init();
    else this.showEnterBattle();
  }

  private shareRun(puzzle: boolean): void {
    const d = this.lastSettlementData;
    if (!d || d.endless || this.debugMode) return;
    const title = d.dailyDate ? t('daily.levelTag', { date: d.dailyDate })
      : t('victory.levelTag', { level: d.level }) + ' · ' + (d.formationName ?? '');
    const query = invitationQuery({
      date: d.dailyDate, level: d.level, campaign: this.campaignMode, seed: this.currentRunSeed,
      target: puzzle ? undefined : { score: d.finalScore, stars: d.totalStars, turns: d.turnCount, pieces: d.usedPieces },
    });
    const url = `${location.origin}${location.pathname}?${query}`;
    const details = puzzle ? t(d.level === 3 ? 'v1.horsePuzzle' : 'v1.puzzleText')
      : `${'★'.repeat(d.totalStars)} · ${t('v1.result', { turns: d.turnCount, pieces: d.usedPieces ?? '–' })} · ${d.finalScore} pts`;
    const text = `${t('game.name')} · ${title}\n${details}`;
    const copy = async () => {
      const ok = await copyToClipboard(`${text}\n${url}`);
      if (ok) this.ui.showToast(t('invite.copied'), 2);
      else window.prompt(t('v1.copy'), url);
    };
    if (navigator.share) {
      void navigator.share({ title, text, url }).catch(error => {
        if (error?.name !== 'AbortError') void copy();
      });
    } else void copy();
  }

  /** V1-015: Start replay playback mode — init engine with record's seed and auto-play actions. */
  private beginReplay(record: XqbrRecord): void {
    if (!checkReplayCompatibility(record).playable) {
      this.ui.showToast(t('replay.legacyUnsupported'), 4);
      return;
    }
    this.dailyChallengeDate = null;
    this.pendingReplayRecord = record;
    // 直接进入回放，不显示"进入战斗"动画；同时清空结算页状态，避免引擎状态变更后误用
    this.debugMode = false;
    this.currentLevel = record.levelId;
    this.replaySeed = record.rngSeed;
    this.replayConfig = record.configJson || undefined;
    // 回放模式根据 record 是否有 configJson 决定是否加载 JSON 关卡配置：
    // 有 configJson → CAMPAIGN 模式（但 levelConfig 已有值，不会重新加载 JSON）
    // 无 configJson → ENDLESS 模式（campaignMode=false，避免错误加载 JSON 导致手牌不匹配）
    this.campaignMode = !!record.configJson;
    this.isAnimating = false;  // 重置动画状态，避免上一局残留阻塞 tick
    SaveManager.selectSlot('practice');
    this.ui.hideStartMenu();
    this.ui.hideVictory();
    this.lastSettlementData = null;
    void loadEngine();
    void this.init();
  }

  /** V1-015: Replay a PLACE action — find matching hand piece, place on board with drop animation. */
  private replayPlace(wasmCode: number, col: number, row: number): void {
    const tsPiece = wasmToTsPiece(wasmCode as any);
    const handIndex = this.turnManager.hand.findIndex(p => p.pieceType === tsPiece);
    if (handIndex < 0) return;
    this.turnManager.selectHand(handIndex);
    this.doPlacePiece(col, row);
  }

  /** 统一放置棋子逻辑（含落子动画、技能指示圈展示、粮草告警） */
  private doPlacePiece(col: number, row: number, originX?: number, originY?: number): boolean {
    const placeRet = this.turnManager.placeOnBoard(col, row);
    // 引擎兜底：选牌校验后的残余粮草不足（正常流程由选牌拦截，此处防御）
    if (placeRet === -7) this.ui.showToast(t('toast.noProvisions'), 1.5);
    if (placeRet === 0) {
      this.saveCheckpoint();
      this.clearEnemyInspect();
      this.intersectionRenderer.clearSkillPreview();
      this.refreshUI();
      const lastPlaced = this.turnManager.placed[this.turnManager.placed.length - 1];
      if (lastPlaced && lastPlaced.position) {
        this.intersectionRenderer.addSkillRange(lastPlaced.id, lastPlaced.skill.getAttackRange(lastPlaced.position!));
        const wrapper = this.pieceRenderer.getContainer(lastPlaced.id);
        if (wrapper) {
          const targetPos = logicalToScreen(col, row);
          // 真正的磁吸落子：棋子从玩家点击/松手的屏幕原点斜向磁吸吸入目标交叉点
          const startX = originX !== undefined ? originX : targetPos.x;
          const startY = originY !== undefined ? originY - 45 : targetPos.y - 70;
          if (this.effectPlayer.reduced) {
            AudioManager.getInstance().play('place');
            this.haptic(6);
          } else {
            wrapper.position.set(startX,startY);
            wrapper.scale.set(1.06);
            gsap.to(wrapper, { ...targetPos, duration:.08, ease:'power2.out' });
            gsap.to(wrapper.scale, { x:1.09,y:.89,duration:.08,ease:'power2.out' });
            gsap.to(wrapper.scale, { x:1,y:1,delay:.08,duration:.065,ease:'power2.out' });
            const wave = this.previewLayer.addChild(new Graphics().circle(0,0,Layout.pieceRadius)
              .stroke({color:0x54341e,width:2}));
            wave.position.set(targetPos.x,targetPos.y);
            wave.visible=false;
            gsap.timeline({onComplete:()=>{wave.destroy();}})
              .call(()=>{ AudioManager.getInstance().play('place'); this.haptic(6); },[],.075)
              .set(wave,{visible:true},.075)
              .to(wave.scale,{x:1.56,y:1.56,duration:.13,ease:'power2.out'},.075)
              .to(wave,{alpha:0,duration:.13},.075);
          }
        }
      }
      this.checkStalemate();
      return true;
    }
    return false;
  }

  setOnMakerOpen(cb: () => void): void {
    this.ui.onMakerOpen = cb;
  }

  private async openLeaderboard(
    tab: 'total' | 'level',
    level: number,
    period: 'all' | 'daily' | 'weekly',
    gameType = this.lbGameType,
  ): Promise<void> {
    this.lbTab = tab;
    this.lbLevel = Math.max(1, level || 1);
    this.lbPeriod = period;
    this.lbGameType = gameType;
    const seq = ++this.lbReqSeq;
    const qLevel = tab === 'level' ? this.lbLevel : 0;

    this.ui.showLeaderboard([], null, 0, tab, this.lbLevel, gameType, period, true);
    const res = await queryRank(gameType, qLevel, period, SaveManager.getHash() || undefined);
    if (seq !== this.lbReqSeq) return;
    if (res.code !== 0 || !res.data) {
      this.ui.showToast(t('err.rank_unavailable'), 2200);
      this.ui.showLeaderboard([], null, 0, tab, this.lbLevel, gameType, period, false);
      return;
    }
    this.ui.showLeaderboard(
      res.data.list,
      res.data.userRank ?? null,
      res.data.nextSortAt,
      tab,
      this.lbLevel,
      gameType,
      period,
      false,
    );
  }

  hideLobby(): void {
    this.ui.hideStartMenu();
  }

  showLobby(): void {
    this.visited = true;
    this.start();
  }

  start(): void {
    SaveManager.selectSlot('campaign');
    const newPlayer = !SaveManager.hasHash() && !SaveManager.hasRawSaveState() && SaveManager.getMaxLevel() === 0;
    SaveManager.ensureGuestIdentity();
    engineBridge.platformInit(SaveManager.getHash(), '1');
    this.lastSettlementData = null;
    this.ui.onDailyChallenge = () => this.openRun(10, false, undefined, getTodayDateStr());
    this.ui.onLeaderboard = () => { void this.openLeaderboard('total', Math.max(1, this.currentLevel), 'all'); };
    this.ui.onLeaderboardCurrentLevel = () => { void this.openLeaderboard('level', Math.max(1, this.currentLevel), 'all'); };
    this.ui.onLeaderboardTabChange = (tab) => { void this.openLeaderboard(tab, this.lbLevel, this.lbPeriod); };
    this.ui.onLeaderboardLevelChange = (level) => { void this.openLeaderboard('level', level, this.lbPeriod); };
    this.ui.onLeaderboardFilterChange = (gt, period) => {
      const p: 'all' | 'daily' | 'weekly' = period === 'daily' || period === 'weekly' ? period : 'all';
      void this.openLeaderboard(this.lbTab, this.lbLevel, p, gt);
    };
    this.ui.onLeaderboardPublish = () => {
      if (this.lastSettlementData) this.ui.showPublishPanel();
      else this.ui.showPublishHint();
    };
    this.ui.onCopyChallengeLink = () => this.shareRun(false);
    this.ui.onShareInvite = () => this.shareRun(true);
    this.ui.onBackpackOpen = () => {
      if (!this.hasInventory || this.isAnimating || this.settled) return;
      this.bankSouls();
      this.saveCheckpoint();
      this.ui.showBackpack();
    };
    this.ui.onSealBookOpen = () => this.ui.showSealBook();

    const params = new URLSearchParams(location.search);
    const incoming = parseInvitation(params, CAMPAIGN_LEVEL_COUNT, getTodayDateStr(), dailyDateToSeed);
    if (incoming) {
      history.replaceState({}, '', location.pathname);
      if (incoming !== 'invalid') {
        // A daily link without a target is a regular attempt for that date.
        const dailyOnly = incoming.date && !incoming.target && incoming.legacyScore === undefined;
        this.openRun(incoming.level, incoming.campaign, dailyOnly ? undefined : incoming, incoming.date);
        return;
      }
      this.ui.showToast(t('v1.invalidLink'), 4);
    } else if (newPlayer && !this.visited) {
      this.visited = true;
      this.openRun(1, true);
      return;
    }
    this.visited = true;
    this.ui.showStartMenu((debug, level, campaign = true) => this.openRun(level, campaign, undefined, undefined, debug));
  }

  private showEnterBattle(): void {
    const el = document.createElement('div');
    el.className = 'enter-battle';
    const formation = this.campaignMode && !this.dailyChallengeDate ? getFormationName(this.currentLevel) : '';
    const tip = this.campaignMode && !this.dailyChallengeDate ? getFormationTip(this.currentLevel) : '';
    const subHtml = this.dailyChallengeDate
      ? `<div class="enter-battle-meta">${t('daily.levelTag', { date: this.dailyChallengeDate })}</div>`
      : formation
        ? `<div class="enter-battle-meta">「${formation}」</div>${tip ? `<div class="enter-battle-tip">${tip}</div>` : ''}`
        : '';
    const target = this.invitation?.target;
    const goal = target ? t('v1.goal', { stars: target.stars, turns: target.turns, pieces: target.pieces ?? '–', score: target.score })
      : this.invitation?.legacyScore !== undefined ? t('v1.oldGoal', { score: this.invitation.legacyScore }) : '';
    const heading = this.dailyChallengeDate ? t('start.btnDailyChallenge')
      : t(this.hasInventory ? 'v1.endless' : 'battle.level', { level: this.currentLevel });
    el.innerHTML = `<div class="glass-panel" style="width:min(320px,88vw);padding:28px 24px;text-align:center;border-radius:16px;"><div class="level-text">${heading}</div>${subHtml}<div class="battle-text">${goal || t('battle.enter')}</div></div>`;
    document.body.appendChild(el);
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reducedMotion) {
      el.remove();
      void this.init();
      return;
    }
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity 0.3s'; setTimeout(() => { el.remove(); void this.init(); }, 300); }, 800);
  }

  private async init(): Promise<void> {
    const cw = window.innerWidth, ch = window.innerHeight;
    this.settled = false;
    this.lastVictoryCallout = '';
    this.currentRunSeed = this.replaySeed ?? ((this.currentLevel * 73856093 + 1) >>> 0);
    this.ui.init(this.hasInventory);

    // 回放模式下禁用所有交互回调（手牌选择/预览点击/确认/重开），
    // 防止用户在回放过程中操作手牌、落子
    const isReplay = !!this.pendingReplayRecord || !!this.replayRunner?.isReplay;
    this.ui.onHandSelect = isReplay ? null : (i) => this.onHandSelect(i);
    this.ui.onHandDragStart = isReplay ? null : (i, x, y, pt) => this.handleHandDragStart(i, x, y, pt);
    this.ui.onUndoPlacement = isReplay ? null : () => this.onUndo();
    this.ui.onPreviewClick = isReplay ? null : (i) => {
      const p = this.turnManager.placed[i];
      if (!p) return;
      this.intersectionRenderer.removeSkillRange(p.id);
      this.turnManager.removePlaced(p.id);
      // Select the piece that was just returned to hand
      const idx = this.turnManager.hand.findIndex(h => h.id === p.id);
      if (idx >= 0) this.turnManager.selectHand(idx);
      this.refreshUI();
      this.saveCheckpoint();
    };
    this.ui.onConfirm = isReplay ? null : () => this.onConfirm();
    this.ui.onSkipTurn = isReplay ? null : () => this.onSkipTurn();
    this.ui.onRestart = isReplay ? null : () => { if (!this.isAnimating && !this.settled) this.restart(); };
    this.ui.onMenu = () => {
      if (this.isAnimating || this.settled) return;
      this.bankSouls();
      this.saveCheckpoint();
      this.cleanupScene();
      this.start();
    };

    this.ui.onBackpackItemsChanged = (loongSoulCount) => {
      this.loongLamp?.setCount(loongSoulCount ?? this.getDisplayedLoongSoulCount());
      this.ui.refreshQuickBar();  // 购买/锻造后即时刷新快捷栏（引擎库存已同步落盘）
    };
    this.ui.onBackpackUseItem = async (itemId) => {
      if (!this.hasInventory || this.isAnimating || this.settled) return false;
      if (itemId === 'undo') {
        if (this.preserveIncompatibleSave) { this.ui.showToast(t('toast.saveArchiveFailedPreserved'), 4); return false; }
        const snapshot = SaveManager.loadPreviousTurnSnapshot();
        if (!snapshot) { this.ui.showToast(t('toast.undoNoPrev'), 1.5); return false; }
        if (this.turnManager.phase === GamePhase.GAME_OVER) { this.ui.showToast(t('toast.gameOver'), 1.5); return false; }
        let restored: WasmTurnManager;
        try {
          restored = WasmTurnManager.fromSaveData(snapshot, SaveManager.getHash());
        } catch {
          this.ui.showToast(t('toast.undoInvalid'), 1.5);
          return false;
        }
        if (restored.useItem(EngineItemType.UNDO) !== 0) {
          this.ui.showToast(t('toast.cannotUndo'), 1.5);
          return false;
        }
        // An undo cannot reclaim souls that the player has already banked.
        restored.settledSouls = Math.max(restored.settledSouls, this.turnManager.settledSouls);
        const finalState = restored.exportState();
        if (!SaveManager.commitPaidUndo(finalState)) {
          try {
            const current = SaveManager.loadTurnSnapshot();
            if (current) this.turnManager = WasmTurnManager.fromSaveData(current, SaveManager.getHash());
          } catch { /* the durable current snapshot remains the refresh recovery source */ }
          this.ui.showToast(t('toast.undoSaveFailed'), 2);
          return false;
        }
        this.turnManager = restored;
        this.ui.setPendingItemUsage(this.turnManager.pendingItemUsage.pendingUsage);
        this.intersectionRenderer.renderAllIntersections(this.turnManager.board.cols, this.turnManager.board.rows);
        this.intersectionRenderer.showForbiddenZones(this.turnManager.forbiddenZone.getAllZonePoints());
        this.refreshUI();
        this.ui.showToast(t('toast.undoDone'), 1.5);
        return true;
      } else if (itemId === 'redraw') {
        if (this.turnManager.useItem(EngineItemType.REDRAW) === 0) {
          this.ui.setPendingItemUsage(this.turnManager.pendingItemUsage.pendingUsage);
          this.intersectionRenderer.clear();
          this.refreshUI();
          this.saveCheckpoint();
          this.ui.showToast(t('toast.redrawDone'), 1.5);
          return true;
        }
        this.ui.showToast(t('toast.cannotRedraw'), 1.5);
        return false;
      } else if (itemId === 'unseal') {
        if (this.turnManager.useItem(EngineItemType.UNSEAL) === 0) {
          this.ui.setPendingItemUsage(this.turnManager.pendingItemUsage.pendingUsage);
          this.intersectionRenderer.showForbiddenZones([]);
          this.refreshUI();
          this.saveCheckpoint();
          this.ui.showToast(t('toast.unsealDone'), 1.5);
          return true;
        }
        this.ui.showToast(t('toast.cannotUse'), 1.5);
        return false;
      } else if (itemId === 'handSet') {
        if (this.turnManager.phase !== GamePhase.SELECT_HAND && this.turnManager.phase !== GamePhase.PLACE_PIECE) {
          this.ui.showToast(t('toast.cannotUse'), 1.5);
          return false;
        }
        return new Promise<boolean>((resolve) => {
          this.ui.showDebugModal([], (types) => {
            if (types.length !== 3) { this.ui.showToast(t('toast.select3'), 1.5); resolve(false); return; }
            if (this.turnManager.useItem(EngineItemType.HAND_SET, types) !== 0) {
              this.ui.showToast(t('toast.handSetFailed'), 1.5);
              resolve(false);
              return;
            }
            this.ui.setPendingItemUsage(this.turnManager.pendingItemUsage.pendingUsage);
            this.intersectionRenderer.clear();
            this.refreshUI();
            this.saveCheckpoint();
            this.ui.showToast(t('toast.handSetDone'), 1.5);
            resolve(true);
          }, () => resolve(false));
        });
      } else if (itemId === 'provision_wagon') {
        // 木牛流马：+5 粮草上限（叠加；用过即失 ★2）
        if (this.turnManager.useItem(EngineItemType.PROVISION_WAGON) === 0) {
          this.ui.setPendingItemUsage(this.turnManager.pendingItemUsage.pendingUsage);
          this.refreshUI();
          this.saveCheckpoint();
          this.ui.showToast(t('toast.provisionWagonDone'), 1.5);
          return true;
        }
        this.ui.showToast(t('toast.cannotUse'), 1.5);
        return false;
      } else if (SUMMON_ITEM_TO_PIECE[itemId]) {
        // 英雄棋子召唤令：消耗 1 枚，召唤英雄棋子到手牌区
        const pt = SUMMON_ITEM_TO_PIECE[itemId];
        if (this.turnManager.summonHero(pt) === 0) {
          this.ui.setPendingItemUsage(this.turnManager.pendingItemUsage.pendingUsage);
          this.intersectionRenderer.clear();
          this.refreshUI();
          this.saveCheckpoint();
          this.ui.showToast(t('toast.summoned'), 1.5);
          return true;
        }
        this.ui.showToast(t('toast.cannotUse'), 1.5);
        return false;
      }
      this.ui.showToast(t('toast.unknownItem'), 1.5);
      return false;
    };

    this.app.stage.addChild(this.boardLayer, this.forbiddenLayer, this.loongFlameLayer, this.pieceLayer, this.intersectionLayer, this.previewLayer);
    this.boardLayer.addChild(this.boardRenderer.container);
    this.forbiddenLayer.addChild(this.intersectionRenderer.belowContainer);
    this.intersectionLayer.addChild(this.intersectionRenderer.container);
    this.pieceLayer.addChild(this.pieceRenderer.container);

    const saved = SaveManager.loadGameState();
    const matches = saved?.level === this.currentLevel && saved.gameResult === GameResult.NONE
      && (saved.runKey ?? '') === this.runKey;
    const fullSave = matches ? saved : null;
    if (saved && !matches && !this.preserveIncompatibleSave) {
      if (!saved.runKey && saved.usedPieces === undefined && !SaveManager.archiveIncompatibleGameState()) {
        this.preserveIncompatibleSave = true;
      } else if (!this.preserveIncompatibleSave) SaveManager.clearGameState();
    }
    // Ensure engine and piece icons are ready before either restoring or creating a game.
    await Promise.all([loadEngine(), preloadPieceIcons()]);
    // Build the shared stroke atlases after loading the board icons.
    if (this.shatterPool) await this.shatterPool.init(this.app.renderer);
    let restoredSave = false;
    if (fullSave && fullSave.level === this.currentLevel) {
      try {
      // Restore from full save
      Layout.update(cw, ch, fullSave.boardCols, fullSave.boardRows);
      setBoardParams(Layout.boardOrigin.x, Layout.boardOrigin.y, Layout.cellSize, fullSave.boardCols, fullSave.boardRows);
      this.boardRenderer.draw(fullSave.boardCols, fullSave.boardRows);
      this.intersectionRenderer.renderAllIntersections(fullSave.boardCols, fullSave.boardRows);
      this.turnManager = WasmTurnManager.fromSaveData(fullSave, SaveManager.getHash());
      if (!!engineBridge.formationPar !== this.campaignMode) throw new Error('save mode mismatch');
      // Edge case: all enemies dead but win not registered in C++
      const aliveEnemies = this.turnManager.enemyUnits.filter(u => u.alive && !u.isStatue).length;
      if (aliveEnemies === 0 && this.turnManager.gameResult === GameResult.NONE) {
        console.warn('[GameScene] restored save with 0 enemies but no win — forcing victory');
        engineBridge.forceVictory();
        this.turnManager.syncState();
      }
      // Initialize platform state (gold, inventory, item definitions)
      engineBridge.platformInit(SaveManager.getHash(), '1');
      restoredSave = true;
      this.preserveIncompatibleSave = false;
      } catch (error) {
        console.warn('[GameScene] archived incompatible save', error);
        const hadRawSave = SaveManager.hasRawSaveState();
        const archived = SaveManager.archiveIncompatibleGameState();
        if (archived) {
          this.ui.showToast(t('toast.saveArchivedCompat'), 3.5);
        } else if (hadRawSave) {
          this.preserveIncompatibleSave = true;
          this.ui.showToast(t('toast.saveArchiveFailedPreserved'), 5);
        } else {
          this.ui.showToast(t('toast.engineCompat'), 3);
        }
      }
    } else if (!saved && SaveManager.hasRawSaveState()) {
      const archived = SaveManager.archiveIncompatibleGameState();
      if (archived) {
        this.ui.showToast(t('toast.saveArchivedCompat'), 3.5);
      } else {
        this.preserveIncompatibleSave = true;
        this.ui.showToast(t('toast.saveArchiveFailedPreserved'), 5);
      }
    }
    if (!restoredSave) {
      // Clear stale save only if not preserving an un-archivable legacy save
      if (!this.preserveIncompatibleSave) {
        SaveManager.clearGameState();
      }
      // Initialize platform state (gold, inventory, item definitions)
      const hash = SaveManager.getHash();
      engineBridge.platformInit(hash, '1');
      // 无身份（未绑定口令）时单机可玩：使用 local guest binding 让引擎 record_builder_
      // 能正常记录与 export_state 序列化（使得刷新/返回首页可恢复对局），同时标记 unpublishable 阻止发布到排行榜
      const guestHash = '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20';
      const effectiveHash = hash || guestHash;
      let binding: RecordBinding | undefined;
      try {
        binding = createLocalRecordBinding(effectiveHash, this.currentLevel);
      } catch { /* 保留 undefined */ }
      // 挑战/回放模式优先使用 record 中的 config；否则闯关模式加载 1~20 关手工名局
      let levelConfig: string | undefined = this.replayConfig;
      if (!levelConfig && this.campaignMode && this.currentLevel >= 1 && this.currentLevel <= CAMPAIGN_LEVEL_COUNT) {
        try {
          const resp = await fetch(`${import.meta.env.BASE_URL}levels/level_${1000 + this.currentLevel}.json`);
          if (resp.ok) {
            const text = await resp.text();
            if (text.startsWith('CB_ENC') || text.startsWith('{')) {
              levelConfig = text;
            }
          }
        } catch { /* A failed puzzle fetch must not start a different board. */ }
        if (!levelConfig) {
          this.cleanupScene();
          this.start();
          this.ui.showToast(t('formation.loadError'), 3);
          return;
        }
      }
      this.turnManager = new WasmTurnManager(this.currentLevel, this.replaySeed, levelConfig);
      if (binding) {
        this.turnManager.setRecordBinding(binding);
      }
      if (!hash) {
        this.turnManager.markRecordUnpublishable('err.identity_invalid');
      } else if (!binding || this.turnManager.recordPublishError) {
        this.turnManager.markRecordUnpublishable(this.turnManager.recordPublishError ?? 'toast.engineCompat');
      }
      const bs = this.turnManager.board;
      Layout.update(cw, ch, bs.cols, bs.rows);
      setBoardParams(Layout.boardOrigin.x, Layout.boardOrigin.y, Layout.cellSize, bs.cols, bs.rows);
      this.boardRenderer.draw(bs.cols, bs.rows);
      this.intersectionRenderer.renderAllIntersections(bs.cols, bs.rows);
    }
    // LoongLamp — injected into HUD left slot
    this.loongLamp = new LoongLamp();
    const lampSlot = document.getElementById('hud-lamp-slot');
    if (lampSlot) lampSlot.appendChild(this.loongLamp.container);
    if (this.hasInventory) this.loongLamp.show();
    this.ui.setSessionEarnedLoongSouls(this.getUnsettledLoongSoulCount());
    this.loongLamp.setCount(this.getDisplayedLoongSoulCount());
    this.pieceRenderer.renderAll([...this.turnManager.enemyUnits, ...this.turnManager.hand]);
    this.intersectionRenderer.showForbiddenZones(this.turnManager.forbiddenZone.getAllZonePoints());
    this.refreshUI();
    const scene = this.effectPlayer;
    // If restored game is already won/lost, show settlement immediately
    if (this.turnManager.gameResult !== GameResult.NONE) {
      setTimeout(() => { if (scene===this.effectPlayer && !this.isAnimating) this.checkGameOver(); }, 500);
    } else {
      setTimeout(() => { if (scene===this.effectPlayer && !this.isAnimating) this.checkStalemate(); }, 600);
    }
    this.ui.setPendingItemUsage(this.turnManager.pendingItemUsage.pendingUsage);
    if (!this.preserveIncompatibleSave) {
      if (restoredSave) {
        if (!SaveManager.loadTurnSnapshot()) SaveManager.initializeTurnSnapshots(this.turnManager.exportState());
      } else {
        SaveManager.initializeTurnSnapshots(this.turnManager.exportState());
        this.saveCheckpoint();
      }
    }

    this.ui.refreshQuickBar();
    const goal = this.invitation?.target;
    if (goal || this.invitation?.legacyScore !== undefined || this.campaignMode || this.dailyChallengeDate) {
      const hint = document.createElement('button');
      hint.className = 'v1-tip';
      const goalText = goal ? t('v1.goal', { ...goal, pieces: goal.pieces ?? '–' })
        : this.invitation?.legacyScore !== undefined ? t('v1.oldGoal', { score: this.invitation.legacyScore }) : '';
      const name = this.campaignMode ? getFormationName(this.currentLevel)
        : this.dailyChallengeDate ? t('daily.levelTag', { date: this.dailyChallengeDate }) : '';
      const summary = goalText || (this.campaignMode
        ? t('v1.guidance', { par: engineBridge.formationPar, max: engineBridge.turnLimit }) : '');
      const caption = [name, summary].filter(Boolean).join(' · ');
      const tip = this.campaignMode ? t('v1.starRules') : t('help.rule5');
      hint.textContent = caption;
      hint.addEventListener('click', () => { hint.textContent = hint.textContent === caption ? tip : caption; });
      document.getElementById('ui-bottom-area')?.prepend(hint);
    }

    // 调试统计：新一局/换关重置计时并开启第一回合；回放模式不记录
    this.turnStats.onSceneInit(!isReplay, this.currentLevel);

    // V1-015: If in replay mode, show playback controls and auto-start playback
    if (this.pendingReplayRecord) {
      const record = this.pendingReplayRecord;
      this.pendingReplayRecord = null;
      this.replayRunner?.destroy();
      this.replayRunner = new ReplayPlaybackRunner({
        onPlace: (wasmCode, col, row) => this.replayPlace(wasmCode, col, row),
        onUndo: () => this.onUndo(),
        onSkip: () => this.onSkipTurn(),
        onConfirm: () => this.onConfirm(),
        onSpeed: speed => this.effectPlayer.setReplaySpeed(speed),
        onUseItem: (code) => {
          this.turnManager.useItem(code as EngineItemType);
          this.refreshUI();
        },
        onComplete: () => {
          this.checkGameOver();
        },
        onClose: () => {
          this.cleanupScene();
          const onQuit = () => { this.start(); };
          if (this.replayCtrl?.reshow(onQuit)) {
            // 分享面板已重新显示，等用户关闭后再回主菜单
          } else {
            this.start();
          }
        },
        isAnimating: () => this.isAnimating,
        isGameOver: () => this.turnManager.gameResult !== GameResult.NONE,
        showToast: (msg, dur) => this.ui.showToast(msg, dur ?? 2),
      });
      this.replayRunner.start(record);
    }

    // Synchronous re-measure now that ui-hand and quick bar are populated.
    // The initial Layout.update (line ~306/352) ran before fromSaveData, so
    // ui-hand was still empty (height≈16px) and handTop was too high — cellSize
    // and boardOrigin were computed against a stale hand panel. refreshUI →
    // refreshHUD → updateHand has now filled ui-hand, so re-measure immediately
    // to avoid rendering pieces at the wrong positions during the rAF gap.
    this.onResize();
    const measure = () => { if (this.effectPlayer===scene) this.onResize(); };
    // Re-measure board layout now that UI elements are visible.
    // Use double-rAF: first frame schedules measurement after the browser has
    // had a chance to lay out the freshly-built DOM (CSS/fonts may still be
    // settling when init() runs synchronously after ui.init()). Second rAF
    // catches late layout shifts after the first paint. setTimeout fallback
    // covers inactive-tab case where rAF is throttled.
    requestAnimationFrame(() => {
      measure();
      requestAnimationFrame(measure);
    });
    setTimeout(measure, 200);
    // Font loading is the last common cause of late layout shifts: ui-hand
    // height depends on the rendered font metrics of hand pieces, so when
    // @font-face resolves after the 200ms fallback, handTop changes silently
    // and the board keeps the stale cellSize/boardOrigin — pieces then appear
    // off their grid intersections. Re-measure once fonts are ready, plus a
    // longer 1s fallback for slow networks where fonts.ready is delayed.
    if (document.fonts?.ready) {
      document.fonts.ready.then(measure);
    }
    setTimeout(measure, 1000);

    this.app.stage.eventMode = 'static';
    this.app.stage.hitArea = this.app.screen;
    this.app.stage.removeAllListeners();
    this.app.stage.on('pointerdown', (e) => this.onPointerDown(e));
    this.app.stage.on('pointermove', (e) => this.onPointerMove(e));
    this.app.stage.on('pointerup', (e) => this.onPointerUp(e));
    this.app.stage.on('pointerupoutside', (e) => this.onPointerUp(e));
    if (this.boundOnResize) window.removeEventListener('resize', this.boundOnResize);
    this.boundOnResize = () => {
      if (this._resizeTimer) clearTimeout(this._resizeTimer);
      this._resizeTimer = setTimeout(() => this.onResize(), 100);
    };
    window.addEventListener('resize', this.boundOnResize);
    if (this.boundOnKeyDown) window.removeEventListener('keydown', this.boundOnKeyDown);
    this.boundOnKeyDown = (e) => this.onKeyDown(e);
    window.addEventListener('keydown', this.boundOnKeyDown);
    if (this.boundOnPieceStyleChange) window.removeEventListener('piecestylechange', this.boundOnPieceStyleChange);
    this.boundOnPieceStyleChange = () => { if (!this.isAnimating) this.refreshUI(); };
    window.addEventListener('piecestylechange', this.boundOnPieceStyleChange);

    // 接入屏幕震动目标 + reduced-motion 偏好
    this.effectPlayer.setShakeTarget(this.app.stage);

    if (this.turnManager.recordPublishError === 'err.ruleset_outdated') {
      this.ui.showToast(t('toast.legacyResumeLocalOnly'), 5);
    } else if (this.turnManager.recordPublishError) {
      this.ui.showToast(t(this.turnManager.recordPublishError), 5);
    }
    if (AudioManager.getInstance().getBgmVolume() > 0) AudioManager.getInstance().playBgm();
  }

  // ═══════════════════════════════════════════════════════════════════
  //  UI State
  // ═══════════════════════════════════════════════════════════════════

  private refreshUI(): void {
    const aliveGuards = this.turnManager.enemyUnits.filter(u => this.isRoyalGuardUnit(u)).length;
    const hasGeneral = this.turnManager.enemyUnits.some(u => u.alive && u.pieceType === PieceType.GENERAL);
    const annotatedEnemies = this.turnManager.enemyUnits
      .filter(u => u.alive)
      .map(u => {
        (u as any).isRoyalGuard = hasGeneral && this.isRoyalGuardUnit(u);
        (u as any).isShielded = u.pieceType === PieceType.GENERAL && aliveGuards > 0;
        return u;
      });
    const units = [
      ...annotatedEnemies,
      ...this.turnManager.hand.filter(u => u.alive),
      ...this.turnManager.placed,
      ...this.turnManager.boardPieces,
    ];
    this.pieceRenderer.renderAll(units);
    this.intersectionRenderer.clearPreviewMarkers();
    // Add order badges to placed pieces on board (gold circle + black digit)
    const selectedPiece = this.turnManager.phase === GamePhase.PLACE_PIECE && this.turnManager.selectedHandIndex >= 0
      ? this.turnManager.hand[this.turnManager.selectedHandIndex]
      : undefined;
    const formationInspect = engineBridge.formationPar && (selectedPiece || this.turnManager.placed.length > 0)
      ? this.turnManager.inspectFormation(selectedPiece?.pieceType)
      : null;
    this.baseFormationInspect = formationInspect;

    this.turnManager.placed.forEach((p, i) => {
      if (!p.position) return;
      const wrapper = this.pieceRenderer.getContainer(p.id);
      if (!wrapper) return;
      // Remove old badge if exists
      const old = wrapper.getChildByLabel?.('order-badge');
      if (old) { old.removeFromParent(); old.destroy(); }
      // Badge container
      const badge = new Container();
      badge.label = 'order-badge';
      const gfx = new Graphics();
      gfx.circle(0, 0, 9).fill({ color: 0xffd700 }).stroke({ width: 1, color: 0xffffff, alpha: 0.5 });
      badge.addChild(gfx);
      const txt = new Text({
        text: `${i + 1}`,
        style: { fontSize: 10, fill: 0x000000, fontFamily: 'Arial', fontWeight: '700' },
      });
      txt.anchor.set(0.5);
      badge.addChild(txt);
      badge.x = Layout.pieceRadius*.68; badge.y = -Layout.pieceRadius*.68;
      wrapper.addChild(badge);
    });
    if (formationInspect) {
      this.applyFormationBadges(formationInspect.intercepts, formationInspect.exhausted);
    } else {
      this.applyFormationBadges([], []);
    }
    if (!engineBridge.formationPar && !this.turnManager.unsealed) {
      this.intersectionRenderer.showForbiddenZones(this.turnManager.forbiddenZone.getAllZonePoints());
    } else {
      this.intersectionRenderer.showForbiddenZones([]);
    }
    this.ui.setConfirmVisible(this.turnManager.canConfirm());
    this.ui.setDebugMode(this.debugMode, () => {
      this.ui.showDebugModal(this.turnManager.hand.map(p => p.pieceType as PieceType), (types) => {
        engineBridge.clearHand();
        for (const t of types) this.turnManager.addHandPiece(t);
        this.refreshUI();
        this.ui.showToast(t('toast.handSetDone'), 1.5);
      });
    });
    this.refreshHUD();
    if (this.turnManager.phase !== GamePhase.PLACE_PIECE) {
      this.intersectionRenderer.clearSkillPreview();
      this.intersectionRenderer.clear();
    } else if (this.turnManager.selectedHandIndex >= 0) {
      // Bug 2 fix: 选中的手牌落子阶段必须显示可落子黄点
      const validPoints = this.turnManager.getValidPlacements();
      this.intersectionRenderer.showValidPlacements(validPoints);
      if (formationInspect && selectedPiece) {
        const validSet = new Set(validPoints.map(v => `${v.col},${v.row}`));
        this.intersectionRenderer.showFormationDangerPoints(
          formationInspect.danger.filter(d => validSet.has(`${d.col},${d.row}`)),
        );
      } else {
        this.intersectionRenderer.showFormationDangerPoints([]);
      }
    }
    this.drawLoongFlames();
    // 命令式重建棋子/指示层不经过 gsap，手动补帧（渲染按需化后不再每帧重绘）
    renderNow();
  }

  /** Animate soul orbs flying from consumed flame positions to the LoongLamp. */
  private playSoulFlight(flamePositions: { col: number; row: number }[], onComplete: () => void): void {
    const rect = this.loongLamp.container.getBoundingClientRect();
    const lampX = rect.left + rect.width / 2;
    const lampY = rect.top + rect.height / 2;
    let completed = 0;
    let finished = false;
    const orbTimelines: gsap.core.Timeline[] = [];
    const total = flamePositions.length;
    const perFlame = 3; // soul orbs per flame
    if (total === 0 || this.effectPlayer.reduced) { onComplete(); return; }
    const scene = this.effectPlayer;
    let safetyTimer: ReturnType<typeof setTimeout>;
    const safeComplete = () => {
      if (finished) return;
      finished = true;
      clearTimeout(safetyTimer);
      onComplete();
    };
    // Safety: stop pending animations and finish cleanly after 4 seconds.
    safetyTimer = setTimeout(() => {
      if (scene!==this.effectPlayer) return;
      console.warn('[soulFlight] safety timeout — forcing onComplete');
      for (const timeline of orbTimelines) timeline.kill();
      for (const child of [...this.previewLayer.children]) {
        if (child.label === 'soul-orb') { child.removeFromParent(); child.destroy(); }
      }
      safeComplete();
    }, 4000);

    // Fade out sacrifice pieces and flame effects concurrently with soul flight
    for (const fp of flamePositions) {
      const key = `${fp.col},${fp.row}`;
      const wrapper = this._sacrificeWrappers.get(key);
      if (wrapper) {
        gsap.to(wrapper, { alpha: 0, duration: 0.45, ease: 'power2.in' });
      }
      const flameGfx = this._flameGraphics.get(key);
      if (flameGfx) {
        gsap.to(flameGfx, { alpha: 0, duration: 0.45, ease: 'power2.in' });
      }
    }
    this._sacrificeWrappers.clear();

    for (let fi = 0; fi < total; fi++) {
      const from = logicalToScreen(flamePositions[fi].col, flamePositions[fi].row);
      const stagger = fi * 0.1;

      for (let i = 0; i < perFlame; i++) {
        const dragon = this.shatterPool?.getMask(this.shatterPool.getPlayerKey(PieceType.LOONG_FLAME));
        const orb = dragon ? new Sprite(dragon) : new Graphics().circle(0,0,4).fill(0xffd365);
        if (orb instanceof Sprite) {
          orb.anchor.set(.5);
          orb.scale.set(.48);
          orb.tint = i%2 ? 0xd7b171 : 0xffedac;
        }
        orb.label = 'soul-orb';
        orb.x = from.x + (Math.random() - 0.5) * 8;
        orb.y = from.y;
        this.previewLayer.addChild(orb);

        // Arc path: brisk curve toward lamp
        const midX = (orb.x + lampX) / 2 + (Math.random() - 0.5) * 30;
        const midY = (orb.y + lampY) / 2 - 18 - Math.random() * 20;
        const dur = 0.65 + Math.random() * 0.25;

        const ot = gsap.timeline({
          delay: stagger + i * 0.05,
          onComplete: () => {
            orb.removeFromParent();
            orb.destroy();
            completed++;
            if (completed >= total * perFlame) {
              safeComplete();
            }
          },
        });
        orbTimelines.push(ot);
        // Gentle rise toward midpoint
        ot.to(orb, {
          x: midX, y: midY, alpha: 0.95,
          duration: dur * 0.4, ease: 'sine.out',
        }, 0);
        // Descend to lamp + shrink
        ot.to(orb, {
          x: lampX, y: lampY, alpha: 0,
          duration: dur * 0.6, ease: 'power2.in',
        });
        ot.to(orb.scale, {
          x: 0.15, y: 0.15,
          duration: dur * 0.55, ease: 'power3.in',
        });
      }
    }
  }

  // Active flame particle timelines for cleanup
  private _flameTweens: gsap.core.Timeline[] = [];
  /** Cached flame position signature — skip rebuild if unchanged (prevents particle reset on every refreshUI) */
  private _flamePositionsKey: string = '';
  // Sacrifice piece wrappers keyed by "col,row", captured before resolve, faded during soul flight
  private _sacrificeWrappers: Map<string, Container> = new Map();
  // Flame base+glow graphics keyed by "col,row", faded alongside sacrifice pieces
  private _flameGraphics: Map<string, Container> = new Map();

  private drawLoongFlames(): void {
    // Skip rebuild if flame positions haven't changed — prevents particle
    // system reset on every refreshUI (hand select, place piece, etc.)
    const positionsKey = this.turnManager.loongFlamePositions
      .map(p => `${p.col},${p.row}`).join('|');
    if (positionsKey === this._flamePositionsKey && this._flameTweens.length > 0) {
      return;  // positions unchanged, existing particles still running
    }
    this._flamePositionsKey = positionsKey;

    // Kill all active flame particle timelines
    for (const t of this._flameTweens) t.kill();
    this._flameTweens = [];
    this.loongFlameLayer.removeChildren();
    this._flameGraphics.clear();

    // No flames — nothing to draw
    if (this.turnManager.loongFlamePositions.length === 0) return;

    for (const pos of this.turnManager.loongFlamePositions) {
      const screenPos = logicalToScreen(pos.col, pos.row);
      const key = `${pos.col},${pos.row}`;

      // Wrap base+glow in a container so we can fade them as a unit
      const flameContainer = new Container();
      flameContainer.x = screenPos.x;
      flameContainer.y = screenPos.y;

      // Base glow — warm amber ring on the ground
      const base = new Graphics();
      base.circle(0, 0, 16).fill({ color: 0xff6600, alpha: 0.12 });
      base.circle(0, 0, 10).fill({ color: 0xffaa00, alpha: 0.18 });
      flameContainer.addChild(base);

      // ── Fire ember particles ──
      const spawnEmber = (): void => {
          const ember = new Graphics();
          // Outer glow — orange/amber, semi-transparent
          const outerSize = 4 + Math.random() * 5;
          const outerColor = [0xff4400, 0xff6600, 0xff8c00, 0xffaa00][
            Math.floor(Math.random() * 4)];
          ember.circle(0, 0, outerSize).fill({ color: outerColor, alpha: 0.5 });
          // Inner core — yellow/white, brighter
          ember.circle(0, 0, outerSize * 0.45).fill({
            color: 0xffffff, alpha: 0.7 + Math.random() * 0.3,
          });
          ember.x = screenPos.x + (Math.random() - 0.5) * 16;
          ember.y = screenPos.y - Math.random() * 6;
          // Z-order: newer embers on top
          this.loongFlameLayer.addChild(ember);

          const driftX = (Math.random() - 0.5) * 24;
          const riseY = -24 - Math.random() * 40;
          const dur = 1.7 + Math.random() * 2.6;  // slow rise (-30%)
          const wobble = (Math.random() - 0.5) * 8;

          const et = gsap.timeline({
            onComplete: () => { ember.removeFromParent(); ember.destroy(); },
          });
          // Rise + drift with wobble
          et.to(ember, {
            x: ember.x + driftX + wobble,
            duration: dur * 0.5, ease: 'sine.inOut',
          }, 0);
          et.to(ember, {
            x: ember.x + driftX - wobble,
            duration: dur * 0.5, ease: 'sine.inOut',
          }, dur * 0.5);
          // Slow rise and fade
          et.to(ember, {
            y: ember.y + riseY,
            alpha: 0,
            duration: dur, ease: 'power2.out',
          }, 0);
          // Shrink via scale (PixiJS ObservablePoint, GSAP-safe)
          et.to(ember.scale, {
            x: 0.2, y: 0.2,
            duration: dur, ease: 'power2.out',
          }, 0);
        };

        // Initial burst + continuous spawning. Infinite repeat is safe now:
        // cleanupScene() kills all flame tweens on scene exit, and the
        // position-key guard above prevents redundant rebuilds on refreshUI.
        for (let i = 0; i < 4; i++) spawnEmber();
        const tl = gsap.timeline({ repeat: -1, repeatDelay: 0.35 });
        tl.call(() => spawnEmber());
        this._flameTweens.push(tl);

      this.loongFlameLayer.addChild(flameContainer);
      this._flameGraphics.set(key, flameContainer);
    }
  }

  private getUnsettledLoongSoulCount(): number {
    if (!this.hasInventory || !this.turnManager) return 0;
    return Math.max(0, this.turnManager.loongSoulsCollectedThisGame - this.turnManager.settledSouls);
  }

  private getDisplayedLoongSoulCount(): number {
    return engineBridge.getPlatformItemCount('loong_soul') + this.getUnsettledLoongSoulCount();
  }

  private refreshHUD(): void {
    const stormCharge = this.animatingStormCharge !== null ? this.animatingStormCharge : this.turnManager.stormCharge;
    const stormFrac = this.turnManager.MAX_STORM_CHARGE > 0 ? Math.min(1, stormCharge / this.turnManager.MAX_STORM_CHARGE) : 0;
    const enemyCount = this.turnManager.enemyUnits.filter(u => u.alive && !u.isStatue).length;
    this.ui.updateHUD({
      level: this.currentLevel,
      modeLabel: this.invitation ? t('v1.hudFriend') : this.dailyChallengeDate ? t('v1.hudDaily')
        : this.hasInventory ? t('v1.hudEndless') : undefined,
      dailyLabel: this.dailyChallengeDate?.slice(5).replace('-', '/'),
      score: this.turnManager.score, enemyCount, stormProgress: stormFrac, stormActive: !engineBridge.formationPar,
      provisionsRemaining: this.turnManager.provisionsRemaining, provisionsLimit: this.turnManager.provisionsLimit,
      provisionsBonus: this.turnManager.provisionsBonus,
    });
    this.ui.setSessionEarnedLoongSouls(this.getUnsettledLoongSoulCount());
    this.loongLamp?.setCount(this.getDisplayedLoongSoulCount());
    // 粮草成本随棋子属性从引擎查（引擎唯一来源），供手牌左下角角标显示
    const toInfo = (p: any): PieceInfo => {
      const wasmPt = TS_PIECE_TO_WASM[p.pieceType as PieceType] ?? WasmPieceType.PAWN;
      return {
        id: p.id, pieceType: p.pieceType, skillName: p.skill.name ?? '',
        provisionCost: engineBridge.formationPar ? 0 : engineBridge.getUnitSpec(wasmPt)?.provisionCost ?? 0,
      };
    };
    this.ui.updateHand(this.turnManager.hand.map(toInfo), this.turnManager.selectedHandIndex,
      this.turnManager.placed.map(toInfo), this.turnManager.summonedThisTurn);
  }

  // ═══════════════════════════════════════════════════════════════════
  //  Input
  // ═══════════════════════════════════════════════════════════════════

  private applyFormationBadges(
    intercepts: { col: number; row: number }[],
    exhausted: { col: number; row: number }[],
  ): void {
    for (const e of this.turnManager.enemyUnits) {
      if (!e.alive || !e.position) continue;
      const wrapper = this.pieceRenderer.getContainer(e.id);
      if (!wrapper) continue;
      const oldEx = wrapper.getChildByLabel?.('exhausted-badge');
      if (oldEx) { oldEx.removeFromParent(); oldEx.destroy({ children: true }); }
      const isEx = exhausted.some(ex => ex.col === e.position!.col && ex.row === e.position!.row);
      const glyph = wrapper.getChildByLabel?.('glyph');
      if (glyph) glyph.alpha = isEx ? 0.65 : (e.active ? 1 : 0.5);
      if (isEx) {
        const badge = new Container();
        badge.label = 'exhausted-badge';
        const bg = new Graphics();
        bg.circle(0, 0, 7.5).fill({ color: CONFIG.COLORS.EXHAUSTED_BADGE, alpha: 0.92 }).stroke({ width: 1.2, color: 0xd0d7de, alpha: 0.85 });
        const txt = new Text({
          text: t('formation.exhaustedBadge'),
          style: { fontSize: 8.5, fill: 0xffffff, fontFamily: 'Arial', fontWeight: '700' },
        });
        txt.anchor.set(0.5);
        badge.addChild(bg, txt);
        badge.x = -Layout.pieceRadius * 0.65;
        badge.y = Layout.pieceRadius * 0.65;
        wrapper.addChild(badge);
      }
    }
    for (const p of this.turnManager.placed) {
      if (!p.position) continue;
      const wrapper = this.pieceRenderer.getContainer(p.id);
      if (!wrapper) continue;
      const oldDanger = wrapper.getChildByLabel?.('danger-badge');
      if (oldDanger) { oldDanger.removeFromParent(); oldDanger.destroy({ children: true }); }
      const isDoomed = intercepts.some(it => it.col === p.position!.col && it.row === p.position!.row);
      if (isDoomed) {
        const dBadge = new Container();
        dBadge.label = 'danger-badge';
        const dGfx = new Graphics();
        dGfx.circle(0, 0, 8).fill({ color: CONFIG.COLORS.THREAT_LINE, alpha: 0.96 }).stroke({ width: 1.3, color: 0xffffff, alpha: 0.85 });
        const dTxt = new Text({
          text: t('formation.doomedBadge'),
          style: { fontSize: 9, fill: 0xffffff, fontFamily: 'Arial', fontWeight: '700' },
        });
        dTxt.anchor.set(0.5);
        dBadge.addChild(dGfx, dTxt);
        dBadge.x = -Layout.pieceRadius * 0.65;
        dBadge.y = Layout.pieceRadius * 0.65;
        wrapper.addChild(dBadge);
      }
    }
  }

  private restoreBaseFormationBadges(): void {
    if (!engineBridge.formationPar) return;
    if (this.baseFormationInspect) {
      this.applyFormationBadges(this.baseFormationInspect.intercepts, this.baseFormationInspect.exhausted);
    } else {
      this.applyFormationBadges([], []);
    }
  }

  private saveCheckpoint(): void {
    // 回放模式或已触发旧存档保护时不写入存档（避免覆盖用户真实进度）
    if (this.replayRunner?.isReplay || this.pendingReplayRecord || this.preserveIncompatibleSave) return;
    if (this.turnManager.gameResult === GameResult.NONE) {
      const snapshot = this.turnManager.exportState();
      if (snapshot._wasmState?.length) SaveManager.saveGameState({ ...snapshot, runKey: this.runKey });
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.key === 't' || e.key === 'T') { if (this.isAnimating) return; if (this.currentThemeId === 'ink') void this.switchTheme('gold'); else if (this.currentThemeId === 'gold') void this.switchTheme('shatter'); else void this.switchTheme('ink'); return; }
    // Space / Esc: 跳过当前技能动效
    if (e.key === ' ' || e.key === 'Escape') { this.effectPlayer.skip(); return; }
    if (DEBUG_PIECE_CLICK && (e.key === 'g' || e.key === 'G')) { this.dumpEngineState(); return; }
    if (!this.debugMode) return;
    if (e.key === 'd' || e.key === 'D') { const types = [PieceType.PAWN, PieceType.CHARIOT, PieceType.CANNON, PieceType.HORSE, PieceType.ELEPHANT, PieceType.ADVISOR, PieceType.GENERAL]; this.turnManager.addHandPiece(types[Math.floor(Math.random() * types.length)]); this.refreshUI(); this.ui.showToast('Debug: ' + t('toast.handSetDone'), 1.5); }
    if (e.key === 'v' || e.key === 'V') { this.turnManager.forceVictory(); this.refreshUI(); this.checkGameOver(); }
  }

  /** 调试：dump 引擎侧真相（敌人/禁区/龙息/棋盘 camp），定位前后端不同步 */
  private dumpEngineState(): void {
    const enemies = engineBridge.getEnemies();
    const forbidden = engineBridge.getForbidden();
    const flames = engineBridge.getLoongFlamePositions();
    const { cols, rows } = engineBridge.getBoardSize();
    const grid: string[][] = [];
    for (let r = 0; r < rows; r++) {
      grid[r] = [];
      for (let c = 0; c < cols; c++) {
        const camp = engineBridge.getCellCamp(c, r);  // C++: 0=NONE 1=PLAYER 2=ENEMY
        grid[r][c] = camp === 2 ? 'E' : camp === 1 ? 'P' : '.';
      }
    }
    console.log('[debug] engine dump', {
      enemies, forbidden, flames, grid,
      forbiddenCount: forbidden.length,
      placed: this.turnManager.placed.map(p => ({ type: p.pieceType, at: p.position })),
      boardPieces: this.turnManager.boardPieces.map(p => ({ type: p.pieceType, at: p.position })),
    });
  }

  /** Only offset a drag from the hand. A tap on the board targets the actual intersection. */
  private getAimCoords(x: number, y: number, isTouch: boolean): { x: number; y: number } {
    if (!isTouch) return { x, y };
    return { x, y: y - Math.round((Layout.cellSize || 48) * 0.85) };
  }

  private inEnemyPalace(col: number, row: number): boolean {
    const cc = Math.floor(this.turnManager.board.cols / 2);
    const minC = Math.max(0, cc - 1);
    const maxC = Math.min(this.turnManager.board.cols - 1, cc + 1);
    return col >= minC && col <= maxC && row >= 0 && row <= 2;
  }

  /** 与 C++ TurnManager::is_royal_guard 保持一致 */
  private isRoyalGuardUnit(u: PieceObj): boolean {
    if (!u.alive || u.camp !== Camp.ENEMY || u.isCity || u.isStatue || u.pieceType === PieceType.GENERAL) {
      return false;
    }
    if (u.pieceType === PieceType.ADVISOR || u.pieceType === PieceType.ELEPHANT) return true;
    return u.position !== null && this.inEnemyPalace(u.position.col, u.position.row);
  }

  /** 拖拽/悬停实时预览：计入同回合先手已放棋子的破盾连携效果 */
  private updatePlacementPreview(col: number, row: number, isValid: boolean): void {
    const idx = this.turnManager.selectedHandIndex;
    const piece = idx >= 0 ? this.turnManager.hand[idx] : undefined;
    if (!piece || !isValid) {
      this.intersectionRenderer.clearSkillPreview();
      this.restoreBaseFormationBadges();
      return;
    }

    const previewKey = [piece.id,col,row,this.turnManager.placed.length,this.turnManager.unsealed ? 1 : 0,Layout.cellSize].join();
    if (this.intersectionRenderer.hasPreview(previewKey)) return;
    const range = piece.skill.getAttackRange({ col, row });
    this.intersectionRenderer.showSkillRange(range);
    const paths = (hits:ReturnType<typeof engineBridge.formationPreview>) => {
      this.intersectionRenderer.showRoutes({col,row},piece.pieceType,range,hits,engineBridge.getBoardSize(),
        p=>this.pieceRenderer.getContainerAt(p.col,p.row)?.label as PieceType|undefined,!!engineBridge.formationPar);
      const badges:Container[]=[];
      for (const p of this.turnManager.placed) {
        const badge = this.pieceRenderer.getContainer(p.id)?.getChildByLabel('order-badge');
        if (badge && hits.some(h=>h.origin?.col===p.position?.col && h.origin?.row===p.position?.row)) badges.push(badge);
      }
      this.intersectionRenderer.setAim(previewKey,getPieceIconTexture(piece.pieceType,true),{col,row},badges);
    };
    if (engineBridge.formationPar) {
      const inspect = this.turnManager.inspectFormation(piece.pieceType, col, row);
      this.applyFormationBadges(inspect.intercepts, inspect.exhausted);
      const hits = inspect.hits;
      const selfIntercept = inspect.intercepts.find(i => i.col === col && i.row === row);
      const allyIntercepts = inspect.intercepts.filter(i => !(i.col === col && i.row === row));
      const markers: PreviewTargetMarker[] = hits.map(p => ({ col: p.col, row: p.row, kind: 'kill' }));
      const general = this.turnManager.enemyUnits.find(u => u.alive && u.pieceType === PieceType.GENERAL);
      const wins = !selfIntercept && hits.some(p => general?.position?.col === p.col && general.position.row === p.row);
      const remainingGuardPositions = this.turnManager.enemyUnits
        .filter(u => this.isRoyalGuardUnit(u) && u.position && !hits.some(h => h.col === u.position!.col && h.row === u.position!.row))
        .map(u => u.position!);
      const shieldedGeneralHit = !wins && !!general?.position
        && remainingGuardPositions.length > 0
        && range.some(p => p.col === general.position!.col && p.row === general.position!.row);
      if (shieldedGeneralHit && general?.position) {
        markers.push({ col: general.position.col, row: general.position.row, kind: 'shield' });
      }
      const attackerChar = selfIntercept
        ? (ENEMY_PIECE_CHARS[selfIntercept.attackerType] || PIECE_LABELS[selfIntercept.attackerType] || '')
        : '';
      const loss = allyIntercepts.length;
      const summary = selfIntercept
        ? t('formation.intercepted', { piece: attackerChar })
        : loss > 0
          ? (wins ? t('formation.finishWithLoss', { loss })
            : hits.length ? t('formation.previewWithLoss', { n: hits.length, loss })
            : t('formation.allyIntercepted', { n: loss }))
          : wins ? t('formation.finish')
          : hits.length ? t('formation.preview', { n: hits.length, pieces: new Set(hits.map(p => p.step)).size })
          : shieldedGeneralHit ? t('preview.shieldBlocked')
          : t('formation.setup');
      const badgeColor = selfIntercept
        ? CONFIG.COLORS.THREAT_LINE
        : loss > 0
          ? 0xff9f43
          : hits.length
            ? 0xffd700
            : shieldedGeneralHit
              ? 0x00d2d3
              : 0x8de8dc;
      this.intersectionRenderer.showPreviewMarkers(col, row, markers, summary, badgeColor);
      if (shieldedGeneralHit && general?.position) {
        this.intersectionRenderer.showShieldTethers(general.position, remainingGuardPositions);
      }
      paths(hits);
      if (inspect.intercepts.length > 0) {
        this.intersectionRenderer.showThreatSources(
          inspect.intercepts,
          p => (p.col === col && p.row === row
            ? piece.pieceType
            : this.pieceRenderer.getContainerAt(p.col, p.row)?.label as PieceType | undefined),
          hits,
        );
      }
      return;
    }

    // 推演先序已放置棋子的击杀，实时反映“第1步破盾 -> 第2步斩首”
    let remainingGuards = this.turnManager.enemyUnits.filter(u => this.isRoyalGuardUnit(u)).length;
    const preKilledIds = new Set<string>();
    for (const prev of this.turnManager.placed) {
      if (!prev.position) continue;
      const pWasm = TS_PIECE_TO_WASM[prev.pieceType as PieceType] ?? WasmPieceType.PAWN;
      const pSpec = engineBridge.getUnitSpec(pWasm);
      if (!pSpec) continue;
      const pRange = prev.skill.getAttackRange(prev.position);
      for (const pt of pRange) {
        const target = this.turnManager.enemyUnits.find(
          u => u.alive && !preKilledIds.has(u.id) && u.position?.col === pt.col && u.position?.row === pt.row
        );
        if (!target) continue;
        const tWasm = target.isStatue ? WasmPieceType.STATUE : target.isCity ? WasmPieceType.CITY : (TS_PIECE_TO_WASM[target.pieceType as PieceType] ?? WasmPieceType.PAWN);
        const tSpec = engineBridge.getUnitSpec(tWasm);
        const guardBlocked = target.pieceType === PieceType.GENERAL && remainingGuards > 0;
        if (!guardBlocked && tSpec && pSpec.attack >= tSpec.defense) {
          preKilledIds.add(target.id);
          if (this.isRoyalGuardUnit(target)) remainingGuards = Math.max(0, remainingGuards - 1);
        }
      }
    }

    const attackerWasm = TS_PIECE_TO_WASM[piece.pieceType as PieceType] ?? WasmPieceType.PAWN;
    const attackerSpec = engineBridge.getUnitSpec(attackerWasm);

    const markers: PreviewTargetMarker[] = [];
    let kills = 0;
    let shields = 0;
    let allies = 0;
    let willDecapitate = false;
    let shieldedGeneralPos: { col: number; row: number } | null = null;

    for (const p of range) {
      const enemy = this.turnManager.enemyUnits.find(
        u => u.alive && !preKilledIds.has(u.id) && u.position?.col === p.col && u.position?.row === p.row
      );
      if (enemy) {
        const targetWasm = enemy.isStatue
          ? WasmPieceType.STATUE
          : enemy.isCity
            ? WasmPieceType.CITY
            : (TS_PIECE_TO_WASM[enemy.pieceType as PieceType] ?? WasmPieceType.PAWN);
        const targetSpec = engineBridge.getUnitSpec(targetWasm);
        const blockedByGuard = enemy.pieceType === PieceType.GENERAL && remainingGuards > 0;
        const canKill = !blockedByGuard && !!attackerSpec && !!targetSpec && attackerSpec.attack >= targetSpec.defense;
        if (canKill) {
          kills++;
          if (enemy.pieceType === PieceType.GENERAL) willDecapitate = true;
          markers.push({ col: p.col, row: p.row, kind: 'kill' });
        } else {
          shields++;
          if (blockedByGuard) shieldedGeneralPos = { col: p.col, row: p.row };
          markers.push({ col: p.col, row: p.row, kind: 'shield' });
        }
      }

      const ally = this.turnManager.boardPieces.find(
        u => u.alive && u.position?.col === p.col && u.position?.row === p.row && u.pieceType !== PieceType.GENERAL
      );
      if (ally) {
        allies++;
        markers.push({ col: p.col, row: p.row, kind: 'ally' });
      }
    }

    let summary = '';
    let badgeColor = 0xffd700;
    if (willDecapitate) {
      summary = t('preview.decapitate');
      badgeColor = 0xffd700;
    } else if (kills > 0 && allies > 0) {
      summary = `${t('preview.kills', { n: kills })} · ${t('preview.allyRisk', { n: allies })}`;
      badgeColor = 0xff6b35;
    } else if (kills > 0) {
      const mult = kills >= 2 ? ` ×${(1 + 0.1 * kills).toFixed(1)}` : '';
      summary = `${t('preview.kills', { n: kills })}${mult}`;
      badgeColor = kills >= 3 ? 0xffd700 : 0xff4757;
    } else if (allies > 0) {
      summary = t('preview.allyRisk', { n: allies });
      badgeColor = 0xff6b35;
    } else if (shields > 0) {
      summary = shieldedGeneralPos ? t('preview.shieldBlocked') : t('preview.immune');
      badgeColor = 0x00d2d3;
    }

    this.intersectionRenderer.showPreviewMarkers(col, row, markers, summary, badgeColor);
    if (shieldedGeneralPos) {
      const aliveGuardPositions = this.turnManager.enemyUnits
        .filter(u => this.isRoyalGuardUnit(u) && !preKilledIds.has(u.id) && u.position)
        .map(u => u.position!);
      this.intersectionRenderer.showShieldTethers(shieldedGeneralPos, aliveGuardPositions);
    }
    paths([]);
  }

  private clearEnemyInspect(): void {
    document.getElementById('enemy-inspect-tip')?.remove();
    this.intersectionRenderer.clearEnemyThreat();
    renderNow();
  }

  /** 点击敌方棋子/城池/石像时单独高亮它的禁区并弹出克制说明 */
  private inspectEnemyAt(col: number, row: number): boolean {
    const enemy = this.turnManager.enemyUnits.find(
      u => u.alive && u.position?.col === col && u.position?.row === row
    );
    if (!enemy) {
      this.clearEnemyInspect();
      return false;
    }

    const aliveGuards = this.turnManager.enemyUnits.filter(u => this.isRoyalGuardUnit(u)).length;
    const wasmPt = enemy.isStatue
      ? WasmPieceType.STATUE
      : enemy.isCity
        ? WasmPieceType.CITY
        : (TS_PIECE_TO_WASM[enemy.pieceType as PieceType] ?? WasmPieceType.PAWN);
    const threatRange = (enemy.isCity || enemy.isStatue)
      ? []
      : engineBridge.getSkillRange(wasmPt, col, row, WasmCamp.ENEMY);

    this.intersectionRenderer.showEnemyThreat(col, row, threatRange);
    renderNow();

    let desc = '';
    if (enemy.isStatue) {
      desc = t(engineBridge.formationPar ? 'formation.stone' : 'inspect.statue');
    } else if (enemy.isCity) {
      desc = t('inspect.city');
    } else if (enemy.pieceType === PieceType.GENERAL) {
      desc = aliveGuards > 0
        ? t('inspect.generalShielded', { n: aliveGuards })
        : t('inspect.generalExposed');
    } else if (this.isRoyalGuardUnit(enemy) && this.turnManager.enemyUnits.some(u => u.alive && u.pieceType === PieceType.GENERAL)) {
      desc = `${PIECE_LABELS[enemy.pieceType] ?? ''} · ${t('inspect.royalGuard')}`;
    } else {
      desc = `${PIECE_LABELS[enemy.pieceType] ?? ''} · ${t(engineBridge.formationPar ? 'formation.enemy' : 'inspect.regular')}`;
    }

    document.getElementById('enemy-inspect-tip')?.remove();
    const tip = document.createElement('div');
    tip.id = 'enemy-inspect-tip';
    tip.className = 'enemy-inspect-tip';
    tip.textContent = desc;
    tip.addEventListener('click', () => this.clearEnemyInspect());
    document.body.appendChild(tip);
    return true;
  }

  private cleanupHandDrag(): void {
    if (this.handDragCleanup) {
      this.handDragCleanup();
      this.handDragCleanup = null;
    }
    this.isTouchPlacing = false;
    this.activeTouchTarget = null;
    this.activeLockedTarget = null;
    this.intersectionRenderer.clearReticle();
    this.intersectionRenderer.clearSkillPreview();
    this.restoreBaseFormationBadges();
  }

  /** 从手牌区直接按下并拖入棋盘瞄准，抬手即落子 */
  private handleHandDragStart(handIdx: number, startX: number, startY: number, pointerType: string): void {
    if (this.isAnimating) return;
    this.cleanupHandDrag();

    const isTouch = pointerType !== 'mouse';
    let dragStartedBoard = false;

    const onMove = (ev: PointerEvent) => {
      if (this.isAnimating) {
        this.cleanupHandDrag();
        renderNow();
        return;
      }
      const aim = this.getAimCoords(ev.clientX, ev.clientY, isTouch);
      if (!dragStartedBoard) {
        const moved = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        if (moved < 10 || aim.y >= Layout.boardBottom) return;
        this.onHandSelect(handIdx);
        if (this.turnManager.phase !== GamePhase.PLACE_PIECE) {
          this.cleanupHandDrag();
          return;
        }
        dragStartedBoard = true;
        this.isTouchPlacing = true;
      }

      if (aim.y >= Layout.boardBottom) {
        this.activeTouchTarget = null;
        this.activeLockedTarget = null;
        this.intersectionRenderer.clearReticle();
        this.intersectionRenderer.clearSkillPreview();
        this.restoreBaseFormationBadges();
        renderNow();
        return;
      }

      const mag = screenToLogicalMagnetic(aim.x, aim.y, this.activeLockedTarget);
      if (mag) {
        this.activeTouchTarget = mag.point;
        this.activeLockedTarget = mag.isLocked ? mag.point : null;
        const validPoints = this.turnManager.getValidPlacements();
        const isValid = validPoints.some(vp => vp.col === mag.point.col && vp.row === mag.point.row);
        this.intersectionRenderer.showReticle(mag.point.col, mag.point.row, aim.x, aim.y, isValid, mag.isLocked, isTouch);
        this.updatePlacementPreview(mag.point.col, mag.point.row, isValid);
      } else {
        this.activeTouchTarget = null;
        this.activeLockedTarget = null;
        this.intersectionRenderer.clearReticle();
        this.intersectionRenderer.clearSkillPreview();
        this.restoreBaseFormationBadges();
      }
      renderNow();
    };

    const onEnd = (ev: PointerEvent) => {
      const target = this.activeTouchTarget;
      const aim = this.getAimCoords(ev.clientX, ev.clientY, isTouch);
      const shouldPlace = ev.type === 'pointerup' && dragStartedBoard && !!target && aim.y < Layout.boardBottom;
      this.cleanupHandDrag();
      renderNow();
      if (shouldPlace && target) {
        this.doPlacePiece(target.col, target.row, aim.x, aim.y);
      }
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    this.handDragCleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
    };
  }

  private onPointerDown(event: any): void {
    if (this.isAnimating) return;
    // Reject clicks in the hand/quick-bar area
    if (event.global.y >= Layout.boardBottom) return;

    // 优先采用磁吸计算（支持 39px 范围内的磁吸吸附落子）
    const mag = screenToLogicalMagnetic(event.global.x, event.global.y, this.activeLockedTarget);
    const point = mag ? mag.point : screenToLogical(event.global.x, event.global.y);
    if (!point) return;
    // 调试：URL 带 debug=1 时，点击棋子打印其完整参数（unit + 引擎 UnitSpec 属性）
    if (DEBUG_PIECE_CLICK) {
      // getUnitAt 对敌方格返回 PAWN 占位——真实类型须从 enemyUnits/placed/boardPieces 取
      const enemy = this.turnManager.enemyUnits.find(e =>
        e.alive && e.position?.col === point.col && e.position?.row === point.row);
      const dbgUnit = enemy ?? this.turnManager.board.getUnitAt(point.col, point.row);
      if (dbgUnit && dbgUnit.position) {
        const wasmPt = TS_PIECE_TO_WASM[dbgUnit.pieceType as PieceType] ?? WasmPieceType.PAWN;
        const spec = engineBridge.getUnitSpec(wasmPt);
        const specView = spec ? { name: WasmPieceNames[spec.type] ?? spec.type, ...spec } : null;
        console.log(`[debug] piece @(${dbgUnit.position.col},${dbgUnit.position.row}) camp=${dbgUnit.camp} phase=${this.turnManager.phase}`, { unit: dbgUnit, spec: specView });
      }
    }
    if (this.turnManager.phase === GamePhase.PLACE_PIECE || this.turnManager.phase === GamePhase.CONFIRMING || this.turnManager.phase === GamePhase.SELECT_HAND) {
      const u = this.turnManager.board.getUnitAt(point.col, point.row);
      if (u && u.camp === Camp.PLAYER) {
        const removedId = u.id;
        this.clearEnemyInspect();
        this.intersectionRenderer.removeSkillRange(removedId);
        this.turnManager.removePlaced(removedId);
        const idx = this.turnManager.hand.findIndex(h => h.id === removedId);
        if (idx >= 0) this.turnManager.selectHand(idx);
        this.saveCheckpoint();
        this.refreshUI(); return;
      }
      if (this.inspectEnemyAt(point.col, point.row)) {
        return;
      }
    }
    if (this.turnManager.phase === GamePhase.PLACE_PIECE) {
      if (event.pointerType === 'touch') {
        const aim = event.global;
        if (aim.y >= Layout.boardBottom) return;
        const mag = screenToLogicalMagnetic(aim.x, aim.y, this.activeLockedTarget);
        if (mag) {
          this.isTouchPlacing = true;
          this.activeTouchTarget = mag.point;
          this.activeLockedTarget = mag.isLocked ? mag.point : null;
          const validPoints = this.turnManager.getValidPlacements();
          const isValid = validPoints.some(vp => vp.col === mag.point.col && vp.row === mag.point.row);
          this.intersectionRenderer.showReticle(mag.point.col, mag.point.row, aim.x, aim.y, isValid, mag.isLocked, true);
          this.updatePlacementPreview(mag.point.col, mag.point.row, isValid);
          renderNow();
        }
      } else {
        const mag = screenToLogicalMagnetic(event.global.x, event.global.y, this.activeLockedTarget);
        const target = mag ? mag.point : point;
        if (target) {
          this.intersectionRenderer.clearReticle();
          this.intersectionRenderer.clearSkillPreview();
          this.intersectionRenderer.clearHover();
          this.doPlacePiece(target.col, target.row, event.global.x, event.global.y);
        }
      }
    }
  }

  private onPointerMove(event: any): void {
    if (this.isAnimating) return;
    if (this.isTouchPlacing) {
      const aim = event.global;
      if (aim.y >= Layout.boardBottom) {
        this.activeTouchTarget = null;
        this.activeLockedTarget = null;
        this.intersectionRenderer.clearReticle();
        this.intersectionRenderer.clearSkillPreview();
        this.restoreBaseFormationBadges();
        renderNow();
        return;
      }
      const mag = screenToLogicalMagnetic(aim.x, aim.y, this.activeLockedTarget);
      if (mag) {
        this.activeTouchTarget = mag.point;
        this.activeLockedTarget = mag.isLocked ? mag.point : null;
        const validPoints = this.turnManager.getValidPlacements();
        const isValid = validPoints.some(vp => vp.col === mag.point.col && vp.row === mag.point.row);
        this.intersectionRenderer.showReticle(mag.point.col, mag.point.row, aim.x, aim.y, isValid, mag.isLocked, true);
        this.updatePlacementPreview(mag.point.col, mag.point.row, isValid);
      } else {
        this.activeTouchTarget = null;
        this.activeLockedTarget = null;
        this.intersectionRenderer.clearReticle();
        this.intersectionRenderer.clearSkillPreview();
        this.restoreBaseFormationBadges();
      }
      renderNow();
      return;
    }
    // Reject hover below board area
    if (event.global.y >= Layout.boardBottom) {
      this.intersectionRenderer.clearHover();
      this.intersectionRenderer.clearReticle();
      this.intersectionRenderer.clearSkillPreview();
      this.restoreBaseFormationBadges();
      renderNow();
      return;
    }

    // 桌面端鼠标在落子阶段（已选手牌）移入棋盘时，同样触发磁吸对齐瞄准框与实时击杀预览
    if (this.turnManager.phase === GamePhase.PLACE_PIECE) {
      const mag = screenToLogicalMagnetic(event.global.x, event.global.y, this.activeLockedTarget);
      if (mag) {
        this.activeLockedTarget = mag.isLocked ? mag.point : null;
        this.activeTouchTarget = mag.point;
        const validPoints = this.turnManager.getValidPlacements();
        const isValid = validPoints.some(vp => vp.col === mag.point.col && vp.row === mag.point.row);
        this.intersectionRenderer.clearHover();
        this.intersectionRenderer.showReticle(mag.point.col, mag.point.row, event.global.x, event.global.y, isValid, mag.isLocked, false);
        this.updatePlacementPreview(mag.point.col, mag.point.row, isValid);
      } else {
        this.activeLockedTarget = null;
        this.activeTouchTarget = null;
        this.intersectionRenderer.clearReticle();
        this.intersectionRenderer.clearSkillPreview();
        this.intersectionRenderer.clearHover();
        this.restoreBaseFormationBadges();
      }
      renderNow();
      return;
    }

    const point = screenToLogical(event.global.x, event.global.y);
    if (point) this.intersectionRenderer.showHover(point.col, point.row);
    else this.intersectionRenderer.clearHover();
    // hover 指示是纯命令式 Graphics 更新，需手动补帧
    renderNow();
  }

  private onPointerUp(event: any): void {
    if (this.isAnimating) return;
    if (!this.isTouchPlacing) return;
    const aim = event.global;
    this.isTouchPlacing = false;
    this.activeLockedTarget = null;
    this.intersectionRenderer.clearReticle();
    this.intersectionRenderer.clearSkillPreview();
    this.restoreBaseFormationBadges();
    renderNow();

    if (this.activeTouchTarget && aim.y < Layout.boardBottom) {
      const target = this.activeTouchTarget;
      this.activeTouchTarget = null;
      this.doPlacePiece(target.col, target.row, aim.x, aim.y);
    } else {
      this.activeTouchTarget = null;
    }
  }

  private onHandSelect(index: number): void {
    if (this.isAnimating) return;
    // Allow switching selection even when another piece is already selected
    if (this.turnManager.phase === GamePhase.PLACE_PIECE) {
      this.turnManager.selectedHandIndex = -1;
      (this.turnManager as any).phase = GamePhase.SELECT_HAND;
    }
    if (this.turnManager.phase !== GamePhase.SELECT_HAND) return;
    if (!this.turnManager.selectHand(index)) {
      // 选牌失败：粮草耗尽 → 弹尽粮绝弹窗（木牛流马 / 投降）；
      // 剩余不足但未耗尽 → toast（selectHand 失败路径已实时刷新 provisionsRemaining）
      if (this.turnManager.provisionsRemaining <= 0) {
        this.showProvisionsExhaustedDialog();
      } else {
        this.ui.showToast(t('toast.noProvisions'), 1.5);
      }
      return;
    }
    this.refreshUI();
    this.checkStalemate();
  }

  /** 弹尽粮绝：要么用木牛流马加粮草，要么投降认输（引擎 force_defeat 走正常 LOSE 结算） */
  private showProvisionsExhaustedDialog(): void {
    document.getElementById('provisions-dialog')?.remove();
    const hasWagon = this.hasInventory && engineBridge.getPlatformItemCount('provision_wagon') > 0;
    const overlay = document.createElement('div');
    overlay.className = 'ui-panel overlay provisions-dialog';
    overlay.id = 'provisions-dialog';
    overlay.innerHTML = `
      <div class="provisions-dialog-card">
        <div class="provisions-dialog-title">${t('provisions.exhaustedTitle')}</div>
        <div class="provisions-dialog-body">${t('provisions.exhaustedBody')}</div>
        <div class="provisions-dialog-actions">
          ${hasWagon ? `<button class="btn-wagon" id="btn-provisions-wagon">${t('provisions.useWagon')}</button>` : ''}
          <button class="btn-surrender" id="btn-provisions-surrender">${t('provisions.surrender')}</button>
          <button class="btn-dialog-cancel" id="btn-provisions-cancel">${t('confirm.cancel')}</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#btn-provisions-wagon')?.addEventListener('click', async () => {
      overlay.remove();
      // 复用背包使用路径（含 pendingItemUsage/存档/toast）
      await this.ui.onBackpackUseItem?.('provision_wagon');
      this.refreshUI();
    });
    overlay.querySelector('#btn-provisions-surrender')!.addEventListener('click', () => {
      overlay.remove();
      this.turnManager.forceDefeat();
      this.refreshUI();
      this.checkGameOver();
    });
    overlay.querySelector('#btn-provisions-cancel')!.addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  }

  /** 检查是否陷入困毙（已落子为 0 且无任何合法空位可出牌） */
  private checkStalemate(): boolean {
    if (this.turnManager.gameResult !== GameResult.NONE || this.isAnimating) return false;
    if (this.pendingReplayRecord || this.replayRunner?.isReplay) return false;
    if (this.turnManager.phase !== GamePhase.SELECT_HAND && this.turnManager.phase !== GamePhase.PLACE_PIECE) return false;

    // 只要已落子 >= 1，即可直接确认出牌，不会困毙
    if (this.turnManager.placed.length >= 1) return false;

    const validPoints = this.turnManager.getBoardValidPlacements();
    if (validPoints.length >= 1) return false;

    // 若已解禁，但全盘可用空位依然为 0，则无药可救
    const hasUnseal = this.hasInventory && !this.turnManager.unsealed && engineBridge.getPlatformItemCount('unseal') > 0;
    this.showStalemateDialog(hasUnseal, validPoints.length, 1);
    return true;
  }

  private showStalemateDialog(hasUnseal: boolean, validCount: number, neededCount: number): void {
    if (document.getElementById('stalemate-dialog')) return;
    const overlay = document.createElement('div');
    overlay.className = 'ui-panel overlay provisions-dialog';
    overlay.id = 'stalemate-dialog';
    const bodyText = hasUnseal
      ? t('stalemate.exhaustedBody', { valid: validCount, need: neededCount })
      : t('stalemate.noItemBody', { valid: validCount, need: neededCount });
    overlay.innerHTML = `
      <div class="provisions-dialog-card">
        <div class="provisions-dialog-title">⚠️ ${t('stalemate.title')}</div>
        <div class="provisions-dialog-body">${bodyText}</div>
        <div class="provisions-dialog-actions">
          ${hasUnseal ? `<button class="btn-wagon" id="btn-stalemate-unseal">${t('stalemate.useUnseal')}</button>` : ''}
          <button class="btn-surrender" id="btn-stalemate-defeat">${t('stalemate.defeat')}</button>
          <button class="btn-dialog-cancel" id="btn-stalemate-cancel">${t('confirm.cancel')}</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    if (hasUnseal) {
      overlay.querySelector('#btn-stalemate-unseal')?.addEventListener('click', async () => {
        overlay.remove();
        await this.ui.onBackpackUseItem?.('unseal');
        this.refreshUI();
        this.checkStalemate();
      });
    }

    overlay.querySelector('#btn-stalemate-defeat')!.addEventListener('click', () => {
      overlay.remove();
      this.turnManager.forceDefeat('err.no_valid_moves');
      this.refreshUI();
      this.checkGameOver();
    });

    overlay.querySelector('#btn-stalemate-cancel')!.addEventListener('click', () => overlay.remove());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  }

  private onUndo(): void {
    if (this.isAnimating) return;
    const last = this.turnManager.placed[this.turnManager.placed.length - 1];
    if (last) this.intersectionRenderer.removeSkillRange(last.id);
    if (this.turnManager.undoLastPlacement()) { this.saveCheckpoint(); this.refreshUI(); this.ui.showToast(t('toast.undoLast'), 1.5); }
  }
  private onSkipTurn(): void {
    if (this.isAnimating) return;
    this.turnStats.endTurn();
    this.turnManager.skipTurn();
    this.intersectionRenderer.clearAll();
    if (this.turnManager.gameResult !== GameResult.NONE) {
      this.checkGameOver();
      return;
    }
    this.saveCheckpoint();
    this.refreshUI();
    if (!this.preserveIncompatibleSave) {
      SaveManager.rotateTurnSnapshots(this.turnManager.exportState());
    }
    this.turnStats.startTurn(this.currentLevel);
    this.ui.showToast(t('toast.skipTurn'), 1.5);
  }

  // ═══════════════════════════════════════════════════════════════════
  //  Confirm & Resolve
  // ═══════════════════════════════════════════════════════════════════

  private onConfirm(): void {
    if (this.isAnimating || !this.turnManager.canConfirm()) return;
    this.clearEnemyInspect();


    this.turnStats.endTurn();
    // R2：confirm 前 snapshot 引擎聚合分，用于按类别拆分本回合每步得分（引擎权威）
    const prevDetails = {
      pieces: this.turnManager.piecesScore,
      city: this.turnManager.cityScore,
      statue: this.turnManager.statueScore,
      ally: this.turnManager.allyLostPenalty,
    };
    const prevStorm = this.turnManager.stormCharge;
    const prevScore = this.turnManager.score;
    const steps = this.turnManager.confirm();
    const enemyKillsThisTurn = steps.reduce((acc, s) => acc + s.targets.filter(t => t.eid).length, 0);
    this.isAnimating = true;
    // 引擎已结算本回合：turnManager.score 为权威新值；animScore 从旧值起步，飘分按类别增量累加
    this.prevTurnScore = prevScore;
    this.turnNewScore = this.turnManager.score;
    this.animScore = prevScore;
    this.perKillScore = this.turnManager.buildPerKillScores(prevDetails, steps);
    this.comboStep = 0;
    this.intersectionRenderer.clearAll();
    const finishTurn = () => {
      this.isAnimating = false;
      // R2：引擎权威对齐。飘分仅覆盖类别基础分（pieces/city/statue/ally），
      // 连击/星/额外奖励在回合末一次性补齐，保证累计分 == 引擎结算分。
      const drift = this.turnNewScore - this.animScore;
      if (drift !== 0) {
        // drift 应为 combo/star/bonus（>= 0）；负 drift 说明类别拆分与引擎不符，需排查
        console.assert(drift >= 0, '[R2] unexpected score drift:', { animScore: this.animScore, turnNewScore: this.turnNewScore, drift });
        this.animScore = this.turnNewScore;
        this.turnManager.score = this.turnNewScore;
        this.refreshHUD();
      }
      this.perKillScore.clear();
      // 恢复 BGM（终局击杀高潮可能已压低）
      AudioManager.getInstance().restoreBgm();
      if (!engineBridge.formationPar && !this.turnManager.unsealed) {
        this.intersectionRenderer.showForbiddenZones(this.turnManager.forbiddenZone.getAllZonePoints());
      } else {
        this.intersectionRenderer.showForbiddenZones([]);
      }
      if (this.pendingResize) this.onResize(); else this.refreshUI();
      this.saveCheckpoint();
      if (!this.preserveIncompatibleSave && this.turnManager.gameResult === GameResult.NONE) {
        SaveManager.rotateTurnSnapshots(this.turnManager.exportState());
      }
      // Delay settlement so the battle climax (shake/flash/vignette/slow-mo) has room to breathe
      const active = this.effectPlayer;
      setTimeout(() => { if (active===this.effectPlayer && !this.isAnimating) this.checkGameOver(); }, 350);
      setTimeout(() => { if (active===this.effectPlayer && !this.isAnimating) this.checkStalemate(); }, 450);
      // 本回合结算完成：下一回合计时开始（游戏若已结束则计时器空跑，无记录）
      this.turnStats.startTurn(this.currentLevel);
    };

    // Cache wrappers of placed pieces on flame positions BEFORE resolve clears them
    this._sacrificeWrappers.clear();
    for (const fp of this.turnManager.loongFlamePositions) {
      const piece = this.turnManager.placed.find(
        p => p.position?.col === fp.col && p.position?.row === fp.row
      );
      if (piece) {
        const w = this.pieceRenderer.getContainer(piece.id);
        if (w) this._sacrificeWrappers.set(`${fp.col},${fp.row}`, w);
      }
    }

    this.playResolveSteps(steps, () => {
      this.intersectionRenderer.clearAll();
      const spawns = this.turnManager.afterResolve();
      this.animatingStormCharge = null;  // 回退到引擎权威值（消耗后的剩余）
      const stormRewarded = !engineBridge.formationPar && this.turnManager.gameResult === GameResult.NONE
        && (prevStorm + enemyKillsThisTurn >= this.turnManager.MAX_STORM_CHARGE)
        && (this.turnManager.stormCharge < prevStorm + enemyKillsThisTurn);
      const flames = [...this.turnManager.consumedFlames];
      // 结算后顺序（与引擎 after_resolve 一致）：招兵买马 → 龙魂（非阻塞飞行） → 风暴
      const afterRecruit = () => {
        if (stormRewarded) {
          this.ui.showToast(t('toast.stormHero'), 2.5);
        }
        if (flames.length > 0 && this.hasInventory) {
          // 龙魂飞行不阻塞下一回合操控，光球飞抵后刷新灯笼
          this.playSoulFlight(flames, () => {
            this.ui.setSessionEarnedLoongSouls(this.getUnsettledLoongSoulCount());
            this.loongLamp.setCount(this.getDisplayedLoongSoulCount());
            this.loongLamp.pulseArrival();
          });
        }
        if (spawns.length > 0) {
          this.playStormSpawnEffects(spawns, finishTurn);
        } else {
          finishTurn();
        }
      };
      const recruits = this.turnManager.recruitSpawns;
      if (recruits.length > 0) {
        this.playRecruitSpawnEffects(recruits, afterRecruit);
      } else {
        afterRecruit();
      }
    });
  }

  private playResolveSteps(steps: ResolveStep[], onComplete: () => void): void {
    this.animatingStormCharge = this.turnManager.stormCharge;
    const audio = AudioManager.getInstance();
    const at = (p:Point) => this.pieceRenderer.getContainerAt(p.col,p.row);
    const types = steps.map(s => s.enemyInterceptType ? s.enemyInterceptType
      : s.playerPieceIndex===-1 ? PieceType.GENERAL
      : s.playerPieceIndex===-2 ? PieceType.LOONG_PIECE
      : this.turnManager.placed[s.playerPieceIndex]?.pieceType ?? PieceType.PAWN);
    const generals = steps.map(s => s.targets.some(p=>p.eid && at(p)?.label===PieceType.GENERAL));
    const last = steps.reduce((n,s,i)=>s.targets.some(p=>p.eid) ? i : n,-1);
    const lastKill = generals[last] || !this.turnManager.enemyUnits.some(u=>u.alive && !u.isStatue) ? last : -1;
    const guards = this.turnManager.enemyUnits.filter(u=>this.isRoyalGuardUnit({...u, alive:true})
      && u.position && at(u.position)?.getChildByLabel('guard'));
    const general = this.turnManager.enemyUnits.find(u=>u.pieceType===PieceType.GENERAL && u.position && at(u.position));
    this.effectPlayer.playSteps(this.previewLayer, steps, types, onComplete, {
      at, board:engineBridge.getBoardSize(), lastKill,
      onCast: i => {
        const step = steps[i];
        at(step.origin)?.getChildByLabel('order-badge')?.destroy();
        if (step.playerPieceIndex===-1) {
          document.querySelector('.bonus-title-overlay')?.remove();
          audio.duckBgm();
        }
        audio.playBrush(types[i],step.playerPieceIndex===-1,step.enemyInterceptType ? 0.85 : getPentatonicRate(this.comboStep));
      },
      onLaunch: i => {
        const launchSfx = PIECE_LAUNCH_SOUNDS[types[i]];
        if (launchSfx) audio.play(launchSfx);
      },
      onHit: i => {
        const step=steps[i], type=types[i], final=i===lastKill;
        if (step.enemyInterceptType) {
          audio.play(PIECE_HIT_SOUNDS[type] ?? 'hit-light', { rate: 0.92 });
          this.haptic(6);
          const victimPos = step.targets[0];
          if (victimPos) this.showInterceptPop(victimPos.col, victimPos.row);
          return;
        }
        const kill=step.targets.some(p=>p.eid);
        const meeting=step.playerPieceIndex===-1;
        audio.play(step.targets.length || type===PieceType.LOONG_PIECE ? PIECE_HIT_SOUNDS[type] : 'hit-light',
          {rate:final ? 1 : getPentatonicRate(this.comboStep)});
        if (final) audio.duckBgm();
        this.haptic(meeting ? 24 : final ? 18 : kill ? 7+Math.min(6,this.comboStep*3) : 4);
        if (kill) this.comboStep++;
        if (meeting) {
          this.lastVictoryCallout=t('victoryKingsMeeting');
        } else if (generals[i]) {
          this.lastVictoryCallout=t('bonusKingslayer');
          this.showTitleDirectly('bonus_kingslayer',1500,850);
        } else if (kill && engineBridge.formationPar && steps.slice(0,i).some(prev=>
            prev.playerPieceIndex>=0 && prev.playerPieceIndex>step.playerPieceIndex && prev.targets.some(p=>p.eid))) {
          this.lastVictoryCallout=t('formation.relay');
          this.showTitleDirectly('formation.relay',-1,650);
        } else if (kill) this.showBonusTitle(step,type);
      },
      onRemove: (i,skipped) => {
        const step=steps[i];
        for (const p of step.targets) {
          const id=p.eid ?? p.aid;
          if (!id) continue;
          if (!skipped && !step.enemyInterceptType) this.showScorePop(p.col,p.row,id);
          this.pieceRenderer.removePiece(id);
        }
        if (step.playerPieceIndex===-2) {
          const dragon=this.turnManager.placed.find(p=>p.position?.col===step.origin.col && p.position.row===step.origin.row);
          if (dragon) this.pieceRenderer.removePiece(dragon.id);
        }
        if (general?.position && guards.length && !guards.some(g=>g.position && at(g.position))) {
          const wrapper=at(general.position);
          wrapper?.getChildByLabel('shield')?.destroy();
          wrapper?.getChildByLabel('shield-badge')?.destroy({children:true});
        }
        if (this.animatingStormCharge!==null && !step.enemyInterceptType) {
          this.animatingStormCharge+=step.targets.filter(p=>p.eid||p.aid).length;
          if (!skipped) this.refreshHUD();
        }
      },
    });
  }

  /** 移动端触觉反馈（无声环境/无振动设备自动忽略） */
  private haptic(ms: number): void {
    try { navigator.vibrate?.(ms); } catch { /* ignore */ }
  }

  /** Detect whether this step triggered a bonus, mirroring C++ resolve_all logic */
  private detectBonusForStep(step: ResolveStep, pieceType: PieceType): { bonusKey: string; score: number } | null {
    // Only regular player piece steps can trigger combat bonuses
    if (step.playerPieceIndex < 0) return null;

    const enemyKills = step.targets.filter(t => t.eid).length;

    switch (pieceType) {
      case PieceType.CANNON:
        if (enemyKills >= 5) return { bonusKey: 'bonus_cannon_t2', score: 200 };
        if (enemyKills >= 3) return { bonusKey: 'bonus_cannon', score: 100 };
        break;
      case PieceType.HORSE:
      case PieceType.HORSE_IRON:
        if (enemyKills >= 7) return { bonusKey: 'bonus_horse_t3', score: 500 };
        if (enemyKills >= 4) return { bonusKey: 'bonus_horse_t2', score: 300 };
        if (enemyKills >= 2) return { bonusKey: 'bonus_horse', score: 150 };
        break;
      case PieceType.CHARIOT:
      case PieceType.CHARIOT_TANK:
        if (enemyKills >= 4) return { bonusKey: 'bonus_chariot_t2', score: 300 };
        if (enemyKills >= 2) return { bonusKey: 'bonus_chariot_t1', score: 150 };
        break;
      case PieceType.ELEPHANT:
      case PieceType.ELEPHANT_MENMA:
        if (enemyKills >= 1) return { bonusKey: 'bonus_elephant', score: 80 };
        break;
      case PieceType.GENERAL:
        if (enemyKills > 0) return { bonusKey: 'bonus_general', score: 150 };
        break;
    }
    return null;
  }

  /** Map internal bonus key to i18n key */
  private bonusKeyToI18n(bonusKey: string): string {
    const map: Record<string, string> = {
      bonus_cannon: 'bonusCannon',
      bonus_cannon_t2: 'bonusCannonT2',
      bonus_horse: 'bonusHorse',
      bonus_horse_t2: 'bonusHorseT2',
      bonus_horse_t3: 'bonusHorseT3',
      bonus_chariot_t1: 'bonusChariotT1',
      bonus_chariot_t2: 'bonusChariotT2',
      bonus_elephant: 'bonusElephant',
      bonus_general: 'bonusGeneral',
      bonus_kingslayer: 'bonusKingslayer',
      bonus_kings_meeting: 'bonusKingsMeeting',
      victory_kings_meeting: 'victoryKingsMeeting',
      victory_normal: 'victoryNormal',
      skill_recruit: 'skillRecruit',
    };
    return map[bonusKey] ?? bonusKey;
  }

  /** Show a golden title overlay by bonus key directly (for non-piece bonuses); score < 0 时不显示分数 */
  private showTitleDirectly(bonusKey: string, score: number, displayMs = 1800): void {
    const name = t(this.bonusKeyToI18n(bonusKey));
    const scoreText = score >= 0 ? `+${score}` : '';
    const titleEl = document.createElement('div');
    titleEl.className = 'bonus-title-overlay';
    titleEl.innerHTML = `
      <div class="bonus-title-card">
        <div class="bonus-title-name">${name}</div>
        ${score >= 0 ? `<div class="bonus-title-score">${scoreText}</div>` : ''}
      </div>
    `;
    document.querySelector('.bonus-title-overlay')?.remove();
    document.body.appendChild(titleEl);
    requestAnimationFrame(() => titleEl.classList.add('show'));
    setTimeout(() => {
      titleEl.classList.remove('show');
      titleEl.classList.add('hide');
      setTimeout(() => titleEl.remove(), 500);
    }, displayMs);
  }

  private showBonusTitle(step: ResolveStep, pieceType: PieceType): void {
    const bonus = this.detectBonusForStep(step, pieceType);
    if (!bonus) return;

    const titleEl = document.createElement('div');
    titleEl.className = 'bonus-title-overlay';
    const name = pieceType===PieceType.CANNON && step.targets.filter(p=>p.eid).length===4
      ? t('bonusCannonFour') : t(this.bonusKeyToI18n(bonus.bonusKey));
    const scoreText = bonus.score >= 0 ? `+${bonus.score}` : `${bonus.score}`;
    titleEl.innerHTML = `
      <div class="bonus-title-card">
        <div class="bonus-title-name">${name}</div>
        <div class="bonus-title-score">${scoreText}</div>
      </div>
    `;
    document.querySelector('.bonus-title-overlay')?.remove();
    document.body.appendChild(titleEl);

    // Trigger CSS animation
    requestAnimationFrame(() => titleEl.classList.add('show'));

    // Auto-remove after animation
    setTimeout(() => {
      titleEl.classList.remove('show');
      titleEl.classList.add('hide');
      setTimeout(() => titleEl.remove(), 500);
    }, 700);
  }

  private playStormSpawnEffects(spawns: { col: number; row: number }[], onComplete: () => void): void {
    // Get storm bar position from DOM
    let originX = window.innerWidth / 2;
    let originY = 60;
    const stormEl = document.querySelector('.storm-bar-outer');
    if (stormEl) {
      const r = stormEl.getBoundingClientRect();
      originX = r.left + r.width / 2;
      originY = r.top;
    }

    const C_RED = 0xe74c3c;
    const audio = AudioManager.getInstance();
    const tl = gsap.timeline({
      onComplete: () => {
        // Render all units so newly spawned obstacles have containers
        this.pieceRenderer.renderAll([
          ...this.turnManager.enemyUnits,
          ...this.turnManager.hand,
          ...this.turnManager.boardPieces,
          ...this.turnManager.placed,
        ]);
        // Fire breathing animation on each obstacle (non-blocking)
        // for (const sp of spawns) {
        //   const unit = this.turnManager.enemyUnits.find(
        //     u => u.position?.col === sp.col && u.position?.row === sp.row
        //   );
        //   if (unit) {
        //     console.log(unit.id,'11111');
        //     const w = this.pieceRenderer.getContainer(unit.id);
        //     if (w) {
        //     console.log(unit.id,'2222');

        //       w.scale.set(0.95);
        //       gsap.to(w.scale, {
        //         x: 1.04, y: 1.04,
        //         duration: 2.2,
        //         ease: 'sine.inOut',
        //         yoyo: true,
        //         repeat: -1,
        //       });
        //     }
        //   }
        // }
        // Finish turn immediately — breathing does not block gameplay
        onComplete();
      },
    });

    for (const spawn of spawns) {
      const pos = logicalToScreen(spawn.col, spawn.row);
      audio.play('storm-spawn');

      // Phase 1 — particle beam from storm bar to spawn point
      const beamCount = 20;
      for (let i = 0; i < beamCount; i++) {
        const size = 2 + Math.floor(Math.random() * 3);
        const color = Math.random() > 0.4 ? C_RED : 0xff6600;
        const p = new Graphics().circle(0, 0, size).fill({ color, alpha: 0.8 });
        p.x = originX; p.y = originY; p.alpha = 0;
        this.previewLayer.addChild(p);
        const delay = (i / beamCount) * 0.35;
        const midX = (originX + pos.x) / 2 + (Math.random() - 0.5) * 50;
        const midY = (originY + pos.y) / 2 + (Math.random() - 0.5) * 30;
        const pTl = gsap.timeline({
          onComplete: () => { p.removeFromParent(); p.destroy(); },
        });
        pTl.set(p, { alpha: 0 }, 0);
        pTl.to(p, { alpha: 0.9, scale: 1.5, duration: 0.06 }, 0);
        pTl.to(p, { x: midX, y: midY, alpha: 0.8, scale: 1, duration: 0.2, ease: 'sine.out' });
        pTl.to(p, { x: pos.x, y: pos.y, alpha: 0, scale: 0.3, duration: 0.2, ease: 'power2.in' });
        tl.add(pTl, delay);
      }

      // Phase 2 — eruption
      const eStart = 0.5;
      // Ground ring
      const ring = new Graphics();
      ring.circle(0, 0, 4).fill({ color: C_RED, alpha: 0.9 });
      ring.circle(0, 0, 10).stroke({ width: 3, color: C_RED, alpha: 0.5 });
      ring.x = pos.x; ring.y = pos.y; ring.scale.set(0);
      this.previewLayer.addChild(ring);
      tl.to(ring, { scale: 4, alpha: 0, duration: 0.35, ease: 'power2.out',
        onComplete: () => { ring.removeFromParent(); ring.destroy(); } }, eStart);
      // Ground afterglow
      const glow = new Graphics().circle(0, 0, 8).fill({ color: 0xff6600, alpha: 0.3 });
      glow.x = pos.x; glow.y = pos.y; glow.scale.set(0);
      this.previewLayer.addChild(glow);
      tl.to(glow, { scale: 2.5, alpha: 0, duration: 0.5, ease: 'power1.out',
        onComplete: () => { glow.removeFromParent(); glow.destroy(); } }, eStart);

      // Energy pillar
      const pillar = new Graphics();
      pillar.rect(-12, -40, 24, 40).fill({ color: 0xff4400, alpha: 0.6 });
      pillar.rect(-8, -50, 16, 50).fill({ color: C_RED, alpha: 0.4 });
      pillar.x = pos.x; pillar.y = pos.y; pillar.scale.y = 0;
      this.previewLayer.addChild(pillar);
      tl.to(pillar.scale, { y: 1, duration: 0.15, ease: 'back.out' }, eStart + 0.05);
      tl.to(pillar, { alpha: 0, duration: 0.25, ease: 'power2.in',
        onComplete: () => { pillar.removeFromParent(); pillar.destroy(); } }, eStart + 0.2);

      // Debris particles
      for (let i = 0; i < 12; i++) {
        const angle = (i / 12) * Math.PI * 2 + Math.random() * 0.3;
        const dist = 25 + Math.random() * 25;
        const sz = 2 + Math.floor(Math.random() * 3);
        const dot = new Graphics().circle(0, 0, sz).fill({ color: Math.random() > 0.5 ? C_RED : 0xff8800, alpha: 0.9 });
        dot.x = pos.x; dot.y = pos.y;
        this.previewLayer.addChild(dot);
        tl.to(dot, {
          x: pos.x + Math.cos(angle) * dist,
          y: pos.y + Math.sin(angle) * dist - 5,
          alpha: 0, scale: 0.2, duration: 0.35, ease: 'power2.out',
          onComplete: () => { dot.removeFromParent(); dot.destroy(); },
        }, eStart + 0.08);
      }
      // Flash
      const flash = new Graphics().circle(0, 0, 24).fill({ color: 0xffffff, alpha: 0.5 });
      flash.x = pos.x; flash.y = pos.y; flash.scale.set(0);
      this.previewLayer.addChild(flash);
      tl.to(flash, { scale: 2, alpha: 0, duration: 0.15, ease: 'power2.out',
        onComplete: () => { flash.removeFromParent(); flash.destroy(); } }, eStart + 0.1);

      tl.set({}, {}, '+=0.15');
    }
  }

  /**
   * 敌将被动"招兵买马"动效编排：
   * 1) 技能提示"招兵买马"（金色标题，无分数）
   * 2) 敌将前摇：原地晃动
   * 3) 分射光线：从敌将同时射向每个被选中的源单位，命中处闪光
   * 4) 源单位再执行复制动效："字"上浮 → 飞向落点 → 落定
   * 引擎已将新单位放入 enemies_（afterResolve 已 syncState）；"字"落定的同时
   * 立即渲染落点真实棋子（不等风暴/龙魂动画后的全量 renderAll，避免空窗断裂感）。
   */
  private playRecruitSpawnEffects(spawns: RecruitSpawn[], onComplete: () => void): void {
    const audio = AudioManager.getInstance();
    // 与 PieceRenderer.addPiece 精灵同尺寸，保证"字"落定变棋子时大小无突变
    const pieceScale = (Layout.pieceRadius * 2 - 3) / 64;
    const tl = gsap.timeline({ onComplete });

    // 技能提示（压缩至 1.2s）
    this.showTitleDirectly('skill_recruit', -1, 1200);

    // 敌将前摇：快速晃动 (~0.18s)
    const gen = this.turnManager.enemyUnits.find(u => u.pieceType === PieceType.GENERAL);
    const genWrapper = gen ? this.pieceRenderer.getContainer(gen.id) : undefined;
    const genPos = genWrapper
      ? { x: genWrapper.x, y: genWrapper.y }
      : gen?.position
        ? logicalToScreen(gen.position.col, gen.position.row)
        : { x: 0, y: 0 };
    if (genWrapper) {
      const origRot = genWrapper.rotation;
      tl.to(genWrapper, { rotation: -0.07, duration: 0.05, ease: 'sine.inOut' }, 0);
      tl.to(genWrapper, { rotation: 0.07, duration: 0.06, ease: 'sine.inOut' }, 0.05);
      tl.to(genWrapper, { rotation: origRot, duration: 0.06, ease: 'sine.inOut' }, 0.11);
    }

    // 分射光线：同时射向源单位（0.12s 到达）
    const BEAM_START = 0.16;
    const BEAM_DUR = 0.12;
    const BEAM_MAX_LEN = 46;
    for (let i = 0; i < spawns.length; i++) {
      const src = logicalToScreen(spawns[i].srcCol, spawns[i].srcRow);
      const dx = src.x - genPos.x;
      const dy = src.y - genPos.y;
      const beam = new Container();
      const line = new Graphics();
      line.alpha = 0.9;
      beam.addChild(line);
      beam.rotation = Math.atan2(dy, dx);
      this.previewLayer.addChild(beam);
      const beamAt = BEAM_START + i * 0.03;
      const state = { t: 0 };
      tl.to(state, {
        t: 1, duration: BEAM_DUR, ease: 'power2.in',
        onUpdate: () => {
          const headX = genPos.x + dx * state.t;
          const headY = genPos.y + dy * state.t;
          const dist = Math.hypot(headX - genPos.x, headY - genPos.y);
          const l = Math.min(dist, BEAM_MAX_LEN);
          beam.x = headX;
          beam.y = headY;
          line.clear()
            .moveTo(-l, 0)
            .lineTo(0, 0)
            .stroke({ width: 3.5, color: 0xffd700, alpha: 0.95 });
        },
      }, beamAt);
      tl.to(beam, {
        alpha: 0, duration: 0.06, ease: 'power1.out',
        onComplete: () => { beam.removeFromParent(); beam.destroy(); },
      }, beamAt + BEAM_DUR);

      // 命中闪光（源单位）
      const hit = new Graphics().circle(0, 0, 7).fill({ color: 0xffd700, alpha: 0.65 });
      hit.x = src.x;
      hit.y = src.y;
      hit.scale.set(0);
      this.previewLayer.addChild(hit);
      tl.to(hit, { scale: 1.7, alpha: 0, duration: 0.16, ease: 'power2.out',
        onComplete: () => { hit.removeFromParent(); hit.destroy(); } },
        beamAt + BEAM_DUR - 0.01);
    }

    // 并行同步飞行 (~0.75s 总耗时)：多个复制棋子近乎同时起飞落定
    const FLY_START = BEAM_START + BEAM_DUR;
    for (let i = 0; i < spawns.length; i++) {
      const sp = spawns[i];
      const offset = FLY_START + i * 0.06;
      const src = logicalToScreen(sp.srcCol, sp.srcRow);
      const dst = logicalToScreen(sp.col, sp.row);
      const tex = getPieceIconTexture(wasmToTsPiece(sp.type as WasmPieceType), false);
      const ghost: Sprite | Text = tex
        ? new Sprite(tex)
        : new Text({
            text: '棋',
            style: {
              fontSize: Math.round(Layout.pieceRadius * 1.25),
              fill: 0xefe4d0, fontFamily: 'STKaiti, KaiTi, serif', fontWeight: '700',
            },
          });
      ghost.anchor.set(0.5);
      ghost.scale.set(tex ? pieceScale : pieceScale * 0.8);
      ghost.x = src.x;
      ghost.y = src.y;
      ghost.alpha = 0;
      this.previewLayer.addChild(ghost);
      if (i === 0) audio.play('storm-spawn');

      // 上浮 (0.12s) → 飞向落点 (0.28s) → 落定消散 (0.10s)
      tl.to(ghost, { alpha: 1, y: src.y - 26, duration: 0.12, ease: 'power2.out' }, offset);
      tl.to(ghost, { x: dst.x, y: dst.y, duration: 0.28, ease: 'power2.inOut' }, offset + 0.12);
      tl.to(ghost, { alpha: 0, scale: pieceScale * 0.8, duration: 0.10, ease: 'power1.in',
        onComplete: () => { ghost.removeFromParent(); ghost.destroy(); } }, offset + 0.40);
      tl.add(() => {
        const unit = this.turnManager.enemyUnits.find(
          u => u.position?.col === sp.col && u.position?.row === sp.row);
        if (!unit) return;
        const w = this.pieceRenderer.addPiece(unit);
        if (w) {
          w.scale.set(0.5);
          gsap.to(w.scale, { x: 1, y: 1, duration: 0.14, ease: 'back.out' });
        }
      }, offset + 0.40);

      // 落点金色闪光
      const flash = new Graphics().circle(0, 0, 8).fill({ color: 0xffd700, alpha: 0.55 });
      flash.x = dst.x;
      flash.y = dst.y;
      flash.scale.set(0);
      this.previewLayer.addChild(flash);
      tl.to(flash, { scale: 2.0, alpha: 0, duration: 0.20, ease: 'power2.out',
        onComplete: () => { flash.removeFromParent(); flash.destroy(); } }, offset + 0.36);
    }
  }

  private showInterceptPop(col: number, row: number): void {
    const pos = logicalToScreen(col, row);
    const txt = new Text({
      text: t('formation.interceptTag'),
      style: { fontSize: 15, fill: CONFIG.COLORS.THREAT_LINE, fontFamily: 'Arial', fontWeight: 'bold', stroke: { color: 0x16090a, width: 3 } },
    });
    txt.anchor.set(0.5);
    txt.x = pos.x;
    txt.y = pos.y - 8;
    this.pieceLayer.addChild(txt);
    gsap.to(txt, {
      y: this.effectPlayer.reduced ? txt.y : pos.y - 34,
      alpha: 0,
      duration: this.effectPlayer.reduced ? 0.16 : 0.45,
      ease: 'power2.out',
      onComplete: () => { txt.removeFromParent(); txt.destroy(); },
    });
  }

  private showScorePop(col: number, row: number, eid: string): void {
    const pos = logicalToScreen(col, row);
    // R2：飘分取引擎类别增量（buildPerKillScores），不再硬编码 150/200/100/-30
    const score = this.perKillScore.get(eid) ?? 0;
    if (score === 0) return; // 无分数变化（如纯位移目标）不弹飘分
    const txt = new Text({
      text: `${score > 0 ? '+' : ''}${Math.round(score)}`,
      style: { fontSize: 20, fill: score < 0 ? 0xe74c3c : 0xffd700, fontFamily: 'Arial', fontWeight: 'bold' },
    });
    txt.anchor.set(0.5); txt.x = pos.x; txt.y = pos.y - 10;
    this.pieceLayer.addChild(txt);
    gsap.to(txt, { y: this.effectPlayer.reduced ? txt.y : pos.y - 42, alpha: 0, duration: this.effectPlayer.reduced ? .18 : .55, ease: 'power2.out', onComplete: () => { txt.removeFromParent(); txt.destroy(); } });
    // 累计分按引擎类别增量推进；连击/星/额外奖励在回合末对齐（见 finishTurn）
    this.animScore += score;
    this.turnManager.score = this.animScore;
    this.refreshHUD();
  }

  // ═══════════════════════════════════════════════════════════════════
  //  Theme
  // ═══════════════════════════════════════════════════════════════════

  async switchTheme(themeName: 'ink' | 'gold' | 'shatter'): Promise<void> {
    this.currentThemeId = themeName;
    // All palettes share the same traced icons and timings.
    if (!this.shatterPool) this.shatterPool = new CharacterShatterPool();
    if (!this.shatterPool.isReady()) await this.shatterPool.init(this.app.renderer);
    this.effectPlayer.setShatterPool(this.shatterPool);
    if (themeName === 'ink') this.effectPlayer.setTheme(INK_THEME);
    else if (themeName === 'gold') this.effectPlayer.setTheme(GOLD_THEME);
    else this.effectPlayer.setTheme(SHATTER_THEME);
  }

  // ═══════════════════════════════════════════════════════════════════
  //  Game Over
  // ═══════════════════════════════════════════════════════════════════

  private checkGameOver(): void {
    const tm = this.turnManager;
    if (tm.gameResult === GameResult.NONE || this.settled) return;
    this.settled = true;
    const isReplay = !!this.pendingReplayRecord || !!this.replayRunner?.isReplay;
    const normal = !isReplay && !this.debugMode && !this.invitation;
    const onQuit = () => { this.cleanupScene(); this.start(); };
    if (!this.preserveIncompatibleSave && !isReplay) SaveManager.clearGameState();
    if (tm.gameResult !== GameResult.WIN) {
      AudioManager.getInstance().playDefeat();
      const reason = engineBridge.turnLimit && tm.turnCount >= engineBridge.turnLimit
        ? t('formation.timeout') : tm.recordPublishError === 'err.surrendered'
        ? t('defeat.reasonSurrendered') : t('defeat.reasonNoMove');
      this.ui.showDefeat(isReplay ? onQuit : () => this.restart(), onQuit, reason);
      return;
    }
    AudioManager.getInstance().play('victory');
    const stars: [boolean, boolean, boolean] = [!!(tm.starMask & 1), !!(tm.starMask & 2), !!(tm.starMask & 4)];
    const result = { stars: tm.totalStars, score: tm.finalScore, turns: tm.turnCount + 1, pieces: tm.usedPieces };
    const data: SettlementData = {
      level: this.currentLevel, piecesScore: tm.piecesScore, cityScore: tm.cityScore,
      statueScore: tm.statueScore, allyLostPenalty: tm.allyLostPenalty, comboGain: tm.comboGain,
      starBonus: tm.starBonus, maxKillsPerStep: tm.maxKillsPerStep, bonusScores: [...tm.bonusScores],
      levelMultiplier: tm.levelMultiplier, finalScore: result.score, totalScore: 0,
      turnCount: result.turns, usedPieces: result.pieces, wagonCount: Math.floor(tm.provisionsBonus / 5),
      win: true, stars, totalStars: result.stars, dailyDate: this.dailyChallengeDate ?? undefined,
      formationName: this.campaignMode ? getFormationName(this.currentLevel) : undefined,
      callout: this.lastVictoryCallout || undefined, endless: this.hasInventory,
      campaignFinished: normal && this.campaignMode && this.currentLevel === CAMPAIGN_LEVEL_COUNT,
    };
    if (this.invitation) {
      const { target, legacyScore } = this.invitation;
      const diff = target ? compareRuns(result, target) : legacyScore !== undefined ? result.score - legacyScore : null;
      data.challengeStatus = t(diff === null ? 'v1.solved' : diff > 0 ? 'v1.beat' : diff < 0 ? 'v1.behind' : 'v1.tie');
    } else if (normal && this.dailyChallengeDate) {
      data.personalBest = DailyController.saveDailyChallengeResult(this.dailyChallengeDate,
        result.score, result.stars, result.turns, result.pieces);
    } else if (normal) {
      data.unlockEndless = this.campaignMode && this.currentLevel === 5 && SaveManager.getMaxLevel() < 5;
      data.personalBest = SaveManager.completeLevel(this.currentLevel, result);
      data.totalScore = SaveManager.getTotalScore();
      if (result.stars === 3) {
        const wins = addStar3Wins(1);
        const tier = getCurrentSealTier(wins);
        data.seal = { tier: tier.tier, promoted: wins === tier.threshold };
      }
      if (this.campaignMode && this.currentLevel === 1) FtueController.markDone();
    }

    this.lastSettlementData = data;
    const show = () => this.ui.showVictory(data, () => this.nextLevel(), () => this.restart(), onQuit, isReplay);
    if (this.hasInventory) this.ui.showTreasureChest(this.currentLevel, result.score, show);
    else show();
  }

  restart(): void {
    if (!this.preserveIncompatibleSave) SaveManager.clearGameState();
    this.cleanupScene();
    void this.init();
  }

  private nextLevel(): void {
    if (this.invitation || this.dailyChallengeDate) { this.restart(); return; }
    this.cleanupScene();
    if (this.campaignMode && this.currentLevel === CAMPAIGN_LEVEL_COUNT) {
      this.openRun(SaveManager.getEndlessLevel(), false);
      return;
    }
    this.currentLevel++;
    void this.init();
  }

  private bankSouls(): void {
    const amount = this.getUnsettledLoongSoulCount();
    if (amount <= 0) return;
    engineBridge.collectLoongSouls(amount);
    this.turnManager.settledSouls = this.turnManager.loongSoulsCollectedThisGame;
    engineBridge.platformSave();
    this.ui.setSessionEarnedLoongSouls(0);
  }

  private cleanupScene(): void {
    this.clearEnemyInspect();
    this.cleanupHandDrag();
    // V1-015: Clean up replay state
    this.replayRunner?.destroy();
    this.replayRunner = null;
    this.pendingReplayRecord = null;
    this.bankSouls();
    this.pendingResize=false;
    this.effectPlayer.destroy();
    AudioManager.getInstance().stop('victory');
    AudioManager.getInstance().restoreBgm();
    document.querySelectorAll('.bonus-title-overlay').forEach(el=>el.remove());
    for (const t of this._flameTweens) t.kill();
    this._flameTweens = [];
    this._sacrificeWrappers.clear();
    this._flameGraphics.clear();
    this._flamePositionsKey = '';  // reset so next scene rebuilds flames from scratch
    this.loongLamp?.destroy();
    this.boardRenderer.destroy(); this.intersectionRenderer.destroy(); this.pieceRenderer.destroy();
    this.ui.destroy();
    // Keep the application background. Only the six scene-owned layers are transient.
    for (const layer of [this.boardLayer,this.forbiddenLayer,this.loongFlameLayer,
        this.pieceLayer,this.intersectionLayer,this.previewLayer]) {
      layer.destroy({children:true});
    }
    this.app.stage.removeAllListeners();
    // 清扫跨局孤儿 tween：上面只 kill 了已追踪的 _flameTweens，
    // 散落的短 tween（飘字、棋子缩放、灵魂飞行等）若仍在飞行不会被回收，跨局堆积推高每帧渲染成本。
    gsap.globalTimeline.getChildren(false).forEach(c => c.kill());
    renderNow();
    this.intersectionRenderer = new IntersectionRenderer(); this.pieceRenderer = new PieceRenderer(); this.boardRenderer = new BoardRenderer();
    this.boardLayer = new Container(); this.forbiddenLayer = new Container(); this.loongFlameLayer = new Container(); this.pieceLayer = new Container(); this.intersectionLayer = new Container(); this.previewLayer = new Container();
    this.isAnimating = false;
    if (this.boundOnResize) { window.removeEventListener('resize', this.boundOnResize); this.boundOnResize = null; }
    if (this._resizeTimer) { clearTimeout(this._resizeTimer); this._resizeTimer = null; }
    if (this.boundOnKeyDown) { window.removeEventListener('keydown', this.boundOnKeyDown); this.boundOnKeyDown = null; }
    if (this.boundOnPieceStyleChange) { window.removeEventListener('piecestylechange', this.boundOnPieceStyleChange); this.boundOnPieceStyleChange = null; }
    this.currentThemeId = 'shatter';
    // Character textures are renderer-scoped immutable resources. Reuse the
    // original pool across level restarts instead of extracting/allocating a
    // fresh full/stroke texture set on every scene reset.
    this.effectPlayer = new SkillEffectPlayer(SHATTER_THEME, this.shatterPool ?? undefined);
    this.effectPlayer.setShakeTarget(this.app.stage);
  }

  // ═══════════════════════════════════════════════════════════════════
  //  Resize
  // ═══════════════════════════════════════════════════════════════════

  private pendingResize = false;
  private onResize(): void {
    // Preserve live wrappers and screen coordinates until the hit timeline finishes.
    if (this.isAnimating) { this.pendingResize = true; return; }
    this.pendingResize = false;
    const cw = window.innerWidth, ch = window.innerHeight;
    this.app.stage.hitArea = this.app.screen;
    if (this.turnManager) {
      Layout.update(cw, ch, this.turnManager.board.cols, this.turnManager.board.rows);
      setBoardParams(Layout.boardOrigin.x, Layout.boardOrigin.y, Layout.cellSize, Layout.boardCols, Layout.boardRows);
      this.boardRenderer.draw(this.turnManager.board.cols, this.turnManager.board.rows);
      this.intersectionRenderer.renderAllIntersections(this.turnManager.board.cols, this.turnManager.board.rows);
    } else {
      Layout.update(cw, ch, CONFIG.BOARD_COLS, CONFIG.BOARD_ROWS);
      setBoardParams(Layout.boardOrigin.x, Layout.boardOrigin.y, Layout.cellSize, Layout.boardCols, Layout.boardRows);
      this.boardRenderer.draw(); this.intersectionRenderer.renderAllIntersections(CONFIG.BOARD_COLS, CONFIG.BOARD_ROWS);
    }
    this.refreshUI();
    if (this.turnManager && this.turnManager.phase === GamePhase.PLACE_PIECE) {
      const validPoints = this.turnManager.getValidPlacements(); this.intersectionRenderer.showValidPlacements(validPoints);
      const aim = this.activeTouchTarget;
      if (aim) {
        const valid=validPoints.some(p=>p.col===aim.col && p.row===aim.row);
        const pos=logicalToScreen(aim.col,aim.row);
        this.intersectionRenderer.showReticle(aim.col,aim.row,pos.x,pos.y,valid);
        this.updatePlacementPreview(aim.col,aim.row,valid);
      }
      for (const p of this.turnManager.placed) { if (p.position) this.intersectionRenderer.addSkillRange(p.id, p.skill.getAttackRange(p.position!)); }
    }
    renderNow();
  }
}
