import { route, send, getAdmin, audit, HttpError, UUID, REPORTS_BUCKET } from './_lib/supabase.js';
import { validatePatient } from '../lib/validation.js';

export default route({
  GET: async (req, res, { db }) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 200);
    let q = db.from('patients').select('*').order('created_at', { ascending: false }).limit(limit);
    if (req.query.q) {
      const term = String(req.query.q).replace(/[%,()*\\_]/g, '').slice(0, 60); // نزيل محارف عوامل التصفية
      if (term) q = q.ilike('name', `%${term}%`);
    }
    const { data, error } = await q;
    if (error) throw error;
    send(res, 200, { data });
  },

  POST: async (req, res, ctx) => {
    const body = req.body || {};
    const row = { ...validatePatient(body), owner_id: ctx.user.id };
    const client_id = body.client_id ? String(body.client_id).slice(0, 64) : null;
    const q = client_id
      ? ctx.db.from('patients').upsert({ ...row, client_id }, { onConflict: 'owner_id,client_id' })
      : ctx.db.from('patients').insert(row);
    const { data, error } = await q.select().single();
    if (error) throw error;
    await audit(req, ctx, 'patient.save', 'patient', data.id);
    send(res, client_id ? 200 : 201, { data });
  },

  // حق الحذف: يمسح التقارير من التخزين أولاً ثم السجل (القياسات تُحذف بالتسلسل)
  DELETE: async (req, res, ctx) => {
    const id = req.query.id;
    if (!UUID.test(id || '')) throw new HttpError(400, 'invalid_id');
    const { data: p, error: pErr } = await ctx.db.from('patients').select('id').eq('id', id).maybeSingle();
    if (pErr) throw pErr;
    if (!p) throw new HttpError(404, 'patient_not_found');

    const { data: reps, error: rErr } = await ctx.db.from('reports').select('storage_path').eq('patient_id', id);
    if (rErr) throw rErr;
    if (reps.length) {
      const { error: sErr } = await getAdmin().storage.from(REPORTS_BUCKET).remove(reps.map((r) => r.storage_path));
      if (sErr) throw sErr;
    }
    const { error } = await ctx.db.from('patients').delete().eq('id', id);
    if (error) throw error;
    await audit(req, ctx, 'patient.delete', 'patient', id, { reports_removed: reps.length });
    send(res, 200, { deleted: true });
  },
});
