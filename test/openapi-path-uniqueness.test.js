import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('OpenAPI path registry', () => {
  it('contains each route path exactly once', async () => {
    const spec = await readFile(new URL('../docs/openapi.yaml', import.meta.url), 'utf8');
    const paths = [...spec.matchAll(/^  (\/[^:\n]+):\s*$/gm)].map((match) => match[1]);
    const duplicates = paths.filter((path, index) => paths.indexOf(path) !== index);
    assert.deepEqual(duplicates, [], `Duplicate OpenAPI path keys: ${duplicates.join(', ')}`);
  });

  it('documents app release build, scheduling, maintenance, and user-facing fields', async () => {
    const spec = await readFile(new URL('../docs/openapi.yaml', import.meta.url), 'utf8');
    const releaseBlock = spec.split('  /api/v1/admin/releases/{platform}:')[1]?.split('\n  /')[0] || '';
    const configBlock = spec.split('  /api/v1/app/config:')[1]?.split('\n  /')[0] || '';
    for (const property of ['minBuild', 'latestBuild', 'enabled', 'scheduledAt', 'maintenanceMessage', 'updateMessage']) {
      assert.ok(releaseBlock.includes(`${property}:`), `Release API is missing ${property}`);
    }
    assert.ok(configBlock.includes('name: build'), 'App config must document the client build query parameter');
  });

  it('documents the Admin API traffic page bound enforced by request validation', async () => {
    const spec = await readFile(new URL('../docs/openapi.yaml', import.meta.url), 'utf8');
    const trafficBlock = spec.split('  /api/v1/admin/api-traffic:')[1]?.split('\n  /')[0] || '';
    assert.match(trafficBlock, /name: page[\s\S]*?maximum: 100000/);
  });

  it('documents the appointment payment intent and idempotent verification routes', async () => {
    const spec = await readFile(new URL('../docs/openapi.yaml', import.meta.url), 'utf8');
    const intentBlock = spec.split('  /api/v1/patient/appointments/create-payment-intent:')[1]?.split('\n  /')[0] || '';
    const verifyBlock = spec.split('  /api/v1/patient/appointments/verify-and-book:')[1]?.split('\n  /')[0] || '';
    assert.match(intentBlock, /payment_session_id/);
    assert.match(intentBlock, /tempOrderId/);
    assert.match(verifyBlock, /cashfree_order_id/);
    assert.match(verifyBlock, /payment_id/);
    assert.match(verifyBlock, /lost response|network retry/i);
  });

  it('documents client-targeted scheduled home content', async () => {
    const spec = await readFile(new URL('../docs/openapi.yaml', import.meta.url), 'utf8');
    const contentBlock = spec.split('  /api/v1/content:')[1]?.split('\n  /')[0] || '';
    const adminBlock = spec.split('  /api/v1/admin/content:')[1]?.split('\n  /')[0] || '';
    assert.match(contentBlock, /name: platform[\s\S]*?enum: \[web, android, ios\]/);
    assert.match(adminBlock, /platforms:[\s\S]*?uniqueItems: true/);
    assert.match(adminBlock, /Date-only endsAt values include that whole date/);
  });
});
