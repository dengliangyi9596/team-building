import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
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
export function cookieHash(req: Pick<Request, 'headers'>, name: string) {
  const raw = parseCookie(req.headers.cookie ?? '')[name];
  return raw ? digest(raw) : '';
}
export const playerCookie = (id: string) => `tg_player_${id}`;
export const screenCookie = (id: string) => `tg_screen_${id}`;
export interface Staff { id: string; username: string; role: 'admin' | 'host'; hash: string }
export async function staffSession(store: Store, req: Pick<Request, 'headers'>, now = Date.now()): Promise<Staff | undefined> {
  const hash = cookieHash(req, 'tg_staff');
  const staff = await store.get<Staff>(`SELECT s.id,s.username,s.role FROM staff_sessions x
    JOIN staff s ON s.id=x.staff_id WHERE x.hash=? AND x.expires>?`, hash, now);
  return staff ? { ...staff, hash } : undefined;
}
export async function requireStaff(store: Store, req: Request, admin = false): Promise<Staff> {
  const staff = await staffSession(store, req);
  check(staff, '请先登录管理账号', 401);
  check(!admin || staff.role === 'admin', '只有管理员可以执行此操作', 403);
  return staff;
}
export async function playerSession(store: Store, activityId: string, hash: string, now = Date.now(), readOnly = false) {
  return store.get(`SELECT p.*,s.hash,s.expires FROM player_sessions s
    JOIN participants p ON p.id=s.participant_id JOIN activities a ON a.id=p.activity_id
    WHERE s.hash=? AND p.activity_id=? AND s.revoked=0 AND s.version=p.version
    AND s.expires>? AND p.issued=1 AND (?=1 OR (a.active=1 AND a.ended=0))`, hash, activityId, now, +readOnly);
}
