export interface RequestObservation {
  id: string;
  service: string;
  method: string;
  path: string;
  startedAt: number;
  state: 'pending' | 'completed' | 'aborted';
  statusCode: number | null;
  durationMs: number | null;
}

