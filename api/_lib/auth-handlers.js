// كل معالجات المصادقة في ملف واحد، وتخدمها دالة Vercel واحدة هي api/auth/[action].js.
// السبب: خطة Hobby تسمح بـ 12 دالة فقط لكل نشر، وكل ملف مباشر في api/ يُحسب دالة.
// الملفات داخل api/_lib/ لا تُحسب.
import { timingSafeEqual } from 'node:crypto';
import { route, send, getAnon, getAdmin, audit, REPORTS_BUCKET, HttpError } from './supabase.js';

const login = (() => {
// لا تسجيل ذاتي: الحسابات تُنشأ من لوحة Supabase (Authentication → Users) بيد المسؤول.
return route({
  POST: async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password || email.length > 254 || password.length > 200) {
      throw new HttpError(400, 'invalid_credentials_format');
    }
    const { data, error } = await getAnon().auth.signInWithPassword({ email: email.trim(), password });
    if (error?.code === 'email_not_confirmed') {
      // Supabase يتحقق من كلمة المرور قبل هذا الخطأ، فلا يكشف وجود حساب لمن لا يعرفها
      throw new HttpError(403, 'email_not_confirmed');
    }
    if (error || !data?.session) {
      await audit(req, null, 'auth.login_failed');
      throw new HttpError(401, 'invalid_credentials'); // نفس الرد لكل الأسباب كي لا نكشف وجود الحساب
    }
    await audit(req, { user: data.user }, 'auth.login');
    const s = data.session;
    send(res, 200, {
      access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at,
      user: { id: data.user.id, email: data.user.email },
    });
  },
}, { auth: false });
})();

const refresh = (() => {
return route({
  POST: async (req, res) => {
    const { refresh_token } = req.body || {};
    if (typeof refresh_token !== 'string' || !refresh_token || refresh_token.length > 500) throw new HttpError(400, 'invalid_request');
    const { data, error } = await getAnon().auth.refreshSession({ refresh_token });
    if (error || !data?.session) throw new HttpError(401, 'invalid_refresh_token');
    const s = data.session;
    send(res, 200, { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at, user: { id: data.user.id, email: data.user.email } });
  },
}, { auth: false });
})();

const logout = (() => {
return route({
  POST: async (req, res, ctx) => {
    await audit(req, ctx, 'auth.logout');
    try { await getAdmin().auth.admin.signOut(ctx.token, 'local'); } catch { /* الرمز قد يكون منتهياً أصلاً */ }
    send(res, 200, { ok: true });
  },
});
})();

const signup = (() => {
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD = 10;

const sameSecret = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * تسجيل ذاتي. إن ضُبط SIGNUP_CODE صار التسجيل لمن يملك الرمز فقط (لتوزيع التطبيق على أطباء بعينهم).
 * الرد دائماً { ok: true } عند القبول، سواء كان البريد موجوداً أم لا، كي لا نكشف الحسابات القائمة.
 */
return route({
  POST: async (req, res) => {
    const { email, password, invite_code } = req.body || {};
    if (typeof email !== 'string' || !EMAIL.test(email.trim()) || email.length > 254) throw new HttpError(400, 'invalid_email');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 200) throw new HttpError(400, 'weak_password');

    const code = process.env.SIGNUP_CODE;
    if (code && !(typeof invite_code === 'string' && sameSecret(invite_code.trim(), code))) {
      await audit(req, null, 'auth.signup_rejected');
      throw new HttpError(403, 'invalid_invite');
    }

    const { error } = await getAnon().auth.signUp({ email: email.trim(), password });
    if (error) {
      if (error.status === 429 || /rate/i.test(error.code || '')) throw new HttpError(429, 'rate_limited');
      if (error.code === 'weak_password') throw new HttpError(400, 'weak_password');
      console.error('signup_failed', error.code, error.message);
      throw new HttpError(400, 'signup_failed');
    }
    await audit(req, null, 'auth.signup');
    send(res, 200, { ok: true });
  },
}, { auth: false });
})();

