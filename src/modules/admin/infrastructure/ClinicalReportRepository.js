import { ClinicalReportModel } from '../../../shared/database/models.js';
import { isDatabaseConnected } from '../../../shared/database/database.js';
import { store } from '../../../shared/database/store.js';
import { getDatabaseBinding } from '../../../shared/database/runtime.js';

export class ClinicalReportRepository {
  async create(report) {
    if (isDatabaseConnected()) return (await ClinicalReportModel.create(report)).toObject();
    const record = {
      ...report,
      visibility: report.visibility || 'Private',
      shared_at: report.shared_at || null,
      visibility_history: report.visibility_history || [],
      created_at: new Date().toISOString(),
    };
    store.clinicalReports.unshift(record);
    return record;
  }

  async listByUserId(userId) {
    if (isDatabaseConnected()) {
      return ClinicalReportModel.find({ userId: Number(userId), deleted_at: null }).sort({ created_at: -1 }).lean();
    }
    return store.clinicalReports.filter((report) => Number(report.userId) === Number(userId) && !report.deleted_at);
  }

  async listSharedByUserId(userId, { limit } = {}) {
    if (isDatabaseConnected()) {
      let query = ClinicalReportModel.find({ userId: Number(userId), visibility: 'Shared', scanning_status: 'clean', deleted_at: null }).sort({ created_at: -1 });
      if (Number.isInteger(limit) && limit > 0) query = query.limit(limit);
      return query.lean();
    }
    let reports = store.clinicalReports
      .filter((report) => Number(report.userId) === Number(userId) && report.visibility === 'Shared' && report.scanning_status === 'clean' && !report.deleted_at)
      .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    if (Number.isInteger(limit) && limit > 0) reports = reports.slice(0, limit);
    return reports;
  }

  async countSharedByUserId(userId) {
    const filter = { userId: Number(userId), visibility: 'Shared', scanning_status: 'clean', deleted_at: null };
    if (isDatabaseConnected()) return ClinicalReportModel.countDocuments(filter);
    return store.clinicalReports.filter((report) =>
      Number(report.userId) === Number(userId) && report.visibility === 'Shared' && report.scanning_status === 'clean' && !report.deleted_at,
    ).length;
  }

  async listArchivedByUserId(userId) {
    if (isDatabaseConnected()) return ClinicalReportModel.find({ userId: Number(userId), deleted_at: { $ne: null } }).sort({ deleted_at: -1 }).lean();
    return store.clinicalReports.filter((report) => Number(report.userId) === Number(userId) && Boolean(report.deleted_at)).sort((a, b) => new Date(b.deleted_at) - new Date(a.deleted_at));
  }

  async findByUserIdAndId(userId, id) {
    if (isDatabaseConnected()) return ClinicalReportModel.findOne({ userId: Number(userId), id, deleted_at: null }).lean();
    return store.clinicalReports.find((report) => Number(report.userId) === Number(userId) && report.id === id && !report.deleted_at) || null;
  }

  async findArchivedByUserIdAndId(userId, id) {
    if (isDatabaseConnected()) return ClinicalReportModel.findOne({ userId: Number(userId), id, deleted_at: { $ne: null } }).lean();
    return store.clinicalReports.find((report) => Number(report.userId) === Number(userId) && report.id === id && Boolean(report.deleted_at)) || null;
  }

  async archiveByUserIdAndId(userId, id, deletedBy = '') {
    const now = new Date();
    const purgeAfter = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const event = { action: 'archived', visibility: 'Private', changed_by: deletedBy, changed_at: now, patient_consent_confirmed: false };
    if (isDatabaseConnected()) return ClinicalReportModel.findOneAndUpdate(
      { userId: Number(userId), id, deleted_at: null },
      { $set: { deleted_at: now, purge_after: purgeAfter, deleted_by: deletedBy, visibility: 'Private', shared_at: null }, $push: { visibility_history: event } },
      { new: true, runValidators: true },
    ).lean();
    const report = store.clinicalReports.find((item) => Number(item.userId) === Number(userId) && item.id === id && !item.deleted_at);
    if (!report) return null;
    Object.assign(report, { deleted_at: now.toISOString(), purge_after: purgeAfter.toISOString(), deleted_by: deletedBy, visibility: 'Private', shared_at: null });
    report.visibility_history = [...(report.visibility_history || []), { ...event, changed_at: now.toISOString() }];
    return { ...report };
  }

  async restoreByUserIdAndId(userId, id) {
    const now = new Date();
    const event = { action: 'restored', visibility: 'Private', changed_by: 'Super Admin', changed_at: now, patient_consent_confirmed: false };
    if (isDatabaseConnected()) return ClinicalReportModel.findOneAndUpdate(
      { userId: Number(userId), id, deleted_at: { $ne: null }, purge_after: { $gt: now } },
      { $set: { deleted_at: null, purge_after: null, deleted_by: '' }, $push: { visibility_history: event } },
      { new: true, runValidators: true },
    ).lean();
    const report = store.clinicalReports.find((item) => Number(item.userId) === Number(userId) && item.id === id && item.deleted_at && new Date(item.purge_after) > now);
    if (!report) return null;
    Object.assign(report, { deleted_at: null, purge_after: null, deleted_by: '' });
    report.visibility_history = [...(report.visibility_history || []), { ...event, changed_at: now.toISOString() }];
    return { ...report };
  }

