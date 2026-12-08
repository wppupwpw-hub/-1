import { route, send, getAdmin, audit, HttpError, UUID } from './_lib/supabase.js';
import { parseDeviceToken, keyMatches } from './_lib/device-keys.js';
import { validateVitals, evaluateVitals } from '../lib/validation.js';

const MAX_ITEMS = 50;
const MAX_AGE_MS = 30 * 24 * 3600 * 1000, MAX_FUTURE_MS = 10 * 60 * 1000;

/**
 * استقبال قياسات من جهاز عبر 4G. المصادقة بمفتاح الجهاز (Authorization: Bearer <id>.<key>) لا بحساب طبيب.
 * كل عنصر: { client_id, patient_client_id, measured_at?, hr, spo2, sys, dia, temp, temp_site, glucose }.
 *  - patient_client_id: معرّف المريض الذي أرسله التطبيق للجهاز (أمر SET_PATIENT). المريض يجب أن يكون
 *    مسجَّلاً لدى صاحب الجهاز، وإلا يُرجَع retry:true ليعيد الجهاز المحاولة بعد أن يزامن التطبيق.
 *  - idempotent: client_id فريد لكل جهاز، فإعادة الإرسال لا تكرّر السجل.
 *  - القيم القادمة من الجهاز لا تُعلَّم يدوية أبداً، وحرارة الجلد لا تُصنَّف (انظر lib/validation.js).
 */
export default route({
  POST: async (req, res) => {
    const tok = parseDeviceToken(req.headers.authorization);
    if (!tok) throw new HttpError(401, 'unauthorized');
    const admin = getAdmin();
    const { data: device, error: dErr } = await admin.from('devices').select('id, owner_id, key_hash, revoked_at').eq('id', tok.id).maybeSingle();
    if (dErr) throw dErr;
    // رد واحد لكل أسباب الفشل (مجهول/ملغى/مفتاح خاطئ)
    if (!device || device.revoked_at || !keyMatches(tok.key, device.key_hash)) throw new HttpError(401, 'unauthorized');

    const items = req.body?.items;
    if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'items_required');
    if (items.length > MAX_ITEMS) throw new HttpError(413, 'too_many_items');

    const now = Date.now();
    const results = [];
    for (const item of items) {
      const client_id = String(item?.client_id ?? '').slice(0, 64);
      try {
        if (!client_id) throw new HttpError(400, 'client_id_required');
        const patientRef = String(item.patient_client_id ?? '').slice(0, 64);
        if (!patientRef) throw new HttpError(400, 'patient_client_id_required');
        const vitals = validateVitals({ hr: item.hr, spo2: item.spo2, sys: item.sys, dia: item.dia, temp: item.temp, temp_site: item.temp_site, glucose: item.glucose });
        const at = item.measured_at ? new Date(item.measured_at) : new Date(now);
        if (isNaN(at) || at.getTime() < now - MAX_AGE_MS || at.getTime() > now + MAX_FUTURE_MS) throw new HttpError(400, 'invalid_measured_at');

        const { data: patient, error: pErr } = await admin.from('patients').select('id')
          .eq('owner_id', device.owner_id).eq('client_id', patientRef).maybeSingle(); // التقييد بمالك الجهاز إلزامي: لا نصل لمرضى غيره
        if (pErr) throw pErr;
        if (!patient) { results.push({ client_id, ok: false, retry: true, error: 'patient_unknown' }); continue; }

        const { status, flags } = evaluateVitals(vitals);
        const { data: m, error: mErr } = await admin.from('measurements').upsert({
          owner_id: device.owner_id, patient_id: patient.id, client_id: `dev:${device.id}:${client_id}`,
          ...vitals, status, flags, measured_at: at.toISOString(), source: 'device_4g', device_id: device.id,
        }, { onConflict: 'owner_id,client_id' }).select('id').single();
        if (mErr) throw mErr;
        results.push({ client_id, ok: true, measurement_id: m.id, status });
      } catch (err) {
        if (!err.status) console.error('ingest_item_failed', err.code, err.message);
        results.push({ client_id, ok: false, retry: !err.status, error: err.status ? err.message : 'server_error' });
      }
    }
    await admin.from('devices').update({ last_seen_at: new Date(now).toISOString() }).eq('id', device.id);
    await audit(req, { user: { id: device.owner_id } }, 'device.ingest', 'device', device.id, { items: items.length, failed: results.filter((r) => !r.ok).length });
    send(res, 200, { results });
  },
}, { auth: false });
