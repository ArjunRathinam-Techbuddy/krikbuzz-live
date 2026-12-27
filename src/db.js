const { Pool } = require('pg');
const config = require('./config');

const local = /@(localhost|127\.0\.0\.1)/.test(config.databaseUrl);
const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 10,
  // Hosted Postgres needs TLS. Supabase's pooler uses its own CA, so chain
  // verification is relaxed here (see ARCHITECTURE.md, trade-offs).
  ssl: local ? false : { rejectUnauthorized: false },
});
pool.on('error', (err) => console.error('postgres pool error:', err.message));

const schema = `
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin'))
);
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL REFERENCES matches(id),
  seq INTEGER NOT NULL,
  game_no INTEGER NOT NULL,
  innings INTEGER NOT NULL,
  over_no INTEGER NOT NULL,
  data JSONB NOT NULL,
  state JSONB NOT NULL,
  commentary TEXT,
  commentary_source TEXT,
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_over ON balls (match_id, game_no, innings, over_no);
CREATE TABLE IF NOT EXISTS predictions (
  user_id INTEGER NOT NULL REFERENCES users(id),
  match_id TEXT NOT NULL REFERENCES matches(id),
  game_no INTEGER NOT NULL,
  innings INTEGER NOT NULL,
  over_no INTEGER NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  points INTEGER,
  PRIMARY KEY (user_id, match_id, game_no, innings, over_no)
);
CREATE TABLE IF NOT EXISTS chat (
  id SERIAL PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS summaries (
  match_id TEXT NOT NULL REFERENCES matches(id),
  game_no INTEGER NOT NULL,
  innings INTEGER NOT NULL,
  data JSONB NOT NULL,
  PRIMARY KEY (match_id, game_no, innings)
);
-- Supabase exposes public tables through its own REST API. Row level security
-- with no policies blocks that route; the app connects as the table owner.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE balls ENABLE ROW LEVEL SECURITY;
ALTER TABLE predictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat ENABLE ROW LEVEL SECURITY;
ALTER TABLE summaries ENABLE ROW LEVEL SECURITY;
`;

// Runs fn inside a transaction that holds a per-match lock. Ball creation and
// prediction writes both use it, so a prediction can never slip in after an
// over has started, and two servers can never create the same sequence number.
async function withMatchLock(matchId, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [matchId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(1)');
    await client.query(schema);
    await client.query(
      `INSERT INTO matches (id, title) VALUES ('demo', 'Chennai Chargers vs Mumbai Mariners')
       ON CONFLICT (id) DO NOTHING`
    );
    await client.query('COMMIT');
  } finally {
    client.release();
  }
}

module.exports = { pool, query: (...args) => pool.query(...args), withMatchLock, migrate };
