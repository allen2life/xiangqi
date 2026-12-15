import { Howl, Howler } from 'howler';
import { PieceType } from '../core/types';

export type SoundName = 'place' | 'eliminate' | 'cannonFire' | 'cannonExplosion' | 'victory' | 'bgm'
  | 'hit-light' | 'hit-heavy' | 'hit-slash' | 'hit-blunt' | 'hit-whoosh' | 'hit-gong'
  | 'storm-spawn'
  | 'loong-roar' | 'dragon-breath' | 'iron-cavalry' | 'mammoth-crush' | 'iron-tank' | 'engineer-bomb';

const CORE_SOUND_DEFS: [SoundName, string, number, boolean][] = [
  ['place', `${import.meta.env.BASE_URL}audio/place.mp3`, 0.6, false],
  ['eliminate', `${import.meta.env.BASE_URL}audio/eliminate.mp3`, 0.6, false],
  ['cannonFire', `${import.meta.env.BASE_URL}audio/cannonFire.mp3`, 0.7, false],
  ['cannonExplosion', `${import.meta.env.BASE_URL}audio/explode.mp3`, 0.8, false],
  ['victory', `${import.meta.env.BASE_URL}audio/victory.mp3`, 0.6, false],
  ['bgm', `${import.meta.env.BASE_URL}audio/bgm.mp3`, 0.2, true],
  ['hit-light', `${import.meta.env.BASE_URL}audio/hit-light.mp3`, 0.5, false],
  ['hit-heavy', `${import.meta.env.BASE_URL}audio/hit-heavy.mp3`, 0.6, false],
  ['hit-slash', `${import.meta.env.BASE_URL}audio/hit-slash.mp3`, 0.6, false],
  ['hit-blunt', `${import.meta.env.BASE_URL}audio/hit-blunt.mp3`, 0.5, false],
  ['hit-whoosh', `${import.meta.env.BASE_URL}audio/hit-whoosh.mp3`, 0.5, false],
  ['hit-gong', `${import.meta.env.BASE_URL}audio/hit-gong-0.mp3`, 0.6, false],
  ['storm-spawn', `${import.meta.env.BASE_URL}audio/storm-explode.mp3`, 0.8, false],
];

// 体积较大的英雄专属 .wav 音效改为首次触发时按需加载，不卡首屏加载进度条
const LAZY_SOUND_DEFS: Partial<Record<SoundName, string>> = {
  'loong-roar': `${import.meta.env.BASE_URL}audio/loong-roar.wav`,
  'dragon-breath': `${import.meta.env.BASE_URL}audio/dragon-breath.wav`,
  'iron-cavalry': `${import.meta.env.BASE_URL}audio/iron-cavalry.wav`,
  'mammoth-crush': `${import.meta.env.BASE_URL}audio/mammoth-crush.wav`,
  'iron-tank': `${import.meta.env.BASE_URL}audio/iron-tank.wav`,
  'engineer-bomb': `${import.meta.env.BASE_URL}audio/engineer-bomb.wav`,
};

