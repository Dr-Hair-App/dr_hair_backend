import test from 'node:test';
import assert from 'node:assert/strict';
import { ContentController } from '../src/modules/content/presentation/content.controller.js';
import { HomeLayoutRepository } from '../src/modules/content/infrastructure/HomeLayoutRepository.js';

test('published schedule respects UTC date boundaries and explicit offsets', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-17T18:29:59Z') });
  const repository = new HomeLayoutRepository();
  const sections = [{ id: 'audit-schedule', type: 'dialog', order: 0, items: [
    { id: 'date', title: 'Date', metadata: { startsAt: '2026-12-18', endsAt: '2026-12-18' } },
    { id: 'offset', title: 'Offset', metadata: { startsAt: '2026-12-18T00:00:00+05:30', endsAt: '2026-12-18T01:00:00+05:30' } },
  ] }];
  await repository.publish('mobile_home', { sections, expectedActiveRevision: 0 });
  const controller = new ContentController({ contentRepository: {}, homeLayoutRepository: repository });
  async function ids() {
    let body;
    const res = { set() { return this; }, status() { return this; }, json(value) { body = value; return this; } };
    await controller.getPublishedHomeLayout({ query: { platform: 'web', surface: 'mobile_home' }, get: () => '' }, res, error => { throw error; });
    return body.data.sections.flatMap(section => section.items.map(item => item.id));
  }
  assert.deepEqual(await ids(), []);
  t.mock.timers.setTime(new Date('2026-12-17T18:30:00Z').getTime());
  assert.deepEqual(await ids(), ['offset']);
  t.mock.timers.setTime(new Date('2026-12-17T19:30:00Z').getTime());
  assert.deepEqual(await ids(), []);
  t.mock.timers.setTime(new Date('2026-12-18T00:00:00Z').getTime());
  assert.deepEqual(await ids(), ['date']);
  t.mock.timers.setTime(new Date('2026-12-19T00:00:00Z').getTime());
  assert.deepEqual(await ids(), []);
});
