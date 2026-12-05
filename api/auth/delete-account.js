import { route, send, getAdmin, getAnon, audit, REPORTS_BUCKET, HttpError } from '../_lib/supabase.js';

/**
 * حذف الحساب نهائياً. يتطلب إعادة إدخال كلمة المرور (جلسة مسروقة لا تكفي).
 * الترتيب: ملفات PDF من التخزين ثم مستخدم Auth؛ حذف المستخدم يُسقط بالتسلسل (ON DELETE CASCADE)
 * المرضى والقياسات والتقارير. إن فشلت خطوة نتوقف دون حذف المستخدم فتُعاد المحاولة بأمان.
 * سجل التدقيق يبقى (معرّف UUID فقط، بلا بيانات شخصية) للمساءلة.
 */
export default route({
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
    const { data: reports, error } = await admin.from('reports').select('storage_path').eq('owner_id', ctx.user.id);
    if (error) throw error;
    const paths = reports.map((r) => r.storage_path);
    for (let i = 0; i < paths.length; i += 100) {
      const { error: rmErr } = await admin.storage.from(REPORTS_BUCKET).remove(paths.slice(i, i + 100));
      if (rmErr) throw rmErr;
    }

    await audit(req, ctx, 'account.delete', 'user', ctx.user.id, { reports_removed: paths.length });
    const { error: delErr } = await admin.auth.admin.deleteUser(ctx.user.id);
    if (delErr) throw delErr;
    send(res, 200, { deleted: true });
  },
});
