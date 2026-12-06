import { readFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { formidable } from 'formidable';
import { route, send, getAdmin, audit, REPORTS_BUCKET, HttpError, UUID } from '../_lib/supabase.js';

export const config = { api: { bodyParser: false } }; // formidable يحلل multipart بنفسه

const MAX_BYTES = 10 * 1024 * 1024;

export default route({
  POST: async (req, res, ctx) => {
    const form = formidable({ maxFileSize: MAX_BYTES, maxFiles: 1, allowEmptyFiles: false });
    let fields, files;
    try {
      [fields, files] = await form.parse(req);
    } catch (e) {
      throw new HttpError(e.httpCode === 413 ? 413 : 400, 'invalid_upload');
    }
    const first = (v) => (Array.isArray(v) ? v[0] : v);
    const file = first(files.file);
    const patient_id = first(fields.patient_id);
    const measurement_id = first(fields.measurement_id) || null;
    try {
      if (!file) throw new HttpError(400, 'file_required');
      if (!UUID.test(patient_id || '')) throw new HttpError(400, 'invalid_patient_id');
      if (measurement_id && !UUID.test(measurement_id)) throw new HttpError(400, 'invalid_measurement_id');

      // ملكية المريض: الاستعلام عبر RLS فلا يظهر إلا مرضى هذا المستخدم
      const { data: patient, error: pErr } = await ctx.db.from('patients').select('id').eq('id', patient_id).maybeSingle();
      if (pErr) throw pErr;
      if (!patient) throw new HttpError(404, 'patient_not_found');

      const buf = await readFile(file.filepath);
      if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(415, 'pdf_only'); // التوقيع الفعلي لا الامتداد

      const admin = getAdmin();
      const storage_path = `${ctx.user.id}/${patient_id}/${randomUUID()}.pdf`;
      const { error: upErr } = await admin.storage.from(REPORTS_BUCKET).upload(storage_path, buf, { contentType: 'application/pdf', upsert: false });
      if (upErr) throw upErr;

      const safeName = String(file.originalFilename || 'report.pdf').replace(/[^\w.\-() ]+/g, '_').slice(0, 120);
      const { data, error } = await ctx.db.from('reports')
        .insert({ owner_id: ctx.user.id, patient_id, measurement_id, storage_path, file_name: safeName, size_bytes: buf.length })
        .select('id, patient_id, measurement_id, file_name, size_bytes, created_at').single();
      if (error) {
        await admin.storage.from(REPORTS_BUCKET).remove([storage_path]); // لا نترك ملفاً يتيماً
        if (error.code === '23503' || error.code === '42501') throw new HttpError(404, 'patient_or_measurement_not_found');
        throw error;
      }
      await audit(req, ctx, 'report.upload', 'report', data.id, { patient_id });
      send(res, 201, { data });
    } finally {
      if (file?.filepath) unlink(file.filepath).catch(() => {});
    }
  },
});
