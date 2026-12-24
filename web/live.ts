import { ref, computed, onUnmounted } from 'vue';
import { io, type Socket } from 'socket.io-client';
import { api, notify, uid } from './api';
import type { Snapshot } from '../src/shared/types';

export function useLive() {
  const snapshot = ref<Snapshot | null>(null), connected = ref(false), writable = ref(false);
  const now = ref(Date.now()), synced = ref(false), rtt = ref(0), pageId = uid();
  let socket: Socket | undefined, offset = 0, anchor = performance.now(), anchorWall = Date.now();
  let sampled = 0, bestRtt = Infinity, activityId = '', role = '';
  const displayClock = setInterval(() => now.value = anchorWall + performance.now() - anchor + offset, 80);
  const round = computed(() => snapshot.value?.match?.round);
  const remaining = computed(() => Math.max(0, ((round.value?.status === 'countdown' ? round.value.openedAt : round.value?.deadline) ?? now.value) - now.value));
  const accept = (data: Snapshot) => { snapshot.value = data; };
  function emit<T = any>(event: string, data: unknown = {}, quiet = false): Promise<T> {
    return new Promise((resolve, reject) => {
      if (!socket?.connected) {
        if (!quiet) notify('连接未就绪，操作未提交');
        reject(new Error('连接未就绪')); return;
      }
      socket.timeout(4000).emit(event, data, (timeout: Error | null, response: any) => {
        if (timeout || !response?.ok) {
          const message = timeout ? '服务器未确认本次操作，请以已确认成绩为准' : response.error;
          if (!quiet) notify(message);
          reject(new Error(message)); return;
        }
        resolve(response.data);
      });
    });
  }
  async function synchronize() {
    const before = Date.now(), start = performance.now();
    const result = await emit<{ serverTime: number }>('clock', {}, true);
    const elapsed = performance.now() - start;
    if (elapsed < bestRtt) {
      bestRtt = elapsed;
      offset = result.serverTime - (before + elapsed / 2);
      anchor = performance.now(); anchorWall = Date.now();
      rtt.value = Math.round(elapsed);
    }
    if (++sampled >= 3) synced.value = true;
  }
  async function connect(id: string, userRole: 'player' | 'host' | 'screen') {
    activityId = id; role = userRole;
    socket?.disconnect();
    socket = io({ withCredentials: true, transports: ['websocket', 'polling'], tryAllTransports: true });
    socket.on('snapshot', accept);
    socket.on('access-revoked', () => { writable.value = false; notify('访问凭证已失效，请联系管理员'); });
    socket.on('disconnect', () => { connected.value = false; writable.value = false; synced.value = false; sampled = 0; bestRtt = Infinity; });
    socket.on('connect', async () => {
      connected.value = true;
      try {
        const data = await emit<Snapshot>('subscribe', { activityId, pageId, role });
        accept(data); writable.value = userRole === 'player';
        for (let i = 0; i < 5; i++) await synchronize();
      } catch { writable.value = false; }
    });
  }
  const clockSync = setInterval(() => { if (socket?.connected) void synchronize().catch(() => {}); }, 10_000);
  async function refresh() {
    if (!activityId) return;
    accept(await api<Snapshot>(`/activities/${activityId}/snapshot?pageId=${pageId}&view=${role}`));
  }
  function disconnect() { socket?.disconnect(); }
  onUnmounted(() => { clearInterval(displayClock); clearInterval(clockSync); disconnect(); });
  return { snapshot, connected, writable, now, synced, rtt, pageId, round, remaining, connect, emit, refresh, disconnect,
    serverNow: () => anchorWall + performance.now() - anchor + offset };
}
