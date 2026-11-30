import { IHairTestRepository } from '../domain/IHairTestRepository.js';
import { HairTest } from '../domain/HairTest.js';
import { store } from '../../../shared/database/store.js';
import { isDatabaseConnected } from '../../../shared/database/database.js';
import { HairTestModel, HairTestDraftModel, nextId } from '../../../shared/database/models.js';
import { BadRequestError, NotFoundError } from '../../../shared/errors/index.js';
import { formatPatientCode } from '../../../shared/utils/patient-code.js';
import { getDatabaseBinding } from '../../../shared/database/runtime.js';

const VALID_TRANSITIONS = {
  draft: ['submitted', 'archived'],
  submitted: ['under_review', 'reviewed', 'archived'],
  under_review: ['reviewed', 'submitted', 'archived'],
  reviewed: ['archived'],
  archived: ['submitted'],
};

const toHairTest = (record) => {
  if (!record) return null;
  return new HairTest(typeof record.toObject === 'function' ? record.toObject() : record);
};

const VERIFICATION_STATUSES = new Set([
  'hairDetected',
  'notHair',
  'lowClarity',
  'verificationUnavailable',
]);

export const buildScalpPhotoVerificationUpdate = (results = []) => {
  const set = {};
  const arrayFilters = [];
  const seenFileNames = new Set();
  for (const result of Array.isArray(results) ? results : []) {
    const fileName = typeof result?.file_name === 'string' ? result.file_name : '';
    if (!fileName || seenFileNames.has(fileName) || !VERIFICATION_STATUSES.has(result.status)) continue;
    seenFileNames.add(fileName);
    const identifier = `photo${arrayFilters.length}`;
    set[`scalp_photos.$[${identifier}].verification_status`] = result.status;
    const confidence = Number(result.confidence);
    if (Number.isFinite(confidence)) {
      set[`scalp_photos.$[${identifier}].verification_confidence`] = Math.max(0, Math.min(1, confidence));
    }
    if (typeof result.message === 'string') {
      set[`scalp_photos.$[${identifier}].verification_message`] = result.message.slice(0, 500);
    }
    if (typeof result.details === 'string') {
      set[`scalp_photos.$[${identifier}].verification_details`] = result.details.slice(0, 1000);
    }
    arrayFilters.push({ [`${identifier}.file_name`]: fileName });
  }
  return { set, arrayFilters };
};

export class HairTestRepository extends IHairTestRepository {
  async create(data) {
    const status = data.status || 'submitted';
    const statusHistory = Array.isArray(data.status_history) && data.status_history.length > 0
      ? data.status_history
      : [{
          status,
          changed_at: new Date().toISOString(),
          changed_by: data.changed_by || 'Patient',
          note: data.note || 'Assessment submitted',
        }];

    if (isDatabaseConnected()) {
      const id = await nextId('hairTests', 100);
      const year = new Date().getFullYear();
      const record = await HairTestModel.create({
        ...data,
        status,
        status_history: statusHistory,
        id,
        reference_no: 'HT-' + year + '-' + String(id).padStart(4, '0'),
        created_at: new Date().toISOString().replace('T', ' ').substring(0, 19),
      });
      return toHairTest(record);
    }
    if (data.submission_key && store.hairTests.some((item) =>
      item.userId === data.userId && item.submission_key === data.submission_key)) {
      const error = new Error('Duplicate assessment submission key');
      error.code = 11000;
      throw error;
    }
    const newId = store.hairTests.length > 0 ? Math.max(...store.hairTests.map((t) => t.id)) + 1 : 101;
    const year = new Date().getFullYear();
    const referenceNo = `HT-${year}-${String(newId).padStart(4, '0')}`;

    const newRecord = {
      ...data,
      status,
      status_history: statusHistory,
      id: newId,
      reference_no: referenceNo,
      created_at: new Date().toISOString().replace('T', ' ').substring(0, 19),
    };

    store.hairTests.push(newRecord);
    return new HairTest(newRecord);
  }

  async findBySubmissionKey(userId, submissionKey) {
    if (!submissionKey) return null;
    const numericId = Number(userId);
    if (!Number.isSafeInteger(numericId)) return null;
    if (isDatabaseConnected()) {
      return toHairTest(await HairTestModel.findOne({ userId: numericId, submission_key: submissionKey }).lean());
    }
    return toHairTest(store.hairTests.find((item) => item.userId === numericId && item.submission_key === submissionKey));
  }

