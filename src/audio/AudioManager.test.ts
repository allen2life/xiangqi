import { afterEach, describe, expect, it, vi } from 'vitest';

const howlOptions: Array<{
  onload: () => void;
  onloaderror: (soundId: number | null, error: unknown) => void;
}> = [];
const unload = vi.fn();

vi.mock('howler', () => ({
  Howl: vi.fn((options: {
    onload: () => void;
    onloaderror: (soundId: number | null, error: unknown) => void;
  }) => {
    howlOptions.push(options);
    return { play: vi.fn(), stop: vi.fn(), volume: vi.fn(), unload };
  }),
  Howler: { ctx: null },
}));

import { AudioManager, PIECE_HIT_SOUNDS } from './AudioManager';
import { PieceType } from '../core/types';

afterEach(() => {
  AudioManager.getInstance().destroy();
  howlOptions.length = 0;
  unload.mockClear();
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

describe('PIECE_HIT_SOUNDS', () => {
  it('maps every hero piece, loong, and basic piece to appropriate hit sounds', () => {
    expect(PIECE_HIT_SOUNDS[PieceType.LOONG_PIECE]).toBe('loong-roar');
    expect(PIECE_HIT_SOUNDS[PieceType.LOONG_FLAME]).toBe('dragon-breath');
    expect(PIECE_HIT_SOUNDS[PieceType.HORSE_IRON]).toBe('iron-cavalry');
    expect(PIECE_HIT_SOUNDS[PieceType.ELEPHANT_MENMA]).toBe('mammoth-crush');
    expect(PIECE_HIT_SOUNDS[PieceType.CHARIOT_TANK]).toBe('iron-tank');
    expect(PIECE_HIT_SOUNDS[PieceType.PAWN_ENGINEER]).toBe('engineer-bomb');
    expect(PIECE_HIT_SOUNDS[PieceType.PAWN]).toBe('hit-light');
    expect(PIECE_HIT_SOUNDS[PieceType.CHARIOT]).toBe('hit-slash');
    expect(PIECE_HIT_SOUNDS[PieceType.HORSE]).toBe('hit-heavy');
    expect(PIECE_HIT_SOUNDS[PieceType.ADVISOR]).toBe('hit-slash');
    expect(PIECE_HIT_SOUNDS[PieceType.CANNON]).toBe('cannonExplosion');
    expect(PIECE_HIT_SOUNDS[PieceType.GENERAL]).toBe('hit-gong');
  });
});
