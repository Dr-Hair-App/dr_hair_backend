import { IUserRepository } from '../domain/IUserRepository.js';
import { User } from '../domain/User.js';
import { store } from '../../../shared/database/store.js';
import { isDatabaseConnected } from '../../../shared/database/database.js';
import {
  UserModel,
  OtpModel,
  DeviceTokenModel,
  PatientActivityModel,
  ProgressCheckInModel,
  nextUserId,
} from '../../../shared/database/models.js';
import { formatPatientCode, resolvePatientId } from '../../../shared/utils/patient-code.js';
import { BadRequestError, ConflictError } from '../../../shared/errors/index.js';
import { getPatientSegmentSummary, getPatientSegmentUserIds, PATIENT_SEGMENTS } from './patient-segments.js';

const toUser = (record) => {
  if (!record) return null;
  return new User(typeof record.toObject === 'function' ? record.toObject() : record);
};
const cleanEmail = (email) => String(email || '').trim().toLowerCase();
const cleanPhone = (phone) => String(phone || '').replace(/\D/g, '');
const escapeRegex = (value) => value.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
const definedFields = (record) => Object.fromEntries(
  Object.entries(record).filter(([, value]) => typeof value !== 'undefined'),
);

export class UserRepository extends IUserRepository {
  async findById(id, { loadedUser = null } = {}) {
    const numericId = resolvePatientId(id);
    if (!numericId) return null;
    if (loadedUser && resolvePatientId(loadedUser.id) === numericId) return toUser(loadedUser);
    if (isDatabaseConnected()) {
      const record = await UserModel.findOne({ id: numericId }).lean();
      if (!record) return null;
      if (!record.patient_code) {
        record.patient_code = formatPatientCode(record.id);
        await UserModel.updateOne(
          { id: numericId, $or: [{ patient_code: { $exists: false } }, { patient_code: null }, { patient_code: '' }] },
          { $set: { patient_code: record.patient_code } },
        );
      }
      return toUser(record);
    }
    const user = store.users.find((u) => u.id === numericId);
    if (!user) return null;
    user.patient_code ||= formatPatientCode(user.id);
    return new User(user);
  }

  async findByLogin(login) {
    if (!login) return null;
    const clean = String(login).trim().toLowerCase();
    if (isDatabaseConnected()) {
      const filters = [{ email: clean }];
      const digits = clean.includes('@') ? '' : cleanPhone(clean);
      if (digits) filters.push({ phoneNormalized: digits });
      const record = await UserModel.findOne({ $or: filters }).select('id').lean();
      return record ? this.findById(record.id) : (digits ? this.findByPhone(digits) : null);
    }
    const user = store.users.find(
      (u) =>
        (u.email && u.email.toLowerCase() === clean) ||
        (u.phone && u.phone.replace(/[^0-9]/g, '') === clean.replace(/[^0-9]/g, ''))
    );
    return user ? this.findById(user.id) : null;
  }

  async findByEmail(email) {
    if (!email) return null;
    const clean = cleanEmail(email);
    if (isDatabaseConnected()) {
      const record = await UserModel.findOne({ email: clean }).select('id').lean();
      return record ? this.findById(record.id) : null;
    }
    const user = store.users.find((u) => u.email && u.email.toLowerCase() === clean);
    return user ? this.findById(user.id) : null;
  }

  async findWithPasswordByEmail(email) {
    if (!email) return null;
    const clean = cleanEmail(email);
    if (isDatabaseConnected()) {
      const record = await UserModel.findOne({ email: clean })
        .select('+passwordHash')
        .lean();
      if (!record) return null;
      record.patient_code ||= formatPatientCode(record.id);
      return toUser(record);
    }
    const user = store.users.find((u) => u.email && u.email.toLowerCase() === clean);
    if (!user) return null;
    user.patient_code ||= formatPatientCode(user.id);
    return new User(user);
  }

  async findByGoogleId(googleId) {
    if (!googleId) return null;
    const clean = String(googleId).trim();
    if (isDatabaseConnected()) {
      const record = await UserModel.findOne({ googleId: clean }).select('id').lean();
      return record ? this.findById(record.id) : null;
    }
    const user = store.users.find((u) => u.googleId === clean);
    return user ? this.findById(user.id) : null;
  }

