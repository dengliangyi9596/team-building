import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class Store {
  readonly db: Database.Database;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 5000');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS staff(
        id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin','host'))
      );
      CREATE TABLE IF NOT EXISTS staff_sessions(
        hash TEXT PRIMARY KEY, staff_id TEXT NOT NULL REFERENCES staff(id), expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS activities(
        id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, theme TEXT NOT NULL,
        rehearsal INTEGER NOT NULL, join_open INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1,
        ended INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0, current_match TEXT,
        config TEXT NOT NULL, screen_hash TEXT, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS participants(
        id TEXT PRIMARY KEY, activity_id TEXT NOT NULL REFERENCES activities(id),
        employee_no TEXT NOT NULL, employee_name TEXT NOT NULL DEFAULT '',
        nickname TEXT NOT NULL, avatar INTEGER NOT NULL DEFAULT 0, short_id TEXT NOT NULL,
        issued INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 0,
        admitted_at INTEGER, UNIQUE(activity_id,employee_no), UNIQUE(activity_id,short_id)
      );
      CREATE TABLE IF NOT EXISTS player_sessions(
        hash TEXT PRIMARY KEY, participant_id TEXT NOT NULL REFERENCES participants(id),
        version INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS screen_sessions(
        hash TEXT PRIMARY KEY, activity_id TEXT NOT NULL REFERENCES activities(id), expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS matches(
        id TEXT PRIMARY KEY, activity_id TEXT NOT NULL REFERENCES activities(id),
        kind TEXT NOT NULL, slot INTEGER, practice INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'ready',
        roster TEXT, config TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rounds(
        id TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id), ordinal INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'ready', payload TEXT NOT NULL, opened_at INTEGER, deadline INTEGER,
        UNIQUE(match_id,ordinal)
      );
      CREATE TABLE IF NOT EXISTS card_decks(
        match_id TEXT PRIMARY KEY REFERENCES matches(id), deck TEXT NOT NULL,
        selections TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE IF NOT EXISTS readiness(
        activity_id TEXT NOT NULL REFERENCES activities(id), participant_id TEXT NOT NULL REFERENCES participants(id),
        ready INTEGER NOT NULL, mode TEXT NOT NULL, rtt REAL NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY(activity_id,participant_id)
      );
      CREATE TABLE IF NOT EXISTS counters(name TEXT PRIMARY KEY,value INTEGER NOT NULL);
      INSERT OR IGNORE INTO counters VALUES('receive_seq',0);
      CREATE TABLE IF NOT EXISTS answers(
        round_id TEXT NOT NULL REFERENCES rounds(id), participant_id TEXT NOT NULL REFERENCES participants(id),
        choice INTEGER NOT NULL, received_at INTEGER NOT NULL, seq INTEGER NOT NULL,
        PRIMARY KEY(round_id,participant_id)
      );
      CREATE TABLE IF NOT EXISTS text_answers(
        round_id TEXT NOT NULL REFERENCES rounds(id), participant_id TEXT NOT NULL REFERENCES participants(id),
        answer TEXT NOT NULL, normalized TEXT NOT NULL, received_at INTEGER NOT NULL, seq INTEGER NOT NULL,
        PRIMARY KEY(round_id,participant_id)
      );
      CREATE TABLE IF NOT EXISTS quiz_images(
        id TEXT PRIMARY KEY, activity_id TEXT NOT NULL REFERENCES activities(id),
        mime TEXT NOT NULL, bytes BLOB NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS shake_actions(
        round_id TEXT NOT NULL REFERENCES rounds(id), participant_id TEXT NOT NULL REFERENCES participants(id),
        action_index INTEGER NOT NULL, relative_ms INTEGER NOT NULL, seq INTEGER NOT NULL, received_at INTEGER NOT NULL,
        PRIMARY KEY(round_id,participant_id,action_index)
      );
      CREATE TABLE IF NOT EXISTS operations(
        scope TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(scope,request_id)
      );
      CREATE TABLE IF NOT EXISTS prizes(
        id TEXT PRIMARY KEY, activity_id TEXT NOT NULL REFERENCES activities(id),
        participant_id TEXT NOT NULL REFERENCES participants(id), match_id TEXT REFERENCES matches(id),
        tier INTEGER NOT NULL CHECK(tier BETWEEN 1 AND 4), claimed_at INTEGER,
        UNIQUE(activity_id,participant_id)
      );
      CREATE TABLE IF NOT EXISTS audit(
        id INTEGER PRIMARY KEY AUTOINCREMENT, activity_id TEXT, actor TEXT NOT NULL,
        action TEXT NOT NULL, detail TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS host_locks(
        activity_id TEXT PRIMARY KEY REFERENCES activities(id), session_hash TEXT NOT NULL,
        page_id TEXT NOT NULL, owner TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_participants_activity ON participants(activity_id);
      CREATE INDEX IF NOT EXISTS idx_matches_activity ON matches(activity_id);
      CREATE INDEX IF NOT EXISTS idx_shakes_round ON shake_actions(round_id,participant_id);
      INSERT OR IGNORE INTO migrations VALUES(1, CAST(strftime('%s','now') AS INTEGER)*1000);
      INSERT OR IGNORE INTO migrations VALUES(2, CAST(strftime('%s','now') AS INTEGER)*1000);
    `);
  }
  get<T = any>(sql: string, ...args: any[]): T | undefined { return this.db.prepare(sql).get(...args) as T | undefined; }
  all<T = any>(sql: string, ...args: any[]): T[] { return this.db.prepare(sql).all(...args) as T[]; }
  run(sql: string, ...args: any[]) { return this.db.prepare(sql).run(...args); }
  transaction<T>(fn: () => T): T { return this.db.transaction(fn).immediate(); }
  sequence(): number {
    return this.get<{ value: number }>("UPDATE counters SET value=value+1 WHERE name='receive_seq' RETURNING value")!.value;
  }
  close() { this.db.close(); }
}
