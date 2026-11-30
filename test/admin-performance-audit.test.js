import test from 'node:test';
import assert from 'node:assert/strict';
import { AuditEventRepository } from '../src/modules/admin/infrastructure/AuditEventRepository.js';
import { HairTestRepository } from '../src/modules/hair_test/infrastructure/HairTestRepository.js';
import { store } from '../src/shared/database/store.js';

test('audit log export returns up to its documented 1000 event cap', async (t) => {
  const original = store.auditEvents;
  store.auditEvents = Array.from({ length: 125 }, (_, index) => ({
    id: `synthetic-audit-${index}`,
    actor: 'Synthetic Admin',
    actorRole: 'admin',
    action: 'test.action',
    target: 'synthetic-target',
    details: {},
    created_at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
  }));
  t.after(() => { store.auditEvents = original; });

  const result = await new AuditEventRepository().exportLogs();
  assert.equal(result.count, 125);
  assert.equal(result.items.length, 125);
});

test('hair-test dashboard summary counts pending assessments and excludes drafts', async (t) => {
  const original = store.hairTests;
  store.hairTests = [
    { id: 'synthetic-1', status: 'pending' },
    { id: 'synthetic-2', status: 'submitted' },
    { id: 'synthetic-3', status: 'under_review' },
    { id: 'synthetic-4', status: 'draft' },
  ];
  t.after(() => { store.hairTests = original; });

  const result = await new HairTestRepository().getStatusSummary();
  assert.equal(result.total, 3);
  assert.equal(result.pending, 1);
  assert.equal(result.submitted, 1);
  assert.equal(result.under_review, 1);
});
