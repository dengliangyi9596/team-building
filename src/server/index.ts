import { existsSync } from 'node:fs';
import { createApplication } from './app.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const port = Number(process.env.PORT ?? 3000);
const publicOrigin = process.env.PUBLIC_ORIGIN ?? `http://localhost:${port}`;
const cookieSecure = process.env.COOKIE_SECURE === 'true';
if (process.env.NODE_ENV === 'production' && (!publicOrigin.startsWith('https://') || !cookieSecure)) {
  throw new Error('Production requires PUBLIC_ORIGIN=https://... and COOKIE_SECURE=true');
}
const application = await createApplication({
  databasePath: process.env.DATABASE_PATH ?? './data/games.sqlite',
  publicOrigin, cookieSecure, trustProxy: process.env.TRUST_PROXY === 'true',
  dev: process.argv.includes('--dev'),
});
application.http.listen(port, process.env.HOST ?? '127.0.0.1', () => {
  console.log(`团建游戏已启动：${publicOrigin}`);
  console.log(`管理员入口：${publicOrigin}/admin`);
});
let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  if (closing) return;
  closing = true;
  application.close().then(() => { process.exitCode = 0; }).catch(error => { console.error(error); process.exitCode = 1; });
});
