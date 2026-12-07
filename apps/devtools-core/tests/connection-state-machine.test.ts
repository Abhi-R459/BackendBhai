import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  pool,
  isDbAvailable,
  setDbAvailable,
  testConnection,
  requireDb,
  DatabaseUnavailableError,
} from '../src/db/connection.js';

describe('Database Connection State Machine (devtools-core)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setDbAvailable(true);
  });

  it('starts in available state when configured', () => {
    expect(isDbAvailable()).toBe(true);
    expect(() => requireDb()).not.toThrow();
  });

  it('transitions to unavailable when pool.query fails during testConnection', async () => {
    vi.spyOn(pool, 'query').mockRejectedValueOnce(new Error('Connection refused: 5433'));

    const connected = await testConnection();
    expect(connected).toBe(false);
    expect(isDbAvailable()).toBe(false);
    expect(() => requireDb()).toThrow(DatabaseUnavailableError);
  });

  it('self-heals and transitions back to available when connection recovers', async () => {
    // 1. Initially failed
    vi.spyOn(pool, 'query').mockRejectedValueOnce(new Error('Postgres starting up'));
    await testConnection();
    expect(isDbAvailable()).toBe(false);

    // 2. Postgres becomes ready -> testConnection recovers
    vi.spyOn(pool, 'query').mockResolvedValueOnce({ rows: [{ '?column?': 1 }] } as any);
    const recovered = await testConnection();
    expect(recovered).toBe(true);
    expect(isDbAvailable()).toBe(true);
    expect(() => requireDb()).not.toThrow();
  });

  it('allows explicit programmatic state transitions via setDbAvailable', () => {
    setDbAvailable(false);
    expect(isDbAvailable()).toBe(false);
    expect(() => requireDb()).toThrow(DatabaseUnavailableError);

    setDbAvailable(true);
    expect(isDbAvailable()).toBe(true);
    expect(() => requireDb()).not.toThrow();
  });
});