  async listExpiredArchives(now = new Date(), limit = 100) {
    if (isDatabaseConnected()) return ClinicalReportModel.find({ deleted_at: { $ne: null }, purge_after: { $lte: now } }).sort({ purge_after: 1 }).limit(limit).lean();
    return store.clinicalReports.filter((item) => item.deleted_at && item.purge_after && new Date(item.purge_after) <= now).slice(0, limit);
  }

  async purgeArchived(userId, id) {
    if (isDatabaseConnected()) return ClinicalReportModel.findOneAndDelete({ userId: Number(userId), id, deleted_at: { $ne: null }, purge_after: { $lte: new Date() } }).lean();
    const index = store.clinicalReports.findIndex((item) => Number(item.userId) === Number(userId) && item.id === id && item.deleted_at && new Date(item.purge_after) <= new Date());
    return index < 0 ? null : store.clinicalReports.splice(index, 1)[0];
  }

  async updateVisibilityWithResult(userId, id, visibility, changedBy = '', patientConsentConfirmed = false) {
    const sharedAt = visibility === 'Shared' ? new Date() : null;
    const currentVisibility = await this.findByUserIdAndId(userId, id);
    if (!currentVisibility) return { report: null, changed: false };
    // Keep the safety invariant at the persistence boundary as well as in the
    // controller. The status can change between the controller's check and
    // this write, so a Shared transition must be conditional on a clean scan.
    if (visibility === 'Shared' && currentVisibility.scanning_status !== 'clean') {
      return { report: currentVisibility, changed: false };
    }
    if ((currentVisibility.visibility || 'Private') === visibility) return { report: currentVisibility, changed: false };
    const event = { action: visibility === 'Shared' ? 'shared' : 'hidden', visibility, changed_by: changedBy, changed_at: new Date(), patient_consent_confirmed: patientConsentConfirmed };
    if (isDatabaseConnected()) {
      const report = await ClinicalReportModel.findOneAndUpdate(
        {
          userId: Number(userId),
          id,
          deleted_at: null,
          visibility: { $ne: visibility },
          ...(visibility === 'Shared' ? { scanning_status: 'clean' } : {}),
        },
        { $set: { visibility, shared_at: sharedAt }, $push: { visibility_history: event } },
        { new: true, runValidators: true },
      ).lean();
      if (report) return { report, changed: true };
      const latest = await this.findByUserIdAndId(userId, id);
      return { report: latest, changed: false };
    }
    const report = store.clinicalReports.find((item) => Number(item.userId) === Number(userId) && item.id === id);
    if (!report) return { report: null, changed: false };
    report.visibility = visibility;
    report.shared_at = sharedAt?.toISOString() || null;
    report.visibility_history = [...(report.visibility_history || []), { ...event, changed_at: event.changed_at.toISOString() }];
    return { report: { ...report }, changed: true };
  }

  async updateVisibility(userId, id, visibility, changedBy = '', patientConsentConfirmed = false) {
    const result = await this.updateVisibilityWithResult(userId, id, visibility, changedBy, patientConsentConfirmed);
    return result.report;
  }

  async listByUploadedBy(uploadedBy) {
    const identity = typeof uploadedBy === 'string' ? uploadedBy.trim() : '';
    if (!identity) return [];
    if (isDatabaseConnected()) {
      return ClinicalReportModel.find({ uploaded_by: identity, deleted_at: null }).sort({ created_at: -1 }).lean();
    }
    return store.clinicalReports.filter((report) => report.uploaded_by === identity && !report.deleted_at);
  }

  async listAll() {
    if (isDatabaseConnected()) {
      return ClinicalReportModel.find({ deleted_at: null }).sort({ created_at: -1 }).lean();
    }
    return store.clinicalReports.filter((report) => !report.deleted_at);
  }

  async getDashboardMetrics() {
    if (isDatabaseConnected()) {
      const row = await getDatabaseBinding().prepare(`
        SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN json_extract(payload, '$.visibility') = 'Shared' THEN 1 ELSE 0 END), 0) AS shared
        FROM clinical_reports
        WHERE json_type(payload, '$.deleted_at') IS NULL
           OR json_type(payload, '$.deleted_at') = 'null'
      `).first();
      return { total: Number(row?.total || 0), shared: Number(row?.shared || 0) };
    }
    const records = store.clinicalReports.filter((report) => !report.deleted_at);
    return {
      total: records.length,
      shared: records.filter((report) => report.visibility === 'Shared').length,
    };
  }
}
