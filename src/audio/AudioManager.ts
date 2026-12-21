import { Howl, Howler } from 'howler';
import { PieceType } from '../core/types';

export type SoundName = 'place' | 'eliminate' | 'cannonFire' | 'cannonExplosion' | 'victory' | 'bgm'
  | 'hit-light' | 'hit-heavy' | 'hit-slash' | 'hit-advisor' | 'hit-blunt' | 'hit-whoosh' | 'hit-gong'
  | 'launch-horse' | 'launch-elephant' | 'launch-advisor' | 'launch-pawn'
  | 'storm-spawn'
  | 'loong-roar' | 'dragon-breath' | 'iron-cavalry' | 'mammoth-crush' | 'iron-tank' | 'engineer-bomb';

/** [name, url, relativeWeight (multiplied by global sfxVolume/bgmVolume), loop] */
const CORE_SOUND_DEFS: [SoundName, string, number, boolean][] = [
  ['place', `${import.meta.env.BASE_URL}audio/place.mp3`, 1.0, false],
  ['eliminate', `${import.meta.env.BASE_URL}audio/eliminate.mp3`, 0.72, false],
  ['cannonFire', `${import.meta.env.BASE_URL}audio/cannonFire.mp3`, 0.88, false],
  ['cannonExplosion', `${import.meta.env.BASE_URL}audio/explode.mp3`, 0.92, false],
  ['victory', `${import.meta.env.BASE_URL}audio/victory.mp3`, 0.88, false],
  ['bgm', `${import.meta.env.BASE_URL}audio/bgm.mp3`, 1.0, true],
  ['hit-light', `${import.meta.env.BASE_URL}audio/hit-light.mp3`, 0.82, false],
  ['hit-heavy', `${import.meta.env.BASE_URL}audio/hit-heavy.mp3`, 0.92, false],
  ['hit-slash', `${import.meta.env.BASE_URL}audio/hit-slash.mp3`, 0.88, false],
  ['hit-advisor', `${import.meta.env.BASE_URL}audio/hit-advisor.mp3`, 0.86, false],
  ['hit-blunt', `${import.meta.env.BASE_URL}audio/hit-blunt.mp3`, 0.86, false],
  ['hit-whoosh', `${import.meta.env.BASE_URL}audio/hit-whoosh.mp3`, 0.78, false],
  ['hit-gong', `${import.meta.env.BASE_URL}audio/hit-gong-0.mp3`, 0.92, false],
  ['launch-horse', `${import.meta.env.BASE_URL}audio/launch-horse.mp3`, 0.75, false],
  ['launch-elephant', `${import.meta.env.BASE_URL}audio/launch-elephant.mp3`, 0.78, false],
  ['launch-advisor', `${import.meta.env.BASE_URL}audio/launch-advisor.mp3`, 0.72, false],
  ['launch-pawn', `${import.meta.env.BASE_URL}audio/launch-pawn.mp3`, 0.72, false],
  ['storm-spawn', `${import.meta.env.BASE_URL}audio/storm-explode.mp3`, 0.85, false],
];

// 英雄专属音效（已转码为轻量 MP3）按需加载，保持首屏轻快
const LAZY_SOUND_DEFS: Partial<Record<SoundName, { src: string; weight: number }>> = {
  'loong-roar': { src: `${import.meta.env.BASE_URL}audio/loong-roar.mp3`, weight: 0.72 },
  'dragon-breath': { src: `${import.meta.env.BASE_URL}audio/dragon-breath.mp3`, weight: 0.78 },
  'iron-cavalry': { src: `${import.meta.env.BASE_URL}audio/iron-cavalry.mp3`, weight: 0.85 },
  'mammoth-crush': { src: `${import.meta.env.BASE_URL}audio/mammoth-crush.mp3`, weight: 0.72 },
  'iron-tank': { src: `${import.meta.env.BASE_URL}audio/iron-tank.mp3`, weight: 0.85 },
  'engineer-bomb': { src: `${import.meta.env.BASE_URL}audio/engineer-bomb.mp3`, weight: 0.85 },
};

