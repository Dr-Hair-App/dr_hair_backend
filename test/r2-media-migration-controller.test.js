import test from 'node:test';
import assert from 'node:assert/strict';
import { MediaController } from '../src/modules/media/presentation/media.controller.js';

function makeResponse() {
  const response = { statusCode: 200, body: null };
  response.status = (code) => { response.statusCode = code; return response; };
  response.json = (body) => { response.body = body; return response; };
  response.set = () => response;
  response.setHeader = () => response;
  return response;
}

test('R2 migration endpoint requires the explicit destructive-action confirmation', async () => {
  const controller = new MediaController({
    mediaReferenceRepository: {},
    r2MediaMigration: { async inventoryPage() { throw new Error('must not run'); } },
  });
  const response = makeResponse();
  let nextError;
  await controller.migrateLayout({ body: { mode: 'migrate' } }, response, (error) => { nextError = error; });
  assert.equal(nextError?.statusCode, 400);
});

test('R2 migration endpoint routes inventory and migration pages with bounded options', async () => {
  const calls = [];
  const migration = {
    async inventoryPage(options) { calls.push(['inventory', options]); return { nextCursor: 'cursor-1', items: [] }; },
    async migratePage(options) { calls.push(['migrate', options]); return { migrated: 2, items: [] }; },
  };
  const controller = new MediaController({ mediaReferenceRepository: {}, r2MediaMigration: migration });
  const response = makeResponse();
  await controller.migrateLayout({ body: { confirmation: 'MOVE_R2_MEDIA_TO_TWO_ROOTS', mode: 'inventory', cursor: 'cursor-1', limit: 20 } }, response, (error) => { throw error; });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.nextCursor, 'cursor-1');
  await controller.migrateLayout({ body: { confirmation: 'MOVE_R2_MEDIA_TO_TWO_ROOTS', mode: 'migrate', cursor: 'cursor-1', limit: 5 } }, makeResponse(), (error) => { throw error; });
  assert.deepEqual(calls, [
    ['inventory', { cursor: 'cursor-1', limit: 20 }],
    ['migrate', { cursor: 'cursor-1', limit: 5 }],
  ]);
});
