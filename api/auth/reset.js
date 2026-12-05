import { route, send, getAdmin, audit, HttpError } from '../_lib/supabase.js';

const MIN_PASSWORD = 10;

/** طرق المصادقة داخل الرمز (claim: amr). لا نتحقق من التوقيع هنا؛ getUser أدناه يتحقق منه. */
function amrMethods(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return (payload.amr || []).map((a) => (typeof a === 'string' ? a : a?.method));
  } catch { return []; }
}

/**
 * تغيير كلمة المرور برمز الاستعادة القادم من رابط البريد.
 * نشترط أن يكون الرمز صادراً من مسار الاستعادة (amr)، فلا تكفي جلسة دخول عادية مسروقة لتغيير كلمة المرور.
 * ('otp' مقبول أيضاً لأن بعض إصدارات Supabase تُصدر رمز الاستعادة بهذه الطريقة، والتطبيق لا يوفر دخولاً بـ OTP.)
 */
export default route({
  POST: async (req, res) => {
    const { access_token: token, password } = req.body || {};
    if (typeof token !== 'string' || !token || token.length > 4000) throw new HttpError(401, 'invalid_recovery');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 200) throw new HttpError(400, 'weak_password');
    if (!amrMethods(token).some((m) => m === 'recovery' || m === 'otp')) throw new HttpError(401, 'invalid_recovery');

    const admin = getAdmin();
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data?.user) throw new HttpError(401, 'invalid_recovery');

    const { error: upErr } = await admin.auth.admin.updateUserById(data.user.id, { password });
    if (upErr) {
      if (upErr.code === 'weak_password') throw new HttpError(400, 'weak_password');
      if (upErr.code === 'same_password') throw new HttpError(400, 'same_password');
      throw upErr;
    }
    // نُنهي كل الجلسات القائمة: إن كان الحساب مخترقاً فلا تبقى جلسة المخترق حيّة بعد التغيير
    try { await admin.auth.admin.signOut(token, 'global'); } catch { /* الرمز استُهلك أصلاً */ }
    await audit(req, { user: data.user }, 'auth.password_reset');
    send(res, 200, { ok: true });
  },
}, { auth: false });
