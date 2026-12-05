import { route, send, getAnon, audit, HttpError } from '../_lib/supabase.js';

// لا تسجيل ذاتي: الحسابات تُنشأ من لوحة Supabase (Authentication → Users) بيد المسؤول.
export default route({
  POST: async (req, res) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password || email.length > 254 || password.length > 200) {
      throw new HttpError(400, 'invalid_credentials_format');
    }
    const { data, error } = await getAnon().auth.signInWithPassword({ email: email.trim(), password });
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
