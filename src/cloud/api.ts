import { SaveManager } from '../core/SaveManager';

/**
 * 路线 A（LoongClan V2 架构）：
 *   - 云同步与排行榜直连统一边缘后端 https://api.loongclan.xyz（Cloudflare Workers + D1）
 *   - 遵循 SPEC_IDENTITY v2：口令原文绝不落盘、绝不发往服务端，只传 userHash + syncToken
 *   - 彻底退役旧版 Go VPS 反代（xiangqi/functions/api/[[path]].ts）
 */
const BASE = (import.meta.env.VITE_API_BASE || 'https://api.loongclan.xyz').replace(/\/+$/, '');
const LEGACY_BASE = (import.meta.env.VITE_LEGACY_API_BASE || '').replace(/\/+$/, '');

const APP_ID = 'xiangqiblast';
const GAME_ID = 1; // 仅保留给可选旧扩展兼容

export interface UploadBody {
  hash: string;
  syncToken?: string;
  /** @deprecated 仅用于前端本地派生 userHash/syncToken，绝不发送给服务端 */
  kouling?: string;
  nickname: string;
  maxLevel: number;
  totalScore: number;
  scoreTime: number;
  recordData?: string;
  checkpointData?: string;
  gameRecordData?: string;
  runNonce?: string;
  recordProtocolVersion?: number;
  levelId?: number;
  rulesetId?: string;
  levelConfigHash?: string;
  platformData?: string;
  levelScores?: Record<number, number>;
  levelStars?: Record<number, number>;
  scoreDetail?: string;
  inviter_code?: string;
  game_id?: number;
}

export interface DownloadBody {
  hash: string;
  syncToken?: string;
  /** @deprecated 仅用于前端本地派生 userHash/syncToken，绝不发送给服务端 */
  kouling?: string;
  inviter_code?: string;
  game_id?: number;
}

export interface DownloadData {
  nickname: string;
  maxLevel: number;
  totalScore: number;
  scoreTime: number;
  recordData?: string;
  checkpointData?: string;
  platformData?: string;
}

// ── Rank types ──

export interface RankItem {
  rank: number;
  userHash: string;
  nickname: string;
  score: number;
  stars: number;
  publishTime: number;
  defenseLevel: number;
}

export interface UserRankInfo {
  rank: number;
  score: number;
}

export interface RankQueryResponse {
  list: RankItem[];
  nextSortAt: number;
  userRank?: UserRankInfo;
}

export interface PublishResponse {
  balance_remaining: number;
  inventory: Record<string, number>;
  rank: number;
  is_new_user: boolean;
}

export interface ApiResponse<T = unknown> {
  code: number;
  errCode?: string;
  message: string;
  data?: T;
  httpStatus: number;
}

function resolveAuth(body: { hash?: string; syncToken?: string; kouling?: string }): {
  userHash: string;
  syncToken: string;
} | null {
  if (body.kouling && SaveManager.isValidKouling(body.kouling)) {
    return {
      userHash: SaveManager.koulingToHash(body.kouling),
      syncToken: SaveManager.deriveSyncToken(body.kouling),
    };
  }
  const userHash = (body.hash || SaveManager.getHash() || '').toLowerCase();
  const syncToken = (body.syncToken || SaveManager.getSyncToken() || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(userHash) || !/^[0-9a-f]{64}$/.test(syncToken)) {
    return null;
  }
  return { userHash, syncToken };
}

async function requestV2<T>(path: string, options?: RequestInit): Promise<ApiResponse<T>> {
  if (import.meta.env.MODE === 'pages') return { code: 1, message: 'Offline edition', httpStatus: 503 };
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const body = (await res.json().catch(() => ({ code: res.status, message: res.statusText }))) as Omit<
    ApiResponse<T>,
    'httpStatus'
  > & { err_code?: string };
  return { ...body, errCode: body.errCode ?? body.err_code, httpStatus: res.status };
}

