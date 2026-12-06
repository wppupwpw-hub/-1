// بروتوكول BLE بين ESP32-S3 والواجهة. التفاصيل الكاملة في docs/BLE-PROTOCOL.md
// كل الحقول little-endian. تغيير الإطارات يستوجب رفع رقم النسخة (version).

export const PROFILE = Object.freeze({
  namePrefix: 'ESP32-S3-Cardio',
  service: '7c3a0001-5f1e-4c8b-9a52-3d1f6b0a8e10',
  vitals:  '7c3a0002-5f1e-4c8b-9a52-3d1f6b0a8e10', // notify: إطار القياسات (16 بايت)
  ecg:     '7c3a0003-5f1e-4c8b-9a52-3d1f6b0a8e10', // notify: عينات ECG
  control: '7c3a0004-5f1e-4c8b-9a52-3d1f6b0a8e10', // write: 0x01 بدء، 0x00 إيقاف
  ecgFullScaleUv: 1500,   // العينة بالميكروفولت؛ ±1500µV تملأ الشاشة
  minQuality: 40,         // إطارات أقل جودة تُتجاهل
});

export const FLAG = Object.freeze({ HR: 1, SPO2: 2, BP: 4, TEMP: 8, GLUCOSE: 16 });
const VITALS_VERSION = 1;
const VITALS_LEN = 16;

/**
 * إطار القياسات (16 بايت):
 * 0 u8 version | 1 u8 flags | 2 u16 hr | 4 u8 spo2 | 5 u16 sys | 7 u16 dia
 * 9 u16 temp×100 (°C) | 11 u16 glucose (mg/dL) | 13 u8 quality 0-100 | 14 u16 seq
 * الحقل غير المرفوع علمه في flags يُعاد null (لا نخترع قيماً).
 */
export function parseVitalsFrame(dv) {
  if (!dv || dv.byteLength < VITALS_LEN || dv.getUint8(0) !== VITALS_VERSION) return null;
  const flags = dv.getUint8(1);
  const has = (f) => (flags & f) !== 0;
  return {
    hr:      has(FLAG.HR)      ? dv.getUint16(2, true) : null,
    spo2:    has(FLAG.SPO2)    ? dv.getUint8(4) : null,
    sys:     has(FLAG.BP)      ? dv.getUint16(5, true) : null,
    dia:     has(FLAG.BP)      ? dv.getUint16(7, true) : null,
    temp:    has(FLAG.TEMP)    ? dv.getUint16(9, true) / 100 : null,
    glucose: has(FLAG.GLUCOSE) ? dv.getUint16(11, true) : null,
    quality: dv.getUint8(13),
    seq:     dv.getUint16(14, true),
  };
}

/** إطار ECG: u16 seq | u8 count | count × i16 (µV). الطول يجب أن يطابق count تماماً. */
export function parseEcgFrame(dv) {
  if (!dv || dv.byteLength < 3) return null;
  const count = dv.getUint8(2);
  if (count === 0 || dv.byteLength !== 3 + count * 2) return null;
  const samples = new Array(count);
  for (let i = 0; i < count; i++) samples[i] = dv.getInt16(3 + i * 2, true);
  return { seq: dv.getUint16(0, true), samples };
}
