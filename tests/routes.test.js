import test from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../api/_lib/supabase.js';

const mkRes = () => {
  const r = { code: null, body: null, headers: {} };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.end = () => r;
  r.setHeader = (k, v) => { r.headers[k] = v; };
  return r;
};

test('طريقة غير مدعومة => 405 مع Allow', async () => {
  const res = mkRes();
  await route({ GET: async () => {} }, { auth: false })({ method: 'POST', headers: {} }, res);
  assert.equal(res.code, 405);
  assert.equal(res.headers.Allow, 'GET');
});

test('طلب محمي بلا رمز => 401 ولا يُستدعى المعالج', async () => {
  let called = false;
  const res = mkRes();
  await route({ GET: async () => { called = true; } })({ method: 'GET', headers: {} }, res);
  assert.equal(res.code, 401);
  assert.equal(called, false);
});

test('رمز بصيغة خاطئة => 401', async () => {
  const res = mkRes();
  await route({ GET: async () => {} })({ method: 'GET', headers: { authorization: 'Basic abc' } }, res);
  assert.equal(res.code, 401);
});

test('خطأ داخلي لا يُسرِّب تفاصيله', async () => {
  const res = mkRes();
  const orig = console.error; console.error = () => {};
  await route({ GET: async () => { throw new Error('db password=secret'); } }, { auth: false })({ method: 'GET', headers: {} }, res);
  console.error = orig;
  assert.equal(res.code, 500);
  assert.deepEqual(res.body, { error: 'internal_error' });
});

test('أخطاء 4xx تُرجع رمزها ورسالتها', async () => {
  const res = mkRes();
  await route({ GET: async () => { const e = new Error('invalid_hr'); e.status = 400; throw e; } }, { auth: false })({ method: 'GET', headers: {} }, res);
  assert.equal(res.code, 400);
  assert.deepEqual(res.body, { error: 'invalid_hr' });
});

test('كل الردود no-store', async () => {
  const res = mkRes();
  await route({ GET: async (q, r) => r.status(200).json({}) }, { auth: false })({ method: 'GET', headers: {} }, res);
  assert.equal(res.headers['Cache-Control'], 'no-store');
});
