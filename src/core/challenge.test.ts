import { describe, expect, it } from 'vitest';
import { invitationQuery, parseInvitation } from './challenge';
import { compareRuns } from './SaveManager';

const parse = (query: string) =>
  parseInvitation(new URLSearchParams(query), 20, '2026-12-17', () => 31415);
const target = { stars: 3, score: 4120, turns: 1, pieces: 1 };
const campaign = { level: 1, seed: 73856094, campaign: true };

describe('friend links', () => {
  it('restores the initial board with or without a score', () => {
    for (const game of [campaign, { ...campaign, target },
      { date: '2026-12-16', level: 12, seed: 31415, campaign: true, target }]) {
      expect(parse(invitationQuery(game))).toEqual(game);
    }
    expect(parse('challenge=1&lv=3&seed=8&target=0')).toEqual({
      level: 3, seed: 8, campaign: false, legacyScore: 0,
    });
    expect(parse('lang=en')).toBeNull();
  });

  it('keeps old campaign boards, comparing scores only under the current rules', () => {
    const query = invitationQuery({ ...campaign, target });
    expect(query).toMatch(/^v=3&/);
    expect(parse(query.replace('v=3', 'v=1'))).toEqual(campaign);
    expect(parse(query.replace('v=3', 'v=2'))).toEqual(campaign);
    expect(parse('challenge=1&lv=1&seed=73856094&mode=c&target=0')).toEqual(campaign);
    expect(parse(query.replace('v=3', 'v=4'))).toBe('invalid');
    expect(parse('v=3&daily=2026-12-16')).toEqual({ date: '2026-12-16', level: 12, seed: 31415, campaign: true });
    expect(parse('v=4&daily=2026-12-16')).toBe('invalid');
    expect(parse('v=2&challenge=1&lv=1&seed=8')).toBe('invalid');
  });

  it.each(['replay=x', 'v=9&daily=2026-12-15', 'daily=2026-02-30', 'daily=2026-12-18',
    'daily=2026-12-17&challenge=1', 'challenge=1&mode=c&lv=21&seed=2',
    'challenge=1&lv=1&seed=-4', 'challenge=1&lv=1&seed=4294967296',
    'v=3&daily=2026-12-16&target=50&stars=4&turns=2',
    'v=3&daily=2026-12-16&target=50&stars=2&turns=2&pieces=0',
  ])('rejects %s', query => expect(parse(query)).toBe('invalid'));

  it('compares stars, turns, used pieces and score, ignoring unavailable old counts', () => {
    expect(compareRuns(target, target)).toBe(0);
    for (const worse of [{ stars: 2 }, { turns: 2 }, { pieces: 2 }]) {
      expect(compareRuns(target, { ...target, ...worse, score: 9000 })).toBeGreaterThan(0);
    }
    expect(compareRuns(target, { ...target, pieces: undefined, score: 5000 })).toBeLessThan(0);
  });
});
