import pg from 'pg';
import dotenv from 'dotenv';
dotenv.config();

let dbAvailable = process.env.NO_DB !== '1';
export const isStandalone = process.env.NO_DB === '1';
export const isDbAvailable = () => dbAvailable;
export const setDbAvailable = (val: boolean) => {
  dbAvailable = val;
};

const { Pool } = pg;

export const pool = isStandalone ? ({} as pg.Pool) : new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://app:secret@localhost:5433/devtools',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 3000
});

// pg emits background errors when an idle connection is lost.
if (!isStandalone) {
  pool.on('error', err => console.error('Idle telemetry database connection lost:', err.message));
}

export const testConnection = async (): Promise<boolean> => {
  if (process.env.NO_DB === '1') {
    dbAvailable = false;
    return false;
  }
  try {
    await pool.query('SELECT 1');
    dbAvailable = true;
    return true;
  } catch (e) {
    dbAvailable = false;
    return false;
  }
};

// Callers must fail loudly when telemetry storage is down. Returning fabricated
// fixtures here is what made seeded demo data indistinguishable from real traces.
export class DatabaseUnavailableError extends Error {
  code = 'DB_UNAVAILABLE';
  constructor() {
    super('Telemetry database unavailable');
  }
}

export function isDatabaseUnavailableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const { code } = err as Error & { code?: string };
  return code === 'DB_UNAVAILABLE' || code?.startsWith('08') === true ||
    ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', '57P01', '57P02', '57P03'].includes(code ?? '') ||
    /timeout exceeded when trying to connect|connection terminated/i.test(err.message);
}

export function requireDb(): void {
  if (!dbAvailable) throw new DatabaseUnavailableError();
}
