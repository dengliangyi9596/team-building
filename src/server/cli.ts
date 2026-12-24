import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Store } from './store.js';
import { databaseConfigFromEnv } from './config.js';
import { assertMigrated, latestSchemaVersion, runMigrations } from './migrations.js';
import { Engine } from './engine.js';
import { hashPassword } from './security.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const store = new Store(databaseConfigFromEnv());
try {
  const action = process.argv[2];
  if (action === 'migrate') {
    const version = await runMigrations(store);
    console.log(`TiDB 表结构已更新到版本 ${version}`);
  } else if (action === 'check') {
    await assertMigrated(store);
    await store.ping();
    const integrity = await store.get(`SELECT
      (SELECT COUNT(*) FROM participants p LEFT JOIN activities a ON a.id=p.activity_id WHERE a.id IS NULL) AS participant_orphans,
      (SELECT COUNT(*) FROM matches m LEFT JOIN activities a ON a.id=m.activity_id WHERE a.id IS NULL) AS match_orphans,
      (SELECT COUNT(*) FROM rounds r LEFT JOIN matches m ON m.id=r.match_id WHERE m.id IS NULL) AS round_orphans,
      (SELECT COUNT(*) FROM submissions x LEFT JOIN rounds r ON r.id=x.round_id WHERE r.id IS NULL) AS submission_round_orphans,
      (SELECT COUNT(*) FROM submissions x LEFT JOIN participants p ON p.id=x.participant_id WHERE p.id IS NULL) AS submission_participant_orphans`);
    const failures = Object.entries(integrity).filter(([, count]) => Number(count) !== 0);
    if (failures.length) throw new Error(`数据完整性检查失败：${JSON.stringify(Object.fromEntries(failures))}`);
    console.log(`TiDB 连接与表结构检查通过（版本 ${latestSchemaVersion}）`);
  } else if (action === 'init') {
    await runMigrations(store);
    const username = process.env.ADMIN_USERNAME ?? 'admin', password = process.env.ADMIN_PASSWORD ?? '';
    if (password.length < 11) throw new Error('请设置至少 11 字符的 ADMIN_PASSWORD；不会使用默认密码');
    await store.transaction(async () => {
      if (!await store.get('SELECT id FROM staff WHERE username=?', username)) {
        await store.run('INSERT INTO staff(id,username,password,role) VALUES(?,?,?,?)',
          randomUUID(), username, hashPassword(password), 'admin');
      }
      const hostPassword = process.env.HOST_PASSWORD;
      if (hostPassword) {
        if (hostPassword.length < 11) throw new Error('HOST_PASSWORD 至少需要 11 字符');
        const hostUsername = process.env.HOST_USERNAME ?? 'host';
        if (!await store.get('SELECT id FROM staff WHERE username=?', hostUsername)) {
          await store.run('INSERT INTO staff(id,username,password,role) VALUES(?,?,?,?)',
            randomUUID(), hostUsername, hashPassword(hostPassword), 'host');
        }
      }
    });
    const engine = await Engine.create(store, undefined, false);
    let demo = await store.get('SELECT * FROM activities WHERE rehearsal=1 ORDER BY created_at LIMIT 1');
    if (!demo) {
      demo = await engine.createActivity('周五快乐局 · 本地演练', true);
      await engine.importRoster(demo.id, Array.from({ length: 30 }, (_, i) => ({
        employeeNo: String(i + 1).padStart(4, '0'), name: `演练同事${i + 1}`,
      })), 'init');
    }
    const origin = process.env.PUBLIC_ORIGIN ?? 'http://localhost:3000';
    console.log(`初始化完成。管理员：${username}（已有账号不会覆盖密码）`);
    console.log(`管理入口：${origin}/admin`);
    console.log(`演练入口：${origin}/join/${demo.code}`);
    console.log('演练工号：0001—0030。演练与正式活动相互独立。');
  } else {
    throw new Error('支持 migrate、check 或 init');
  }
} finally {
  await store.close();
}
