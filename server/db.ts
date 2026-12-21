import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDatabase(path = process.env.DATABASE_PATH || "server/data/flakewatch.sqlite") {
  const file = resolve(path);
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL);");
  const sql = readFileSync(resolve("server/migrations/001_initial.sql"), "utf8");
  const applied = db.prepare("SELECT name FROM schema_migrations WHERE name = ?").get("001_initial.sql");
  if (!applied) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)").run("001_initial.sql", new Date().toISOString());
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return db;
}

export const databasePath = resolve(process.env.DATABASE_PATH || "server/data/flakewatch.sqlite");
