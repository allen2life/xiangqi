import type { RunResult } from './SaveManager';

// Increment when the hand order, layouts or competitive rules change.
const STORM_VERSION = '1';
const CAMPAIGN_VERSION = '3';
const DAILY_FORMATION_POOL = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] as const;
export interface Invitation {
  date?: string;
  level: number;
  seed: number;
  campaign: boolean;
  target?: RunResult;
  legacyScore?: number;
}

export function invitationQuery(game: Invitation): string {
  const params = new URLSearchParams({ v: game.campaign ? CAMPAIGN_VERSION : STORM_VERSION });
  if (game.date) params.set('daily', game.date);
  else {
    params.set('challenge', '1');
    params.set('lv', String(game.level));
    params.set('seed', String(game.seed));
    if (game.campaign) params.set('mode', 'c');
  }
  if (game.target) {
    const { score, stars, turns, pieces } = game.target;
    params.set('target', String(score));
    params.set('stars', String(stars));
    params.set('turns', String(turns));
    if (pieces !== undefined) params.set('pieces', String(pieces));
  }
  return params.toString();
}

export function parseInvitation(params: URLSearchParams, lastLevel: number, today: string,
  seedForDate: (date: string) => number): Invitation | 'invalid' | null {
  if (params.has('replay')) return 'invalid';
  if (!params.has('daily') && !params.has('challenge')) return null;
  const legacy = !params.has('v');
  const version = params.get('v');
  function number(key: string, max: number): number {
    const raw = params.get(key);
    return raw && /^\d{1,10}$/.test(raw) && Number(raw) <= max ? Number(raw) : -1;
  }
  let game: Invitation;
  if (params.has('daily')) {
    const date = params.get('daily')!;
    if (params.has('challenge') || !/^20\d\d-\d\d-\d\d$/.test(date)
      || date > today || !Number.isFinite(Date.parse(date))
      || new Date(date).toISOString().slice(0,10) !== date) return 'invalid';
    const seed = seedForDate(date);
    const level = DAILY_FORMATION_POOL[seed % DAILY_FORMATION_POOL.length];
    game = { date, level, seed, campaign: true };
  } else {
    const campaign = params.get('mode') === 'c';
    const level = number('lv', campaign ? lastLevel : 10000);
    const seed = number('seed', 0xffffffff);
    if (params.get('challenge') !== '1' || level < 1 || seed < 1
      || (params.has('mode') && !campaign)) return 'invalid';
    game = { level, seed, campaign };
  }
  // Previous campaign links still describe the same board, but scores used different attack rules.
  const oldCampaign = game.campaign && (legacy || version === '1' || version === '2');
  if (!legacy && !oldCampaign && version !== (game.campaign ? CAMPAIGN_VERSION : STORM_VERSION)) return 'invalid';
  if (params.has('target')) {
    const score = number('target', 0x7fffffff);
    if (score < 0) return 'invalid';
    if (legacy) {
      if (!oldCampaign) game.legacyScore = score;
    } else {
      const stars = number('stars', 3);
      const turns = number('turns', 2000);
      const pieces = params.has('pieces') ? number('pieces', 2000) : undefined;
      if (stars < 1 || turns < 1 || (pieces !== undefined && pieces < 1)) return 'invalid';
      if (!oldCampaign) game.target = { score, stars, turns, pieces };
    }
  }
  return game;
}
