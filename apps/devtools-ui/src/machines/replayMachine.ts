import { useReducer, useCallback } from 'react';
import { replayTrace, ReplayResult, RequestSummary } from '../api/client';

export type ReplayStatus =
  | 'idle'
  | 'ready'
  | 'validating'
  | 'executing'
  | 'comparing'
  | 'completed'
  | 'failed';

export interface ReplayComparison {
  statusMatch: boolean | null;
  originalStatusCode: number | null;
  replayStatusCode: number | null;
  originalDurationMs: number | null;
  replayDurationMs: number | null;
  durationDeltaMs: number | null;
  durationPercentageDelta: number | null;
  bodyMatch: boolean | null;
}

export interface ReplayState {
  status: ReplayStatus;
  activeTraceId: string | null;
  target: { method: string; path: string } | null;
  startedAt: number | null;
  completedAt: number | null;
  currentStepMessage: string | null;
  result: ReplayResult | null;
  comparison: ReplayComparison | null;
  log: string | null;
  error: string | null;
  detail?: string;
}

export type ReplayEvent =
  | { type: 'SELECT_TARGET'; trace: RequestSummary }
  | { type: 'DESELECT_TARGET' }
  | { type: 'START_REPLAY'; traceId: string }
  | { type: 'STEP'; status: 'executing' | 'comparing'; message: string }
  | { type: 'REPLAY_RESULT'; result: ReplayResult; comparison: ReplayComparison; log: string }
  | { type: 'REPLAY_FAILURE'; error: string; detail?: string; log: string }
  | { type: 'CLEAR_CONSOLE' };

export const initialReplayState: ReplayState = {
  status: 'idle',
  activeTraceId: null,
  target: null,
  startedAt: null,
  completedAt: null,
  currentStepMessage: null,
  result: null,
  comparison: null,
  log: null,
  error: null,
};

function formatDuration(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? '—' : `${ms}ms`;
}

function isReplayRunning(status: ReplayStatus): boolean {
  return status === 'validating' || status === 'executing' || status === 'comparing';
}

export function replayReducer(state: ReplayState, event: ReplayEvent): ReplayState {
  switch (event.type) {
    case 'SELECT_TARGET':
      return {
        ...state,
        status: isReplayRunning(state.status) ? state.status : 'ready',
        activeTraceId: event.trace.traceId,
        target: { method: event.trace.method, path: event.trace.path },
      };

    case 'DESELECT_TARGET':
      return {
        ...state,
        status: isReplayRunning(state.status) ? state.status : 'idle',
        activeTraceId: null,
        target: null,
      };

    case 'START_REPLAY':
      return {
        ...state,
        status: 'validating',
        activeTraceId: event.traceId,
        startedAt: Date.now(),
        completedAt: null,
        currentStepMessage: 'Validating target endpoint and headers...',
        log: null,
        error: null,
        detail: undefined,
        result: null,
        comparison: null,
      };

    case 'STEP':
      return {
        ...state,
        status: event.status,
        currentStepMessage: event.message,
      };

    case 'REPLAY_RESULT':
      return {
        ...state,
        status: event.result.status,
        completedAt: Date.now(),
        currentStepMessage: null,
        result: event.result,
        comparison: event.comparison,
        log: event.log,
        error: event.result.error ?? null,
      };

    case 'REPLAY_FAILURE':
      return {
        ...state,
        status: 'failed',
        completedAt: Date.now(),
        currentStepMessage: null,
        error: event.error,
        detail: event.detail,
        log: event.log,
      };

    case 'CLEAR_CONSOLE':
      return {
        ...state,
        log: null,
        error: null,
        result: null,
        comparison: null,
        status: isReplayRunning(state.status) ? state.status : state.target ? 'ready' : 'idle',
      };

    default:
      return state;
  }
}

