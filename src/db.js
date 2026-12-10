'use strict';
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  max: 10,
});

pool.on('error', err => console.error('Postgres-Verbindungsfehler:', err.message));

const query = (text, params) => pool.query(text, params);

// Wendet alle noch nicht ausgeführten Dateien aus db/migrations in Reihenfolge an.
// Ein Advisory-Lock verhindert, dass mehrere Server-Instanzen gleichzeitig migrieren.
async function migrate({ log = console.log } = {}) {
  const dir = path.join(config.root, 'db', 'migrations');
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(7240917)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = fs.readFileSync(path.join(dir, f), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await client.query('COMMIT');
        log(`Migration angewendet: ${f}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${f} fehlgeschlagen: ${e.message}`);
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(7240917)').catch(() => {});
    client.release();
  }
}

module.exports = { pool, query, migrate };