  async findByUserId(userId, { includeArchived = false, limit } = {}) {
    const numericId = parseInt(userId, 10);
    const statusFilter = includeArchived ? { $ne: 'draft' } : { $nin: ['draft', 'archived'] };
    if (isDatabaseConnected()) {
      let query = HairTestModel.find({ userId: numericId, status: statusFilter }).sort({ created_at: -1 });
      if (Number.isInteger(limit) && limit > 0) query = query.limit(limit);
      const records = await query.lean();
      return records.map(toHairTest);
    }
    let tests = store.hairTests.filter((t) => t.userId === numericId && t.status !== 'draft' && (includeArchived || t.status !== 'archived'));
    tests.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
    if (Number.isInteger(limit) && limit > 0) tests = tests.slice(0, limit);
    return tests.map((t) => new HairTest(t));
  }

  async findByReferenceNo(referenceNo) {
    if (!referenceNo || (typeof referenceNo === 'string' && !referenceNo.trim())) return null;
    const trimmed = typeof referenceNo === 'string' ? referenceNo.trim() : referenceNo;
    const isNum = Number.isInteger(Number(trimmed)) && String(trimmed) !== '';
    if (isDatabaseConnected()) {
      const query = isNum
        ? { $or: [{ reference_no: String(trimmed) }, { id: Number(trimmed) }] }
        : { reference_no: String(trimmed) };
      return toHairTest(await HairTestModel.findOne(query).lean());
    }
    const test = store.hairTests.find((t) => String(t.reference_no) === String(trimmed) || String(t.id) === String(trimmed));
    return test ? new HairTest(test) : null;
  }

  async findByIdAndUserId(assessmentId, userId) {
    const numericAssessmentId = Number(assessmentId);
    const numericUserId = Number(userId);
    if (!Number.isSafeInteger(numericAssessmentId) || !Number.isSafeInteger(numericUserId)) return null;
    if (isDatabaseConnected()) {
      return toHairTest(await HairTestModel.findOne({ id: numericAssessmentId, userId: numericUserId }).lean());
    }
    const record = store.hairTests.find((item) => Number(item.id) === numericAssessmentId && Number(item.userId) === numericUserId);
    return record ? new HairTest(record) : null;
  }

  async removeScalpPhoto(userId, assessmentId, photoIndex, expectedUrl) {
    const numericUserId = Number(userId);
    const numericAssessmentId = Number(assessmentId);
    if (!Number.isSafeInteger(numericUserId) || !Number.isSafeInteger(numericAssessmentId) || !Number.isInteger(photoIndex) || photoIndex < 0) return null;
    if (isDatabaseConnected()) {
      const record = await HairTestModel.findOne({ id: numericAssessmentId, userId: numericUserId }).lean();
      if (!record) return null;
      const photos = Array.isArray(record.scalp_photos) ? record.scalp_photos : [];
      const photo = photos[photoIndex];
      if (!photo || photo.url !== expectedUrl) return null;
      photos.splice(photoIndex, 1);
      const result = await HairTestModel.updateOne(
        { id: numericAssessmentId, userId: numericUserId, [`scalp_photos.${photoIndex}.url`]: expectedUrl },
        { $set: { scalp_photos: photos } },
      );
      return result.modifiedCount > 0 ? photo : null;
    }
    const record = store.hairTests.find((item) => Number(item.id) === numericAssessmentId && Number(item.userId) === numericUserId);
    if (!record) return null;
    const photos = Array.isArray(record.scalp_photos) ? record.scalp_photos : [];
    const photo = photos[photoIndex];
    if (!photo || photo.url !== expectedUrl) return null;
    record.scalp_photos = [...photos.slice(0, photoIndex), ...photos.slice(photoIndex + 1)];
    return photo;
  }

