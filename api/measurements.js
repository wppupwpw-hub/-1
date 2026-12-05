import { route, send, audit, HttpError, UUID } from './_lib/supabase.js';
import { validateVitals, evaluateVitals } from '../lib/validation.js';

export default route({
  GET: async (req, res, { db }) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 200);
    let q = db.from('measurements').select('*').order('measured_at', { ascending: false }).limit(limit);
    if (req.query.patient_id) {
      if (!UUID.test(req.query.patient_id)) throw new HttpError(400, 'invalid_patient_id');
      q = q.eq('patient_id', req.query.patient_id);
    }
    const { data, error } = await q;
    if (error) throw error;
    send(res, 200, { data });
  },

  POST: async (req, res, ctx) => {
    const body = req.body || {};
    if (!UUID.test(body.patient_id || '')) throw new HttpError(400, 'invalid_patient_id');
    const vitals = validateVitals(body);
    const { status, flags } = evaluateVitals(vitals);
    const at = body.measured_at ? new Date(body.measured_at) : new Date();
    if (isNaN(at)) throw new HttpError(400, 'invalid_measured_at');

    const row = { owner_id: ctx.user.id, patient_id: body.patient_id, ...vitals, status, flags, measured_at: at.toISOString() };
    const client_id = body.client_id ? String(body.client_id).slice(0, 64) : null;
    const q = client_id
      ? ctx.db.from('measurements').upsert({ ...row, client_id }, { onConflict: 'owner_id,client_id' })
      : ctx.db.from('measurements').insert(row);
    const { data, error } = await q.select().single();
    if (error) {
      // مريض غير موجود أو يخص مستخدماً آخر: RLS ترفض الإدراج
      if (error.code === '23503' || error.code === '42501') throw new HttpError(404, 'patient_not_found');
      throw error;
    }
    await audit(req, ctx, 'measurement.create', 'measurement', data.id, { status });
    send(res, 201, { data });
  },
});
