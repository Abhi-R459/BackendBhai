import { useEffect, useReducer, useCallback } from 'react';
import { RequestSummary, TracePathStep, fetchTracePath } from '../api/client';

export type InspectionMode =
  | 'global'
  | 'trace_loading'
  | 'trace_inspecting'
  | 'node_inspecting';

export interface InspectionState {
  mode: InspectionMode;
  selectedTraceId: string | null;
  selectedRequest: RequestSummary | null;
  selectedNodeId: string | null;
  hoveredNodeId: string | null;
  tracePath: TracePathStep[] | null;
  tracePathLoading: boolean;
  tracePathError: string | null;
}

export type InspectionEvent =
  | { type: 'SELECT_TRACE'; trace: RequestSummary }
  | { type: 'DESELECT_TRACE' }
  | { type: 'TRACE_PATH_LOADING' }
  | { type: 'TRACE_PATH_SUCCESS'; path: TracePathStep[] }
  | { type: 'TRACE_PATH_EMPTY'; message: string }
  | { type: 'TRACE_PATH_ERROR'; error: string }
  | { type: 'SELECT_NODE'; nodeId: string }
  | { type: 'DESELECT_NODE' }
  | { type: 'HOVER_NODE'; nodeId: string | null };

export const initialInspectionState: InspectionState = {
  mode: 'global',
  selectedTraceId: null,
  selectedRequest: null,
  selectedNodeId: null,
  hoveredNodeId: null,
  tracePath: null,
  tracePathLoading: false,
  tracePathError: null,
};

export function inspectionReducer(
  state: InspectionState,
  event: InspectionEvent
): InspectionState {
  switch (event.type) {
    case 'SELECT_TRACE':
      return {
        ...state,
        mode: 'trace_loading',
        selectedTraceId: event.trace.traceId,
        selectedRequest: event.trace,
        selectedNodeId: null,
        hoveredNodeId: null,
        tracePath: null,
        tracePathLoading: true,
        tracePathError: null,
      };

    case 'DESELECT_TRACE':
      return {
        ...state,
        mode: state.selectedNodeId ? 'node_inspecting' : 'global',
        selectedTraceId: null,
        selectedRequest: null,
        tracePath: null,
        tracePathLoading: false,
        tracePathError: null,
      };

    case 'TRACE_PATH_LOADING':
      return {
        ...state,
        tracePathLoading: true,
        tracePathError: null,
      };

    case 'TRACE_PATH_SUCCESS':
      return {
        ...state,
        mode: state.selectedNodeId ? 'node_inspecting' : 'trace_inspecting',
        tracePath: event.path,
        tracePathLoading: false,
        tracePathError: null,
      };

    case 'TRACE_PATH_EMPTY':
      return {
        ...state,
        mode: state.selectedNodeId ? 'node_inspecting' : 'trace_inspecting',
        tracePath: [],
        tracePathLoading: false,
        tracePathError: null,
      };

    case 'TRACE_PATH_ERROR':
      return {
        ...state,
        mode: state.selectedNodeId ? 'node_inspecting' : 'trace_inspecting',
        tracePath: null,
        tracePathLoading: false,
        tracePathError: event.error,
      };

    case 'SELECT_NODE':
      return {
        ...state,
        selectedNodeId: state.selectedNodeId === event.nodeId ? null : event.nodeId,
        mode:
          state.selectedNodeId === event.nodeId
            ? state.selectedTraceId
              ? 'trace_inspecting'
              : 'global'
            : 'node_inspecting',
      };

    case 'DESELECT_NODE':
      return {
        ...state,
        selectedNodeId: null,
        mode: state.selectedTraceId ? 'trace_inspecting' : 'global',
      };

    case 'HOVER_NODE':
      return {
        ...state,
        hoveredNodeId: event.nodeId,
      };

    default:
      return state;
  }
}

export function useInspectionMachine(requests?: RequestSummary[]) {
  const [state, dispatch] = useReducer(inspectionReducer, initialInspectionState);
  const traceId = state.selectedTraceId;
  const lifecycle = requests?.find(request => request.traceId === traceId)?.state;

  useEffect(() => {
    if (!traceId) return;
    let active = true;
    fetchTracePath(traceId).then(result => {
      if (!active) return;
      if (result.path.length) dispatch({ type: 'TRACE_PATH_SUCCESS', path: result.path });
      else dispatch({ type: 'TRACE_PATH_EMPTY', message: 'No recorded spans found for this trace yet' });
    }).catch(err => {
      if (!active) return;
      dispatch({ type: 'TRACE_PATH_ERROR', error: err?.message || 'Could not load execution path for trace' });
    });
    return () => { active = false; };
  }, [traceId, lifecycle]);

  const selectTrace = useCallback((trace: RequestSummary | null) => {
    if (!trace || trace.traceId === traceId) dispatch({ type: 'DESELECT_TRACE' });
    else dispatch({ type: 'SELECT_TRACE', trace });
  }, [traceId]);

  const selectNode = useCallback((nodeId: string) => {
    dispatch({ type: 'SELECT_NODE', nodeId });
  }, []);

  const deselectNode = useCallback(() => {
    dispatch({ type: 'DESELECT_NODE' });
  }, []);

  const hoverNode = useCallback((nodeId: string | null) => {
    dispatch({ type: 'HOVER_NODE', nodeId });
  }, []);

  return {
    state,
    mode: state.mode,
    selectedTraceId: state.selectedTraceId,
    selectedRequest: state.selectedRequest,
    selectedNodeId: state.selectedNodeId,
    hoveredNodeId: state.hoveredNodeId,
    tracePath: state.tracePath,
    tracePathLoading: state.tracePathLoading,
    tracePathError: state.tracePathError,
    isInspectingTrace: state.selectedTraceId !== null,
    isInspectingNode: state.selectedNodeId !== null,
    selectTrace,
    selectNode,
    deselectNode,
    hoverNode,
  };
}
