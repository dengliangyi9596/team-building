import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Engine, compareRankings, drawCards, normalizeEmployee, roundedTime } from '../src/server/engine.js';
import { playerSession, type Staff } from '../src/server/security.js';
import type { GameKind, Ranking } from '../src/shared/types.js';
import { defaultConfig } from '../src/server/seeds.js';
import { normalizeQuizAnswer, pictureQuestions } from '../src/shared/quiz.js';
import { connectTestStore, createTestStore } from './support/tidb.js';

const host: Staff = { id: 'staff', username: '主持人', role: 'host', hash: 'staff-session' };
async function fixture(recover = false) {
  const store = await createTestStore();
  let now = 1_800_000_000_000;
  const engine = await Engine.create(store, () => now, recover);
  const a = await engine.createActivity('测试活动', true);
  // Existing regression cases explicitly exercise legacy multiple-choice matches.
  await store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify(defaultConfig()), a.id);
  const id = a.id, page = randomUUID();
  await engine.importRoster(id, Array.from({ length: 30 }, (_, i) => ({ employeeNo: String(i + 1).padStart(4, '0') })), 'admin');
  async function claim(n: number) { return await engine.claim(a.code, String(n).padStart(4, '0'), `玩家${n}`, n % 8, ''); }
  async function command(action: string, args: any = {}, requestId = randomUUID()) {
    await engine.acquireHost(id, host, page);
    return await engine.command(id, host, page, requestId, (await engine.activity(id)).revision, action, args);
  }
  async function jump(ms: number) { now += ms; await engine.tick(); }
  async function configure(kind: GameKind = 'quiz') {
    const config = JSON.parse((await engine.activity(id)).config);
    config.quiz = config.quiz.slice(0, 1);
    await store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify(config), id);
    return kind;
  }
  return { store, engine, a, id, page, claim, command, jump, configure, get now() { return now; } };
}

test('工号规范化保留前导零；活动内唯一，跨活动独立', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  assert.equal(normalizeEmployee(' ０００１ '), '0001');
  const first = await f.claim(1);
  assert.ok(first.credential.length >= 40);
  await assert.rejects(() => f.claim(1), /已领取/);
  const a2 = await f.engine.createActivity('第二活动', true);
  await f.engine.importRoster(a2.id, [{ employeeNo: '0001' }], 'admin');
  assert.ok((await f.engine.claim(a2.code, '0001', '同一个人', 0, '')).credential);
});

test('看图输入：全员提交，按正确答案与用时排名，不锁定首位提交者', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const config = { ...defaultConfig(), quizFlow: 'timed' as const, quiz: [pictureQuestions()[0]] };
  await f.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify(config), f.id);
  const first = await f.claim(1), second = await f.claim(2), wrong = await f.claim(3);
  await f.command('prepare');
  const before = (await f.engine.snapshot(f.id, first.participantId)).match!.round!;
  assert.equal(before.input, 'text');
  assert.equal(before.image, undefined);
  assert.equal(before.correctText, undefined);
  assert.equal(JSON.stringify(before).includes('苹果'), false);
  await f.command('open');
  const r = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  await f.jump(1000);
  await f.engine.answerText(f.id, first.participantId, r.id, randomUUID(), '苹 果');
  await f.jump(500);
  await f.engine.answerText(f.id, second.participantId, r.id, randomUUID(), '苹果');
  await f.engine.answerText(f.id, wrong.participantId, r.id, randomUUID(), '香蕉');
  const live = (await f.engine.snapshot(f.id, first.participantId)).match!.round!;
  assert.equal(live.submitted, 3);
  assert.equal(live.myTextAnswer, '苹 果');
  assert.equal(live.myTextCorrect, undefined);
  assert.equal(live.correctText, undefined);
  assert.equal(live.image, '/quiz-images/01.svg');
  const publicSnapshot = (await f.engine.snapshot(f.id)).match!.round!;
  assert.equal(publicSnapshot.myTextAnswer, undefined);
  assert.equal(Object.hasOwn(publicSnapshot, 'acceptedAnswers'), false);
  await f.command('close'); await f.command('reveal'); await f.command('settle');
  const result = await f.engine.snapshot(f.id, first.participantId);
  assert.equal(result.match!.round!.correctText, '苹果');
  assert.equal(result.match!.round!.myTextCorrect, true);
  assert.deepEqual(result.match!.rankings.map(p => [p.participantId, p.score, p.timeMs]),
    [[first.participantId, 10, 1000], [second.participantId, 10, 1500], [wrong.participantId, 0, 0]]);
});

