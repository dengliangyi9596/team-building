import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Store } from './store.js';

interface MigrationFile {
  version: number;
  name: string;
  path: string;
}

const migrationsDirectory = fileURLToPath(new URL('../../migrations/', import.meta.url));
const migrationFiles: MigrationFile[] = readdirSync(migrationsDirectory)
  .map(name => ({ name, match: /^(\d+)_.+\.sql$/.exec(name) }))
  .filter(entry => entry.match)
  .map(entry => ({
    version: Number(entry.match![1]),
    name: entry.name,
    path: join(migrationsDirectory, entry.name),
  }))
  .sort((left, right) => left.version - right.version);

const versions = new Set<number>();
for (const migration of migrationFiles) {
  if (versions.has(migration.version)) throw new Error(`发现重复的迁移版本：${migration.version}`);
  versions.add(migration.version);
}

export const latestSchemaVersion = migrationFiles.at(-1)?.version ?? 0;

export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let quote = '';
  for (let index = 0; index < sql.length; index++) {
    const char = sql[index], next = sql[index + 1];
    if (quote) {
      current += char;
      if (char === '\\' && next !== undefined) {
        current += next;
        index++;
      } else if (char === quote) {
        if (next === quote) {
          current += next;
          index++;
        } else {
          quote = '';
        }
      }
      continue;
    }
    if (char === '-' && next === '-') {
      while (index < sql.length && sql[index] !== '\n') index++;
      current += '\n';
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      while (index < sql.length && !(sql[index] === '*' && sql[index + 1] === '/')) index++;
      index++;
      current += ' ';
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      current += char;
    } else if (char === ';') {
      if (current.trim()) statements.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (quote) throw new Error('SQL 文件存在未闭合的引号');
  if (current.trim()) statements.push(current.trim());
  return statements;
}

export async function runMigrations(store: Store) {
  await store.run(`CREATE TABLE IF NOT EXISTS migrations(
    version INT PRIMARY KEY,
    applied_at BIGINT NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`);
  const applied = await store.get<{ version: number | null }>('SELECT MAX(version) AS version FROM migrations');
  const current = Number(applied?.version ?? 0);
  if (current >= latestSchemaVersion) return current;
  for (const migration of migrationFiles.filter(item => item.version > current)) {
    const statements = splitSqlStatements(readFileSync(migration.path, 'utf8'));
    for (const statement of statements) await store.run(statement);
    await store.run('INSERT INTO migrations(version,applied_at) VALUES(?,?)', migration.version, Date.now());
  }
  return latestSchemaVersion;
}

export async function assertMigrated(store: Store) {
  const row = await store.get<{ version: number | null }>('SELECT MAX(version) AS version FROM migrations');
  const current = Number(row?.version ?? 0);
  if (current < latestSchemaVersion) {
    throw new Error(`数据库结构版本为 ${current}，需要 ${latestSchemaVersion}；请先运行 npm run migrate`);
  }
}
