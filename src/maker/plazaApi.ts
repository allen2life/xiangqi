export type PlazaSort = 'hot' | 'new' | 'hard';

export interface PlazaPuzzleItem {
  id: string;
  app_id: string;
  title: string;
  author_name: string;
  payload: string;
  board_size: string;
  max_pieces: number;
  max_turns: number;
  enemy_count: number;
  author_pieces: number;
  author_turns: number;
  author_score: number;
  plays: number;
  clears: number;
  clear_rate: number | null;
  created_at: number;
  updated_at: number;
}

export interface PublishPlazaInput {
  title: string;
  author_name: string;
  payload: string;
  board_size: string;
  max_pieces: number;
  max_turns: number;
  enemy_count: number;
  author_pieces: number;
  author_turns: number;
  author_score: number;
}

const PLAZA_BASE = 'https://api.loongclan.xyz/api/v1/puzzles';

export async function fetchPlazaPuzzles(
  sort: PlazaSort = 'hot',
  limit = 20,
): Promise<PlazaPuzzleItem[]> {
  const url = `${PLAZA_BASE}?app_id=xiangqi&sort=${encodeURIComponent(sort)}&limit=${limit}`;
  const res = await fetch(url, { method: 'GET', mode: 'cors' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json() as { code: number; data?: { items?: PlazaPuzzleItem[] } };
  if (json.code !== 0 || !json.data?.items) throw new Error('Invalid plaza response');
  return json.data.items;
}

export async function publishPlazaPuzzle(
  input: PublishPlazaInput,
): Promise<{ id: string; created: boolean }> {
  const res = await fetch(PLAZA_BASE, {
    method: 'POST',
    mode: 'cors',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: 'xiangqi', ...input }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json() as { code: number; data?: { id: string; created: boolean } };
  if (json.code !== 0 || !json.data?.id) throw new Error('Publish failed');
  return json.data;
}

export async function reportPlazaAttempt(
  id: string,
  won: boolean,
): Promise<{ plays: number; clears: number; clear_rate: number | null } | null> {
  try {
    const res = await fetch(`${PLAZA_BASE}/${encodeURIComponent(id)}/attempt`, {
      method: 'POST',
      mode: 'cors',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ won }),
    });
    if (!res.ok) return null;
    const json = await res.json() as {
      code: number;
      data?: { plays: number; clears: number; clear_rate: number | null };
    };
    return json.code === 0 && json.data ? json.data : null;
  } catch {
    return null;
  }
}