test('看图输入：等价重发不改计时，实际改答重计，截止与作废不计分', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const q = { ...pictureQuestions()[0], acceptedAnswers: ['自行车', '单车', 'Bike'] };
  await f.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify({ ...defaultConfig(), quizFlow: 'timed', quiz: [q] }), f.id);
  const p = await f.claim(1);
  await f.command('prepare'); await f.command('open');
  const r = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  await f.jump(1000);
  const accepted = await f.engine.answerText(f.id, p.participantId, r.id, randomUUID(), 'ＢＩＫＥ');
  await f.jump(400);
  assert.deepEqual(await f.engine.answerText(f.id, p.participantId, r.id, randomUUID(), ' bike '), accepted);
  await f.jump(400);
  const changed = await f.engine.answerText(f.id, p.participantId, r.id, randomUUID(), '单车');
  assert.ok(changed.seq > accepted.seq);
  await assert.rejects(() => f.engine.answer(f.id, p.participantId, r.id, randomUUID(), 0), /输入框/);
  await assert.rejects(() => f.engine.answerText(f.id, p.participantId, r.id, randomUUID(), '  '), /请输入/);
  await assert.rejects(() => f.engine.answerText(f.id, p.participantId, r.id, randomUUID(), 'a'.repeat(81)), /80/);
  await f.command('close');
  await assert.rejects(() => f.engine.answerText(f.id, p.participantId, r.id, randomUUID(), '自行车'), /截止/);
  await f.command('reveal');
  assert.equal((await f.engine.snapshot(f.id, p.participantId)).match!.round!.myTextCorrect, true);
  assert.equal((await f.engine.snapshot(f.id)).match!.rankings[0].timeMs, 1800);
  await f.command('void-round', { reason: '测试作废' });
  assert.equal((await f.engine.snapshot(f.id)).match!.rankings[0].score, 0);
});

test('看图输入：新活动默认图片题，历史选择题及精确判题规则保留', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const activity = await f.engine.createActivity('新建看图活动', true);
  assert.equal((await f.engine.activityConfig(activity.id)).quiz.length, 8);
  assert.equal((await f.engine.activityConfig(activity.id)).quiz.every(q => q.input === 'text'), true);
  assert.equal((await f.engine.activityConfig(f.id)).quiz[0].input, undefined);
  assert.equal(normalizeQuizAnswer(' Ａｐｐｌｅ　'), 'apple');
  assert.notEqual(normalizeQuizAnswer('苹果手机'), normalizeQuizAnswer('苹果'));
});

test('看图输入：图片、文字答案与已结算成绩在数据库重开后保留', async t => {
  const f = await fixture(), imageId = randomUUID(), imageBytes = Buffer.from([137, 80, 78, 71]);
  let originalOpen = true;
  t.after(async () => { if (originalOpen) await f.store.close(); });
  const question = { ...pictureQuestions()[0], image: `/api/activities/${f.id}/images/${imageId}` };
  await f.store.run('INSERT INTO quiz_images VALUES(?,?,?,?,?)', imageId, f.id, 'image/png', imageBytes, f.now);
  await f.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify({ ...defaultConfig(), quizFlow: 'timed', quiz: [question] }), f.id);
  const p = await f.claim(1);
  await f.command('prepare'); await f.command('open'); await f.jump(1500);
  await f.engine.answerText(f.id, p.participantId, (await f.engine.currentRound((await f.engine.currentMatch(f.id)).id))!.id, randomUUID(), '苹果');
  await f.command('close'); await f.command('reveal'); await f.command('settle');
  await f.store.close();
  originalOpen = false;
  const reopened = await connectTestStore();
  t.after(async () => { await reopened.close(); });
  const engine = await Engine.create(reopened);
  const snapshot = await engine.snapshot(f.id, p.participantId);
  assert.equal(snapshot.match!.round!.myTextAnswer, '苹果');
  assert.equal(snapshot.match!.round!.image, question.image);
  assert.equal(snapshot.match!.rankings[0].timeMs, 1500);
  assert.equal(snapshot.match!.rankings[0].score, 10);
  assert.deepEqual((await reopened.get('SELECT bytes FROM quiz_images WHERE id=?', imageId)).bytes, imageBytes);
});
test('看图竞速：无倒计时，答错继续，首位答对立即计分并开放下一题', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.store.run('UPDATE activities SET config=? WHERE id=?',
    JSON.stringify({ ...defaultConfig(), quiz: pictureQuestions().slice(0, 2) }), f.id);
  const a = await f.claim(1), b = await f.claim(2);
  await f.command('prepare'); await f.command('open');
  const first = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  assert.equal(first.deadline, null);
  assert.equal((await f.engine.snapshot(f.id)).match!.quizFlow, 'first-correct');
  await f.jump(60 * 60 * 1000);
  assert.equal((await f.engine.currentRound((await f.engine.currentMatch(f.id)).id))!.status, 'open');
  const wrong = await f.engine.answerText(f.id, a.participantId, first.id, randomUUID(), '香蕉');
  assert.equal(wrong.correct, false);
  assert.equal((await f.engine.currentRound((await f.engine.currentMatch(f.id)).id))!.id, first.id);
  const request = randomUUID();
  const win = await f.engine.answerText(f.id, a.participantId, first.id, request, '苹 果');
  assert.equal(win.correct, true);
  const second = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  assert.notEqual(second.id, first.id);
  assert.equal(second.ordinal, 1); assert.equal(second.status, 'open'); assert.equal(second.deadline, null);
  assert.deepEqual(await f.engine.answerText(f.id, a.participantId, first.id, request, '苹 果'), win);
  assert.equal((await f.engine.currentRound((await f.engine.currentMatch(f.id)).id))!.id, second.id);
  await assert.rejects(() => f.engine.answerText(f.id, b.participantId, first.id, randomUUID(), '苹果'), /截止/);
  const snapshot = await f.engine.snapshot(f.id);
  assert.equal(snapshot.match!.rankings.find(p => p.participantId === a.participantId)!.score, 10);
  assert.equal(snapshot.match!.lastQuizResult!.winner!.participantId, a.participantId);
  assert.equal(snapshot.match!.lastQuizResult!.correctText, '苹果');
  assert.equal(snapshot.match!.round!.correctText, undefined);
  await f.jump(1000);
  await f.engine.answerText(f.id, b.participantId, second.id, randomUUID(), '香蕉');
  const finished = (await f.engine.snapshot(f.id)).match!;
  assert.equal(finished.status, 'finished');
  assert.equal(finished.rankings.filter(p => p.score === 10).length, 2);
  assert.equal(finished.lastQuizResult!.winner!.participantId, b.participantId);
  assert.equal((await f.store.get("SELECT COUNT(*) AS n FROM rounds WHERE match_id=?", finished.id)).n, 2);
});