/** 棋子攻击前摇/发射音效（让每个基础兵种盲听可分辨） */
export const PIECE_LAUNCH_SOUNDS: Partial<Record<PieceType, SoundName>> = {
  [PieceType.CANNON]: 'cannonFire',
  [PieceType.CHARIOT]: 'hit-whoosh',
  [PieceType.CHARIOT_TANK]: 'hit-whoosh',
  [PieceType.HORSE]: 'launch-horse',
  [PieceType.HORSE_IRON]: 'launch-horse',
  [PieceType.ELEPHANT]: 'launch-elephant',
  [PieceType.ELEPHANT_MENMA]: 'launch-elephant',
  [PieceType.ADVISOR]: 'launch-advisor',
  [PieceType.PAWN]: 'launch-pawn',
  [PieceType.PAWN_ENGINEER]: 'launch-pawn',
};

export const PIECE_HIT_SOUNDS: Record<PieceType, SoundName> = {
  [PieceType.PAWN]: 'hit-light',
  [PieceType.CHARIOT]: 'hit-slash',
  [PieceType.CANNON]: 'cannonExplosion',
  [PieceType.HORSE]: 'hit-heavy',
  [PieceType.ELEPHANT]: 'hit-blunt',
  [PieceType.ADVISOR]: 'hit-advisor',
  [PieceType.GENERAL]: 'hit-gong',
  [PieceType.LOONG_FLAME]: 'dragon-breath',
  [PieceType.LOONG_PIECE]: 'loong-roar',
  // 召唤令增强棋子：专属定制音效
  [PieceType.HORSE_IRON]: 'iron-cavalry',
  [PieceType.ELEPHANT_MENMA]: 'mammoth-crush',
  [PieceType.CHARIOT_TANK]: 'iron-tank',
  [PieceType.PAWN_ENGINEER]: 'engineer-bomb',
  // 障碍/地形：无技能命中音（不可被技能目标）——占位静音用
  [PieceType.CITY]: 'hit-blunt',
  [PieceType.STATUE]: 'hit-heavy',
};

/** 中国传统五音阶（宫商角徵羽）及其高音阶频率倍率 */
export const PENTATONIC_RATES = [1.0, 1.125, 1.25, 1.5, 1.667, 2.0, 2.25, 2.5] as const;

export function getPentatonicRate(step: number): number {
  if (step <= 0) return 1.0;
  const idx = Math.min(step, PENTATONIC_RATES.length - 1);
  return PENTATONIC_RATES[idx];
}

const SAME_SFX_COOLDOWN_MS = 45;

export class AudioManager {
  private static instance: AudioManager | null = null;
  private sounds = new Map<SoundName, any>();
  private baseWeights = new Map<SoundName, number>();
  private lastPlayedAt = new Map<SoundName, number>();
  private bgmPlaying = false;
  private bgmPausedByVisibility = false;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private runtimeUnavailable = false;
  private bgmVolume = 0.2;
  private sfxVolume = 0.6;
  private prefsLoaded = false;
  private bgmDucked = false;
  /** R4: 合成 UI 点击音/失败音用的 AudioContext（优先复用 Howler 已解锁的 ctx） */
  private audioCtx: AudioContext | null = null;
  private boundVisibilityChange: (() => void) | null = null;
  private static readonly VOLUME_KEY = 'xiangqi-audio-volume';

  static getInstance(): AudioManager {
    if (!AudioManager.instance) {
      AudioManager.instance = new AudioManager();
    }
    return AudioManager.instance;
  }

  private constructor() {
    this.loadVolumePrefs();
    this.attachVisibilityListener();
  }

  private attachVisibilityListener(): void {
    if (typeof document === 'undefined' || this.boundVisibilityChange) return;
    this.boundVisibilityChange = () => {
      const bgm = this.sounds.get('bgm');
      if (!bgm) return;
      if (document.hidden) {
        if (this.bgmPlaying) {
          try { bgm.pause?.(); } catch { /* ignore */ }
          this.bgmPausedByVisibility = true;
        }
      } else if (this.bgmPausedByVisibility) {
        this.bgmPausedByVisibility = false;
        if (this.bgmPlaying && this.bgmVolume > 0) {
          try { bgm.play(); } catch { /* ignore */ }
        }
      }
    };
    document.addEventListener('visibilitychange', this.boundVisibilityChange);
  }

  private computeSfxVol(name: SoundName): number {
    const weight = this.baseWeights.get(name) ?? 1.0;
    return Math.max(0, Math.min(1, weight * this.sfxVolume));
  }

  /** Initialize Howler and construct all sound objects without starting playback. */
  initialize(): Promise<void> {
    this.runtimeUnavailable = false;
    this.attachVisibilityListener();
    return this.ensureInit();
  }

