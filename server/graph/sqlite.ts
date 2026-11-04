import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../config.js";

/**
 * One SQLite file for the agent's state: LangGraph checkpoints (each chat turn, step by step) and
 * the long-term memory store. Node's built-in SQLite needs no native build, so `npm install` stays
 * a plain install on any machine. WAL keeps reads fast while a turn is writing.
 */
let db: DatabaseSync | undefined;

export function sqlite(): DatabaseSync {
  if (db) return db;
  db = new DatabaseSync(path.join(config.dataDir, "orbit.sqlite"));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
  return db;
}

/** Run several statements as one transaction. */
export function transaction<T>(fn: () => T): T {
  const d = sqlite();
  d.exec("BEGIN");
  try {
    const out = fn();
    d.exec("COMMIT");
    return out;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}

/** Close the connection (on shutdown, and so tests can remove their temp folder). */
export function closeSqlite() {
  db?.close();
  db = undefined;
}
