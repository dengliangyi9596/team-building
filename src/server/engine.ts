import { randomInt, randomUUID } from 'node:crypto';
import { Store } from './store.js';
import { check, digest, token, type Staff } from './security.js';
import { defaultConfig, progressiveConfig } from './seeds.js';
import { normalizeQuizAnswer, pictureQuestions } from '../shared/quiz.js';
import { CARD_COUNT, CARD_STAGES, GAME_TITLES, MATCH_PLAN, PRIZE_PLAN, SCORE_PER_ANSWER, type Card, type CardSpec, type CardStage, type GameConfig, type GameKind, type InputMode, type PublicMatch, type PublicRound, type Ranking, type Snapshot } from '../shared/types.js';

const json = <T = any>(value: string | null, fallback: T): T => value ? JSON.parse(value) as T : fallback;
export const normalizeEmployee = (value: string) => value.normalize('NFKC').trim().toUpperCase();
export const roundedTime = (value: number, precision = 100) => Math.round(value / precision) * precision;
export function compareRankings(a: Ranking, b: Ranking) {
  return b.score - a.score || a.timeMs - b.timeMs ||
    (a.receiveSeq ?? Number.MAX_SAFE_INTEGER) - (b.receiveSeq ?? Number.MAX_SAFE_INTEGER);
}
export function drawCards(type: CardSpec['type']) {
  const index = randomInt(52);
  const card = { suit: Math.floor(index / 13), rank: index % 13 + 1 };
  let base: Card | undefined;
  if (type === 'size') {
    let other = randomInt(51);
    if (other >= index) other++;
    base = { suit: Math.floor(other / 13), rank: other % 13 + 1 };
  }
  const options = type === 'color' ? ['红色', '黑色'] : type === 'suit' ?
    ['红桃 ♥', '方块 ♦', '梅花 ♣', '黑桃 ♠'] : type === 'size' ?
      ['更大', '更小', '相同'] : ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const answer = type === 'color' ? (card.suit < 2 ? 0 : 1) : type === 'suit' ? card.suit :
    type === 'size' ? (card.rank > base!.rank ? 0 : card.rank < base!.rank ? 1 : 2) : card.rank - 1;
  return { card, base, options, answer };
}

function shuffledDeck(): Card[] {
  const deck = Array.from({ length: 52 }, (_, index) => ({ suit: Math.floor(index / 13), rank: index % 13 + 1 }));
  for (let i = deck.length - 1; i > 0; i--) {
    const other = randomInt(i + 1);
    [deck[i], deck[other]] = [deck[other], deck[i]];
  }
  return deck;
}
const stagePrompt: Record<CardStage, string> = {
  color: '这张牌是红色还是黑色？', suit: '根据已揭晓的颜色，猜猜这张牌的花色', rank: '根据已揭晓的花色，猜猜这张牌的点数',
};
function stagePayload(spec: CardSpec, stage: CardStage, card?: Card) {
  const red = card && card.suit < 2;
  const options = stage === 'color' ? ['红色', '黑色'] : stage === 'suit' ?
    (red ? ['红桃 ♥', '方块 ♦'] : ['梅花 ♣', '黑桃 ♠']) :
    ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  return { ...spec, type: stage, prompt: stagePrompt[stage], options,
    ...(card ? { card, answer: stage === 'color' ? (red ? 0 : 1) : stage === 'suit' ? card.suit % 2 : card.rank - 1 } : {}) };
}