  private ensureInit(): Promise<void> {
    if (this.runtimeUnavailable) return Promise.resolve();
    if (this.initialized) return Promise.resolve();
    if (this.initPromise) return this.initPromise;
    this.initPromise = this._init().catch((error) => {
      this.initPromise = null;
      throw error;
    });
    return this.initPromise;
  }

  private async _init(): Promise<void> {
    try {
      // bgm 采用 html5 流式播放，减少首屏 Web Audio 整体解码阻塞；SFX 采用 Web Audio 保证低延迟
      await Promise.all(CORE_SOUND_DEFS.map(([name, file, weight, loop]) => new Promise<void>((resolve, reject) => {
        const isBgm = name === 'bgm';
        this.baseWeights.set(name, weight);
        const vol = isBgm ? this.bgmVolume : this.computeSfxVol(name);
        const sound = new Howl({
          src: [file],
          volume: vol,
          loop,
          html5: isBgm,
          preload: true,
          onload: () => resolve(),
          onloaderror: (_soundId: number | null, error: unknown) => {
            reject(new Error(`Failed to load ${name}: ${String(error)}`));
          },
        });
        this.sounds.set(name, sound);
      })));
      this.initialized = true;
      if (!this.prefsLoaded) {
        this.bgmVolume = 0.2;
        this.sfxVolume = 0.6;
      }
    } catch (error) {
      this.sounds.forEach((sound) => sound.unload());
      this.sounds.clear();
      this.baseWeights.clear();
      throw error;
    }
  }

  async play(name: SoundName, opts?: { rate?: number; ignoreThrottle?: boolean }): Promise<void> {
    try {
      await this.ensureInit();
    } catch {
      // Audio is optional at runtime. Startup reports the load failure and offers
      // continuation; later fire-and-forget SFX calls must not create unhandled
      // rejection or retry a full decode on every animation step.
      this.runtimeUnavailable = true;
      return;
    }
    if (this.sfxVolume <= 0 || name === 'bgm') return;

    // 防叠音爆音节流：同一音效在 45ms 内重复触发时自动合并
    if (!opts?.ignoreThrottle && name !== 'place') {
      const now = Date.now();
      const prev = this.lastPlayedAt.get(name) ?? 0;
      if (now - prev < SAME_SFX_COOLDOWN_MS) return;
      this.lastPlayedAt.set(name, now);
    }

    let sound = this.sounds.get(name);
    if (!sound && LAZY_SOUND_DEFS[name]) {
      const def = LAZY_SOUND_DEFS[name]!;
      this.baseWeights.set(name, def.weight);
      sound = new Howl({
        src: [def.src],
        volume: this.computeSfxVol(name),
        preload: true,
        onloaderror: () => { /* 懒加载英雄音效失败静默降级 */ },
      });
      this.sounds.set(name, sound);
    }
    if (sound) {
      const id = sound.play();
      // 音高微调（连击递增）：rate != 1 时按播放实例设置，避免影响后续播放
      if (opts?.rate && opts.rate !== 1) {
        try { sound.rate(opts.rate, id); } catch { /* rate not supported */ }
      }
    }
  }

  /** 停止指定音效（例如切关/重开时立刻停掉 victory 凯旋曲，避免与下一关 BGM 串音）。 */
  stop(name: SoundName): void {
    if (name === 'bgm') {
      this.stopBgm();
      return;
    }
    const sound = this.sounds.get(name);
    if (sound) {
      try { sound.stop(); } catch { /* ignore */ }
    }
  }

  /** R4: 合成 SFX 音量（prefs 未加载时用默认 0.6，与 SFX Howl 一致）。 */
  private get synthSfxVolume(): number {
    return this.prefsLoaded ? this.sfxVolume : 0.6;
  }

  /**
   * R4: 取合成 SFX 用的 AudioContext。
   * 优先复用 Howler 已解锁的 ctx（与游戏 SFX 同源，首交互后即 running）；
   * Howler 不可用时回退到自建 ctx（首点击 resume）。
   */
  private getCtx(): AudioContext | null {
    try {
      const howlerCtx = Howler?.ctx as AudioContext | undefined;
      if (howlerCtx) {
        if (howlerCtx.state === 'suspended') void howlerCtx.resume();
        return howlerCtx;
      }
      if (!this.audioCtx) {
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return null;
        this.audioCtx = new Ctor();
      }
      if (this.audioCtx.state === 'suspended') void this.audioCtx.resume();
      return this.audioCtx;
    } catch { return null; }
  }

