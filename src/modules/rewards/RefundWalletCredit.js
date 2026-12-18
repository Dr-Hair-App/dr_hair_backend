import { getDatabaseBinding } from '../../shared/database/runtime.js';
import { BadRequestError, ConflictError, ServiceUnavailableError } from '../../shared/errors/index.js';
import { walletEnabled } from './WalletRepository.js';

// The reference is derived from the owned, cancelled entity, never from a client amount.
export async function creditCancellationRefund({ userId, kind, entityId, amountPaise }) {
  const db = getDatabaseBinding();
  if (!db || !walletEnabled()) throw new ServiceUnavailableError('Wallet refunds are unavailable.');
  if (!['order', 'appointment'].includes(kind) || !/^[a-zA-Z0-9_-]+$/.test(String(entityId)) ||
      !Number.isSafeInteger(amountPaise) || amountPaise <= 0) throw new BadRequestError('Invalid wallet refund.');
  const reference = 'refund:' + kind + ':' + entityId;
  await db.prepare("INSERT OR IGNORE INTO wallet_entries(reference,user_id,amount_paise,kind) VALUES (?,?,?,'reversal')")
    .bind(reference, String(userId), amountPaise).run();
  const row = await db.prepare('SELECT user_id,amount_paise FROM wallet_entries WHERE reference = ?').bind(reference).first();
  if (!row || row.user_id !== String(userId) || row.amount_paise !== amountPaise) {
    throw new ConflictError('The wallet refund reference does not match this payment.');
  }
  return reference;
}
