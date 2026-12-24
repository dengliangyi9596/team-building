import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Request } from 'express';
import { parseCookie } from 'cookie';
import type { Store } from './store.js';

export class AppError extends Error {
  constructor(public status: number, message: string, public code = 'BUSINESS_ERROR') { super(message); }
}
export function check(condition: unknown, message: string, status = 409): asserts condition {
  if (!condition) throw new AppError(status, message);
}
export const token = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}
export function verifyPassword(password: string, stored: string) {
  const [salt, encoded] = stored.split(':');
  if (!salt || !encoded) return false;
  const supplied = scryptSync(password, salt, 64);
  const expected = Buffer.from(encoded, 'hex');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
export function cookieValue(req: Pick<Request, 'headers'>, name: string) {
  return parseCookie(req.headers.cookie ?? '')[name] ?? '';
}

function authSecret() {
  const value = process.env.AUTH_SECRET;
  if (value && Buffer.byteLength(value) >= 32) return value;
  if (process.env.NODE_ENV === 'production') throw new Error('生产环境必须设置至少 32 字节的 AUTH_SECRET');
  return 'team-games-local-development-only-secret-change-before-production';
}

function signature(body: string) {
  return createHmac('sha256', authSecret()).update(body).digest('base64url');
}

function signSession(payload: Record<string, unknown>) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `v1.${body}.${signature(body)}`;
}

function verifySession<T extends { t: string; e: number }>(value: string, type: T['t'], now: number): T | undefined {
  if (!value) return undefined;
  const [version, body, supplied] = value.split('.');
  if (version !== 'v1' || !body || !supplied) return undefined;
  const expected = signature(body);
  const suppliedBytes = Buffer.from(supplied);
  const expectedBytes = Buffer.from(expected);
  if (suppliedBytes.length !== expectedBytes.length || !timingSafeEqual(suppliedBytes, expectedBytes)) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T;
    return payload.t === type && Number(payload.e) > now ? payload : undefined;
  } catch {
    return undefined;
  }
}

export const playerCookie = (id: string) => `tg_player_${id}`;
export const screenCookie = (id: string) => `tg_screen_${id}`;
export interface Staff { id: string; username: string; role: 'admin' | 'host'; hash: string }

export function signStaffSession(staffId: string, sessionVersion: number, expiresAt: number) {
  return signSession({ t: 'staff', id: staffId, v: sessionVersion, e: expiresAt });
}

export function signPlayerSession(participantId: string, activityId: string, version: number, expiresAt: number) {
  return signSession({ t: 'player', id: participantId, a: activityId, v: version, e: expiresAt });
}

export function signScreenSession(activityId: string, screenHash: string, expiresAt: number) {
  return signSession({ t: 'screen', id: activityId, h: screenHash, e: expiresAt });
}

export async function staffSession(store: Store, req: Pick<Request, 'headers'>, now = Date.now()): Promise<Staff | undefined> {
  const raw = cookieValue(req, 'tg_staff');
  const payload = verifySession<{ t: 'staff'; id: string; v: number; e: number }>(raw, 'staff', now);
  if (!payload) return undefined;
  const staff = await store.get<{ id: string; username: string; role: 'admin' | 'host'; session_version: number }>(
    'SELECT id,username,role,session_version FROM staff WHERE id=?', payload.id);
  if (!staff || Number(staff.session_version) !== Number(payload.v)) return undefined;
  return { id: staff.id, username: staff.username, role: staff.role, hash: digest(raw) };
}

export async function requireStaff(store: Store, req: Request, admin = false): Promise<Staff> {
  const staff = await staffSession(store, req);
  check(staff, '请先登录管理账号', 401);
  check(!admin || staff.role === 'admin', '只有管理员可以执行此操作', 403);
  return staff;
}

export async function playerSession(store: Store, activityId: string, raw: string, now = Date.now(), readOnly = false) {
  const payload = verifySession<{ t: 'player'; id: string; a: string; v: number; e: number }>(raw, 'player', now);
  if (!payload || payload.a !== activityId) return undefined;
  const participant = await store.get(`SELECT p.*,a.active,a.ended FROM participants p
    JOIN activities a ON a.id=p.activity_id
    WHERE p.id=? AND p.activity_id=? AND p.issued=1 AND p.version=?`, payload.id, activityId, payload.v);
  if (!participant) return undefined;
  if (!readOnly && (!participant.active || participant.ended)) return undefined;
  return participant;
}

export async function screenSession(store: Store, activityId: string, raw: string, now = Date.now()) {
  const payload = verifySession<{ t: 'screen'; id: string; h: string; e: number }>(raw, 'screen', now);
  if (!payload || payload.id !== activityId) return undefined;
  const activity = await store.get('SELECT id,screen_hash FROM activities WHERE id=?', activityId);
  return activity?.screen_hash && activity.screen_hash === payload.h ? activity : undefined;
}