  /** 合成温润清脆的棋子轻叩音（经低通柔化，与国风器乐 BGM 融合），音量跟随 sfxVolume。 */
  playBrush(type: PieceType, meeting: boolean, pitch: number): void {
    const volume = this.synthSfxVolume;
    if (!volume) return;
    const ctx = this.getCtx();
    if (!ctx) return;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(meeting ? 2600 : 2100, ctx.currentTime);
    filter.connect(ctx.destination);

    const tone = (from: number, to: number, duration: number, delay = 0) => {
      const osc = ctx.createOscillator(), gain = ctx.createGain(), t = ctx.currentTime + delay;
      osc.type = meeting ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(from * pitch, t);
      osc.frequency.exponentialRampToValueAtTime(to * pitch, t + duration);
      gain.gain.setValueAtTime(.0001, t);
      gain.gain.exponentialRampToValueAtTime(.16 * volume, t + .008);
      gain.gain.exponentialRampToValueAtTime(.0001, t + duration);
      osc.connect(gain).connect(filter);
      osc.start(t);
      osc.stop(t + duration + .01);
    };
    if (meeting) { tone(147, 294, .50); tone(220, 440, .50, .03); }
    else if (type === PieceType.HORSE || type === PieceType.HORSE_IRON) {
      tone(310, 82, .06); tone(255, 72, .06, .042);
    } else if (type === PieceType.CANNON) tone(68, 162, .12);
    else if (type === PieceType.ELEPHANT || type === PieceType.ELEPHANT_MENMA) tone(142, 48, .17);
    else if (type === PieceType.ADVISOR) tone(1320, 1046, .09);
    else if (type === PieceType.GENERAL) tone(196, 147, .20);
    else tone(680, 290, .065);
    if (!meeting && pitch >= 1.5) tone(330, 330, .14);
  }

  playClick(): void {
    const vol = this.synthSfxVolume;
    if (vol <= 0) return;
    const ctx = this.getCtx();
    if (!ctx) return;
    const start = ctx.currentTime + 0.02;

    // 1. 高频清脆触碰声（模拟玉石/硬木棋子接触瞬间）
    const clickOsc = ctx.createOscillator();
    const clickGain = ctx.createGain();
    clickOsc.type = 'sine';
    clickOsc.frequency.setValueAtTime(1480, start);
    clickOsc.frequency.exponentialRampToValueAtTime(560, start + 0.035);
    clickGain.gain.setValueAtTime(0.0001, start);
    clickGain.gain.exponentialRampToValueAtTime(0.40 * vol, start + 0.002);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.045);
    clickOsc.connect(clickGain).connect(ctx.destination);
    clickOsc.start(start);
    clickOsc.stop(start + 0.05);

