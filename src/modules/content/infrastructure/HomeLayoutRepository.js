import { randomUUID } from 'node:crypto';
import { isDatabaseConnected } from '../../../shared/database/database.js';
import { getDatabaseBinding } from '../../../shared/database/runtime.js';
import {
  HomeLayoutActiveModel,
  HomeLayoutDraftModel,
  HomeLayoutRevisionModel,
} from '../../../shared/database/models.js';
import { store } from '../../../shared/database/store.js';

const draftKey = (surface) => `home-layout:${surface}`;
const activeKey = (surface, platform, locale) => `home-layout:${surface}:${platform}:${locale}`;

export class HomeLayoutRepository {
  async getDraft(surface) {
    if (isDatabaseConnected()) return HomeLayoutDraftModel.findOne({ _id: draftKey(surface) }).lean();
    store.homeLayoutDrafts ||= {};
    return store.homeLayoutDrafts[surface] || null;
  }

  async saveDraft(surface, sections, expectedDraftRevision = 0, actor = 'admin') {
    const current = await this.getDraft(surface);
    const currentRevision = Number(current?.draftRevision || 0);
    if (currentRevision !== Number(expectedDraftRevision)) {
      const error = new Error('This home layout changed after you opened it. Reload before saving.');
      error.statusCode = 409;
      error.code = 'STALE_DRAFT';
      throw error;
    }
    const draft = {
      _id: draftKey(surface), surface, draftRevision: currentRevision + 1,
      sections, updatedBy: actor, updatedAt: new Date().toISOString(),
    };
    if (isDatabaseConnected()) {
      if (current) {
        const saved = await HomeLayoutDraftModel.findOneAndUpdate({ _id: draft._id, draftRevision: currentRevision }, { $set: draft }, { new: true });
        if (!saved) { const error = new Error('This home layout changed after you opened it. Reload before saving.'); error.statusCode = 409; error.code = 'STALE_DRAFT'; throw error; }
        return saved;
      }
      return HomeLayoutDraftModel.create(draft);
    }
    store.homeLayoutDrafts ||= {};
    store.homeLayoutDrafts[surface] = draft;
    return draft;
  }

  async getActive(surface, platform, locale) {
    const key = activeKey(surface, platform, locale);
    if (isDatabaseConnected()) return HomeLayoutActiveModel.findOne({ _id: key }).lean();
    store.homeLayoutActive ||= {};
    return store.homeLayoutActive[key] || null;
  }

  async getRevision(surface, revision) {
    if (isDatabaseConnected()) return HomeLayoutRevisionModel.findOne({ surface, revision: Number(revision) }).lean();
    store.homeLayoutRevisions ||= [];
    return store.homeLayoutRevisions.find((entry) => entry.surface === surface && entry.revision === Number(revision)) || null;
  }

  async listRevisions(surface, limit = 50) {
    if (isDatabaseConnected()) return HomeLayoutRevisionModel.find({ surface }).sort({ revision: -1 }).limit(limit).lean();
    store.homeLayoutRevisions ||= [];
    return store.homeLayoutRevisions.filter((entry) => entry.surface === surface).sort((a, b) => b.revision - a.revision).slice(0, limit);
  }

  async publish(surface, { sections, expectedActiveRevision = 0, actor = 'admin', idempotencyKey, rollbackFrom = null }) {
    store.homeLayoutIdempotency ||= {};
    const idempotencyId = `${surface}:${idempotencyKey || ''}`;
    if (idempotencyKey && store.homeLayoutIdempotency[idempotencyId]) return store.homeLayoutIdempotency[idempotencyId];
    if (idempotencyKey && isDatabaseConnected()) {
      const previous = await HomeLayoutRevisionModel.findOne({ surface, idempotencyKey }).lean();
      if (previous) return previous;
    }
    const targets = ['web', 'android', 'ios'];
    const active = await this.getActive(surface, 'web', 'en-IN');
    const activeRevision = Number(active?.revision || 0);
    if (activeRevision !== Number(expectedActiveRevision)) {
      const error = new Error(`Published revision is ${activeRevision}; refresh before publishing.`);
      error.statusCode = 409;
      error.code = 'STALE_ACTIVE_REVISION';
      throw error;
    }
    const existing = await this.listRevisions(surface, 1);
    const revision = Number(existing[0]?.revision || 0) + 1;
    const snapshot = {
      _id: `${surface}:${revision}`, id: randomUUID(), surface, revision,
      schemaVersion: 1, sections, createdAt: new Date().toISOString(), createdBy: actor,
      rollbackFrom, ...(idempotencyKey ? { idempotencyKey } : {}),
    };
    if (isDatabaseConnected()) {
      const database = getDatabaseBinding();
      if (database?.batch) {
        const expectedCount = activeRevision === 0 ? 0 : targets.length;
        const revisionStatement = database.prepare(`INSERT INTO "home_layout_revisions" (row_key, payload) SELECT ?, ? WHERE (SELECT COUNT(*) FROM "home_layout_active" WHERE json_extract(payload, '$.surface') = ? AND json_extract(payload, '$.revision') = ?) = ?`).bind(snapshot._id, JSON.stringify(snapshot), surface, activeRevision, expectedCount);
        const activeStatements = targets.map((platform) => {
          const key = activeKey(surface, platform, 'en-IN');
          const activePayload = { _id: key, surface, platform, locale: 'en-IN', revision, revisionId: snapshot.id, updatedAt: snapshot.createdAt };
          return database.prepare(`INSERT INTO "home_layout_active" (row_key, payload) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM "home_layout_revisions" WHERE row_key = ?) ON CONFLICT(row_key) DO UPDATE SET payload = excluded.payload, updated_at = CURRENT_TIMESTAMP`).bind(key, JSON.stringify(activePayload), snapshot._id);
        });
        const results = await database.batch([revisionStatement, ...activeStatements]);
        if (Number(results?.[0]?.meta?.changes || 0) !== 1) {
          const error = new Error('Published revision changed; refresh before publishing.'); error.statusCode = 409; error.code = 'STALE_ACTIVE_REVISION'; throw error;
        }
      } else {
        await HomeLayoutRevisionModel.create(snapshot);
        for (const platform of targets) {
          const key = activeKey(surface, platform, 'en-IN');
          await HomeLayoutActiveModel.findOneAndUpdate({ _id: key }, { $set: { _id: key, surface, platform, locale: 'en-IN', revision, revisionId: snapshot.id, updatedAt: snapshot.createdAt } }, { upsert: true, new: true });
        }
      }
    } else {
      store.homeLayoutRevisions ||= [];
      store.homeLayoutActive ||= {};
      store.homeLayoutRevisions.push(snapshot);
      for (const platform of targets) {
        const key = activeKey(surface, platform, 'en-IN');
        store.homeLayoutActive[key] = { surface, platform, locale: 'en-IN', revision, revisionId: snapshot.id, updatedAt: snapshot.createdAt };
      }
    }
    if (idempotencyKey) store.homeLayoutIdempotency[idempotencyId] = snapshot;
    return snapshot;
  }
}
