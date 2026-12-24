import { ref } from 'vue';

export const notification = ref('');
let notificationTimer: ReturnType<typeof setTimeout> | undefined;
export function notify(message: string) {
  notification.value = message;
  clearTimeout(notificationTimer);
  notificationTimer = setTimeout(() => notification.value = '', 4500);
}
export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  try {
    const response = await fetch(`/api${path}`, {
      credentials: 'same-origin',
      ...init,
      headers: { ...(typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '操作未完成，请稍后再试');
    return data;
  } catch (error) {
    notify(error instanceof Error && error.message !== 'Failed to fetch' ? error.message : '网络连接不可用，请检查连接');
    throw error;
  }
}
export const post = <T = any>(path: string, data: unknown = {}) => api<T>(path, { method: 'POST', body: JSON.stringify(data) });
export { uid } from './uid';
