import express from 'express';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { Server } from 'socket.io';
import { z } from 'zod';
import QRCode from 'qrcode';
import { Engine } from './engine.js';
import { Store, type DatabaseConfig } from './store.js';
import { assertMigrated } from './migrations.js';
import {
  AppError, check, cookieValue, digest, playerCookie, playerSession, requireStaff,
  screenCookie, screenSession, signScreenSession, signStaffSession, staffSession, token, verifyPassword,
} from './security.js';
import { CARD_STAGES, SCORE_PER_ANSWER } from '../shared/types.js';
import { normalizeQuizAnswer } from '../shared/quiz.js';
import { isBuiltInQuizImage } from '../shared/quiz-packs.js';
import { rasterMime } from './quiz-images.js';

const uuid = z.string().uuid();
const pageIdSchema = z.string().uuid();
const requestIdSchema = z.string().min(8).max(100).regex(/^[\w-]+$/);
const questionSchema = z.object({
  prompt: z.string().min(1).max(500), options: z.array(z.string().max(180)).max(4),
  answer: z.number().int().min(0).max(3), explanation: z.string().max(1000),
  input: z.enum(['choice', 'text']).optional(), image: z.string().max(200).optional(),
  acceptedAnswers: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
}).superRefine((question, ctx) => {
  if (question.input === 'text') {
    if (!question.image || !question.acceptedAnswers?.length || question.acceptedAnswers.some(answer => !normalizeQuizAnswer(answer))) {
      ctx.addIssue({ code: 'custom', message: '看图题需要图片、标准答案和有效别名' });
    }
    if (question.options.length) ctx.addIssue({ code: 'custom', message: '输入题不使用选择项' });
  } else if (question.options.length !== 4 || question.options.some(option => !option.trim())) {
    ctx.addIssue({ code: 'custom', message: '选择题需要四个有效选项' });
  }
});
const configSchema = z.object({
  quiz: z.array(questionSchema).min(1).max(30), quizDurationSec: z.number().int().min(5).max(60),
  quizFlow: z.enum(['first-correct', 'timed']).optional(),
  quizPoints: z.number().int().min(1).max(1000).optional(),
  cardFlow: z.literal('progressive'),
  cards: z.array(z.object({ type: z.enum(CARD_STAGES), durationSec: z.number().int().min(5).max(30), points: z.number().int().min(1).max(1000) }))
    .length(CARD_STAGES.length).refine(cards => cards.every((spec, index) => spec.type === CARD_STAGES[index]), '翻牌步骤须依次为红黑、花色、点数'),
  contentReviewed: z.boolean(), motionValidated: z.boolean(),
  motionThreshold: z.number().min(3).max(25), shakePrecisionMs: z.union([z.literal(100), z.literal(200), z.literal(500)]),
  minShakeIntervalMs: z.number().int().min(160).max(1000),
});
export interface AppOptions {
  database?: DatabaseConfig; store?: Store; publicOrigin: string; cookieSecure: boolean; trustProxy?: boolean; dev?: boolean;
  clock?: () => number; recover?: boolean; tick?: boolean;
}
export async function createApplication(options: AppOptions) {
  if (!options.store && !options.database) throw new Error('缺少 TiDB 配置');
  const store = options.store ?? new Store(options.database!);
  await assertMigrated(store);
  const engine = await Engine.create(store, options.clock, options.recover);
  const app = express(), http = createServer(app);
  if (options.trustProxy) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: options.dev ? false : {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'"], upgradeInsecureRequests: options.cookieSecure ? [] : null,
      },
    },
    strictTransportSecurity: options.cookieSecure ? undefined : false,
  }));
  const origin = new URL(options.publicOrigin).origin;
  const cookieOptions = { httpOnly: true, secure: options.cookieSecure, sameSite: 'strict' as const, path: '/', maxAge: 24 * 60 * 60_000 };
  app.use('/api', express.json({ limit: '256kb' }));
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'HEAD') check(req.headers.origin === origin, '请求来源不被允许', 403);
    next();
  });
  app.use('/api', rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: '请求过于频繁，请稍后再操作' } }));
  const loginLimit = rateLimit({ windowMs: 60_000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: '登录尝试过于频繁，请稍后再操作' } });
  // Several dozen phones may share a single Wi-Fi/NAT address.
  const joinLimit = rateLimit({ windowMs: 60_000, limit: 240, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: '入场请求过于频繁，请联系管理员检查' } });
  app.get('/api/health', async (_req, res) => {
    await store.ping();
    res.json({ ok: true, service: 'team-games' });
  });
  app.get('/api/session', async (req, res) => {
    const staff = await staffSession(store, req);
    res.json(staff ? { username: staff.username, role: staff.role } : null);
  });
  app.post('/api/login', loginLimit, async (req, res) => {
    const { username, password } = z.object({ username: z.string().min(1).max(80), password: z.string().min(1).max(200) }).parse(req.body);
    const staff = await store.get('SELECT * FROM staff WHERE username=?', username);
    // Run password verification even for nonexistent users without exposing account existence.
    const ok = verifyPassword(password, staff?.password ?? `00000000000000000000000000000000:${'0'.repeat(128)}`);
    check(staff && ok, '账号或密码不正确', 401);
    const raw = signStaffSession(staff.id, Number(staff.session_version), Date.now() + 12 * 60 * 60_000);
    res.cookie('tg_staff', raw, { ...cookieOptions, maxAge: 12 * 60 * 60_000 }).json({ username: staff.username, role: staff.role });
  });
  app.post('/api/logout', async (req, res) => {
    const staff = await staffSession(store, req);
    if (staff) await store.run('UPDATE staff SET session_version=session_version+1 WHERE id=?', staff.id);
    res.clearCookie('tg_staff', cookieOptions).json({ ok: true });
  });
  app.get('/api/activities', async (req, res) => {
    await requireStaff(store, req);
    res.json(await store.all('SELECT id,code,name,rehearsal,ended,join_open AS joinOpen,created_at AS createdAt FROM activities ORDER BY created_at DESC'));
  });
  app.post('/api/activities', async (req, res) => {
    const staff = await requireStaff(store, req, true);
    const data = z.object({ name: z.string().trim().min(1).max(80), rehearsal: z.boolean() }).parse(req.body);
    const a = await engine.createActivity(data.name, data.rehearsal, staff.username);
    res.status(201).json({ id: a.id, code: a.code });
  });
  app.get('/api/join/:code', async (req, res) => {
    const a = await store.get('SELECT * FROM activities WHERE code=?', req.params.code);
    check(a, '活动不存在', 404);
    const p = await playerSession(store, a.id, cookieValue(req, playerCookie(a.id)), engine.now(), true);
    res.json({ id: a.id, code: a.code, name: a.name, theme: a.theme, rehearsal: !!a.rehearsal,
      joinOpen: !!a.join_open, ended: !!a.ended, hasCredential: !!p });
  });
  app.post('/api/join/:code', joinLimit, async (req, res) => {
    const data = z.object({
      employeeNo: z.string().trim().min(1).max(40), nickname: z.string().trim().min(1).max(16),
      avatar: z.number().int().min(0).max(7),
    }).parse(req.body);
    const a = await store.get('SELECT id FROM activities WHERE code=?', req.params.code);
    check(a, '活动不存在', 404);
    const result = await engine.claim(String(req.params.code), data.employeeNo, data.nickname, data.avatar,
      cookieValue(req, playerCookie(a.id)));
    res.cookie(playerCookie(a.id), result.credential, cookieOptions).json({ activityId: a.id });
  });
  async function canRead(req: express.Request, id: string) {
    const staff = await staffSession(store, req);
    const player = await playerSession(store, id, cookieValue(req, playerCookie(id)), engine.now(), true);
    const screen = await screenSession(store, id, cookieValue(req, screenCookie(id)), engine.now());
    check(staff || player || screen, '请先加入活动、登录或取得大屏访问权限', 401);
    return { staff, player, screen };
  }
  async function editableActivity(id: string) {
    const a = await engine.activity(id), match = await engine.currentMatch(id);
    check(!a.ended, '活动已结束');
    check(!match || ['awarded', 'void'].includes(match.status) || match.practice && match.status === 'finished',
      '已准备或进行中的比赛不能更改题图，请完成或作废后修改');
  }
  app.post('/api/activities/:id/images', async (req, _res, next) => {
    await requireStaff(store, req, true);
    await editableActivity(uuid.parse(req.params.id));
    next();
  }, express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '2mb' }), async (req, res) => {
    const id = uuid.parse(req.params.id);
    await editableActivity(id);
    check(Buffer.isBuffer(req.body) && req.body.length > 0, '请选择 JPG、PNG 或 WebP 图片', 400);
    const mime = rasterMime(req.body, req.get('content-type')?.split(';')[0] ?? '');
    const imageId = randomUUID();
    await store.transaction(async () => {
      const usage = await store.get('SELECT COUNT(*) AS count,COALESCE(SUM(LENGTH(bytes)),0) AS bytes FROM quiz_images WHERE activity_id=?', id);
      check(usage.count < 128 && usage.bytes + req.body.length <= 32 * 1024 * 1024, '本活动题图已达容量上限，请使用已有题图', 400);
      await store.run('INSERT INTO quiz_images VALUES(?,?,?,?,?)', imageId, id, mime, req.body, engine.now());
    });
    res.status(201).json({ url: `/api/activities/${id}/images/${imageId}` });
  });
  app.get('/api/activities/:id/images/:imageId', async (req, res) => {
    const id = uuid.parse(req.params.id);
    await canRead(req, id);
    const image = await store.get('SELECT mime,bytes FROM quiz_images WHERE id=? AND activity_id=?', uuid.parse(req.params.imageId), id);
    check(image, '题图不存在', 404);
    res.type(image.mime).send(image.bytes);
  });
  app.get('/api/activities/:id/snapshot', async (req, res) => {
    const id = uuid.parse(req.params.id), { staff, player } = await canRead(req, id);
    const playerView = req.query.view === 'player' || !staff && !req.query.view;
    res.json(await engine.snapshot(id, playerView ? player?.id : undefined, staff, typeof req.query.pageId === 'string' ? req.query.pageId : undefined));
  });
  app.get('/api/activities/:id/roster', async (req, res) => {
    await requireStaff(store, req);
    const id = uuid.parse(req.params.id);
    const rows = await store.all(`SELECT p.id,p.employee_no AS employeeNo,p.employee_name AS name,p.nickname,p.short_id AS shortId,
      p.issued,p.version,p.admitted_at AS admittedAt,p.ready,p.input_mode AS mode,p.rtt
      FROM participants p WHERE p.activity_id=? ORDER BY p.short_id`, id);
    res.json(rows.map(p => ({ ...p, online: [...engine.pages.values()].some(page => page.participantId === p.id) })));
  });
  app.post('/api/activities/:id/roster', async (req, res) => {
    const staff = await requireStaff(store, req, true), id = uuid.parse(req.params.id);
    const { rows } = z.object({ rows: z.array(z.object({ employeeNo: z.string().min(1).max(40), name: z.string().max(60).optional() })).min(1).max(1000) }).parse(req.body);
    const match = await engine.currentMatch(id);
    check(!match || !['running', 'interrupted'].includes(match.status), '比赛中不能调整名单，请在局间操作');
    res.json(await engine.importRoster(id, rows, staff.username));
  });
  app.post('/api/activities/:id/revoke', async (req, res) => {
    const staff = await requireStaff(store, req, true), id = uuid.parse(req.params.id);
    const data = z.object({ participantId: uuid, version: z.number().int().min(0), requestId: requestIdSchema, reason: z.string().trim().min(2).max(200) }).parse(req.body);
    res.json(await engine.revoke(id, data.participantId, data.version, data.requestId, data.reason, staff.username));
  });
  app.get('/api/activities/:id/config', async (req, res) => {
    await requireStaff(store, req, true);
    const a = await engine.activity(uuid.parse(req.params.id));
    res.json({ name: a.name, theme: a.theme, joinOpen: !!a.join_open, active: !!a.active, config: await engine.activityConfig(a.id) });
  });
  app.put('/api/activities/:id/config', async (req, res) => {
    const staff = await requireStaff(store, req, true), id = uuid.parse(req.params.id);
    const data = z.object({ name: z.string().trim().min(1).max(80), theme: z.string().max(160),
      joinOpen: z.boolean(), active: z.boolean(), config: configSchema }).parse(req.body);
    data.config.quizFlow = data.config.quiz.every(question => question.input === 'text') ? 'first-correct' : 'timed';
    data.config.quizPoints = SCORE_PER_ANSWER;
    data.config.cards = data.config.cards.map(spec => ({ ...spec, points: SCORE_PER_ANSWER }));
    for (const question of data.config.quiz) if (question.input === 'text') {
      const builtIn = isBuiltInQuizImage(question.image!);
      const prefix = `/api/activities/${id}/images/`;
      const imageId = question.image!.startsWith(prefix) ? question.image!.slice(prefix.length) : '';
      check(builtIn || uuid.safeParse(imageId).success &&
        !!await store.get('SELECT id FROM quiz_images WHERE id=? AND activity_id=?', imageId, id), '题图不属于当前活动，请重新上传', 400);
    }
    const match = await engine.currentMatch(id);
    check(!match || ['awarded', 'void'].includes(match.status) || match.practice && match.status === 'finished', '已准备或进行中的比赛配置已冻结，请完成或作废后修改');
    check(!(await engine.activity(id)).ended, '活动已结束');
    await store.transaction(async () => {
      await store.run('UPDATE activities SET name=?,theme=?,join_open=?,active=?,config=? WHERE id=?', data.name, data.theme, +data.joinOpen, +data.active, JSON.stringify(data.config), id);
      await engine.audit(id, staff.username, 'config-update', { reviewed: data.config.contentReviewed });
      await engine.touch(id);
    });
    res.json({ saved: true });
  });
  app.post('/api/activities/:id/join-status', async (req, res) => {
    const staff = await requireStaff(store, req, true), id = uuid.parse(req.params.id);
    const { open } = z.object({ open: z.boolean() }).parse(req.body);
    check(!(await engine.activity(id)).ended, '活动已结束');
    await store.transaction(async () => {
      await store.run('UPDATE activities SET join_open=? WHERE id=?', +open, id);
      await engine.audit(id, staff.username, 'join-status', { open });
      await engine.touch(id);
    });
    res.json({ open });
  });
  app.post('/api/activities/:id/host-lock', async (req, res) => {
    const staff = await requireStaff(store, req), id = uuid.parse(req.params.id);
    const { pageId, force } = z.object({ pageId: pageIdSchema, force: z.boolean().default(false) }).parse(req.body);
    res.json(await engine.acquireHost(id, staff, pageId, force));
  });
  app.post('/api/activities/:id/host-release', async (req, res) => {
    const staff = await requireStaff(store, req), id = uuid.parse(req.params.id);
    const { pageId } = z.object({ pageId: pageIdSchema }).parse(req.body);
    await store.transaction(async () => {
      await engine.requireHost(id, staff, pageId);
      await store.run(`UPDATE activities SET host_session_hash=NULL,host_page_id=NULL,host_owner=NULL,host_expires=0 WHERE id=?`, id);
      await engine.audit(id, staff.username, 'host-release', {});
    });
    res.json({ released: true });
  });
  app.post('/api/activities/:id/command', async (req, res) => {
    const staff = await requireStaff(store, req), id = uuid.parse(req.params.id);
    const data = z.object({ pageId: pageIdSchema, requestId: requestIdSchema, revision: z.number().int(),
      action: z.enum(['prepare', 'select-card', 'open', 'close', 'reveal', 'next', 'skip-question', 'void-round', 'void-match', 'settle', 'award']),
      args: z.object({ practice: z.boolean().optional(), kind: z.enum(['quiz', 'shake', 'cards']).optional(),
        slot: z.number().int().min(0).max(51).optional(), roundId: uuid.optional(), reason: z.string().max(200).optional() }).default({}) }).parse(req.body);
    res.json(await engine.command(id, staff, data.pageId, data.requestId, data.revision, data.action, data.args));
  });
  app.post('/api/activities/:id/finish', async (req, res) => {
    const staff = await requireStaff(store, req, true), id = uuid.parse(req.params.id);
    const { requestId } = z.object({ requestId: requestIdSchema }).parse(req.body);
    res.json(await engine.finish(id, requestId, staff.username));
  });
  app.post('/api/activities/:id/prizes/:prizeId/claim', async (req, res) => {
    const staff = await requireStaff(store, req, true), id = uuid.parse(req.params.id), prizeId = uuid.parse(req.params.prizeId);
    const participant = await store.get('SELECT id FROM participants WHERE activity_id=? AND prize_id=?', id, prizeId);
    check(participant, '领奖记录不存在', 404);
    await store.transaction(async () => {
      await store.run('UPDATE participants SET prize_claimed_at=COALESCE(prize_claimed_at,?) WHERE id=? AND activity_id=? AND prize_id=?',
        engine.now(), participant.id, id, prizeId);
      await engine.audit(id, staff.username, 'prize-claim', { prizeId });
      await engine.touch(id);
    });
    res.json({ claimed: true });
  });
  app.post('/api/activities/:id/screen-key', async (req, res) => {
    const staff = await requireStaff(store, req, true), id = uuid.parse(req.params.id), key = token();
    await engine.activity(id);
    await store.transaction(async () => {
      await store.run('UPDATE activities SET screen_hash=? WHERE id=?', digest(key), id);
      await engine.audit(id, staff.username, 'screen-key-rotate', {});
    });
    res.json({ url: `${origin}/screen/${id}#access=${key}` });
  });
  app.post('/api/activities/:id/screen-session', async (req, res) => {
    const id = uuid.parse(req.params.id), a = await engine.activity(id);
    const { key } = z.object({ key: z.string().min(20).max(100) }).parse(req.body);
    check(a.screen_hash && a.screen_hash === digest(key), '大屏访问凭据无效', 403);
    const session = signScreenSession(id, a.screen_hash, engine.now() + 24 * 60 * 60_000);
    res.cookie(screenCookie(id), session, cookieOptions).json({ ok: true });
  });
  app.get('/api/activities/:id/qr', async (req, res) => {
    const id = uuid.parse(req.params.id);
    await canRead(req, id);
    const a = await engine.activity(id);
    res.type('image/svg+xml').send(await QRCode.toString(`${origin}/join/${a.code}`, { type: 'svg', margin: 1, width: 220 }));
  });
  app.get('/api/activities/:id/audit', async (req, res) => {
    await requireStaff(store, req, true);
    res.json(await store.all('SELECT id,actor,action,detail,created_at AS createdAt FROM audit WHERE activity_id=? ORDER BY created_at DESC,id DESC LIMIT 500', uuid.parse(req.params.id)));
  });
  app.get('/api/activities/:id/export', async (req, res) => {
    await requireStaff(store, req, true);
    const id = uuid.parse(req.params.id);
    const cell = (value: unknown) => {
      let text = String(value ?? '');
      if (/^[=+@\-\t\r]/.test(text)) text = `'${text}`;
      return `"${text.replaceAll('"', '""')}"`;
    };
    const rows: unknown[][] = [['工号', '姓名', '昵称', '参赛编号', '比赛', '主成绩', '正确题数', '有效用时秒', '接收序号', '领奖资格', '奖级', '已领取']];
    const matches = await store.all('SELECT * FROM matches WHERE activity_id=? ORDER BY created_at', id);
    for (const m of matches) for (const ranking of await engine.rankings(m)) {
      const p = await store.get('SELECT * FROM participants WHERE id=?', ranking.participantId);
      rows.push([p.employee_no, p.employee_name, p.nickname, p.short_id, engine.title(m), ranking.score, ranking.correct,
        (ranking.timeMs / 1000).toFixed(1), ranking.receiveSeq, ranking.eligible ? '是' : '否',
        p.prize_tier ?? '', p.prize_claimed_at ? '是' : '否']);
    }
    res.setHeader('Content-Disposition', 'attachment; filename="results.csv"');
    res.type('text/csv; charset=utf-8').send('\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n'));
  });
  app.get('/api/activities/:id/records', async (req, res) => {
    await requireStaff(store, req, true);
    const id = uuid.parse(req.params.id), a = await engine.activity(id);
    const matches = await store.all('SELECT * FROM matches WHERE activity_id=?', id);
    const rounds = await store.all('SELECT r.* FROM rounds r JOIN matches m ON m.id=r.match_id WHERE m.activity_id=?', id);
    const submissions = await store.all(`SELECT x.round_id,x.participant_id,x.kind,x.item_index,x.choice,x.answer,x.normalized,
      x.relative_ms,x.seq,x.received_at FROM submissions x JOIN rounds r ON r.id=x.round_id
      JOIN matches m ON m.id=r.match_id WHERE m.activity_id=?`, id);
    // Private, authenticated download: contains unrevealed answers, never sent to player or screen.
    res.attachment('activity-records.json').json({
      exportedAt: engine.now(), activity: { id, name: a.name, rehearsal: !!a.rehearsal },
      matches,
      rounds,
      cardDecks: matches.filter(m => m.deck !== null).map(m => ({
        match_id: m.id, deck: m.deck, selections: m.selections ?? '[]',
      })),
      answers: submissions.filter(x => x.kind === 'choice').map(x => ({
        round_id: x.round_id, participant_id: x.participant_id, choice: x.choice, received_at: x.received_at, seq: x.seq,
      })),
      textAnswers: submissions.filter(x => x.kind === 'text').map(x => ({
        round_id: x.round_id, participant_id: x.participant_id, answer: x.answer, normalized: x.normalized,
        received_at: x.received_at, seq: x.seq,
      })),
      actions: submissions.filter(x => x.kind === 'shake').map(x => ({
        round_id: x.round_id, participant_id: x.participant_id, action_index: x.item_index,
        relative_ms: x.relative_ms, seq: x.seq, received_at: x.received_at,
      })),
      audit: await store.all('SELECT * FROM audit WHERE activity_id=?', id),
    });
  });
  const io = new Server(http, {
    maxHttpBufferSize: 32_768, cors: { origin, credentials: true },
    allowRequest: (req, done) => done(null, req.headers.origin === origin ||
      !req.headers.origin && req.headers['sec-fetch-site'] === 'same-origin' && req.headers.host === new URL(origin).host),
    pingInterval: 5000, pingTimeout: 8000,
  });
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const broadcasts = new Set<Promise<void>>();
  let closing = false;
  function requestLike(socket: any) { return { headers: socket.request.headers } as express.Request; }
  engine.onChange = id => {
    if (closing || pending.has(id)) return;
    pending.set(id, setTimeout(() => {
      pending.delete(id);
      if (closing) return;
      const task = (async () => {
        for (const socket of io.sockets.sockets.values()) {
          if (socket.data.activityId !== id) continue;
          try {
            const access = await canRead(requestLike(socket), id);
            socket.emit('snapshot', await engine.snapshot(id, socket.data.role === 'player' ? access.player?.id : undefined,
              socket.data.role === 'host' ? access.staff : undefined, socket.data.pageId));
          } catch (error) {
            if (error instanceof AppError && [401, 403].includes(error.status)) {
              socket.emit('access-revoked');
              socket.disconnect(true);
            } else {
              console.error('Snapshot broadcast failed', error);
            }
          }
        }
      })();
      broadcasts.add(task);
      void task.finally(() => { broadcasts.delete(task); });
    }, 160));
  };
  io.on('connection', socket => {
    let messages = 0, rateStart = Date.now();
    function handler(event: string, fn: (data: any) => unknown | Promise<unknown>) {
      socket.on(event, (data, ack) => {
        if (typeof ack !== 'function') return;
        void (async () => {
          try {
            if (Date.now() - rateStart > 1000) { messages = 0; rateStart = Date.now(); }
            check(++messages <= 20, '操作过于频繁', 429);
            ack({ ok: true, data: await fn(data) });
          } catch (error) {
            ack({ ok: false, error: error instanceof AppError ? error.message : error instanceof z.ZodError ? '请求格式不正确' : '操作未完成，请联系管理员' });
            if (!(error instanceof AppError || error instanceof z.ZodError)) console.error('Socket operation failed', error);
          }
        })();
      });
    }
    handler('subscribe', async data => {
      const { activityId, pageId, role } = z.object({ activityId: uuid, pageId: pageIdSchema, role: z.enum(['player', 'host', 'screen']) }).parse(data);
      check(!socket.data.activityId || socket.data.activityId === activityId, '同一连接不能切换活动');
      const access = await canRead(requestLike(socket), activityId);
      if (role === 'player') {
        check(access.player, '请先使用工号领取凭证', 401);
        const hash = digest(cookieValue(requestLike(socket), playerCookie(activityId)));
        engine.acquirePage(hash, pageId, socket.id, access.player.id, activityId);
      }
      if (role === 'host') check(access.staff, '请先登录主持人账号', 403);
      Object.assign(socket.data, { activityId, pageId, role });
      engine.onChange(activityId);
      return engine.snapshot(activityId, role === 'player' ? access.player?.id : undefined, role === 'host' ? access.staff : undefined, pageId);
    });
    handler('clock', () => ({ serverTime: engine.now() }));
    const player = async () => {
      const id = socket.data.activityId;
      check(id && socket.data.role === 'player', '当前连接不是参与者操作端', 403);
      const raw = cookieValue(requestLike(socket), playerCookie(id));
      const hash = digest(raw);
      const p = await playerSession(store, id, raw, engine.now());
      check(p, '参赛凭证已失效，请联系管理员', 401);
      engine.requirePage(hash, socket.data.pageId, socket.id);
      return { id, p };
    };
    handler('ready', async data => {
      const { id, p } = await player();
      const input = z.object({ mode: z.enum(['motion', 'click', 'simulation']), rtt: z.number().min(0).max(1000) }).parse(data);
      return engine.setReady(id, p.id, input.mode, input.rtt);
    });
    handler('answer', async data => {
      const { id, p } = await player();
      const input = z.object({ roundId: uuid, requestId: requestIdSchema, choice: z.number().int() }).parse(data);
      return engine.answer(id, p.id, input.roundId, input.requestId, input.choice);
    });
    handler('answer-text', async data => {
      const { id, p } = await player();
      const input = z.object({ roundId: uuid, requestId: requestIdSchema, answer: z.string().min(1).max(80) }).parse(data);
      return engine.answerText(id, p.id, input.roundId, input.requestId, input.answer);
    });
    handler('shake', async data => {
      const { id, p } = await player();
      const input = z.object({ roundId: uuid, requestId: requestIdSchema,
        actions: z.array(z.object({ index: z.number().int().positive(), relativeMs: z.number().int().nonnegative() })).min(1).max(10) }).parse(data);
      return engine.shake(id, p.id, input.roundId, input.requestId, input.actions);
    });
    socket.on('disconnect', () => {
      engine.releasePage(socket.id);
      if (socket.data.activityId) engine.onChange(socket.data.activityId);
    });
  });
  let ticking = false;
  const timer = options.tick === false ? null : setInterval(() => {
    if (ticking) return;
    ticking = true;
    void engine.tick().catch(error => console.error('Round deadline update failed', error)).finally(() => { ticking = false; });
  }, 100);
  let vite: { close(): Promise<void> } | undefined;
  if (options.dev) {
    const { createServer: createVite } = await import('vite');
    const devServer = await createVite({ server: { middlewareMode: true }, appType: 'spa' });
    vite = devServer;
    app.use(devServer.middlewares);
  } else {
    const clientPath = resolve('dist/client');
    app.use(express.static(clientPath, { index: false }));
    app.use((req, res, next) => {
      if (!req.path.startsWith('/api/') && req.method === 'GET' && existsSync(join(clientPath, 'index.html'))) res.sendFile(join(clientPath, 'index.html'));
      else next();
    });
  }
  app.use('/api', (_req, _res, next) => next(new AppError(404, '接口不存在')));
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const tooLarge = !!error && typeof error === 'object' && 'type' in error && error.type === 'entity.too.large';
    const status = tooLarge ? 413 : error instanceof AppError ? error.status : error instanceof z.ZodError ? 400 : 500;
    if (status === 500) console.error('HTTP operation failed', error);
    res.status(status).json({ error: tooLarge ? '上传内容过大，请缩小图片后重试' : error instanceof AppError ? error.message : status === 400 ? '填写内容不符合要求，请检查输入' : '服务暂时无法完成操作，请联系管理员' });
  });
  return {
    app, http, io, store, engine,
    async close() {
      closing = true;
      if (timer) clearInterval(timer);
      for (const handle of pending.values()) clearTimeout(handle);
      pending.clear();
      await vite?.close();
      await new Promise<void>(done => io.close(() => done()));
      if (http.listening) await new Promise<void>((done, reject) => http.close(error => error ? reject(error) : done()));
      await Promise.allSettled([...broadcasts]);
      await store.close();
    },
  };
}
