import { timingSafeEqual } from 'node:crypto';
import { route, send, getAnon, audit, HttpError } from '../_lib/supabase.js';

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
export default route({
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
