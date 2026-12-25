/**
 * Start menu + help modal + level select + endless ladder.
 * Controller — receives DomUIContext, does NOT import DomUI class.
 */

import { t } from '../../i18n';
import { escapeHtml } from '../utils/domHelpers';
import { SaveManager } from '../../core/SaveManager';
import { DailyController, getTodayDateStr } from './DailyController';
import { SettingsController } from './SettingsController';
import { formatBuildLabel } from '../../utils/buildInfo';
import { SEAL_TIERS, sealArtwork, getCurrentSealTier, getAuthoritativeStar3Wins } from '../sealDefs';
import { CAMPAIGN_LEVEL_COUNT, getFormationName } from '../../config/levelMeta';
import type { DomUIContext } from '../DomUIContext';

export class StartMenuController {
  private debugRevealed = false;
  private titleClickCount = 0;
  private titleClickTimer: ReturnType<typeof setTimeout> | null = null;
  private daily = new DailyController();

  constructor(private ctx: DomUIContext) {}

  showStartMenu(onStart: (debugMode: boolean, startLevel: number, isCampaign?: boolean) => void): void {
    this.renderStartMenu(onStart);
  }

  private renderStartMenu(onStart: (debugMode: boolean, startLevel: number, isCampaign?: boolean) => void): void {
    const el = document.getElementById('ui-start-menu')!;
    const rules = [
      t('help.rule0'), t('help.rule1'), t('help.cannon'), t('help.rule2'),
      t('help.rule3'), t('help.rule4'), t('help.rule5'),
    ];
    this.debugRevealed = false;
    this.titleClickCount = 0;

    const nickname = escapeHtml(SaveManager.getNickname() || t('lb.anonymous'));
    const maxLevel = SaveManager.getMaxLevel();
    const currentChallenge = Math.min(maxLevel + 1, CAMPAIGN_LEVEL_COUNT);
    const fullSave = SaveManager.loadGameState();
    const hasCheckpoint = fullSave !== null && fullSave.phase !== 'game_over'
      && fullSave.level >= 1 && fullSave.level <= CAMPAIGN_LEVEL_COUNT;
    const targetLevel = hasCheckpoint ? fullSave.level : currentChallenge;
    const finished = !hasCheckpoint && maxLevel >= CAMPAIGN_LEVEL_COUNT;
    const totalStars = Object.entries(SaveManager.getAllLevelStars())
      .filter(([level]) => Number(level) <= CAMPAIGN_LEVEL_COUNT)
      .reduce((acc, [, stars]) => acc + Math.min(stars, 3), 0);

    const star3Wins = getAuthoritativeStar3Wins();
    const currentSeal = getCurrentSealTier(star3Wins);
    const hasUnlockedSeal = star3Wins >= SEAL_TIERS[0].threshold;
    const sealName = hasUnlockedSeal ? t('seal.tier.' + currentSeal.id + '.name') : t('seal.tier.chushi.name');
    const avatar = sealArtwork(hasUnlockedSeal ? currentSeal.id : 'locked', sealName, 'lobby-seal-avatar');

    const endlessLevel = SaveManager.getEndlessLevel();
    const today = getTodayDateStr();
    const dailyRec = DailyController.getDailyChallengeRecord(today);
    const dailyStreak = DailyController.getDailyStreak(today);

    el.innerHTML = `
      <div class="start-menu-card lobby-card">
        <!-- Top Profile & Currencies Bar -->
        <div class="lobby-profile-bar">
          <div class="lobby-profile-user" id="lobby-profile-user" role="button" tabindex="0" title="${t('seal.bookTitle')}">
            <div class="lobby-seal-avatar-wrap">
              ${avatar}
              <span class="lobby-seal-ring"></span>
            </div>
            <div class="lobby-user-meta">
              <div class="lobby-nickname">${nickname}</div>
              <div class="lobby-seal-tag">${sealName}</div>
            </div>
          </div>
          <div class="lobby-currencies">
            <button class="lobby-rules-btn" id="lobby-settings" aria-label="${t('settings.title')}">⚙</button>
            <div class="currency-pill stars" title="${t('hud.stars')}">
              <span class="currency-icon">⭐</span>
              <span class="currency-val">${totalStars}/${3 * CAMPAIGN_LEVEL_COUNT}</span>
            </div>
          </div>
        </div>

        <!-- Hero Battle Action Zone -->
        <div class="lobby-hero-zone">
          <div class="lobby-brand-row">
            <img class="start-menu-logo" id="start-logo" src="${import.meta.env.BASE_URL}logos/logo.jpg" alt="${t('game.name')}" width="52" height="52">
            <div class="lobby-brand-text">
              <h1 class="start-title" id="start-title">${t('game.name')}</h1>
              <p class="start-subtitle">${t('start.subtitle')}</p>
            </div>
          </div>

          <div class="lobby-hero-actions">
            <button class="lobby-hero-btn start-btn new-game" id="btn-new-game">
              <div class="hero-btn-content">
                <span class="hero-btn-icon">⚔️</span>
                <div class="hero-btn-text-group">
                  <span class="hero-btn-title">${t(finished ? 'v1.revisit' : 'start.btnNewGame')}</span>
                  <span class="hero-btn-badge">${finished ? t('v1.finished') : t(hasCheckpoint ? 'start.btnContinue' : 'start.btnChallengeLevel', { level: targetLevel })}</span>
                </div>
              </div>
              <span class="hero-btn-glow"></span>
            </button>

            <div class="lobby-daily-row">
              <button class="lobby-daily-btn" id="btn-daily-challenge" type="button">
                <div class="lobby-daily-left">
                  <span class="sub-btn-icon">📅</span>
                  <div>
                    <div class="lobby-daily-title">${t('start.btnDailyChallenge')}${dailyStreak > 0 ? `<span class="daily-streak-pill">🔥 ${dailyStreak}</span>` : ''}</div>
                    <div class="lobby-daily-sub">${dailyRec ? t('start.dailyDone', { stars: '★'.repeat(dailyRec.bestStars), score: String(dailyRec.bestScore) }) : t('start.dailySub', { date: today })}</div>
                  </div>
                </div>
                ${dailyRec ? `<span class="daily-badge-done">${'★'.repeat(dailyRec.bestStars)}</span>` : '<span>▶</span>'}
              </button>
              <button class="lobby-daily-cal-btn" id="btn-daily-calendar" type="button" title="${t('daily.calTitle')}">🗓</button>
            </div>

            <div class="lobby-daily-row">
              <button class="lobby-daily-btn" id="btn-maker-mode" type="button" data-testid="btn-maker-mode">
                <div class="lobby-daily-left">
                  <span class="sub-btn-icon">♟️</span>
                  <div>
                    <div class="lobby-daily-title">${t('start.btnMaker')}</div>
                    <div class="lobby-daily-sub">${t('start.makerSub')}</div>
                  </div>
                </div>
                <span>▶</span>
              </button>
            </div>

            <div class="lobby-sub-actions">
              <button class="lobby-sub-btn" id="btn-endless-ladder" ${maxLevel < 5 ? 'disabled' : ''}>
                <span class="sub-btn-text">${maxLevel < 5 ? t('v1.locked') : t('v1.endless', { level: endlessLevel })}</span>
              </button>
              <button class="lobby-sub-btn start-btn level-select" id="btn-level-select">
                <span class="sub-btn-icon">🗺️</span>
                <span class="sub-btn-text">${t('start.btnLevelSelect')}</span>
              </button>
            </div>
          </div>
        </div>

        <div class="lobby-sub-actions">
          <button class="lobby-rules-btn" id="btn-seal-book">${t('start.dockSeal')} · ${star3Wins} ★★★</button>
          <button class="lobby-rules-btn" id="btn-leaderboard">🏆 ${t('start.btnLeaderboard')}</button>
        </div>
        <div class="debug-toggle hidden" id="debug-toggle">
          <label><input type="checkbox" id="chk-debug"> ${t('start.debugMode')}</label>
        </div>

        <!-- Footer / Rules / LoongClan / Version -->
        <div class="lobby-footer">
          <button class="lobby-rules-btn" id="btn-rules">
            <span>📜</span> <span>${t('start.btnRules')}</span>
          </button>
          <button class="lobby-rules-btn" id="btn-loongclan" type="button">
            <span>🐉</span> <span>LoongClan</span>
          </button>
          <div class="start-version">v${formatBuildLabel()}</div>
        </div>
      </div>
    `;
    el.classList.remove('hidden');

    // Easter egg: rapid click title 5 times to reveal debug mode
    document.getElementById('start-title')!.addEventListener('click', () => {
      this.titleClickCount++;
      if (this.titleClickTimer) clearTimeout(this.titleClickTimer);
      this.titleClickTimer = setTimeout(() => { this.titleClickCount = 0; }, 1000);
      if (this.titleClickCount >= 5) {
        this.titleClickCount = 0;
        this.debugRevealed = true;
        const debugToggleEl = document.getElementById('debug-toggle');
        if (debugToggleEl) debugToggleEl.classList.remove('hidden');
      }
    });

    const debug = () => {
      if (!this.debugRevealed) return false;
      return (document.getElementById('chk-debug') as HTMLInputElement)?.checked ?? false;
    };

    document.getElementById('btn-new-game')!.addEventListener('click', () => {
      if (finished) this.showLevelSelect(onStart);
      else onStart(debug(), targetLevel, true);
    });
    document.getElementById('btn-maker-mode')?.addEventListener('click', () => {
      this.ctx.host.onMakerOpen?.();
    });
    document.getElementById('btn-daily-challenge')?.addEventListener('click', () => {
      this.ctx.host.onDailyChallenge?.();
    });
    document.getElementById('btn-daily-calendar')?.addEventListener('click', () => {
      this.daily.showDailyCalendarModal(() => this.ctx.host.onDailyChallenge?.());
    });
    document.getElementById('btn-endless-ladder')!.addEventListener('click', () => {
      if (maxLevel >= 5) onStart(debug(), endlessLevel, false);
    });
    document.getElementById('lobby-settings')?.addEventListener('click', () => new SettingsController(this.ctx).showSettingsModal());
    document.getElementById('btn-level-select')!.addEventListener('click', () => this.showLevelSelect(onStart));
    document.getElementById('btn-seal-book')!.addEventListener('click', () => { this.ctx.host.onSealBookOpen?.(); });
    document.getElementById('btn-leaderboard')?.addEventListener('click', () => { this.ctx.host.onLeaderboard?.(); });
    document.getElementById('lobby-profile-user')?.addEventListener('click', () => { this.ctx.host.onSealBookOpen?.(); });

    const showHelp = () => this.showHelpModal(rules);
    document.getElementById('btn-rules')!.addEventListener('click', showHelp);
    document.getElementById('btn-loongclan')?.addEventListener('click', () => {
      const dock = (window as unknown as { LoongDock?: { open?: () => void } }).LoongDock;
      if (dock?.open) dock.open();
      else window.open('https://loongclan.xyz/?utm_source=xiangqi&utm_medium=lobby_footer', '_blank', 'noopener');
    });
    document.getElementById('start-logo')!.addEventListener('click', showHelp);
  }