async function requestLegacy<T>(path: string, options?: RequestInit): Promise<ApiResponse<T>> {
  if (!LEGACY_BASE) {
    return {
      code: 501,
      errCode: 'legacy_vps_retired',
      message: 'Legacy VPS endpoint retired under LoongClan V2 Route A',
      httpStatus: 501,
    };
  }
  const res = await fetch(`${LEGACY_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const body = (await res.json().catch(() => ({ code: res.status, message: res.statusText }))) as Omit<
    ApiResponse<T>,
    'httpStatus'
  > & { err_code?: string };
  return { ...body, errCode: body.errCode ?? body.err_code, httpStatus: res.status };
}

export async function uploadData(body: UploadBody): Promise<ApiResponse> {
  const auth = resolveAuth(body);
  if (!auth) {
    return { code: 400, errCode: 'auth_missing', message: 'Missing valid userHash or syncToken', httpStatus: 400 };
  }

  const payload = {
    maxLevel: body.maxLevel,
    totalScore: body.totalScore,
    scoreTime: body.scoreTime,
    recordData: body.recordData,
    checkpointData: body.checkpointData,
    platformData: body.platformData,
    levelScores: body.levelScores,
    levelStars: body.levelStars,
  };

  return requestV2('/api/v1/sync/upload', {
    method: 'POST',
    body: JSON.stringify({
      appId: APP_ID,
      userHash: auth.userHash,
      syncToken: auth.syncToken,
      nickname: body.nickname,
      localVersion: 1,
      force: true,
      snapshotAt: new Date(body.scoreTime || Date.now()).toISOString(),
      payload,
    }),
  });
}

export async function downloadData(body: DownloadBody): Promise<ApiResponse<DownloadData>> {
  const auth = resolveAuth(body);
  if (!auth) {
    return { code: 400, errCode: 'auth_missing', message: 'Missing valid userHash or syncToken', httpStatus: 400 };
  }

  const res = await requestV2<{
    nickname?: string;
    payload?: Partial<DownloadData>;
  }>('/api/v1/sync/download', {
    method: 'POST',
    body: JSON.stringify({
      appId: APP_ID,
      userHash: auth.userHash,
      syncToken: auth.syncToken,
    }),
  });

  if (res.code !== 0 || !res.data) {
    const mappedErr = res.errCode === 'no_snapshot' ? 'download_no_data' : res.errCode;
    return { code: res.code, errCode: mappedErr, message: res.message, httpStatus: res.httpStatus };
  }

  const p = res.data.payload || {};
  return {
    code: 0,
    message: res.message,
    httpStatus: res.httpStatus,
    data: {
      nickname: res.data.nickname || p.nickname || '',
      maxLevel: Number(p.maxLevel) || 0,
      totalScore: Number(p.totalScore) || 0,
      scoreTime: Number(p.scoreTime) || Date.now(),
      recordData: p.recordData,
      checkpointData: p.checkpointData,
      platformData: p.platformData,
    },
  };
}

export async function publishRank(body: UploadBody): Promise<ApiResponse<PublishResponse>> {
  const auth = resolveAuth(body);
  if (!auth) {
    return { code: 400, errCode: 'auth_missing', message: 'Missing valid userHash or syncToken', httpStatus: 400 };
  }

  const boardId = body.levelId && body.levelId > 0 ? `level_${body.levelId}` : 'total';
  const stars =
    body.levelId && body.levelStars ? body.levelStars[body.levelId] ?? 0 : 0;

  const res = await requestV2<{ rank: number; score: number; improved: boolean }>('/api/v1/rank/submit', {
    method: 'POST',
    body: JSON.stringify({
      appId: APP_ID,
      boardId,
      period: 'all',
      userHash: auth.userHash,
      syncToken: auth.syncToken,
      nickname: body.nickname,
      score: body.totalScore,
      stars,
      extraData: JSON.stringify({ maxLevel: body.maxLevel }),
    }),
  });

  if (res.code !== 0 || !res.data) {
    return { code: res.code, errCode: res.errCode, message: res.message, httpStatus: res.httpStatus };
  }

  return {
    code: 0,
    message: res.message,
    httpStatus: res.httpStatus,
    data: {
      balance_remaining: 0,
      inventory: {},
      rank: res.data.rank,
      is_new_user: false,
    },
  };
}

export async function queryRank(
  _gameType: string,
  level: number,
  period: string,
  userHash?: string
): Promise<ApiResponse<RankQueryResponse>> {
  const boardId = level > 0 ? `level_${level}` : 'total';
  const normalizedPeriod = period === 'daily' || period === 'weekly' ? period : 'all';
  const params = new URLSearchParams({
    appId: APP_ID,
    boardId,
    period: normalizedPeriod,
    limit: '50',
  });
  if (userHash) params.set('userHash', userHash.toLowerCase());

  const res = await requestV2<{
    list: Array<{
      rank: number;
      userHash: string;
      nickname: string;
      score: number;
      stars?: number;
      publishTime: number;
      extraData?: string;
    }>;
    userRank?: { rank: number; score: number };
  }>(`/api/v1/rank/query?${params.toString()}`);

  if (res.code !== 0 || !res.data) {
    return { code: res.code, errCode: res.errCode, message: res.message, httpStatus: res.httpStatus };
  }

  return {
    code: 0,
    message: res.message,
    httpStatus: res.httpStatus,
    data: {
      list: (res.data.list || []).map((item) => {
        let defenseLevel = 0;
        if (item.extraData) {
          try {
            defenseLevel = Number(JSON.parse(item.extraData).maxLevel) || 0;
          } catch {
            defenseLevel = 0;
          }
        }
        return {
          rank: item.rank,
          userHash: item.userHash,
          nickname: item.nickname,
          score: item.score,
          stars: item.stars ?? 0,
          publishTime: item.publishTime,
          defenseLevel,
        };
      }),
      nextSortAt: 0,
      userRank: res.data.userRank,
    },
  };
}

// ── Invite / Coin types (legacy VPS endpoints, retired under Route A) ──

export interface InviteCodeResponse {
  code: string;
  url: string;
}

export interface CoinBalanceResponse {
  balance: number;
}

export interface CoinFlowItem {
  amount: number;
  source_user_hash: string;
  source_nickname?: string;
  generation: number;
  created_at: number;
}

export interface CoinFlowResponse {
  flows: CoinFlowItem[];
  total: number;
}

export interface InviteStatsResponse {
  code: string;
  url: string;
  invite_count: number;
  total_reward: number;
  balance: number;
}

export async function getInviteCode(hash: string): Promise<ApiResponse<InviteCodeResponse>> {
  return requestLegacy<InviteCodeResponse>('/invite/code', {
    method: 'POST',
    body: JSON.stringify({ hash, game_id: GAME_ID }),
  });
}

export async function getCoinBalance(hash: string): Promise<ApiResponse<CoinBalanceResponse>> {
  return requestLegacy<CoinBalanceResponse>('/coin/balance', {
    method: 'POST',
    body: JSON.stringify({ hash }),
  });
}

export async function getCoinFlow(hash: string, page = 1, pageSize = 20): Promise<ApiResponse<CoinFlowResponse>> {
  return requestLegacy<CoinFlowResponse>('/coin/flow', {
    method: 'POST',
    body: JSON.stringify({ hash, page, page_size: pageSize }),
  });
}

export async function getInviteStats(hash: string): Promise<ApiResponse<InviteStatsResponse>> {
  return requestLegacy<InviteStatsResponse>('/invite/stats', {
    method: 'POST',
    body: JSON.stringify({ hash }),
  });
}

export interface ItemBuyResponse {
  balance: number;
  item_id: string;
  quantity: number;
}

export async function itemBuy(
  hash: string,
  itemId: string,
  quantity: number,
  operationId: string
): Promise<ApiResponse<ItemBuyResponse>> {
  return requestLegacy<ItemBuyResponse>('/item/buy', {
    method: 'POST',
    body: JSON.stringify({ hash, item_id: itemId, quantity, game_id: GAME_ID, operation_id: operationId }),
  });
}

export interface ReplayShareResponse {
  code: string;
}

export interface ReplayGetResponse {
  code: string;
  record: string;
  level: number;
  score: number;
  stars: number;
  nickname: string;
  createdAt: number;
}

export async function shareReplay(
  hash: string,
  record: string,
  level: number,
  score: number,
  stars: number,
  nickname: string
): Promise<ApiResponse<ReplayShareResponse>> {
  return requestLegacy<ReplayShareResponse>('/replay/share', {
    method: 'POST',
    body: JSON.stringify({ userHash: hash, record, level, score, stars, nickname }),
  });
}

export async function getReplay(code: string): Promise<ApiResponse<ReplayGetResponse>> {
  return requestLegacy<ReplayGetResponse>(`/replay/${code}`, { method: 'GET' });
}

export async function getReplayByUser(hash: string, level: number): Promise<ApiResponse<ReplayGetResponse>> {
  return requestLegacy<ReplayGetResponse>(`/replay/by_user?hash=${encodeURIComponent(hash)}&level=${level}`, {
    method: 'GET',
  });
}

export interface SealWinsResponse {
  star3Wins: number;
}

export async function getSealWins(hash: string): Promise<ApiResponse<SealWinsResponse>> {
  const params = new URLSearchParams({ hash });
  return requestLegacy<SealWinsResponse>(`/seal/wins?${params.toString()}`);
}

export interface WalletGrantResponse {
  balance: number;
  inventory: Record<string, number>;
  is_replay: boolean;
}

export async function walletGrant(
  hash: string,
  operationId: string,
  gold: number,
  itemId: string,
  itemQty: number,
  reason: string
): Promise<ApiResponse<WalletGrantResponse>> {
  return requestLegacy<WalletGrantResponse>('/wallet/grant', {
    method: 'POST',
    body: JSON.stringify({ hash, operation_id: operationId, gold, item_id: itemId, item_qty: itemQty, reason }),
  });
}

export interface WalletSyncResponse {
  balance: number;
  inventory: Record<string, number>;
  star3_wins: number;
}

export async function walletSync(hash: string): Promise<ApiResponse<WalletSyncResponse>> {
  return requestLegacy<WalletSyncResponse>('/wallet/sync', {
    method: 'POST',
    body: JSON.stringify({ hash, game_id: GAME_ID }),
  });
}

export interface RankRewardItem {
  bizKey: string;
  periodBucket: number;
  userHash: string;
  tier: number;
  rewardGold: number;
  rewardSoul: number;
  claimedAt: number;
}

export interface RankRewardsResponse {
  rewards: RankRewardItem[];
}

export async function getRankRewards(hash: string): Promise<ApiResponse<RankRewardsResponse>> {
  return requestLegacy<RankRewardsResponse>('/rank/rewards', {
    method: 'POST',
    body: JSON.stringify({ hash }),
  });
}