const forgot = (() => {
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** يرسل رابط الاستعادة. الرد واحد سواء وُجد الحساب أم لا (لا نكشف من هو مسجَّل). */
return route({
  POST: async (req, res) => {
    const { email } = req.body || {};
    if (typeof email !== 'string' || !EMAIL.test(email.trim()) || email.length > 254) throw new HttpError(400, 'invalid_email');
    const { error } = await getAnon().auth.resetPasswordForEmail(email.trim());
    if (error) {
      if (error.status === 429 || /rate/i.test(error.code || '')) throw new HttpError(429, 'rate_limited');
      // فشل الإرسال (SMTP غير مضبوط أو عنوان غير مصرَّح به...) يجب أن يظهر للمستخدم؛
      // Supabase يردّ بنجاح للبريد غير المسجَّل أصلاً، فهذا لا يكشف وجود الحسابات.
      console.error('forgot_failed', error.code, error.message);
      throw new HttpError(502, 'email_send_failed');
    }
    await audit(req, null, 'auth.forgot');
    send(res, 200, { ok: true });
  },
}, { auth: false });
})();

const reset = (() => {
  const MIN_PASSWORD = 10;
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const CODE = /^\d{4,10}$/;

  /** طرق المصادقة داخل الرمز (claim: amr). التوقيع يتحقق منه getUser. */
  function amrMethods(token) {
    try {
      const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
      return (payload.amr || []).map((a) => (typeof a === 'string' ? a : a?.method));
    } catch { return []; }
  }

  /**
   * تغيير كلمة المرور بأحد مسارين:
   *  1) { email, code, password }: رمز OTP المُرسل بالبريد (المسار الأساسي).
   *  2) { access_token, password }: رمز رابط الاستعادة القديم (نشترط amr من مسار الاستعادة).
   * بعد النجاح تُنهى كل الجلسات القائمة.
   */
  return route({
    POST: async (req, res) => {
      const { access_token: token, email, code, password } = req.body || {};
      if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 200) throw new HttpError(400, 'weak_password');
      const admin = getAdmin();
      let user, sessionToken;

      if (typeof code === 'string') {
        const cleaned = code.replace(/\s/g, '');
        if (typeof email !== 'string' || !EMAIL.test(email.trim()) || email.length > 254) throw new HttpError(400, 'invalid_email');
        if (!CODE.test(cleaned)) throw new HttpError(400, 'invalid_code');
        const { data, error } = await getAnon().auth.verifyOtp({ email: email.trim(), token: cleaned, type: 'recovery' });
        if (error || !data?.user || !data?.session) {
          if (error?.status === 429 || /rate/i.test(error?.code || '')) throw new HttpError(429, 'rate_limited');
          await audit(req, null, 'auth.reset_failed');
          throw new HttpError(400, 'invalid_code');
        }
        user = data.user; sessionToken = data.session.access_token;
      } else {
        if (typeof token !== 'string' || !token || token.length > 4000) throw new HttpError(401, 'invalid_recovery');
        if (!amrMethods(token).some((m) => m === 'recovery' || m === 'otp')) throw new HttpError(401, 'invalid_recovery');
        const { data, error } = await admin.auth.getUser(token);
        if (error || !data?.user) throw new HttpError(401, 'invalid_recovery');
        user = data.user; sessionToken = token;
      }

      const { error: upErr } = await admin.auth.admin.updateUserById(user.id, { password });
      if (upErr) {
        if (upErr.code === 'weak_password') throw new HttpError(400, 'weak_password');
        if (upErr.code === 'same_password') throw new HttpError(400, 'same_password');
        throw upErr;
      }
      // نُنهي كل الجلسات القائمة: إن كان الحساب مخترقاً فلا تبقى جلسة المخترق حيّة بعد التغيير
      try { await admin.auth.admin.signOut(sessionToken, 'global'); } catch { /* الرمز استُهلك أصلاً */ }
      await audit(req, { user }, 'auth.password_reset');
      send(res, 200, { ok: true });
    },
  }, { auth: false });
})();

