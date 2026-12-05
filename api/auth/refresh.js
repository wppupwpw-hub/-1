import { route, send, getAnon, HttpError } from '../_lib/supabase.js';

export default route({
  POST: async (req, res) => {
    const { refresh_token } = req.body || {};
    if (typeof refresh_token !== 'string' || !refresh_token || refresh_token.length > 500) throw new HttpError(400, 'invalid_request');
    const { data, error } = await getAnon().auth.refreshSession({ refresh_token });
    if (error || !data?.session) throw new HttpError(401, 'invalid_refresh_token');
    const s = data.session;
    send(res, 200, { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at, user: { id: data.user.id, email: data.user.email } });
  },
}, { auth: false });
