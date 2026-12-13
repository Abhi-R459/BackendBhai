import React, { useState, useMemo, useRef, useCallback, useEffect } from 'react';
import {
  Search, AlertCircle, CheckCircle2, Activity, RefreshCw, X, TerminalSquare,
  Play, PanelBottomClose, PanelBottomOpen, ZoomIn, ZoomOut, Maximize2,
  Copy, Check
} from 'lucide-react';
import { useDynamicTopology } from './hooks/useDynamicTopology';
import { isLocalInspector, websocketUrl } from './config';
import { fetchRequests, RequestSummary, ApiError } from './api/client';
import { useConnectionMachine, useReplayMachine, useInspectionMachine } from './machines';

/** Formats a duration that may legitimately be unknown. Never invents a number. */
function ms(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${value}ms`;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Node card is w-48 (192px); the height varies a little with content.
const NODE_W = 192;
const NODE_H = 132;
const CANVAS_PAD = 80;

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 2.5;

// A hop that succeeded but took at least this long is called out as slow. Matches the
// "Slower than 1s" option in the sidebar filter, so the graph and the list agree on
// what slow means.
const SLOW_HOP_MS = 1000;

// Colours come from the theme rather than literals so the graph cannot drift from
// the rest of the UI.
const FLOW_STROKE: Record<'error' | 'slow' | 'ok', string> = {
  error: 'var(--color-earth-error)',
  slow: 'var(--color-earth-warning)',
  ok: 'var(--color-earth-success)'
};

type StatusFilter = 'all' | 'error' | 'success';

/** Axis-aligned box used for label placement collision tests. */
interface Rect { x: number; y: number; w: number; h: number }

// Offered thresholds for "slow". Chosen as round numbers rather than derived, since
// what counts as slow is a judgement the operator makes, not something telemetry says.
const SLOW_THRESHOLDS = [
  { label: 'Any speed', value: 0 },
  { label: '> 100ms', value: 100 },
  { label: '> 500ms', value: 500 },
  { label: '> 1s', value: 1000 },
  { label: '> 3s', value: 3000 }
];

export default function App() {
  const [requests, setRequests] = useState<RequestSummary[]>([]);
  const [copiedLog, setCopiedLog] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const liveUpdatesDuringRefresh = useRef<Map<string, RequestSummary> | null>(null);

  // Filters combine with AND, so any mix of them is valid.
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [slowerThanMs, setSlowerThanMs] = useState(0);
  const [methodFilter, setMethodFilter] = useState<Set<string>>(new Set());

  // The console is a tool you reach for, not the default view of the app.
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalHeight, setTerminalHeight] = useState(288);
  const isDragging = useRef(false);
  const dragStartY = useRef(0);
  const dragStartHeight = useRef(0);

  // 1. Explicit Inspection State Machine (Trace/Graph/Node Focus)
  const inspection = useInspectionMachine(requests);
  const selectedCalls = inspection.tracePath?.flatMap(step =>
    (step.calls ?? []).map(call => ({ ...call, source: step.serviceName }))
  );
  const selectedTraceId = inspection.selectedTraceId;
  const selectedNodeId = inspection.selectedNodeId;
  const hoveredNodeId = inspection.hoveredNodeId;
  const selectedRequest =
    requests.find((r) => r.traceId === selectedTraceId) ||
    inspection.selectedRequest ||
    null;

  // 2. Explicit Topology Machine (Layout, Dynamic Streaming & Sync)
  const {
    nodes: graphNodes,
    edges: graphEdges,
    refresh,
    status: topologyStatus,
    loading,
    error
  } = useDynamicTopology(inspection.tracePath);

  const refreshRequests = useCallback(async () => {
    const liveUpdates = new Map<string, RequestSummary>();
    liveUpdatesDuringRefresh.current = liveUpdates;
    try {
      const recent = await fetchRequests(50);
      if (liveUpdatesDuringRefresh.current !== liveUpdates) return;
      setRequests(current => {
        const byId = new Map(current.map(request => [request.traceId, request]));
        for (const request of recent) byId.set(request.traceId, request);
        for (const [traceId, request] of liveUpdates) byId.set(traceId, request);
        return [...byId.values()].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 100);
      });
      setLoadError(null);
    } catch (err) {
      if (liveUpdatesDuringRefresh.current === liveUpdates && liveUpdates.size === 0) {
        setLoadError(err instanceof ApiError ? err.detail || err.message : 'Could not reach the platform API');
      }
    } finally {
      if (liveUpdatesDuringRefresh.current === liveUpdates) liveUpdatesDuringRefresh.current = null;
    }
  }, []);

  const handleNewRequest = useCallback((incoming: RequestSummary) => {
    liveUpdatesDuringRefresh.current?.set(incoming.traceId, incoming);
    setRequests(current => current.some(request => request.traceId === incoming.traceId)
      ? current.map(request => request.traceId === incoming.traceId ? incoming : request)
      : [incoming, ...current].slice(0, 100));
    setLoadError(null);
  }, []);

  const handleConnectionOpen = useCallback(() => {
    void refreshRequests();
    void refresh();
  }, [refresh, refreshRequests]);

  // 3. Explicit Connection State Machine (Heartbeats, Backoff & Status)
  const connection = useConnectionMachine({
    url: isLocalInspector ? '/api/local/events' : websocketUrl('/ws'),
    transport: isLocalInspector ? 'event-stream' : 'websocket',
    onOpen: handleConnectionOpen,
    onNewRequest: handleNewRequest,
    onRefresh: refresh
  });

  // 4. Explicit Replay State Machine (Diagnostics & Delta Telemetry)
  const replay = useReplayMachine();

  // ---------------------------------------------------------------- pan & zoom
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
  const [isPanning, setIsPanning] = useState(false);
  const panRef = useRef<{ sx: number; sy: number; ox: number; oy: number } | null>(null);

  // The canvas is sized to the laid-out graph so the edge SVG has real dimensions.
  const canvas = useMemo(() => {
    if (graphNodes.length === 0) return { width: 1000, height: 600, minX: 0, minY: 0 };
    const xs = graphNodes.map((n) => n.x);
    const ys = graphNodes.map((n) => n.y);
    return {
      minX: Math.min(...xs) - NODE_W / 2 - CANVAS_PAD,
      minY: Math.min(...ys) - NODE_H / 2 - CANVAS_PAD,
      width: Math.max(...xs) - Math.min(...xs) + NODE_W + CANVAS_PAD * 2,
      height: Math.max(...ys) - Math.min(...ys) + NODE_H + CANVAS_PAD * 2
    };
  }, [graphNodes]);

  const fitToView = useCallback(() => {
    const el = viewportRef.current;
    if (!el || graphNodes.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const scale = clamp(
      Math.min(rect.width / canvas.width, rect.height / canvas.height),
      MIN_ZOOM,
      1.1
    );
    setView({
      scale,
      x: (rect.width - canvas.width * scale) / 2,
      y: (rect.height - canvas.height * scale) / 2
    });
  }, [canvas, graphNodes.length]);

  // Re-centre when the shape of the graph changes, not when latencies tick over.
  const shapeKey = useMemo(
    () => graphNodes.map((n) => n.id).sort().join('|') + '::' + graphEdges.length,
    [graphNodes, graphEdges.length]
  );
  const lastShape = useRef('');
  useEffect(() => {
    if (shapeKey === lastShape.current || graphNodes.length === 0) return;
    lastShape.current = shapeKey;
    fitToView();
  }, [shapeKey, fitToView, graphNodes.length]);

  // Keep the graph centred when the window (or the console) changes the viewport.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => fitToView());
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitToView]);

  const zoomAt = useCallback((factor: number, px?: number, py?: number) => {
    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = px ?? rect.width / 2;
    const cy = py ?? rect.height / 2;
    setView((v) => {
      const next = clamp(v.scale * factor, MIN_ZOOM, MAX_ZOOM);
      const k = next / v.scale;
      return { scale: next, x: cx - k * (cx - v.x), y: cy - k * (cy - v.y) };
    });
  }, []);

  // Wheel must be a non-passive listener, otherwise the browser scrolls the page
  // instead of letting us zoom.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - rect.left, e.clientY - rect.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const startPan = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    panRef.current = { sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y };
    setIsPanning(true);

    const onMove = (ev: MouseEvent) => {
      const p = panRef.current;
      if (!p) return;
      setView((v) => ({ ...v, x: p.ox + (ev.clientX - p.sx), y: p.oy + (ev.clientY - p.sy) }));
    };
    const onUp = () => {
      panRef.current = null;
      setIsPanning(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [view.x, view.y]);

  // ---------------------------------------------------------- console resizing
  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDragging.current = true;
    dragStartY.current = e.clientY;
    dragStartHeight.current = terminalHeight;

    const onMouseMove = (ev: MouseEvent) => {
      if (!isDragging.current) return;
      const delta = dragStartY.current - ev.clientY;
      setTerminalHeight(Math.min(600, Math.max(120, dragStartHeight.current + delta)));
    };
    const onMouseUp = () => {
      isDragging.current = false;
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, [terminalHeight]);

  // ------------------------------------------------------------------ data in
  useEffect(() => {
    void refreshRequests();
  }, [refreshRequests]);



  // ------------------------------------------------------------------ filters
  // Methods come from what has actually been observed, not a fixed list.
  const observedMethods = useMemo(
    () => Array.from(new Set(requests.map((r) => r.method).filter(Boolean))).sort(),
    [requests]
  );

  const filteredRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return requests.filter((r) => {
      if (q) {
        const haystack = `${r.path || ''} ${r.method || ''} ${r.rootService || ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      if (statusFilter === 'error' && !r.hasError) return false;
      if (statusFilter === 'success' && (r.hasError || r.state === 'pending')) return false;
      if (slowerThanMs > 0 && (r.durationMs ?? 0) < slowerThanMs) return false;
      if (methodFilter.size > 0 && !methodFilter.has(r.method)) return false;
      return true;
    });
  }, [requests, searchQuery, statusFilter, slowerThanMs, methodFilter]);

  const activeFilterCount =
    (statusFilter !== 'all' ? 1 : 0) + (slowerThanMs > 0 ? 1 : 0) + (methodFilter.size > 0 ? 1 : 0);

  const clearFilters = () => {
    setStatusFilter('all');
    setSlowerThanMs(0);
    setMethodFilter(new Set());
    setSearchQuery('');
  };

  const toggleMethod = (method: string) =>
    setMethodFilter((prev) => {
      const next = new Set(prev);
      next.has(method) ? next.delete(method) : next.add(method);
      return next;
    });

  // ------------------------------------------------------------------ actions
  const handleSelectRequest = (traceId: string) => {
    const nextReq = traceId === selectedTraceId ? null : requests.find((r) => r.traceId === traceId) || null;
    inspection.selectTrace(nextReq);
    replay.selectTarget(nextReq);
  };

  const handleReplay = async () => {
    if (isLocalInspector || !selectedRequest || !replay.canReplay) return;
    setTerminalOpen(true);
    try {
      await replay.runReplay(selectedRequest);
    } catch {
      // Replay error details are preserved in replay state
    }
  };

  const handleCopyLog = () => {
    if (!replay.replayLog) return;
    navigator.clipboard.writeText(replay.replayLog);
    setCopiedLog(true);
    setTimeout(() => setCopiedLog(false), 2000);
  };

  const connectedNodes = useMemo(() => {
    if (!hoveredNodeId) return new Set<string>();
    const reachable = new Set<string>([hoveredNodeId]);
    const queue = [hoveredNodeId];
    while (queue.length > 0) {
      const current = queue.shift();
      graphEdges.forEach((edge) => {
        if (edge.source === current && !reachable.has(edge.target)) {
          reachable.add(edge.target);
          queue.push(edge.target);
        }
      });
    }
    return reachable;
  }, [hoveredNodeId, graphEdges]);

  // Geometry and per-edge state, computed once and shared by the two SVG layers:
  // lines are drawn beneath the node cards, labels above them.
  //
  // Labels used to sit at each edge's exact midpoint, which collided with node cards
  // on short edges and with each other wherever edges converged on the same node.
  // Each label now walks along its own curve looking for a spot that clears both.
  const renderableEdges = useMemo(() => {
    const overlaps = (a: Rect, b: Rect) =>
      a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

    // Card centres are translated by -50%, so the rect is centred on (x, y).
    const nodeRects: Rect[] = graphNodes.map((n) => ({
      x: n.x - canvas.minX - NODE_W / 2,
      y: n.y - canvas.minY - NODE_H / 2,
      w: NODE_W,
      h: NODE_H
    }));
    const placed: Rect[] = [];

    // Positions to try, in order of preference: the midpoint first, then further
    // along the curve either way, then lifted clear of it.
    const CURVE_POSITIONS = [0.5, 0.4, 0.6, 0.32, 0.68, 0.25, 0.75];
    const LIFTS = [0, -20, 20, -38, 38];

    return graphEdges.flatMap((edge) => {
      const s = graphNodes.find((n) => n.id === edge.source);
      const t = graphNodes.find((n) => n.id === edge.target);
      if (!s || !t) return [];

      const sx = s.x - canvas.minX;
      const sy = s.y - canvas.minY;
      const tx = t.x - canvas.minX;
      const ty = t.y - canvas.minY;
      const dx = Math.abs(tx - sx);

      // Control points of the drawn curve, so label positions land on the line itself.
      const c1x = sx + dx / 2, c1y = sy;
      const c2x = tx - dx / 2, c2y = ty;
      const pointAt = (u: number) => {
        const v = 1 - u;
        return {
          x: v * v * v * sx + 3 * v * v * u * c1x + 3 * v * u * u * c2x + u * u * u * tx,
          y: v * v * v * sy + 3 * v * v * u * c1y + 3 * v * u * u * c2y + u * u * u * ty
        };
      };

      const isHighlighted = selectedTraceId
        ? edge.inSelectedTrace
        : !!hoveredNodeId && connectedNodes.has(edge.source) && connectedNodes.has(edge.target);
      const isDimmed =
        (selectedTraceId && !edge.inSelectedTrace) ||
        (!selectedTraceId && !!hoveredNodeId && !isHighlighted);

      // What happened at the far end of this call decides the colour of the flow:
      // it failed, it was slow, or it was fine.
      const hopMs = edge.inSelectedTrace ? edge.traceDurationMs : undefined;
      const flowState: 'error' | 'slow' | 'ok' =
        edge.traceError
          ? 'error'
          : hopMs !== undefined && hopMs >= SLOW_HOP_MS
          ? 'slow'
          : 'ok';
      const showsHop = edge.inSelectedTrace && hopMs !== undefined;

      const label = showsHop
        ? `${hopMs}ms`
        : `${edge.avgDurationMs}ms avg${edge.errorCount > 0 ? ` · ${edge.errorCount} err` : ''}`;
      // Monospace at 11px runs about 6.3px per character.
      const chipW = label.length * 6.3 + 10;
      const chipH = 16;

      // Score every candidate and keep the best. A card collision costs more than a
      // label collision, because text over a card is what actually becomes unreadable.
      let best: Rect | null = null;
      let bestScore = Infinity;
      outer: for (const u of CURVE_POSITIONS) {
        const p = pointAt(u);
        for (const lift of LIFTS) {
          const rect: Rect = { x: p.x - chipW / 2, y: p.y - 21 + lift, w: chipW, h: chipH };
          let score = 0;
          for (const nr of nodeRects) if (overlaps(rect, nr)) score += 10;
          for (const pr of placed) if (overlaps(rect, pr)) score += 6;
          // Prefer staying near the middle of the edge when nothing collides.
          score += Math.abs(u - 0.5) * 2 + Math.abs(lift) * 0.02;
          if (score < bestScore) { bestScore = score; best = rect; }
          if (score < 1) break outer;
        }
      }
      const chip = best!;
      placed.push(chip);

      return [{
        edge,
        d: `M ${sx} ${sy} C ${c1x} ${c1y} ${c2x} ${c2y} ${tx} ${ty}`,
        chip,
        label,
        isDimmed,
        flowState,
        hopMs,
        showsHop
      }];
    });
  }, [graphEdges, graphNodes, canvas, selectedTraceId, hoveredNodeId, connectedNodes]);


  const selectedNode = graphNodes.find((n) => n.id === selectedNodeId) || null;

  const chip = (active: boolean) =>
    `px-2 py-1 rounded-md text-[11px] font-semibold transition-colors border ${
      active
        ? 'bg-earth-accent! text-white border-earth-accent!'
        : 'bg-white text-earth-muted border-earth-border hover:border-earth-accent/50'
    }`;

  return (
    <div
      className="flex h-screen w-screen bg-earth-base text-earth-text font-sans antialiased overflow-hidden selection:bg-earth-border"
      data-app="backendbhai"
      data-connection-status={connection.status}
      data-connection-attempts={connection.reconnectAttempts}
      data-connection-latency={connection.latencyMs ?? ''}
      data-inspection-mode={inspection.mode}
      data-active-trace-id={inspection.selectedTraceId ?? ''}
      data-selected-node-id={inspection.selectedNodeId ?? ''}
      data-topology-status={topologyStatus}
      data-replay-status={replay.status}
      data-replay-delta={replay.comparison?.durationDeltaMs ?? ''}
      data-replay-status-match={String(replay.comparison?.statusMatch ?? '')}
    >
      {/* ================= 1. SIDEPANE ================= */}
      <aside className="w-[300px] bg-white border-r border-earth-border flex flex-col shrink-0 z-20">
        <div className="px-6 py-6 flex items-center gap-3">
          <div className="w-8 h-8 bg-earth-accent rounded-full flex items-center justify-center shadow-sm">
            <Activity className="w-4 h-4 text-white" />
          </div>
          <span className="font-bold text-lg text-earth-text tracking-tight">BackendBhai</span>
          <div className="ml-auto flex items-center">
            {connection.isConnected ? (
              <span
                title={`Live telemetry stream active${connection.latencyMs !== null ? ` • ${connection.latencyMs}ms ping` : ''}`}
                className="flex items-center gap-1.5 text-xs text-earth-success font-medium select-none"
              >
                <span className="w-2 h-2 rounded-full bg-earth-success animate-pulse" />
                Live
              </span>
            ) : connection.isReconnecting ? (
              <button
                onClick={connection.reconnectNow}
                title={`Reconnecting (attempt #${connection.reconnectAttempts}). Click to retry now`}
                className="flex items-center gap-1 text-[11px] text-amber-600 hover:text-amber-700 font-medium cursor-pointer"
              >
                <RefreshCw className="w-3 h-3 animate-spin" />
                Retry
              </button>
            ) : (
              <button
                onClick={connection.reconnectNow}
                title="WebSocket disconnected. Click to reconnect"
                className="flex items-center gap-1 text-[11px] text-earth-muted hover:text-earth-accent font-medium cursor-pointer"
              >
                <span className="w-2 h-2 rounded-full bg-earth-muted" />
                Offline
              </button>
            )}
          </div>
        </div>

        <div className="px-5 mb-3">
          <div className="relative flex items-center w-full h-10 rounded-lg border border-earth-border bg-white overflow-hidden focus-within:border-earth-accent focus-within:ring-1 focus-within:ring-earth-accent transition-all">
            <Search className="w-4 h-4 text-earth-muted ml-3" />
            <input
              type="text"
              placeholder="Search traces..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full h-full px-3 text-sm text-earth-text placeholder:text-earth-muted bg-transparent outline-none"
            />
          </div>
        </div>

        {/* Filters — every combination is valid, they simply AND together. */}
        <div className="px-5 pb-3 space-y-2">
          <div className="flex items-center gap-1">
            {(['all', 'error', 'success'] as StatusFilter[]).map((s) => (
              <button
                key={s}
                onClick={() => setStatusFilter(s)}
                className={`flex-1 ${chip(statusFilter === s)}`}
              >
                {s === 'all' ? 'All' : s === 'error' ? 'Failed' : 'OK'}
              </button>
            ))}
          </div>

          <select
            value={slowerThanMs}
            onChange={(e) => setSlowerThanMs(Number(e.target.value))}
            className={`w-full ${chip(slowerThanMs > 0)} cursor-pointer outline-none`}
          >
            {SLOW_THRESHOLDS.map((t) => (
              <option key={t.value} value={t.value} className="text-earth-text bg-white">
                {t.value === 0 ? t.label : `Slower than ${t.label.replace('> ', '')}`}
              </option>
            ))}
          </select>

          {observedMethods.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {observedMethods.map((m) => (
                <button key={m} onClick={() => toggleMethod(m)} className={chip(methodFilter.has(m))}>
                  {m}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between text-[11px] text-earth-muted pt-0.5">
            <span>
              {filteredRequests.length} of {requests.length}
            </span>
            {(activeFilterCount > 0 || searchQuery) && (
              <button onClick={clearFilters} className="font-semibold hover:text-earth-accent underline">
                Clear filters
              </button>
            )}
          </div>
        </div>

        <hr className="border-earth-border mx-5 mb-2" />

        <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-1">
          {filteredRequests.length === 0 && (
            <div className="px-3 py-6 text-xs text-earth-muted leading-relaxed">
              {loadError ? (
                <>
                  <div className="font-semibold text-earth-error mb-1">Platform unreachable</div>
                  {loadError}
                </>
              ) : requests.length === 0 ? (
                <>
                  <div className="font-semibold text-earth-text mb-1">Waiting for telemetry</div>
                  Connect a product and send it traffic. Nothing is shown until real requests
                  arrive.
                </>
              ) : (
                <>
                  <div className="font-semibold text-earth-text mb-1">No matching requests</div>
                  {requests.length} captured, none match the current filters.
                </>
              )}
            </div>
          )}

          {filteredRequests.map((req) => {
            const isSelected = selectedTraceId === req.traceId;
            const isError = req.hasError;
            return (
              <div
                key={req.traceId}
                onClick={() => handleSelectRequest(req.traceId)}
                className={`flex items-center justify-between px-3 py-3 rounded-lg cursor-pointer transition-all duration-200 ${
                  isSelected ? 'bg-earth-accent text-white shadow-md' : 'text-earth-text hover:bg-earth-base'
                }`}
              >
                <div className="flex items-center gap-3 truncate">
                  <div
                    className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      isSelected
                        ? 'bg-white/20 text-white'
                        : isError
                        ? 'bg-earth-error/10 text-earth-error'
                        : 'bg-earth-success/10 text-earth-success'
                    }`}
                  >
                    {req.method}
                  </div>
                  <span className={`text-sm font-medium truncate ${isSelected ? 'text-white' : 'text-earth-text'}`}>
                    {req.path}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0 ml-2">
                  <span className={`font-mono text-[10px] ${isSelected ? 'text-white/70' : 'text-earth-muted'}`}>
                    {req.state === 'pending' ? 'Pending' : req.state === 'aborted' ? 'Aborted' : ms(req.durationMs)}
                  </span>
                  {isError && !isSelected && <AlertCircle className="w-3.5 h-3.5 text-earth-error" />}
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      {/* ================= 2. MAIN SECTION ================= */}
      <main className="flex-1 flex flex-col min-w-0 bg-earth-base">
        <div className="px-8 pt-7 pb-4 text-center shrink-0">
          <h2 className="text-2xl font-bold text-earth-text tracking-tight">System Topology Graph</h2>
          {inspection.isInspectingTrace && selectedRequest ? (
            <div className="mt-2 flex items-center justify-center gap-2">
              <div className="inline-flex items-center gap-2 px-3 py-1 bg-white rounded-full border border-earth-border shadow-xs text-xs">
                <span className="font-bold text-earth-accent font-mono">{selectedRequest.method}</span>
                <span className="font-mono text-earth-text truncate max-w-xs">{selectedRequest.path}</span>
                {selectedRequest.state && (
                  <span className="font-mono text-earth-muted">
                    {selectedRequest.state === 'pending' ? 'Pending' : selectedRequest.state === 'aborted'
                      ? 'Aborted' : selectedRequest.statusCode !== null ? `HTTP ${selectedRequest.statusCode}` : 'Completed'}
                  </span>
                )}
                <span className="text-earth-muted">•</span>
                {inspection.tracePathLoading ? (
                  <span className="flex items-center gap-1 text-earth-muted">
                    <RefreshCw className="w-3 h-3 animate-spin" /> Resolving execution hops...
                  </span>
                ) : (
                  <span className="text-earth-muted font-mono">
                    {inspection.tracePath && inspection.tracePath.length > 0
                      ? `${inspection.tracePath.length} hops mapped`
                      : 'trace path active'}
                  </span>
                )}
                <button
                  onClick={() => {
                    inspection.selectTrace(null);
                    replay.selectTarget(null);
                  }}
                  className="hover:text-earth-accent ml-1 text-earth-muted cursor-pointer"
                  title="Deselect trace"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <p className="text-earth-muted text-sm mt-1">
              Discovered from telemetry. Drag to pan, scroll to zoom, hover a node to trace pathways.
            </p>
          )}
          {selectedCalls && selectedCalls.length > 0 && (
            <ul aria-label="API calls" className="mt-3 mx-auto max-w-4xl max-h-32 overflow-auto text-xs font-mono text-left">
              {selectedCalls.map((call, index) => (
                <li key={index} className="flex items-baseline gap-2 px-2 py-1 border-b border-earth-border">
                  <span className="flex-1 break-all text-earth-text">
                    <strong>{call.source}</strong> {call.callerOperation}
                    <span className="text-earth-accent"> → </span>
                    <strong>{call.target}</strong> {call.operation}
                  </span>
                  <span className={call.status === 'error' ? 'text-earth-error' : 'text-earth-muted'}>
                    {call.statusCode ?? (call.status === 'error' ? 'Failed' : '')}
                  </span>
                  <span className="text-earth-muted">{ms(call.durationMs)}</span>
                </li>
              ))}
            </ul>
          )}
          {topologyStatus === 'refreshing' && (
            <p className="flex items-center justify-center gap-2 text-earth-muted text-xs mt-2">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Syncing live topology…
            </p>
          )}
          {loading && topologyStatus === 'loading' && (
            <p className="flex items-center justify-center gap-2 text-earth-muted text-xs mt-2">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Loading topology…
            </p>
          )}
          {error && (
            <p className="text-earth-error text-xs mt-2 flex items-center justify-center gap-2">
              {error}
              <button onClick={refresh} className="underline hover:no-underline font-semibold cursor-pointer">
                Try again
              </button>
            </p>
          )}
        </div>

        {/* Pan/zoom viewport */}
        <div
          ref={viewportRef}
          onMouseDown={startPan}
          className={`flex-1 relative overflow-hidden min-h-0 ${isPanning ? 'cursor-grabbing' : 'cursor-grab'}`}
        >
          {graphNodes.length === 0 && !loading && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="text-center max-w-md px-6">
                <div className="text-earth-text font-semibold mb-2">No services discovered yet</div>
                <p className="text-earth-muted text-sm">
                  {isLocalInspector
                    ? 'Send a request to your app to see its service on the graph.'
                    : "The graph is built from real telemetry. Point a product at this platform's OTLP endpoint and send it traffic, or run endpoint discovery to explore its API surface."}
                </p>
              </div>
            </div>
          )}

          <div
            style={{
              width: canvas.width,
              height: canvas.height,
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
              transformOrigin: '0 0',
              position: 'absolute',
              top: 0,
              left: 0
            }}
          >
            <svg className="absolute inset-0 w-full h-full pointer-events-none" style={{ zIndex: 0 }}>
              {renderableEdges.map(({ edge, d, isDimmed, flowState }) => (
                <g key={edge.id}>
                  <path
                    d={d}
                    fill="none"
                    // Neutral at rest. A dependency that has recorded errors is not a
                    // highlighted path, so its error count lives in the label instead of
                    // colouring the line, which otherwise reads as an active trace.
                    className={`transition-all duration-500 ${
                      isDimmed ? 'opacity-15 stroke-earth-muted' : 'stroke-earth-muted/45 stroke-[1.5px]'
                    }`}
                  />
                  {edge.inSelectedTrace && (
                    <path
                      d={d}
                      fill="none"
                      stroke={FLOW_STROKE[flowState]}
                      strokeWidth={flowState === 'ok' ? 3 : 4}
                      strokeLinecap="round"
                      strokeDasharray="50 100"
                      style={{ animation: 'flow 2s linear infinite' }}
                    />
                  )}
                </g>
              ))}
            </svg>

            {graphNodes.map((node) => {
              const inTrace = node.traceStatus !== undefined;
              const isHighlighted = selectedTraceId
                ? inTrace
                : !hoveredNodeId || connectedNodes.has(node.id);
              const isError = selectedTraceId ? node.traceStatus === 'error' : node.errorCount > 0;
              const Icon = node.icon;
              const isClickable = !selectedTraceId || inTrace;

              return (
                <div
                  key={node.id}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    if (!isClickable) return;
                    e.stopPropagation();
                    inspection.selectNode(node.id);
                  }}
                  onMouseEnter={() => !selectedTraceId && inspection.hoverNode(node.id)}
                  onMouseLeave={() => !selectedTraceId && inspection.hoverNode(null)}
                  className={`absolute w-48 p-4 rounded-2xl transition-all duration-500 ease-in-out z-10 ${
                    isClickable ? 'cursor-pointer' : 'cursor-default'
                  } ${!isHighlighted ? 'opacity-40 scale-95' : 'opacity-100 scale-100 hover:-translate-y-1.5'} ${
                    isError ? 'bg-white shadow-xl ring-1 ring-earth-error/30' : 'bg-white shadow-lg ring-1 ring-earth-border'
                  }`}
                  style={{
                    left: node.x - canvas.minX,
                    top: node.y - canvas.minY,
                    transform: 'translate(-50%, -50%)'
                  }}
                >
                  {isError && <div className="absolute -inset-1 bg-earth-error/5 rounded-3xl blur-md -z-10 animate-pulse" />}
                  <div className="text-[9px] font-bold text-earth-muted uppercase tracking-widest mb-1.5">
                    {node.kind || 'unclassified'}
                  </div>
                  <div className="font-semibold flex items-center gap-2 text-sm text-earth-text">
                    <Icon className={`w-4 h-4 ${isError ? 'text-earth-error' : 'text-earth-accent'}`} />
                    <span className="truncate">{node.label}</span>
                  </div>

                  {inTrace ? (
                    <div className="mt-2.5 space-y-0.5">
                      <div className={`text-xs font-mono font-bold ${isError ? 'text-earth-error' : 'text-earth-success'}`}>
                        {ms(node.traceSelfMs)} self
                      </div>
                      <div className="text-[10px] font-mono text-earth-muted">
                        {ms(node.traceTotalMs)} total
                      </div>
                    </div>
                  ) : (
                    <div className="mt-2.5 space-y-0.5">
                      {node.spanCount > 0 ? (
                        <>
                          <div className={`text-xs font-mono font-bold ${isError ? 'text-earth-error' : 'text-earth-success'}`}>
                            {node.avgDurationMs}ms avg
                          </div>
                          <div className="text-[10px] font-mono text-earth-muted">
                            p95 {node.p95DurationMs}ms · {node.spanCount} reqs
                          </div>
                        </>
                      ) : node.inboundCalls > 0 ? (
                        // Uninstrumented dependency: report what its callers measured
                        // rather than claiming it is idle.
                        <>
                          <div className={`text-xs font-mono font-bold ${node.inboundErrors > 0 ? 'text-earth-error' : 'text-earth-success'}`}>
                            {node.inboundAvgMs}ms avg
                          </div>
                          <div className="text-[10px] font-mono text-earth-muted">
                            {node.inboundCalls} calls in · as seen by callers
                          </div>
                        </>
                      ) : (
                        <div className="text-xs font-mono font-bold text-earth-muted">no traffic yet</div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Labels ride above the node cards on their own layer, with a halo in the
                page colour, so they stay readable wherever an edge runs under a card
                or two edges cross. */}
            <svg
              className="absolute inset-0 w-full h-full pointer-events-none"
              style={{ zIndex: 20 }}
            >
              {renderableEdges.map(({ edge, chip, isDimmed, showsHop, hopMs, flowState }) => (
                <g
                  key={edge.id}
                  className={`transition-opacity duration-300 ${isDimmed ? 'opacity-25' : 'opacity-100'}`}
                >
                {/* A solid chip, not just a stroke halo: where a label does end up over
                    a card, the card's own text must not show through it. */}
                <rect
                  x={chip.x}
                  y={chip.y}
                  width={chip.w}
                  height={chip.h}
                  rx={3}
                  className="fill-earth-base stroke-earth-border"
                  strokeWidth="1"
                />
                <text
                  x={chip.x + chip.w / 2}
                  y={chip.y + 12}
                  textAnchor="middle"
                  className="text-[11px] font-mono font-semibold"
                >
                  {showsHop ? (
                    // Inspecting one request: report that request's own hop time,
                    // coloured the same way the flow along the edge is.
                    <tspan
                      className={
                        flowState === 'error'
                          ? 'fill-earth-error'
                          : flowState === 'slow'
                          ? 'fill-earth-warning'
                          : 'fill-earth-success'
                      }
                    >
                      {hopMs}ms
                    </tspan>
                  ) : (
                    <>
                      <tspan className="fill-earth-text">{edge.avgDurationMs}ms avg</tspan>
                      {edge.errorCount > 0 && (
                        <tspan className="fill-earth-error"> · {edge.errorCount} err</tspan>
                      )}
                    </>
                  )}
                </text>
                </g>
              ))}
            </svg>


            {selectedNode && (
              <div
                className="absolute w-72 bg-white rounded-xl shadow-2xl ring-1 ring-earth-border overflow-hidden cursor-default z-50"
                style={{
                  left: selectedNode.x - canvas.minX + 120,
                  top: selectedNode.y - canvas.minY,
                  transform: 'translateY(-50%)'
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => e.stopPropagation()}
              >
                {(selectedTraceId ? selectedNode.traceStatus === 'error' : selectedNode.errorCount > 0) ? (
                  <>
                    <div className="p-3 border-b bg-earth-error/10 border-earth-error/20 flex justify-between items-start">
                      <h3 className="font-bold text-earth-error flex items-center gap-1.5 text-sm">
                        <AlertCircle className="w-4 h-4" /> Errors recorded
                      </h3>
                      <button onClick={() => inspection.deselectNode()} className="p-1 hover:bg-earth-error/10 rounded cursor-pointer">
                        <X className="w-3.5 h-3.5 text-earth-error" />
                      </button>
                    </div>
                    <div className="p-3 bg-earth-base text-xs font-mono text-earth-text space-y-1">
                      <div>service: {selectedNode.label}</div>
                      <div>kind: {selectedNode.kind || 'unclassified'}</div>
                      <div>errors: {selectedNode.errorCount}</div>
                      <div>self: {ms(selectedNode.traceSelfMs ?? null)}</div>
                      <div>total: {ms(selectedNode.traceTotalMs ?? null)}</div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="p-3 border-b bg-earth-success/10 border-earth-success/20 flex justify-between items-start">
                      <h3 className="font-bold text-earth-success flex items-center gap-1.5 text-sm">
                        <CheckCircle2 className="w-4 h-4" /> Clean execution
                      </h3>
                      <button onClick={() => inspection.deselectNode()} className="p-1 hover:bg-earth-success/10 rounded cursor-pointer">
                        <X className="w-3.5 h-3.5 text-earth-success" />
                      </button>
                    </div>
                    <div className="p-3 bg-earth-base text-xs font-mono text-earth-text space-y-1">
                      <div>service: {selectedNode.label}</div>
                      <div>kind: {selectedNode.kind || 'unclassified'}</div>
                      <div>{selectedNode.spanCount > 0 ? `requests: ${selectedNode.spanCount}` : `inbound calls: ${selectedNode.inboundCalls}`}</div>
                      <div>avg: {ms(selectedNode.avgDurationMs)} · p95: {ms(selectedNode.p95DurationMs)}</div>
                      {selectedNode.traceSelfMs !== undefined && (
                        <div>this trace: {ms(selectedNode.traceSelfMs)} self / {ms(selectedNode.traceTotalMs)} total</div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          {/* Zoom controls */}
          <div className="absolute bottom-4 right-4 flex flex-col gap-1 z-20">
            <button
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => zoomAt(1.2)}
              title="Zoom in"
              className="w-8 h-8 rounded-lg bg-white ring-1 ring-earth-border shadow flex items-center justify-center hover:bg-earth-base transition-colors"
            >
              <ZoomIn className="w-4 h-4 text-earth-text" />
            </button>
            <button
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => zoomAt(1 / 1.2)}
              title="Zoom out"
              className="w-8 h-8 rounded-lg bg-white ring-1 ring-earth-border shadow flex items-center justify-center hover:bg-earth-base transition-colors"
            >
              <ZoomOut className="w-4 h-4 text-earth-text" />
            </button>
            <button
              onMouseDown={(e) => e.stopPropagation()}
              onClick={fitToView}
              title="Fit to view"
              className="w-8 h-8 rounded-lg bg-white ring-1 ring-earth-border shadow flex items-center justify-center hover:bg-earth-base transition-colors"
            >
              <Maximize2 className="w-4 h-4 text-earth-text" />
            </button>
            <div className="mt-1 text-[10px] font-mono text-earth-muted text-center select-none">
              {Math.round(view.scale * 100)}%
            </div>
          </div>
        </div>

        {/* ================= 3. REPLAY CONSOLE ================= */}
        <div
          className="bg-white border-t border-earth-border shrink-0 flex flex-col shadow-[0_-10px_40px_rgba(92,64,51,0.03)] z-30"
          style={{ height: terminalOpen ? terminalHeight : 44 }}
        >
          {terminalOpen && (
            <div
              onMouseDown={handleDragStart}
              className="h-2 cursor-ns-resize flex items-center justify-center hover:bg-earth-accent/10 transition-colors shrink-0 group"
            >
              <div className="w-10 h-1 rounded-full bg-earth-border group-hover:bg-earth-accent transition-colors" />
            </div>
          )}

          <button
            onClick={() => setTerminalOpen((o) => !o)}
            className="px-6 py-2.5 border-b border-earth-border flex items-center justify-between shrink-0 bg-earth-base hover:bg-earth-border/30 transition-colors"
          >
            <div className="flex items-center gap-2.5 font-bold text-earth-accent text-sm">
              <TerminalSquare className="w-4 h-4" />
              <span>Replay Console</span>
              {!terminalOpen && selectedRequest && (
                <span className="font-mono text-[11px] font-normal text-earth-muted">
                  {selectedRequest.method} {selectedRequest.path}
                </span>
              )}
            </div>
            {terminalOpen ? (
              <PanelBottomClose className="w-4 h-4 text-earth-muted" />
            ) : (
              <PanelBottomOpen className="w-4 h-4 text-earth-muted" />
            )}
          </button>

          {terminalOpen && (
            <div className="flex-1 flex flex-col min-h-0 p-6 gap-4">
              <div className="flex items-center justify-between shrink-0">
                <div>
                  <div className="text-[10px] font-bold text-earth-muted uppercase tracking-widest mb-1.5">
                    Target Endpoint
                  </div>
                  <div className="font-mono text-sm px-3 py-2 rounded-lg border border-earth-border bg-earth-base text-earth-text">
                    {selectedRequest ? (
                      <>
                        <span className="font-bold text-earth-accent">{selectedRequest.method}</span>{' '}
                        <span>{selectedRequest.path}</span>
                      </>
                    ) : (
                      'No Target Selected'
                    )}
                  </div>
                  {replay.isExecuting && (
                    <div className="text-xs text-earth-accent font-sans flex items-center gap-1.5 mt-1.5 animate-pulse">
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      {replay.currentStepMessage || 'Executing diagnostics...'}
                    </div>
                  )}
                </div>
                <button
                  onClick={handleReplay}
                  disabled={isLocalInspector || !selectedRequest || !replay.canReplay}
                  title={isLocalInspector ? 'Replay is available for requests captured by the standalone platform' : undefined}
                  className="flex items-center gap-2 text-sm font-semibold text-earth-text hover:text-earth-accent disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <Play className="w-4 h-4" />
                  {replay.isExecuting ? 'Executing…' : 'Run Diagnostics'}
                </button>
              </div>

              {/* Explicit Replay Comparison Telemetry Bar */}
              {replay.comparison && (
                <div className="flex flex-wrap items-center gap-2 px-3 py-2 bg-earth-base rounded-lg border border-earth-border text-xs">
                  {replay.comparison.durationDeltaMs !== null && (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono font-bold ${
                        replay.comparison.durationDeltaMs > 0
                          ? 'bg-amber-100 text-amber-900 border border-amber-300'
                          : 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                      }`}
                    >
                      Delta: {replay.comparison.durationDeltaMs >= 0 ? '+' : ''}
                      {replay.comparison.durationDeltaMs}ms
                      {replay.comparison.durationPercentageDelta !== null &&
                        ` (${replay.comparison.durationDeltaMs >= 0 ? '+' : ''}${replay.comparison.durationPercentageDelta}%)`}
                    </span>
                  )}

                  {replay.comparison.statusMatch !== null && (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono font-bold ${
                        replay.comparison.statusMatch
                          ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                          : 'bg-rose-100 text-rose-900 border border-rose-300'
                      }`}
                    >
                      Status: {replay.comparison.originalStatusCode ?? '—'} → {replay.comparison.replayStatusCode ?? '—'}{' '}
                      {replay.comparison.statusMatch ? '(match)' : '(diverged)'}
                    </span>
                  )}

                  {replay.comparison.bodyMatch !== null && (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono font-medium ${
                        replay.comparison.bodyMatch
                          ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                          : 'bg-amber-100 text-amber-900 border border-amber-300'
                      }`}
                    >
                      {replay.comparison.bodyMatch ? 'Body Matched' : 'Body Diverged'}
                    </span>
                  )}

                  <button
                    onClick={handleCopyLog}
                    className="ml-auto inline-flex items-center gap-1 text-xs text-earth-muted hover:text-earth-text font-medium cursor-pointer"
                  >
                    {copiedLog ? <Check className="w-3.5 h-3.5 text-earth-success" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedLog ? 'Copied' : 'Copy Diagnostics'}
                  </button>
                </div>
              )}

              <div className="flex-1 min-h-0 rounded-lg bg-earth-terminal text-white/90 p-4 font-mono text-xs overflow-auto whitespace-pre-wrap">
                {replay.replayLog || <span className="text-earth-muted italic">Waiting for execution command...</span>}
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
