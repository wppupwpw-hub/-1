import test from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../api/_lib/supabase.js';
import { handlers } from '../api/_lib/auth-handlers.js';
import dispatch from '../api/auth/[action].js';
const { signup, forgot, reset, 'delete-account': deleteAccount } = handlers;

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


test('delete-account: بلا رمز => 401 ولا يُنفَّذ شيء', async () => {
  const res = mkRes(); await deleteAccount(post({ password: 'x', confirm: true }), res);
  assert.equal(res.code, 401);
});

test('موزّع المصادقة: إجراء مجهول أو اسم من Object.prototype => 404', async () => {
  for (const action of ['nope', 'constructor', '__proto__', 'toString', '']) {
    const res = mkRes(); dispatch({ method: 'POST', headers: {}, query: { action } }, res);
    assert.equal(res.code, 404, action);
  }
});

test('موزّع المصادقة: يوجّه إلى المعالج الصحيح', async () => {
  let res = mkRes(); await dispatch({ method: 'GET', headers: {}, query: { action: 'login' } }, res);
  assert.equal(res.code, 405); // login يقبل POST فقط
  res = mkRes(); await dispatch({ method: 'POST', headers: {}, query: { action: 'delete-account' }, body: { password: 'x', confirm: true } }, res);
  assert.equal(res.code, 401); // محمي بالرمز
  res = mkRes(); await dispatch({ method: 'POST', headers: {}, query: { action: 'signup' }, body: { email: 'x', password: 'a-long-password-1' } }, res);
  assert.equal(res.code, 400);
  for (const a of ['login', 'refresh', 'logout', 'signup', 'forgot', 'reset', 'delete-account']) assert.equal(typeof handlers[a], 'function', a);
});

test('resend: بريد غير صالح => 400، ومسجَّل في الموزّع', async () => {
  assert.equal(typeof handlers.resend, 'function');
  const res = mkRes(); await dispatch({ method: 'POST', headers: {}, query: { action: 'resend' }, body: { email: 'nope' } }, res);
  assert.equal(res.code, 400); assert.equal(res.body.error, 'invalid_email');
});

test('config: يُعلن هل رمز الدعوة مطلوب دون كشف الرمز', async () => {
  let res = mkRes(); await dispatch({ method: 'GET', headers: {}, query: { action: 'config' } }, res);
  assert.deepEqual(res.body, { invite_required: false });
  process.env.SIGNUP_CODE = 'sesame';
  res = mkRes(); await dispatch({ method: 'GET', headers: {}, query: { action: 'config' } }, res);
  delete process.env.SIGNUP_CODE;
  assert.deepEqual(res.body, { invite_required: true }); // لا يظهر الرمز نفسه
});

test('verify: مدخلات غير صالحة => 400 قبل أي اتصال', async () => {
  assert.equal(typeof handlers.verify, 'function');
  const call = async (body) => { const res = mkRes(); await dispatch({ method: 'POST', headers: {}, query: { action: 'verify' }, body }, res); return res; };
  let res = await call({ email: 'nope', code: '123456' }); assert.equal(res.body.error, 'invalid_email');
  res = await call({ email: 'dr@x.dz', code: 'abc123' }); assert.equal(res.body.error, 'invalid_code');
  res = await call({ email: 'dr@x.dz', code: '12' }); assert.equal(res.body.error, 'invalid_code');
  res = await call({ email: 'dr@x.dz' }); assert.equal(res.body.error, 'invalid_code');
  assert.equal(res.code, 400);
});

test('reset بالرمز: التحقق قبل أي اتصال (بريد، رمز، كلمة مرور)', async () => {
  const call = async (body) => { const res = mkRes(); await reset(post(body), res); return res; };
  let res = await call({ email: 'dr@x.dz', code: '123456', password: 'short' }); assert.equal(res.body.error, 'weak_password');
  res = await call({ email: 'nope', code: '123456', password: 'a-long-password-1' }); assert.equal(res.body.error, 'invalid_email');
  res = await call({ email: 'dr@x.dz', code: 'xx', password: 'a-long-password-1' }); assert.equal(res.body.error, 'invalid_code');
});

import devicesHandler from '../api/devices.js';
import ingest from '../api/ingest.js';
import { newDeviceKey, hashKey, parseDeviceToken, keyMatches } from '../api/_lib/device-keys.js';

test('مفاتيح الأجهزة: صيغة، تجزئة، تحليل الرأس، مقارنة بزمن ثابت', () => {
  const key = newDeviceKey();
  assert.match(key, /^dk_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(key, newDeviceKey());
  const stored = hashKey(key);
  assert.equal(stored.length, 64);
  assert.ok(!stored.includes(key)); // المخزَّن تجزئة لا المفتاح
  assert.ok(keyMatches(key, stored));
  assert.ok(!keyMatches(newDeviceKey(), stored));
  assert.ok(!keyMatches(key, 'zz'));
  const id = '5b1f0a52-6c6e-4d0e-9d57-0f5f3a1c9a11';
  assert.deepEqual(parseDeviceToken(`Bearer ${id}.${key}`), { id, key });
  for (const bad of [undefined, '', `Bearer ${id}`, `Bearer x.${key}`, `Basic ${id}.${key}`, `Bearer ${id}.dk_short`, `Bearer ${id}.${key}x`]) assert.equal(parseDeviceToken(bad), null, String(bad));
});

test('ingest: بلا مفتاح أو بصيغة خاطئة => 401 قبل أي اتصال، ولا يقبل غير POST', async () => {
  for (const authorization of [undefined, 'Bearer abc', 'Bearer 5b1f0a52-6c6e-4d0e-9d57-0f5f3a1c9a11.dk_short']) {
    const res = mkRes(); await ingest({ method: 'POST', headers: authorization ? { authorization } : {}, body: { items: [] } }, res);
    assert.equal(res.code, 401);
    assert.equal(res.body.error, 'unauthorized');
  }
  const res = mkRes(); await ingest({ method: 'GET', headers: {} }, res);
  assert.equal(res.code, 405);
});

test('devices: كل العمليات تتطلب حساباً مسجَّلاً', async () => {
  for (const method of ['GET', 'POST', 'DELETE']) {
    const res = mkRes(); await devicesHandler({ method, headers: {}, query: {}, body: {} }, res);
    assert.equal(res.code, 401, method);
  }
});
