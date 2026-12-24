import type { Store } from './store.js';

const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS staff(
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    username VARCHAR(80) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    password VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    role VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    UNIQUE KEY uq_staff_username(username)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS staff_sessions(
    hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    staff_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    expires BIGINT NOT NULL,
    KEY idx_staff_sessions_staff(staff_id),
    KEY idx_staff_sessions_expires(expires)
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
    UNIQUE KEY uq_participants_employee(activity_id,employee_no),
    UNIQUE KEY uq_participants_short(activity_id,short_id),
    KEY idx_participants_activity(activity_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS player_sessions(
    hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    participant_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    version BIGINT NOT NULL,
    expires BIGINT NOT NULL,
    revoked TINYINT NOT NULL DEFAULT 0,
    KEY idx_player_sessions_participant(participant_id),
    KEY idx_player_sessions_expires(expires)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS screen_sessions(
    hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    expires BIGINT NOT NULL,
    KEY idx_screen_sessions_activity(activity_id),
    KEY idx_screen_sessions_expires(expires)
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
  `CREATE TABLE IF NOT EXISTS card_decks(
    match_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    deck LONGTEXT NOT NULL,
    selections LONGTEXT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS readiness(
    activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    participant_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    ready TINYINT NOT NULL,
    mode VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    rtt DOUBLE NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY(activity_id,participant_id),
    KEY idx_readiness_ready(activity_id,ready)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS answers(
    round_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    participant_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    choice INT NOT NULL,
    received_at BIGINT NOT NULL,
    seq BIGINT NOT NULL,
    PRIMARY KEY(round_id,participant_id),
    KEY idx_answers_participant(participant_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS text_answers(
    round_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    participant_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    answer VARCHAR(80) NOT NULL,
    normalized VARCHAR(80) NOT NULL,
    received_at BIGINT NOT NULL,
    seq BIGINT NOT NULL,
    PRIMARY KEY(round_id,participant_id),
    KEY idx_text_answers_participant(participant_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS quiz_images(
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    mime VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    bytes LONGBLOB NOT NULL,
    created_at BIGINT NOT NULL,
    KEY idx_quiz_images_activity(activity_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS shake_actions(
    round_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    participant_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    action_index INT NOT NULL,
    relative_ms BIGINT NOT NULL,
    seq BIGINT NOT NULL,
    received_at BIGINT NOT NULL,
    PRIMARY KEY(round_id,participant_id,action_index),
    KEY idx_shakes_participant(participant_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS operations(
    scope VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    request_id VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    fingerprint CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    response LONGTEXT NOT NULL,
    PRIMARY KEY(scope,request_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
  `CREATE TABLE IF NOT EXISTS prizes(
    id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    participant_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    match_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
    tier INT NOT NULL,
    claimed_at BIGINT NULL,
    UNIQUE KEY uq_prizes_activity_participant(activity_id,participant_id),
    KEY idx_prizes_activity_tier(activity_id,tier)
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
  `CREATE TABLE IF NOT EXISTS host_locks(
    activity_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    session_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    page_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    owner VARCHAR(80) NOT NULL,
    expires BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`,
];

export const latestSchemaVersion = 1;

export async function runMigrations(store: Store) {
  await store.run(`CREATE TABLE IF NOT EXISTS migrations(
    version INT PRIMARY KEY,
    applied_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`);
  const applied = await store.get<{ version: number | null }>('SELECT MAX(version) AS version FROM migrations');
  const current = Number(applied?.version ?? 0);
  if (current >= latestSchemaVersion) return current;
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