  async restoreScalpPhoto(userId, assessmentId, photoIndex, photo) {
    const numericUserId = Number(userId);
    const numericAssessmentId = Number(assessmentId);
    if (!Number.isSafeInteger(numericUserId) || !Number.isSafeInteger(numericAssessmentId) || !photo) return false;
    if (isDatabaseConnected()) {
      const record = await HairTestModel.findOne({ id: numericAssessmentId, userId: numericUserId }).lean();
      if (!record) return false;
      const photos = Array.isArray(record.scalp_photos) ? record.scalp_photos : [];
      if (photos.some((item) => item.file_name === photo.file_name)) return true;
      photos.splice(Math.max(0, Math.min(Number(photoIndex) || 0, photos.length)), 0, photo);
      const result = await HairTestModel.updateOne({ id: numericAssessmentId, userId: numericUserId }, { $set: { scalp_photos: photos } });
      return result.modifiedCount > 0;
    }
    const record = store.hairTests.find((item) => Number(item.id) === numericAssessmentId && Number(item.userId) === numericUserId);
    if (!record) return false;
    const photos = Array.isArray(record.scalp_photos) ? record.scalp_photos : [];
    if (photos.some((item) => item.file_name === photo.file_name)) return true;
    photos.splice(Math.max(0, Math.min(Number(photoIndex) || 0, photos.length)), 0, photo);
    record.scalp_photos = photos;
    return true;
  }

  async updateStatus(referenceNo, newStatus, { changed_by = '', note = '' } = {}) {
    const validStatuses = Object.keys(VALID_TRANSITIONS);
    if (!validStatuses.includes(newStatus)) {
      throw new BadRequestError(`Invalid assessment status: ${newStatus}. Allowed: ${validStatuses.join(', ')}.`);
    }

    if (!referenceNo || (typeof referenceNo === 'string' && !referenceNo.trim())) {
      throw new BadRequestError('Reference number is required.');
    }
    const trimmed = typeof referenceNo === 'string' ? referenceNo.trim() : referenceNo;
    const isNum = Number.isInteger(Number(trimmed)) && String(trimmed) !== '';

    if (isDatabaseConnected()) {
      const query = isNum
        ? { $or: [{ reference_no: String(trimmed) }, { id: Number(trimmed) }] }
        : { reference_no: String(trimmed) };
      const record = await HairTestModel.findOne(query);
      if (!record) throw new NotFoundError('Assessment not found for that reference number.');

      const currentStatus = String(record.status || 'submitted').trim().toLowerCase();
      const allowedNext = VALID_TRANSITIONS[currentStatus] || [];
      if (currentStatus !== newStatus && !allowedNext.includes(newStatus)) {
        throw new BadRequestError(`Cannot transition assessment status from ${currentStatus} to ${newStatus}. Allowed transitions: ${allowedNext.join(', ') || 'none'}.`);
      }

      const historyEntry = {
        status: newStatus,
        changed_at: new Date(),
        changed_by: String(changed_by || '').trim(),
        note: String(note || '').trim(),
      };

      record.status = newStatus;
      if (!Array.isArray(record.status_history)) record.status_history = [];
      record.status_history.push(historyEntry);
      await record.save();
      return toHairTest(record);
    }

    const test = store.hairTests.find((t) => String(t.reference_no) === String(trimmed) || (isNum && Number(t.id) === Number(trimmed)));
    if (!test) throw new NotFoundError('Assessment not found for that reference number.');

    const currentStatus = String(test.status || 'submitted').trim().toLowerCase();
    const allowedNext = VALID_TRANSITIONS[currentStatus] || [];
    if (currentStatus !== newStatus && !allowedNext.includes(newStatus)) {
      throw new BadRequestError(`Cannot transition assessment status from ${currentStatus} to ${newStatus}. Allowed transitions: ${allowedNext.join(', ') || 'none'}.`);
    }

    const historyEntry = {
      status: newStatus,
      changed_at: new Date().toISOString(),
      changed_by: String(changed_by || '').trim(),
      note: String(note || '').trim(),
    };

    test.status = newStatus;
    if (!Array.isArray(test.status_history)) test.status_history = [];
    test.status_history.push(historyEntry);
    return new HairTest(test);
  }

  async saveDraft(userId, formData = {}, step = 0) {
    const numericUserId = Number(userId);
    if (!Number.isSafeInteger(numericUserId)) throw new BadRequestError('A valid numeric user id is required.');
    const safeStep = Math.max(0, parseInt(step, 10) || 0);

    if (isDatabaseConnected()) {
      const draft = await HairTestDraftModel.findOneAndUpdate(
        { userId: numericUserId },
        { $set: { formData, step: safeStep, updated_at: new Date() } },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).lean();
      return { userId: draft.userId, formData: draft.formData, step: draft.step, updated_at: draft.updated_at };
    }

    if (!Array.isArray(store.hairTestDrafts)) store.hairTestDrafts = [];
    const index = store.hairTestDrafts.findIndex((d) => d.userId === numericUserId);
    const draftRecord = {
      userId: numericUserId,
      formData,
      step: safeStep,
      updated_at: new Date().toISOString(),
    };
    if (index >= 0) {
      store.hairTestDrafts[index] = draftRecord;
    } else {
      store.hairTestDrafts.push(draftRecord);
    }
    return draftRecord;
  }

