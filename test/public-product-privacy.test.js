import test from 'node:test';
import assert from 'node:assert/strict';
import { ProductController } from '../src/modules/products/presentation/product.controller.js';

test('public catalog hides costs and forces active status while admin retains costs', async () => {
  const product = { id: 'p1', name: 'Serum', status: 'active', unit_cost: 90 };
  let options;
  const controller = new ProductController({
    listProductsUseCase: { async execute(input) { options = input; return { items: [product] }; } },
    getProductByIdUseCase: { async execute() { return product; } },
  });
  let body;
  const res = { status() { return this; }, json(value) { body = value; } };
  const fail = (err) => { throw err; };
  await controller.list({ query: { status: 'all' } }, res, fail);
  assert.equal(options.status, 'active');
  assert.equal(body.data.items[0].unit_cost, undefined);
  await controller.getById({ params: { id: 'p1' } }, res, fail);
  assert.equal(body.data.unit_cost, undefined);
  await controller.getAdminById({ params: { id: 'p1' } }, res, fail);
  assert.equal(body.data.unit_cost, 90);
  product.status = 'draft';
  let error;
  await controller.getById({ params: { id: 'p1' } }, res, (err) => { error = err; });
  assert.equal(error.statusCode, 404);
});
