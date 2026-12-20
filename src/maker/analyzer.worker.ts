import { EngineBridge, type EngineModule } from '../wasm/EngineBridge';
import { analyzePuzzleWithEngine } from './analyzer';
import { getLayoutKey, type AnalysisResult, type MoveStepSpec, type PuzzleSpec } from './types';

interface WorkerRequest {
  analysisId: number;
  puzzle: PuzzleSpec;
  originalSolutions?: MoveStepSpec[][];
  budgetMs?: number;
  maxStrategies?: number;
}

const MAX_CACHE = 256;
const cache = new Map<string, AnalysisResult>();
let bridge: EngineBridge | null = null;
let initPromise: Promise<EngineBridge> | null = null;

async function getWorkerBridge(): Promise<EngineBridge> {
  if (bridge) return bridge;
  if (!initPromise) {
    initPromise = (async () => {
      const factory = (await import('wasm/xiangqiblast-engine.js')).default;
      const mod = (await factory({})) as EngineModule;
      const eb = new EngineBridge();
      eb.setModule(mod);
      bridge = eb;
      return eb;
    })();
  }
  return initPromise;
}

function cacheSet(key: string, res: AnalysisResult): void {
  if (cache.size >= MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, res);
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  if (!req || !req.puzzle) return;

  const key = `${getLayoutKey(req.puzzle)}|orig:${JSON.stringify(req.originalSolutions ?? [])}`;
  const cached = cache.get(key);
  if (cached) {
    self.postMessage({
      ...cached,
      analysisId: req.analysisId,
      fromCache: true,
    } satisfies AnalysisResult);
    return;
  }

  try {
    const eb = await getWorkerBridge();
    const res = analyzePuzzleWithEngine(eb, req.puzzle, {
      analysisId: req.analysisId,
      originalSolutions: req.originalSolutions,
      budgetMs: req.budgetMs ?? 900,
      maxStrategies: req.maxStrategies ?? 12,
    });
    if (!res.timedOut) {
      cacheSet(key, res);
    }
    self.postMessage(res);
  } catch {
    self.postMessage({
      analysisId: req.analysisId,
      layoutKey: getLayoutKey(req.puzzle),
      verdict: 'unsolved_within_two',
      onePieceCount: 0,
      twoPieceStrategyCount: 0,
      twoPieceTotalCount: 0,
      orderSensitiveCount: 0,
      originalSolutionValid: null,
      elapsedMs: 0,
      timedOut: false,
    } satisfies AnalysisResult);
  }
};
