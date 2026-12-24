import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import { createApplication } from '../src/server/app.js';
import { hashPassword, playerCookie } from '../src/server/security.js';
import { defaultConfig } from '../src/server/seeds.js';
import { pictureQuestions } from '../src/shared/quiz.js';
import { workplaceQuestions } from '../src/shared/quiz-packs.js';
import { createTestStore } from './support/tidb.js';

async function setup(t: { after: (fn: () => unknown) => void }) {
  const origin = 'http://localhost:3000';
  const store = await createTestStore();
  const app = await createApplication({ store, publicOrigin: origin, cookieSecure: false, tick: false });
  await new Promise<void>(done => app.http.listen(0, '127.0.0.1', done));
  const port = (app.http.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}`;
  const sockets: Socket[] = [];
  t.after(async () => { for (const socket of sockets) socket.disconnect(); await app.close(); });
  await app.store.run('INSERT INTO staff(id,username,password,role) VALUES(?,?,?,?)',
    randomUUID(), 'admin', hashPassword('test-only-password-123!'), 'admin');
  await app.store.run('INSERT INTO staff(id,username,password,role) VALUES(?,?,?,?)',
    randomUUID(), 'host', hashPassword('test-only-host-123!'), 'host');
  const activity = await app.engine.createActivity('集成测试活动', true);
  // Preserve the legacy choice fixture; text-input coverage configures its own questions.
  await app.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify(defaultConfig()), activity.id);
  await app.engine.importRoster(activity.id, Array.from({ length: 60 }, (_, i) => ({ employeeNo: String(i + 1).padStart(4, '0') })), 'test');
  async function request(path: string, body?: unknown, cookie = '', method = body ? 'POST' : 'GET', requestOrigin = origin) {
    const res = await fetch(`${url}/api${path}`, { method, headers: { Origin: requestOrigin, Cookie: cookie,
      ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const contentType = res.headers.get('content-type') ?? '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    const cookies = res.headers.getSetCookie().map(x => x.split(';')[0]).join('; ');
    return { status: res.status, data, cookie: cookies, headers: res.headers };
  }
  async function socket(cookie: string, role: 'player' | 'host' | 'screen' = 'player') {
    const sock = io(url, { transports: ['websocket'], forceNew: true, reconnection: false, extraHeaders: { Cookie: cookie, Origin: origin } });
    sockets.push(sock);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Socket connect timeout')), 3000);
      sock.once('connect', () => { clearTimeout(timer); resolve(); });
      sock.once('connect_error', err => { clearTimeout(timer); reject(err); });
    });
    const pageId = randomUUID();
    const response = await emit(sock, 'subscribe', { activityId: activity.id, pageId, role });
    return { socket: sock, response, pageId };
  }
  return { ...app, activity, request, socket, url };
}
function emit(socket: Socket, event: string, data: unknown = {}) {
  return new Promise<any>((resolve, reject) => socket.timeout(3000).emit(event, data, (err: Error | null, response: unknown) => err ? reject(err) : resolve(response)));
}

test('题图上传：权限、类型、大小、归属与配置冻结校验', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const admin = await f.request('/login', { username: 'admin', password: 'test-only-password-123!' });
  const host = await f.request('/login', { username: 'host', password: 'test-only-host-123!' });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jUfcAAAAASUVORK5CYII=', 'base64');
  const upload = (body: Uint8Array, cookie: string, type = 'image/png') => fetch(`${f.url}/api/activities/${f.activity.id}/images`, {
    method: 'POST', headers: { Origin: 'http://localhost:3000', Cookie: cookie, 'Content-Type': type }, body: body as BodyInit,
  });
  assert.equal((await upload(png, '')).status, 401);
  assert.equal((await upload(png, host.cookie)).status, 403);
  assert.equal((await upload(Buffer.from('<svg/>'), admin.cookie, 'image/png')).status, 400);
  assert.equal((await upload(Buffer.from('<svg/>'), admin.cookie, 'image/svg+xml')).status, 400);
  assert.equal((await upload(new Uint8Array(2 * 1024 * 1024 + 1), admin.cookie)).status, 413);
  const uploaded = await upload(png, admin.cookie);
  assert.equal(uploaded.status, 201);
  const { url } = await uploaded.json() as { url: string };
  const path = url.replace(/^\/api/, '');
  assert.equal((await f.request(path)).status, 401);
  const read = await f.request(path, undefined, admin.cookie);
  assert.equal(read.status, 200);
  assert.match(read.headers.get('content-type')!, /image\/png/);
  assert.equal(read.headers.get('x-content-type-options'), 'nosniff');
  const config = (await f.request(`/activities/${f.activity.id}/config`, undefined, admin.cookie)).data;
  config.config.quiz = [{ ...pictureQuestions()[0], image: url }];
  config.config.quizPoints = 999;
  config.config.cards.forEach((spec: any) => { spec.points = 200; });
  assert.equal((await f.request(`/activities/${f.activity.id}/config`, config, admin.cookie, 'PUT')).status, 200);
  const savedConfig = (await f.request(`/activities/${f.activity.id}/config`, undefined, admin.cookie)).data.config;
  assert.equal(savedConfig.quizPoints, 10);
  assert.equal(savedConfig.cards.every((spec: any) => spec.points === 10), true);
  const other = await f.engine.createActivity('其他活动', true);
  const otherConfig = (await f.request(`/activities/${other.id}/config`, undefined, admin.cookie)).data;
  otherConfig.config.quiz = [{ ...pictureQuestions()[0], image: url }];
  assert.equal((await f.request(`/activities/${other.id}/config`, otherConfig, admin.cookie, 'PUT')).status, 400);
  config.config.quiz[0].acceptedAnswers = [];
  assert.equal((await f.request(`/activities/${f.activity.id}/config`, config, admin.cookie, 'PUT')).status, 400);
  const staff = { id: 'test', username: 'test', role: 'admin' as const, hash: 'test' }, page = randomUUID();
  await f.engine.acquireHost(f.activity.id, staff, page);
  await f.engine.command(f.activity.id, staff, page, randomUUID(), (await f.engine.activity(f.activity.id)).revision, 'prepare', { practice: true });
  assert.equal((await upload(png, admin.cookie)).status, 409);
});

test('打工人十题配置可保存、保留原题直至保存，并继续使用 10 分首答切题规则', { timeout: 10000 }, async t => {
  const f = await setup(t), id = f.activity.id;
  const admin = await f.request('/login', { username: 'admin', password: 'test-only-password-123!' });
  const original = (await f.request(`/activities/${id}/config`, undefined, admin.cookie)).data;
  const draft = structuredClone(original);
  draft.config.quiz = workplaceQuestions();
  assert.deepEqual((await f.request(`/activities/${id}/config`, undefined, admin.cookie)).data, original);
  assert.equal((await f.request(`/activities/${id}/config`, draft, admin.cookie, 'PUT')).status, 200);
  const saved = (await f.request(`/activities/${id}/config`, undefined, admin.cookie)).data;
  assert.equal(saved.config.quiz.length, 10);
  assert.equal(saved.config.quizFlow, 'first-correct');
  assert.equal(saved.config.quizPoints, 10);
  assert.equal(saved.config.quiz[8].image, '/quiz-images/workplace-v1/09.png');
  assert.equal(saved.config.contentReviewed, false);
  const bad = structuredClone(saved);
  bad.config.quiz[0].image = '/quiz-images/workplace-v1/not-in-catalog.svg';
  assert.equal((await f.request(`/activities/${id}/config`, bad, admin.cookie, 'PUT')).status, 400);
  bad.config.quiz[0].image = '/quiz-images/workplace-v1/01.svg?x=1';
  assert.equal((await f.request(`/activities/${id}/config`, bad, admin.cookie, 'PUT')).status, 400);
  const player = await f.request(`/join/${f.activity.code}`, { employeeNo: '0001', nickname: '测试同事', avatar: 0 });
  const contestant = await f.socket(player.cookie);
  const staff = { id: 'test', username: 'test', role: 'admin' as const, hash: 'test' }, page = randomUUID();
  await f.engine.acquireHost(id, staff, page);
  const command = async (action: string) => await f.engine.command(id, staff, page, randomUUID(), (await f.engine.activity(id)).revision, action);
  await command('prepare'); await command('open');
  let snapshot = (await f.request(`/activities/${id}/snapshot`, undefined, player.cookie)).data;
  assert.equal(snapshot.match.roundCount, 10);
  assert.equal(snapshot.match.round.image, '/quiz-images/workplace-v1/01.svg');
  assert.equal(snapshot.match.round.deadline, null);
  assert.equal(Object.hasOwn(snapshot.match.round, 'acceptedAnswers'), false);
  assert.equal(JSON.stringify(snapshot).includes('精神离职'), false);
  const answered = await emit(contestant.socket, 'answer-text', {
    roundId: snapshot.match.round.id, requestId: randomUUID(), answer: '精神內耗',
  });
  assert.equal(answered.ok, true);
  snapshot = (await f.request(`/activities/${id}/snapshot`, undefined, player.cookie)).data;
  assert.equal(snapshot.match.round.index, 1);
  assert.equal(snapshot.match.round.image, '/quiz-images/workplace-v1/02.svg');
  assert.equal(snapshot.match.lastQuizResult.correctText, '精神内耗');
  assert.equal(snapshot.match.lastQuizResult.points, 10);
  assert.equal(snapshot.match.rankings[0].score, 10);
  assert.equal((await f.request(`/activities/${id}/config`, saved, admin.cookie, 'PUT')).status, 409);
});

test('看图输入 Socket：多人提交、隐藏答案、截止拒绝、别名判分和原始导出', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const config = { ...defaultConfig(), quizFlow: 'timed' as const, quiz: [pictureQuestions()[7]] };
  await f.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify(config), f.activity.id);
  const first = await f.request(`/join/${f.activity.code}`, { employeeNo: '0001', nickname: '甲', avatar: 0 });
  const second = await f.request(`/join/${f.activity.code}`, { employeeNo: '0002', nickname: '乙', avatar: 1 });
  const a = await f.socket(first.cookie), b = await f.socket(second.cookie);
  const staff = { id: 'test', username: 'test', role: 'admin' as const, hash: 'test' }, page = randomUUID();
  const command = async (action: string) => {
    await f.engine.acquireHost(f.activity.id, staff, page);
    return await f.engine.command(f.activity.id, staff, page, randomUUID(), (await f.engine.activity(f.activity.id)).revision, action);
  };
  await command('prepare');
  let snap = (await f.request(`/activities/${f.activity.id}/snapshot`, undefined, first.cookie)).data;
  assert.equal(snap.match.round.image, undefined);
  assert.equal(JSON.stringify(snap).includes('脚踏车'), false);
  await command('open');
  const round = await f.engine.currentRound((await f.engine.currentMatch(f.activity.id)).id)!;
  const payload = { roundId: round.id, requestId: randomUUID(), answer: '单车' };
  const accepted = await emit(a.socket, 'answer-text', payload);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.data.correct, undefined);
  assert.deepEqual(await emit(a.socket, 'answer-text', payload), accepted);
  assert.equal((await emit(b.socket, 'answer-text', { ...payload, requestId: randomUUID(), answer: '汽车' })).ok, true);
  assert.equal((await emit(a.socket, 'answer', { roundId: round.id, requestId: randomUUID(), choice: 0 })).ok, false);
  assert.equal((await emit(a.socket, 'answer-text', { ...payload, requestId: randomUUID(), answer: '' })).ok, false);
  snap = (await f.request(`/activities/${f.activity.id}/snapshot`, undefined, second.cookie)).data;
  assert.equal(snap.match.round.myTextAnswer, '汽车');
  assert.equal(snap.match.round.myTextCorrect, undefined);
  assert.equal(snap.match.round.submitted, 2);
  assert.equal(JSON.stringify(snap).includes('单车'), false);
  await command('close');
  assert.equal((await emit(b.socket, 'answer-text', { ...payload, requestId: randomUUID(), answer: '自行车' })).ok, false);
  await command('reveal'); await command('settle');
  snap = (await f.request(`/activities/${f.activity.id}/snapshot`, undefined, first.cookie)).data;
  assert.equal(snap.match.round.myTextCorrect, true);
  assert.equal(snap.match.round.correctText, '自行车');
  assert.deepEqual(snap.match.rankings.map((row: any) => row.score), [10, 0]);
  const admin = await f.request('/login', { username: 'admin', password: 'test-only-password-123!' });
  const records = await f.request(`/activities/${f.activity.id}/records`, undefined, admin.cookie);
  assert.equal(records.data.textAnswers.length, 2);
  assert.equal(records.data.textAnswers.some((row: any) => row.answer === '单车'), true);
});

test('看图竞速 Socket：同时答对只认一人、只切一题；HTTP 手动跳题校验权限、题号及幂等', { timeout: 10000 }, async t => {
  const f = await setup(t), id = f.activity.id;
  await f.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify({
    ...defaultConfig(), quiz: pictureQuestions().slice(0, 2),
  }), id);
  const admin = await f.request('/login', { username: 'admin', password: 'test-only-password-123!' });
  const pageId = randomUUID();
  assert.equal((await f.request(`/activities/${id}/host-lock`, { pageId }, admin.cookie)).status, 200);
  const command = async (action: string, args = {}) => f.request(`/activities/${id}/command`, {
    pageId, requestId: randomUUID(), revision: (await f.engine.activity(id)).revision, action, args,
  }, admin.cookie);
  const joinedA = await f.request(`/join/${f.activity.code}`, { employeeNo: '0001', nickname: '先手甲', avatar: 0 });
  const joinedB = await f.request(`/join/${f.activity.code}`, { employeeNo: '0002', nickname: '先手乙', avatar: 1 });
  const a = await f.socket(joinedA.cookie), b = await f.socket(joinedB.cookie);
  assert.equal((await command('prepare')).status, 200);
  assert.equal((await command('open')).status, 200);
  const first = await f.engine.currentRound((await f.engine.currentMatch(id)).id)!;
  assert.equal(first.deadline, null);
  const payloadA = { roundId: first.id, requestId: randomUUID(), answer: '苹果' };
  const payloadB = { roundId: first.id, requestId: randomUUID(), answer: '苹 果' };
  const result = await Promise.all([emit(a.socket, 'answer-text', payloadA), emit(b.socket, 'answer-text', payloadB)]);
  assert.equal(result.filter(reply => reply.ok).length, 1);
  assert.equal(result.filter(reply => reply.ok && reply.data.correct).length, 1);
  assert.equal((await f.store.get("SELECT COUNT(*) AS n FROM submissions WHERE round_id=? AND kind='text'", first.id)).n, 1);
  let snap = (await f.request(`/activities/${id}/snapshot`, undefined, admin.cookie)).data;
  assert.equal(snap.match.round.index, 1);
  assert.equal(snap.match.round.status, 'open');
  assert.equal(snap.match.round.deadline, null);
  assert.equal(snap.match.rankings.filter((row: any) => row.score === 10).length, 1);
  assert.equal(snap.match.lastQuizResult.points, 10);
  assert.equal(snap.match.lastQuizResult.correctText, '苹果');
  assert.equal(snap.match.round.correctText, undefined);
  assert.equal(JSON.stringify(snap).includes('香蕉'), false);
  const winnerIndex = result[0].ok ? 0 : 1;
  const winner = winnerIndex === 0 ? a : b, winnerPayload = winnerIndex === 0 ? payloadA : payloadB;
  assert.deepEqual(await emit(winner.socket, 'answer-text', winnerPayload), result[winnerIndex]);
  assert.equal((await f.engine.currentRound((await f.engine.currentMatch(id)).id))!.ordinal, 1);
  assert.equal((await command('skip-question', { roundId: first.id })).status, 409);
  const second = await f.engine.currentRound((await f.engine.currentMatch(id)).id)!;
  const skip = { pageId, requestId: randomUUID(), revision: (await f.engine.activity(id)).revision, action: 'skip-question', args: { roundId: second.id } };
  assert.equal((await f.request(`/activities/${id}/command`, skip)).status, 401);
  assert.equal((await f.request(`/activities/${id}/command`, { ...skip, pageId: randomUUID() }, admin.cookie)).status, 403);
  assert.equal((await f.request(`/activities/${id}/command`, skip, admin.cookie)).status, 200);
  assert.equal((await f.request(`/activities/${id}/command`, skip, admin.cookie)).status, 200);
  snap = (await f.request(`/activities/${id}/snapshot`, undefined, admin.cookie)).data;
  assert.equal(snap.match.status, 'finished');
  assert.equal(snap.match.lastQuizResult.skipped, true);
  assert.equal(snap.match.lastQuizResult.correctText, '香蕉');
  assert.equal((await f.store.get('SELECT COUNT(*) AS n FROM rounds WHERE match_id=?', snap.match.id)).n, 2);
});

test('HTTP：工号并发领取只成功一次，Cookie 不暴露给脚本，重进不新增身份', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const replies = await Promise.all([
    f.request(`/join/${f.activity.code}`, { employeeNo: '0001', nickname: '小林', avatar: 0 }),
    f.request(`/join/${f.activity.code}`, { employeeNo: '0001', nickname: '小林', avatar: 0 }),
  ]);
  assert.deepEqual(replies.map(x => x.status).sort(), [200, 409]);
  const winner = replies.find(x => x.status === 200)!;
  assert.ok(winner.cookie.startsWith(playerCookie(f.activity.id)));
  assert.ok(winner.headers.getSetCookie().some(x => x.includes('HttpOnly') && x.includes('SameSite=Strict')));
  assert.equal((await f.request(`/join/${f.activity.code}`, undefined, winner.cookie)).data.hasCredential, true);
  assert.equal((await f.engine.snapshot(f.activity.id)).counts.admitted, 1);
  const noAuth = await f.request(`/activities/${f.activity.id}/snapshot`);
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.headers.get('cache-control'), 'no-store');
});
test('权限：主持人不能清除凭证、修改题库、发大屏密钥；跨源写操作拒绝', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const login = await f.request('/login', { username: 'host', password: 'test-only-host-123!' });
  assert.equal(login.status, 200);
  const denied = await f.request(`/activities/${f.activity.id}/revoke`, {}, login.cookie);
  assert.equal(denied.status, 403);
  assert.equal((await f.request(`/activities/${f.activity.id}/config`, undefined, login.cookie)).status, 403);
  assert.equal((await f.request(`/activities/${f.activity.id}/screen-key`, {}, login.cookie)).status, 403);
  assert.equal((await f.request('/logout', {}, login.cookie, 'POST', 'https://evil.example')).status, 403);
});
test('签名后台会话注销后旧 Cookie 立即失效', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const login = await f.request('/login', { username: 'admin', password: 'test-only-password-123!' });
  assert.equal((await f.request('/session', undefined, login.cookie)).data.username, 'admin');
  assert.equal((await f.request('/logout', {}, login.cookie, 'POST')).status, 200);
  assert.equal((await f.request('/session', undefined, login.cookie)).data, null);
});
test('真实 Socket：管理员清除后旧连接无法提交，重复清除不伤害新凭证，成绩不删除', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const joined = await f.request(`/join/${f.activity.code}`, { employeeNo: '0001', nickname: '玩家', avatar: 0 });
  const player = await f.socket(joined.cookie);
  assert.equal(player.response.ok, true);
  const duplicate = await f.socket(joined.cookie);
  assert.equal(duplicate.response.ok, false);
  const config = JSON.parse((await f.engine.activity(f.activity.id)).config); config.quiz = config.quiz.slice(0, 1);
  await f.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify(config), f.activity.id);
  const staffId = (await f.store.get("SELECT id FROM staff WHERE username='admin'")).id;
  const staff = { id: staffId, username: 'admin', role: 'admin' as const, hash: 'direct-test-session' };
  const hostPage = randomUUID();
  await f.engine.acquireHost(f.activity.id, staff, hostPage);
  const command = async (action: string) => await f.engine.command(f.activity.id, staff, hostPage, randomUUID(), (await f.engine.activity(f.activity.id)).revision, action);
  await command('prepare'); await command('open');
  const round = await f.engine.currentRound((await f.engine.currentMatch(f.activity.id)).id)!;
  assert.equal((await emit(player.socket, 'answer', { roundId: round.id, requestId: randomUUID(), choice: 3 })).ok, true);
  const admin = await f.request('/login', { username: 'admin', password: 'test-only-password-123!' });
  const p = await f.store.get('SELECT * FROM participants WHERE employee_no=? AND activity_id=?', '0001', f.activity.id);
  const data = { participantId: p.id, version: p.version, requestId: randomUUID(), reason: '测试换机' };
  assert.equal((await f.request(`/activities/${f.activity.id}/revoke`, data, admin.cookie)).status, 200);
  const stale = await emit(player.socket, 'answer', { roundId: round.id, requestId: randomUUID(), choice: 0 });
  assert.equal(stale.ok, false);
  const rejoined = await f.request(`/join/${f.activity.code}`, { employeeNo: '0001', nickname: '换机后', avatar: 1 });
  assert.equal(rejoined.status, 200);
  assert.equal((await f.request(`/activities/${f.activity.id}/revoke`, data, admin.cookie)).status, 200);
  assert.equal((await f.request(`/join/${f.activity.code}`, undefined, rejoined.cookie)).data.hasCredential, true);
  assert.equal((await f.store.get(`SELECT choice FROM submissions
    WHERE round_id=? AND participant_id=? AND kind='choice' AND item_index=0`, round.id, p.id)).choice, 3);
  assert.equal((await f.engine.snapshot(f.activity.id)).counts.admitted, 1);
});
test('活动结束后有效原凭证可以只读查看结果，但不能继续准备或提交', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const joined = await f.request(`/join/${f.activity.code}`, { employeeNo: '0001', nickname: '玩家', avatar: 0 });
  await f.store.run('UPDATE activities SET active=0,ended=1,join_open=0 WHERE id=?', f.activity.id);
  const result = await f.request(`/activities/${f.activity.id}/snapshot?view=player`, undefined, joined.cookie);
  assert.equal(result.status, 200);
  assert.equal(result.data.activity.ended, true);
  const player = await f.socket(joined.cookie);
  assert.equal(player.response.ok, true);
  assert.equal((await emit(player.socket, 'ready', { mode: 'click', rtt: 10 })).ok, false);
});
test('大屏：活动 ID 不授权，专属凭据只能读，轮换立即作废旧会话，不泄露隐藏答案', { timeout: 10000 }, async t => {
  const f = await setup(t);
  const admin = await f.request('/login', { username: 'admin', password: 'test-only-password-123!' });
  const link = await f.request(`/activities/${f.activity.id}/screen-key`, {}, admin.cookie);
  assert.equal(link.status, 200);
  const key = new URLSearchParams(new URL(link.data.url).hash.slice(1)).get('access');
  const screen = await f.request(`/activities/${f.activity.id}/screen-session`, { key });
  assert.equal(screen.status, 200);
  const reader = await f.socket(screen.cookie, 'screen');
  assert.equal(reader.response.ok, true);
  assert.equal((await f.request(`/activities/${f.activity.id}/roster`, undefined, screen.cookie)).status, 401);
  assert.equal((await emit(reader.socket, 'ready', { mode: 'motion', rtt: 10 })).ok, false);
  assert.equal((await f.request(`/activities/${f.activity.id}/snapshot`, undefined, screen.cookie)).status, 200);
  await f.request(`/activities/${f.activity.id}/screen-key`, {}, admin.cookie);
  assert.equal((await f.request(`/activities/${f.activity.id}/snapshot`, undefined, screen.cookie)).status, 401);
});
test('HTTP/Socket 翻牌：主持人选牌、提前推进，玩家和大屏仅收到当前已揭晓信息', { timeout: 10000 }, async t => {
  const f = await setup(t), id = f.activity.id;
  const admin = await f.request('/login', { username: 'admin', password: 'test-only-password-123!' });
  const host = await f.request('/login', { username: 'host', password: 'test-only-host-123!' });
  const joined = await f.request(`/join/${f.activity.code}`, { employeeNo: '0001', nickname: '猜牌同事', avatar: 0 });
  await f.request(`/join/${f.activity.code}`, { employeeNo: '0002', nickname: '未答同事', avatar: 1 });
  const player = await f.socket(joined.cookie);
  const link = await f.request(`/activities/${id}/screen-key`, {}, admin.cookie);
  const key = new URLSearchParams(new URL(link.data.url).hash.slice(1)).get('access');
  const screen = await f.request(`/activities/${id}/screen-session`, { key });
  const hostPage = randomUUID();
  assert.equal((await f.request(`/activities/${id}/host-lock`, { pageId: hostPage }, host.cookie)).status, 200);
  const command = async (action: string, args = {}, cookie = host.cookie) => {
    const snapshot = await f.request(`/activities/${id}/snapshot`, undefined, host.cookie);
    return f.request(`/activities/${id}/command`, { action, args, pageId: hostPage, requestId: randomUUID(),
      revision: snapshot.data.activity.revision }, cookie);
  };
  assert.equal((await command('prepare', { practice: true, kind: 'cards' })).status, 200);
  assert.equal((await command('select-card', { slot: 0 }, joined.cookie)).status, 401);
  assert.equal((await command('select-card', { slot: 0 }, screen.cookie)).status, 401);
  assert.equal((await command('select-card', { slot: 0 })).status, 200);
  assert.equal((await command('open')).status, 200);
  for (let stage = 0; stage < 3; stage++) {
    const round = await f.engine.currentRound((await f.engine.currentMatch(id)).id)!;
    const hidden = JSON.parse(round.payload);
    for (const cookie of [joined.cookie, screen.cookie, host.cookie]) {
      const snapshot = await f.request(`/activities/${id}/snapshot`, undefined, cookie);
      assert.equal(snapshot.status, 200);
      assert.equal(Object.hasOwn(snapshot.data.match.round, 'card'), false);
      assert.equal(Object.hasOwn(snapshot.data.match.round, 'answer'), false);
      assert.equal(snapshot.data.match.round.cardProgress.stageIndex, stage);
    }
    assert.equal((await emit(player.socket, 'answer', { roundId: round.id, requestId: randomUUID(), choice: hidden.answer })).ok, true);
    assert.equal((await command('reveal')).status, 200);
    for (const cookie of [joined.cookie, screen.cookie]) {
      const snapshot = (await f.request(`/activities/${id}/snapshot`, undefined, cookie)).data;
      assert.equal(snapshot.match.round.submitted, 1);
      assert.equal(snapshot.match.rosterCount, 2);
      assert.equal(snapshot.match.round.cardProgress.color, hidden.card.suit < 2 ? 'red' : 'black');
      assert.equal(Object.hasOwn(snapshot.match.round, 'card'), stage === 2);
      assert.equal(Object.hasOwn(snapshot.match.round.cardProgress, 'suit'), stage >= 1);
    }
    assert.equal((await emit(player.socket, 'answer', { roundId: round.id, requestId: randomUUID(), choice: hidden.answer })).ok, false);
    assert.equal((await command('settle')).status, 409);
    assert.equal((await command('next')).status, 200);
  }
  const next = (await f.request(`/activities/${id}/snapshot`, undefined, joined.cookie)).data;
  assert.equal(next.match.round.cardProgress.cardIndex, 1);
  assert.equal(next.match.round.cardProgress.selected, false);
  assert.equal(Object.hasOwn(next.match.round.cardProgress, 'color'), false);
  assert.equal(Object.hasOwn(next.match.round.cardProgress, 'suit'), false);
  assert.equal(next.match.rankings.find((p: any) => p.nickname === '猜牌同事').score, 30);
});
test('HTTP 配置：旧翻牌配置转换为三步待审核，拒绝删步或交换顺序', { timeout: 10000 }, async t => {
  const f = await setup(t), id = f.activity.id;
  const admin = await f.request('/login', { username: 'admin', password: 'test-only-password-123!' });
  const legacy = JSON.parse((await f.engine.activity(id)).config);
  delete legacy.cardFlow; legacy.contentReviewed = true;
  legacy.cards = [{ type: 'color', durationSec: 8, points: 100 }, { type: 'size', durationSec: 8, points: 100 }];
  await f.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify(legacy), id);
  const data = (await f.request(`/activities/${id}/config`, undefined, admin.cookie)).data;
  assert.equal(data.config.contentReviewed, false);
  assert.equal(data.config.cardFlow, 'progressive');
  assert.deepEqual(data.config.cards.map((spec: any) => spec.type), ['color', 'suit', 'rank']);
  const invalid = structuredClone(data);
  invalid.config.cards.reverse();
  assert.equal((await f.request(`/activities/${id}/config`, invalid, admin.cookie, 'PUT')).status, 400);
  invalid.config.cards.pop();
  assert.equal((await f.request(`/activities/${id}/config`, invalid, admin.cookie, 'PUT')).status, 400);
  assert.equal((await f.request(`/activities/${id}/config`, data, admin.cookie, 'PUT')).status, 200);
});
test('60 人同一网络可集中入场，不因共享 IP 被当作重复身份', { timeout: 15000 }, async t => {
  const f = await setup(t);
  const results = await Promise.all(Array.from({ length: 60 }, (_, i) => f.request(`/join/${f.activity.code}`, {
    employeeNo: String(i + 1).padStart(4, '0'), nickname: `同事${i + 1}`, avatar: i % 8,
  })));
  assert.equal(results.filter(x => x.status === 200).length, 60);
  assert.equal((await f.engine.snapshot(f.activity.id)).counts.admitted, 60);
});
