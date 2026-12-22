// Database access + schema for Uno Dos Tres.
// Uses Neon's serverless driver (works in Vercel Functions).
import { neon } from "@neondatabase/serverless";

let _sql;
export function db() {
  if (!_sql) {
    const url =
      process.env.DATABASE_URL ||
      process.env.POSTGRES_URL ||
      process.env.POSTGRES_PRISMA_URL;
    if (!url) {
      const e = new Error(
        "No database connection string found. Add a Neon (Postgres) store to this project in the Vercel dashboard."
      );
      e.code = "NO_DB";
      throw e;
    }
    _sql = neon(url);
  }
  return _sql;
}

let _schema;
export function ensureSchema() {
  if (_schema) return _schema;
  const sql = db();
  _schema = (async () => {
    await sql`CREATE TABLE IF NOT EXISTS users (
      email text PRIMARY KEY,
      password_hash text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )`;
    await sql`CREATE TABLE IF NOT EXISTS groups (
      id text PRIMARY KEY,
      owner_email text NOT NULL,
      data jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`;
  })().catch((err) => {
    // A cold-start hiccup shouldn't break this instance for good: try again on the next request.
    _schema = null;
    throw err;
  });
  return _schema;
}