    // 2. 低频木质盘面共鸣微弱底音（棋盘箱体微鸣）
    const thudOsc = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thudOsc.type = 'triangle';
    thudOsc.frequency.setValueAtTime(220, start);
    thudOsc.frequency.exponentialRampToValueAtTime(90, start + 0.06);
    thudGain.gain.setValueAtTime(0.0001, start);
    thudGain.gain.exponentialRampToValueAtTime(0.22 * vol, start + 0.004);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.07);
    thudOsc.connect(thudGain).connect(ctx.destination);
    thudOsc.start(start);
    thudOsc.stop(start + 0.08);
  }

  /** 国风战败音：低沉战鼓一击 + 五声下行编钟余韵（替代原廉价锯齿波蜂鸣）。 */
  playDefeat(): void {
    const vol = this.synthSfxVolume;
    if (vol <= 0) return;
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 1. 低沉战鼓闷响
    const drumOsc = ctx.createOscillator();
    const drumGain = ctx.createGain();
    drumOsc.type = 'sine';
    drumOsc.frequency.setValueAtTime(118, now);
    drumOsc.frequency.exponentialRampToValueAtTime(48, now + 0.38);
    drumGain.gain.setValueAtTime(0.0001, now);
    drumGain.gain.exponentialRampToValueAtTime(0.38 * vol, now + 0.012);
    drumGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.45);
    drumOsc.connect(drumGain).connect(ctx.destination);
    drumOsc.start(now);
    drumOsc.stop(now + 0.48);

    // 2. 三连下行古钟/编磬（Sol -> Mi -> Do，庄重克制）
    const notes: [number, number, number][] = [
      [392.0, 0.04, 0.36],
      [329.6, 0.22, 0.38],
      [261.6, 0.42, 0.65],
    ];
    for (const [freq, delay, dur] of notes) {
      const t = now + delay;
      const osc = ctx.createOscillator();
      const harm = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      harm.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      harm.frequency.setValueAtTime(freq * 2.0, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.18 * vol, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain);
      harm.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      harm.start(t);
      osc.stop(t + dur + 0.02);
      harm.stop(t + dur + 0.02);
    }
  }

  /** 终局击杀等高潮时刻临时压低 BGM，让 SFX 突出。调用 restoreBgm 恢复。 */
  duckBgm(): void {
    if (!this.initialized || !this.bgmPlaying || this.bgmVolume <= 0 || this.bgmDucked) return;
    this.bgmDucked = true;
    const bgm = this.sounds.get('bgm');
    if (bgm) bgm.fade?.(this.bgmVolume, this.bgmVolume * 0.3, 200);
  }

  /** 恢复 BGM 至用户设定音量。 */
  restoreBgm(): void {
    if (!this.initialized || !this.bgmDucked) return;
    this.bgmDucked = false;
    const bgm = this.sounds.get('bgm');
    if (bgm) bgm.fade?.(this.bgmVolume * 0.3, this.bgmVolume, 500);
  }

  async playBgm(): Promise<void> {
    try {
      await this.ensureInit();
    } catch {
      return;
    }
    if (this.bgmVolume <= 0) return;
    const bgm = this.sounds.get('bgm');
    if (bgm && !this.bgmPlaying) {
      if (typeof document !== 'undefined' && document.hidden) {
        this.bgmPlaying = true;
        this.bgmPausedByVisibility = true;
        return;
      }
      bgm.play();
      this.bgmPlaying = true;
    }
  }

  stopBgm(): void {
    const bgm = this.sounds.get('bgm');
    if (bgm) {
      bgm.stop();
      this.bgmPlaying = false;
    }
    this.bgmDucked = false;
    this.bgmPausedByVisibility = false;
  }

  get isBgmPlaying(): boolean { return this.bgmPlaying; }

  setBgmVolume(v: number): void {
    this.bgmVolume = v;
    this.bgmDucked = false;
    this.saveVolumePrefs();
    if (this.initialized) {
      const bgm = this.sounds.get('bgm');
      if (bgm) {
        bgm.volume(v);
        if (v > 0 && !this.bgmPlaying) {
          bgm.play();
          this.bgmPlaying = true;
        }
        if (v === 0 && this.bgmPlaying) {
          bgm.stop();
          this.bgmPlaying = false;
          this.bgmPausedByVisibility = false;
        }
      }
    }
  }

  setSfxVolume(v: number): void {
    this.sfxVolume = v;
    this.saveVolumePrefs();
    if (this.initialized) {
      this.sounds.forEach((sound, name) => {
        if (name !== 'bgm') sound.volume(this.computeSfxVol(name));
      });
    }
  }

  private loadVolumePrefs(): void {
    try {
      const raw = localStorage.getItem(AudioManager.VOLUME_KEY);
      if (!raw) return;
      const { bgm, sfx } = JSON.parse(raw) as { bgm: number; sfx: number };
      if (typeof bgm === 'number' && Number.isFinite(bgm)) this.bgmVolume = bgm;
      if (typeof sfx === 'number' && Number.isFinite(sfx)) this.sfxVolume = sfx;
      this.prefsLoaded = true;
    } catch { /* ignore corrupt prefs */ }
  }

  private saveVolumePrefs(): void {
    try {
      localStorage.setItem(AudioManager.VOLUME_KEY, JSON.stringify({ bgm: this.bgmVolume, sfx: this.sfxVolume }));
    } catch { /* storage full or unavailable */ }
  }

  getBgmVolume(): number { return this.bgmVolume; }
  getSfxVolume(): number { return this.sfxVolume; }

  destroy(): void {
    if (typeof document !== 'undefined' && this.boundVisibilityChange) {
      document.removeEventListener('visibilitychange', this.boundVisibilityChange);
      this.boundVisibilityChange = null;
    }
    this.sounds.forEach(s => s.unload());
    this.sounds.clear();
    this.baseWeights.clear();
    this.lastPlayedAt.clear();
    this.bgmPlaying = false;
    this.bgmPausedByVisibility = false;
    this.bgmDucked = false;
    this.initialized = false;
    this.runtimeUnavailable = false;
    this.initPromise = null;
    if (this.audioCtx) { try { void this.audioCtx.close(); } catch { /* ignore */ } this.audioCtx = null; }
  }
}
