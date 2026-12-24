import { after } from 'node:test';
import { createIsolatedDatabase } from '../../tools/tidb-fixture.js';
import { Store } from '../../src/server/store.js';

const fixture = await createIsolatedDatabase('test');
const clearOrder = [
  'operations', 'submissions', 'rounds', 'quiz_images', 'audit', 'matches',
  'participants', 'activities', 'staff',
];

export async function createTestStore() {
  const store = await connectTestStore();
  await store.transaction(async () => {
    for (const table of clearOrder) await store.run(`DELETE FROM ${table}`);
  });
  return store;
}

export async function connectTestStore() {
  return new Store(fixture.config);
}

after(async () => {
  await fixture.drop();
});
