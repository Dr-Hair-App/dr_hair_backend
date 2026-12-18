import { createHash } from 'node:crypto';
import { getDatabaseBinding, getWorkerBindings } from '../../shared/database/runtime.js';
import { BadRequestError, ConflictError, NotFoundError, ServiceUnavailableError } from '../../shared/errors/index.js';

const minimum = 1000;
const maximum = 1000000;
const pageSize = 20;

export function walletEnabled() {
  const env = getWorkerBindings() ?? process.env;
  return ['testing', 'staging', 'production'].includes(env.DRHAIR_DEPLOYMENT_ENV)
    && ['TEST', 'PRODUCTION'].includes(String(env.CASHFREE_ENV ?? '').toUpperCase());
}

function database() {
  const binding = getDatabaseBinding();
  if (!binding || !walletEnabled()) throw new ServiceUnavailableError('Sandbox wallet is unavailable.');
  return binding;
}

export async function walletBalance(userId) {
  const row = await database().prepare(
    'SELECT coalesce(sum(amount_paise),0) AS balance FROM wallet_entries WHERE user_id = ?',
  ).bind(String(userId)).first();
  return Math.max(0, row.balance);
}

export async function getWallet(userId, offset = 0, direction = 'all') {
  if (!['all', 'credit', 'debit'].includes(direction)) {
    throw new BadRequestError('Invalid wallet activity filter.');
  }
  const config = { enabled: walletEnabled(), minimum_paise: minimum, maximum_paise: maximum,
    presets_paise: [20000, 50000, 100000, 200000] };
  if (!config.enabled) return { ...config, balance_paise: 0, activity: [], pending: [], next_offset: null };

  const binding = database();
  const [balance, entries, topups] = await binding.batch([
    binding.prepare('SELECT coalesce(sum(amount_paise),0) AS balance FROM wallet_entries WHERE user_id = ?').bind(userId),
    binding.prepare(`SELECT reference, amount_paise, kind, created_at FROM wallet_entries
      WHERE user_id = ? AND (? = 'all' OR (? = 'credit' AND amount_paise > 0) OR (? = 'debit' AND amount_paise < 0))
      ORDER BY created_at DESC, reference DESC LIMIT ? OFFSET ?`).bind(userId,direction,direction,direction,pageSize + 1,offset),
    binding.prepare("SELECT id, amount_paise, status, created_at FROM wallet_topups WHERE user_id = ? AND status = 'pending' ORDER BY created_at DESC,id DESC LIMIT 20").bind(userId),
  ]);
  const activity = entries.results.slice(0, pageSize);
  return { ...config, balance_paise: Math.max(0, balance.results[0].balance),
    activity, pending: topups.results, next_offset: entries.results.length > pageSize ? offset + pageSize : null };
}

export async function startTopup({ userId, amount, requestKey, customer, gateway }) {
  if (!Number.isSafeInteger(amount) || amount < minimum || amount > maximum || amount % 100 !== 0) {
    throw new BadRequestError('Enter a whole rupee amount within the top-up limits.');
  }
  if (typeof requestKey !== 'string' || !/^[a-zA-Z0-9_-]{12,100}$/.test(requestKey)) {
    throw new BadRequestError('A valid idempotency key is required.');
  }
  const binding = database();
  gateway.assertConfigured();
  const id = 'WT-' + createHash('sha256').update(JSON.stringify([userId, requestKey])).digest('hex').slice(0, 32);
  await binding.prepare('INSERT INTO wallet_topups (id,user_id,request_key,amount_paise) VALUES (?,?,?,?) ON CONFLICT(user_id,request_key) DO NOTHING')
    .bind(id,userId,requestKey,amount).run();
  const row = await getTopup(id,userId);
  if (row.amount_paise !== amount || row.status !== 'pending') throw new ConflictError('Start a new top-up for this request.');
  const session = await gateway.createPaymentIntent({ orderId: id, amount: amount / 100, customer, metadata: { reason: 'Sandbox wallet top-up' } });
  return { id, session };
}

async function getTopup(id, userId = null) {
  const row = await database().prepare('SELECT * FROM wallet_topups WHERE id = ? AND (? IS NULL OR user_id = ?)')
    .bind(id,userId,userId).first();
  if (!row) throw new NotFoundError('Wallet top-up not found.');
  return row;
}

export async function reconcileTopup({ id, userId = null, gateway, paymentId = null }) {
  const row = await getTopup(id, userId);
  if (row.status !== 'pending') return { id, status: row.status, amount_paise: row.amount_paise };
  if (!paymentId) {
    const order = await gateway.getPaymentOrder(id);
    if (order.order_id !== id) throw new BadRequestError('Cashfree returned a different order.');
    if (['EXPIRED', 'TERMINATED'].includes(order.order_status)) {
      await database().prepare("UPDATE wallet_topups SET status = 'expired' WHERE id = ? AND status = 'pending'").bind(id).run();
      return { id, status: (await getTopup(id,userId)).status, amount_paise: row.amount_paise };
    }
    if (order.order_status !== 'PAID') return { id, status: 'pending', amount_paise: row.amount_paise };
  }
  const verified = await gateway.verifyCapturedPayment({ orderId: id, paymentId,
    expectedOrderId: id, expectedAmount: row.amount_paise / 100 });
  if (!verified.transaction_id) throw new BadRequestError('Cashfree payment reference is missing.');
  await database().prepare("UPDATE wallet_topups SET status = 'credited', payment_id = ? WHERE id = ? AND status = 'pending'")
    .bind(String(verified.transaction_id),id).run();
  return { id, status: (await getTopup(id,userId)).status, amount_paise: row.amount_paise };
}

export async function recordTopupRefund(id, refund) {
  if (!['SUCCESS', 'PROCESSED'].includes(String(refund?.refund_status).toUpperCase())) return;
  const row = await getTopup(id);
  const refundId = String(refund.cf_refund_id || refund.refund_id || '').trim();
  const amount = Math.round(Number(refund.refund_amount) * 100);
  if (row.status !== 'credited' || !refundId || !(amount > 0) ||
      String(refund.refund_currency || 'INR').toUpperCase() !== 'INR') {
    throw new BadRequestError('Invalid top-up refund.');
  }
  const prefix = 'refund:' + id + ':';
  const reference = prefix + refundId;
  const binding = database();
  const result = await binding.prepare(`INSERT OR IGNORE INTO wallet_entries (reference,user_id,amount_paise,kind)
    SELECT ?,?,?,'topup_refund' WHERE ? <= ? + coalesce((SELECT sum(amount_paise) FROM wallet_entries
      WHERE kind = 'topup_refund' AND substr(reference,1,?) = ?),0)`)
    .bind(reference,row.user_id,-amount,amount,row.amount_paise,prefix.length,prefix).run();
  if (!result.meta.changes && !(await binding.prepare('SELECT 1 FROM wallet_entries WHERE reference = ?').bind(reference).first())) {
    throw new BadRequestError('Refunds exceed the verified top-up.');
  }
  return Boolean(result.meta.changes);
}
