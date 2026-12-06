import { route, send, getAdmin, REPORTS_BUCKET } from './_lib/supabase.js';

/** فحص تشغيلي: يكشف خللاً في المتغيرات أو في مخطط قاعدة البيانات أو الحاوية بدل رد عام. لا يُرجع أي بيانات. */
export default route({
  GET: async (req, res) => {
    const checks = {
      env_url: !!process.env.SUPABASE_URL,
      env_anon_key: !!process.env.SUPABASE_ANON_KEY,
      env_service_key: !!process.env.SUPABASE_SERVICE_ROLE_KEY,
    };
    if (checks.env_url && checks.env_service_key) {
      const admin = getAdmin();
      const table = async (name, cols) => {
        try { const { error } = await admin.from(name).select(cols, { head: true, count: 'exact' }).limit(1); return !error; } catch { return false; }
      };
      checks.table_patients = await table('patients', 'id, owner_id, client_id');
      checks.table_measurements = await table('measurements', 'id, owner_id, client_id, patient_id');
      checks.table_reports = await table('reports', 'id, owner_id, storage_path');
      checks.table_audit_log = await table('audit_log', 'id');
      try {
        const { data, error } = await admin.storage.getBucket(REPORTS_BUCKET);
        checks.bucket_exists = !error && !!data;
        checks.bucket_private = !!data && data.public === false;
      } catch { checks.bucket_exists = false; checks.bucket_private = false; }
    }
    const ok = Object.values(checks).every(Boolean);
    send(res, ok ? 200 : 503, { status: ok ? 'ok' : 'degraded', checks, time: new Date().toISOString() });
  },
}, { auth: false });