test('看图竞速：手动切题幂等、拒绝旧题操作，跳过末题自动结算且不乱发奖', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.store.run('UPDATE activities SET config=? WHERE id=?',
    JSON.stringify({ ...defaultConfig(), quiz: pictureQuestions().slice(0, 2) }), f.id);
  await f.claim(1);
  await f.command('prepare'); await f.command('open');
  const first = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  await assert.rejects(() => f.command('close'), /手动切题/);
  await assert.rejects(() => f.command('void-round', { reason: '作废' }), /手动切题/);
  const requestId = randomUUID(), revision = (await f.engine.activity(f.id)).revision;
  await f.engine.acquireHost(f.id, host, f.page);
  const result = await f.engine.command(f.id, host, f.page, requestId, revision, 'skip-question', { roundId: first.id });
  assert.deepEqual(await f.engine.command(f.id, host, f.page, requestId, revision, 'skip-question', { roundId: first.id }), result);
  const second = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  assert.equal(second.ordinal, 1);
  assert.equal((await f.engine.snapshot(f.id)).match!.lastQuizResult!.skipped, true);
  await assert.rejects(() => f.command('skip-question', { roundId: first.id }), /题目已经变化/);
  await f.command('skip-question', { roundId: second.id });
  const finished = (await f.engine.snapshot(f.id)).match!;
  assert.equal(finished.status, 'finished');
  assert.equal(finished.rankings.every(row => row.score === 0), true);
  await assert.rejects(() => f.command('award'), /人数不足/);
});

test('看图竞速：答对与手动切题互斥，迟到体验者不抢占正式题目', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.store.run('UPDATE activities SET config=? WHERE id=?',
    JSON.stringify({ ...defaultConfig(), quiz: pictureQuestions().slice(0, 2) }), f.id);
  const contestant = await f.claim(1);
  await f.command('prepare'); await f.command('open');
  const first = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  const late = await f.claim(2);
  const experience = await f.engine.answerText(f.id, late.participantId, first.id, randomUUID(), '苹果');
  assert.equal(experience.correct, true);
  assert.equal(experience.competing, false);
  assert.equal((await f.engine.currentRound((await f.engine.currentMatch(f.id)).id))!.id, first.id);
  const revision = (await f.engine.activity(f.id)).revision;
  await f.engine.answerText(f.id, contestant.participantId, first.id, randomUUID(), '苹果');
  await assert.rejects(() => f.engine.command(f.id, host, f.page, randomUUID(), revision, 'skip-question', { roundId: first.id }), /状态已经变化/);
  assert.equal((await f.engine.currentRound((await f.engine.currentMatch(f.id)).id))!.ordinal, 1);
  assert.equal((await f.engine.snapshot(f.id)).match!.rankings.find(row => row.participantId === late.participantId)!.score, 0);
});

test('看图竞速：最后一题自动结算后仍按固定奖池确认颁奖', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const questions = pictureQuestions().slice(0, 5);
  await f.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify({ ...defaultConfig(), quiz: questions }), f.id);
  const players = [];
  for (let index = 0; index < questions.length; index++) players.push(await f.claim(index + 1));
  await f.command('prepare'); await f.command('open');
  for (const [index, question] of questions.entries()) {
    const round = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
    await f.jump((index + 1) * 100);
    await f.engine.answerText(f.id, players[index].participantId, round.id, randomUUID(), question.acceptedAnswers![0]);
  }
  assert.equal((await f.engine.snapshot(f.id)).match!.status, 'finished');
  assert.equal((await f.engine.snapshot(f.id)).prizes.length, 0);
  await f.command('award');
  assert.deepEqual((await f.engine.snapshot(f.id)).prizes.map(prize => prize.tier).sort(), [2, 3, 3, 3, 3]);
});

test('看图竞速：重开数据库保留上一题胜者，无时限的进行中题目仍标记中断', async t => {
  const f = await fixture();
  let originalOpen = true;
  t.after(async () => { if (originalOpen) await f.store.close(); });
  await f.store.run('UPDATE activities SET config=? WHERE id=?',
    JSON.stringify({ ...defaultConfig(), quiz: pictureQuestions().slice(0, 2) }), f.id);
  const player = await f.claim(1);
  await f.command('prepare'); await f.command('open');
  const first = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  await f.engine.answerText(f.id, player.participantId, first.id, randomUUID(), '苹果');
  await f.store.close();
  originalOpen = false;
  const store = await connectTestStore();
  t.after(async () => { await store.close(); });
  const engine = await Engine.create(store);
  const snapshot = await engine.snapshot(f.id);
  assert.equal(snapshot.match!.status, 'interrupted');
  assert.equal(snapshot.match!.round!.status, 'interrupted');
  assert.equal(snapshot.match!.lastQuizResult!.winner!.participantId, player.participantId);
  assert.equal(snapshot.match!.rankings[0].score, 10);
  await assert.rejects(() => engine.answerText(f.id, player.participantId, snapshot.match!.round!.id, randomUUID(), '香蕉'), /尚未开始|截止/);
});

