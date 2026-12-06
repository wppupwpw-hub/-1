import { route, send, getAdmin } from './_lib/supabase.js';

export default route({
  GET: async (req, res) => {
    let ok = true;
    try {
      const { error } = await getAdmin().from('patients').select('id', { head: true, count: 'exact' }).limit(1);
      ok = !error;
    } catch { ok = false; }
    send(res, ok ? 200 : 503, { status: ok ? 'ok' : 'degraded', time: new Date().toISOString() });
  },
}, { auth: false });
