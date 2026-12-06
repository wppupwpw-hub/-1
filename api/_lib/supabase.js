import { createClient } from '@supabase/supabase-js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const env = (k) => {
  const v = process.env[k];
  if (!v) throw new Error(`Missing env ${k}`);
  return v;
};

let admin;
/** مفتاح service_role: يتجاوز RLS. يُستعمل فقط للتخزين والتدقيق والتحقق من الرموز. */
export function getAdmin() {
  return (admin ??= createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), opts));
}
export const getAnon = () => createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), opts);
/** عميل بصلاحيات المستخدم: كل استعلام يمرّ عبر RLS فلا يرى إلا بياناته. */
export const getUserDb = (token) =>
  createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    ...opts,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

export const REPORTS_BUCKET = process.env.SUPABASE_REPORTS_BUCKET || 'reports';

export const send = (res, status, body) => res.status(status).json(body);
const ip = (req) => String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim() || null;

function cors(res) {
  const origin = process.env.ALLOWED_ORIGIN;
  if (!origin) return; // نفس النطاق: لا حاجة لـ CORS
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
}

async function authenticate(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!token) throw new HttpError(401, 'unauthorized');
  const { data, error } = await getAdmin().auth.getUser(token);
  if (error || !data?.user) throw new HttpError(401, 'unauthorized');
  return { user: data.user, token, db: getUserDb(token) };
}

/** سجل تدقيق (من فعل ماذا ومتى). فشل التسجيل لا يُسقط الطلب لكنه يُسجَّل في سجلات الخادم. */
export async function audit(req, ctx, action, entity = null, entityId = null, meta = {}) {
  try {
    const { error } = await getAdmin().from('audit_log').insert({
      user_id: ctx?.user?.id ?? null, action, entity, entity_id: entityId ? String(entityId) : null, meta, ip: ip(req),
    });
    if (error) throw error;
  } catch (e) { console.error('audit_failed', action, e.message); }
}

/** يغلّف المعالج: CORS + الطريقة + المصادقة + معالجة الأخطاء. المعالج: (req, res, ctx) */
export function route(methods, { auth = true } = {}) {
  return async (req, res) => {
    cors(res);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(204).end();
    const fn = methods[req.method];
    if (!fn) {
      res.setHeader('Allow', Object.keys(methods).join(', '));
      return send(res, 405, { error: 'method_not_allowed' });
    }
    try {
      const ctx = auth ? await authenticate(req) : null;
      await fn(req, res, ctx);
    } catch (err) {
      if (err.status) return send(res, err.status, { error: err.message });
      console.error(err); // التفاصيل الداخلية لا تُرسل للعميل
      send(res, 500, { error: 'internal_error' });
    }
  };
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