  async findByAppleId(appleId) {
    if (!appleId) return null;
    const clean = String(appleId).trim();
    if (isDatabaseConnected()) {
      const record = await UserModel.findOne({ appleId: clean }).select('id').lean();
      return record ? this.findById(record.id) : null;
    }
    const user = store.users.find((u) => u.appleId === clean);
    return user ? this.findById(user.id) : null;
  }

  async findByPhone(phone) {
    if (!phone) return null;
    const clean = cleanPhone(phone);
    if (isDatabaseConnected()) {
      let record = await UserModel.findOne({ phoneNormalized: clean }).select('id').lean();
      // Older Atlas records predate phoneNormalized. Fall back once, then
      // backfill the normalized value so future lookups use the indexed path.
      if (!record) {
        const legacy = await UserModel.find({
          phone: { $exists: true, $ne: '' },
          $or: [{ phoneNormalized: { $exists: false } }, { phoneNormalized: null }, { phoneNormalized: '' }],
        })
          .select('id phone')
          .lean();
        const matches = legacy.filter((item) => cleanPhone(item.phone) === clean);
        if (matches.length > 1) throw new ConflictError('This phone number matches multiple legacy accounts. Resolve the duplicate accounts before signing in.');
        if (matches.length === 1) {
          record = matches[0];
          await UserModel.updateOne(
            { id: record.id, $or: [{ phoneNormalized: { $exists: false } }, { phoneNormalized: null }, { phoneNormalized: '' }] },
            { $set: { phoneNormalized: clean } },
          ).catch(() => {});
        }
      }
      return record ? this.findById(record.id) : null;
    }
    const user = store.users.find((u) => u.phone && u.phone.replace(/[^0-9]/g, '') === clean);
    return user ? this.findById(user.id) : null;
  }

  async findByIds(ids = []) {
    const numericIds = [...new Set(ids.map((id) => Number(id)).filter(Number.isSafeInteger))];
    if (!numericIds.length) return [];
    if (isDatabaseConnected()) {
      const records = await UserModel.find({ id: { $in: numericIds } })
        .select('id patient_code name email phone age gender city occupation platform profile_url role created_at updated_at')
        .lean();
      return records.map((record) => {
        record.patient_code ||= formatPatientCode(record.id);
        return toUser(record);
      });
    }
    return (await Promise.all(numericIds.map((id) => this.findById(id)))).filter(Boolean);
  }

