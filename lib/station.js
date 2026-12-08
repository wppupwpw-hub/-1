// طبقة التطبيق: المصادقة، المزامنة Offline-First، BLE، التقييم، التقرير و PDF.
// تُحمَّل كـ module بعد السكربت الداخلي في index.html وتعيد تعريف بعض دواله.
import { validateVitals, validatePatient, evaluateVitals, LABELS, LIMITS } from './validation.js';
import { PROFILE, parseVitalsFrame, parseEcgFrame, parseStatusFrame, setPatientCommand, CMD } from './ble-parsers.js';

const DEMO = new URLSearchParams(location.search).has('demo'); // محاكاة للتدريب: لا حفظ ولا مزامنة
const K = { session: 'station.session', owner: 'station.owner', outbox: 'station.outbox.v1', patient: 'station.patient', history: 'station.history', ids: 'station.ids', snap: 'station.snapshot' };
const $ = (id) => document.getElementById(id);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* الحصة ممتلئة */ } };
const del = (k) => { try { localStorage.removeItem(k); } catch {} };
const lang = () => (typeof currentLang !== 'undefined' ? currentLang : 'ar');
const toast = (ar, fr, err = false) => showToast(ar, fr, err);

/* ===================== المصادقة ===================== */
let session = read(K.session, null);
const setSession = (s) => { session = s; s ? write(K.session, s) : del(K.session); };

let refreshing = null;
function refresh() {
  if (!session) return Promise.resolve('invalid');
  return (refreshing ??= (async () => {
    try {
      const r = await fetch('/api/auth/refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: session.refresh_token }) });
      if (r.ok) { setSession({ ...session, ...(await r.json()) }); return 'ok'; }
      return r.status === 400 || r.status === 401 ? 'invalid' : 'offline';
    } catch { return 'offline'; } finally { refreshing = null; }
  })());
}

function http(path, { method = 'GET', json, form } = {}) {
  const headers = {};
  if (session) headers.Authorization = `Bearer ${session.access_token}`;
  let body;
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); } else if (form) body = form;
  return fetch(path, { method, headers, body, cache: 'no-store' });
}

async function api(path, opts = {}) {
  if (session && session.expires_at * 1000 - Date.now() < 60_000 && navigator.onLine) await refresh();
  let r = await http(path, opts);
  if (r.status === 401) {
    const st = await refresh();
    if (st === 'ok') r = await http(path, opts);
    else if (st === 'invalid') forceLogout();
  }
  return r;
}

function forceLogout() {
  setSession(null); // البيانات المحلية تبقى لنفس المستخدم عند إعادة الدخول
  location.reload();
}

function wipeLocalData() {
  Object.values(K).forEach(del);
}

let mode = 'login'; // login | signup | verify | forgot | reset
let resendHint = false; // يُظهر "أعد الإرسال" في شاشة الدخول فقط بعد موقف يستدعيه
let inviteRequired = null, recoveryToken = null, notice = null; // inviteRequired: true/false من الخادم أو null؛ notice: [عربي، فرنسي]
let resendUntil = 0, resendTimer = null;
const AUTH_ERR = {
  invalid_email: ['البريد الإلكتروني غير صالح', 'E-mail invalide'],
  weak_password: ['كلمة المرور ضعيفة: 10 أحرف على الأقل', 'Mot de passe trop faible : 10 caractères minimum'],
  same_password: ['اختر كلمة مرور مختلفة عن السابقة', 'Choisissez un mot de passe différent'],
  invalid_invite: ['رمز الدعوة غير صحيح', "Code d'invitation incorrect"],
  invalid_code: ['الرمز غير صحيح أو منتهي الصلاحية، اطلب رمزاً جديداً', 'Code incorrect ou expiré, demandez-en un nouveau'],
  invalid_recovery: ['رابط الاستعادة غير صالح أو منتهٍ، اطلب رمزاً جديداً', 'Lien invalide ou expiré, demandez un nouveau code'],
  rate_limited: ['محاولات كثيرة، أعد المحاولة لاحقاً', 'Trop de tentatives, réessayez plus tard'],
  email_not_confirmed: ['بريدك غير مؤكَّد بعد. أدخل رمز التأكيد الذي وصلك، أو اضغط "أعد الإرسال" للحصول على رمز جديد', 'E-mail non confirmé. Saisissez le code reçu ou renvoyez-en un nouveau'],
  email_send_failed: ['تعذّر إرسال البريد الآن، حاول لاحقاً وإن تكرر الأمر فأبلغ المسؤول', "Envoi de l'e-mail impossible, réessayez plus tard"],
};
const wrapOf = (id) => $(id).parentElement.parentElement; // div يحوي التسمية والحقل
const SPAM_AR = 'إن لم يصلك خلال دقيقة فافحص مجلد الرسائل غير المرغوبة (Spam / Junk)، وإن وجدته هناك فاختر "ليست رسالة مزعجة".';
const SPAM_FR = "Sans réponse après une minute, vérifiez le dossier Spam / Courrier indésirable puis marquez-le « Pas un spam ».";
const NOTICES = {
  signup: (e) => [`أُرسل رمز التأكيد إلى ${e}. أدخله في الخانة أدناه. ${SPAM_AR} وإن لم تصل رسالة أصلاً فقد يكون لديك حساب بهذا البريد: سجّل الدخول أو استعمل "نسيت كلمة المرور".`,
    `Un code de confirmation a été envoyé à ${e}. Saisissez-le ci-dessous. ${SPAM_FR} Si rien n'arrive, un compte existe peut-être déjà : connectez-vous ou utilisez « Mot de passe oublié ».`],
  resend: (e) => [`أُرسل رمز جديد إلى ${e} إن كان حسابك غير مؤكَّد. استعمل أحدث رمز فقط (الأقدم يبطل). ${SPAM_AR}`,
    `Un nouveau code a été envoyé à ${e} si le compte n'est pas confirmé. Utilisez uniquement le dernier (les anciens deviennent invalides). ${SPAM_FR}`],
  forgot: (e) => [`إن كان ${e} مسجَّلاً فسيصله رمز الاستعادة. أدخله مع كلمة المرور الجديدة. ${SPAM_AR} لا تُعد الطلب قبل مرور دقيقة.`,
    `Si ${e} est enregistré, un code de récupération lui sera envoyé. Saisissez-le avec le nouveau mot de passe. ${SPAM_FR} Attendez une minute avant de redemander.`],
};

function ensureAuthUi() {
  const form = document.querySelector('#view-login form');
  if (!form || $('btn-auth-toggle')) return;
  const field = (id, labelId, inputHtml) => {
    const d = document.createElement('div');
    d.id = id; d.className = 'hidden';
    d.innerHTML = `<label class="block text-xs font-bold text-slate-600 mb-1.5" id="${labelId}"></label>${inputHtml}`;
    form.querySelector('button[type=submit]').before(d);
  };
  const css = 'w-full bg-slate-50 border border-slate-200 rounded-xl py-2.5 px-3 text-sm focus:outline-none focus:border-blue-500 focus:bg-white transition';
  field('code-wrap', 'code-label', `<input type="text" id="auth-code" inputmode="numeric" autocomplete="one-time-code" maxlength="12" dir="ltr" class="${css} text-center text-lg font-bold tracking-[0.4em]">`);
  field('invite-wrap', 'invite-label', `<input type="text" id="invite-code" autocomplete="off" class="${css}">`);
  const note = document.createElement('div');
  note.id = 'auth-notice'; note.setAttribute('role', 'status');
  note.className = 'hidden rounded-xl border border-amber-300 bg-amber-50 text-amber-900 text-xs font-bold p-3 leading-relaxed';
  form.prepend(note);
  const mk = (id, fn) => {
    const b = document.createElement('button');
    b.type = 'button'; b.id = id; b.className = 'w-full text-xs font-bold text-blue-600 hover:text-blue-800 disabled:text-slate-400 pt-1';
    b.onclick = fn; form.appendChild(b);
  };
  const go = (m) => () => { notice = null; resendHint = false; mode = m; renderAuthUi(); };
  mk('btn-forgot', go('forgot'));
  mk('btn-resend', () => resendCode().catch(() => toast('تعذّر الاتصال بالخادم', 'Serveur injoignable', true)));
  mk('btn-have-code', go('verify'));
  mk('btn-auth-toggle', () => { notice = null; resendHint = false; mode = mode === 'login' ? 'signup' : 'login'; renderAuthUi(); });
  renderAuthUi();
  loadAuthConfig();
}

async function loadAuthConfig() {
  try {
    const r = await fetch('/api/auth/config', { cache: 'no-store' });
    if (r.ok) { inviteRequired = !!(await r.json()).invite_required; renderAuthUi(); }
  } catch { /* دون اتصال: يبقى الوضع "غير معروف" */ }
}

