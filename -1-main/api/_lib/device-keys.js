import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** مفتاح الجهاز: 32 بايت عشوائية. يُعرض لصاحب الحساب مرة واحدة؛ نخزّن SHA-256 له فقط. */
export const newDeviceKey = () => `dk_${randomBytes(32).toString('base64url')}`;
export const hashKey = (key) => createHash('sha256').update(String(key)).digest('hex');

/** الرأس المتوقع: Authorization: Bearer <device-uuid>.<dk_...> */
export function parseDeviceToken(header) {
  const m = /^Bearer ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(dk_[A-Za-z0-9_-]{43})$/i.exec(String(header ?? ''));
  return m ? { id: m[1].toLowerCase(), key: m[2] } : null;
}

/** مقارنة بزمن ثابت. */
export function keyMatches(key, storedHash) {
  const a = Buffer.from(hashKey(key), 'hex');
  const b = Buffer.from(String(storedHash ?? ''), 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
