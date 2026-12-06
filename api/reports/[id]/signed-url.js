import { route, send, getAdmin, audit, REPORTS_BUCKET, HttpError, UUID } from '../../_lib/supabase.js';

const TTL_SECONDS = 300;

export default route({
  GET: async (req, res, ctx) => {
    const { id } = req.query;
    if (!UUID.test(id || '')) throw new HttpError(400, 'invalid_id');
    // RLS: لا يُرجع السجل إلا لمالكه
    const { data: report, error } = await ctx.db.from('reports').select('storage_path, file_name').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!report) throw new HttpError(404, 'report_not_found');
    const { data, error: sErr } = await getAdmin().storage.from(REPORTS_BUCKET).createSignedUrl(report.storage_path, TTL_SECONDS, { download: report.file_name || true });
    if (sErr) throw sErr;
    await audit(req, ctx, 'report.access', 'report', id);
    send(res, 200, { url: data.signedUrl, expires_in: TTL_SECONDS });
  },
});
