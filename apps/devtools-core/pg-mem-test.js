import { newDb } from 'pg-mem';
import fs from 'fs';

async function test() {
  const db = newDb();
  const sql1 = fs.readFileSync('src/db/migrations/001_initial.sql', 'utf8')
    .replace(/CREATE EXTENSION.*?;/gi, '')
    .replace(/CREATE INDEX.*?idx_traces_search.*?;/gi, '');
  const sql2 = fs.readFileSync('src/db/migrations/002_service_kind.sql', 'utf8').replace(/CREATE EXTENSION.*?;/gi, '');
  const sql3 = fs.readFileSync('src/db/migrations/003_discovered_endpoints.sql', 'utf8').replace(/CREATE EXTENSION.*?;/gi, '');
  db.public.none(sql1);
  db.public.none(sql2);
  db.public.none(sql3);
  
  const pg = db.adapters.createPg();
  const pool = new pg.Pool();
  
  const query = `
      INSERT INTO traces (
        id, name, root_service, start_time, end_time, status, method, path, status_code,
        request_headers, request_body, response_headers, response_body, response_size, services, metadata
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
      ON CONFLICT (id) DO UPDATE SET
        name             = CASE WHEN $17 THEN EXCLUDED.name             ELSE traces.name             END,
        root_service     = CASE WHEN $17 THEN EXCLUDED.root_service     ELSE traces.root_service     END,
        method           = CASE WHEN $17 THEN EXCLUDED.method           ELSE traces.method           END,
        path             = CASE WHEN $17 THEN EXCLUDED.path             ELSE traces.path             END,
        status_code      = CASE WHEN $17 THEN EXCLUDED.status_code      ELSE traces.status_code      END,
        request_headers  = CASE WHEN $17 THEN EXCLUDED.request_headers  ELSE traces.request_headers  END,
        request_body     = CASE WHEN $17 THEN EXCLUDED.request_body     ELSE traces.request_body     END,
        response_headers = CASE WHEN $17 THEN EXCLUDED.response_headers ELSE traces.response_headers END,
        response_body    = CASE WHEN $17 THEN EXCLUDED.response_body    ELSE traces.response_body    END,
        start_time = LEAST(traces.start_time, EXCLUDED.start_time),
        end_time   = GREATEST(traces.end_time, EXCLUDED.end_time),
        status     = CASE WHEN EXCLUDED.status = 'error' OR traces.status = 'error' THEN 'error' ELSE traces.status END,
        services   = ARRAY(SELECT DISTINCT unnest(traces.services || EXCLUDED.services))
  `;
  try {
    await pool.query(query, [
      'id1', 'name1', 'root1', 0, 10, 'ok', 'GET', '/api', 200, 
      '{}', '{}', '{}', '{}', 0, ['service1'], '{}', true
    ]);
    console.log('SUCCESS');
  } catch (err) {
    console.error('FAIL', err);
  }
}

test();
