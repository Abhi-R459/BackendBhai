import { describe, it, expect } from 'vitest';
import {
  connectionReducer,
  initialConnectionState,
} from '../../devtools-ui/src/machines/connectionMachine';
import {
  replayReducer,
  initialReplayState,
  computeComparison,
  generateReplayLog,
} from '../../devtools-ui/src/machines/replayMachine';
import {
  inspectionReducer,
  initialInspectionState,
} from '../../devtools-ui/src/machines/inspectionMachine';

describe('UI State Machines (devtools-ui)', () => {
  describe('Connection State Machine', () => {
    it('handles connection lifecycle transitions cleanly', () => {
      // 1. Initial
      let state = initialConnectionState;
      expect(state.status).toBe('idle');

      // 2. Connecting
      state = connectionReducer(state, { type: 'CONNECT', url: 'ws://localhost:4001/ws' });
      expect(state.status).toBe('connecting');
      expect(state.url).toBe('ws://localhost:4001/ws');

      // 3. Connected
      const now = Date.now();
      state = connectionReducer(state, { type: 'CONNECTED', timestamp: now });
      expect(state.status).toBe('connected');
      expect(state.connectedAt).toBe(now);
      expect(state.reconnectAttempts).toBe(0);

      // 4. Heartbeat ping/pong
      state = connectionReducer(state, { type: 'PING_SENT', sentAt: now + 1000 });
      state = connectionReducer(state, { type: 'PONG_RECEIVED', receivedAt: now + 1012, latencyMs: 12 });
      expect(state.lastPingLatencyMs).toBe(12);

      // 5. Reconnection scheduled
      state = connectionReducer(state, { type: 'RECONNECT_SCHEDULED', attempt: 1, delayMs: 2000 });
      expect(state.status).toBe('reconnecting');
      expect(state.reconnectAttempts).toBe(1);
      expect(state.nextRetryMs).toBe(2000);

      // 6. Reconnected
      state = connectionReducer(state, { type: 'CONNECTED', timestamp: now + 3000 });
      expect(state.status).toBe('connected');
      expect(state.reconnectAttempts).toBe(0);

      // 7. Manual disconnect
      state = connectionReducer(state, { type: 'MANUAL_DISCONNECT' });
      expect(state.status).toBe('disconnected');
    });
  });

  describe('Replay State Machine', () => {
    it('manages replay target selection and diagnostics execution flow', () => {
      let state = initialReplayState;
      expect(state.status).toBe('idle');

      const mockRequest = {
        traceId: 'trace-abc-123',
        method: 'POST',
        path: '/api/orders',
        statusCode: 201,
        durationMs: 150,
        timestamp: new Date().toISOString(),
        services: ['api-gateway', 'order-service'],
        rootService: 'api-gateway',
        hasError: false,
      };

      // 1. Select target
      state = replayReducer(state, { type: 'SELECT_TARGET', trace: mockRequest });
      expect(state.status).toBe('ready');
      expect(state.activeTraceId).toBe('trace-abc-123');

      // 2. Start replay
      state = replayReducer(state, { type: 'START_REPLAY', traceId: 'trace-abc-123' });
      expect(state.status).toBe('validating');

      // 3. Progress step
      state = replayReducer(state, { type: 'STEP', status: 'executing', message: 'Dispatching HTTP replay...' });
      expect(state.currentStepMessage).toBe('Dispatching HTTP replay...');
      state = replayReducer(state, { type: 'CLEAR_CONSOLE' });
      expect(state.status).toBe('executing');

      // 4. Success with telemetry comparison
      const mockResult = {
        replayId: 'sess-test',
        originalTraceId: 'trace-abc-123',
        url: 'http://localhost:3000/api/orders',
        method: 'POST',
        status: 'completed' as const,
        statusCode: 201,
        durationMs: 130,
        responseHeaders: { 'content-type': 'application/json' },
        responseBody: '{"orderId":"ord-1"}',
        original: { statusCode: 201, durationMs: 150, body: '{"orderId":"ord-1"}' },
        timestamp: new Date().toISOString(),
      };

      const comparison = computeComparison(mockResult);
      expect(comparison.statusMatch).toBe(true);
      expect(comparison.bodyMatch).toBe(true);
      expect(comparison.durationDeltaMs).toBe(-20);
      expect(comparison.durationPercentageDelta).toBe(-13);

      const log = generateReplayLog(mockResult, comparison);
      state = replayReducer(state, { type: 'REPLAY_RESULT', result: mockResult, comparison, log });

      expect(state.status).toBe('completed');
      expect(state.comparison?.durationDeltaMs).toBe(-20);
      expect(state.log).toContain('REPLAY POST');
      expect(state.log).toContain('Delta:   -20ms (-13%)');

      const failed = { ...mockResult, status: 'failed' as const, statusCode: null, responseBody: null, error: 'Connection refused' };
      const failedComparison = computeComparison(failed);
      state = replayReducer(state, { type: 'REPLAY_RESULT', result: failed, comparison: failedComparison, log: '' });
      expect(state.status).toBe('failed');
      expect(state.error).toBe('Connection refused');
      expect(state.comparison?.durationDeltaMs).toBeNull();
    });

    it('captures failures cleanly without impossible states', () => {
      let state = initialReplayState;
      state = replayReducer(state, { type: 'START_REPLAY', traceId: 'trace-err-456' });

      state = replayReducer(state, {
        type: 'REPLAY_FAILURE',
        error: 'Connection timed out',
        detail: 'Target service did not respond within 30s',
        log: 'REPLAY FAILED\n  Connection timed out',
      });

      expect(state.status).toBe('failed');
      expect(state.error).toBe('Connection timed out');
      expect(state.detail).toBe('Target service did not respond within 30s');
    });
  });

  describe('Inspection State Machine', () => {
    it('transitions across global, trace loading, and inspecting states', () => {
      let state = initialInspectionState;
      expect(state.mode).toBe('global');

      const mockRequest = {
        traceId: 'trace-789',
        method: 'GET',
        path: '/products',
        statusCode: 200,
        durationMs: 45,
        timestamp: new Date().toISOString(),
        services: ['order-service'],
        rootService: 'order-service',
        hasError: false,
      };

      // 1. Select trace -> transitions to trace_loading
      state = inspectionReducer(state, { type: 'SELECT_TRACE', trace: mockRequest });
      expect(state.mode).toBe('trace_loading');
      expect(state.selectedTraceId).toBe('trace-789');
      expect(state.tracePathLoading).toBe(true);

      // 2. Trace path resolves -> transitions to trace_inspecting
      const mockHops = [
        {
          serviceName: 'api-gateway',
          representativeOperation: 'GET /products',
          spanCount: 1,
          errorCount: 0,
          totalDurationMs: 45,
          selfTimeMs: 5,
          status: 'ok' as const,
          order: 0,
        },
      ];

      state = inspectionReducer(state, { type: 'TRACE_PATH_SUCCESS', path: mockHops });
      expect(state.mode).toBe('trace_inspecting');
      expect(state.tracePath?.length).toBe(1);
      expect(state.tracePathLoading).toBe(false);
      expect(inspectionReducer(state, {
        type: 'SELECT_TRACE', trace: { ...mockRequest, traceId: 'another-trace' }
      }).tracePath).toBeNull();

      // 3. Node selection
      state = inspectionReducer(state, { type: 'SELECT_NODE', nodeId: 'api-gateway' });
      expect(state.selectedNodeId).toBe('api-gateway');

      // 4. Hover node
      state = inspectionReducer(state, { type: 'HOVER_NODE', nodeId: 'order-service' });
      expect(state.hoveredNodeId).toBe('order-service');

      // 5. Deselect trace -> returns to global mode
      state = inspectionReducer(state, { type: 'DESELECT_TRACE' });
      expect(state.selectedTraceId).toBe(null);
      expect(state.tracePath).toBe(null);
    });
  });
});