test('10 分规则不改变旧看图竞速的后续题目和历史得分提示', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify({
    ...defaultConfig(), quiz: pictureQuestions().slice(0, 2),
  }), f.id);
  const p = await f.claim(1);
  await f.command('prepare');
  const match = await f.engine.currentMatch(f.id), oldConfig = JSON.parse(match.config);
  delete oldConfig.quizPoints;
  await f.store.run('UPDATE matches SET config=? WHERE id=?', JSON.stringify(oldConfig), match.id);
  const first = await f.engine.currentRound(match.id)!, firstPayload = JSON.parse(first.payload);
  firstPayload.points = 100;
  await f.store.run('UPDATE rounds SET payload=? WHERE id=?', JSON.stringify(firstPayload), first.id);
  await f.command('open');
  await f.engine.answerText(f.id, p.participantId, first.id, randomUUID(), '苹果');
  let snapshot = await f.engine.snapshot(f.id);
  assert.equal(snapshot.match!.lastQuizResult!.points, 100);
  assert.equal(snapshot.match!.round!.points, 100);
  assert.equal(snapshot.match!.rankings[0].score, 100);
  assert.equal((await f.engine.activityConfig(f.id)).quizPoints, 10);
  await f.engine.answerText(f.id, p.participantId, snapshot.match!.round!.id, randomUUID(), '香蕉');
  snapshot = await f.engine.snapshot(f.id);
  assert.equal(snapshot.match!.status, 'finished');
  assert.equal(snapshot.match!.rankings[0].score, 200);
});

test('10 分规则不改变已经准备的旧翻牌局，每步仍按冻结分值计分', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const p = await f.claim(1);
  await f.command('prepare', { practice: true, kind: 'cards' });
  const match = await f.engine.currentMatch(f.id), oldConfig = JSON.parse(match.config);
  oldConfig.cards.forEach((spec: { points: number }) => { spec.points = 100; });
  await f.store.run('UPDATE matches SET config=? WHERE id=?', JSON.stringify(oldConfig), match.id);
  await f.command('select-card', { slot: 0 }); await f.command('open');
  const first = await f.engine.currentRound(match.id)!;
  await f.engine.answer(f.id, p.participantId, first.id, randomUUID(), JSON.parse(first.payload).answer);
  await f.command('reveal'); await f.command('next');
  const second = await f.engine.currentRound(match.id)!;
  assert.equal((await f.engine.snapshot(f.id)).match!.round!.points, 100);
  assert.equal((await f.engine.activityConfig(f.id)).cards.every(spec => spec.points === 10), true);
  await f.engine.answer(f.id, p.participantId, second.id, randomUUID(), JSON.parse(second.payload).answer);
  await f.command('reveal');
  assert.equal((await f.engine.snapshot(f.id)).match!.rankings[0].score, 200);
});