export const PIECE_HIT_SOUNDS: Record<PieceType, SoundName> = {
  [PieceType.PAWN]: 'hit-light',
  [PieceType.CHARIOT]: 'hit-slash',
  [PieceType.CANNON]: 'cannonExplosion',
  [PieceType.HORSE]: 'hit-heavy',
  [PieceType.ELEPHANT]: 'hit-blunt',
  [PieceType.ADVISOR]: 'hit-slash',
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

export class AudioManager {
  private static instance: AudioManager | null = null;
  private sounds = new Map<SoundName, any>();
  private bgmPlaying = false;
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private runtimeUnavailable = false;
  private bgmVolume = 0.2;
  private sfxVolume = 0.6;
  private prefsLoaded = false;
  private bgmDucked = false;
  /** R4: 合成 UI 点击音/失败音用的 AudioContext（优先复用 Howler 已解锁的 ctx） */
  private audioCtx: AudioContext | null = null;
  private static readonly VOLUME_KEY = 'xiangqi-audio-volume';

  static getInstance(): AudioManager {
    if (!AudioManager.instance) {
      AudioManager.instance = new AudioManager();
    }
    return AudioManager.instance;
  }

  private constructor() {
    this.loadVolumePrefs();
  }

  /** Initialize Howler and construct all sound objects without starting playback. */
  initialize(): Promise<void> {
    this.runtimeUnavailable = false;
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
      await Promise.all(CORE_SOUND_DEFS.map(([name, file, defaultVol, loop]) => new Promise<void>((resolve, reject) => {
        const isBgm = name === 'bgm';
        const prefVol = isBgm ? this.bgmVolume : this.sfxVolume;
        const vol = this.prefsLoaded ? prefVol : defaultVol;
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
      // Sync field values so volume getters match what's actually used
      if (!this.prefsLoaded) {
        this.bgmVolume = 0.2;
        this.sfxVolume = 0.6;
      }
    } catch (error) {
      this.sounds.forEach((sound) => sound.unload());
      this.sounds.clear();
      throw error;
    }
  }

  async play(name: SoundName, opts?: { rate?: number }): Promise<void> {
    try {
      await this.ensureInit();
    } catch {
      // Audio is optional at runtime. Startup reports the load failure and offers
      // continuation; later fire-and-forget SFX calls must not create unhandled
      // rejection or retry a full decode on every animation step.
      this.runtimeUnavailable = true;
      return;
    }
    if (this.sfxVolume <= 0) return;
    let sound = this.sounds.get(name);
    if (!sound && name !== 'bgm' && LAZY_SOUND_DEFS[name]) {
      sound = new Howl({
        src: [LAZY_SOUND_DEFS[name]!],
        volume: this.prefsLoaded ? this.sfxVolume : 0.7,
        preload: true,
        onloaderror: () => { /* 懒加载英雄音效失败静默降级 */ },
      });
      this.sounds.set(name, sound);
    }
    if (sound && name !== 'bgm') {
      const id = sound.play();
      // 音高微调（连击递增）：rate != 1 时按播放实例设置，避免影响后续播放
      if (opts?.rate && opts.rate !== 1) {
        try { sound.rate(opts.rate, id); } catch { /* rate not supported */ }
      }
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

  /** 合成温润清脆的棋子轻叩音（玉石触感 + 盘面微共鸣），音量跟随 sfxVolume。 */
  playBrush(type: PieceType, meeting: boolean, pitch: number): void {
    const volume = this.synthSfxVolume;
    if (!volume) return;
    const ctx = this.getCtx();
    if (!ctx) return;
    const tone = (from:number,to:number,duration:number,delay=0) => {
      const osc=ctx.createOscillator(), gain=ctx.createGain(), t=ctx.currentTime+delay;
      osc.type=meeting ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(from*pitch,t);
      osc.frequency.exponentialRampToValueAtTime(to*pitch,t+duration);
      gain.gain.setValueAtTime(.0001,t);
      gain.gain.exponentialRampToValueAtTime(.21*volume,t+.008);
      gain.gain.exponentialRampToValueAtTime(.0001,t+duration);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t);
      osc.stop(t+duration+.01);
    };
    if (meeting) { tone(147,294,.55); tone(220,440,.55,.03); }
    else if (type===PieceType.HORSE || type===PieceType.HORSE_IRON) {
      tone(310,82,.065); tone(255,72,.064,.044);
    } else if (type===PieceType.CANNON) tone(68,162,.13);
    else if (type===PieceType.ELEPHANT || type===PieceType.ELEPHANT_MENMA) tone(142,48,.19);
    else if (type===PieceType.ADVISOR) tone(1480,1175,.10);
    else if (type===PieceType.GENERAL) tone(196,147,.22);
    else tone(720,310,.07);
    if (!meeting && pitch>=1.5) tone(330,330,.16);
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
    clickGain.gain.exponentialRampToValueAtTime(0.45 * vol, start + 0.002);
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
    thudGain.gain.exponentialRampToValueAtTime(0.25 * vol, start + 0.004);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.07);
    thudOsc.connect(thudGain).connect(ctx.destination);
    thudOsc.start(start);
    thudOsc.stop(start + 0.08);
  }

  /** R4: 合成失败音（sawtooth 下行 420→110Hz），音量跟随 sfxVolume。 */
  playDefeat(): void {
    const vol = this.synthSfxVolume;
    if (vol <= 0) return;
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.6);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.2 * vol, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.7);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.75);
  }

  /** 终局击杀等高潮时刻临时压低 BGM，让 SFX 突出。调用 restoreBgm 恢复。 */
  duckBgm(): void {
    if (!this.initialized || !this.bgmPlaying || this.bgmVolume <= 0 || this.bgmDucked) return;
    this.bgmDucked = true;
    const bgm = this.sounds.get('bgm');
    if (bgm) bgm.fade(this.bgmVolume, this.bgmVolume * 0.3, 200);
  }

  /** 恢复 BGM 至用户设定音量。 */
  restoreBgm(): void {
    if (!this.initialized || !this.bgmDucked) return;
    this.bgmDucked = false;
    const bgm = this.sounds.get('bgm');
    if (bgm) bgm.fade(this.bgmVolume * 0.3, this.bgmVolume, 500);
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
        }
      }
    }
  }

  setSfxVolume(v: number): void {
    this.sfxVolume = v;
    this.saveVolumePrefs();
    if (this.initialized) {
      this.sounds.forEach((sound, name) => {
        if (name !== 'bgm') sound.volume(v);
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
    this.sounds.forEach(s => s.unload());
    this.sounds.clear();
    this.bgmPlaying = false;
    this.bgmDucked = false;
    this.initialized = false;
    this.runtimeUnavailable = false;
    this.initPromise = null;
    if (this.audioCtx) { try { void this.audioCtx.close(); } catch { /* ignore */ } this.audioCtx = null; }
  }
}

