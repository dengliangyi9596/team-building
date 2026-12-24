import { readFileSync } from 'node:fs';
import type { DatabaseConfig } from './store.js';

function positiveInteger(value: string | undefined, fallback: number, name: string) {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} 必须是正整数`);
  return parsed;
}

export function databaseConfigFromEnv(env = process.env): DatabaseConfig {
  const rawUrl = env.DATABASE_URL?.trim() || env.TIDB_URL?.trim();
  let url: URL | undefined;
  let urlCaPath = '';
  if (rawUrl) {
    url = new URL(rawUrl);
    if (!['mysql:', 'mysql2:'].includes(url.protocol)) throw new Error('DATABASE_URL 必须使用 mysql:// 连接串');
    urlCaPath = url.searchParams.get('ssl-ca')?.trim() || url.searchParams.get('tls-ca')?.trim() || '';
  }
  const explicitTls = env.DB_TLS?.trim() || env.TIDB_TLS?.trim();
  const tlsValue = (explicitTls || url?.searchParams.get('ssl') || url?.searchParams.get('tls'))?.toLowerCase();
  const tlsEnabled = tlsValue !== undefined && !['', 'false', '0', 'disabled', 'off'].includes(tlsValue);
  const caPath = (env.DB_TLS_CA ?? env.TIDB_TLS_CA)?.trim() || urlCaPath;
  const host = env.DB_HOST?.trim() || env.TIDB_HOST?.trim() || url?.hostname || '127.0.0.1';
  const portValue = env.DB_PORT || env.TIDB_PORT || (url?.port || undefined);
  const user = env.DB_USER?.trim() || env.TIDB_USER?.trim() || env.TIDB_USERNAME?.trim() ||
    (url ? decodeURIComponent(url.username) : '') || 'root';
  const password = (env.DB_PASSWORD || env.TIDB_PASSWORD) ??
    (url ? decodeURIComponent(url.password) : '');
  const database = env.DB_NAME?.trim() || env.TIDB_DATABASE?.trim() || env.TIDB_DB_NAME?.trim() ||
    (url ? decodeURIComponent(url.pathname.replace(/^\/+/, '')) : '') || 'team_games';
  return {
    host,
    port: positiveInteger(portValue, 4000, 'DB_PORT'),
    user,
    password,
    database,
    connectionLimit: positiveInteger(env.DB_CONNECTION_LIMIT || url?.searchParams.get('connection_limit') || undefined,
      10, 'DB_CONNECTION_LIMIT'),
    connectTimeout: positiveInteger(env.DB_CONNECT_TIMEOUT_MS || url?.searchParams.get('connect_timeout') || undefined,
      5000, 'DB_CONNECT_TIMEOUT_MS'),
    ssl: tlsEnabled ? {
      rejectUnauthorized: true,
      ...(caPath ? { ca: readFileSync(caPath) } : {}),
    } : undefined,
  };
}