export function computeComparison(result: ReplayResult): ReplayComparison {
  const origDuration = result.original.durationMs;
  const replayDuration = result.durationMs;
  const delta = result.status === 'failed' || origDuration === null ? null : replayDuration - origDuration;
  const percentDelta =
    delta !== null && origDuration && origDuration > 0
      ? Math.round((delta / origDuration) * 100)
      : null;

  const statusMatch =
    result.original.statusCode !== null && result.statusCode !== null
      ? result.original.statusCode === result.statusCode
      : null;

  const bodyMatch =
    result.original.body !== null && result.responseBody !== null
      ? result.original.body === result.responseBody
      : null;

  return {
    statusMatch,
    originalStatusCode: result.original.statusCode,
    replayStatusCode: result.statusCode,
    originalDurationMs: origDuration,
    replayDurationMs: replayDuration,
    durationDeltaMs: delta,
    durationPercentageDelta: percentDelta,
    bodyMatch,
  };
}

export function generateReplayLog(
  result: ReplayResult,
  comparison: ReplayComparison
): string {
  const delta = comparison.durationDeltaMs;
  const percent = comparison.durationPercentageDelta;
  const deltaStr =
    delta === null
      ? null
      : `  Delta:   ${delta >= 0 ? '+' : ''}${delta}ms${percent !== null ? ` (${delta >= 0 ? '+' : ''}${percent}%)` : ''}`;

  return [
    `[${new Date().toLocaleTimeString()}] REPLAY ${result.method} ${result.url}`,
    '',
    '── ORIGINAL ─────────────────────────────',
    `  Status:  ${result.original.statusCode ?? '—'}`,
    `  Latency: ${formatDuration(result.original.durationMs)}`,
    '',
    '── REPLAY ───────────────────────────────',
    `  Status:  ${result.statusCode ?? '—'}`,
    `  Latency: ${formatDuration(result.durationMs)}`,
    deltaStr,
    result.error ? `  Error:   ${result.error}` : null,
    '',
    '── RESPONSE BODY ────────────────────────',
    result.responseBody ?? '(empty)',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export function useReplayMachine() {
  const [state, dispatch] = useReducer(replayReducer, initialReplayState);

  const selectTarget = useCallback((trace: RequestSummary | null) => {
    if (trace) {
      dispatch({ type: 'SELECT_TARGET', trace });
    } else {
      dispatch({ type: 'DESELECT_TARGET' });
    }
  }, []);

  const runReplay = useCallback(async (trace: RequestSummary) => {
    dispatch({ type: 'START_REPLAY', traceId: trace.traceId });

    try {
      dispatch({ type: 'STEP', status: 'executing', message: 'Dispatching request to upstream service...' });
      const result = await replayTrace(trace.traceId);

      dispatch({ type: 'STEP', status: 'comparing', message: 'Comparing runtime execution telemetry...' });
      const comparison = computeComparison(result);
      const log = generateReplayLog(result, comparison);

      dispatch({ type: 'REPLAY_RESULT', result, comparison, log });
      return result;
    } catch (err: any) {
      const errorMsg = err?.message || 'Replay execution failed';
      const detail = err?.detail;
      const failedLog =
        `[${new Date().toLocaleTimeString()}] REPLAY FAILED\n  ${errorMsg}` +
        (detail ? `\n  ${detail}` : '');

      dispatch({ type: 'REPLAY_FAILURE', error: errorMsg, detail, log: failedLog });
      throw err;
    }
  }, []);

  const clearConsole = useCallback(() => {
    dispatch({ type: 'CLEAR_CONSOLE' });
  }, []);

  return {
    state,
    status: state.status,
    isExecuting: isReplayRunning(state.status),
    isCompleted: state.status === 'completed',
    isFailed: state.status === 'failed',
    canReplay: !isReplayRunning(state.status),
    currentStepMessage: state.currentStepMessage,
    replayLog: state.log,
    comparison: state.comparison,
    result: state.result,
    selectTarget,
    runReplay,
    clearConsole,
  };
}