  async getDraft(userId) {
    const numericUserId = Number(userId);
    if (!Number.isSafeInteger(numericUserId)) return null;

    if (isDatabaseConnected()) {
      const draft = await HairTestDraftModel.findOne({ userId: numericUserId }).lean();
      return draft ? { userId: draft.userId, formData: draft.formData, step: draft.step, updated_at: draft.updated_at } : null;
    }

    if (!Array.isArray(store.hairTestDrafts)) store.hairTestDrafts = [];
    const draft = store.hairTestDrafts.find((d) => d.userId === numericUserId);
    return draft || null;
  }

  async deleteDraft(userId) {
    const numericUserId = Number(userId);
    if (!Number.isSafeInteger(numericUserId)) return false;

    if (isDatabaseConnected()) {
      const result = await HairTestDraftModel.deleteOne({ userId: numericUserId });
      return result.deletedCount > 0;
    }

    if (!Array.isArray(store.hairTestDrafts)) store.hairTestDrafts = [];
    const index = store.hairTestDrafts.findIndex((d) => d.userId === numericUserId);
    if (index >= 0) {
      store.hairTestDrafts.splice(index, 1);
      return true;
    }
    return false;
  }

  async saveAiAssessment(referenceNo, aiAssessment) {
    const updatedAt = new Date();
    const { set: photoVerificationSet, arrayFilters } = buildScalpPhotoVerificationUpdate(
      aiAssessment?.scalp_photo_verification,
    );
    if (isDatabaseConnected()) {
      const record = await HairTestModel.findOneAndUpdate(
        { reference_no: referenceNo },
        {
          $set: {
            ai_assessment: aiAssessment,
            ai_assessment_status: aiAssessment?.ai_status === 'unavailable' ? 'unavailable' : 'ready',
            ai_assessment_updated_at: updatedAt,
            ...photoVerificationSet,
          },
          $unset: { ai_assessment_locked_at: 1, ai_assessment_locked_by: 1, ai_assessment_error: 1, ai_assessment_queued_at: 1 },
        },
        { new: true, ...(arrayFilters.length ? { arrayFilters } : {}) },
      ).lean();
      return toHairTest(record);
    }

    const test = store.hairTests.find((t) => t.reference_no === referenceNo);
    if (!test) return null;
    test.ai_assessment = aiAssessment;
    const byFileName = new Map(
      (Array.isArray(aiAssessment?.scalp_photo_verification) ? aiAssessment.scalp_photo_verification : [])
        .filter((result) => typeof result?.file_name === 'string' && VERIFICATION_STATUSES.has(result.status))
        .map((result) => [result.file_name, result]),
    );
    test.scalp_photos = (test.scalp_photos || []).map((photo) => {
      const result = byFileName.get(photo.file_name);
      if (!result) return photo;
      return {
        ...photo,
        verification_status: result.status,
        ...(Number.isFinite(Number(result.confidence))
          ? { verification_confidence: Math.max(0, Math.min(1, Number(result.confidence))) }
          : {}),
        ...(typeof result.message === 'string' ? { verification_message: result.message.slice(0, 500) } : {}),
        ...(typeof result.details === 'string' ? { verification_details: result.details.slice(0, 1000) } : {}),
      };
    });
    test.ai_assessment_status = aiAssessment?.ai_status === 'unavailable' ? 'unavailable' : 'ready';
    test.ai_assessment_updated_at = updatedAt;
    delete test.ai_assessment_locked_at;
    delete test.ai_assessment_locked_by;
    delete test.ai_assessment_error;
    delete test.ai_assessment_queued_at;
    return new HairTest(test);
  }