const deleteAccount = (() => {
/**
 * حذف الحساب نهائياً. يتطلب إعادة إدخال كلمة المرور (جلسة مسروقة لا تكفي).
 * الترتيب: ملفات PDF من التخزين ثم مستخدم Auth؛ حذف المستخدم يُسقط بالتسلسل (ON DELETE CASCADE)
 * المرضى والقياسات والتقارير. إن فشلت خطوة نتوقف دون حذف المستخدم فتُعاد المحاولة بأمان.
 * سجل التدقيق يبقى (معرّف UUID فقط، بلا بيانات شخصية) للمساءلة.
 */
return route({
  POST: async (req, res, ctx) => {
    const { password, confirm } = req.body || {};
    if (confirm !== true) throw new HttpError(400, 'confirmation_required');
    if (typeof password !== 'string' || !password || password.length > 200) throw new HttpError(400, 'password_required');

    // 403 لا 401: كي لا تحاول الواجهة تجديد الجلسة وتكرّر محاولة كلمة المرور
    const { error: authErr } = await getAnon().auth.signInWithPassword({ email: ctx.user.email, password });
    if (authErr) {
      await audit(req, ctx, 'account.delete_denied');
      throw new HttpError(403, 'invalid_password');
    }

    const admin = getAdmin();
    const uid = ctx.user.id;
    // لكل خطوة رمز خطأ خاص كي نعرف أين فشل الحذف؛ التفاصيل الكاملة في سجلات Vercel
    const step = async (name, fn) => {
      try { return await fn(); } catch (e) {
        console.error('delete_account', name, e?.code, e?.message);
        throw new HttpError(500, e?.code ? `${name}:${e.code}` : name); // رمز Postgres (مثل 42703 = عمود ناقص) غير حساس
      }
    };
    const paths = await step('reports_lookup_failed', async () => {
      const { data, error } = await admin.from('reports').select('storage_path').eq('owner_id', uid);
      if (error) throw error;
      return data.map((r) => r.storage_path);
    });
    await step('storage_cleanup_failed', async () => {
      for (let i = 0; i < paths.length; i += 100) {
        const { error } = await admin.storage.from(REPORTS_BUCKET).remove(paths.slice(i, i + 100));
        if (error) throw error;
      }
    });
    // حذف صريح بالترتيب: لا نعتمد على CASCADE وحده
    await step('data_cleanup_failed', async () => {
      for (const table of ['reports', 'measurements', 'patients']) {
        const { error } = await admin.from(table).delete().eq('owner_id', uid);
        if (error) throw error;
      }
    });
    await audit(req, ctx, 'account.delete', 'user', uid, { reports_removed: paths.length });
    await step('user_delete_failed', async () => {
      const { error } = await admin.auth.admin.deleteUser(uid);
      if (error) throw error;
    });
    send(res, 200, { deleted: true });
  },
});
})();

const verify = (() => {
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const CODE = /^\d{4,10}$/;
  /** تأكيد التسجيل برمز OTP المُرسل بالبريد. النجاح يُرجع جلسة (دخول مباشر) بنفس شكل login. */
  return route({
    POST: async (req, res) => {
      const { email, code } = req.body || {};
      if (typeof email !== 'string' || !EMAIL.test(email.trim()) || email.length > 254) throw new HttpError(400, 'invalid_email');
      const cleaned = typeof code === 'string' ? code.replace(/\s/g, '') : '';
      if (!CODE.test(cleaned)) throw new HttpError(400, 'invalid_code');
      // 'email' هو النوع الحالي لتأكيد التسجيل؛ 'signup' للإصدارات الأقدم
      for (const type of ['email', 'signup']) {
        const { data, error } = await getAnon().auth.verifyOtp({ email: email.trim(), token: cleaned, type });
        if (!error && data?.session && data?.user) {
          await audit(req, { user: data.user }, 'auth.verify');
          const s = data.session;
          return send(res, 200, { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at, user: { id: data.user.id, email: data.user.email } });
        }
        if (error?.status === 429 || /rate/i.test(error?.code || '')) throw new HttpError(429, 'rate_limited');
      }
      await audit(req, null, 'auth.verify_failed');
      throw new HttpError(400, 'invalid_code'); // نفس الرد لكل الأسباب (خطأ/منتهٍ/غير موجود)
    },
  }, { auth: false });
})();

const resend = (() => {
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  /** يعيد إرسال رسالة تأكيد التسجيل. الرد واحد سواء وُجد الحساب أم لا. */
  return route({
    POST: async (req, res) => {
      const { email } = req.body || {};
      if (typeof email !== 'string' || !EMAIL.test(email.trim()) || email.length > 254) throw new HttpError(400, 'invalid_email');
      const { error } = await getAnon().auth.resend({ type: 'signup', email: email.trim() });
      if (error) {
        if (error.status === 429 || /rate/i.test(error.code || '')) throw new HttpError(429, 'rate_limited');
        console.error('resend_failed', error.code, error.message);
        throw new HttpError(502, 'email_send_failed');
      }
      await audit(req, null, 'auth.resend');
      send(res, 200, { ok: true });
    },
  }, { auth: false });
})();

/** إعدادات عامة يحتاجها نموذج التسجيل قبل الإرسال (هل رمز الدعوة مطلوب؟). لا أسرار فيها. */
const config = route({
  GET: async (req, res) => send(res, 200, { invite_required: !!process.env.SIGNUP_CODE }),
}, { auth: false });

export const handlers = { login, refresh, logout, signup, verify, forgot, reset, resend, config, 'delete-account': deleteAccount };