function renderAuthUi() {
  const ar = lang() === 'ar', i = ar ? 0 : 1;
  const btn = document.querySelector('#view-login form button[type=submit]');
  if (!btn) return;
  const linkReset = mode === 'reset' && !!recoveryToken; // مسار الرابط القديم (بلا بريد ولا رمز)
  const codeStep = mode === 'verify' || (mode === 'reset' && !recoveryToken);
  btn.removeAttribute('data-i18n'); // وإلا يعيد تبديل اللغة نصّ الزر الأصلي
  btn.textContent = { login: ['تسجيل الدخول', 'Se connecter'], signup: ['إنشاء حساب', 'Créer un compte'], verify: ['تأكيد الحساب', 'Confirmer le compte'],
    forgot: ['إرسال الرمز', 'Envoyer le code'], reset: ['تعيين كلمة المرور الجديدة', 'Définir le mot de passe'] }[mode][i];

  const toggle = $('btn-auth-toggle');
  toggle.classList.toggle('hidden', linkReset);
  toggle.textContent = mode === 'login' ? (ar ? 'ليس لديك حساب؟ أنشئ حساباً' : "Pas de compte ? S'inscrire") : (ar ? 'العودة لتسجيل الدخول' : 'Retour à la connexion');
  $('btn-forgot').classList.toggle('hidden', mode !== 'login');
  $('btn-forgot').textContent = ar ? 'نسيت كلمة المرور؟' : 'Mot de passe oublié ?';
  $('btn-have-code').classList.toggle('hidden', mode !== 'signup');
  $('btn-have-code').textContent = ar ? 'لدي رمز تأكيد' : "J'ai déjà un code";
  $('btn-resend').classList.toggle('hidden', !(mode === 'signup' || codeStep || (mode === 'login' && resendHint)));
  renderResendLabel();

  wrapOf('login-user').classList.toggle('hidden', linkReset);
  wrapOf('login-pass').classList.toggle('hidden', mode === 'forgot' || mode === 'verify');
  $('code-wrap').classList.toggle('hidden', !codeStep);
  $('login-user').required = !linkReset;   // حقل مخفي إلزامي يمنع إرسال النموذج
  $('login-pass').required = !(mode === 'forgot' || mode === 'verify');
  $('auth-code').required = codeStep;
  const strong = mode === 'signup' || mode === 'reset';
  $('login-pass').autocomplete = strong ? 'new-password' : 'current-password';
  $('login-pass').minLength = strong ? 10 : 0;
  const label = wrapOf('login-pass').querySelector('label');
  label.removeAttribute('data-i18n');
  label.textContent = mode === 'reset' ? (ar ? 'كلمة المرور الجديدة' : 'Nouveau mot de passe') : (ar ? 'كلمة المرور' : 'Mot de passe');
  $('code-label').textContent = mode === 'reset' ? (ar ? 'رمز الاستعادة المُرسل إلى بريدك' : 'Code de récupération reçu par e-mail') : (ar ? 'رمز التأكيد المُرسل إلى بريدك' : 'Code de confirmation reçu par e-mail');

  const suffix = inviteRequired === true ? [' (مطلوب)', ' (requis)'] : inviteRequired === false ? [' (اختياري)', ' (facultatif)'] : [' (إن وُجد)', ' (si vous en avez un)'];
  $('invite-label').textContent = ar ? `رمز الدعوة${suffix[0]}` : `Code d'invitation${suffix[1]}`;
  $('invite-code').required = mode === 'signup' && inviteRequired === true;
  $('invite-wrap').classList.toggle('hidden', mode !== 'signup'); // ظاهر دائماً عند إنشاء حساب
  $('auth-notice').classList.toggle('hidden', !notice);
  $('auth-notice').textContent = notice ? notice[i] : '';
}

// مهلة 60 ثانية بين طلبات الإرسال: Supabase يرفض ما دونها، فنوفّر على المستخدم الخطأ
function renderResendLabel() {
  const b = $('btn-resend');
  if (!b) return;
  const left = Math.ceil((resendUntil - Date.now()) / 1000);
  const base = lang() === 'ar' ? 'لم يصلني الرمز؟ أعد إرساله' : 'Code non reçu ? Renvoyer';
  b.disabled = left > 0;
  b.textContent = left > 0 ? `${base} (${left})` : base;
  if (left > 0 && !resendTimer) resendTimer = setInterval(() => { renderResendLabel(); if (Date.now() >= resendUntil) { clearInterval(resendTimer); resendTimer = null; } }, 1000);
}

async function post(path, body) {
  return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}
const errCode = async (r) => (await r.json().catch(() => ({}))).error;
const toastErr = (code, fallbackAr, fallbackFr) => { const m = AUTH_ERR[code]; toast(m?.[0] ?? fallbackAr, m?.[1] ?? fallbackFr, true); };
const digits = (v) => String(v ?? '').replace(/[\s\u200e\u200f]/g, '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)); // يقبل الأرقام العربية-الهندية أيضاً

async function resendCode() {
  const email = $('login-user').value.trim();
  if (!email) return toast('أدخل بريدك أولاً', "Saisissez d'abord votre e-mail", true);
  if (!navigator.onLine) return toast('يلزم اتصال بالإنترنت', 'Connexion Internet requise', true);
  const recovering = mode === 'reset';
  const r = await post(recovering ? '/api/auth/forgot' : '/api/auth/resend', { email });
  if (!r.ok) return toastErr(await errCode(r), 'تعذّر إرسال الرمز', "Envoi du code impossible");
  resendUntil = Date.now() + 60_000;
  notice = recovering ? NOTICES.forgot(email) : NOTICES.resend(email);
  renderAuthUi();
  toast('أُرسل رمز جديد، تحقق من بريدك (وملف Spam)', 'Nouveau code envoyé, vérifiez vos e-mails (et le Spam)');
}

async function completeLogin(s) {
  if (read(K.owner, null) && read(K.owner, null) !== s.user.id) wipeLocalData(); // لا تختلط بيانات طبيبين على جهاز واحد
  write(K.owner, s.user.id);
  notice = null; resendHint = false;
  setSession(s);
  $('login-pass').value = ''; $('auth-code').value = '';
  startApp();
}

async function runAuthAction() {
  const email = $('login-user').value, password = $('login-pass').value, code = digits($('auth-code').value);
  if (mode === 'signup') {
    const r = await post('/api/auth/signup', { email, password, invite_code: $('invite-code')?.value ?? '' });
    if (r.ok) {
      $('login-pass').value = '';
      mode = 'verify'; resendUntil = Date.now() + 60_000; // الرمز أُرسل للتو
      notice = NOTICES.signup(email.trim());
      renderAuthUi();
      return toast('تم إنشاء الحساب، أدخل الرمز المُرسل لبريدك', 'Compte créé, saisissez le code reçu par e-mail');
    }
    const c = await errCode(r);
    if (c === 'invalid_invite') { inviteRequired = true; renderAuthUi(); }
    return toastErr(c, 'تعذّر إنشاء الحساب', 'Création du compte impossible');
  }
  if (mode === 'verify') {
    const r = await post('/api/auth/verify', { email, code });
    if (!r.ok) return toastErr(await errCode(r), 'تعذّر تأكيد الحساب', 'Confirmation impossible');
    return completeLogin(await r.json()); // التأكيد الناجح يدخلك مباشرة
  }
  if (mode === 'forgot') {
    const r = await post('/api/auth/forgot', { email });
    if (!r.ok) return toastErr(await errCode(r), 'تعذّر إرسال الرمز', "Envoi du code impossible");
    mode = 'reset'; resendUntil = Date.now() + 60_000;
    notice = NOTICES.forgot(email.trim());
    renderAuthUi();
    return toast('تم الطلب، أدخل الرمز المُرسل لبريدك', 'Demande envoyée, saisissez le code reçu');
  }
  if (mode === 'reset') {
    const body = recoveryToken ? { access_token: recoveryToken, password } : { email, code, password };
    const r = await post('/api/auth/reset', body);
    if (!r.ok) {
      const c = await errCode(r);
      if (c === 'invalid_recovery') { recoveryToken = null; mode = 'login'; renderAuthUi(); }
      return toastErr(c, 'تعذّر تغيير كلمة المرور', 'Changement impossible');
    }
    recoveryToken = null; notice = null; $('login-pass').value = ''; $('auth-code').value = ''; mode = 'login'; renderAuthUi();
    return toast('تم تغيير كلمة المرور. سجّل الدخول بها', 'Mot de passe modifié. Connectez-vous');
  }
}

/** روابط البريد القديمة (استعادة/تأكيد) تعيد المستخدم بالرموز في الـ hash؛ نقرؤها ثم نمسحها فوراً من الرابط والسجل. */
function consumeAuthHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!h.has('access_token') && !h.has('error')) return;
  window.history.replaceState(null, '', location.pathname + location.search);
  if (h.has('error')) {
    resendHint = true;
    notice = ['الرابط منتهٍ أو استُعمل من قبل. اطلب رمزاً جديداً: "لم يصلني الرمز" لتأكيد التسجيل، أو "نسيت كلمة المرور" للاستعادة.',
      'Lien expiré ou déjà utilisé. Demandez un nouveau code : « Code non reçu » ou « Mot de passe oublié ».'];
    return;
  }
  if (h.get('type') === 'recovery') { recoveryToken = h.get('access_token'); mode = 'reset'; return; }
  if (h.get('type') === 'signup') toast('تم تأكيد بريدك. سجّل الدخول الآن', 'E-mail confirmé. Connectez-vous');
}

window.handleLogin = async (e) => {
  e.preventDefault();
  if (mode !== 'login') {
    if (!navigator.onLine) return toast('يلزم اتصال بالإنترنت', 'Connexion Internet requise', true);
    const b = e.target.querySelector('button[type=submit]');
    b.disabled = true;
    try { await runAuthAction(); } catch { toast('تعذّر الاتصال بالخادم', 'Serveur injoignable', true); } finally { b.disabled = false; }
    return;
  }
  const btn = e.target.querySelector('button[type=submit]');
  if (!navigator.onLine) return toast('أول تسجيل دخول يحتاج اتصالاً بالإنترنت', 'La première connexion nécessite Internet', true);
  btn.disabled = true;
  try {
    const r = await post('/api/auth/login', { email: $('login-user').value, password: $('login-pass').value });
    if (!r.ok) {
      const c = await errCode(r);
      if (c === 'email_not_confirmed') { // ننقله إلى شاشة إدخال الرمز
        mode = 'verify'; notice = AUTH_ERR.email_not_confirmed; renderAuthUi();
        return toastErr(c, 'بريدك غير مؤكَّد', 'E-mail non confirmé');
      }
      return toast('بيانات الدخول غير صحيحة', 'Identifiants incorrects', true);
    }
    await completeLogin(await r.json());
  } catch {
    toast('تعذّر الاتصال بالخادم', 'Serveur injoignable', true);
  } finally { btn.disabled = false; }
};


window.logout = async () => {
  if (DEMO) { location.href = location.pathname; return; }
  await flush();
  const pending = read(K.outbox, []).length;
  if (pending && !confirm(lang() === 'ar' ? `يوجد ${pending} عنصر لم يُزامَن وسيُفقد عند الخروج. المتابعة؟` : `${pending} élément(s) non synchronisé(s) seront perdus. Continuer ?`)) return;
  try { await http('/api/auth/logout', { method: 'POST' }); } catch {}
  wipeLocalData();
  setSession(null);
  location.reload();
};

