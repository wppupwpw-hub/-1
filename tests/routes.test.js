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

import signup from '../api/auth/signup.js';
const post = (body) => ({ method: 'POST', headers: {}, body });

test('signup: بريد غير صالح أو كلمة مرور قصيرة => 400 قبل أي اتصال', async () => {
  let res = mkRes(); await signup(post({ email: 'x', password: 'a-long-password-1' }), res);
  assert.equal(res.code, 400); assert.equal(res.body.error, 'invalid_email');
  res = mkRes(); await signup(post({ email: 'dr@x.dz', password: 'short' }), res);
  assert.equal(res.code, 400); assert.equal(res.body.error, 'weak_password');
});

test('signup: عند ضبط SIGNUP_CODE يُرفض الرمز الخاطئ بـ 403', async () => {
  process.env.SIGNUP_CODE = 'sesame';
  process.env.SUPABASE_URL = 'http://127.0.0.1:1'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'x'; // التدقيق يفشل بصمت (best-effort)
  const orig = console.error; console.error = () => {};
  const res = mkRes();
  await signup(post({ email: 'dr@x.dz', password: 'a-long-password-1', invite_code: 'wrong' }), res);
  console.error = orig; delete process.env.SIGNUP_CODE;
  assert.equal(res.code, 403); assert.equal(res.body.error, 'invalid_invite');
});

import forgot from '../api/auth/forgot.js';
import reset from '../api/auth/reset.js';
const jwt = (amr) => `h.${Buffer.from(JSON.stringify({ amr })).toString('base64url')}.s`;

test('forgot: بريد غير صالح => 400', async () => {
  const res = mkRes(); await forgot(post({ email: 'nope' }), res);
  assert.equal(res.code, 400);
});

test('reset: كلمة مرور قصيرة => 400؛ رمز بلا recovery (جلسة دخول عادية) => 401', async () => {
  let res = mkRes(); await reset(post({ access_token: jwt([{ method: 'recovery' }]), password: 'short' }), res);
  assert.equal(res.code, 400); assert.equal(res.body.error, 'weak_password');
  // جلسة دخول عادية مسروقة لا تكفي لتغيير كلمة المرور
  res = mkRes(); await reset(post({ access_token: jwt([{ method: 'password' }]), password: 'a-long-password-1' }), res);
  assert.equal(res.code, 401); assert.equal(res.body.error, 'invalid_recovery');
  res = mkRes(); await reset(post({ access_token: 'garbage', password: 'a-long-password-1' }), res);
  assert.equal(res.code, 401);
  res = mkRes(); await reset(post({ password: 'a-long-password-1' }), res);
  assert.equal(res.code, 401);
});
