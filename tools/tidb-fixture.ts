import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { databaseConfigFromEnv } from '../src/server/config.js';
import { runMigrations } from '../src/server/migrations.js';
import { Store } from '../src/server/store.js';

export async function createIsolatedDatabase(label: string) {
  if (!/^[a-z0-9_]+$/i.test(label)) throw new Error('测试库标签只能包含字母、数字和下划线');
  const base = databaseConfigFromEnv(process.env);
  const database = `team_games_${label}_${process.pid}_${randomBytes(4).toString('hex')}`;
  const admin = await mysql.createConnection({
    host: base.host, port: base.port, user: base.user, password: base.password,
    connectTimeout: base.connectTimeout, ssl: base.ssl, multipleStatements: false,
  });
  try {
    await admin.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_bin`);
  } finally {
    await admin.end();
  }
  const config = { ...base, database };
  const store = new Store(config);
  try {
    await runMigrations(store);
  } finally {
    await store.close();
  }
  return {
    config,
    database,
    async drop() {
      const cleanup = await mysql.createConnection({
        host: base.host, port: base.port, user: base.user, password: base.password,
        connectTimeout: base.connectTimeout, ssl: base.ssl, multipleStatements: false,
      });
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS \`${database}\``);
      } finally {
        await cleanup.end();
      }
    },
  };
}
