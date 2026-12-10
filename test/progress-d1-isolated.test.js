import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { runWithDatabaseBinding } from '../src/shared/database/runtime.js';
import { ProgressCheckInRepository } from '../src/modules/patient/infrastructure/ProgressCheckInRepository.js';

test('progress retry and patient isolation against ephemeral D1', async () => {
  const runtime = new Miniflare({ workers: [{ config: { name: 'isolated-progress-test', compatibilityDate: '2026-11-16', manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } }, env: { DB: { type: 'd1', id: 'isolated-progress-db' } } } }] });
  try {
    const db = await runtime.getD1Database('DB');
    await db.exec(`CREATE TABLE patient_progress_checkins (row_key TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL CHECK (json_valid(payload)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE UNIQUE INDEX idx_patient_progress_checkins_id_0 ON patient_progress_checkins (json_extract(payload, '$.id') ASC);`);
    await runWithDatabaseBinding(db, async () => {
      const repository = new ProgressCheckInRepository();
      const input = { id: 'isolated-checkin', userId: 42, date: new Date('2026-12-10T00:00:00Z'), photos: [] };
      assert.equal((await repository.createOnce(input)).created, true);
      assert.equal((await repository.createOnce(input)).created, false);
      assert.equal((await repository.listByUserId(42)).length, 1);
      assert.equal((await repository.listByUserId(43)).length, 0);
      const simultaneous = { ...input, id: 'concurrent-checkin' };
      let reads = 0;
      let release;
      const bothRead = new Promise((resolve) => { release = resolve; });
      const synchronizedDb = { prepare(sql) {
        const statement = db.prepare(sql);
        return { bind(...args) {
          const bound = statement.bind(...args);
          if (!sql.startsWith('SELECT payload FROM "patient_progress_checkins"') || reads >= 2) return bound;
          return { async all() {
            const result = await bound.all();
            assert.equal(result.results.length, 0, 'both lookups must finish before either insert');
            reads += 1;
            if (reads === 2) release();
            await bothRead;
            return result;
          } };
        } };
      } };
      const results = await runWithDatabaseBinding(synchronizedDb, () => Promise.all([
        repository.createOnce(simultaneous), repository.createOnce(simultaneous),
      ]));
      assert.equal(reads, 2);
      assert.deepEqual(results.map((result) => result.created).sort(), [false, true]);
      assert.equal((await repository.listByUserId(42)).length, 2);
    });
  } finally {
    await runtime.dispose();
  }
});
