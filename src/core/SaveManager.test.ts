import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveManager, type GameSaveData } from './SaveManager';

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  get length(): number { return this.data.size; }
  clear(): void { this.data.clear(); }
  getItem(key: string): string | null { return this.data.get(key) ?? null; }
  key(index: number): string | null { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string): void { this.data.delete(key); }
  setItem(key: string, value: string): void { this.data.set(key, value); }
}

function state(turnCount: number): GameSaveData {
  return {
    _wasmState: [3, 0, 0, 0], level: 4, phase: 'select_hand', turnCount, score: turnCount,
    gameResult: 'none', boardCols: 7, boardRows: 7, units: [], placedUnitIds: [], boardPieceUnitIds: [],
  };
}

describe('turn snapshot persistence', () => {
  beforeEach(() => {
    SaveManager.selectSlot('campaign');
    vi.stubGlobal('localStorage', new MemoryStorage());
  });

  it('isolates checkpoints, turn history and progress even at the same level', () => {
    const run = { score: 700, pieces: 3, turns: 2, stars: 3 };
    SaveManager.saveGameState(state(3));
    SaveManager.initializeTurnSnapshots(state(2));
    SaveManager.rotateTurnSnapshots(state(3));
    expect(SaveManager.completeLevel(4, run)).toBe(true);
    for (const slot of ['endless', 'daily', 'challenge', 'practice'] as const) {
      SaveManager.selectSlot(slot);
      expect(SaveManager.hasRawSaveState()).toBe(false);
      expect(SaveManager.getBest(4)).toBeUndefined();
      SaveManager.saveGameState(state(8));
      SaveManager.initializeTurnSnapshots(state(7));
      SaveManager.rotateTurnSnapshots(state(8));
      expect(SaveManager.completeLevel(4, { ...run, score: 800 })).toBe(slot === 'endless');
      if (slot !== 'endless') SaveManager.clearGameState();
    }
    SaveManager.selectSlot('campaign');
    expect(SaveManager.loadGameState()?.turnCount).toBe(3);
    expect(SaveManager.loadPreviousTurnSnapshot()?.turnCount).toBe(2);
    expect(SaveManager.getBest(4)).toEqual(run);
    expect(SaveManager.getEndlessLevel()).toBe(4);
    SaveManager.selectSlot('endless');
    expect(SaveManager.loadGameState()?.turnCount).toBe(8);
    expect(SaveManager.loadPreviousTurnSnapshot()?.turnCount).toBe(7);
    SaveManager.clearGameState();
    expect(SaveManager.getEndlessLevel()).toBe(5);
  });

  it('keeps the best complete run and never merges other scores into it', () => {
    const best = { score: 4500, stars: 3, turns: 2, pieces: 2 };
    SaveManager.completeLevel(4, { ...best, score: 5000, turns: 1, stars: 2 });
    expect(SaveManager.completeLevel(4, best)).toBe(true);
    expect(SaveManager.completeLevel(4, { ...best, pieces: 3, score: 5800 })).toBe(false);
    expect(SaveManager.completeLevel(4, best)).toBe(false);
    expect(SaveManager.getBest(4)).toEqual(best);
  });

  it('keeps original legacy records when migration cannot write', () => {
    localStorage.setItem('chess-storm-max-level', '7');
    localStorage.setItem('chess-storm-game', JSON.stringify(state(5)));
    localStorage.setItem('chess-storm-hash', 'legacy');
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('quota'); });
    expect(SaveManager.getMaxLevel()).toBe(7);
    expect(SaveManager.getHash()).toBe('legacy');
    expect(SaveManager.loadGameState()?.turnCount).toBe(5);
    expect(localStorage.length).toBe(3);
  });

  it('retains unreadable progress and multiple archived sessions', () => {
    localStorage.setItem('xiangqi-blast-record', 'unreadable');
    expect(SaveManager.completeLevel(1, { stars: 3, score: 1, turns: 1 })).toBe(false);
    expect(localStorage.getItem('xiangqi-blast-record')).toBe('unreadable');
    SaveManager.saveGameState(state(1));
    SaveManager.archiveIncompatibleGameState();
    const first = localStorage.getItem(SaveManager.ARCHIVED_CHECKPOINT_KEY);
    SaveManager.saveGameState(state(2));
    expect(SaveManager.archiveIncompatibleGameState()).toBe(true);
    expect(localStorage.getItem(SaveManager.ARCHIVED_CHECKPOINT_KEY)).toBe(first);
  });

  it('initializes and rotates explicit current/previous generations without losing them on resume', () => {
    expect(SaveManager.initializeTurnSnapshots(state(0))).toBe(true);
    expect(SaveManager.rotateTurnSnapshots(state(1))).toBe(true);

    expect(SaveManager.loadPreviousTurnSnapshot()?.turnCount).toBe(0);
    expect(SaveManager.loadTurnSnapshot()?.turnCount).toBe(1);
    expect(SaveManager.loadPreviousTurnSnapshot()?.turnCount).toBe(0);
  });

  it('commits paid undo to checkpoint/current before clearing previous', () => {
    SaveManager.initializeTurnSnapshots(state(0));
    SaveManager.rotateTurnSnapshots(state(1));

    expect(SaveManager.commitPaidUndo(state(0))).toBe(true);
    expect(SaveManager.loadGameState()?.turnCount).toBe(0);
    expect(SaveManager.loadTurnSnapshot()?.turnCount).toBe(0);
    expect(SaveManager.loadPreviousTurnSnapshot()).toBeNull();
  });

  it('keeps the previous undo source and rolls back partial writes when paid-undo persistence fails', () => {
    const storage = new MemoryStorage();
    vi.stubGlobal('localStorage', storage);
    SaveManager.initializeTurnSnapshots(state(0));
    SaveManager.rotateTurnSnapshots(state(1));
    const originalSet = storage.setItem.bind(storage);
    vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
      if (key === SaveManager.TURN_SNAPSHOT_KEY && SaveManager.loadTurnSnapshot()?.turnCount === 1) throw new Error('quota');
      originalSet(key, value);
    });

    expect(SaveManager.commitPaidUndo(state(0))).toBe(false);
    expect(SaveManager.loadTurnSnapshot()?.turnCount).toBe(1);
    expect(SaveManager.loadPreviousTurnSnapshot()?.turnCount).toBe(0);
  });

  it('archives incompatible checkpoint and snapshots instead of deleting them silently', () => {
    SaveManager.saveGameState(state(2));
    SaveManager.initializeTurnSnapshots(state(1));
    SaveManager.rotateTurnSnapshots(state(2));

    expect(SaveManager.archiveIncompatibleGameState()).toBe(true);
    expect(SaveManager.hasGameState()).toBe(false);
    expect(SaveManager.loadTurnSnapshot()).toBeNull();
    const archivedRaw = localStorage.getItem(SaveManager.ARCHIVED_CHECKPOINT_KEY);
    expect(archivedRaw).not.toBeNull();
    const archived = JSON.parse(archivedRaw!) as {
      archivedAt: number;
      checkpoint: string | null;
      turnSnapshot: string | null;
      previousTurnSnapshot: string | null;
    };
    expect(typeof archived.archivedAt).toBe('number');
    expect(archived.checkpoint).toBeTruthy();
    expect(archived.turnSnapshot).toBeTruthy();
    expect(archived.previousTurnSnapshot).toBeTruthy();
  });

  it('preserves original checkpoint and snapshots intact when archiving fails', () => {
    const storage = new MemoryStorage();
    vi.stubGlobal('localStorage', storage);
    SaveManager.saveGameState(state(2));
    SaveManager.initializeTurnSnapshots(state(1));
    SaveManager.rotateTurnSnapshots(state(2));

    const origCheckpoint = SaveManager.loadGameState();
    const origSnap = SaveManager.loadTurnSnapshot();
    const origPrev = SaveManager.loadPreviousTurnSnapshot();

    const originalSet = storage.setItem.bind(storage);
    vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
      if (key === SaveManager.ARCHIVED_CHECKPOINT_KEY) throw new Error('quota exceeded');
      originalSet(key, value);
    });

    expect(SaveManager.archiveIncompatibleGameState()).toBe(false);
    expect(SaveManager.hasRawSaveState()).toBe(true);
    expect(SaveManager.hasGameState()).toBe(true);
    expect(SaveManager.loadGameState()?.turnCount).toBe(origCheckpoint?.turnCount);
    expect(SaveManager.loadTurnSnapshot()?.turnCount).toBe(origSnap?.turnCount);
    expect(SaveManager.loadPreviousTurnSnapshot()?.turnCount).toBe(origPrev?.turnCount);
  });
});
