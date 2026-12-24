import type { Store } from './store.js';

const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS staff(
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    username VARCHAR(80) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    password VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    role VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    session_version BIGINT NOT NULL DEFAULT 0,
    UNIQUE KEY uq_staff_username(username)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS activities(
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    code VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(80) NOT NULL,
    theme VARCHAR(160) NOT NULL,
    rehearsal TINYINT NOT NULL,
    join_open TINYINT NOT NULL DEFAULT 1,
    active TINYINT NOT NULL DEFAULT 1,
    ended TINYINT NOT NULL DEFAULT 0,
    revision BIGINT NOT NULL DEFAULT 0,
    current_match CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    config LONGTEXT NOT NULL,
    screen_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    host_session_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    host_page_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    host_owner VARCHAR(80) NULL,
    host_expires BIGINT NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL,
    UNIQUE KEY uq_activities_code(code),
    KEY idx_activities_created(created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS participants(
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    employee_no VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    employee_name VARCHAR(60) NOT NULL DEFAULT '',
    nickname VARCHAR(16) NOT NULL,
    avatar TINYINT NOT NULL DEFAULT 0,
    short_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    issued TINYINT NOT NULL DEFAULT 0,
    version BIGINT NOT NULL DEFAULT 0,
    admitted_at BIGINT NULL,
    ready TINYINT NOT NULL DEFAULT 0,
    input_mode VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'click',
    rtt DOUBLE NOT NULL DEFAULT 0,
    ready_at BIGINT NOT NULL DEFAULT 0,
    prize_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    prize_match_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    prize_tier INT NULL,
    prize_claimed_at BIGINT NULL,
    UNIQUE KEY uq_participants_employee(activity_id,employee_no),
    UNIQUE KEY uq_participants_short(activity_id,short_id),
    UNIQUE KEY uq_participants_prize(prize_id),
    KEY idx_participants_activity(activity_id),
    KEY idx_participants_ready(activity_id,ready),
    KEY idx_participants_prize_tier(activity_id,prize_tier)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS matches(
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    slot INT NULL,
    practice TINYINT NOT NULL,
    status VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'ready',
    roster LONGTEXT NULL,
    config LONGTEXT NOT NULL,
    result LONGTEXT NULL,
    deck LONGTEXT NULL,
    selections LONGTEXT NULL,
    created_at BIGINT NOT NULL,
    KEY idx_matches_activity(activity_id,created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS rounds(
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    match_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    ordinal INT NOT NULL,
    status VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'ready',
    payload LONGTEXT NOT NULL,
    opened_at BIGINT NULL,
    deadline BIGINT NULL,
    UNIQUE KEY uq_rounds_match_ordinal(match_id,ordinal),
    KEY idx_rounds_deadline(status,deadline),
    KEY idx_rounds_countdown(status,opened_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS submissions(
    round_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    participant_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    item_index INT NOT NULL DEFAULT 0,
    choice INT NULL,
    answer VARCHAR(80) NULL,
    normalized VARCHAR(80) NULL,
    relative_ms BIGINT NULL,
    seq BIGINT NOT NULL,
    received_at BIGINT NOT NULL,
    PRIMARY KEY(round_id,participant_id,kind,item_index),
    KEY idx_submissions_round_kind(round_id,kind),
    KEY idx_submissions_participant(participant_id,round_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS quiz_images(
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    mime VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    bytes LONGBLOB NOT NULL,
    created_at BIGINT NOT NULL,
    KEY idx_quiz_images_activity(activity_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS operations(
    scope VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    request_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    response LONGTEXT NOT NULL,
    PRIMARY KEY(scope,request_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS audit(
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    actor VARCHAR(100) NOT NULL,
    action VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    detail LONGTEXT NOT NULL,
    created_at BIGINT NOT NULL,
    KEY idx_audit_activity(activity_id,id),
    KEY idx_audit_created(created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
];

const legacyTables = [
  'host_locks', 'prizes', 'shake_actions', 'text_answers', 'answers', 'readiness',
  'card_decks', 'screen_sessions', 'player_sessions', 'staff_sessions',
  'quiz_images', 'audit', 'rounds', 'matches', 'participants', 'activities', 'staff',
];

export const latestSchemaVersion = 2;

export async function runMigrations(store: Store) {
  await store.run(`CREATE TABLE IF NOT EXISTS migrations(
    version INT PRIMARY KEY,
    applied_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`);
  const applied = await store.get<{ version: number | null }>('SELECT MAX(version) AS version FROM migrations');
  const current = Number(applied?.version ?? 0);
  if (current >= latestSchemaVersion) return current;
  if (current === 1) {
    let rows = 0;
    for (const table of legacyTables) {
      const exists = await store.get(`SELECT COUNT(*) AS n FROM information_schema.tables
        WHERE table_schema=DATABASE() AND table_name=?`, table);
      if (!Number(exists?.n)) continue;
      rows += Number((await store.get(`SELECT COUNT(*) AS n FROM \`${table}\``)).n);
    }
    if (rows > 0) throw new Error('检测到旧版 v1 结构中有数据；本次精简只支持首次部署的空库，请清空后重新迁移');
    for (const table of legacyTables) await store.run(`DROP TABLE IF EXISTS \`${table}\``);
  }
  for (const statement of schemaStatements) await store.run(statement);
  await store.run(`INSERT INTO migrations(version,applied_at) VALUES(?,?)
    ON DUPLICATE KEY UPDATE version=VALUES(version)`, latestSchemaVersion, Date.now());
  return latestSchemaVersion;
}

export async function assertMigrated(store: Store) {
  const row = await store.get<{ version: number | null }>('SELECT MAX(version) AS version FROM migrations');
  const current = Number(row?.version ?? 0);
  if (current < latestSchemaVersion) {
    throw new Error(`数据库结构版本为 ${current}，需要 ${latestSchemaVersion}；请先运行 npm run migrate`);
  }
}
