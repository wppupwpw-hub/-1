import { route, send, getAdmin, audit } from '../_lib/supabase.js';

export default route({
  POST: async (req, res, ctx) => {
    await audit(req, ctx, 'auth.logout');
    try { await getAdmin().auth.admin.signOut(ctx.token, 'local'); } catch { /* الرمز قد يكون منتهياً أصلاً */ }
    send(res, 200, { ok: true });
  },
});
