import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppointmentRepository } from '../src/modules/appointments/infrastructure/AppointmentRepository.js';
import { clearDatabaseBinding, setDatabaseBinding } from '../src/shared/database/runtime.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test('appointment payment-order lookup has a matching D1 expression index', async () => {
  const migration = fs.readFileSync(
    path.resolve(__dirname, '../migrations/0012_appointment_payment_order_index.sql'),
    'utf8',
  );
  assert.match(migration, /idx_clinic_appointments_payment_order_id_read/);
  assert.match(migration, /json_extract\(payload, '\$\.payment_order_id'\)/);

  let statement;
  setDatabaseBinding({
    prepare(sql) {
      statement = { sql, args: [] };
      return {
        bind(...args) {
          statement.args = args;
          return { all: async () => ({ results: [] }) };
        },
      };
    },
  });

  try {
    await new AppointmentRepository().findByPaymentOrderId('synthetic-order-id');
    assert.match(statement.sql, /json_extract\(payload, '\$\.payment_order_id'\) = \?/);
    assert.deepEqual(statement.args, ['synthetic-order-id']);
  } finally {
    clearDatabaseBinding();
  }
});