/* ===================== الحساب: خروج وحذف ===================== */
const ACC = {
  title: ['الحساب', 'Compte'],
  logout: ['تسجيل الخروج', 'Se déconnecter'],
  del: ['حذف الحساب نهائياً', 'Supprimer mon compte'],
  warn: ['سيُحذف حسابك مع كل المرضى والقياسات والتقارير المحفوظة في السحابة وعلى هذا الجهاز. لا يمكن التراجع عن ذلك.', 'Votre compte, tous les patients, mesures et rapports (cloud et appareil) seront supprimés. Action irréversible.'],
  pass: ['أدخل كلمة المرور للتأكيد', 'Saisissez votre mot de passe pour confirmer'],
  ok: ['أفهم أن الحذف نهائي ولا رجعة فيه', "Je comprends que c'est définitif"],
  btn: ['حذف حسابي نهائياً', 'Supprimer définitivement'],
  close: ['إغلاق', 'Fermer'],
};

function ensureAccountUi() {
  if ($('account-modal')) return;
  const m = document.createElement('div');
  m.id = 'account-modal';
  m.className = 'fixed inset-0 z-50 hidden items-center justify-center bg-slate-900/50 p-4';
  m.innerHTML = `
    <div role="dialog" aria-modal="true" class="bg-white rounded-2xl w-full max-w-sm p-5 shadow-xl space-y-4">
      <div class="flex items-center justify-between">
        <h2 id="acc-title" class="font-extrabold text-slate-800"></h2>
        <button id="acc-close" type="button" class="text-slate-400 hover:text-slate-600 text-lg" aria-label="close"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div class="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl p-3 text-sm text-slate-700">
        <i class="fa-solid fa-circle-user text-slate-400"></i><span id="acc-email" class="font-bold break-all" dir="ltr"></span>
      </div>
      <button id="acc-logout" type="button" class="w-full bg-slate-800 hover:bg-slate-900 text-white font-bold py-3 rounded-xl text-sm"></button>
      <hr class="border-slate-100">
      <div class="space-y-2">
        <div class="flex items-center justify-between">
          <span id="acc-dev-title" class="text-xs font-extrabold text-slate-700"></span>
          <button id="acc-dev-add" type="button" class="text-xs font-bold text-blue-600"></button>
        </div>
        <p id="acc-dev-help" class="text-[10px] text-slate-500 leading-relaxed"></p>
        <div id="acc-dev-new" class="hidden flex gap-2">
          <input id="acc-dev-name" type="text" maxlength="60" class="flex-1 border border-slate-200 rounded-xl py-2 px-3 text-xs focus:outline-none focus:border-blue-500">
          <button id="acc-dev-create" type="button" class="bg-blue-600 text-white font-bold px-3 rounded-xl text-xs"></button>
        </div>
        <div id="acc-dev-token" class="hidden border border-amber-300 bg-amber-50 rounded-xl p-2 space-y-1">
          <p id="acc-dev-warn" class="text-[10px] font-bold text-amber-900"></p>
          <code id="acc-dev-token-val" dir="ltr" class="block break-all select-all text-[10px] bg-white border border-amber-200 rounded p-1"></code>
          <button id="acc-dev-copy" type="button" class="text-[10px] font-bold text-blue-600"></button>
        </div>
        <ul id="acc-dev-list" class="space-y-1"></ul>
      </div>
      <hr class="border-slate-100">
      <button id="acc-delete-toggle" type="button" class="w-full text-rose-600 hover:text-rose-800 font-bold text-xs"></button>
      <div id="acc-delete-form" class="hidden space-y-3 border border-rose-200 bg-rose-50 rounded-xl p-3">
        <p id="acc-warn" class="text-[11px] font-bold text-rose-800 leading-relaxed"></p>
        <label id="acc-pass-label" class="block text-[11px] font-bold text-slate-600"></label>
        <input id="acc-pass" type="password" autocomplete="current-password" class="w-full border border-slate-200 rounded-xl py-2 px-3 text-sm focus:outline-none focus:border-rose-500">
        <label class="flex items-start gap-2 text-[11px] font-bold text-slate-700"><input id="acc-confirm" type="checkbox" class="mt-0.5"><span id="acc-ok"></span></label>
        <button id="acc-delete-btn" type="button" disabled class="w-full bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white font-bold py-2.5 rounded-xl text-sm"></button>
      </div>
    </div>`;
  document.body.appendChild(m);
  m.addEventListener('click', (e) => { if (e.target === m) closeAccount(); });
  $('acc-close').onclick = closeAccount;
  $('acc-logout').onclick = () => { closeAccount(); window.logout(); };
  $('acc-delete-toggle').onclick = () => $('acc-delete-form').classList.toggle('hidden');
  $('acc-confirm').onchange = updateDeleteGate;
  $('acc-pass').oninput = updateDeleteGate;
  $('acc-delete-btn').onclick = deleteAccount;
  $('acc-dev-add').onclick = () => $('acc-dev-new').classList.toggle('hidden');
  $('acc-dev-create').onclick = () => createDevice().catch(() => toast('تعذّر الاتصال بالخادم', 'Serveur injoignable', true));
  $('acc-dev-copy').onclick = copyDeviceToken;
}

const updateDeleteGate = () => { $('acc-delete-btn').disabled = !($('acc-confirm').checked && $('acc-pass').value); };

function renderAccountUi() {
  const i = lang() === 'ar' ? 0 : 1;
  $('acc-title').textContent = ACC.title[i];
  $('acc-email').textContent = session?.user?.email ?? '';
  $('acc-logout').textContent = ACC.logout[i];
  $('acc-delete-toggle').textContent = ACC.del[i];
  $('acc-warn').textContent = ACC.warn[i];
  $('acc-pass-label').textContent = ACC.pass[i];
  $('acc-ok').textContent = ACC.ok[i];
  $('acc-delete-btn').textContent = ACC.btn[i];
  $('acc-close').setAttribute('aria-label', ACC.close[i]);
  $('acc-dev-title').textContent = DEV.title[i]; $('acc-dev-add').textContent = DEV.add[i]; $('acc-dev-help').textContent = DEV.help[i];
  $('acc-dev-name').placeholder = DEV.name[i]; $('acc-dev-create').textContent = DEV.create[i];
  $('acc-dev-warn').textContent = DEV.warn[i]; $('acc-dev-copy').textContent = DEV.copy[i];
  renderDevices(deviceList);
}

const DEV = {
  title: ['أجهزة 4G', 'Appareils 4G'], add: ['+ إضافة جهاز', '+ Ajouter'],
  help: ['الجهاز يرفع قياساته مباشرة عبر 4G بمفتاح خاص به، ويظهر المفتاح مرة واحدة فقط عند الإنشاء.', "L'appareil envoie ses mesures en 4G avec sa propre clé, affichée une seule fois à la création."],
  name: ['اسم الجهاز', "Nom de l'appareil"], create: ['إنشاء', 'Créer'],
  warn: ['انسخ المفتاح الآن وضعه في برنامج الجهاز. لن يظهر مرة أخرى.', 'Copiez la clé maintenant ; elle ne sera plus affichée.'],
  copy: ['نسخ المفتاح', 'Copier la clé'], revoke: ['إلغاء الجهاز', 'Révoquer'],
  none: ['لا توجد أجهزة مسجَّلة', 'Aucun appareil enregistré'], never: ['لم يتصل بعد', 'Jamais connecté'], seen: ['آخر اتصال', 'Dernière connexion'], revoked: ['ملغى', 'Révoqué'],
};
let deviceList = [];

function renderDevices(list) {
  const ul = $('acc-dev-list');
  if (!ul) return;
  const i = lang() === 'ar' ? 0 : 1;
  ul.innerHTML = '';
  if (!list.length) { const li = document.createElement('li'); li.className = 'text-[10px] text-slate-400'; li.textContent = DEV.none[i]; ul.appendChild(li); return; }
  for (const d of list) {
    const li = document.createElement('li');
    li.className = 'flex items-center justify-between gap-2 text-[11px] border border-slate-100 rounded-lg px-2 py-1';
    const info = document.createElement('div');
    const name = document.createElement('div'); name.className = 'font-bold text-slate-700'; name.textContent = d.name; // اسم من المستخدم: textContent فقط
    const meta = document.createElement('div'); meta.className = 'text-[9px] text-slate-400';
    meta.textContent = d.revoked_at ? DEV.revoked[i] : (d.last_seen_at ? `${DEV.seen[i]}: ${new Date(d.last_seen_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}` : DEV.never[i]);
    info.append(name, meta); li.appendChild(info);
    if (!d.revoked_at) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'text-[10px] font-bold text-rose-600'; b.textContent = DEV.revoke[i];
      b.onclick = () => revokeDevice(d.id).catch(() => toast('تعذّر الاتصال بالخادم', 'Serveur injoignable', true));
      li.appendChild(b);
    }
    ul.appendChild(li);
  }
}

async function loadDevices() {
  if (DEMO || !session || !navigator.onLine) return;
  const r = await api('/api/devices');
  if (!r.ok) return;
  deviceList = (await r.json()).data ?? [];
  renderDevices(deviceList);
}

async function createDevice() {
  const name = $('acc-dev-name').value.trim();
  if (!name) return toast('أدخل اسم الجهاز', "Saisissez le nom de l'appareil", true);
  if (!navigator.onLine) return toast('يلزم اتصال بالإنترنت', 'Connexion Internet requise', true);
  const r = await api('/api/devices', { method: 'POST', json: { name } });
  if (!r.ok) {
    const c = await errCode(r);
    return toast(c === 'too_many_devices' ? 'بلغت الحد الأقصى من الأجهزة (10). ألغِ جهازاً أولاً' : 'تعذّر إنشاء الجهاز', c === 'too_many_devices' ? 'Maximum atteint (10). Révoquez un appareil' : 'Création impossible', true);
  }
  const { data } = await r.json();
  $('acc-dev-token-val').textContent = data.token;
  $('acc-dev-token').classList.remove('hidden');
  $('acc-dev-new').classList.add('hidden'); $('acc-dev-name').value = '';
  await loadDevices();
}