  async claimNextAiAssessment(workerId, { staleAfterMs = 120000, referenceNo } = {}) {
    const now = new Date();
    const staleBefore = new Date(now.getTime() - staleAfterMs);
    if (isDatabaseConnected()) {
      const record = await HairTestModel.findOneAndUpdate(
        {
          ai_assessment: null,
          ...(referenceNo ? { reference_no: referenceNo } : {}),
          status: { $ne: 'archived' },
          $or: [
            { ai_assessment_status: 'queued' },
            { ai_assessment_status: { $exists: false } },
            { ai_assessment_status: 'processing', ai_assessment_locked_at: { $lt: staleBefore } },
          ],
        },
        { $set: { ai_assessment_status: 'processing', ai_assessment_locked_at: now, ai_assessment_locked_by: workerId, ai_assessment_updated_at: now } },
        { new: true, sort: { ai_assessment_queued_at: 1, created_at: 1 } },
      ).lean();
      return toHairTest(record);
    }

    const record = store.hairTests.find((item) => {
      if (referenceNo && item.reference_no !== referenceNo) return false;
      if (item.ai_assessment || item.status === 'archived') return false;
      if (!item.ai_assessment_status || item.ai_assessment_status === 'queued') return true;
      return item.ai_assessment_status === 'processing' && new Date(item.ai_assessment_locked_at || 0) < staleBefore;
    });
    if (!record) return null;
    record.ai_assessment_status = 'processing';
    record.ai_assessment_locked_at = now;
    record.ai_assessment_locked_by = workerId;
    record.ai_assessment_updated_at = now;
    return new HairTest(record);
  }

  async markAiAssessmentFailed(referenceNo, errorCode = 'processing_failed') {
    const updatedAt = new Date();
    const safeError = String(errorCode).slice(0, 80);
    if (isDatabaseConnected()) {
      const record = await HairTestModel.findOneAndUpdate(
        { reference_no: referenceNo, ai_assessment_status: 'processing' },
        {
          $set: {
            ai_assessment_status: 'failed',
            ai_assessment_error: safeError,
            ai_assessment_updated_at: updatedAt,
            'scalp_photos.$[photo].verification_status': 'verificationUnavailable',
            'scalp_photos.$[photo].verification_message': 'Photo verification could not be completed. You can retry the AI check.',
          },
          $unset: { ai_assessment_locked_at: 1, ai_assessment_locked_by: 1, ai_assessment_queued_at: 1 },
        },
        { new: true, arrayFilters: [{ 'photo.verification_status': 'pending' }] },
      ).lean();
      return toHairTest(record);
    }
    const record = store.hairTests.find((item) => item.reference_no === referenceNo && item.ai_assessment_status === 'processing');
    if (!record) return null;
    record.ai_assessment_status = 'failed';
    record.ai_assessment_error = safeError;
    record.ai_assessment_updated_at = updatedAt;
    record.scalp_photos = (record.scalp_photos || []).map((photo) => photo.verification_status === 'pending'
      ? {
        ...photo,
        verification_status: 'verificationUnavailable',
        verification_message: 'Photo verification could not be completed. You can retry the AI check.',
      }
      : photo);
    delete record.ai_assessment_locked_at;
    delete record.ai_assessment_locked_by;
    delete record.ai_assessment_queued_at;
    return new HairTest(record);
  }

  async getAiAssessmentStatus(referenceNo, userId) {
    const numericUserId = Number(userId);
    if (isDatabaseConnected()) {
      const record = await HairTestModel.findOne({ reference_no: referenceNo, userId: numericUserId }).select('reference_no userId patient_code ai_assessment_status ai_assessment ai_assessment_error ai_assessment_updated_at').lean();
      return record ? {
        reference_no: record.reference_no,
        patient_id: record.userId || numericUserId,
        patient_code: record.patient_code || formatPatientCode(record.userId || numericUserId),
        status: record.ai_assessment_status || (record.ai_assessment ? 'ready' : 'queued'),
        ai_assessment: record.ai_assessment || null,
        error_code: record.ai_assessment_error || null,
        updated_at: record.ai_assessment_updated_at || null,
      } : null;
    }
    const record = store.hairTests.find((item) => item.reference_no === referenceNo && Number(item.userId) === numericUserId);
    if (!record) return null;
    return {
      reference_no: record.reference_no,
      patient_id: record.userId || numericUserId,
      patient_code: record.patient_code || formatPatientCode(record.userId || numericUserId),
      status: record.ai_assessment_status || (record.ai_assessment ? 'ready' : 'queued'),
      ai_assessment: record.ai_assessment || null,
      error_code: record.ai_assessment_error || null,
      updated_at: record.ai_assessment_updated_at || null,
    };
  }

