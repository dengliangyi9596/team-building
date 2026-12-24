// Isolated, short-lived phone testing. Uses a temporary TiDB database and never loads .env.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createApplication } from '../src/server/app.js';
import { hashPassword } from '../src/server/security.js';
import { createIsolatedDatabase } from './tidb-fixture.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const executable = process.argv[2];
const useSsh = executable === 'localhost.run';
const minutes = Number(process.env.HTTPS_TEST_MINUTES ?? 120);
if (!executable || (!useSsh && !isAbsolute(executable)) || !Number.isInteger(minutes) || minutes < 1 || minutes > 120) {
  throw new Error('用法：node --import tsx tools/https-rehearsal.ts /绝对路径/cloudflared|localhost.run；HTTPS_TEST_MINUTES=1…120');
}

type Exit = { code: number | null; signal: NodeJS.Signals | null };
const children = new Map<ChildProcess, Promise<Exit>>();
let application: Awaited<ReturnType<typeof createApplication>> | undefined;
let database: Awaited<ReturnType<typeof createIsolatedDatabase>> | undefined;
let expiration: ReturnType<typeof setTimeout> | undefined;
let shutdownTask: Promise<void> | undefined;
let stopping = false;

function start(command: string, args: string[], echo = true) {
  const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise<Exit>(resolveExit => {
    child.once('error', error => {
      console.error(error);
      resolveExit({ code: 1, signal: null });
    });
    child.once('close', (code, signal) => resolveExit({ code, signal }));
  });
  children.set(child, exited);
  if (echo) child.stdout!.on('data', chunk => process.stdout.write(chunk));
  child.stderr!.on('data', chunk => process.stderr.write(chunk));
  return { child, exited };
}

function deadline<T>(promise: Promise<T>, ms: number, label: string) {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(label)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

function shutdown(code: number, reason: string): Promise<void> {
  if (shutdownTask) return shutdownTask;
  stopping = true;
  process.exitCode = code;
  console.log(`\n停止临时 HTTPS 测试：${reason}`);
  clearTimeout(expiration);
  shutdownTask = (async () => {
    // Stop public ingress first, and observe each child exit before closing the app.
    for (const [child, exited] of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
        try { await deadline(exited, 5000, '子进程未及时退出'); }
        catch { child.kill('SIGKILL'); await exited; }
      }
      const result = await exited;
      console.log(`子进程 ${child.pid ?? '未启动'} 已退出：${JSON.stringify(result)}`);
    }
    if (application) {
      await application.close();
      application = undefined;
    }
    if (database) {
      await database.drop();
      database = undefined;
    }
    console.log('临时入口与内存数据已关闭；原本的服务、数据库、.env 和 dist 未修改。');
  })().catch(error => {
    process.exitCode = 1;
    console.error('临时测试清理失败：', error);
  });
  return shutdownTask;
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { void shutdown(0, signal); });
}