  hideStartMenu(): void {
    document.getElementById('ui-start-menu')!.classList.add('hidden');
  }

  private showLevelSelect(onStart: (debugMode: boolean, startLevel: number, isCampaign?: boolean) => void): void {
    const maxLevel = SaveManager.getMaxLevel();
    const totalLevels = CAMPAIGN_LEVEL_COUNT;
    const allStars = SaveManager.getAllLevelStars();
    const cols = 5;
    const rows = Math.ceil(totalLevels / cols);
    let gridHtml = '';
    for (let r = 0; r < rows; r++) {
      let rowHtml = '<div class="level-row">';
      for (let c = 0; c < cols; c++) {
        const level = r * cols + c + 1;
        if (level > totalLevels) break;
        const unlocked = level <= maxLevel + 1;
        const cls = unlocked ? 'level-cell' : 'level-cell locked';
        const starCount = allStars[level] ?? 0;
        const starHtml = starCount > 0
          ? `<span class="level-cell-stars">${'★'.repeat(starCount)}</span>`
          : '';
        const fName = getFormationName(level);
        const titleAttr = fName ? ` title="${t('victory.levelTag', { level })} · ${fName}"` : '';
        rowHtml += `<button class="${cls}" data-level="${level}"${titleAttr}>${level}${starHtml}</button>`;
      }
      rowHtml += '</div>';
      gridHtml += rowHtml;
    }
    const el = document.getElementById('ui-start-menu')!;
    const existing = document.getElementById('level-select-overlay');
    if (existing) existing.remove();
    const overlay = document.createElement('div');
    overlay.id = 'level-select-overlay';
    overlay.className = 'ui-panel overlay level-select-overlay';
    overlay.innerHTML = `
      <div class="level-select-card lc-card lc-modal">
        <h3 class="level-select-title lc-title">${t('levelSelect.title')}</h3>
        <div class="level-grid lc-grid">${gridHtml}</div>
        <button class="start-btn lc-btn lc-btn-quiet level-close-btn" id="btn-level-close">${t('levelSelect.close')}</button>
      </div>
    `;
    el.appendChild(overlay);
    overlay.querySelectorAll('.level-cell:not(.locked)').forEach(btn => {
      btn.addEventListener('click', () => {
        const level = parseInt((btn as HTMLElement).dataset.level || '1', 10);
        overlay.remove();
        onStart(false, level, true);
      });
    });
    document.getElementById('btn-level-close')!.addEventListener('click', () => overlay.remove());
  }

  private showHelpModal(rules: string[]): void {
    const existing = document.getElementById('help-modal');
    if (existing) return;
    const overlay = document.createElement('div');
    overlay.className = 'ui-panel overlay help-modal-overlay';
    overlay.id = 'help-modal';
    overlay.innerHTML = `
      <div class="help-modal-card">
        <h3 class="help-modal-title">${t('help.title')}</h3>
        <ul class="help-modal-list">${rules.map(r => `<li>${r}</li>`).join('')}</ul>
        <button class="help-modal-close" id="btn-help-close">${t('help.close')}</button>
      </div>
    `;
    document.body.appendChild(overlay);
    document.getElementById('btn-help-close')!.addEventListener('click', () => this.hideHelpModal());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) this.hideHelpModal(); });
  }

  private hideHelpModal(): void {
    const el = document.getElementById('help-modal');
    if (el) el.remove();
  }
}
