// اختبار دخاني للواجهة على jsdom: يحمّل index.html الحقيقي + station.js مجمَّعاً، مع fetch مزيّف.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { buildSync } from 'esbuild';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const bundle = buildSync({ entryPoints: ['lib/station.js'], bundle: true, format: 'iife', write: false }).outputFiles[0].text;
const windows = [];
// الصفحة فيها rAF و setInterval؛ نغلق النوافذ كي تنتهي عملية الاختبار
after(() => windows.forEach((w) => w.close()));
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function boot(url = 'https://station.test/') {
  const calls = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url, pretendToBeVisual: true,
    beforeParse(w) {
      w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => ({}), set: () => true });
      w.confirm = () => true;
      w.fetch = async (path, opts = {}) => {
        const body = opts.body ? JSON.parse(opts.body) : null;
        calls.push({ path, body, auth: opts.headers?.Authorization });
        const ok = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
        if (path === '/api/auth/login') return ok({ access_token: 'tok', refresh_token: 'ref', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u1', email: 'dr@x.dz' } });
        if (path === '/api/sync') return ok({ results: body.items.map((it) => ({ client_id: it.client_id, ok: true, patient_id: 'p-1', ...(it.measurement ? { measurement_id: 'm-' + it.client_id, status: 'x' } : {}) })) });
        if (path === '/api/auth/logout') return ok({ ok: true });
        return ok({}, 404);
      };
    },
  });
  const w = dom.window;
  windows.push(w);
  w.eval(bundle);
  return { w, doc: w.document, calls };
}

