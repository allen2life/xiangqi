import { afterEach, describe, expect, it, vi } from 'vitest';

interface MockHowlInstance {
  src: string[];
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  volume: ReturnType<typeof vi.fn>;
  fade: ReturnType<typeof vi.fn>;
  unload: ReturnType<typeof vi.fn>;
}

const howlOptions: Array<{
  src: string[];
  volume: number;
  onload: () => void;
  onloaderror: (soundId: number | null, error: unknown) => void;
}> = [];
const howlInstances: MockHowlInstance[] = [];
const unload = vi.fn();

vi.mock('howler', () => ({
  Howl: vi.fn((options: {
    src: string[];
    volume: number;
    onload: () => void;
    onloaderror: (soundId: number | null, error: unknown) => void;
  }) => {
    howlOptions.push(options);
    const inst: MockHowlInstance = {
      src: options.src,
      play: vi.fn(),
      pause: vi.fn(),
      stop: vi.fn(),
      volume: vi.fn(),
      fade: vi.fn(),
      unload,
    };
    howlInstances.push(inst);
    return inst;
  }),
  Howler: { ctx: null },
}));

import { AudioManager, PIECE_HIT_SOUNDS, PIECE_LAUNCH_SOUNDS } from './AudioManager';
import { PieceType } from '../core/types';

afterEach(() => {
  AudioManager.getInstance().destroy();
  howlOptions.length = 0;
  howlInstances.length = 0;
  unload.mockClear();
  vi.useRealTimers();
});

describe('AudioManager.initialize', () => {
  it('waits for every Howl load event and shares the in-flight initialization', async () => {
    const audio = AudioManager.getInstance();
    const first = audio.initialize();
    const second = audio.initialize();
    let settled = false;
    void first.then(() => { settled = true; });

    await vi.waitFor(() => expect(howlOptions.length).toBeGreaterThan(0));
    expect(second).toBe(first);
    expect(settled).toBe(false);

    howlOptions.forEach(({ onload }) => onload());
    await expect(first).resolves.toBeUndefined();
    expect(settled).toBe(true);
  });

  it('contains optional runtime playback failures and avoids repeated decode retries', async () => {
    const audio = AudioManager.getInstance();
    const playback = audio.play('cannonFire');

    await vi.waitFor(() => expect(howlOptions.length).toBeGreaterThan(0));
    const constructed = howlOptions.length;
    howlOptions[0].onloaderror(null, 'decode failed');
    await expect(playback).resolves.toBeUndefined();

    await expect(audio.play('victory')).resolves.toBeUndefined();
    expect(howlOptions).toHaveLength(constructed);
  });

  it('rejects on loaderror, unloads partial sounds, and permits a successful retry', async () => {
    const audio = AudioManager.getInstance();
    const failed = audio.initialize();

    await vi.waitFor(() => expect(howlOptions.length).toBeGreaterThan(0));
    howlOptions[0].onloaderror(null, 'decode failed');
    await expect(failed).rejects.toThrow('decode failed');
    expect(unload).toHaveBeenCalled();

    howlOptions.length = 0;
    const retry = audio.initialize();
    await vi.waitFor(() => expect(howlOptions.length).toBeGreaterThan(0));
    howlOptions.forEach(({ onload }) => onload());
    await expect(retry).resolves.toBeUndefined();
  });
});

describe('AudioManager P0/P1 controls', () => {
  async function initReady(): Promise<AudioManager> {
    const audio = AudioManager.getInstance();
    const p = audio.initialize();
    await vi.waitFor(() => expect(howlOptions.length).toBeGreaterThan(0));
    howlOptions.forEach(({ onload }) => onload());
    await p;
    return audio;
  }

  it('preserves relative per-sound volume weights when setSfxVolume is called', async () => {
    const audio = await initReady();
    audio.setSfxVolume(0.5);

    const placeInst = howlInstances.find((h) => h.src[0].endsWith('place.mp3'))!;
    const whooshInst = howlInstances.find((h) => h.src[0].endsWith('hit-whoosh.mp3'))!;
    expect(placeInst.volume).toHaveBeenLastCalledWith(0.5); // 1.0 * 0.5
    expect(whooshInst.volume).toHaveBeenLastCalledWith(expect.closeTo(0.39, 3)); // 0.78 * 0.5
  });

  it('throttles identical SFX triggered within cooldown window to avoid stacking distortion', async () => {
    vi.useFakeTimers();
    const audio = await initReady();
    const stormInst = howlInstances.find((h) => h.src[0].endsWith('storm-explode.mp3'))!;

    await audio.play('storm-spawn');
    await audio.play('storm-spawn');
    expect(stormInst.play).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60);
    await audio.play('storm-spawn');
    expect(stormInst.play).toHaveBeenCalledTimes(2);
  });

  it('stops active SFX such as victory fanfare on scene transition', async () => {
    const audio = await initReady();
    const victoryInst = howlInstances.find((h) => h.src[0].endsWith('victory.mp3'))!;

    await audio.play('victory');
    audio.stop('victory');
    expect(victoryInst.stop).toHaveBeenCalledTimes(1);
  });
});

describe('PIECE_HIT_SOUNDS & PIECE_LAUNCH_SOUNDS', () => {
  it('maps every hero piece, loong, and basic piece to distinct hit and launch sounds', () => {
    expect(PIECE_HIT_SOUNDS[PieceType.LOONG_PIECE]).toBe('loong-roar');
    expect(PIECE_HIT_SOUNDS[PieceType.LOONG_FLAME]).toBe('dragon-breath');
    expect(PIECE_HIT_SOUNDS[PieceType.HORSE_IRON]).toBe('iron-cavalry');
    expect(PIECE_HIT_SOUNDS[PieceType.ELEPHANT_MENMA]).toBe('mammoth-crush');
    expect(PIECE_HIT_SOUNDS[PieceType.CHARIOT_TANK]).toBe('iron-tank');
    expect(PIECE_HIT_SOUNDS[PieceType.PAWN_ENGINEER]).toBe('engineer-bomb');
    expect(PIECE_HIT_SOUNDS[PieceType.PAWN]).toBe('hit-light');
    expect(PIECE_HIT_SOUNDS[PieceType.CHARIOT]).toBe('hit-slash');
    expect(PIECE_HIT_SOUNDS[PieceType.HORSE]).toBe('hit-heavy');
    expect(PIECE_HIT_SOUNDS[PieceType.ADVISOR]).toBe('hit-advisor');
    expect(PIECE_HIT_SOUNDS[PieceType.CANNON]).toBe('cannonExplosion');
    expect(PIECE_HIT_SOUNDS[PieceType.GENERAL]).toBe('hit-gong');

    expect(PIECE_LAUNCH_SOUNDS[PieceType.CANNON]).toBe('cannonFire');
    expect(PIECE_LAUNCH_SOUNDS[PieceType.CHARIOT]).toBe('hit-whoosh');
    expect(PIECE_LAUNCH_SOUNDS[PieceType.HORSE]).toBe('launch-horse');
    expect(PIECE_LAUNCH_SOUNDS[PieceType.ELEPHANT]).toBe('launch-elephant');
    expect(PIECE_LAUNCH_SOUNDS[PieceType.ADVISOR]).toBe('launch-advisor');
    expect(PIECE_LAUNCH_SOUNDS[PieceType.PAWN]).toBe('launch-pawn');
  });
});