  async create(userData) {
    if (isDatabaseConnected()) {
      const id = await nextUserId();
      return toUser(
        await UserModel.create(definedFields({
          id,
          patient_code: formatPatientCode(id),
          name: userData.name || 'Patient',
          email: cleanEmail(userData.email) || undefined,
          phone: userData.phone || undefined,
          phoneNormalized: cleanPhone(userData.phone) || undefined,
          passwordHash: userData.passwordHash || undefined,
          authProviders: userData.authProviders || ['password'],
          googleId: userData.googleId || undefined,
          appleId: userData.appleId || undefined,
          age: userData.age,
          gender: userData.gender,
          city: userData.city,
          occupation: userData.occupation,
          platform: userData.platform || 'app',
          profile_url: userData.profile_url || null,
          role: 'user',
          created_at: new Date(),
          updated_at: new Date(),
        })),
      );
    }
    const newId = store.users.length > 0 ? Math.max(...store.users.map((u) => u.id)) + 1 : 1;
    const newUserRecord = {
      id: newId,
      patient_code: formatPatientCode(newId),
      name: userData.name,
      email: userData.email,
      phone: userData.phone,
      passwordHash: userData.passwordHash || null,
      authProviders: userData.authProviders || ['password'],
      googleId: userData.googleId || null,
      appleId: userData.appleId || null,
      age: userData.age,
      gender: userData.gender,
      city: userData.city,
      occupation: userData.occupation,
      platform: userData.platform || 'app',
      profile_url: userData.profile_url || null,
      role: 'user',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    store.users.push(newUserRecord);
    return new User(newUserRecord);
  }

  async setPassword(userId, passwordHash) {
    const numericId = resolvePatientId(userId);
    if (!numericId) return false;
    if (isDatabaseConnected()) {
      await UserModel.updateOne(
        { id: numericId },
        { $set: { passwordHash, updated_at: new Date() }, $addToSet: { authProviders: 'password' } },
      );
      return true;
    }
    const user = store.users.find((u) => u.id === numericId);
    if (!user) return false;
    user.passwordHash = passwordHash;
    user.authProviders = [...new Set([...(user.authProviders || []), 'password'])];
    user.updated_at = new Date().toISOString();
    return true;
  }

  async update(id, updateData) {
    const numericId = resolvePatientId(id);
    if (!numericId) return null;
    if (isDatabaseConnected()) {
      const normalized = { ...updateData, updated_at: new Date() };
      if ('email' in normalized) normalized.email = cleanEmail(normalized.email) || undefined;
      if ('phone' in normalized) normalized.phoneNormalized = cleanPhone(normalized.phone) || undefined;
      return toUser(
        await UserModel.findOneAndUpdate({ id: numericId }, normalized, {
          new: true,
          runValidators: true,
        }).lean(),
      );
    }
    const index = store.users.findIndex((u) => u.id === numericId);
    if (index === -1) return null;

    const normalizedStore = { ...updateData };
    if ('email' in normalizedStore) normalizedStore.email = cleanEmail(normalizedStore.email) || undefined;
    if ('phone' in normalizedStore) {
      normalizedStore.phoneNormalized = cleanPhone(normalizedStore.phone) || undefined;
      normalizedStore.phone = normalizedStore.phone ? String(normalizedStore.phone).trim() : null;
    }
    if ('medical_conditions' in normalizedStore) {
      normalizedStore.medical_conditions = Array.isArray(normalizedStore.medical_conditions)
        ? normalizedStore.medical_conditions
        : (normalizedStore.medical_conditions ? [normalizedStore.medical_conditions] : []);
    }

    store.users[index] = {
      ...store.users[index],
      ...normalizedStore,
      updated_at: new Date().toISOString(),
    };

    return new User(store.users[index]);
  }

  async updateAvatar(id, avatarUrl) {
    return this.update(id, { profile_url: avatarUrl });
  }

  async list({ page = 1, limit = 25, search = '', segment = PATIENT_SEGMENTS.accounts_assessments } = {}) {
    const safePage = Math.max(1, parseInt(page, 10) || 1);
    const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));
    const cleanSearch = String(search).trim();
    const cleanSegment = String(segment || PATIENT_SEGMENTS.accounts_assessments);
    if (!Object.values(PATIENT_SEGMENTS).includes(cleanSegment)) throw new BadRequestError('Choose a valid patient segment.');
    const segmentUserIds = cleanSegment === PATIENT_SEGMENTS.accounts_assessments ? null : await getPatientSegmentUserIds(cleanSegment);
    if (isDatabaseConnected()) {
      const filter = { role: 'user' };
      if (segmentUserIds !== null) filter.id = { $in: segmentUserIds };
      if (cleanSearch) {
        const expression = new RegExp(escapeRegex(cleanSearch), 'i');
        const exactPatientId = resolvePatientId(cleanSearch);
        filter.$or = [
          { name: expression },
          { email: expression },
          { phone: expression },
          { patient_code: expression },
          ...(exactPatientId ? [{ id: exactPatientId }] : []),
        ];
      }
      const [records, total] = await Promise.all([
        UserModel.find(filter)
          .select('id patient_code name email phone age gender city occupation platform profile_url role status is_blocked blocked_at blocked_reason last_login_at created_at updated_at')
          .sort({ created_at: -1, id: -1 })
          .skip((safePage - 1) * safeLimit)
          .limit(safeLimit)
          .lean(),
        UserModel.countDocuments(filter),
      ]);
      const withoutCode = records.filter((record) => !record.patient_code);
      if (withoutCode.length) {
        await UserModel.bulkWrite(withoutCode.map((record) => ({
          updateOne: {
            filter: { id: record.id, $or: [{ patient_code: { $exists: false } }, { patient_code: null }, { patient_code: '' }] },
            update: { $set: { patient_code: formatPatientCode(record.id) } },
          },
        })));
        withoutCode.forEach((record) => { record.patient_code = formatPatientCode(record.id); });
      }
      const assessedIds = new Set(await getPatientSegmentUserIds('assessed'));
      return {
        items: records.map((record) => {
          const user = toUser(record);
          user.has_completed_assessment = assessedIds.has(Number(record.id));
          return user;
        }),
        total,
        page: safePage,
        limit: safeLimit,
        segment: cleanSegment,
      };
    }
    const query = cleanSearch.toLowerCase();
    const segmentIds = segmentUserIds === null ? null : new Set(segmentUserIds);
    const matched = store.users.filter((user) => {
      if ((user.role || 'user') !== 'user') return false;
      if (segmentIds !== null && !segmentIds.has(Number(user.id))) return false;
      if (!query) return true;
      const exactMatch = resolvePatientId(cleanSearch) === user.id;
      const textMatch = [user.name, user.email, user.phone, user.patient_code || formatPatientCode(user.id)]
        .some((value) => String(value || '').toLowerCase().includes(query));
      return exactMatch || textMatch;
    });
    const start = (safePage - 1) * safeLimit;
    matched.forEach((user) => { user.patient_code ||= formatPatientCode(user.id); });
    const assessedIds = new Set(await getPatientSegmentUserIds('assessed'));
    return {
      items: matched.slice(start, start + safeLimit).map((record) => {
        const user = new User(record);
        user.has_completed_assessment = assessedIds.has(Number(record.id));
        return user;
      }),
      total: matched.length,
      page: safePage,
      limit: safeLimit,
      segment: cleanSegment,
    };
  }

  async getSegmentSummary() {
    return getPatientSegmentSummary();
  }

  async setStatus(id, { is_blocked, status, blocked_reason = null } = {}) {
    const numericId = resolvePatientId(id);
    if (!numericId) return null;
    const finalBlocked = is_blocked !== undefined ? Boolean(is_blocked) : status === 'blocked';
    const finalStatus = status || (finalBlocked ? 'blocked' : 'active');
    const updateData = {
      is_blocked: finalBlocked,
      status: finalStatus,
      blocked_at: finalBlocked ? new Date() : null,
      blocked_reason: finalBlocked ? (blocked_reason || 'Administrative suspension') : null,
      updated_at: new Date(),
    };
    return this.update(numericId, updateData);
  }

  async deleteAccount(id) {
    const numericId = resolvePatientId(id);
    if (!numericId) return false;

    if (isDatabaseConnected()) {
      const user = await UserModel.findOne({ id: numericId }).lean();
      if (!user) return false;

      // 1. Remove active OTPs for user's phone / email so no pending verification remains
      const identifiers = [user.phone, user.email, user.phoneNormalized].filter(Boolean);
      if (identifiers.length && OtpModel) {
        await OtpModel.deleteMany({
          $or: [
            { identity: { $in: identifiers } },
            { login: { $in: identifiers } },
          ],
        });
      }

      // 2. Remove device push notification tokens
      if (DeviceTokenModel) {
        await DeviceTokenModel.deleteMany({ userId: numericId });
      }

      // 3. Remove transient patient activity and progress check-ins
      if (PatientActivityModel) {
        await PatientActivityModel.deleteMany({ userId: numericId });
      }
      if (ProgressCheckInModel) {
        await ProgressCheckInModel.deleteMany({ userId: numericId });
      }

      // 4. Delete user record permanently from users collection
      // NOTE: Clinical reports, treatments, hair_tests, and appointments remain preserved
      // for clinic doctor records and regulatory medical compliance.
      await UserModel.deleteOne({ id: numericId });
      return true;
    }

    // In-memory store fallback
    const userIndex = store.users.findIndex((u) => u.id === numericId);
    if (userIndex === -1) return false;
    const user = store.users[userIndex];
    const identifiers = [user.phone, user.email].filter(Boolean);

    if (store.otps) {
      if (store.otps instanceof Map) {
        for (const [key, otp] of store.otps) {
          if (identifiers.includes(key) || identifiers.includes(otp?.identity) || identifiers.includes(otp?.login)) {
            store.otps.delete(key);
          }
        }
      } else if (Array.isArray(store.otps)) {
        store.otps = store.otps.filter((o) => !identifiers.includes(o.login));
      }
    }
    if (Array.isArray(store.deviceTokens)) {
      store.deviceTokens = store.deviceTokens.filter((t) => t.userId !== numericId);
    }
    if (Array.isArray(store.patientActivity)) {
      store.patientActivity = store.patientActivity.filter((a) => a.userId !== numericId);
    }
    if (Array.isArray(store.progressCheckIns)) {
      store.progressCheckIns = store.progressCheckIns.filter((c) => c.userId !== numericId);
    }

    store.users.splice(userIndex, 1);
    return true;
  }
}

