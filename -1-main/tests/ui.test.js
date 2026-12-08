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

async function boot(url = 'https://station.test/', inviteRequired = false, native = null) {
  const calls = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously', url, pretendToBeVisual: true,
    beforeParse(w) {
      w.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => ({}), set: () => true });
      w.confirm = () => true;
      w.__inviteRequired = inviteRequired;
      if (native) { w.Capacitor = { isNativePlatform: () => true }; w.StationNativeBle = native; }
      w.fetch = async (path, opts = {}) => {
        const body = opts.body ? JSON.parse(opts.body) : null;
        calls.push({ path, body, auth: opts.headers?.Authorization });
        const ok = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
        if (path === '/api/auth/login') return ok({ access_token: 'tok', refresh_token: 'ref', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u1', email: 'dr@x.dz' } });
        if (path === '/api/sync') return ok({ results: body.items.map((it) => ({ client_id: it.client_id, ok: true, patient_id: 'p-1', ...(it.measurement ? { measurement_id: 'm-' + it.client_id, status: 'x' } : {}) })) });
        if (path === '/api/auth/logout') return ok({ ok: true });
        if (path === '/api/auth/config') return ok({ invite_required: w.__inviteRequired ?? false });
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

test('التسجيل: يظهر رمز الدعوة منذ البداية، والنجاح ينقل إلى شاشة رمز التأكيد', async () => {
  const { w, doc, calls } = await boot();
  const btn = doc.querySelector('#view-login form button[type=submit]');
  assert.match(btn.textContent, /تسجيل الدخول/);
  doc.getElementById('btn-auth-toggle').click();
  assert.match(btn.textContent, /إنشاء حساب/);
  assert.ok(!doc.getElementById('invite-wrap').classList.contains('hidden')); // يظهر منذ البداية لا بعد الرفض

  doc.getElementById('login-user').value = 'new@x.dz';
  doc.getElementById('login-pass').value = 'a-long-password-1';
  w.fetch = async (path) => { calls.push({ path }); return { ok: false, status: 403, json: async () => ({ error: 'invalid_invite' }) }; };
  doc.querySelector('#view-login form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await tick(40);
  assert.ok(calls.some((c) => c.path === '/api/auth/signup'));
  assert.match(doc.getElementById('invite-label').textContent, /مطلوب/);

  w.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
  doc.getElementById('invite-code').value = 'sesame';
  doc.querySelector('#view-login form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
  await tick(40);
  assert.match(btn.textContent, /تأكيد الحساب/); // انتقل لإدخال الرمز
  assert.ok(!doc.getElementById('code-wrap').classList.contains('hidden'));
  assert.ok(doc.getElementById('login-pass').parentElement.parentElement.classList.contains('hidden'));
  assert.match(doc.getElementById('auth-notice').textContent, /رمز التأكيد/);
  assert.equal(doc.getElementById('login-user').value, 'new@x.dz'); // البريد باقٍ
});

const submit = (w, doc) => doc.querySelector('#view-login form').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true }));
const okFetch = (calls) => async (path, opts = {}) => { calls.push({ path, body: opts.body ? JSON.parse(opts.body) : null }); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };

test('نسيت كلمة المرور: يرسل البريد ثم شاشة رمز + كلمة مرور جديدة', async () => {
  const { w, doc, calls } = await boot();
  doc.getElementById('btn-forgot').click();
  assert.ok(doc.getElementById('login-pass').parentElement.parentElement.classList.contains('hidden'));
  assert.equal(doc.getElementById('login-pass').required, false);
  doc.getElementById('login-user').value = 'dr@x.dz';
  w.fetch = okFetch(calls);
  submit(w, doc); await tick(40);
  assert.deepEqual(calls.find((x) => x.path === '/api/auth/forgot').body, { email: 'dr@x.dz' });
  // الخطوة الثانية: الرمز + كلمة المرور الجديدة
  const btn = doc.querySelector('#view-login form button[type=submit]');
  assert.match(btn.textContent, /تعيين كلمة المرور/);
  assert.ok(!doc.getElementById('code-wrap').classList.contains('hidden'));
  assert.ok(!doc.getElementById('login-pass').parentElement.parentElement.classList.contains('hidden'));
  doc.getElementById('auth-code').value = '٤٨٢ ٩١٧'; // أرقام عربية ومسافة: تُنظَّف
  doc.getElementById('login-pass').value = 'brand-new-password-1';
  submit(w, doc); await tick(40);
  assert.deepEqual(calls.find((x) => x.path === '/api/auth/reset').body, { email: 'dr@x.dz', code: '482917', password: 'brand-new-password-1' });
  assert.match(btn.textContent, /تسجيل الدخول/); // عاد لشاشة الدخول
});

test('تأكيد الحساب بالرمز يُدخلك مباشرة', async () => {
  const { w, doc, calls } = await boot();
  doc.getElementById('btn-auth-toggle').click();
  doc.getElementById('btn-have-code').click(); // لدي رمز تأكيد
  doc.getElementById('login-user').value = 'dr@x.dz';
  doc.getElementById('auth-code').value = '123456';
  w.fetch = async (path, o) => {
    calls.push({ path, body: JSON.parse(o.body) });
    return { ok: true, status: 200, json: async () => ({ access_token: 'tok', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u1', email: 'dr@x.dz' } }) };
  };
  submit(w, doc); await tick(60);
  assert.deepEqual(calls.find((c) => c.path === '/api/auth/verify').body, { email: 'dr@x.dz', code: '123456' });
  assert.ok(doc.getElementById('view-login').classList.contains('hidden'));
  assert.ok(w.localStorage.getItem('station.session'));
});

test('رمز خاطئ: رسالة واضحة وبقاء في شاشة الرمز', async () => {
  const { w, doc } = await boot();
  doc.getElementById('btn-auth-toggle').click();
  doc.getElementById('btn-have-code').click();
  doc.getElementById('login-user').value = 'dr@x.dz';
  doc.getElementById('auth-code').value = '000000';
  w.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_code' }) });
  submit(w, doc); await tick(40);
  assert.match(doc.body.textContent, /الرمز غير صحيح/);
  assert.match(doc.querySelector('#view-login form button[type=submit]').textContent, /تأكيد الحساب/);
  assert.equal(w.localStorage.getItem('station.session'), null);
});

test('إعادة إرسال الرمز: ترسل البريد، وتُعطَّل 60 ثانية', async () => {
  const { w, doc, calls } = await boot();
  doc.getElementById('btn-auth-toggle').click();
  doc.getElementById('login-user').value = 'dr@x.dz';
  w.fetch = okFetch(calls);
  const rs = doc.getElementById('btn-resend');
  rs.click(); await tick(40);
  assert.deepEqual(calls.find((c) => c.path === '/api/auth/resend').body, { email: 'dr@x.dz' });
  assert.match(doc.getElementById('auth-notice').textContent, /Spam/);
  assert.match(doc.getElementById('auth-notice').textContent, /أحدث رمز/);
  assert.equal(rs.disabled, true);
  assert.match(rs.textContent, /\(\d+\)/); // عدّاد
  const n = calls.length; rs.click(); await tick(20);
  assert.equal(calls.length, n); // لا إرسال أثناء المهلة
});

test('في شاشة الاستعادة "أعد الإرسال" يطلب رمز استعادة جديداً', async () => {
  const { w, doc, calls } = await boot();
  doc.getElementById('btn-forgot').click();
  doc.getElementById('login-user').value = 'dr@x.dz';
  w.fetch = okFetch(calls);
  submit(w, doc); await tick(40);
  w.localStorage.setItem('x', '1');
  // المهلة سارية بعد الإرسال الأول؛ نتجاوزها بتقديم الزمن
  const realNow = Date.now; Date.now = () => realNow() + 61_000;
  doc.getElementById('btn-resend').disabled = false;
  doc.getElementById('btn-resend').click(); await tick(40);
  Date.now = realNow;
  assert.equal(calls.filter((c) => c.path === '/api/auth/forgot').length, 2);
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

test('حقل الدخول يطلب البريد الإلكتروني (لا "اسم مستخدم") بالعربية والفرنسية', async () => {
  const { w, doc } = await boot();
  const label = () => doc.getElementById('login-user').parentElement.parentElement.querySelector('label').textContent;
  assert.match(label(), /البريد الإلكتروني/);
  assert.doesNotMatch(doc.body.innerHTML, /اسم المستخدم|Nom d'utilisateur/);
  w.toggleLanguage();
  assert.match(label(), /E-mail/);
  assert.equal(doc.getElementById('login-user').type, 'email');
});

test('بعد نسيت كلمة المرور يظهر تنبيه ثابت بفحص مجلد Spam وفيه البريد المُدخل', async () => {
  const { w, doc, calls } = await boot();
  doc.getElementById('btn-forgot').click();
  doc.getElementById('login-user').value = 'dr@x.dz';
  w.fetch = okFetch(calls);
  submit(w, doc); await tick(40);
  const n = doc.getElementById('auth-notice');
  assert.ok(!n.classList.contains('hidden'));
  assert.match(n.textContent, /Spam/);
  assert.match(n.textContent, /dr@x\.dz/);
  w.toggleLanguage(); // يتبدّل نصه مع اللغة
  assert.match(n.textContent, /courrier indésirable/i);
  doc.getElementById('btn-auth-toggle').click(); // مغادرة الوضع تخفيه
  assert.ok(n.classList.contains('hidden'));
});

test('التسجيل الناجح يعرض تنبيه Spam أيضاً', async () => {
  const { w, doc, calls } = await boot();
  doc.getElementById('btn-auth-toggle').click();
  doc.getElementById('login-user').value = 'new@x.dz';
  doc.getElementById('login-pass').value = 'a-long-password-1';
  w.fetch = okFetch(calls);
  submit(w, doc); await tick(40);
  assert.match(doc.getElementById('auth-notice').textContent, /Spam/);
});

test('نافذة الحساب: تعرض البريد، الخروج يمسح البيانات، والحذف مشروط بكلمة المرور والتأكيد', async () => {
  const { w, doc, calls } = await boot();
  await login(w, doc);
  doc.getElementById('btn-logout').click();
  const modal = doc.getElementById('account-modal');
  assert.ok(!modal.classList.contains('hidden'));
  assert.equal(doc.getElementById('acc-email').textContent, 'dr@x.dz');

  // الحذف: معطّل حتى تُكتب كلمة المرور ويُؤشَّر التأكيد
  doc.getElementById('acc-delete-toggle').click();
  const del = doc.getElementById('acc-delete-btn');
  assert.equal(del.disabled, true);
  doc.getElementById('acc-pass').value = 'secret'; doc.getElementById('acc-pass').dispatchEvent(new w.Event('input'));
  assert.equal(del.disabled, true);
  doc.getElementById('acc-confirm').checked = true; doc.getElementById('acc-confirm').dispatchEvent(new w.Event('change'));
  assert.equal(del.disabled, false);

  // كلمة مرور خاطئة (403): لا مسح محلي
  w.localStorage.setItem('station.outbox.v1', '[]');
  w.fetch = async (path, o) => { calls.push({ path, body: JSON.parse(o.body) }); return { ok: false, status: 403, json: async () => ({ error: 'invalid_password' }) }; };
  del.click(); await tick(40);
  assert.ok(w.localStorage.getItem('station.session'));

  // نجاح: يُرسل كلمة المرور + confirm ويمسح كل شيء
  w.fetch = async (path, o) => { calls.push({ path, body: JSON.parse(o.body) }); return { ok: true, status: 200, json: async () => ({ deleted: true }) }; };
  del.click(); await tick(40);
  const c = calls.filter((x) => x.path === '/api/auth/delete-account').pop();
  assert.deepEqual(c.body, { password: 'secret', confirm: true });
  assert.deepEqual(Object.keys(w.localStorage).filter((k) => k.startsWith('station.')), []);
});

test('نافذة الحساب: زر تسجيل الخروج يمسح الجلسة', async () => {
  const { w, doc } = await boot();
  await login(w, doc);
  w.reload = () => {};
  doc.getElementById('btn-logout').click();
  doc.getElementById('acc-logout').click();
  await tick(60);
  assert.equal(w.localStorage.getItem('station.session'), null);
});


test('دخول بحساب غير مؤكَّد: يُنقل لشاشة إدخال الرمز مع رسالة واضحة', async () => {
  const { w, doc } = await boot();
  doc.getElementById('login-user').value = 'dr@x.dz';
  doc.getElementById('login-pass').value = 'secret';
  w.fetch = async () => ({ ok: false, status: 403, json: async () => ({ error: 'email_not_confirmed' }) });
  submit(w, doc); await tick(40);
  assert.match(doc.getElementById('auth-notice').textContent, /غير مؤكَّد/);
  assert.ok(!doc.getElementById('code-wrap').classList.contains('hidden'));
  assert.ok(!doc.getElementById('btn-resend').classList.contains('hidden'));
  assert.equal(doc.getElementById('login-user').value, 'dr@x.dz');
});

test('رابط قديم منتهٍ في الـ hash: يرشد لطلب رمز جديد', async () => {
  const { w, doc } = await boot('https://station.test/#error=access_denied&error_code=otp_expired');
  assert.equal(w.location.hash, '');
  assert.match(doc.getElementById('auth-notice').textContent, /رمزاً جديداً/);
  assert.ok(!doc.getElementById('btn-resend').classList.contains('hidden'));
});

test('فشل حذف الحساب يُظهر رمز الخطوة الفاشلة', async () => {
  const { w, doc } = await boot();
  await login(w, doc);
  doc.getElementById('btn-logout').click();
  doc.getElementById('acc-delete-toggle').click();
  doc.getElementById('acc-pass').value = 'secret'; doc.getElementById('acc-pass').dispatchEvent(new w.Event('input'));
  doc.getElementById('acc-confirm').checked = true; doc.getElementById('acc-confirm').dispatchEvent(new w.Event('change'));
  w.fetch = async () => ({ ok: false, status: 500, json: async () => ({ error: 'user_delete_failed' }) });
  doc.getElementById('acc-delete-btn').click(); await tick(40);
  assert.match(doc.body.textContent, /user_delete_failed/);
  assert.ok(w.localStorage.getItem('station.session')); // لا مسح محلي عند الفشل
});

test('رمز الدعوة ظاهر منذ فتح نموذج التسجيل، واختياري حين لا يطلبه الخادم', async () => {
  const { doc } = await boot();
  await tick(30);
  assert.ok(doc.getElementById('invite-wrap').classList.contains('hidden')); // في وضع الدخول مخفي
  doc.getElementById('btn-auth-toggle').click();
  const wrap = doc.getElementById('invite-wrap');
  assert.ok(!wrap.classList.contains('hidden'));
  assert.match(doc.getElementById('invite-label').textContent, /اختياري/);
  assert.equal(doc.getElementById('invite-code').required, false);
});

test('إن كان الخادم يشترط الرمز يظهر الحقل مطلوباً قبل أي محاولة', async () => {
  const { w, doc } = await boot(undefined, true);
  await tick(30);
  doc.getElementById('btn-auth-toggle').click();
  assert.match(doc.getElementById('invite-label').textContent, /مطلوب/);
  assert.equal(doc.getElementById('invite-code').required, true);
});

test('تبديل اللغة يغيّر النصوص فقط ويُبقي الاتجاه RTL', async () => {
  const { w, doc } = await boot();
  const root = doc.documentElement;
  assert.equal(root.dir, 'rtl');
  w.toggleLanguage();
  assert.equal(root.lang, 'fr');
  assert.equal(root.dir, 'rtl'); // لا انقلاب
  assert.match(doc.getElementById('btn-forgot').textContent, /oublié/);
  w.toggleLanguage();
  assert.equal(root.lang, 'ar'); assert.equal(root.dir, 'rtl');
});

test('زر اللغة يسمّي اللغة الهدف كاملة، والنصوص الثابتة لا تجمع لغتين', async () => {
  const { w, doc } = await boot();
  const active = () => (doc.getElementById('seg-ar').getAttribute('aria-current') === 'true' ? 'ar' : 'fr');
  assert.equal(active(), 'ar');
  assert.doesNotMatch(doc.getElementById('btn-upload-pdf').textContent, /Envoyer/);
  w.toggleLanguage();
  assert.equal(active(), 'fr');
  assert.match(doc.getElementById('btn-upload-pdf').textContent, /Envoyer le rapport/);
  assert.doesNotMatch(doc.getElementById('btn-upload-pdf').textContent, /السحابة/);
  assert.equal(doc.querySelector('[onclick="newPatient()"] span').textContent, 'Nouveau patient');
  w.toggleLanguage();
  assert.equal(active(), 'ar');
});

test('زر اللغة يعرض الخيارين معاً ويميّز الحالي بصرياً', async () => {
  const { w, doc } = await boot();
  const btn = doc.getElementById('seg-ar').closest('button');
  assert.match(btn.textContent, /عربية/); assert.match(btn.textContent, /Français/);
  assert.match(doc.getElementById('seg-ar').className, /bg-white/);
  assert.doesNotMatch(doc.getElementById('seg-fr').className, /bg-white/);
  w.toggleLanguage();
  assert.match(doc.getElementById('seg-fr').className, /bg-white/);
  assert.doesNotMatch(doc.getElementById('seg-ar').className, /bg-white/);
});

test('رابط "لم تصلني رسالة التأكيد" مخفي في شاشة الدخول العادية وظاهر في إنشاء الحساب', async () => {
  const { doc } = await boot();
  const rs = doc.getElementById('btn-resend');
  assert.ok(rs.classList.contains('hidden'));
  doc.getElementById('btn-auth-toggle').click();
  assert.ok(!rs.classList.contains('hidden'));
  doc.getElementById('btn-auth-toggle').click();
  assert.ok(rs.classList.contains('hidden'));
});

function vitalsFrame({ hr = 0, spo2 = 0, sys = 0, dia = 0, quality = 90, flags = 0b111, temp = 0 } = {}) {
  const dv = new DataView(new ArrayBuffer(16));
  dv.setUint8(0, 1); dv.setUint8(1, flags);
  dv.setUint16(2, hr, true); dv.setUint8(4, spo2); dv.setUint16(5, sys, true); dv.setUint16(7, dia, true); dv.setUint16(9, temp, true); dv.setUint8(13, quality);
  return dv;
}
const statusFrame = ({ flags = 0, battery = 80, bp = 0, err = 0 } = {}) => {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setUint8(0, 1); dv.setUint8(1, flags); dv.setUint8(2, battery); dv.setUint8(3, bp); dv.setUint8(4, err);
  return dv;
};
const VITALS = '7c3a0002-5f1e-4c8b-9a52-3d1f6b0a8e10', STATUS = '7c3a0005-5f1e-4c8b-9a52-3d1f6b0a8e10';
const mockBle = () => {
  const m = { calls: [], notify: {}, writes: [], onDisc: null };
  m.initialize = async () => m.calls.push('initialize');
  m.requestDevice = async (o) => { m.calls.push(['requestDevice', o]); return { deviceId: 'AA:BB' }; };
  m.connect = async (id, cb) => { m.calls.push(['connect', id]); m.onDisc = cb; };
  m.disconnect = async (id) => { m.calls.push(['disconnect', id]); };
  m.startNotifications = async (id, s, c, cb) => { m.calls.push(['notify', c]); m.notify[c] = cb; };
  m.write = async (id, s, c, v) => { m.writes.push([...new Uint8Array(v.buffer, v.byteOffset, v.byteLength)]); };
  return m;
};

test('التطبيق الأصلي: يتصل عبر الإضافة (بلا navigator.bluetooth) ويستقبل القياسات', async () => {
  const ble = mockBle();
  const { w, doc } = await boot(undefined, false, ble);
  await login(w, doc);
  assert.equal(w.navigator.bluetooth, undefined); // WebView لا يملكها
  await w.connectDevice(); await tick(30);
  assert.deepEqual(ble.calls[0], 'initialize');
  assert.equal(ble.calls.find((c) => c[0] === 'requestDevice')[1].namePrefix, 'ESP32-S3-Cardio');
  assert.ok(ble.calls.some((c) => c[0] === 'connect' && c[1] === 'AA:BB'));
  assert.equal(Object.keys(ble.notify).length, 3); // vitals + ecg + status
  // بدء القياس يرسل 0x01 لخاصية التحكم
  await w.toggleMeasurement(); await tick(20);
  assert.deepEqual(ble.writes.at(-1), [1]);
  // إطار قياسات يصل من الجهاز فيظهر في الشاشة
  const vitalsCb = ble.notify['7c3a0002-5f1e-4c8b-9a52-3d1f6b0a8e10'];
  vitalsCb(vitalsFrame({ hr: 74, spo2: 97, sys: 121, dia: 79 }));
  assert.equal(doc.getElementById('val-hr').textContent, '74');
  assert.equal(doc.getElementById('val-bp').textContent, '121/79');
  // إيقاف
  await w.toggleMeasurement(); await tick(20);
  assert.deepEqual(ble.writes.at(-1), [0]);
});

test('التطبيق الأصلي: إشارة ضعيفة لا تُحدّث القيم، وانقطاع الاتصال يُحدّث الواجهة مرة واحدة', async () => {
  const ble = mockBle();
  const { w, doc } = await boot(undefined, false, ble);
  await login(w, doc);
  await w.connectDevice(); await tick(30);
  await w.toggleMeasurement(); await tick(20);
  ble.notify['7c3a0002-5f1e-4c8b-9a52-3d1f6b0a8e10'](vitalsFrame({ hr: 200, spo2: 50, quality: 10 }));
  assert.equal(doc.getElementById('val-hr').textContent, '--');
  ble.onDisc('AA:BB'); ble.onDisc('AA:BB'); // حدثان
  await tick(10);
  assert.equal((doc.body.textContent.match(/انقطع الاتصال بالجهاز/g) || []).length, 1);
  assert.equal(doc.getElementById('ecg-live-badge').style.display, 'none');
});

test('التطبيق الأصلي: إلغاء اختيار الجهاز لا يُظهر خطأً، وفشل الإشعارات يفصل الاتصال', async () => {
  const ble = mockBle();
  ble.requestDevice = async () => { throw new Error('requestDevice cancelled'); };
  let ctx = await boot(undefined, false, ble);
  await login(ctx.w, ctx.doc);
  await ctx.w.connectDevice(); await tick(30);
  assert.doesNotMatch(ctx.doc.body.textContent, /فشل الاتصال بالجهاز/);

  const ble2 = mockBle();
  ble2.startNotifications = async () => { throw new Error('gatt failure'); };
  ctx = await boot(undefined, false, ble2);
  await login(ctx.w, ctx.doc);
  await ctx.w.connectDevice(); await tick(30);
  assert.match(ctx.doc.body.textContent, /فشل الاتصال بالجهاز/);
  assert.ok(ble2.calls.some((c) => c[0] === 'disconnect')); // لا اتصال نصف مكتمل
});

test('في المتصفح العادي بلا Bluetooth: رسالة عدم الدعم (لا تغيير في السلوك القديم)', async () => {
  const { w, doc } = await boot();
  await login(w, doc);
  await w.connectDevice(); await tick(20);
  assert.match(doc.body.textContent, /لا يدعم Bluetooth/);
});

async function nativeSession(setup = true) {
  const ble = mockBle();
  const ctx = await boot(undefined, false, ble);
  await login(ctx.w, ctx.doc);
  if (setup) setPatient(ctx.w, ctx.doc);
  await tick(60);
  await ctx.w.connectDevice(); await tick(30);
  return { ...ctx, ble };
}
const syncedMeasurement = (calls) => calls.filter((c) => c.path === '/api/sync').flatMap((c) => c.body.items).find((i) => i.measurement)?.measurement;

test('إدخال يدوي: السكر بـ g/L يتحوّل لـ mg/dL، والحرارة اليدوية تُصنَّف، وكلاهما معلَّم يدوياً حتى المزامنة', async () => {
  const { w, doc, calls } = await boot();
  await login(w, doc); setPatient(w, doc);
  doc.getElementById('pen-glu').click();
  assert.ok(!doc.getElementById('manual-modal').classList.contains('hidden'));
  doc.getElementById('man-glu').value = '0,95'; doc.getElementById('man-glu-unit').value = 'gl';
  doc.getElementById('man-temp').value = '38.4';
  doc.getElementById('man-save').click();
  assert.equal(doc.getElementById('val-glucose').textContent, '95');
  assert.equal(doc.getElementById('val-temp').textContent, '38.4');
  assert.match(doc.getElementById('st-temp').textContent, /حمّى/);
  assert.match(doc.getElementById('st-temp').textContent, /يدوي/);
  assert.match(doc.getElementById('st-glucose').textContent, /يدوي/);
  w.eval('Object.assign(currentVitals,{hr:72})');
  w.saveCurrentExam(); await tick(80);
  const m = syncedMeasurement(calls);
  assert.equal(m.glucose, 95); assert.equal(m.temp_site, 'core');
  assert.deepEqual(m.sources, { glucose: 'manual', temp: 'manual' });
  assert.match(doc.getElementById('rep-glucose').textContent, /يدوي/);
  assert.match(doc.getElementById('rep-concl-title').textContent, /خارج النطاق/); // الحمّى ظهرت في الخلاصة
});

test('إدخال يدوي: قيم خارج المدى تُرفض، و"مسح اليدوي" يعيد الخانات فارغة', async () => {
  const { w, doc } = await boot();
  await login(w, doc);
  doc.getElementById('pen-temp').click();
  doc.getElementById('man-temp').value = '99'; doc.getElementById('man-save').click();
  assert.equal(doc.getElementById('val-temp').textContent, '--');
  assert.match(doc.body.textContent, /الحرارة خارج المدى/);
  doc.getElementById('man-temp').value = '36.8'; doc.getElementById('man-glu').value = '٩٢'; // أرقام عربية-هندية
  doc.getElementById('man-save').click();
  assert.equal(doc.getElementById('val-glucose').textContent, '92');
  doc.getElementById('pen-glu').click(); doc.getElementById('man-clear').click();
  assert.equal(doc.getElementById('val-glucose').textContent, '--');
  assert.equal(doc.getElementById('val-temp').textContent, '--');
});

test('حرارة الجلد من الجهاز: تُعرض بعنوانها ولا تُصنَّف ولا تُحرج الحالة، وتُحفظ كـ skin', async () => {
  const { w, doc, ble, calls } = await nativeSession();
  await w.toggleMeasurement(); await tick(20);
  ble.notify[VITALS](vitalsFrame({ flags: 0b1001, hr: 72, temp: 3380 })); // HR + TEMP بلا TEMP_CORE
  assert.equal(doc.getElementById('val-temp').textContent, '33.8');
  assert.equal(doc.getElementById('lbl-temp').textContent, 'حرارة الجلد');
  assert.match(doc.getElementById('st-temp').textContent, /غير مصنّفة/);
  assert.doesNotMatch(doc.getElementById('st-temp').textContent, /انخفاض|hypo/i); // لم تُصنَّف "انخفاض حرارة"
  w.saveCurrentExam(); await tick(80);
  assert.equal(syncedMeasurement(calls).temp_site, 'skin');
  assert.match(doc.getElementById('rep-st-temp').textContent, /غير مصنّفة/);
  assert.match(doc.getElementById('rep-concl-title').textContent, /ضمن النطاق/);
  assert.match(doc.getElementById('rep-temp').textContent, /جلد/);
});

test('حرارة معايَرة من الجهاز (TEMP_CORE) تُصنَّف، واليدوية لا يكتب عليها الجهاز', async () => {
  const { w, doc, ble } = await nativeSession();
  await w.toggleMeasurement(); await tick(20);
  ble.notify[VITALS](vitalsFrame({ flags: 0b101001, temp: 3850 })); // TEMP + TEMP_CORE (+HR=0 غير مرفوع)
  assert.equal(doc.getElementById('lbl-temp').textContent, 'الحرارة');
  assert.match(doc.getElementById('st-temp').textContent, /حمّى/);
  // إدخال يدوي ثم إطار جديد من الجهاز: تبقى اليدوية
  doc.getElementById('pen-temp').click(); doc.getElementById('man-temp').value = '37.0'; doc.getElementById('man-save').click();
  ble.notify[VITALS](vitalsFrame({ flags: 0b1000, temp: 3380 }));
  assert.equal(doc.getElementById('val-temp').textContent, '37.0');
});

test('حالة الجهاز: البطارية والتحذيرات تظهر في بطاقة الجهاز', async () => {
  const { doc, ble } = await nativeSession();
  assert.equal(doc.getElementById('device-info').textContent, 'متصل');
  ble.notify[STATUS](statusFrame({ battery: 12, flags: 0b10 })); // أقطاب منفصلة
  const info = doc.getElementById('device-info').textContent;
  assert.match(info, /12%/); assert.match(info, /الأقطاب غير ملامسة/);
  assert.match(doc.getElementById('device-info').className, /amber/); // بطارية منخفضة + تحذير
  assert.equal(doc.getElementById('device-name').textContent, 'ESP32-S3-Cardio');
});

test('السلامة: لا بدء قياس أثناء الشحن، وإن بدأ الشحن أثناء القياس يُوقَف تلقائياً', async () => {
  const { w, doc, ble } = await nativeSession();
  ble.notify[STATUS](statusFrame({ flags: 0b1 })); // يشحن
  const before = ble.writes.length;
  await w.toggleMeasurement(); await tick(20);
  assert.equal(ble.writes.length, before); // لم يُرسل شيء
  assert.match(doc.body.textContent, /افصل الشاحن قبل بدء القياس/);
  ble.notify[STATUS](statusFrame({ flags: 0 }));
  await w.toggleMeasurement(); await tick(20);
  assert.deepEqual(ble.writes.at(-1), [1]);
  ble.notify[STATUS](statusFrame({ flags: 0b1 })); // شحن أثناء القياس
  await tick(20);
  assert.deepEqual(ble.writes.at(-1), [0]); // أُرسل إيقاف
  assert.match(doc.body.textContent, /أُوقف القياس/);
});

test('قياس الضغط: أمر مستقل (0x02) وحالة النفخ، والقيمة تصل خارج تسجيل ECG', async () => {
  const { w, doc, ble } = await nativeSession(false);
  const btn = doc.getElementById('btn-bp-start');
  ble.notify[STATUS](statusFrame());
  assert.ok(!btn.classList.contains('hidden'));
  assert.match(btn.textContent, /قياس الضغط/);
  btn.click(); await tick(20);
  assert.deepEqual(ble.writes.at(-1), [2]);
  ble.notify[STATUS](statusFrame({ bp: 1 }));
  assert.match(doc.getElementById('bp-state').textContent, /نفخ الكفة/);
  assert.match(btn.textContent, /إلغاء/);
  // أثناء النفخ لا يبدأ ECG
  const n = ble.writes.length;
  await w.toggleMeasurement(); await tick(20);
  assert.equal(ble.writes.length, n);
  assert.match(doc.body.textContent, /انتظر انتهاء قياس الضغط/);
  btn.click(); await tick(20);
  assert.deepEqual(ble.writes.at(-1), [3]); // إلغاء
  // النتيجة: حالة DONE + إطار فيه الضغط، دون أن يكون ECG يسجّل
  ble.notify[STATUS](statusFrame({ bp: 3 }));
  ble.notify[VITALS](vitalsFrame({ flags: 0b100, sys: 118, dia: 76, quality: 0 })); // الجودة 0 لا تحجب الضغط
  assert.equal(doc.getElementById('val-bp').textContent, '118/76');
});

test('قياس الضغط يُمنع أثناء تسجيل ECG', async () => {
  const { w, doc, ble } = await nativeSession(false);
  ble.notify[STATUS](statusFrame());
  await w.toggleMeasurement(); await tick(20);
  const n = ble.writes.length;
  doc.getElementById('btn-bp-start').click(); await tick(20);
  assert.equal(ble.writes.length, n);
  assert.equal(doc.getElementById('btn-bp-start').disabled, true);
});

test('معرّف المريض يُرسَل للجهاز قبل البدء (SET_PATIENT = 0x10 + 16 بايت)', async () => {
  const { w, ble } = await nativeSession(true);
  const uuid = JSON.parse(w.localStorage.getItem('station.patient')).client_id.replace(/-/g, '');
  await w.toggleMeasurement(); await tick(20);
  const [ref, start] = ble.writes.slice(-2);
  assert.equal(ref.length, 17); assert.equal(ref[0], 0x10);
  assert.equal(ref.slice(1).map((b) => b.toString(16).padStart(2, '0')).join(''), uuid);
  assert.deepEqual(start, [1]);
});

test('أجهزة 4G: عرض القائمة، إنشاء جهاز مع إظهار المفتاح مرة، وإلغاؤه', async () => {
  const { w, doc, calls } = await boot();
  await login(w, doc);
  let list = [{ id: 'd1', name: '<b>جهاز 1</b>', created_at: '2026-12-01T10:00:00Z', last_seen_at: null, revoked_at: null }];
  w.fetch = async (path, o = {}) => {
    calls.push({ path, method: o.method ?? 'GET', body: o.body ? JSON.parse(o.body) : null });
    const ok = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
    if (path === '/api/devices' && (o.method ?? 'GET') === 'GET') return ok({ data: list });
    if (path === '/api/devices' && o.method === 'POST') { list = [...list, { id: 'd2', name: JSON.parse(o.body).name, last_seen_at: null, revoked_at: null }]; return ok({ data: { id: 'd2', name: 'x', token: 'd2.dk_secret' } }, 201); }
    if (path.startsWith('/api/devices?id=') && o.method === 'DELETE') { list = list.map((d) => (d.id === 'd1' ? { ...d, revoked_at: 'now' } : d)); return ok({ revoked: true }); }
    return ok({});
  };
  doc.getElementById('btn-logout').click(); await tick(40);
  const ul = doc.getElementById('acc-dev-list');
  assert.equal(ul.children.length, 1);
  assert.equal(ul.querySelector('b'), null); // الاسم نص لا HTML
  assert.match(ul.textContent, /<b>جهاز 1<\/b>/);
  doc.getElementById('acc-dev-add').click();
  doc.getElementById('acc-dev-name').value = 'ESP32 غرفة 2';
  doc.getElementById('acc-dev-create').click(); await tick(60);
  assert.equal(doc.getElementById('acc-dev-token-val').textContent, 'd2.dk_secret');
  assert.ok(!doc.getElementById('acc-dev-token').classList.contains('hidden'));
  assert.equal(ul.children.length, 2);
  w.confirm = () => true;
  ul.querySelector('button').click(); await tick(60);
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.path === '/api/devices?id=d1'));
  assert.match(ul.textContent, /ملغى/);
  // إعادة فتح النافذة تخفي المفتاح القديم
  doc.getElementById('acc-close').click(); doc.getElementById('btn-logout').click(); await tick(40);
  assert.ok(doc.getElementById('acc-dev-token').classList.contains('hidden'));
});

test('السجل: قياسات 4G القادمة من الخادم تُدمج دون تكرار وتُعلَّم 4G', async () => {
  const { w, doc, calls } = await boot();
  await login(w, doc); setPatient(w, doc); await tick(80); // تتم مزامنة المريض فتُعرف هويته على الخادم (p-1)
  w.eval('Object.assign(currentVitals,{hr:70,spo2:97})'); w.saveCurrentExam(); await tick(80);
  const mine = syncedMeasurement(calls);
  assert.ok(mine);
  const localId = calls.filter((c) => c.path === '/api/sync').flatMap((c) => c.body.items).find((i) => i.measurement).client_id;
  w.fetch = async (path) => ({ ok: true, status: 200, json: async () => ({ data: [
    { id: 'x1', client_id: localId, measured_at: new Date().toISOString(), hr: 70, status: 'normal' },            // موجود محلياً: يُتجاهل
    { id: 'x2', client_id: 'dev:d1:7', measured_at: new Date(Date.now() - 3600e3).toISOString(), hr: 66, spo2: 96, temp: 33.5, temp_site: 'skin', status: 'normal', source: 'device_4g', sources: {} },
  ] }) });
  w.dispatchEvent(new w.Event('online')); await tick(80);
  assert.equal(doc.getElementById('history-count').textContent, '2');
  assert.match(doc.getElementById('history-list').textContent, /4G/);
  assert.match(doc.getElementById('history-list').textContent, /FC 66/);
});