test('一个浏览器携带现有凭证不能再领取其他工号', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const one = await f.claim(1);
  await assert.rejects(() => f.engine.claim(f.a.code, '0002', '另一个人', 0, one.credential), /原身份/);
});
test('管理员清除是幂等的，不误清新凭证，保留同一参赛者与入场人数', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const old = await f.claim(1);
  const p = await f.store.get('SELECT * FROM participants WHERE id=?', old.participantId);
  const requestId = randomUUID();
  await f.engine.revoke(f.id, p.id, p.version, requestId, '手机没电', 'admin');
  assert.equal(await playerSession(f.store, f.id, old.credential, f.now), undefined);
  const next = await f.claim(1);
  assert.equal(next.participantId, old.participantId);
  await f.engine.revoke(f.id, p.id, p.version, requestId, '手机没电', 'admin');
  assert.ok(await playerSession(f.store, f.id, next.credential, f.now));
  assert.equal((await f.engine.snapshot(f.id)).counts.admitted, 1);
  await assert.rejects(() => f.engine.revoke(f.id, p.id, p.version, randomUUID(), '旧页面请求', 'admin'), /已经变化/);
});
test('凭证过期、掉线或服务重启不会自动释放工号；TiDB 持久保存', async t => {
  const f = await fixture();
  let originalOpen = true;
  t.after(async () => { if (originalOpen) await f.store.close(); });
  const old = await f.claim(1);
  assert.ok(await playerSession(f.store, f.id, old.credential, f.now));
  assert.equal(await playerSession(f.store, f.id, old.credential, f.now + 24 * 60 * 60_000 + 1), undefined);
  const code = f.a.code; await f.store.close();
  originalOpen = false;
  const store = await connectTestStore();
  t.after(async () => { await store.close(); });
  const engine = await Engine.create(store);
  await assert.rejects(() => engine.claim(code, '0001', '原玩家', 0, ''), /已领取/);
});
test('同一凭证只允许一个操作页面，同 pageId 不允许另一个 socket 提交', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  f.engine.acquirePage('hash', 'page1', 'socket1', 'p1', f.id);
  assert.throws(() => f.engine.acquirePage('hash', 'page2', 'socket2', 'p1', f.id), /已有操作页面/);
  assert.throws(() => f.engine.requirePage('hash', 'page1', 'socket2'), /没有操作权/);
  f.engine.releasePage('socket1');
  f.engine.acquirePage('hash', 'page2', 'socket2', 'p1', f.id);
  f.engine.requirePage('hash', 'page2', 'socket2');
});
test('关闭加入只阻止新领取，不影响原凭证', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const p = await f.claim(1);
  await f.store.run('UPDATE activities SET join_open=0 WHERE id=?', f.id);
  assert.ok(await playerSession(f.store, f.id, p.credential, f.now));
  await assert.rejects(() => f.claim(2), /未开放/);
});
test('重复答案不改变时间与序号，实际改选重新计时；0.1 秒排序和展示一致', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.configure(); const p = await f.claim(1);
  await f.command('prepare'); await f.command('open');
  const r = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  await f.jump(1245);
  const first = await f.engine.answer(f.id, p.participantId, r.id, randomUUID(), 2);
  await f.jump(400);
  const duplicate = await f.engine.answer(f.id, p.participantId, r.id, randomUUID(), 2);
  assert.deepEqual(duplicate, first);
  await f.jump(210);
  const changed = await f.engine.answer(f.id, p.participantId, r.id, randomUUID(), 3);
  assert.ok(changed.seq > first.seq);
  await f.command('close'); await f.command('reveal'); await f.command('settle');
  const rank = (await f.engine.snapshot(f.id)).match!.rankings[0];
  assert.equal(rank.score, 10); assert.equal(rank.timeMs, 1900);
  assert.equal(rank.receiveSeq, changed.seq);
  const saved = (await f.engine.snapshot(f.id)).match!.rankings;
  assert.deepEqual((await f.engine.snapshot(f.id)).match!.rankings, saved);
  assert.equal(roundedTime(1250), 1300);
});
test('答题截止由服务端判定，未揭晓不包含答案与解析', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.configure(); const p = await f.claim(1); await f.command('prepare'); await f.command('open');
  const snap = await f.engine.snapshot(f.id, p.participantId);
  assert.equal(Object.hasOwn(snap.match!.round!, 'answer'), false);
  assert.equal(Object.hasOwn(snap.match!.round!, 'explanation'), false);
  await f.jump(15000);
  assert.equal((await f.engine.snapshot(f.id)).match!.round!.status, 'locked');
  await assert.rejects(() => f.engine.answer(f.id, p.participantId, snap.match!.round!.id, randomUUID(), 3), /截止/);
});
test('第一题冻结名单，迟到者可作答但没有本局正式奖资格', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.configure(); await f.claim(1); await f.command('prepare'); await f.command('open');
  const late = await f.claim(2);
  const r = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  await f.jump(2000); await f.engine.answer(f.id, late.participantId, r.id, randomUUID(), 3);
  await f.command('close'); await f.command('reveal'); await f.command('settle');
  assert.equal((await f.engine.snapshot(f.id)).match!.rankings.find(x => x.participantId === late.participantId)!.eligible, false);
});
test('翻牌体验完整执行两张六步，同牌递进揭晓、未答可推进，累计两张成绩', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const player = await f.claim(1), absent = await f.claim(2);
  await f.command('prepare', { practice: true, kind: 'cards' });
  assert.equal((await f.engine.snapshot(f.id)).match!.roundCount, 6);
  await assert.rejects(() => f.command('open'), /先选定/);
  await assert.rejects(() => f.command('next'), /先揭晓/);
  await assert.rejects(() => f.command('select-card', { slot: -1 }), /有效的背面牌/);
  const cards: any[] = [];
  for (let index = 0; index < 6; index++) {
    const stage = index % 3;
    if (stage === 0) {
      const before = (await f.engine.snapshot(f.id)).match!.round!;
      assert.equal(before.cardProgress!.selected, false);
      assert.equal(Object.hasOwn(before.cardProgress!, 'availablePicks'), false);
      const hostView = (await f.engine.snapshot(f.id, undefined, host, f.page)).match!.round!;
      assert.equal(hostView.cardProgress!.availablePicks!.length, index === 0 ? 52 : 51);
      if (index === 3) await assert.rejects(() => f.command('select-card', { slot: 0 }), /已经猜过/);
      await f.command('select-card', { slot: index });
      await assert.rejects(() => f.command('select-card', { slot: index + 1 }), /已经选定/);
      await f.command('open');
    }
    const match = await f.engine.currentMatch(f.id), r = await f.engine.currentRound(match.id)!;
    const payload = JSON.parse(r.payload);
    const before = (await f.engine.snapshot(f.id, player.participantId)).match!.round!;
    assert.equal(before.status, 'open');
    assert.equal(before.index, index);
    assert.equal(Object.hasOwn(before, 'card'), false);
    assert.equal(Object.hasOwn(before, 'answer'), false);
    assert.equal(Object.hasOwn(before, 'explanation'), false);
    assert.equal(before.cardProgress!.cardIndex, Math.floor(index / 3));
    assert.equal(before.cardProgress!.stageIndex, stage);
    if (stage === 0) {
      assert.equal(Object.hasOwn(before.cardProgress!, 'color'), false);
      assert.equal(Object.hasOwn(before.cardProgress!, 'suit'), false);
      cards.push(payload.card);
    } else {
      assert.deepEqual(payload.card, cards[Math.floor(index / 3)]);
      assert.equal(before.cardProgress!.color, payload.card.suit < 2 ? 'red' : 'black');
      if (stage === 1) {
        assert.deepEqual(before.options, payload.card.suit < 2 ? ['红桃 ♥', '方块 ♦'] : ['梅花 ♣', '黑桃 ♠']);
        assert.equal(Object.hasOwn(before.cardProgress!, 'suit'), false);
      } else assert.equal(before.cardProgress!.suit, payload.card.suit);
    }
    await f.jump(1000);
    await f.engine.answer(f.id, player.participantId, r.id, randomUUID(), payload.answer);
    assert.equal((await f.engine.snapshot(f.id)).match!.round!.status, 'open');
    // Only one of two participants answered; reveal is allowed before the timer expires.
    await f.command('reveal');
    const revealed = (await f.engine.snapshot(f.id, absent.participantId)).match!.round!;
    assert.equal(revealed.submitted, 1);
    assert.equal(revealed.myAnswer, undefined);
    assert.equal(revealed.status, 'revealed');
    assert.equal(revealed.answer, payload.answer);
    assert.equal(revealed.cardProgress!.color, payload.card.suit < 2 ? 'red' : 'black');
    assert.equal(Object.hasOwn(revealed, 'card'), stage === 2);
    if (stage === 2) assert.deepEqual(revealed.card, payload.card);
    await assert.rejects(() => f.engine.answer(f.id, absent.participantId, r.id, randomUUID(), payload.answer), /截止/);
    const ranking = (await f.engine.snapshot(f.id)).match!.rankings.find(p => p.participantId === player.participantId)!;
    assert.equal(ranking.score, (index + 1) * 10);
    assert.equal(ranking.timeMs, (index + 1) * 1000);
    if (index < 5) {
      await assert.rejects(() => f.command('settle'), /尚未完成全部/);
      await f.command('next');
      await assert.rejects(() => f.engine.answer(f.id, absent.participantId, r.id, randomUUID(), payload.answer), /截止/);
    }
  }
  assert.notDeepEqual(cards[0], cards[1]);
  await f.command('settle');
  assert.equal((await f.engine.snapshot(f.id)).match!.status, 'finished');
  assert.ok((await f.engine.snapshot(f.id)).match!.rankings.every(p => !p.eligible));
  assert.equal((await f.engine.snapshot(f.id)).match!.rankings.find(p => p.participantId === absent.participantId)!.score, 0);
  await assert.rejects(() => f.command('award'), /正式比赛/);
});
test('翻牌选牌与揭晓指令幂等；倒计时只截止，不自动揭晓或推进', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.claim(1); await f.command('prepare', { practice: true, kind: 'cards' });
  const revision = (await f.engine.activity(f.id)).revision, requestId = randomUUID();
  await f.engine.command(f.id, host, f.page, requestId, revision, 'select-card', { slot: 5 });
  await f.engine.command(f.id, host, f.page, requestId, revision, 'select-card', { slot: 5 });
  const match = await f.engine.currentMatch(f.id);
  assert.deepEqual(JSON.parse((await f.store.get('SELECT selections FROM matches WHERE id=?', match.id)).selections), [5]);
  const card = JSON.parse((await f.engine.currentRound(match.id))!.payload).card;
  await Engine.create(f.store, () => f.now);
  assert.deepEqual(JSON.parse((await f.engine.currentRound(match.id))!.payload).card, card);
  await f.command('open'); await f.jump(8000);
  assert.equal((await f.engine.snapshot(f.id)).match!.round!.status, 'locked');
  assert.equal((await f.engine.snapshot(f.id)).match!.round!.index, 0);
  assert.equal(Object.hasOwn((await f.engine.snapshot(f.id)).match!.round!, 'card'), false);
  assert.equal(Object.hasOwn((await f.engine.snapshot(f.id)).match!.round!.cardProgress!, 'color'), false);
  const revealRevision = (await f.engine.activity(f.id)).revision, revealId = randomUUID();
  await f.engine.command(f.id, host, f.page, revealId, revealRevision, 'reveal');
  await f.engine.command(f.id, host, f.page, revealId, revealRevision, 'reveal');
  assert.equal((await f.store.get('SELECT COUNT(*) AS n FROM rounds WHERE match_id=?', match.id)).n, 1);
  await f.command('void-round', { reason: '本步测试作废' }); await f.command('next');
  assert.equal((await f.engine.snapshot(f.id)).match!.round!.cardProgress!.stage, 'suit');
  assert.deepEqual(JSON.parse((await f.engine.currentRound(match.id))!.payload).card, card);
});
test('旧活动配置用于新局时升级六步；旧比赛与成绩保持原规则', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const config = JSON.parse((await f.engine.activity(f.id)).config);
  delete config.cardFlow;
  config.cards = [{ type: 'color', durationSec: 5, points: 200 }, { type: 'suit', durationSec: 8, points: 100 },
    { type: 'size', durationSec: 8, points: 100 }, { type: 'color', durationSec: 8, points: 100 }];
  config.contentReviewed = true;
  await f.store.run('UPDATE activities SET config=? WHERE id=?', JSON.stringify(config), f.id);
  assert.equal((await f.engine.activityConfig(f.id)).contentReviewed, false);
  assert.deepEqual((await f.engine.activityConfig(f.id)).cards.map(spec => spec.type), ['color', 'suit', 'rank']);
  assert.equal((await f.engine.activityConfig(f.id)).cards[0].points, 10);
  assert.equal(JSON.parse((await f.engine.activity(f.id)).config).cards[0].points, 200);
  await f.claim(1); await f.command('prepare', { practice: true, kind: 'cards' });
  const match = await f.engine.currentMatch(f.id);
  assert.equal((await f.engine.snapshot(f.id)).match!.roundCount, 6);
  // Simulate a persisted pre-upgrade match, as found in an existing database.
  await f.store.run('UPDATE matches SET config=? WHERE id=?', JSON.stringify(config), match.id);
  const payload = { ...config.cards[0], ...drawCards('color'), prompt: '红黑' };
  await f.store.run('UPDATE rounds SET payload=? WHERE match_id=?', JSON.stringify(payload), match.id);
  assert.equal((await f.engine.snapshot(f.id)).match!.roundCount, 1);
  assert.equal(Object.hasOwn((await f.engine.snapshot(f.id)).match!.round!, 'cardProgress'), false);
  await f.command('open'); await f.jump(5000); await f.command('reveal'); await f.command('settle');
  assert.deepEqual((await f.engine.snapshot(f.id)).match!.round!.card, payload.card);
  const oldResult = (await f.engine.currentMatch(f.id)).result;
  await f.command('prepare', { practice: true, kind: 'cards' });
  assert.equal((await f.engine.snapshot(f.id)).match!.roundCount, 6);
  assert.equal((await f.store.get('SELECT result FROM matches WHERE id=?', match.id)).result, oldResult);
  assert.deepEqual(JSON.parse((await f.engine.activity(f.id)).config), config);
});
test('猜大小的两张牌不是同一张实体牌；花色及红黑映射正确', async () => {
  for (let i = 0; i < 100; i++) {
    const size = drawCards('size');
    assert.notDeepEqual(size.card, size.base);
    assert.equal(size.answer, size.card.rank > size.base!.rank ? 0 : size.card.rank < size.base!.rank ? 1 : 2);
    const color = drawCards('color');
    assert.equal(color.answer, color.card.suit < 2 ? 0 : 1);
  }
});
test('摇动仅在统一窗口计分，序号去重，频率与相对时间校验，点击不混入领奖', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const p = await f.claim(1), click = await f.claim(2);
  await f.command('prepare', { practice: true, kind: 'shake' });
  await f.engine.setReady(f.id, p.participantId, 'motion', 20);
  await f.engine.setReady(f.id, click.participantId, 'click', 20);
  await f.command('open');
  const r = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  await assert.rejects(() => f.engine.shake(f.id, p.participantId, r.id, randomUUID(), [{ index: 1, relativeMs: 0 }]), /尚未开始/);
  await f.jump(3500);
  const batch = [{ index: 1, relativeMs: 100 }, { index: 2, relativeMs: 300 }];
  assert.equal((await f.engine.shake(f.id, p.participantId, r.id, randomUUID(), batch)).count, 2);
  const before = await f.store.get(`SELECT COUNT(*) AS count,MAX(seq) AS seq FROM submissions
    WHERE round_id=? AND kind='shake'`, r.id);
  await f.engine.shake(f.id, p.participantId, r.id, randomUUID(), batch);
  const after = await f.store.get(`SELECT COUNT(*) AS count,MAX(seq) AS seq FROM submissions
    WHERE round_id=? AND kind='shake'`, r.id);
  assert.equal(after.count, before.count);
  assert.equal(after.seq, before.seq);
  await assert.rejects(() => f.engine.shake(f.id, p.participantId, r.id, randomUUID(), [{ index: 3, relativeMs: 320 }]), /频率/);
  await f.jump(5000);
  assert.equal((await f.engine.snapshot(f.id)).match!.round!.status, 'locked');
  await assert.rejects(() => f.engine.shake(f.id, p.participantId, r.id, randomUUID(), [{ index: 3, relativeMs: 6000 }]), /截止/);
});
test('主成绩优先、再比公开精度用时、最后有效接收顺序，不以昵称排序', async () => {
  const base = { score: 100, timeMs: 12300, receiveSeq: 42 } as Ranking;
  assert.ok(compareRankings({ ...base, score: 200 }, base) < 0);
  assert.ok(compareRankings({ ...base, timeMs: 12200 }, base) < 0);
  assert.ok(compareRankings({ ...base, receiveSeq: 41 }, base) < 0);
  assert.equal(compareRankings(base, base), 0);
});
test('摇动中途清除凭证换机，不能合并原设备与新设备动作', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  const p = await f.claim(1);
  await f.command('prepare', { practice: true, kind: 'shake' });
  await f.engine.setReady(f.id, p.participantId, 'motion', 20); await f.command('open'); await f.jump(3500);
  const r = await f.engine.currentRound((await f.engine.currentMatch(f.id)).id)!;
  await f.engine.shake(f.id, p.participantId, r.id, randomUUID(), [{ index: 1, relativeMs: 400 }]);
  const row = await f.store.get('SELECT version FROM participants WHERE id=?', p.participantId);
  await f.engine.revoke(f.id, p.participantId, row.version, randomUUID(), '换机测试', 'admin');
  const next = await f.claim(1);
  assert.equal(next.participantId, p.participantId);
  await f.jump(200);
  await assert.rejects(() => f.engine.shake(f.id, next.participantId, r.id, randomUUID(), [{ index: 2, relativeMs: 600 }]), /不能续传或合并/);
  assert.equal((await f.store.get("SELECT COUNT(*) AS n FROM submissions WHERE kind='shake'")).n, 1);
});
test('TiDB 重连后名单、已领取状态和会话保持一致', async t => {
  const f = await fixture();
  let originalOpen = true;
  t.after(async () => { if (originalOpen) await f.store.close(); });
  const player = await f.claim(1);
  await f.store.close();
  originalOpen = false;
  const restored = await connectTestStore();
  try {
    await restored.ping();
    assert.equal((await restored.get('SELECT COUNT(*) AS n FROM participants')).n, 30);
    assert.equal((await restored.get("SELECT issued FROM participants WHERE activity_id=? AND employee_no='0001'", f.id)).issued, 1);
    assert.ok(await playerSession(restored, f.id, player.credential, f.now));
  } finally { await restored.close(); }
});
test('控场锁防止多端并发，指令幂等，旧状态版本拒绝变更', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.engine.acquireHost(f.id, host, f.page);
  await assert.rejects(() => f.engine.acquireHost(f.id, host, randomUUID()), /控场权/);
  const revision = (await f.engine.activity(f.id)).revision, requestId = randomUUID();
  const first = await f.engine.command(f.id, host, f.page, requestId, revision, 'prepare', {});
  const again = await f.engine.command(f.id, host, f.page, requestId, revision, 'prepare', {});
  assert.deepEqual(first, again);
  assert.equal((await f.store.get('SELECT COUNT(*) AS n FROM matches')).n, 1);
  await assert.rejects(() => f.engine.command(f.id, host, f.page, randomUUID(), revision, 'open'), /状态已经变化/);
});
test('同一活动版本并发提交两条不同主持指令时只执行一条', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.engine.acquireHost(f.id, host, f.page);
  const revision = (await f.engine.activity(f.id)).revision;
  const replies = await Promise.allSettled([
    f.engine.command(f.id, host, f.page, randomUUID(), revision, 'prepare', {}),
    f.engine.command(f.id, host, f.page, randomUUID(), revision, 'prepare', {}),
  ]);
  assert.equal(replies.filter(reply => reply.status === 'fulfilled').length, 1);
  const rejected = replies.find(reply => reply.status === 'rejected');
  assert.ok(rejected && /状态已经变化|当前状态/.test(String(rejected.reason)));
  assert.equal((await f.store.get('SELECT COUNT(*) AS n FROM matches')).n, 1);
});
test('重启打断进行中的轮次，不静默续算，可以作废并重新准备', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.claim(1); await f.command('prepare'); await f.command('open');
  const restarted = await Engine.create(f.store, () => f.now);
  const restartedMatch = await restarted.currentMatch(f.id);
  assert.equal(restartedMatch.status, 'interrupted');
  assert.equal((await restarted.currentRound(restartedMatch.id)).status, 'interrupted');
  await f.command('void-match', { reason: '重启中断' }); await f.command('prepare');
  assert.equal((await f.engine.currentMatch(f.id)).status, 'ready');
});
test('四场正式奖 5+5+3+3；跨游戏顺延、一人一奖、奖池封顶、安慰奖收尾', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.configure();
  const players = [];
  for (let i = 0; i < 26; i++) players.push(await f.claim(i + 1));
  for (let slot = 0; slot < 4; slot++) {
    await f.command('prepare');
    let m = await f.engine.currentMatch(f.id);
    if (m.kind === 'shake') for (const p of players) await f.engine.setReady(f.id, p.participantId, 'motion', 10);
    const count = (await f.engine.snapshot(f.id)).match!.roundCount;
    assert.equal(count, m.kind === 'cards' ? 6 : 1);
    for (let index = 0; index < count; index++) {
      if (m.kind === 'cards' && index % 3 === 0) await f.command('select-card', { slot: index });
      if ((await f.engine.currentRound(m.id))!.status === 'ready') await f.command('open');
      m = await f.engine.currentMatch(f.id);
      const r = await f.engine.currentRound(m.id)!;
      if (m.kind === 'shake') {
        await f.jump(3500);
        for (const p of players) await f.engine.shake(f.id, p.participantId, r.id, randomUUID(), [{ index: 1, relativeMs: 400 }]);
        await f.jump(60000);
      } else {
        const payload = JSON.parse(r.payload);
        await f.jump(1000);
        for (const p of players) await f.engine.answer(f.id, p.participantId, r.id, randomUUID(), payload.answer);
        await f.command('close');
      }
      await f.command('reveal');
      if (index + 1 < count) await f.command('next');
    }
    await f.command('settle');
    if (m.kind === 'cards') assert.ok((await f.engine.snapshot(f.id)).match!.rankings.every(p => p.score === 60 && p.timeMs === 6000));
    await f.command('award');
  }
  const before = (await f.engine.snapshot(f.id)).prizes;
  assert.equal(before.length, 16);
  assert.equal(new Set(before.map(x => x.participantId)).size, 16);
  assert.equal(before.filter(x => x.tier === 1).length, 2);
  assert.equal(before.filter(x => x.tier === 2).length, 4);
  assert.equal(before.filter(x => x.tier === 3).length, 10);
  await f.engine.finish(f.id, randomUUID(), 'admin');
  const after = (await f.engine.snapshot(f.id)).prizes;
  assert.equal(after.length, 26);
  assert.equal(after.filter(x => x.tier === 4).length, 10);
  assert.equal((await f.engine.activity(f.id)).ended, 1);
});
test('零分者不自动获奖；未审核的正式活动不能开赛', async t => {
  const f = await fixture(); t.after(async () => await f.store.close());
  await f.configure(); await f.claim(1);
  await f.command('prepare'); await f.command('open'); await f.jump(15000); await f.command('reveal'); await f.command('settle');
  await assert.rejects(() => f.command('award'), /有效获奖人数不足/);
  await f.command('void-match', { reason: '测试作废' });
  await f.store.run('UPDATE activities SET rehearsal=0 WHERE id=?', f.id);
  await assert.rejects(() => f.command('prepare'), /尚未审核/);
});
