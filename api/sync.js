import { route, send, audit, HttpError } from './_lib/supabase.js';
import { validatePatient, validateVitals, evaluateVitals } from '../lib/validation.js';

const MAX_ITEMS = 100;

/**
 * مزامنة Offline-First. كل عنصر: { client_id, patient:{client_id,...}, measurement? }.
 * idempotent: التكرار لا يُنشئ سجلاً جديداً (فريد على owner_id + client_id).
 * كل عنصر مستقل؛ الأخطاء 4xx نهائية (retry:false) وغيرها مؤقتة (retry:true).
 */
export default route({
  POST: async (req, res, ctx) => {
    const items = req.body?.items;
    if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'items_required');
    if (items.length > MAX_ITEMS) throw new HttpError(413, 'too_many_items');

    const results = [];
    for (const item of items) {
      const client_id = String(item?.client_id ?? '').slice(0, 64);
      try {
        if (!client_id) throw new HttpError(400, 'client_id_required');
        const p = item.patient || {};
        const pClient = String(p.client_id ?? '').slice(0, 64);
        if (!pClient) throw new HttpError(400, 'patient_client_id_required');

        const { data: patient, error: pErr } = await ctx.db.from('patients')
          .upsert({ ...validatePatient(p), client_id: pClient, owner_id: ctx.user.id }, { onConflict: 'owner_id,client_id' })
          .select('id').single();
        if (pErr) throw pErr;

        if (!item.measurement) { results.push({ client_id, ok: true, patient_id: patient.id }); continue; }

        const vitals = validateVitals(item.measurement);
        const { status, flags } = evaluateVitals(vitals);
        const at = item.measurement.measured_at ? new Date(item.measurement.measured_at) : new Date();
        if (isNaN(at)) throw new HttpError(400, 'invalid_measured_at');
        const { data: m, error: mErr } = await ctx.db.from('measurements')
          .upsert({ client_id, owner_id: ctx.user.id, patient_id: patient.id, ...vitals, status, flags, measured_at: at.toISOString() }, { onConflict: 'owner_id,client_id' })
          .select('id, status').single();
        if (mErr) throw mErr;
        results.push({ client_id, ok: true, patient_id: patient.id, measurement_id: m.id, status: m.status });
      } catch (err) {
        if (!err.status) console.error(err);
        results.push({ client_id, ok: false, retry: !err.status, error: err.status ? err.message : 'server_error' });
      }
    }
    await audit(req, ctx, 'sync', null, null, { items: items.length, failed: results.filter((r) => !r.ok).length });
    send(res, 200, { results });
  },
});