async function login(w, doc) {
  doc.getElementById('login-user').value = 'dr@x.dz';
  doc.getElementById('login-pass').value = 'secret';
  doc.querySelector('#view-login form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await tick(50);
}

function setPatient(w, doc) {
  doc.getElementById('inp-name').value = 'Test Patient';
  doc.getElementById('inp-age').value = '40';
  doc.getElementById('inp-gender').value = 'M';
  doc.getElementById('inp-height').value = '175';
  doc.getElementById('inp-weight').value = '80';
  w.savePatientInfo({ preventDefault() {} });
}

test('لا بيانات مريض أو قياسات وهمية عند البدء ولا زر ضيف', async () => {
  const { doc } = await boot();
  assert.ok(!doc.body.textContent.includes('Belkhiri'));
  assert.equal(doc.getElementById('val-hr').textContent, '--');
  assert.equal(doc.getElementById('login-pass').value, '');
  assert.ok(!doc.body.innerHTML.includes('enterGuestMode'));
});

test('دخول ثم حفظ فحص حرج: الخلاصة حرجة والمزامنة تمرّ بالرمز', async () => {
  const { w, doc, calls } = await boot();
  await login(w, doc);
  assert.ok(doc.getElementById('view-login').classList.contains('hidden'));
  assert.ok(!doc.getElementById('btn-logout').classList.contains('hidden'));

  setPatient(w, doc);
  w.eval('Object.assign(currentVitals,{hr:130,spo2:88,sys:185,dia:110,temp:39.8,glucose:320})');
  w.saveCurrentExam();
  await tick(80);

  assert.match(doc.getElementById('rep-concl-title').textContent, /مقلقة/);
  assert.match(doc.getElementById('rep-st-bp').textContent, /أزمة ارتفاع ضغط/);
  assert.equal(doc.getElementById('rep-name').textContent, 'Test Patient');
  assert.equal(doc.getElementById('history-count').textContent, '1');

  const sync = calls.filter((c) => c.path === '/api/sync');
  assert.ok(sync.length >= 1);
  assert.equal(sync[0].auth, 'Bearer tok');
  const m = sync.flatMap((c) => c.body.items).find((i) => i.measurement);
  assert.equal(m.measurement.hr, 130);
  assert.equal(m.patient.name, 'Test Patient');
  assert.ok(m.patient.client_id);
  assert.equal(w.localStorage.getItem('station.outbox.v1'), '[]'); // الطابور فُرِّغ بعد النجاح
});

test('فحص طبيعي يعطي خلاصة طبيعية (وليس نصاً ثابتاً)', async () => {
  const { w, doc } = await boot();
  await login(w, doc);
  setPatient(w, doc);
  w.eval('Object.assign(currentVitals,{hr:72,spo2:98,sys:118,dia:76,temp:36.6,glucose:90})');
  w.saveCurrentExam();
  assert.match(doc.getElementById('rep-concl-title').textContent, /ضمن النطاق/);
});

test('حفظ بلا قياسات أو بلا مريض لا يُنشئ سجلاً', async () => {
  const { w, doc } = await boot();
  await login(w, doc);
  w.saveCurrentExam(); // لا مريض
  assert.equal(doc.getElementById('history-count').textContent, '0');
  setPatient(w, doc);
  w.saveCurrentExam(); // لا قياسات
  assert.equal(doc.getElementById('history-count').textContent, '0');
});

test('بلا اتصال: العنصر يبقى في الطابور ثم يُزامَن عند العودة', async () => {
  const { w, doc, calls } = await boot();
  await login(w, doc);
  setPatient(w, doc);
  await tick(50);
  Object.defineProperty(w.navigator, 'onLine', { value: false, configurable: true });
  const before = calls.filter((c) => c.path === '/api/sync').length;
  w.eval('Object.assign(currentVitals,{hr:80,spo2:97})');
  w.saveCurrentExam();
  await tick(50);
  assert.equal(calls.filter((c) => c.path === '/api/sync').length, before);
  assert.equal(JSON.parse(w.localStorage.getItem('station.outbox.v1')).length, 1);
  Object.defineProperty(w.navigator, 'onLine', { value: true, configurable: true });
  w.dispatchEvent(new w.Event('online'));
  await tick(80);
  assert.equal(w.localStorage.getItem('station.outbox.v1'), '[]');
});

test('الخروج يمسح كل بيانات المريض المحلية', async () => {
  const { w, doc } = await boot();
  await login(w, doc);
  setPatient(w, doc);
  w.eval('Object.assign(currentVitals,{hr:80,spo2:97})');
  w.saveCurrentExam();
  await tick(60);
  w.reload = () => {};
  await w.logout();
  const left = Object.keys(w.localStorage).filter((k) => k.startsWith('station.'));
  assert.deepEqual(left, []);
});

test('التسجيل: التبديل بين الدخول والإنشاء، وطلب رمز الدعوة عند رفضه', async () => {
  const { w, doc, calls } = await boot();
  const btn = doc.querySelector('#view-login form button[type=submit]');
  assert.match(btn.textContent, /تسجيل الدخول/);
  doc.getElementById('btn-auth-toggle').click();
  assert.match(btn.textContent, /إنشاء حساب/);
  assert.ok(doc.getElementById('invite-wrap').classList.contains('hidden'));

  doc.getElementById('login-user').value = 'new@x.dz';
  doc.getElementById('login-pass').value = 'a-long-password-1';
  w.fetch = async (path, opts) => { calls.push({ path }); return { ok: false, status: 403, json: async () => ({ error: 'invalid_invite' }) }; };
  doc.querySelector('#view-login form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await tick(40);
  assert.ok(calls.some((c) => c.path === '/api/auth/signup'));
  assert.ok(!doc.getElementById('invite-wrap').classList.contains('hidden')); // ظهر حقل الرمز

  w.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
  doc.getElementById('invite-code').value = 'sesame';
  doc.querySelector('#view-login form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await tick(40);
  assert.match(btn.textContent, /تسجيل الدخول/); // عاد لوضع الدخول بعد النجاح
  assert.equal(doc.getElementById('login-pass').value, '');
});

const submit = (w, doc) => doc.querySelector('#view-login form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
const okFetch = (calls) => async (path, opts = {}) => { calls.push({ path, body: opts.body ? JSON.parse(opts.body) : null }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };

test('نسيت كلمة المرور: يخفي حقل كلمة المرور ويرسل البريد فقط', async () => {
  const { w, doc, calls } = await boot();
  doc.getElementById('btn-forgot').click();
  assert.ok(doc.getElementById('login-pass').parentElement.parentElement.classList.contains('hidden'));
  assert.equal(doc.getElementById('login-pass').required, false);
  doc.getElementById('login-user').value = 'dr@x.dz';
  w.fetch = okFetch(calls);
  submit(w, doc); await tick(40);
  const c = calls.find((x) => x.path === '/api/auth/forgot');
  assert.deepEqual(c.body, { email: 'dr@x.dz' });
  assert.match(doc.querySelector('#view-login form button[type=submit]').textContent, /تسجيل الدخول/); // رجع لوضع الدخول
});

test('رابط الاستعادة: يُقرأ الرمز من الـ hash ويُمسح من الرابط ثم يُرسل مع كلمة المرور الجديدة', async () => {
  const { w, doc, calls } = await boot('https://station.test/#access_token=REC123&refresh_token=r&type=recovery');
  assert.equal(w.location.hash, ''); // لا يبقى الرمز في الرابط/السجل
  assert.ok(doc.getElementById('login-user').parentElement.parentElement.classList.contains('hidden'));
  assert.match(doc.querySelector('#view-login form button[type=submit]').textContent, /تعيين كلمة المرور/);
  doc.getElementById('login-pass').value = 'brand-new-password-1';
  w.fetch = okFetch(calls);
  submit(w, doc); await tick(40);
  const c = calls.find((x) => x.path === '/api/auth/reset');
  assert.deepEqual(c.body, { access_token: 'REC123', password: 'brand-new-password-1' });
  assert.match(doc.querySelector('#view-login form button[type=submit]').textContent, /تسجيل الدخول/);
});

test('رابط تأكيد البريد أو رابط منتهٍ: يُمسح الـ hash ولا يدخل وضع الاستعادة', async () => {
  const a = await boot('https://station.test/#access_token=X&type=signup');
  assert.equal(a.w.location.hash, '');
  assert.match(a.doc.querySelector('#view-login form button[type=submit]').textContent, /تسجيل الدخول/);
  const b = await boot('https://station.test/#error=access_denied&error_code=otp_expired');
  assert.equal(b.w.location.hash, '');
});