export class Engine {
  onChange: (id: string) => void = () => {};
  readonly pages = new Map<string, { pageId: string; socketId: string; participantId: string; activityId: string }>();
  private constructor(readonly store: Store, readonly now = () => Date.now()) {}
  static async create(store: Store, now = () => Date.now(), recover = true) {
    const engine = new Engine(store, now);
    if (recover) await engine.recoverState();
    return engine;
  }
  private async recoverState() {
    await this.store.transaction(async () => {
      const interrupted = await this.store.all(`SELECT DISTINCT m.activity_id,m.id FROM matches m JOIN rounds r ON r.match_id=m.id
        WHERE r.status IN ('open','countdown')`);
      await this.store.run("UPDATE rounds SET status='interrupted' WHERE status IN ('open','countdown')");
      for (const match of interrupted) {
        await this.store.run("UPDATE matches SET status='interrupted' WHERE id=?", match.id);
        await this.audit(match.activity_id, 'system', 'server-restart', { matchId: match.id });
        await this.touch(match.activity_id);
      }
      await this.store.run('DELETE FROM host_locks');
    });
  }
  async activity(id: string) {
    const row = await this.store.get('SELECT * FROM activities WHERE id=?', id);
    check(row, '活动不存在', 404);
    return row;
  }
  async touch(id: string) {
    await this.store.run('UPDATE activities SET revision=revision+1 WHERE id=?', id);
    this.store.afterCommit(() => this.onChange(id));
  }
  async audit(id: string | null, actor: string, action: string, detail: unknown) {
    await this.store.run('INSERT INTO audit(activity_id,actor,action,detail,created_at) VALUES(?,?,?,?,?)',
      id, actor, action, JSON.stringify(detail), this.now());
  }
  async once<T>(scope: string, requestId: string, data: unknown, operation: () => Promise<T> | T): Promise<T> {
    check(/^[\w-]{8,100}$/.test(requestId), '请求标识不合法', 400);
    const fingerprint = digest(JSON.stringify(data));
    return this.store.transaction(async () => {
      const previous = await this.store.get('SELECT * FROM operations WHERE scope=? AND request_id=?', scope, requestId);
      if (previous) {
        check(previous.fingerprint === fingerprint, '同一请求标识不能用于不同操作');
        return JSON.parse(previous.response) as T;
      }
      const response = await operation();
      await this.store.run('INSERT INTO operations VALUES(?,?,?,?)', scope, requestId, fingerprint, JSON.stringify(response));
      return response;
    });
  }
  async createActivity(name: string, rehearsal: boolean, actor = 'system') {
    return this.store.transaction(async () => {
      const id = randomUUID(), code = token().slice(0, 10);
      await this.store.run(`INSERT INTO activities(id,code,name,theme,rehearsal,config,created_at) VALUES(?,?,?,?,?,?,?)`,
        id, code, name, '今晚，一起玩得开心', +rehearsal,
        JSON.stringify({ ...defaultConfig(), quiz: pictureQuestions(), quizFlow: 'first-correct' }), this.now());
      await this.audit(id, actor, 'activity-create', { name, rehearsal });
      return this.activity(id);
    });
  }
  async importRoster(id: string, rows: { employeeNo: string; name?: string }[], actor: string) {
    await this.activity(id);
    return this.store.transaction(async () => {
      for (const row of rows) {
        const employee = normalizeEmployee(row.employeeNo);
        check(/^[A-Z0-9_-]{1,40}$/.test(employee), `工号格式不合法：${employee}`, 400);
        const existing = await this.store.get('SELECT id FROM participants WHERE activity_id=? AND employee_no=?', id, employee);
        if (!existing) {
          const count = (await this.store.get('SELECT COUNT(*) AS n FROM participants WHERE activity_id=?', id)).n;
          const short = String(count + 1).padStart(3, '0');
          await this.store.run(`INSERT INTO participants(id,activity_id,employee_no,employee_name,nickname,avatar,short_id)
            VALUES(?,?,?,?,?,?,?)`, randomUUID(), id, employee, row.name ?? '', `玩家${short}`, count % 8, short);
        }
      }
      await this.audit(id, actor, 'roster-import', { count: rows.length });
      await this.touch(id);
      return { imported: rows.length };
    });
  }
  async claim(code: string, employeeNo: string, nickname: string, avatar: number, existingHash: string) {
    return this.store.transaction(async () => {
      const a = await this.store.get('SELECT * FROM activities WHERE code=?', code);
      check(a, '活动不存在', 404);
      check(a.active && !a.ended, '活动已结束或已关闭参与权限');
      if (existingHash) {
        const existing = await this.store.get(`SELECT p.id FROM player_sessions s JOIN participants p ON p.id=s.participant_id
          WHERE s.hash=? AND p.activity_id=? AND s.revoked=0 AND s.version=p.version AND s.expires>?`,
          existingHash, a.id, this.now());
        check(!existing, '当前浏览器已领取本活动凭证，请继续使用原身份');
      }
      check(a.join_open, '活动暂未开放加入');
      const p = await this.store.get('SELECT * FROM participants WHERE activity_id=? AND employee_no=?', a.id, normalizeEmployee(employeeNo));
      check(p, '该工号不在本次参赛名单，请联系管理员', 403);
      check(!p.issued, '该工号已领取参赛凭证，如需重新进入请联系管理员处理');
      const credential = token();
      const version = p.version + 1;
      const updated = await this.store.run(`UPDATE participants SET issued=1,version=?,admitted_at=COALESCE(admitted_at,?),nickname=?,avatar=?
        WHERE id=? AND issued=0 AND version=?`, version, this.now(), nickname, avatar, p.id, p.version);
      check(updated.affectedRows === 1, '该工号已领取参赛凭证，如需重新进入请联系管理员处理');
      await this.store.run('INSERT INTO player_sessions VALUES(?,?,?,?,0)', digest(credential), p.id, version, this.now() + 24 * 60 * 60_000);
      await this.audit(a.id, `participant:${p.id}`, 'credential-issued', { version });
      await this.touch(a.id);
      return { credential, activityId: a.id, participantId: p.id };
    });
  }
  async revoke(id: string, participantId: string, expectedVersion: number, requestId: string, reason: string, actor: string) {
    return this.once(`revoke:${id}`, requestId, { participantId, expectedVersion, reason }, async () => {
      const p = await this.store.get('SELECT * FROM participants WHERE id=? AND activity_id=? FOR UPDATE', participantId, id);
      check(p, '参赛者不存在', 404);
      check(p.version === expectedVersion, '凭证状态已经变化，请刷新后核对');
      await this.store.run('UPDATE player_sessions SET revoked=1 WHERE participant_id=?', p.id);
      await this.store.run('UPDATE participants SET issued=0,version=version+1 WHERE id=?', p.id);
      await this.audit(id, actor, 'credential-revoked', { participantId, expectedVersion, reason });
      await this.touch(id);
      return { cleared: true };
    });
  }
  acquirePage(hash: string, pageId: string, socketId: string, participantId: string, activityId: string) {
    const existing = this.pages.get(hash);
    check(!existing || existing.socketId === socketId, '该参赛凭证已有操作页面，请先关闭原页面');
    this.pages.set(hash, { pageId, socketId, participantId, activityId });
  }
  requirePage(hash: string, pageId: string, socketId?: string) {
    const page = this.pages.get(hash);
    check(page?.pageId === pageId && (!socketId || page.socketId === socketId), '当前页面没有操作权，请关闭原页面后重新连接', 403);
  }
  releasePage(socketId: string) {
    for (const [hash, page] of this.pages) if (page.socketId === socketId) this.pages.delete(hash);
  }
  async currentMatch(id: string) {
    const a = await this.activity(id);
    return a.current_match ? this.store.get('SELECT * FROM matches WHERE id=?', a.current_match) : undefined;
  }
  async currentRound(matchId: string) {
    return this.store.get('SELECT * FROM rounds WHERE match_id=? ORDER BY ordinal DESC LIMIT 1', matchId);
  }
  async nextSlot(id: string) {
    return (await this.store.get("SELECT COUNT(*) AS n FROM matches WHERE activity_id=? AND practice=0 AND status='awarded'", id)).n as number;
  }
  title(match: any) {
    return `${GAME_TITLES[match.kind as GameKind]}${match.kind === 'cards' && match.slot !== null ? ` · 第${match.slot - 1}局` : ''}${match.practice ? ' · 体验' : ''}`;
  }
  progressive(match: any) {
    return match.kind === 'cards' && json<GameConfig>(match.config, defaultConfig()).cardFlow === 'progressive';
  }
  quizRace(match: any) {
    return match.kind === 'quiz' && json<GameConfig>(match.config, defaultConfig()).quizFlow === 'first-correct';
  }
  async activityConfig(id: string) {
    const config = progressiveConfig(json<GameConfig>((await this.activity(id)).config, defaultConfig()));
    return { ...config, quizPoints: SCORE_PER_ANSWER,
      cards: config.cards.map(spec => ({ ...spec, points: SCORE_PER_ANSWER })) };
  }
  async prepare(id: string, practice: boolean, practiceKind: GameKind) {
    const a = await this.activity(id), previous = await this.currentMatch(id);
    check(a.active && !a.ended, '活动已关闭');
    check(!previous || ['awarded', 'void'].includes(previous.status) || previous.practice && previous.status === 'finished', '请先完成或作废当前比赛');
    const slot = practice ? null : await this.nextSlot(id);
    check(practice || slot! < 4, '全部正式比赛已完成');
    const kind = practice ? practiceKind : MATCH_PLAN[slot!];
    const config = await this.activityConfig(id);
    // Freeze the rule for each new match. Previously created matches keep their original config.
    if (kind === 'quiz' && config.quiz.every(question => question.input === 'text') && config.quizFlow !== 'timed') {
      config.quizFlow = 'first-correct';
    }
    if (!a.rehearsal && !practice) {
      check(config.contentReviewed, '正式内容尚未审核，请管理员在活动设置中确认');
      if (kind === 'shake') check(config.motionValidated, '摇一摇尚未完成真机校准，请管理员先确认参数');
    }
    const matchId = randomUUID();
    await this.store.run(`INSERT INTO matches(id,activity_id,kind,slot,practice,config,created_at) VALUES(?,?,?,?,?,?,?)`,
      matchId, id, kind, slot, +practice, JSON.stringify(config), this.now());
    if (kind === 'cards') await this.store.run('INSERT INTO card_decks(match_id,deck,selections) VALUES(?,?,?)', matchId, JSON.stringify(shuffledDeck()), '[]');
    await this.store.run('UPDATE activities SET current_match=? WHERE id=?', matchId, id);
    await this.createRound(await this.store.get('SELECT * FROM matches WHERE id=?', matchId), 0);
    await this.store.run('UPDATE readiness SET ready=0 WHERE activity_id=?', id);
    return { matchId };
  }
  async createRound(match: any, ordinal: number) {
    const config = json<GameConfig>(match.config, defaultConfig());
    let payload: any;
    if (match.kind === 'quiz') {
      const q = config.quiz[ordinal];
      check(q, '没有更多题目');
      // Old frozen matches without quizPoints retain the historical 100-point rule.
      payload = { ...q, durationSec: config.quizDurationSec, points: config.quizPoints ?? 100,
        ...(this.quizRace(match) ? { quizFlow: 'first-correct' } : {}) };
    } else if (match.kind === 'cards') {
      if (this.progressive(match)) {
        const cardIndex = Math.floor(ordinal / CARD_STAGES.length), stageIndex = ordinal % CARD_STAGES.length;
        check(cardIndex < CARD_COUNT, '没有更多牌');
        const draw = await this.store.get('SELECT * FROM card_decks WHERE match_id=?', match.id);
        const selections = json<number[]>(draw.selections, []), deck = json<Card[]>(draw.deck, []);
        const card = selections[cardIndex] === undefined ? undefined : deck[selections[cardIndex]];
        check(stageIndex === 0 || card, '请先选定本张牌');
        payload = stagePayload(config.cards[stageIndex], CARD_STAGES[stageIndex], card);
      } else {
        const spec = config.cards[ordinal];
        check(spec, '没有更多竞猜轮次');
        payload = { ...spec, ...drawCards(spec.type), prompt: { color: '这张牌是红色还是黑色？', suit: '猜猜这张牌的花色', size: '结果牌比基准牌更大、更小，还是相同？', rank: '猜猜这张牌的点数' }[spec.type] };
      }
    } else payload = { prompt: '60 秒摇一摇冲刺', options: [], points: 1, durationSec: match.practice ? 5 : 60 };
    await this.store.run('INSERT INTO rounds(id,match_id,ordinal,payload) VALUES(?,?,?,?)',
      randomUUID(), match.id, ordinal, JSON.stringify(payload));
  }
  roundCount(match: any) {
    const config = json<GameConfig>(match.config, defaultConfig());
    if (this.progressive(match)) return CARD_COUNT * CARD_STAGES.length;
    return match.practice ? 1 : match.kind === 'quiz' ? config.quiz.length : match.kind === 'cards' ? config.cards.length : 1;
  }
  async openRound(id: string, m: any, r: any) {
    check(r.status === 'ready' && ['ready', 'running'].includes(m.status), '当前状态不能开放作答');
    if (this.progressive(m)) check(json<any>(r.payload, {}).card, '请主持人先选定一张背面牌');
    if (!m.roster) {
      const a = await this.activity(id);
      const roster = await this.store.all(`SELECT p.id,p.version AS credentialVersion,COALESCE(x.mode,'click') AS mode,COALESCE(x.ready,0) AS ready,
        COALESCE(x.updated_at,0) AS ready_at FROM participants p LEFT JOIN readiness x ON x.participant_id=p.id
        AND x.activity_id=p.activity_id WHERE p.activity_id=? AND p.admitted_at IS NOT NULL`, id);
      check(roster.length > 0, '还没有参与者入场');
      if (m.kind === 'shake') {
        check(roster.some(p => p.ready && this.now() - p.ready_at < 120_000 && (p.mode === 'motion' || a.rehearsal && p.mode === 'simulation')), '尚无完成体感准备的参与者');
        for (const p of roster) if (!p.ready || this.now() - p.ready_at >= 120_000) p.mode = 'click';
      }
      await this.store.run('UPDATE matches SET roster=? WHERE id=?', JSON.stringify(roster), m.id);
    }
    const opened = this.now() + (m.kind === 'shake' ? 3000 : 0);
    await this.store.run('UPDATE rounds SET status=?,opened_at=?,deadline=? WHERE id=?', m.kind === 'shake' ? 'countdown' : 'open',
      opened, this.quizRace(m) ? null : opened + json<any>(r.payload, {}).durationSec * 1000, r.id);
    await this.store.run("UPDATE matches SET status='running' WHERE id=?", m.id);
  }
  async resolveQuizRace(id: string, match: any, round: any, winnerId?: string) {
    check(this.quizRace(match) && match.status === 'running' && round.status === 'open', '当前不是进行中的看图竞速题');
    const payload = json<any>(round.payload, {});
    check(payload.quizFlow === 'first-correct' && payload.input === 'text', '当前题目不支持自动切题');
    payload.raceWinnerId = winnerId ?? null;
    payload.raceResolution = winnerId ? 'correct' : 'skipped';
    payload.raceResolvedAt = this.now();
    const updated = await this.store.run("UPDATE rounds SET status='revealed',payload=? WHERE id=? AND status='open'", JSON.stringify(payload), round.id);
    check(updated.affectedRows === 1, '当前题目已经揭晓或切换');
    await this.audit(id, winnerId ? `participant:${winnerId}` : 'system', winnerId ? 'quiz-first-correct' : 'quiz-skipped', {
      roundId: round.id, winnerId: winnerId ?? null,
    });
    if (round.ordinal + 1 < this.roundCount(match)) {
      await this.createRound(match, round.ordinal + 1);
      await this.openRound(id, match, await this.currentRound(match.id));
    } else {
      await this.store.run("UPDATE matches SET status='finished',result=? WHERE id=?", JSON.stringify(await this.rankings(match)), match.id);
    }
    // Advancing and scoring happen inside the same transaction as the accepted answer or skip.
    await this.touch(id);
  }
  async setReady(id: string, participantId: string, mode: InputMode, rtt: number) {
    return this.store.transaction(async () => {
      const a = await this.activity(id), match = await this.currentMatch(id);
      check(!match || match.status === 'ready' || ['finished', 'awarded', 'void'].includes(match.status), '本轮已开始，不能更改准备状态或输入模式');
      check(mode !== 'simulation' || a.rehearsal, '正式活动不允许模拟动作', 403);
      check(rtt >= 0 && rtt <= 1000, '网络延迟过高，请检查网络并重新校时');
      await this.store.run(`INSERT INTO readiness(activity_id,participant_id,ready,mode,rtt,updated_at) VALUES(?,?,1,?,?,?)
        ON DUPLICATE KEY UPDATE ready=VALUES(ready),mode=VALUES(mode),rtt=VALUES(rtt),updated_at=VALUES(updated_at)`,
        id, participantId, mode, rtt, this.now());
      this.store.afterCommit(() => this.onChange(id));
      return { ready: true };
    });
  }
  async acquireHost(id: string, staff: Staff, pageId: string, force = false) {
    await this.activity(id);
    return this.store.transaction(async () => {
      const lock = await this.store.get('SELECT * FROM host_locks WHERE activity_id=? FOR UPDATE', id);
      const mine = lock?.session_hash === staff.hash && lock.page_id === pageId;
      check(!lock || lock.expires < this.now() || mine || force && staff.role === 'admin', '已有主持人持有控场权，请先完成交接');
      if (lock) {
        await this.store.run(`UPDATE host_locks SET session_hash=?,page_id=?,owner=?,expires=? WHERE activity_id=?`,
          staff.hash, pageId, staff.username, this.now() + 15_000, id);
      } else {
        try {
          await this.store.run(`INSERT INTO host_locks(activity_id,session_hash,page_id,owner,expires) VALUES(?,?,?,?,?)`,
            id, staff.hash, pageId, staff.username, this.now() + 15_000);
        } catch (error) {
          if (error && typeof error === 'object' && 'code' in error && error.code === 'ER_DUP_ENTRY') {
            check(false, '已有主持人持有控场权，请先完成交接');
          }
          throw error;
        }
      }
      if (!mine) await this.audit(id, staff.username, force ? 'host-force-transfer' : 'host-acquire', {});
      return { acquired: true };
    });
  }
  async requireHost(id: string, staff: Staff, pageId: string) {
    const lock = await this.store.get('SELECT * FROM host_locks WHERE activity_id=? FOR UPDATE', id);
    check(lock && lock.session_hash === staff.hash && lock.page_id === pageId && lock.expires > this.now(), '当前页面没有控场权', 403);
  }
  async command(id: string, staff: Staff, pageId: string, requestId: string, revision: number, action: string, args: any = {}) {
    return this.once(`host:${id}`, requestId, { action, args, revision }, async () => {
      await this.requireHost(id, staff, pageId);
      const locked = await this.store.get('SELECT revision FROM activities WHERE id=? FOR UPDATE', id);
      check(locked, '活动不存在', 404);
      const a = await this.activity(id);
      check(a.revision === revision, '活动状态已经变化，请查看最新状态后操作');
      let result: any = { ok: true };
      if (action === 'prepare') result = await this.prepare(id, !!args.practice, args.kind ?? 'quiz');
      else {
        const m = await this.currentMatch(id);
        check(m, '尚未准备比赛');
        const r = await this.currentRound(m.id);
        check(r, '当前轮次不存在');
        if (action === 'select-card') {
          check(this.progressive(m) && r.ordinal % CARD_STAGES.length === 0 && r.status === 'ready' &&
            ['ready', 'running'].includes(m.status), '当前步骤不能选牌');
          const draw = await this.store.get('SELECT * FROM card_decks WHERE match_id=? FOR UPDATE', m.id);
          const selections = json<number[]>(draw.selections, []), deck = json<Card[]>(draw.deck, []);
          const cardIndex = Math.floor(r.ordinal / CARD_STAGES.length);
          check(selections.length === cardIndex, '本张牌已经选定，不能更换');
          check(Number.isInteger(args.slot) && args.slot >= 0 && args.slot < deck.length, '请选择有效的背面牌', 400);
          check(!selections.includes(args.slot), '这张牌已经猜过，请选择另一张');
          selections.push(args.slot);
          const spec = json<GameConfig>(m.config, defaultConfig()).cards[0];
          await this.store.run('UPDATE card_decks SET selections=? WHERE match_id=?', JSON.stringify(selections), m.id);
          await this.store.run('UPDATE rounds SET payload=? WHERE id=?', JSON.stringify(stagePayload(spec, 'color', deck[args.slot])), r.id);
        } else if (action === 'open') {
          await this.openRound(id, m, r);
        } else if (action === 'close') {
          check(!this.quizRace(m), '看图竞速无倒计时，请使用手动切题');
          check(r.status === 'open' && m.kind !== 'shake', '只能提前截止答题或竞猜，摇一摇须完整进行');
          await this.store.run("UPDATE rounds SET status='locked',deadline=? WHERE id=? AND status='open'", Math.min(this.now(), r.deadline), r.id);
        } else if (action === 'reveal') {
          check(!this.quizRace(m), '看图竞速在答对或手动切题时自动揭晓上一题');
          if (this.progressive(m)) {
            check(['open', 'locked'].includes(r.status) && m.status === 'running', '请先开始本步竞猜；中断步骤必须作废');
            await this.store.run("UPDATE rounds SET status='revealed',deadline=? WHERE id=?", Math.min(this.now(), r.deadline), r.id);
          } else {
            check(r.status === 'locked' && m.status !== 'interrupted', '请先截止；中断轮次必须作废');
            await this.store.run("UPDATE rounds SET status='revealed' WHERE id=?", r.id);
          }
        } else if (action === 'skip-question') {
          check(this.quizRace(m) && r.status === 'open' && m.status === 'running', '只有进行中的看图竞速题可以手动切题');
          check(args.roundId === r.id, '题目已经变化，请查看最新题目后操作');
          await this.resolveQuizRace(id, m, r);
        } else if (action === 'next') {
          check(!this.quizRace(m), '看图竞速请使用手动切题');
          check(['revealed', 'void'].includes(r.status) && m.status === 'running', '请先揭晓或作废当前题目');
          check(r.ordinal + 1 < this.roundCount(m), '已经是最后一轮，请结算');
          await this.createRound(m, r.ordinal + 1);
          if (this.progressive(m) && (r.ordinal + 1) % CARD_STAGES.length !== 0) {
            await this.openRound(id, m, await this.currentRound(m.id));
          }
        } else if (action === 'void-round') {
          check(!this.quizRace(m), '看图竞速请使用手动切题；题目会保留为未答对记录');
          check(m.kind !== 'shake' && !['finished', 'awarded', 'void'].includes(m.status), '当前比赛不能作废单题');
          if (this.progressive(m)) check(json<any>(r.payload, {}).card, '尚未选牌，请先选牌或作废整场');
          check(String(args.reason ?? '').trim().length >= 2, '请填写作废原因', 400);
          await this.store.run("UPDATE rounds SET status='void' WHERE id=?", r.id);
          await this.store.run("UPDATE matches SET status='running' WHERE id=?", m.id);
        } else if (action === 'void-match') {
          check(m.status !== 'awarded' && m.status !== 'void', '已颁奖的比赛不能作废');
          check(String(args.reason ?? '').trim().length >= 2, '请填写作废原因', 400);
          await this.store.run("UPDATE matches SET status='void' WHERE id=?", m.id);
          await this.store.run("UPDATE rounds SET status='void' WHERE match_id=? AND status NOT IN ('revealed','void')", m.id);
        } else if (action === 'settle') {
          check(m.status === 'running' && ['revealed', 'void'].includes(r.status), '请先完成揭晓或作废处理');
          check(r.ordinal + 1 === this.roundCount(m), '尚未完成全部题目');
          const ranks = await this.rankings(m);
          await this.store.run("UPDATE matches SET status='finished',result=? WHERE id=?", JSON.stringify(ranks), m.id);
        } else if (action === 'award') {
          check(m.status === 'finished' && !m.practice, '只有已结算的正式比赛才能颁奖');
          const prizes = PRIZE_PLAN[m.slot];
          const awarded = new Set((await this.store.all('SELECT participant_id FROM prizes WHERE activity_id=?', id)).map(p => p.participant_id));
          const ranked = json<Ranking[]>(m.result, []).filter(p => p.eligible && p.score > 0 && !awarded.has(p.participantId));
          check(ranked.length >= prizes.length, '有效获奖人数不足，请核查；不能把正式奖自动发给零分或无资格者');
          for (const [index, tier] of prizes.entries()) {
            await this.store.run('INSERT INTO prizes VALUES(?,?,?,?,?,NULL)', randomUUID(), id, ranked[index].participantId, m.id, tier);
          }
          for (const [tier, cap] of [[1, 2], [2, 4], [3, 10]]) {
            check((await this.store.get('SELECT COUNT(*) AS n FROM prizes WHERE activity_id=? AND tier=?', id, tier)).n <= cap, '奖池上限校验失败');
          }
          await this.store.run("UPDATE matches SET status='awarded' WHERE id=?", m.id);
        } else check(false, '未知控场操作', 400);
      }
      await this.audit(id, staff.username, `host-${action}`, { ...args, requestId });
      await this.touch(id);
      return result;
    });
  }
  async tick() {
    const now = this.now();
    const due = await this.store.all(`SELECT r.*,m.activity_id FROM rounds r JOIN matches m ON m.id=r.match_id
      WHERE (r.status='countdown' AND r.opened_at IS NOT NULL AND r.opened_at<=?)
         OR (r.status='open' AND r.deadline IS NOT NULL AND r.deadline<=?)`, now, now);
    for (const r of due) {
      let next = r.status;
      if (r.deadline !== null && now >= r.deadline) next = 'locked';
      else if (r.status === 'countdown' && now >= r.opened_at) next = 'open';
      if (next !== r.status) await this.store.transaction(async () => {
        const updated = await this.store.run('UPDATE rounds SET status=? WHERE id=? AND status=?', next, r.id, r.status);
        if (updated.affectedRows === 1) await this.touch(r.activity_id);
      });
    }
  }
  async answer(id: string, participantId: string, roundId: string, requestId: string, choice: number) {
    return this.once(`answer:${participantId}:${roundId}`, requestId, { choice }, async () => {
      const m = await this.currentMatch(id), r = m && await this.currentRound(m.id);
      check(r?.id === roundId && r.status === 'open' && this.now() >= r.opened_at && this.now() < r.deadline, '本题尚未开始或已截止');
      check(m.kind !== 'shake', '当前轮次不是答题或竞猜');
      const payload = json<any>(r.payload, {});
      check(payload.input !== 'text', '本题请通过输入框提交名称', 400);
      check(Number.isInteger(choice) && choice >= 0 && choice < payload.options.length, '选项不合法', 400);
      const previous = await this.store.get('SELECT * FROM answers WHERE round_id=? AND participant_id=?', roundId, participantId);
      if (previous?.choice === choice) return { accepted: true, seq: previous.seq, receivedAt: previous.received_at };
      const seq = this.store.sequence(), receivedAt = this.now();
      await this.store.run(`INSERT INTO answers(round_id,participant_id,choice,received_at,seq) VALUES(?,?,?,?,?)
        ON DUPLICATE KEY UPDATE choice=VALUES(choice),received_at=VALUES(received_at),seq=VALUES(seq)`,
      roundId, participantId, choice, receivedAt, seq);
      this.store.afterCommit(() => this.onChange(id));
      return { accepted: true, seq, receivedAt };
    });
  }
  async answerText(id: string, participantId: string, roundId: string, requestId: string, answer: string) {
    check(typeof answer === 'string' && answer.length <= 80, '答案最多 80 个字符', 400);
    const normalized = normalizeQuizAnswer(answer);
    check(normalized.length > 0, '请输入答案', 400);
    return this.once(`text-answer:${participantId}:${roundId}`, requestId, { answer }, async () => {
      const m = await this.currentMatch(id), r = m && await this.currentRound(m.id);
      const race = m && this.quizRace(m);
      check(r?.id === roundId && m.status === 'running' && r.status === 'open' && this.now() >= r.opened_at &&
        (race ? r.deadline === null : this.now() < r.deadline), '本题尚未开始或已截止');
      check(m.kind === 'quiz' && json<any>(r.payload, {}).input === 'text', '当前题目不接受输入答案', 400);
      const correct = (json<any>(r.payload, {}).acceptedAnswers as string[]).some(value => normalizeQuizAnswer(value) === normalized);
      const competing = !!m.practice || json<any[]>(m.roster, []).some(member => member.id === participantId);
      const previous = await this.store.get('SELECT * FROM text_answers WHERE round_id=? AND participant_id=?', roundId, participantId);
      if (previous?.normalized === normalized) return {
        accepted: true, seq: previous.seq, receivedAt: previous.received_at, ...(race ? { correct, competing } : {}),
      };
      const seq = this.store.sequence(), receivedAt = this.now();
      await this.store.run(`INSERT INTO text_answers(round_id,participant_id,answer,normalized,received_at,seq) VALUES(?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE answer=VALUES(answer),normalized=VALUES(normalized),received_at=VALUES(received_at),seq=VALUES(seq)`,
      roundId, participantId, answer.trim(), normalized, receivedAt, seq);
      if (race && correct && competing) await this.resolveQuizRace(id, m, r, participantId);
      else this.store.afterCommit(() => this.onChange(id));
      return { accepted: true, seq, receivedAt, ...(race ? { correct, competing } : {}) };
    });
  }
  async shake(id: string, participantId: string, roundId: string, requestId: string, actions: { index: number; relativeMs: number }[]) {
    return this.once(`shake:${participantId}:${roundId}`, requestId, actions, async () => {
      const a = await this.activity(id), m = await this.currentMatch(id), r = m && await this.currentRound(m.id);
      check(r?.id === roundId && m.kind === 'shake' && r.status === 'open' && this.now() >= r.opened_at && this.now() < r.deadline, '摇一摇尚未开始或已截止');
      const roster = json<any[]>(m.roster, []);
      const member = roster.find(p => p.id === participantId);
      check(member, '未在本局参赛名单内');
      const currentVersion = (await this.store.get('SELECT version FROM participants WHERE id=?', participantId))?.version;
      check(member.credentialVersion === currentVersion, '本轮设备凭证已变更，新凭证不能续传或合并本轮动作，请参加下一场');
      check(member.mode !== 'simulation' || a.rehearsal, '正式活动不接受模拟动作');
      const config = json<GameConfig>(m.config, defaultConfig());
      let previous = await this.store.get('SELECT * FROM shake_actions WHERE round_id=? AND participant_id=? ORDER BY action_index DESC LIMIT 1', roundId, participantId);
      for (const item of actions) {
        check(Number.isInteger(item.index) && Number.isInteger(item.relativeMs), '动作序号或时间不合法', 400);
        const duplicate = await this.store.get('SELECT * FROM shake_actions WHERE round_id=? AND participant_id=? AND action_index=?', roundId, participantId, item.index);
        if (duplicate) { check(duplicate.relative_ms === item.relativeMs, '重复动作内容不一致'); continue; }
        check(item.index === (previous?.action_index ?? 0) + 1, '动作序号不连续，请以已确认记录为准');
        check(item.relativeMs >= 0 && item.relativeMs < r.deadline - r.opened_at &&
          item.relativeMs <= this.now() - r.opened_at + 100 && item.relativeMs >= this.now() - r.opened_at - 1500, '动作时间超出本轮有效窗口');
        check(!previous || item.relativeMs - previous.relative_ms >= config.minShakeIntervalMs, '动作频率异常');
        const seq = this.store.sequence();
        await this.store.run('INSERT INTO shake_actions VALUES(?,?,?,?,?,?)', roundId, participantId, item.index, item.relativeMs, seq, this.now());
        previous = { action_index: item.index, relative_ms: item.relativeMs, seq };
      }
      this.store.afterCommit(() => this.onChange(id));
      return { accepted: true, count: previous?.action_index ?? 0 };
    });
  }
  async rankings(m: any): Promise<Ranking[]> {
    if (m.result) return json(m.result, []);
    const roster = json<any[]>(m.roster, []), config = json<GameConfig>(m.config, defaultConfig());
    const [participants, rounds, activity, answerRows, textAnswerRows, shakeRows, awardedRows] = await Promise.all([
      this.store.all('SELECT * FROM participants WHERE activity_id=? AND admitted_at IS NOT NULL', m.activity_id),
      this.store.all('SELECT * FROM rounds WHERE match_id=?', m.id),
      this.activity(m.activity_id),
      this.store.all(`SELECT x.round_id,x.participant_id,x.choice,x.received_at,x.seq FROM answers x
        JOIN rounds r ON r.id=x.round_id WHERE r.match_id=? AND r.status='revealed'`, m.id),
      this.store.all(`SELECT x.round_id,x.participant_id,x.normalized,x.received_at,x.seq FROM text_answers x
        JOIN rounds r ON r.id=x.round_id WHERE r.match_id=? AND r.status='revealed'`, m.id),
      this.store.all(`SELECT x.round_id,x.participant_id,x.action_index,x.relative_ms,x.seq FROM shake_actions x
        JOIN rounds r ON r.id=x.round_id WHERE r.match_id=? ORDER BY x.round_id,x.participant_id,x.action_index DESC`, m.id),
      this.store.all('SELECT participant_id FROM prizes WHERE activity_id=?', m.activity_id),
    ]);
    const key = (roundId: string, participantId: string) => `${roundId}:${participantId}`;
    const answers = new Map(answerRows.map(row => [key(row.round_id, row.participant_id), row]));
    const textAnswers = new Map(textAnswerRows.map(row => [key(row.round_id, row.participant_id), row]));
    const lastShakes = new Map<string, any>();
    for (const row of shakeRows) {
      const mapKey = key(row.round_id, row.participant_id);
      if (!lastShakes.has(mapKey)) lastShakes.set(mapKey, row);
    }
    const awarded = new Set(awardedRows.map(row => row.participant_id));
    const result = participants.map(p => {
      let score = 0, correct = 0, duration = 0, correctSeq = 0, anySeq = 0;
      const member = roster.find(x => x.id === p.id);
      for (const r of rounds) {
        if (r.status === 'void' || r.status === 'interrupted') continue;
        if (m.kind === 'shake') {
          const last = lastShakes.get(key(r.id, p.id));
          if (last) { score = last.action_index; duration = last.relative_ms; correctSeq = last.seq; }
        } else if (r.status === 'revealed') {
          const payload = json<any>(r.payload, {});
          const text = m.kind === 'quiz' && payload.input === 'text';
          const ans = (text ? textAnswers : answers).get(key(r.id, p.id));
          if (!ans) continue;
          anySeq = Math.max(anySeq, ans.seq);
          const isCorrect = text ? (payload.acceptedAnswers as string[]).some(value => normalizeQuizAnswer(value) === ans.normalized) : ans.choice === payload.answer;
          if (isCorrect && (payload.quizFlow !== 'first-correct' || payload.raceWinnerId === p.id)) {
            score += payload.points; correct++; duration += ans.received_at - r.opened_at; correctSeq = Math.max(correctSeq, ans.seq);
          }
        }
      }
      return { participantId: p.id, nickname: p.nickname, shortId: p.short_id, avatar: p.avatar,
        score, correct, timeMs: roundedTime(duration, m.kind === 'shake' ? config.shakePrecisionMs : 100),
        receiveSeq: correctSeq || anySeq || null, eligible: !!member && !m.practice &&
          (m.kind !== 'shake' || member.mode === 'motion' || !!activity.rehearsal && member.mode === 'simulation'),
        hasAward: awarded.has(p.id), inputMode: member?.mode ?? null, rank: 0 } satisfies Ranking;
    });
    result.sort(compareRankings);
    result.forEach((p, i) => p.rank = i + 1);
    return result;
  }
  async finish(id: string, requestId: string, actor: string) {
    return this.once(`finish:${id}`, requestId, {}, async () => {
      check(await this.nextSlot(id) === 4, '须先完成四场正式颁奖');
      const current = await this.currentMatch(id);
      check(!current || ['awarded', 'void', 'finished'].includes(current.status), '请先完成或作废当前体验轮');
      const people = await this.store.all(`SELECT p.id FROM participants p WHERE p.activity_id=? AND p.admitted_at IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM prizes x WHERE x.activity_id=p.activity_id AND x.participant_id=p.id)`, id);
      for (const p of people) await this.store.run('INSERT INTO prizes VALUES(?,?,?,NULL,4,NULL)', randomUUID(), id, p.id);
      await this.store.run('UPDATE activities SET ended=1,active=0,join_open=0 WHERE id=?', id);
      await this.audit(id, actor, 'activity-finish', { consolation: people.length });
      await this.touch(id);
      return { consolation: people.length };
    });
  }
  async snapshot(id: string, participantId?: string, staff?: Staff, pageId?: string): Promise<Snapshot> {
    return this.store.readTransaction(async () => {
      const a = await this.activity(id), m = await this.currentMatch(id), config = json<GameConfig>(a.config, defaultConfig());
      const r = m && await this.currentRound(m.id), payload = r ? json<any>(r.payload, {}) : {};
      const prizes = await this.store.all(`SELECT x.id,x.participant_id AS participantId,p.nickname,p.short_id AS shortId,
        x.tier,x.match_id AS matchId,x.claimed_at AS claimedAt FROM prizes x JOIN participants p ON p.id=x.participant_id
        WHERE x.activity_id=? ORDER BY x.tier,p.short_id`, id);
      const roster = m ? json<any[]>(m.roster, []) : [];
      const onlineIds = new Set([...this.pages.values()].filter(p => p.activityId === id).map(p => p.participantId));
      const me = participantId ? await this.store.get('SELECT * FROM participants WHERE id=?', participantId) : undefined;
      const ready = me ? await this.store.get('SELECT * FROM readiness WHERE activity_id=? AND participant_id=?', id, me.id) : undefined;
      const answer = r && me ? await this.store.get('SELECT * FROM answers WHERE round_id=? AND participant_id=?', r.id, me.id) : undefined;
      const textQuestion = m?.kind === 'quiz' && payload.input === 'text';
      const textAnswer = r && me && textQuestion
        ? await this.store.get('SELECT * FROM text_answers WHERE round_id=? AND participant_id=?', r.id, me.id) : undefined;
      const questionVisible = !textQuestion || !['ready', 'countdown'].includes(r?.status);
      let lastQuizResult: PublicMatch['lastQuizResult'];
      if (m && this.quizRace(m)) {
        const completed = await this.store.get("SELECT * FROM rounds WHERE match_id=? AND status='revealed' ORDER BY ordinal DESC LIMIT 1", m.id);
        if (completed) {
          const previous = json<any>(completed.payload, {});
          const winner = previous.raceWinnerId
            ? await this.store.get('SELECT id,nickname,short_id FROM participants WHERE id=?', previous.raceWinnerId) : undefined;
          lastQuizResult = {
            roundId: completed.id, index: completed.ordinal, correctText: previous.acceptedAnswers[0],
            skipped: previous.raceResolution === 'skipped', points: previous.points,
            ...(winner ? { winner: { participantId: winner.id, nickname: winner.nickname, shortId: winner.short_id } } : {}),
          };
        }
      }
      let cardProgress: PublicRound['cardProgress'];
      if (m && r && this.progressive(m)) {
        const stageIndex = r.ordinal % CARD_STAGES.length;
        const stage = CARD_STAGES[stageIndex], revealed = r.status === 'revealed';
        cardProgress = { cardIndex: Math.floor(r.ordinal / CARD_STAGES.length), cardCount: CARD_COUNT, stage, stageIndex, selected: !!payload.card };
        if (payload.card && (stageIndex > 0 || revealed)) cardProgress.color = payload.card.suit < 2 ? 'red' : 'black';
        if (payload.card && (stageIndex > 1 || revealed && stage === 'suit')) cardProgress.suit = payload.card.suit;
        if (staff && !payload.card) {
          const draw = await this.store.get('SELECT selections FROM card_decks WHERE match_id=?', m.id);
          const selections = json<number[]>(draw.selections, []);
          cardProgress.availablePicks = Array.from({ length: 52 }, (_, index) => index).filter(index => !selections.includes(index));
        }
      }
      const submitted = r
        ? (await this.store.all(`SELECT participant_id FROM ${textQuestion ? 'text_answers' : 'answers'} WHERE round_id=?`, r.id))
          .filter(x => roster.some(p => p.id === x.participant_id)).length
        : 0;
      const myCount = r && me
        ? (await this.store.get('SELECT COUNT(*) AS n FROM shake_actions WHERE round_id=? AND participant_id=?', r.id, me.id)).n : undefined;
      const publicRound: PublicRound | null = r ? {
        id: r.id, index: r.ordinal, status: r.status, openedAt: r.opened_at, deadline: r.deadline,
        prompt: questionVisible ? payload.prompt : '图片将在主持人开始后显示',
        options: textQuestion ? [] : payload.options, points: payload.points,
        ...(textQuestion ? { input: 'text' as const, ...(questionVisible ? { image: payload.image } : {}) } : {}),
        ...(payload.base ? { base: payload.base } : {}),
        ...(cardProgress ? { cardProgress } : {}),
        ...(r.status === 'revealed' ? { ...(textQuestion ? { correctText: payload.acceptedAnswers[0] } : { answer: payload.answer }), explanation: payload.explanation,
          ...(!cardProgress || cardProgress.stage === 'rank' ? { card: payload.card } : {}) } : {}),
        submitted,
        ...(me ? { myAnswer: answer?.choice, myCount } : {}),
        ...(textAnswer ? { myTextAnswer: textAnswer.answer, ...(r.status === 'revealed' || payload.quizFlow === 'first-correct' ? {
          myTextCorrect: (payload.acceptedAnswers as string[]).some(value => normalizeQuizAnswer(value) === textAnswer.normalized),
        } : {}) } : {}),
      } : null;
      const nextSlot = await this.nextSlot(id);
      const counts = await this.store.get(`SELECT
        (SELECT COUNT(*) FROM participants WHERE activity_id=? AND admitted_at IS NOT NULL) AS admitted,
        (SELECT COUNT(*) FROM readiness WHERE activity_id=? AND ready=1) AS ready`, id, id);
      const rankings = m ? await this.rankings(m) : [];
      const history = (await this.store.all('SELECT * FROM matches WHERE activity_id=? ORDER BY created_at', id))
        .map(x => ({ id: x.id, title: this.title(x), status: x.status }));
      const snapshot: Snapshot = {
        serverTime: this.now(),
        activity: { id, code: a.code, name: a.name, theme: a.theme, rehearsal: !!a.rehearsal, joinOpen: !!a.join_open,
          active: !!a.active, revision: a.revision, nextSlot, ended: !!a.ended },
        counts: { admitted: Number(counts.admitted), online: onlineIds.size, ready: Number(counts.ready), formal: roster.length },
        config: { motionThreshold: config.motionThreshold, minShakeIntervalMs: config.minShakeIntervalMs,
          shakePrecisionMs: config.shakePrecisionMs, motionValidated: config.motionValidated },
        match: m ? { id: m.id, kind: m.kind, slot: m.slot, practice: !!m.practice, status: m.status,
          rosterCount: roster.length, roundCount: this.roundCount(m), round: publicRound, rankings, title: this.title(m),
          ...(this.quizRace(m) ? { quizFlow: 'first-correct' as const, ...(lastQuizResult ? { lastQuizResult } : {}) } : {}) } : null,
        history,
        prizes,
        ...(me ? { me: { id: me.id, nickname: me.nickname, shortId: me.short_id, avatar: me.avatar, ready: !!ready?.ready,
          mode: ready?.mode ?? 'motion', inRoster: roster.some(p => p.id === me.id), award: prizes.find(x => x.participantId === me.id) ?? null } } : {}),
      };
      if (staff) {
        const lock = await this.store.get('SELECT * FROM host_locks WHERE activity_id=?', id);
        snapshot.hostLock = { mine: !!lock && lock.expires > this.now() && lock.session_hash === staff.hash && lock.page_id === pageId,
          owner: lock?.expires > this.now() ? lock.owner : null, expiresAt: lock?.expires ?? 0 };
      }
      return snapshot;
    });
  }
}
