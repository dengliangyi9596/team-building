import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Store } from './store.js';
import { Engine } from './engine.js';
import { hashPassword } from './security.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const store = new Store(process.env.DATABASE_PATH ?? './data/games.sqlite');
try {
  const action = process.argv[2];
  if (action === 'init') {
    const username = process.env.ADMIN_USERNAME ?? 'admin', password = process.env.ADMIN_PASSWORD ?? '';
    if (password.length < 11) throw new Error('请设置至少 11 字符的 ADMIN_PASSWORD；不会使用默认密码');
    store.transaction(() => {
      if (!store.get('SELECT id FROM staff WHERE username=?', username)) store.run('INSERT INTO staff VALUES(?,?,?,?)', randomUUID(), username, hashPassword(password), 'admin');
      const hostPassword = process.env.HOST_PASSWORD;
      if (hostPassword) {
        if (hostPassword.length < 11) throw new Error('HOST_PASSWORD 至少需要 11 字符');
        const hostUsername = process.env.HOST_USERNAME ?? 'host';
        if (!store.get('SELECT id FROM staff WHERE username=?', hostUsername)) store.run('INSERT INTO staff VALUES(?,?,?,?)', randomUUID(), hostUsername, hashPassword(hostPassword), 'host');
      }
    });
    const engine = new Engine(store, undefined, false);
    let demo = store.get('SELECT * FROM activities WHERE rehearsal=1 ORDER BY created_at LIMIT 1');
    if (!demo) {
      demo = engine.createActivity('周五快乐局 · 本地演练', true);
      engine.importRoster(demo.id, Array.from({ length: 30 }, (_, i) => ({ employeeNo: String(i + 1).padStart(4, '0'), name: `演练同事${i + 1}` })), 'init');
    }
    const origin = process.env.PUBLIC_ORIGIN ?? 'http://localhost:3000';
    console.log(`初始化完成。管理员：${username}（已有账号不会覆盖密码）`);
    console.log(`管理入口：${origin}/admin`);
    console.log(`演练入口：${origin}/join/${demo.code}`);
    console.log('演练工号：0001—0030。演练与正式活动相互独立。');
  } else if (action === 'backup') {
    const destination = process.argv[3];
    if (!destination) throw new Error('用法：npm run backup -- /绝对路径/备份.sqlite');
    const path = resolve(destination);
    if (existsSync(path)) throw new Error('备份目标已存在，拒绝覆盖');
    mkdirSync(dirname(path), { recursive: true });
    await store.db.backup(path);
    console.log(`一致性备份已保存：${path}`);
  } else throw new Error('支持 init 或 backup');
} finally { store.close(); }
