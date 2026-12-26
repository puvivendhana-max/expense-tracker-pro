// One small data layer for two databases:
//   - SQLite file  -> used locally (no setup needed)
//   - PostgreSQL   -> used when DATABASE_URL is set (this is what the deployed app uses)
// Queries are written once with "?" placeholders and work on both.

const usePg = Boolean(process.env.DATABASE_URL);
let query, exec;

if (usePg) {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5, connectionTimeoutMillis: 15000 });
  // Free databases sleep and drop idle connections; log it instead of crashing the server
  pool.on("error", (err) => console.error("Database connection dropped:", err.message));
  query = async (sql, params = []) => {
    let i = 0;
    const text = sql.replace(/\?/g, () => `$${++i}`);
    return (await pool.query(text, params)).rows;
  };
  exec = (sql) => pool.query(sql); // several statements at once
} else {
  const Database = require("better-sqlite3");
  const path = require("path");
  const sqlite = new Database(process.env.DB_PATH || path.join(__dirname, "expenses.db"));
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  query = async (sql, params = []) => {
    const stmt = sqlite.prepare(sql);
    return stmt.reader ? stmt.all(...params) : (stmt.run(...params), []);
  };
  exec = async (sql) => sqlite.exec(sql); // several statements at once
}

const ID = usePg ? "SERIAL PRIMARY KEY" : "INTEGER PRIMARY KEY AUTOINCREMENT";

const schema = `
CREATE TABLE IF NOT EXISTS users (
  id            ${ID},
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS categories (
  id   ${ID},
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS expenses (
  id           ${ID},
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  category_id  INTEGER NOT NULL REFERENCES categories(id),
  spent_on     TEXT    NOT NULL CHECK (length(spent_on) = 10),
  note         TEXT    CHECK (note IS NULL OR length(note) <= 200),
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_expenses_user_date ON expenses(user_id, spent_on);
`;

const ready = (async () => {
  await exec(schema);
  for (const name of ["Food", "Travel", "Bills", "Shopping", "Health", "Education", "Other"]) {
    await query("INSERT INTO categories (name) VALUES (?) ON CONFLICT (name) DO NOTHING", [name]);
  }
})();

module.exports = { query, ready, usePg };
