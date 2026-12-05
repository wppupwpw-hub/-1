import { route, send, getAnon, audit, HttpError } from '../_lib/supabase.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** يرسل رابط الاستعادة. الرد واحد سواء وُجد الحساب أم لا (لا نكشف من هو مسجَّل). */
export default route({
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
