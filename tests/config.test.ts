import { test } from 'node:test';
import assert from 'node:assert/strict';
import { databaseConfigFromEnv } from '../src/server/config.js';

test('支持从 DATABASE_URL 读取 TiDB 账号连接和连接池参数', () => {
  const config = databaseConfigFromEnv({
    DATABASE_URL: 'mysql://game_app:p%40ssword@gateway.example.com:4001/team_games?ssl=true&connection_limit=7&connect_timeout=9000',
  });
  assert.equal(config.host, 'gateway.example.com');
  assert.equal(config.port, 4001);
  assert.equal(config.user, 'game_app');
  assert.equal(config.password, 'p@ssword');
  assert.equal(config.database, 'team_games');
  assert.equal(config.connectionLimit, 7);
  assert.equal(config.connectTimeout, 9000);
  assert.equal(config.ssl?.rejectUnauthorized, true);
});

test('离散环境变量覆盖连接串，便于平台注入账号和网络参数', () => {
  const config = databaseConfigFromEnv({
    DATABASE_URL: 'mysql://url_user:url_password@url-host:4000/url_db',
    DB_HOST: 'injected-host',
    DB_PORT: '4002',
    DB_USER: 'injected_user',
    DB_PASSWORD: 'injected_password',
    DB_NAME: 'injected_db',
    DB_CONNECTION_LIMIT: '12',
    DB_TLS: 'false',
  });
  assert.equal(config.host, 'injected-host');
  assert.equal(config.port, 4002);
  assert.equal(config.user, 'injected_user');
  assert.equal(config.password, 'injected_password');
  assert.equal(config.database, 'injected_db');
  assert.equal(config.connectionLimit, 12);
  assert.equal(config.ssl, undefined);
});

test('拒绝非 MySQL 协议的数据库连接串', () => {
  assert.throws(() => databaseConfigFromEnv({ DATABASE_URL: 'postgres://user:pass@host/db' }), /mysql/);
});