  async retryAiAssessment(referenceNo, userId) {
    const numericUserId = Number(userId);
    const updatedAt = new Date();
    if (isDatabaseConnected()) {
      const record = await HairTestModel.findOneAndUpdate(
        { reference_no: referenceNo, userId: numericUserId, ai_assessment_status: 'failed', ai_assessment: null },
        { $set: { ai_assessment_status: 'queued', ai_assessment_queued_at: updatedAt, ai_assessment_updated_at: updatedAt, ai_assessment_error: null } },
        { new: true },
      ).lean();
      return toHairTest(record);
    }
    const record = store.hairTests.find((item) => item.reference_no === referenceNo && Number(item.userId) === numericUserId && item.ai_assessment_status === 'failed' && !item.ai_assessment);
    if (!record) return null;
    record.ai_assessment_status = 'queued';
    record.ai_assessment_queued_at = updatedAt;
    record.ai_assessment_updated_at = updatedAt;
    record.ai_assessment_error = null;
    return new HairTest(record);
  }

  async listAdmin(opts = {}) {
    return this.list(opts);
  }

  async getStatusSummary() {
    if (isDatabaseConnected()) {
      const queryResult = await getDatabaseBinding().prepare(`
        SELECT json_extract(payload, '$.status') AS status, COUNT(*) AS count
        FROM hair_tests
        WHERE (json_type(payload, '$.status') IS NULL
            OR json_type(payload, '$.status') = 'null'
            OR json_extract(payload, '$.status') <> 'draft')
        GROUP BY json_extract(payload, '$.status')
      `).all();
      const result = { total: 0, pending: 0, submitted: 0, under_review: 0, reviewed: 0, archived: 0 };
      for (const row of queryResult?.results || []) {
        const count = Number(row.count || 0);
        const key = String(row.status).toLowerCase();
        if (result[key] !== undefined) result[key] = count;
        result.total += count;
      }
      return result;
    }

    const nonDraft = (store.hairTests || []).filter((record) => record.status !== 'draft');
    return {
      total: nonDraft.length,
      pending: nonDraft.filter((r) => r.status === 'pending' || r.status === 'Pending').length,
      submitted: nonDraft.filter((r) => r.status === 'submitted' || r.status === 'Submitted').length,
      under_review: nonDraft.filter((r) => r.status === 'under_review' || r.status === 'Review').length,
      reviewed: nonDraft.filter((r) => r.status === 'reviewed' || r.status === 'Reviewed').length,
      archived: nonDraft.filter((r) => r.status === 'archived').length,
    };
  }

  async list({ page = 1, limit = 25, status } = {}) {
    const safePage = Math.max(1, parseInt(page, 10) || 1);
    const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));

    const filter = status ? { status } : { status: { $ne: 'draft' } };

    if (isDatabaseConnected()) {
      const [records, total] = await Promise.all([
        HairTestModel.find(filter)
          .sort({ created_at: -1 })
          .skip((safePage - 1) * safeLimit)
          .limit(safeLimit)
          .lean(),
        HairTestModel.countDocuments(filter),
      ]);
      return { items: records.map(toHairTest), total, page: safePage, limit: safeLimit };
    }

    const filtered = store.hairTests.filter((record) => {
      if (status) return record.status === status;
      return record.status !== 'draft';
    });

    const start = (safePage - 1) * safeLimit;
    return {
      items: filtered.slice(start, start + safeLimit).map((record) => new HairTest(record)),
      total: filtered.length,
      page: safePage,
      limit: safeLimit,
    };
  }

  async update(referenceNo, updates = {}) {
    if (!referenceNo || (typeof referenceNo === 'string' && !referenceNo.trim())) {
      throw new BadRequestError('Reference number is required.');
    }
    const trimmed = typeof referenceNo === 'string' ? referenceNo.trim() : referenceNo;
    const isNum = Number.isInteger(Number(trimmed)) && String(trimmed) !== '';
    const query = isNum
      ? { $or: [{ reference_no: String(trimmed) }, { id: Number(trimmed) }] }
      : { reference_no: String(trimmed) };

    const sanitized = { ...updates, updated_at: new Date() };

    if (isDatabaseConnected()) {
      const record = await HairTestModel.findOneAndUpdate(
        query,
        { $set: sanitized },
        { new: true }
      ).lean();
      if (!record) return null;
      return toHairTest(record);
    }

    const test = store.hairTests.find((t) => String(t.reference_no) === String(trimmed) || (isNum && Number(t.id) === Number(trimmed)));
    if (!test) return null;

    Object.assign(test, sanitized, { updated_at: new Date().toISOString() });
    return new HairTest(test);
  }
}

