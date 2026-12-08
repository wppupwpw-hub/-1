import { randomUUID } from 'node:crypto';
import { route, send, getAdmin, audit, HttpError, UUID } from './_lib/supabase.js';
import { newDeviceKey, hashKey } from './_lib/device-keys.js';

const MAX_ACTIVE = 10;

/**
 * تسجيل أجهزة 4G (ESP32-S3) التي ترفع قياساتها مباشرة. الجدول لا سياسات له (key_hash)،
 * فنستعمل service_role مع تقييد صريح بمالك الحساب في كل استعلام.
 */
export default route({
  GET: async (req, res, ctx) => {
    const { data, error } = await getAdmin().from('devices')
      .select('id, name, created_at, last_seen_at, revoked_at')
      .eq('owner_id', ctx.user.id).order('created_at', { ascending: false });
    if (error) throw error;
    send(res, 200, { data });
  },

  POST: async (req, res, ctx) => {
    const name = String(req.body?.name ?? '').replace(/[\u0000-\u001f]/g, '').trim();
    if (!name || name.length > 60) throw new HttpError(400, 'invalid_name');
    const admin = getAdmin();
    const { count, error: cErr } = await admin.from('devices').select('id', { count: 'exact', head: true })
      .eq('owner_id', ctx.user.id).is('revoked_at', null);
    if (cErr) throw cErr;
    if (count >= MAX_ACTIVE) throw new HttpError(409, 'too_many_devices');

    const id = randomUUID(), key = newDeviceKey();
    const { error } = await admin.from('devices').insert({ id, owner_id: ctx.user.id, name, key_hash: hashKey(key) });
    if (error) throw error;
    await audit(req, ctx, 'device.create', 'device', id);
    // المفتاح يُعرض هنا مرة واحدة فقط؛ لا يمكن استرجاعه لاحقاً (أنشئ جهازاً جديداً إن ضاع)
    send(res, 201, { data: { id, name, token: `${id}.${key}` } });
  },

  // إلغاء الجهاز: يتوقف قبول مفتاحه فوراً، وتبقى قياساته محفوظة بنسبتها إليه
  DELETE: async (req, res, ctx) => {
    const id = req.query.id;
    if (!UUID.test(id || '')) throw new HttpError(400, 'invalid_id');
    const { data, error } = await getAdmin().from('devices')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', id).eq('owner_id', ctx.user.id).is('revoked_at', null).select('id');
    if (error) throw error;
    if (!data?.length) throw new HttpError(404, 'device_not_found');
    await audit(req, ctx, 'device.revoke', 'device', id);
    send(res, 200, { revoked: true });
  },
});