try {
  const workspace = await mkdtemp(join(tmpdir(), 'team-games-phone-'));
  const build = start(process.execPath, [
    join(root, 'node_modules/vite/bin/vite.js'), 'build',
    '--outDir', join(workspace, 'dist/client'),
  ]);
  const result = await deadline(build.exited, 60_000, '临时前端构建超过 60 秒');
  if (result.code !== 0 || stopping) throw new Error(`临时构建未完成：${JSON.stringify(result)}`);

  // Pick an unused loopback port without interfering with existing dev servers.
  const probe = createServer();
  await new Promise<void>((accept, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', accept);
  });
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((accept, reject) => probe.close(error => error ? reject(error) : accept()));

  let tunnel: ReturnType<typeof start>;
  if (useSsh) {
    // Pinned against https://localhost.run/docs/security; do not disable host verification.
    const knownHosts = join(workspace, 'known_hosts');
    await writeFile(knownHosts,
      'localhost.run ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILVqOuSMnyeGDVO1lG6EaG5In/dXABCchhmHKkuRU2s9\n',
      { mode: 0o600, flag: 'wx' });
    tunnel = start('/usr/bin/ssh', [
      '-F', '/dev/null', '-T',
      '-o', 'BatchMode=yes', '-o', 'IdentityAgent=none', '-o', 'IdentityFile=none',
      '-o', 'PubkeyAuthentication=no', '-o', 'PasswordAuthentication=no',
      '-o', 'KbdInteractiveAuthentication=no', '-o', 'ForwardAgent=no',
      '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${knownHosts}`,
      '-o', 'GlobalKnownHostsFile=/dev/null', '-o', 'UpdateHostKeys=no',
      '-o', 'HostKeyAlgorithms=ssh-ed25519', '-o', 'ConnectTimeout=15',
      '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-R', `80:127.0.0.1:${port}`, 'nokey@localhost.run', '--', '--output', 'json',
    ], false);
  } else {
    tunnel = start(executable, [
      'tunnel', '--no-autoupdate', '--protocol', 'http2',
      '--url', `http://127.0.0.1:${port}`, '--metrics', '127.0.0.1:0',
    ]);
  }
  const origin = await deadline(new Promise<string>((accept, reject) => {
    let output = '';
    const capture = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-32_768);
      const match = useSsh
        ? output.match(/(?<![a-z0-9.-])(?:[a-z0-9-]+\.)+lhr\.life\b/)
        : output.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/);
      if (match) {
        tunnel.child.stdout!.off('data', capture);
        tunnel.child.stderr!.off('data', capture);
        accept(useSsh ? `https://${match[0]}` : match[0]);
      }
    };
    tunnel.child.stdout!.on('data', capture);
    tunnel.child.stderr!.on('data', capture);
    void tunnel.exited.then(exit => reject(new Error(`隧道退出：${JSON.stringify(exit)}`)));
  }), 60_000, '60 秒内未取得临时 HTTPS 地址');
  if (stopping) throw new Error('启动已取消');
  if (useSsh) {
    let lines = '', limited = false;
    tunnel.child.stdout!.on('data', (chunk: Buffer) => {
      lines += chunk.toString();
      let end: number;
      while ((end = lines.indexOf('\n')) >= 0) {
        const line = lines.slice(0, end);
        lines = lines.slice(end + 1);
        if (!line.startsWith('{')) continue;
        try {
          const event = JSON.parse(line);
          if (event.type === 'run.localhost.tunnel.registered' && event.data?.address !== new URL(origin).hostname) {
            void shutdown(1, '免费服务轮换了域名；请重新启动测试入口');
          } else if (!limited && event.type === 'run.localhost.tunnel.notice' && event.data?.stage === 'capped') {
            limited = true;
            console.warn('服务商提示免费通道正在限速；仅用于功能体验，不作为正式网络验收。');
          }
        } catch { /* Non-JSON service notices carry no configuration. */ }
      }
      lines = lines.slice(-32_768);
    });
  }

  // Production-style static assets, not a publicly exposed Vite development server.
  process.chdir(workspace);
  database = await createIsolatedDatabase('https');
  application = await createApplication({
    database: database.config, publicOrigin: origin, cookieSecure: true, trustProxy: true,
  });
  // Compress only the temporary build's exact JS/CSS paths; preserve the application's
  // existing HTTP and Socket.IO handlers for every other request.
  const assets = new Map<string, { bytes: Buffer; type: string }>();
  const assetRoot = join(workspace, 'dist/client/assets');
  for (const name of await readdir(assetRoot)) {
    if (!/\.(js|css)$/.test(name)) continue;
    assets.set(`/assets/${name}`, {
      bytes: gzipSync(await readFile(join(assetRoot, name))),
      type: name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/css; charset=utf-8',
    });
  }
  const handlers = application.http.listeners('request');
  application.http.removeAllListeners('request');
  application.http.on('request', (request, response) => {
    const path = new URL(request.url ?? '/', origin).pathname;
    const asset = assets.get(path);
    const gzip = (request.headers['accept-encoding'] ?? '').split(',').some(part => {
      const [name, ...parameters] = part.trim().split(';');
      return name === 'gzip' && !parameters.some(parameter => /^q=0(?:\.0*)?$/.test(parameter.trim()));
    });
    if (asset && gzip && (request.method === 'GET' || request.method === 'HEAD')) {
      response.writeHead(200, {
        'Content-Type': asset.type, 'Content-Encoding': 'gzip', 'Content-Length': asset.bytes.length,
        'Vary': 'Accept-Encoding', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff',
      });
      response.end(request.method === 'HEAD' ? undefined : asset.bytes);
      return;
    }
    for (const handler of handlers) {
      (handler as (req: IncomingMessage, res: ServerResponse) => void).call(application!.http, request, response);
    }
  });
  const username = 'phone-test', password = randomBytes(18).toString('base64url');
  await application.store.run('INSERT INTO staff(id,username,password,role) VALUES(?,?,?,?)',
    randomUUID(), username, hashPassword(password), 'admin');
  const activity = await application.engine.createActivity('手机摇一摇 · 临时独立演练', true);
  await application.engine.importRoster(activity.id, Array.from({ length: 30 }, (_, i) => ({
    employeeNo: String(i + 1).padStart(4, '0'), name: `测试同事${i + 1}`,
  })), 'https-test');
  await application.store.transaction(() => application!.engine.prepare(activity.id, true, 'shake'));
  await new Promise<void>((accept, reject) => {
    application!.http.once('error', reject);
    application!.http.listen(port, '127.0.0.1', accept);
  });
  if (stopping) throw new Error('启动已取消');

  const expiresAt = new Date(Date.now() + minutes * 60_000).toISOString();
  const details = {
    origin, admin: `${origin}/admin`, host: `${origin}/host/${activity.id}`,
    player: `${origin}/join/${activity.code}`, activityId: activity.id, username, password,
    employees: '0001—0030', expiresAt, supervisorPid: process.pid, tunnelPid: tunnel.child.pid,
    localOrigin: `http://127.0.0.1:${port}`, workspace,
  };
  const detailsPath = join(workspace, 'connection.json');
  await writeFile(detailsPath, JSON.stringify(details, null, 2), { mode: 0o600, flag: 'wx' });
  console.log(`\n临时 HTTPS 已准备；连接信息（含临时密码，仅本机）：${detailsPath}`);
  console.log(`手机参与：${details.player}\n管理入口：${details.admin}`);
  console.log(`最多 ${minutes} 分钟后自动停止。停止命令：kill -TERM ${process.pid}`);
  expiration = setTimeout(() => { void shutdown(0, '已到自动关闭时间'); }, minutes * 60_000);
  void tunnel.exited.then(exit => {
    if (!stopping) void shutdown(1, `隧道意外退出：${JSON.stringify(exit)}`);
  });
} catch (error) {
  if (!stopping) console.error(error);
  await shutdown(stopping ? (process.exitCode as number ?? 0) : 1, '启动取消或失败');
}
