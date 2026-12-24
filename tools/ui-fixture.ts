// Disposable, localhost-only fixture for UI verification. Never uses the real data directory.
import { randomUUID } from 'node:crypto';
import { createApplication } from '../src/server/app.js';
import { hashPassword } from '../src/server/security.js';
import { createIsolatedDatabase } from './tidb-fixture.js';
const database = await createIsolatedDatabase('ui');
const app = await createApplication({ database: database.config, publicOrigin: 'http://localhost:3017', cookieSecure: false });
await app.store.run('INSERT INTO staff(id,username,password,role) VALUES(?,?,?,?)',
  randomUUID(), 'preview-admin', hashPassword('Preview-only-2026!'), 'admin');
const a = await app.engine.createActivity('周五快乐局 · 页面验收', true);
await app.engine.importRoster(a.id, Array.from({ length: 30 }, (_, i) => ({ employeeNo: String(i + 1).padStart(4, '0'), name: `演练同事${i + 1}` })), 'fixture');
app.http.listen(3017, '127.0.0.1', () => console.log(JSON.stringify({
  admin: 'http://localhost:3017/admin', username: 'preview-admin', password: 'Preview-only-2026!',
  player: `http://localhost:3017/join/${a.code}`, host: `http://localhost:3017/host/${a.id}`,
  activityId: a.id, note: 'Temporary isolated TiDB fixture. No production data or reusable credentials.',
})));
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => {
  if (stopping) return;
  stopping = true;
  void app.close().then(() => database.drop()).then(() => { process.exitCode = 0; });
});
