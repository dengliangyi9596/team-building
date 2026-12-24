import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { z } from 'zod';
import { uid } from '../web/uid.ts';

test('安全上下文优先调用原生 randomUUID，并保留正确的 this', () => {
  let called = 0;
  const source = {
    randomUUID() {
      assert.equal(this, source);
      called++;
      return '123e4567-e89b-42d3-a456-426614174000' as const;
    },
    getRandomValues() { throw new Error('不应调用备用路径'); },
  };
  assert.equal(uid(source), '123e4567-e89b-42d3-a456-426614174000');
  assert.equal(called, 1);
});

test('HTTP 缺少 randomUUID 时使用 getRandomValues，编号通过服务端 UUID 校验', () => {
  let calls = 0;
  const source = {
    getRandomValues<T extends ArrayBufferView | null>(array: T): T {
      assert.equal(this, source);
      assert.ok(array instanceof Uint8Array);
      assert.equal(array.length, 16);
      calls++;
      return webcrypto.getRandomValues(array);
    },
  };
  const value = uid(source);
  assert.equal(calls, 1);
  assert.match(value, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(z.string().uuid().parse(value), value);
});

test('备用 UUID 编码保留前导零并正确设置版本及变体位', () => {
  const source = (fill: number) => ({
    getRandomValues<T extends ArrayBufferView | null>(array: T): T {
      assert.ok(array instanceof Uint8Array);
      array.fill(fill);
      return array;
    },
  });
  assert.equal(uid(source(0)), '00000000-0000-4000-8000-000000000000');
  assert.equal(uid(source(255)), 'ffffffff-ffff-4fff-bfff-ffffffffffff');
});

test('随机 API 不可用或失败时显式失败，不使用非安全的随机降级', () => {
  const unsupported = {} as Parameters<typeof uid>[0];
  assert.throws(() => uid(unsupported), /当前浏览器不支持生成请求编号/);
  const failing = {
    getRandomValues() { throw new Error('随机源不可用'); },
  };
  assert.throws(() => uid(failing), /随机源不可用/);
});
