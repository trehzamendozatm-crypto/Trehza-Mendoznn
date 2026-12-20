const { Pool } = require('pg');

const url = process.env.DATABASE_URL;
const pool = new Pool({
  connectionString: url,
  ssl: url && !/localhost|127\.0\.0\.1/.test(url) ? { rejectUnauthorized: false } : false,
});

const q = (text, params) => pool.query(text, params);

async function init() {
  await q(`
    CREATE TABLE IF NOT EXISTS users (
      tg_id        BIGINT PRIMARY KEY,
      first_name   TEXT,
      username     TEXT UNIQUE,
      display_name TEXT,
      bio          TEXT DEFAULT '',
      template     TEXT DEFAULT 'classic',
      verified     BOOLEAN DEFAULT FALSE,
      coins        INT DEFAULT 0,
      created_at   TIMESTAMPTZ DEFAULT NOW()
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS coins INT DEFAULT 0;
    CREATE TABLE IF NOT EXISTS links (
      id     SERIAL PRIMARY KEY,
      tg_id  BIGINT REFERENCES users(tg_id) ON DELETE CASCADE,
      title  TEXT NOT NULL,
      url    TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS purchases (
      tg_id      BIGINT REFERENCES users(tg_id) ON DELETE CASCADE,
      template   TEXT NOT NULL,
      price      INT DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT NOW(),
      PRIMARY KEY (tg_id, template)
    );
    CREATE TABLE IF NOT EXISTS login_codes (
      tg_id      BIGINT PRIMARY KEY,
      code       TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts   INT DEFAULT 0
    );
  `);
}

module.exports = { q, init };
