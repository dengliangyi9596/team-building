import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { setTimeout as delay } from 'node:timers/promises';
import { createApplication } from '../src/server/app.js';
import { digest, playerCookie } from '../src/server/security.js';
import { createIsolatedDatabase } from './tidb-fixture.js';

// Isolated TiDB rehearsal only. Never targets production data or a user-supplied URL.
const count = Number(process.env.TEST_PLAYERS ?? 60);
if (!Number.isInteger(count) || count < 1 || count > 200) throw new Error('TEST_PLAYERS must be 1..200');
let time = Date.now();
const database = await createIsolatedDatabase('load');
const app = await createApplication({ database: database.config, publicOrigin: 'http://localhost:3000',
  cookieSecure: false, clock: () => time, tick: false });
const sockets: Socket[] = [];
try {
  await new Promise<void>(done => app.http.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(app.http.address() as { port: number }).port}`;
  const a = await app.engine.createActivity('隔离压测演练', true);
  await app.engine.importRoster(a.id, Array.from({ length: count }, (_, i) => ({ employeeNo: `L${i}` })), 'test');
  const players = [];
  for (let i = 0; i < count; i++) players.push(await app.engine.claim(a.code, `L${i}`, `压测${i}`, i % 8, ''));
  const emit = (socket: Socket, event: string, payload: unknown) => new Promise<any>((resolve, reject) => {
    socket.timeout(5000).emit(event, payload, (err: Error | null, response: any) =>
      err ? reject(err) : response.ok ? resolve(response.data) : reject(new Error(response.error)));
  });
  const started = performance.now();
  await Promise.all(players.map(async p => {
    const socket = io(url, { transports: ['websocket'], forceNew: true, reconnection: false,
      extraHeaders: { Origin: 'http://localhost:3000', Cookie: `${playerCookie(a.id)}=${p.credential}` } });
    sockets.push(socket);
    await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
    await emit(socket, 'subscribe', { activityId: a.id, pageId: randomUUID(), role: 'player' });
  }));
  const connectedMs = performance.now() - started;
  const host = { id: 'load', username: 'load', role: 'admin' as const, hash: digest('load-test') }, page = randomUUID();
  const command = async (action: string, args = {}) => {
    await app.engine.acquireHost(a.id, host, page);
    return app.engine.command(a.id, host, page, randomUUID(), (await app.engine.activity(a.id)).revision, action, args);
  };
  await command('prepare', { practice: true, kind: 'shake' });
  for (const socket of sockets) await emit(socket, 'ready', { mode: 'simulation', rtt: 10 });
  await command('open');
  time += 3500;
  await app.engine.tick();
  const match = await app.engine.currentMatch(a.id);
  const round = await app.engine.currentRound(match.id);
  const latency: number[] = [];
  for (let index = 1; index <= 20; index++) {
    await delay(200);
    time = round.opened_at + 500 + index * 200;
    await Promise.all(sockets.map(async socket => {
      const start = performance.now();
      await emit(socket, 'shake', { roundId: round.id, requestId: randomUUID(), actions: [{ index, relativeMs: time - round.opened_at }] });
      latency.push(performance.now() - start);
    }));
  }
  latency.sort((a, b) => a - b);
  const saved = (await app.store.get("SELECT COUNT(*) AS n FROM submissions WHERE kind='shake'")).n;
  if (saved !== count * 20) throw new Error(`Action loss: ${saved}/${count * 20}`);
  console.log(JSON.stringify({ players: count, connectionsMs: Math.round(connectedMs), acceptedActions: saved,
    ackMedianMs: Math.round(latency[Math.floor(latency.length * .5)]), ackP95Ms: Math.round(latency[Math.floor(latency.length * .95)]),
    note: '隔离 TiDB、模拟时钟与模拟动作；不证明公网或真机容量.' }, null, 2));
} finally {
  for (const socket of sockets) socket.disconnect();
  await app.close();
  await database.drop();
}
