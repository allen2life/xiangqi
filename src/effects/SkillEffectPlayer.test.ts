import { afterEach, describe, expect, it, vi } from 'vitest';
import { Container } from 'pixi.js';
import { SkillEffectPlayer } from './SkillEffectPlayer';
import { INK_THEME } from './themes/InkTheme';
import { PieceType } from '../core/types';
import type { ResolveStep } from '../core/types';

/**
 * R1 回归测试：onStepClimax（命中音/触觉/称号）必须在 reduceMotion 模式下仍触发。
 * 声音与称号并非视觉运动，不应被 prefers-reduced-motion 门控。
 *
 * 用例让 timeline 自然播放（gsap ticker 驱动），用 vi.waitFor 等待首命中时刻回调触发，
 * 不依赖 seek 的回调触发行为，确定性更好。
 */

function makeStep(): ResolveStep {
  return {
    playerPieceIndex: 0,
    origin: { col: 4, row: 5 },
    targets: [{ col: 4, row: 3, eid: 'e1' }],
  };
}

const players: SkillEffectPlayer[] = [];
afterEach(() => {
  for (const p of players) p.destroy();
  players.length = 0;
});

describe('SkillEffectPlayer.onStepClimax (R1: reduceMotion 不应静音命中反馈)', () => {
  it('reduceMotion=true 时仍在首命中时刻触发 onStepClimax', async () => {
    const player = new SkillEffectPlayer(INK_THEME);
    players.push(player);
    player.setReduceMotion(true);
    let fired = false;
    player.onStepClimax = () => { fired = true; };

    const layer = new Container();
    player.playSteps(layer, [makeStep()], [PieceType.PAWN], () => {});

    await vi.waitFor(() => { if (!fired) throw new Error('climax 未触发'); }, { timeout: 2000, interval: 10 });
    expect(fired).toBe(true);
  });

  it('reduceMotion=false 时同样触发 onStepClimax（无反向回归）', async () => {
    const player = new SkillEffectPlayer(INK_THEME);
    players.push(player);
    player.setReduceMotion(false);
    let fired = false;
    player.onStepClimax = () => { fired = true; };

    const layer = new Container();
    player.playSteps(layer, [makeStep()], [PieceType.PAWN], () => {});

    await vi.waitFor(() => { if (!fired) throw new Error('climax 未触发'); }, { timeout: 2000, interval: 10 });
    expect(fired).toBe(true);
  });

  it('onStepClimax 在 hitStart(>0) 触发，而非时间线起点', async () => {
    const player = new SkillEffectPlayer(INK_THEME);
    players.push(player);
    player.setReduceMotion(true);
    let fired = false;
    player.onStepClimax = () => { fired = true; };

    const layer = new Container();
    player.playSteps(layer, [makeStep()], [PieceType.PAWN], () => {});
    // 同步时刻（首个 tick 之前）不应触发——climax 在 hitStart
    expect(fired).toBe(false);

    await vi.waitFor(() => { if (!fired) throw new Error('climax 未触发'); }, { timeout: 2000, interval: 10 });
    expect(fired).toBe(true);
  });
});

  it.each([false, true])('plays one launch and impact for a piercing volley (reduced motion %s)', async reduced => {
    const player = new SkillEffectPlayer(INK_THEME);
    players.push(player);
    player.setReduceMotion(reduced);
    const step = makeStep();
    step.targets.push({ col: 4, row: 1, eid: 'e2' }, { col: 7, row: 5, eid: 'e3' });
    step.resisted = [{ col: 4, row: 0 }];
    const layer = new Container();
    const done = vi.fn(), onHit = vi.fn(), onLaunch = vi.fn(), onRemove = vi.fn();
    player.playSteps(layer, [step], [PieceType.CANNON], done, { onHit, onLaunch, onRemove });
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1), { timeout: 2500 });
    expect(onLaunch).toHaveBeenCalledTimes(1);
    expect(onHit).toHaveBeenCalledTimes(1);
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(layer.children).toHaveLength(0);
  });

describe('Turn timeline', () => {
  function setup() {
    const player = new SkillEffectPlayer(INK_THEME);
    players.push(player);
    const layer = new Container();
    const done = vi.fn(), hit = vi.fn(), remove = vi.fn();
    const first = makeStep();
    first.targets.push({col:6,row:5,eid:'e2'});
    const second = makeStep();
    second.playerPieceIndex=1;
    second.origin={col:3,row:4};
    second.targets=[{col:5,row:3,eid:'e3'}];
    player.playSteps(layer,[first,second],[PieceType.CHARIOT,PieceType.HORSE],done,
      {onHit:hit,onRemove:remove});
    return { player,layer,done,hit,remove };
  }

  it('commits both steps once on skip without playing skipped audio', () => {
    const {player,layer,done,hit,remove}=setup();
    player.skip();
    player.skip();
    expect(hit).not.toHaveBeenCalled();
    expect(remove.mock.calls).toEqual([[0,true],[1,true]]);
    expect(done).toHaveBeenCalledTimes(1);
    expect(layer.children).toHaveLength(0);
  });

  it('cancels an interrupted scene without finishing the turn', () => {
    const {player,layer,done,hit,remove}=setup();
    player.destroy();
    player.skip();
    expect(layer.children).toHaveLength(0);
    expect(done).not.toHaveBeenCalled();
    expect(hit).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('uses one impact per wave and accepts speed changes during playback', async () => {
    const {player,layer,done,hit,remove}=setup();
    player.setReplaySpeed(2);
    await vi.waitFor(()=>expect(done).toHaveBeenCalledTimes(1),{timeout:2000});
    expect(hit.mock.calls).toEqual([[0],[1]]);
    expect(remove.mock.calls).toEqual([[0,false],[1,false]]);
    expect(layer.children).toHaveLength(0);
  });
});
