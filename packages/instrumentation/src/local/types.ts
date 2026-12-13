export interface RequestObservation {
  id: string;
  /** Set only on outbound observations. */
  parentId?: string;
  /** Matches the two ends of a loopback HTTP exchange within this session. */
  exchange?: string;
  port?: number;
  service: string;
  method: string;
  path: string;
  startedAt: number;
  state: 'pending' | 'completed' | 'aborted';
  statusCode: number | null;
  durationMs: number | null;
}

export interface RecordedRequest extends RequestObservation {
  calls: RequestObservation[];
}