async function copyDeviceToken() {
  try { await navigator.clipboard.writeText($('acc-dev-token-val').textContent); toast('تم نسخ المفتاح', 'Clé copiée'); } catch { toast('تعذّر النسخ: حدّد النص وانسخه يدوياً', 'Copie impossible : sélectionnez le texte', true); }
}

async function revokeDevice(id) {
  if (!confirm(lang() === 'ar' ? 'إلغاء هذا الجهاز؟ سيتوقف قبول مفتاحه فوراً.' : 'Révoquer cet appareil ? Sa clé sera refusée immédiatement.')) return;
  const r = await api(`/api/devices?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (r.ok) { toast('أُلغي الجهاز', 'Appareil révoqué'); await loadDevices(); } else toast('تعذّر الإلغاء', 'Révocation impossible', true);
}

function openAccount() {
  ensureAccountUi();
  renderAccountUi();
  $('acc-delete-form').classList.add('hidden');
  $('acc-pass').value = ''; $('acc-confirm').checked = false; updateDeleteGate();
  $('acc-dev-token').classList.add('hidden'); $('acc-dev-new').classList.add('hidden');
  loadDevices().catch(() => {});
  $('account-modal').classList.remove('hidden');
  $('account-modal').classList.add('flex');
}
function closeAccount() {
  const m = $('account-modal');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

async function deleteAccount() {
  if (!navigator.onLine) return toast('يلزم اتصال بالإنترنت لحذف الحساب', 'Connexion Internet requise pour supprimer le compte', true);
  const btn = $('acc-delete-btn');
  btn.disabled = true;
  try {
    const r = await api('/api/auth/delete-account', { method: 'POST', json: { password: $('acc-pass').value, confirm: true } });
    if (r.ok) {
      wipeLocalData(); setSession(null); closeAccount();
      toast('تم حذف حسابك وكل بياناتك', 'Compte et données supprimés');
      setTimeout(() => location.reload(), 1500);
      return;
    }
    const code = await errCode(r);
    if (code === 'invalid_password') toast('كلمة المرور غير صحيحة', 'Mot de passe incorrect', true);
    else toast(`تعذّر حذف الحساب (${code ?? r.status})`, `Suppression impossible (${code ?? r.status})`, true);
  } catch { toast('تعذّر الاتصال بالخادم', 'Serveur injoignable', true); } finally { updateDeleteGate(); }
}

/* ===================== حالة المريض والسجل ===================== */
let patientClientId = null;
let exams = [];
let snapshot = null; // الفحص المحفوظ الذي يُبنى عليه التقرير ورفع PDF

function loadLocalState() {
  const p = read(K.patient, null);
  patientClientId = p?.client_id ?? uid();
  if (p?.info) Object.assign(patientInfo, p.info);
  exams = read(K.history, []);
  snapshot = read(K.snap, null);
  persistPatient();
  fillPatientForm();
  updatePatientCard();
}
const persistPatient = () => write(K.patient, { client_id: patientClientId, info: { ...patientInfo } });
const patientPayload = () => ({ client_id: patientClientId, ...patientInfo });

function fillPatientForm() {
  $('inp-name').value = patientInfo.name ?? '';
  $('inp-age').value = patientInfo.age ?? '';
  $('inp-gender').value = patientInfo.gender || 'F';
  $('inp-height').value = patientInfo.height ?? '';
  $('inp-weight').value = patientInfo.weight ?? '';
}
function updatePatientCard() {
  const has = !!patientInfo.name;
  $('patient-display-name').textContent = has ? patientInfo.name : '—';
  $('patient-display-meta').textContent = has ? `${patientInfo.age ?? '?'} ans • ${patientInfo.gender}` : '—';
  $('patient-display-body').textContent = has ? `${patientInfo.height || '?'} cm • ${patientInfo.weight || '?'} kg` : '—';
}

const origSavePatient = window.savePatientInfo;
window.savePatientInfo = (e) => {
  origSavePatient(e);
  try { validatePatient({ ...patientInfo }); } catch (err) { return toast('بيانات المريض غير صالحة', 'Données patient invalides', true); }
  updatePatientCard();
  if (DEMO) return;
  persistPatient();
  enqueue({ client_id: uid(), patient: patientPayload() });
};

window.newPatient = () => {
  if (!confirm(lang() === 'ar' ? 'بدء مريض جديد؟ تُمسح القياسات الحالية من الشاشة (المحفوظة تبقى في السجل السحابي).' : 'Nouveau patient ? Les mesures affichées seront effacées (les données déjà enregistrées restent).')) return;
  patientClientId = uid();
  Object.assign(patientInfo, { name: '', age: '', gender: 'F', height: '', weight: '' });
  exams = []; snapshot = null;
  write(K.history, exams); del(K.snap);
  persistPatient(); fillPatientForm(); updatePatientCard();
  resetVitals(); renderHistory(); openPatientModal();
};

/* ===================== العرض والتقييم ===================== */
const BADGE = { normal: 'text-emerald-700 bg-emerald-100/80', warning: 'text-amber-800 bg-amber-100', critical: 'text-rose-700 bg-rose-100', none: 'text-slate-500 bg-slate-100' };
const LEVEL_TXT = { normal: 'text-emerald-600', warning: 'text-amber-600', critical: 'text-rose-600', none: 'text-slate-400' };
const fmt = (v, unit = '') => (v == null ? '--' : `${v}${unit}`);
const fmtTemp = (v) => (v == null ? '--' : Number(v).toFixed(1));
const bpText = (v) => (v.sys != null && v.dia != null ? `${v.sys}/${v.dia}` : '--');
const label = (code) => LABELS[code][lang()];

// حقول إضافية على كائن القياسات الذي يعرّفه index.html: موضع الحرارة، ومصدر القيم اليدوية
Object.assign(currentVitals, { temp_site: null, sources: {} });
const vitalsInput = () => ({ hr: num(currentVitals.hr), spo2: num(currentVitals.spo2), sys: num(currentVitals.sys), dia: num(currentVitals.dia),
  temp: num(currentVitals.temp), temp_site: currentVitals.temp_site, glucose: num(currentVitals.glucose), sources: currentVitals.sources });

/** keepManual=true يُبقي القيم المُدخلة يدوياً (عند بدء قياس جديد من الجهاز)؛ false يمسح كل شيء (مريض جديد). */
function resetVitals(keepManual = false) {
  const isManual = (k) => keepManual && currentVitals.sources[k === 'sys' || k === 'dia' ? 'bp' : k] === 'manual';
  const next = { hr: null, spo2: null, sys: null, dia: null, temp: null, glucose: null };
  for (const k of Object.keys(next)) if (isManual(k)) next[k] = currentVitals[k];
  const sources = keepManual ? Object.fromEntries(Object.entries(currentVitals.sources).filter(([, v]) => v === 'manual')) : {};
  Object.assign(currentVitals, next, { temp_site: next.temp != null ? currentVitals.temp_site : null, sources });
  renderVitals();
}

function badge(key, flag, opts = {}) {
  const el = $(`st-${key}`);
  if (!el) return;
  const base = key === 'glucose' ? 'text-xs font-bold px-3 py-1 rounded-full' : 'inline-block mt-1.5 text-[10px] font-bold px-2 py-0.5 rounded-full';
  el.className = `${base} ${BADGE[opts.level ?? flag?.level ?? 'none']}`;
  const txt = opts.text ?? (flag ? label(flag.code) : '—');
  el.textContent = opts.manual ? `${txt} • ${lang() === 'ar' ? 'يدوي' : 'manuel'}` : txt;
}

function renderVitals() {
  const v = currentVitals, ar = lang() === 'ar';
  $('val-hr').textContent = fmt(v.hr);
  $('ecg-bpm').textContent = fmt(v.hr);
  $('val-spo2').textContent = fmt(v.spo2);
  $('val-bp').textContent = bpText(v);
  $('val-temp').textContent = fmtTemp(v.temp);
  $('val-glucose').textContent = fmt(v.glucose);
  const { flags } = evaluateVitals(vitalsInput());
  for (const k of ['hr', 'spo2', 'bp', 'glucose']) badge(k, flags[k], { manual: v.sources[k] === 'manual' });
  // الحرارة: حرارة الجلد تُعرض بعنوانها الصحيح ولا تُصنَّف أبداً (أبرد من حرارة الجسم بعدة درجات)
  const skin = v.temp != null && v.temp_site === 'skin';
  $('lbl-temp').textContent = skin ? (ar ? 'حرارة الجلد' : 'Température cutanée') : (ar ? 'الحرارة' : 'Température');
  if (skin) badge('temp', null, { text: ar ? 'غير مصنّفة' : 'Non classée' });
  else badge('temp', flags.temp, { manual: v.sources.temp === 'manual' });
}
const num = (x) => (x == null || x === '' ? null : Number(x));

function renderReport(src) {
  const v = src.vitals;
  const { status, flags } = evaluateVitals({ hr: num(v.hr), spo2: num(v.spo2), sys: num(v.sys), dia: num(v.dia), temp: num(v.temp), temp_site: v.temp_site ?? null, glucose: num(v.glucose) });
  const skinTemp = v.temp != null && v.temp_site !== 'core'; // قيم قديمة بلا موضع تُعامل كحرارة جلد (متحفّظ)
  const man = (k) => (v.sources?.[k] === 'manual' ? (lang() === 'ar' ? ' • يدوي' : ' • manuel') : '');
  const p = src.patient || {};
  $('report-date').textContent = new Date(src.at).toLocaleDateString('fr-FR');
  $('rep-name').textContent = p.name || '—';
  $('rep-meta').textContent = p.name ? `${p.age ?? '?'} ans / ${p.gender}` : '—';
  $('rep-hr').textContent = fmt(v.hr, ' bpm');
  $('rep-spo2').textContent = fmt(v.spo2, ' %');
  $('rep-bp').textContent = v.sys != null ? `${bpText(v)} mmHg${man('bp')}` : '--';
  $('rep-temp').textContent = v.temp != null ? `${fmtTemp(v.temp)} °C${skinTemp ? (lang() === 'ar' ? ' (جلد)' : ' (peau)') : ''}${man('temp')}` : '--';
  $('rep-lbl-temp').textContent = skinTemp && v.temp != null ? (lang() === 'ar' ? 'حرارة الجلد' : 'Température cutanée') : (lang() === 'ar' ? 'درجة الحرارة' : 'Température');
  $('rep-glucose').textContent = v.glucose != null ? `${v.glucose} mg/dL${man('glucose')}` : '--';

  const ICON = { normal: 'fa-circle-check', warning: 'fa-triangle-exclamation', critical: 'fa-circle-exclamation', none: 'fa-minus' };
  for (const k of ['hr', 'spo2', 'bp', 'temp', 'glucose']) {
    const f = flags[k];
    const lvl = f?.level ?? 'none';
    const cell = $(`rep-st-${k}`);
    cell.className = `p-2.5 text-end font-bold text-[11px] ${LEVEL_TXT[lvl]}`;
    cell.innerHTML = `<i class="fa-solid ${ICON[lvl]}"></i>${f && lvl !== 'normal' ? ` ${label(f.code)}` : ''}`;
  }
  if (skinTemp && v.temp != null) $('rep-st-temp').innerHTML = `<i class="fa-solid fa-minus"></i> ${lang() === 'ar' ? 'غير مصنّفة' : 'Non classée'}`;

  const found = Object.values(flags).filter((f) => f.level !== 'normal').map((f) => label(f.code));
  const ar = lang() === 'ar';
  const hasData = Object.keys(flags).length > 0;
  const C = !hasData ? ['none', ar ? 'لا توجد قياسات' : 'Aucune mesure', ar ? 'لم تُسجَّل مؤشرات حيوية.' : 'Aucun paramètre enregistré.']
    : status === 'normal' ? ['normal', ar ? 'المؤشرات المقاسة ضمن النطاق المرجعي' : 'Paramètres mesurés dans la plage de référence', ar ? 'لا توجد قيم خارج النطاق في هذا الفحص.' : 'Aucune valeur hors plage lors de cet examen.']
    : status === 'warning' ? ['warning', ar ? 'بعض المؤشرات خارج النطاق' : 'Certains paramètres hors plage', `${found.join(ar ? '، ' : ', ')}. ${ar ? 'يُنصح بمراجعة طبيب.' : 'Une consultation médicale est conseillée.'}`]
    : ['critical', ar ? 'قيم مقلقة: تقييم طبي عاجل' : 'Valeurs préoccupantes : avis médical urgent', `${found.join(ar ? '، ' : ', ')}. ${ar ? 'يجب عرض المريض على طبيب فوراً.' : 'Le patient doit être vu par un médecin sans délai.'}`];
  const palette = { none: ['bg-slate-50 border-slate-200', 'text-slate-400', 'text-slate-700', 'text-slate-600', 'fa-circle-question'],
    normal: ['bg-emerald-50 border-emerald-200', 'text-emerald-600', 'text-emerald-800', 'text-emerald-700', 'fa-shield-heart'],
    warning: ['bg-amber-50 border-amber-200', 'text-amber-600', 'text-amber-800', 'text-amber-700', 'fa-triangle-exclamation'],
    critical: ['bg-rose-50 border-rose-300', 'text-rose-600', 'text-rose-800', 'text-rose-700', 'fa-circle-exclamation'] }[C[0]];
  $('rep-conclusion').className = `border p-3 rounded-xl flex items-center gap-3 ${palette[0]}`;
  $('rep-concl-icon').className = `fa-solid ${palette[4]} ${palette[1]} text-2xl`;
  $('rep-concl-title').className = `text-xs font-extrabold ${palette[2]}`;
  $('rep-concl-title').textContent = C[1];
  $('rep-concl-desc').className = `text-[11px] mt-0.5 ${palette[3]}`;
  $('rep-concl-desc').textContent = C[2];
  $('rep-disclaimer').textContent = ar
    ? 'هذا التقرير نتيجة فرز أولي بأجهزة قياس محمولة وليس تشخيصاً طبياً. يجب تأكيد أي نتيجة غير طبيعية بفحص طبي. السكر يُفترض قياسه صائماً.'
    : "Ce rapport est un dépistage préliminaire par appareils portables et non un diagnostic. Tout résultat anormal doit être confirmé par un examen médical. Glycémie présumée à jeun.";
  if (skinTemp && v.temp != null) $('rep-disclaimer').textContent += ar
    ? ' حرارة الجلد لا تُصنَّف تلقائياً لأنها تختلف عن حرارة الجسم؛ استعمل ميزان حرارة طبياً عند الشك.'
    : ' La température cutanée n\'est pas classée automatiquement (différente de la température corporelle) ; utilisez un thermomètre médical en cas de doute.';
}

window.syncReportData = () => renderReport(snapshot ?? { vitals: currentVitals, patient: patientInfo, at: new Date().toISOString() });

window.copyReportSummary = async () => {
  const src = snapshot ?? { vitals: currentVitals, patient: patientInfo, at: new Date().toISOString() };
  const v = src.vitals;
  const text = [`${src.patient?.name || '—'} — ${new Date(src.at).toLocaleDateString('fr-FR')}`,
    `FC: ${fmt(v.hr, ' bpm')} | SpO2: ${fmt(v.spo2, '%')} | TA: ${bpText(v)} | T°: ${fmtTemp(v.temp)}${v.temp != null && v.temp_site !== 'core' ? ' (peau)' : ''} | Gly: ${fmt(v.glucose, ' mg/dL')}`].join('\n');
  try { await navigator.clipboard.writeText(text); toast('تم نسخ الملخص', 'Résumé copié'); } catch { toast('تعذّر النسخ', 'Copie impossible', true); }
};

function renderHistory() {
  const list = $('history-list');
  $('history-count').textContent = exams.length;
  list.innerHTML = '';
  if (!exams.length) {
    const p = document.createElement('p');
    p.className = 'text-center text-xs text-slate-400 py-8';
    p.textContent = lang() === 'ar' ? 'لا توجد فحوصات محفوظة لهذا المريض.' : 'Aucun examen enregistré pour ce patient.';
    list.appendChild(p);
    return;
  }
  const ICON = { normal: ['fa-circle-check', 'text-emerald-500'], warning: ['fa-triangle-exclamation', 'text-amber-500'], critical: ['fa-circle-exclamation', 'text-rose-500'] };
  for (const h of exams) {
    const [ic, col] = ICON[h.status] ?? ICON.normal;
    const row = document.createElement('div');
    row.className = 'bg-white p-3.5 rounded-2xl border border-slate-100 shadow-sm flex items-center justify-between gap-3';
    const left = document.createElement('div');
    const when = document.createElement('div');
    when.className = 'text-[11px] font-mono text-slate-400';
    when.textContent = new Date(h.measured_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
    const vals = document.createElement('div');
    vals.className = 'text-xs font-bold text-slate-700 mt-1';
    vals.textContent = `FC ${fmt(h.hr)} • SpO₂ ${fmt(h.spo2)} • TA ${bpText(h)} • ${fmtTemp(h.temp)}°C${h.temp != null && h.temp_site !== 'core' ? ' (peau)' : ''} • ${fmt(h.glucose)} mg/dL${h.sources?.glucose === 'manual' ? ' ✎' : ''}`;
    left.append(when, vals);
    const right = document.createElement('div');
    right.className = 'flex flex-col items-center gap-1 text-base';
    right.innerHTML = `<i class="fa-solid ${ic} ${col}"></i><i class="fa-solid ${h.synced ? 'fa-cloud-arrow-up text-blue-400' : 'fa-clock text-slate-300'} text-[11px]"></i>${h.source === 'device_4g' ? '<span class="text-[9px] font-bold text-blue-500">4G</span>' : ''}`;
    row.append(left, right);
    list.appendChild(row);
  }
}
window.renderHistory = renderHistory;

window.saveCurrentExam = () => {
  if (!patientInfo.name) { toast('أدخل بيانات المريض أولاً', "Saisissez d'abord les données du patient", true); openPatientModal(); return; }
  let vitals;
  try {
    vitals = validateVitals(vitalsInput());
  } catch (err) {
    return toast(`لا توجد قياسات صالحة للحفظ (${err.message})`, `Aucune mesure valide (${err.message})`, true);
  }
  const { status } = evaluateVitals(vitals);
  const item = { client_id: uid(), measured_at: new Date().toISOString(), ...vitals, status, synced: false };
  exams.unshift(item);
  snapshot = { measurement_client_id: item.client_id, vitals, patient: { ...patientInfo }, at: item.measured_at };
  if (!DEMO) {
    exams = exams.slice(0, 200);
    write(K.history, exams); write(K.snap, snapshot);
    enqueue({ client_id: item.client_id, patient: patientPayload(), measurement: { ...vitals, measured_at: item.measured_at } });
  }
  renderHistory(); renderReport(snapshot); switchTab('report');
  toast(DEMO ? 'وضع تجريبي: لم يُحفظ شيء' : 'تم حفظ الفحص', DEMO ? 'Mode démo : rien enregistré' : 'Examen enregistré');
};

/* ===================== الطابور والمزامنة ===================== */
let flushing = false, flushAgain = false;
function enqueue(item) {
  const box = read(K.outbox, []);
  box.push(item);
  write(K.outbox, box);
  flush();
}

async function flush() {
  if (DEMO || !session || !navigator.onLine) return;
  if (flushing) { flushAgain = true; return; } // عنصر وصل أثناء الإرسال: نعيد الدورة بعد انتهائها
  const box = read(K.outbox, []);
  if (!box.length) return;
  flushing = true;
  try {
    const r = await api('/api/sync', { method: 'POST', json: { items: box.slice(0, 100) } });
    if (!r.ok) return;
    const { results } = await r.json();
    const ids = read(K.ids, { p: {}, m: {} });
    const finished = new Set();
    let rejected = 0;
    results.forEach((res, i) => {
      const item = box[i];
      if (res.ok) {
        finished.add(item.client_id);
        ids.p[item.patient.client_id] = res.patient_id;
        if (res.measurement_id) {
          ids.m[item.client_id] = res.measurement_id;
          const h = exams.find((x) => x.client_id === item.client_id);
          if (h) h.synced = true;
        }
      } else if (!res.retry) { finished.add(item.client_id); rejected++; }
    });
    ids.m = Object.fromEntries(Object.entries(ids.m).slice(-200));
    write(K.ids, ids);
    write(K.outbox, read(K.outbox, []).filter((x) => !finished.has(x.client_id))); // نعيد القراءة: قد تُضاف عناصر أثناء الإرسال
    write(K.history, exams);
    renderHistory();
    if (results.some((x) => x.ok)) toast('تمت مزامنة البيانات', 'Données synchronisées');
    if (rejected) toast('رُفضت بعض القياسات لقيم غير صالحة', 'Certaines mesures ont été rejetées', true);
  } catch { /* لا اتصال: نحاول لاحقاً */ } finally {
    flushing = false;
    if (flushAgain) { flushAgain = false; flush(); }
  }
}
/** يدمج قياسات الخادم للمريض الحالي (ومنها ما رفعه جهاز 4G) في السجل المحلي، دون تكرار (client_id). */
async function loadRemoteHistory() {
  if (DEMO || !session || !navigator.onLine) return;
  const pid = read(K.ids, { p: {}, m: {} }).p[patientClientId];
  if (!pid) return;
  const r = await api(`/api/measurements?patient_id=${encodeURIComponent(pid)}&limit=100`).catch(() => null);
  if (!r?.ok) return;
  const have = new Set(exams.map((x) => x.client_id));
  let added = false;
  for (const m of (await r.json()).data ?? []) {
    const cid = m.client_id ?? m.id;
    if (have.has(cid)) continue;
    exams.push({ client_id: cid, measured_at: m.measured_at, hr: m.hr, spo2: m.spo2, sys: m.sys, dia: m.dia, temp: m.temp, temp_site: m.temp_site,
      glucose: m.glucose, status: m.status, sources: m.sources ?? {}, source: m.source, synced: true });
    added = true;
  }
  if (added) {
    exams.sort((a, b) => new Date(b.measured_at) - new Date(a.measured_at));
    exams = exams.slice(0, 200);
    write(K.history, exams); renderHistory();
  }
}

window.addEventListener('online', () => { flush(); loadRemoteHistory(); });
setInterval(() => { flush(); loadRemoteHistory(); }, 60_000);


/* ===================== إدخال يدوي (سكر، حرارة جسم) ===================== */
// الجهاز لا يحمل حساس سكر، وحرارته حرارة جلد غير مصنَّفة؛ فالقيم اليدوية من أجهزة طبية منفصلة هي المصدر المعتمد لهما.
const MAN = {
  title: ['إدخال يدوي', 'Saisie manuelle'],
  glu: ['السكر', 'Glycémie'],
  temp: ['حرارة الجسم °C (ميزان حرارة طبي)', 'Température corporelle °C (thermomètre médical)'],
  hint: ['اترك الحقل فارغاً لتجاهله. تُعلَّم القيم اليدوية في الشاشة والتقرير والسجل.', 'Laissez vide pour ignorer. Les valeurs manuelles sont signalées partout.'],
  save: ['حفظ', 'Enregistrer'], clear: ['مسح اليدوي', 'Effacer le manuel'], cancel: ['إلغاء', 'Annuler'],
};

function ensureManualUi() {
  if ($('manual-modal')) return;
  const m = document.createElement('div');
  m.id = 'manual-modal';
  m.className = 'fixed inset-0 z-50 hidden items-center justify-center bg-slate-900/50 p-4';
  const field = 'w-full border border-slate-200 rounded-xl py-2 px-3 text-sm focus:outline-none focus:border-blue-500';
  m.innerHTML = `
    <div role="dialog" aria-modal="true" class="bg-white rounded-2xl w-full max-w-sm p-5 shadow-xl space-y-3">
      <h2 id="man-title" class="font-extrabold text-slate-800"></h2>
      <label id="man-glu-label" class="block text-xs font-bold text-slate-600"></label>
      <div class="flex gap-2">
        <input id="man-glu" type="text" inputmode="decimal" dir="ltr" class="${field}" style="flex:1 1 0%;min-width:0;width:auto" placeholder="92">
        <select id="man-glu-unit" class="${field}" style="flex:0 0 auto;width:7rem" dir="ltr"><option value="mgdl">mg/dL</option><option value="gl">g/L</option></select>
      </div>
      <label id="man-temp-label" class="block text-xs font-bold text-slate-600"></label>
      <input id="man-temp" type="text" inputmode="decimal" dir="ltr" class="${field}" placeholder="36.8">
      <p id="man-hint" class="text-[10px] text-slate-500 leading-relaxed"></p>
      <div class="flex gap-2">
        <button id="man-save" type="button" class="flex-1 bg-blue-600 hover:bg-blue-700 text-white font-bold py-2.5 rounded-xl text-sm"></button>
        <button id="man-cancel" type="button" class="px-4 border border-slate-200 text-slate-600 font-bold rounded-xl text-sm"></button>
      </div>
      <button id="man-clear" type="button" class="w-full text-[11px] font-bold text-rose-600"></button>
    </div>`;
  document.body.appendChild(m);
  m.addEventListener('click', (e) => { if (e.target === m) closeManual(); });
  $('man-cancel').onclick = closeManual;
  $('man-save').onclick = saveManual;
  $('man-clear').onclick = clearManual;
}

function renderManualUi() {
  const i = lang() === 'ar' ? 0 : 1;
  $('man-title').textContent = MAN.title[i];
  $('man-glu-label').textContent = MAN.glu[i];
  $('man-temp-label').textContent = MAN.temp[i];
  $('man-hint').textContent = MAN.hint[i];
  $('man-save').textContent = MAN.save[i]; $('man-cancel').textContent = MAN.cancel[i]; $('man-clear').textContent = MAN.clear[i];
}

function openManual(focusId = 'man-glu') {
  ensureManualUi(); renderManualUi();
  const src = currentVitals.sources;
  $('man-glu').value = src.glucose === 'manual' && currentVitals.glucose != null ? currentVitals.glucose : '';
  $('man-glu-unit').value = 'mgdl';
  $('man-temp').value = src.temp === 'manual' && currentVitals.temp != null ? currentVitals.temp : '';
  $('manual-modal').classList.remove('hidden'); $('manual-modal').classList.add('flex');
  $(focusId).focus();
}
function closeManual() { const m = $('manual-modal'); if (m) { m.classList.add('hidden'); m.classList.remove('flex'); } }

const parseDecimal = (v) => Number(digits(v).replace(',', '.'));

function saveManual() {
  const g = $('man-glu').value.trim(), t = $('man-temp').value.trim();
  if (!g && !t) return toast('أدخل قيمة واحدة على الأقل', 'Saisissez au moins une valeur', true);
  const sources = { ...currentVitals.sources };
  let glucose, temp;
  if (g) {
    let x = parseDecimal(g);
    if ($('man-glu-unit').value === 'gl') x *= 100; // 1 g/L = 100 mg/dL
    glucose = Math.round(x);
    const [lo, hi] = LIMITS.glucose;
    if (!Number.isFinite(glucose) || glucose < lo || glucose > hi) return toast(`قيمة السكر خارج المدى (${lo}–${hi} mg/dL)`, `Glycémie hors plage (${lo}–${hi} mg/dL)`, true);
  }
  if (t) {
    temp = Math.round(parseDecimal(t) * 10) / 10;
    const [lo, hi] = LIMITS.temp;
    if (!Number.isFinite(temp) || temp < lo || temp > hi) return toast(`الحرارة خارج المدى (${lo}–${hi} °C)`, `Température hors plage (${lo}–${hi} °C)`, true);
  }
  if (glucose != null) { currentVitals.glucose = glucose; sources.glucose = 'manual'; }
  if (temp != null) { currentVitals.temp = temp; currentVitals.temp_site = 'core'; sources.temp = 'manual'; } // ميزان طبي = حرارة جسم تُصنَّف
  currentVitals.sources = sources;
  closeManual(); renderVitals();
  toast('تم الإدخال اليدوي', 'Saisie manuelle enregistrée');
}

function clearManual() {
  const src = { ...currentVitals.sources };
  if (src.glucose === 'manual') { currentVitals.glucose = null; delete src.glucose; }
  if (src.temp === 'manual') { currentVitals.temp = null; currentVitals.temp_site = null; delete src.temp; }
  currentVitals.sources = src;
  closeManual(); renderVitals();
}

function addNear(anchorId, id, build) {
  const a = $(anchorId);
  if (!a || $(id)) return;
  const el = build();
  el.id = id;
  a.after(el);
}

/** أزرار تُضاف للوحة بعد بنائها: أقلام الإدخال اليدوي + زر قياس الضغط وحالته. */
function initDashboardExtras() {
  const pen = (focus) => () => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'mx-1.5 text-[11px] text-slate-400 hover:text-blue-600';
    b.innerHTML = '<i class="fa-solid fa-pen"></i>'; b.setAttribute('aria-label', 'manual');
    b.onclick = () => openManual(focus);
    return b;
  };
  addNear('st-temp', 'pen-temp', pen('man-temp'));
  addNear('st-glucose', 'pen-glu', pen('man-glu'));
  addNear('st-bp', 'btn-bp-start', () => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'hidden mx-1.5 mt-1.5 text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-600 text-white disabled:opacity-40';
    b.onclick = () => toggleBp().catch(() => toast('تعذّر إرسال الأمر للجهاز', "Commande non envoyée à l'appareil", true));
    return b;
  });
  addNear('btn-bp-start', 'bp-state', () => {
    const p = document.createElement('p');
    p.className = 'hidden text-[10px] text-slate-500 mt-1';
    return p;
  });
  renderDeviceStatus();
}

/* ===================== PDF ===================== */
const loaded = {};
const loadScript = (src) => (loaded[src] ??= new Promise((ok, fail) => {
  const s = document.createElement('script');
  s.src = src; s.onload = ok; s.onerror = () => { delete loaded[src]; fail(new Error('script_load_failed')); };
  document.head.appendChild(s);
}));

window.uploadReportPdf = async () => {
  if (DEMO) return toast('غير متاح في الوضع التجريبي', 'Indisponible en mode démo', true);
  if (!snapshot) return toast('احفظ الفحص أولاً', "Enregistrez d'abord l'examen", true);
  if (!navigator.onLine) return toast('يلزم اتصال بالإنترنت', 'Connexion Internet requise', true);
  const btn = $('btn-upload-pdf');
  btn.disabled = true;
  try {
    await flush();
    const ids = read(K.ids, { p: {}, m: {} });
    const pid = ids.p[patientClientId], mid = ids.m[snapshot.measurement_client_id];
    if (!pid || !mid) return toast('لم تكتمل المزامنة بعد، أعد المحاولة', 'Synchronisation incomplète, réessayez', true);
    await loadScript('https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js');
    const blob = await window.html2pdf().set({ margin: 8, image: { type: 'jpeg', quality: 0.95 }, html2canvas: { scale: 2, useCORS: true }, jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' } })
      .from($('printable-report')).outputPdf('blob');
    const fd = new FormData();
    fd.append('patient_id', pid);
    fd.append('measurement_id', mid);
    fd.append('file', new File([blob], `report-${snapshot.at.slice(0, 10)}.pdf`, { type: 'application/pdf' })); // اسم الملف بلا بيانات شخصية
    const r = await api('/api/reports/upload', { method: 'POST', form: fd });
    r.ok ? toast('تم رفع التقرير بأمان', 'Rapport envoyé') : toast('فشل رفع التقرير', "Échec de l'envoi", true);
  } catch { toast('تعذّر إنشاء التقرير', 'Création du rapport impossible', true); } finally { btn.disabled = false; }
};

/* ===================== BLE ===================== */
// وسيلتان: Web Bluetooth في Chrome، وإضافة أصلية داخل تطبيق Capacitor (WebView لا يدعم Web Bluetooth).
// بعد الاتصال كلتاهما تُنتجان bleLink = { write(bytes), disconnect() } وتُغذّيان handleVitals/handleEcg بـ DataView.
const origConnect = window.connectDevice;
const origToggle = window.toggleMeasurement;
const NATIVE = !!window.Capacitor?.isNativePlatform?.();
let bleLink = null, weakAt = 0, ledAt = 0, devStatus = null;
const ecgBuf = [];

function applyMeasuringUI() {
  const btn = $('btn-start-test');
  const heart = $('heart-icon');
  if (isMeasuring) {
    btn.className = 'flex-1 bg-rose-600 hover:bg-rose-700 text-white font-bold py-3.5 rounded-2xl shadow-lg shadow-rose-200 transition flex items-center justify-center gap-2 text-sm';
    btn.innerHTML = `<i class="fa-solid fa-stop"></i><span>${i18n[currentLang].stopTest}</span>`;
    heart.classList.add('animate-heartbeat');
  } else {
    btn.className = 'flex-1 bg-blue-600 hover:bg-blue-700 text-white font-bold py-3.5 rounded-2xl shadow-lg shadow-blue-200 transition flex items-center justify-center gap-2 text-sm';
    btn.innerHTML = `<i class="fa-solid fa-play"></i><span>${i18n[currentLang].startTest}</span>`;
    heart.classList.remove('animate-heartbeat');
  }
  $('ecg-live-badge').style.display = isConnected && isMeasuring ? '' : 'none';
}

function handleVitals(dv) {
  const f = parseVitalsFrame(dv);
  if (!f) return;
  const bpActive = devStatus && [1, 2, 3].includes(devStatus.bpState); // قياس الضغط منفصل عن تسجيل ECG
  if (!isMeasuring && !bpActive) return;
  const weak = f.quality < PROFILE.minQuality; // الجودة تخص ECG/PPG فقط؛ الضغط والحرارة لا تُحجب بها
  if (weak && isMeasuring && Date.now() - weakAt > 10_000) { weakAt = Date.now(); toast('الإشارة ضعيفة: تحقّق من وضع المستشعرات', 'Signal faible : vérifiez les capteurs', true); }
  const src = currentVitals.sources; // القيمة اليدوية لا يكتب عليها الجهاز
  if (!weak) for (const k of ['hr', 'spo2']) if (f[k] != null) currentVitals[k] = f[k];
  if (f.sys != null && f.dia != null && src.bp !== 'manual') { currentVitals.sys = f.sys; currentVitals.dia = f.dia; }
  if (f.temp != null && src.temp !== 'manual') { currentVitals.temp = f.temp; currentVitals.temp_site = f.tempCore ? 'core' : 'skin'; }
  if (f.glucose != null && src.glucose !== 'manual') currentVitals.glucose = f.glucose;
  renderVitals();
}

const BP_TXT = { 1: ['جارٍ نفخ الكفة… ابقَ ساكناً', 'Gonflage du brassard… restez immobile'], 2: ['جارٍ القياس… لا تتحرك', 'Mesure en cours… ne bougez pas'], 3: ['اكتمل قياس الضغط', 'Mesure de la TA terminée'] };
const bpBusy = () => !!devStatus && (devStatus.bpState === 1 || devStatus.bpState === 2);

function renderDeviceStatus() {
  const info = $('device-info');
  if (!info) return;
  const ar = lang() === 'ar', s = devStatus;
  const bp = $('btn-bp-start'), st = $('bp-state');
  if (!isConnected) {
    info.textContent = '—'; info.className = 'text-[10px] text-slate-400 mt-0.5';
    bp?.classList.add('hidden'); st?.classList.add('hidden');
    return;
  }
  const parts = [];
  if (s) {
    if (s.battery != null) parts.push(`${ar ? 'البطارية' : 'Batterie'} ${s.battery}%`);
    if (s.charging) parts.push(ar ? 'يشحن' : 'En charge');
    if (s.leadsOff) parts.push(ar ? 'الأقطاب غير ملامسة' : 'Électrodes décollées');
    if (s.motion) parts.push(ar ? 'حركة' : 'Mouvement');
  }
  info.textContent = parts.length ? parts.join(' • ') : (ar ? 'متصل' : 'Connecté');
  const warn = s && (s.charging || s.leadsOff || s.motion || (s.battery != null && s.battery <= 15));
  info.className = `text-[10px] mt-0.5 ${warn ? 'text-amber-300 font-bold' : 'text-slate-400'}`;
  if (bp && st) {
    bp.classList.toggle('hidden', DEMO); st.classList.toggle('hidden', DEMO);
    bp.textContent = bpBusy() ? (ar ? 'إلغاء' : 'Annuler') : (ar ? 'قياس الضغط' : 'Mesurer la TA');
    bp.disabled = !bpBusy() && (isMeasuring || !!s?.charging);
    const i = ar ? 0 : 1;
    st.textContent = s && BP_TXT[s.bpState] ? BP_TXT[s.bpState][i] : (s?.bpState === 4 ? (ar ? `خطأ في قياس الضغط (${s.bpError})` : `Erreur de mesure TA (${s.bpError})`) : '');
  }
}

async function safetyStop() {
  isMeasuring = false; applyMeasuringUI();
  try { await bleLink?.write(Uint8Array.of(CMD.STOP)); } catch { /* الاتصال قد يكون انقطع */ }
  toast('الجهاز يشحن أثناء القياس: أُوقف القياس. افصل الشاحن', "L'appareil est en charge pendant la mesure : arrêt. Débranchez le chargeur", true);
}

function handleStatus(dv) {
  const f = parseStatusFrame(dv);
  if (!f) return;
  const prev = devStatus;
  devStatus = f;
  if (f.charging && isMeasuring) safetyStop(); // القفل الآمن يمنع هذا أصلاً؛ نوقف القياس احتياطاً لسلامة المريض
  if (f.leadsOff && isMeasuring && Date.now() - ledAt > 10_000) { ledAt = Date.now(); toast('أقطاب ECG غير ملامسة للجلد', 'Électrodes ECG décollées', true); }
  if (f.bpState === 4 && prev?.bpState !== 4) toast(`فشل قياس الضغط (${f.bpError})`, `Échec de la mesure de TA (${f.bpError})`, true);
  renderDeviceStatus();
}

/** يرسل للجهاز معرّف المريض الحالي ليرفقه بما يرفعه عبر 4G (أجهزة بلا هذا الأمر تتجاهله). */
async function sendPatientRef() {
  const cmd = patientInfo.name ? setPatientCommand(patientClientId) : null;
  if (!cmd || !bleLink) return;
  try { await bleLink.write(cmd); } catch { /* برنامج قديم */ }
}

async function toggleBp() {
  if (!isConnected || !bleLink) return toast('اربط الجهاز أولاً', "Connectez d'abord l'appareil", true);
  if (bpBusy()) { await bleLink.write(Uint8Array.of(CMD.BP_CANCEL)); return; }
  if (isMeasuring) return toast('أوقف تسجيل ECG أولاً (النفخ يفسد الإشارة)', "Arrêtez d'abord l'ECG (le gonflage perturbe le signal)", true);
  if (devStatus?.charging) return toast('افصل الشاحن أولاً', "Débranchez d'abord le chargeur", true);
  await sendPatientRef();
  if (currentVitals.sources.bp !== 'manual') { currentVitals.sys = null; currentVitals.dia = null; renderVitals(); }
  await bleLink.write(Uint8Array.of(CMD.BP_START));
}

function handleEcg(dv) {
  const f = parseEcgFrame(dv);
  if (!f) return;
  for (const s of f.samples) ecgBuf.push(s);
  if (ecgBuf.length > 1500) ecgBuf.splice(0, ecgBuf.length - 1500);
}

function onDisconnected() {
  if (!isConnected) return; // قد يصل الحدث مرتين (فصل يدوي ثم حدث النظام)
  isConnected = false; isMeasuring = false; bleLink = null; devStatus = null; ecgBuf.length = 0;
  $('device-name').textContent = 'ESP32-S3-Cardio';
  updateConnectionUI(); applyMeasuringUI();
  toast('انقطع الاتصال بالجهاز', 'Appareil déconnecté', true);
}

function afterConnected(name) {
  devStatus = null;
  resetVitals(true);
  if (name) $('device-name').textContent = name;
  isConnected = true;
  updateConnectionUI();
  toast('تم الاتصال بالجهاز', 'Appareil connecté');
}

async function bleConnectWeb() {
  const device = await navigator.bluetooth.requestDevice({ filters: [{ services: [PROFILE.service] }, { namePrefix: PROFILE.namePrefix }], optionalServices: [PROFILE.service] });
  device.addEventListener('gattserverdisconnected', onDisconnected);
  const server = await device.gatt.connect();
  const svc = await server.getPrimaryService(PROFILE.service);
  const [vit, ecg, ctrl] = await Promise.all([svc.getCharacteristic(PROFILE.vitals), svc.getCharacteristic(PROFILE.ecg), svc.getCharacteristic(PROFILE.control)]);
  vit.addEventListener('characteristicvaluechanged', (ev) => handleVitals(ev.target.value));
  ecg.addEventListener('characteristicvaluechanged', (ev) => handleEcg(ev.target.value));
  await vit.startNotifications();
  await ecg.startNotifications();
  try { // خاصية الحالة اختيارية: برامج الجهاز القديمة لا تملكها
    const stat = await svc.getCharacteristic(PROFILE.status);
    stat.addEventListener('characteristicvaluechanged', (ev) => handleStatus(ev.target.value));
    await stat.startNotifications();
  } catch { /* بلا حالة */ }
  bleLink = { write: (bytes) => ctrl.writeValueWithResponse(bytes), disconnect: () => device.gatt.disconnect() };
  afterConnected(device.name);
}

// الحزمة (lib/ble-native.bundle.js) تُحمَّل عند الحاجة فقط داخل التطبيق الأصلي
const loadNativeBle = () => (window.StationNativeBle ? Promise.resolve(window.StationNativeBle) : loadScript('/lib/ble-native.bundle.js').then(() => window.StationNativeBle));

async function bleConnectNative() {
  const ble = await loadNativeBle();
  if (!ble) throw new Error('native_ble_missing');
  await ble.initialize(); // يطلب أذونات الأجهزة القريبة/الموقع من النظام عند الحاجة
  const device = await ble.requestDevice({ namePrefix: PROFILE.namePrefix, optionalServices: [PROFILE.service] });
  const id = device.deviceId;
  await ble.connect(id, () => onDisconnected());
  try {
    await ble.startNotifications(id, PROFILE.service, PROFILE.vitals, handleVitals);
    await ble.startNotifications(id, PROFILE.service, PROFILE.ecg, handleEcg);
  } catch (e) { await ble.disconnect(id).catch(() => {}); throw e; } // لا نترك اتصالاً نصف مكتمل
  await ble.startNotifications(id, PROFILE.service, PROFILE.status, handleStatus).catch(() => {}); // اختيارية
  bleLink = {
    write: (bytes) => ble.write(id, PROFILE.service, PROFILE.control, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)),
    disconnect: async () => { await ble.disconnect(id).catch(() => {}); onDisconnected(); },
  };
  afterConnected(device.name);
}

const userCancelled = (e) => e?.name === 'NotFoundError' || /cancel|no device|not found/i.test(String(e?.message || e)); // اختيار ملغى لا يستحق رسالة خطأ

window.connectDevice = async () => {
  if (DEMO) return origConnect();
  if (isConnected) { bleLink?.disconnect(); return; }
  if (!NATIVE && !navigator.bluetooth) return toast('المتصفح لا يدعم Bluetooth (استعمل Chrome على Android أو الحاسوب)', 'Bluetooth non supporté (utilisez Chrome)', true);
  try { await (NATIVE ? bleConnectNative() : bleConnectWeb()); } catch (e) {
    if (!userCancelled(e)) toast('فشل الاتصال بالجهاز', 'Échec de connexion', true);
  }
};

window.toggleMeasurement = async () => {
  if (DEMO) return origToggle();
  if (!isConnected || !bleLink) return toast('اربط الجهاز أولاً', "Connectez d'abord l'appareil", true);
  if (!isMeasuring) { // نحن على وشك البدء
    if (devStatus?.charging) return toast('افصل الشاحن قبل بدء القياس', 'Débranchez le chargeur avant la mesure', true);
    if (bpBusy()) return toast('انتظر انتهاء قياس الضغط', 'Attendez la fin de la mesure de TA', true);
    await sendPatientRef();
  }
  isMeasuring = !isMeasuring;
  applyMeasuringUI(); renderDeviceStatus();
  try {
    await bleLink.write(Uint8Array.of(isMeasuring ? 1 : 0));
    if (isMeasuring) { resetVitals(true); ecgBuf.length = 0; }
  } catch {
    isMeasuring = !isMeasuring; applyMeasuringUI();
    toast('تعذّر إرسال الأمر للجهاز', "Commande non envoyée à l'appareil", true);
  }
};

window.StationBLE = {
  // يستدعيها رسم ECG في كل إطار. في الوضع الحقيقي: عينات الجهاز أو خط مسطح، ولا موجة مصطنعة أبداً.
  ecgSample(fallback) {
    if (DEMO) return fallback;
    if (!isConnected || !isMeasuring || !ecgBuf.length) return 0;
    let last = 0;
    for (let i = 0, n = Math.min(5, ecgBuf.length); i < n; i++) last = ecgBuf.shift();
    return Math.max(-1, Math.min(1, last / PROFILE.ecgFullScaleUv));
  },
};

/* ===================== التشغيل ===================== */
const origLang = window.toggleLanguage;
// تبديل اللغة يغيّر النصوص فقط: التخطيط يبقى RTL دائماً (الأصل كان يقلب الاتجاه كله إلى LTR)
const keepRtl = () => { document.documentElement.dir = 'rtl'; };
const fontRule = document.createElement('style');
fontRule.textContent = "html[lang='fr'] body { font-family: 'Inter', 'Cairo', sans-serif; }"; // الأصل كان يربط الخط بـ dir=ltr
document.head.appendChild(fontRule);
// نص زر اللغة يسمّي اللغة الهدف بالكامل (لا "AR"/"FR")، وتُترجم النصوص الثابتة المزدوجة في الـ HTML
function renderStaticLabels() {
  const ar = lang() === 'ar';
  const lb = $('lang-label').closest('button');
  if (!lb.dataset.seg) { // أول مرة: نبني الخيارين (id=lang-label يبقى مخفياً لأن الدالة الأصلية تكتب فيه)
    lb.dataset.seg = '1';
    lb.className = 'flex items-center rounded-full bg-white/15 border border-white/25 p-0.5 text-xs font-bold active:scale-95 transition';
    lb.setAttribute('aria-label', 'العربية / Français');
    lb.innerHTML = '<span id="seg-ar"></span><span id="seg-fr"></span><span id="lang-label" class="hidden"></span>';
    $('seg-ar').textContent = 'عربية'; $('seg-fr').textContent = 'Français';
  }
  const on = 'px-3 py-1 rounded-full bg-white text-blue-700 shadow-sm', off = 'px-3 py-1 rounded-full text-white/80';
  $('seg-ar').className = ar ? on : off;
  $('seg-fr').className = ar ? off : on;
  $('seg-ar').setAttribute('aria-current', String(ar)); $('seg-fr').setAttribute('aria-current', String(!ar));
  const up = $('btn-upload-pdf')?.querySelector('span');
  if (up) up.textContent = ar ? 'حفظ التقرير (PDF) في السحابة' : 'Envoyer le rapport (PDF)';
  const np = document.querySelector('[onclick="newPatient()"] span');
  if (np) np.textContent = ar ? 'مريض جديد' : 'Nouveau patient';
}
const origUCI = window.updateConnectionUI;
window.updateConnectionUI = () => { origUCI(); renderDeviceStatus(); };
window.toggleLanguage = () => { origLang(); keepRtl(); renderStaticLabels(); renderAuthUi(); renderDeviceStatus(); if ($('manual-modal')) renderManualUi(); if ($('account-modal')) renderAccountUi(); renderVitals(); renderHistory(); syncReportData(); };

function startApp() {
  enterApp();
  loadLocalState();
  resetVitals();
  renderHistory();
  const accBtn = $('btn-logout');
  accBtn.innerHTML = '<i class="fa-solid fa-circle-user text-base"></i>';
  accBtn.onclick = openAccount; // يُبطل onclick="logout()" القديم في الـ HTML
  accBtn.classList.remove('hidden');
  initDashboardExtras();
  flush();
  loadRemoteHistory();
}

renderStaticLabels();
consumeAuthHash();
ensureAuthUi();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

if (DEMO) {
  const bar = document.createElement('div');
  bar.className = 'fixed top-0 inset-x-0 z-50 bg-amber-500 text-white text-[11px] font-bold text-center py-1';
  bar.textContent = 'DEMO — بيانات محاكاة، لا تُحفظ ولا تُزامَن • Données simulées';
  document.body.appendChild(bar);
  enterApp(); fillPatientForm(); updatePatientCard(); renderHistory(); initDashboardExtras();
  setInterval(() => { if (currentVitals.temp != null) currentVitals.temp_site = 'core'; renderVitals(); }, 1000); // قيم المحاكاة وهمية: تُعامل كحرارة جسم لعرض التصنيف
} else if (session && mode !== 'reset') {
  startApp();
}
