import { randomBytes } from 'node:crypto';
import { getDatabaseBinding, getWorkerBindings } from '../../shared/database/runtime.js';
import { BadRequestError, ConflictError, ServiceUnavailableError } from '../../shared/errors/index.js';

const randomCode = (prefix, bytes) => prefix + randomBytes(bytes).toString('hex').toUpperCase();
const randomReferralCode = () => `DH-${randomBytes(4).toString('hex').toUpperCase().slice(0, 7)}`;

function db() {
  const binding = getDatabaseBinding();
  if (!binding) throw new ServiceUnavailableError('Rewards are temporarily unavailable.');
  return binding;
}

function program() {
  const bindings = getWorkerBindings();
  const rawReward = bindings?.REFERRAL_REWARD_INR ?? process.env.REFERRAL_REWARD_INR;
  const hasExplicitReward = rawReward !== undefined && String(rawReward).trim() !== '';
  const amount = hasExplicitReward ? Number(rawReward) : 50;
  const minimumOrder = Number(bindings?.REFERRAL_MIN_ORDER_INR ?? process.env.REFERRAL_MIN_ORDER_INR ?? 500);
  const deployment = bindings?.DRHAIR_DEPLOYMENT_ENV ?? process.env.DRHAIR_DEPLOYMENT_ENV;
  const sandbox = ['staging', 'testing'].includes(deployment);
  const mode = String(bindings?.CASHFREE_ENV ?? process.env.CASHFREE_ENV ?? 'TEST').toUpperCase();
  const enabled = (sandbox ? mode === 'TEST' : mode === 'PRODUCTION') && Number.isSafeInteger(amount) && amount > 0 &&
    Number.isSafeInteger(minimumOrder) && minimumOrder > amount;
  return {
    enabled,
    tiered: !hasExplicitReward,
    amount: enabled ? amount : 0,
    invitee_amount: enabled ? 20 : 0,
    milestone_5_amount: enabled ? (hasExplicitReward ? amount : 100) : 0,
    minimum_order: enabled ? minimumOrder : 0,
    payment_environment: mode === 'PRODUCTION' ? 'PRODUCTION' : 'TEST',
  };
}

export async function getRewards(userId, offset = 0) {
  const database = db();
  const settings = program();
  if (settings.enabled) {
    await database.prepare('INSERT OR IGNORE INTO referral_codes (user_id, code) VALUES (?, ?)')
      .bind(userId, randomReferralCode()).run();
  }
  const [code, claim, totals, activity] = await database.batch([
    database.prepare('SELECT code FROM referral_codes WHERE user_id = ?').bind(userId),
    database.prepare('SELECT 1 FROM referral_claims WHERE invitee_id = ?').bind(userId),
    database.prepare(`SELECT count(CASE WHEN qualified = 1 THEN 1 END) count, count(CASE WHEN status = 'available' THEN 1 END) gift_count, coalesce(sum(CASE WHEN status = 'available' THEN amount ELSE 0 END), 0) balance
      FROM referral_rewards WHERE inviter_id = ?`).bind(userId),
    database.prepare(`SELECT amount, minimum_order, status, claimed_at,
      CASE WHEN status = 'available' THEN reward_code ELSE NULL END AS gift_code
      FROM referral_rewards WHERE inviter_id = ? ORDER BY claimed_at DESC, reward_code LIMIT 26 OFFSET ?`).bind(userId, offset),
  ]);
  const totalReferrals = totals.results[0].count;
  return {
    currency: 'INR',
    enabled: settings.enabled,
    reward_amount: settings.amount,
    invitee_reward_amount: settings.invitee_amount,
    milestone_5_reward: settings.milestone_5_amount,
    free_consultation_at: 10,
    free_consultation_unlocked: totalReferrals >= 10,
    minimum_order: settings.minimum_order,
    code: settings.enabled ? code.results[0]?.code ?? null : null,
    has_applied_code: claim.results.length !== 0,
    available_balance: totals.results[0].balance,
    available_gifts_count: totals.results[0].gift_count,
    total_referrals: totalReferrals,
    activity: activity.results.slice(0, 25),
    next_activity_offset: activity.results.length > 25 ? offset + 25 : null,
  };
}

export async function applyReferral(userId, rawCode) {
  const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
  if (!/^DH-[0-9A-F]{7}(?:[0-9A-F]{9})?$/.test(code)) throw new BadRequestError('Enter a valid referral code.');
  const settings = program();
  if (!settings.enabled) throw new ConflictError('New referrals are currently closed.');
  const database = db();
  const inviter = await database.prepare(`SELECT referral_codes.user_id FROM referral_codes
    JOIN users ON json_extract(users.payload, '$.id') = CAST(referral_codes.user_id AS INTEGER)
    WHERE code = ? AND coalesce(json_extract(users.payload, '$.is_blocked'), 0) = 0
      AND json_extract(users.payload, '$.status') IS NOT 'blocked'`).bind(code).first();
  if (!inviter || inviter.user_id === userId) throw new BadRequestError('This referral code cannot be used.');
  const result = await database.prepare(`INSERT INTO referral_claims
    (invitee_id, inviter_id, reward_code, amount, minimum_order, payment_environment, claimed_at)
    SELECT ?, ?, ?, CASE WHEN ? = 1 AND
      (SELECT count(*) FROM referral_claims WHERE inviter_id = ?) % 10 = 4 THEN 100 ELSE ? END,
      ?, ?, ?
    WHERE NOT EXISTS (SELECT 1 FROM orders WHERE json_extract(payload, '$.user_id') = ?)
    ON CONFLICT(invitee_id) DO NOTHING`)
    .bind(userId, inviter.user_id, randomCode('RG-', 12), Number(settings.tiered), inviter.user_id,
      settings.amount, settings.minimum_order, settings.payment_environment, new Date().toISOString(), userId).run();
  if (!result.meta.changes) {
    const saved = await database.prepare('SELECT inviter_id FROM referral_claims WHERE invitee_id = ?').bind(userId).first();
    if (saved?.inviter_id !== inviter.user_id) throw new ConflictError('A referral code can only be added once, before your first order.');
  }
}

export const isReferralGift = (code) => Boolean(code?.startsWith('RG-'));

export async function findReferralGift(code, userId) {
  if (!userId) return null;
  const reward = await db().prepare(`SELECT amount, minimum_order FROM referral_rewards
    WHERE reward_code = ? AND inviter_id = ? AND status = 'available'`).bind(code, userId).first();
  if (!reward) return null;
  return {
    code,
    status: 'Active',
    discount_type: 'fixed',
    discount_value: reward.amount,
    minimum_order: reward.minimum_order,
  };
}

export async function getInviteeDiscount(userId, subtotalAfterCoupon) {
  const settings = program();
  const database = getDatabaseBinding();
  if (!settings.enabled || !database || subtotalAfterCoupon < settings.minimum_order) return 0;
  const claim = await database.prepare(`SELECT 1 FROM referral_claims WHERE invitee_id = ?
    AND payment_environment = ? AND NOT EXISTS (
      SELECT 1 FROM orders WHERE json_extract(payload, '$.user_id') = ?
        AND (json_extract(payload, '$.fulfillment.status') IS NOT 'Cancelled'
          OR json_extract(payload, '$.payment.paid_at') IS NOT NULL)
    )`).bind(userId, settings.payment_environment, userId).first();
  return claim ? settings.invitee_amount : 0;
}
