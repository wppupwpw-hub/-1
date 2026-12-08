// بروتوكول BLE بين ESP32-S3 والواجهة. التفاصيل الكاملة في docs/BLE-PROTOCOL.md
// كل الحقول little-endian. تغيير الإطارات يستوجب رفع رقم النسخة (version).

export const PROFILE = Object.freeze({
  namePrefix: 'ESP32-S3-Cardio',
  service: '7c3a0001-5f1e-4c8b-9a52-3d1f6b0a8e10',
  vitals:  '7c3a0002-5f1e-4c8b-9a52-3d1f6b0a8e10', // notify: إطار القياسات (16 بايت)
  ecg:     '7c3a0003-5f1e-4c8b-9a52-3d1f6b0a8e10', // notify: عينات ECG
  control: '7c3a0004-5f1e-4c8b-9a52-3d1f6b0a8e10', // write: أوامر (CMD أدناه)
  status:  '7c3a0005-5f1e-4c8b-9a52-3d1f6b0a8e10', // notify: حالة الجهاز (8 بايت) - اختيارية للتوافق مع برامج قديمة
  ecgFullScaleUv: 1500,   // العينة بالميكروفولت؛ ±1500µV تملأ الشاشة
  minQuality: 40,         // إطارات أقل جودة تُتجاهل
});

export const FLAG = Object.freeze({ HR: 1, SPO2: 2, BP: 4, TEMP: 8, GLUCOSE: 16, TEMP_CORE: 32 });

/** أوامر خاصية التحكم (بايت أول). SET_PATIENT يتبعه 16 بايت (UUID المريض) ليرفقه الجهاز بما يرسله عبر 4G. */
export const CMD = Object.freeze({ STOP: 0x00, START: 0x01, BP_START: 0x02, BP_CANCEL: 0x03, SET_PATIENT: 0x10 });
export const BP_STATE = Object.freeze({ IDLE: 0, INFLATING: 1, MEASURING: 2, DONE: 3, ERROR: 4 });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** أمر SET_PATIENT (17 بايت: يتّسع في الحمولة الافتراضية 20). null إن لم يكن المعرّف UUID صالحاً. */
export function setPatientCommand(uuid) {
  if (!UUID_RE.test(String(uuid))) return null;
  const out = new Uint8Array(17);
  out[0] = CMD.SET_PATIENT;
  const hex = String(uuid).replace(/-/g, '');
  for (let i = 0; i < 16; i++) out[i + 1] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
const VITALS_VERSION = 1;
const VITALS_LEN = 16;

/**
 * إطار القياسات (16 بايت):
 * 0 u8 version | 1 u8 flags | 2 u16 hr | 4 u8 spo2 | 5 u16 sys | 7 u16 dia
 * 9 u16 temp×100 (°C) | 11 u16 glucose (mg/dL) | 13 u8 quality 0-100 | 14 u16 seq
 * flags bit5 (TEMP_CORE): الحرارة قيمة جسم معايَرة؛ غيابه = حرارة جلد (لا تُصنَّف).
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
    tempCore: has(FLAG.TEMP_CORE),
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

/**
 * إطار الحالة (8 بايت): 0 u8 version(=1) | 1 u8 flags | 2 u8 battery% (255 = مجهول) | 3 u8 bp_state | 4 u8 bp_error | 5 u8 محجوز | 6 u16 seq
 * flags: bit0 يشحن، bit1 أقطاب ECG غير ملامسة، bit2 حركة (IMU)، bit3 القفل الآمن فعّال (الشحن معطّل).
 */
export function parseStatusFrame(dv) {
  if (!dv || dv.byteLength < 8 || dv.getUint8(0) !== 1) return null;
  const flags = dv.getUint8(1), battery = dv.getUint8(2), bpState = dv.getUint8(3);
  if ((battery > 100 && battery !== 255) || bpState > BP_STATE.ERROR) return null;
  return {
    charging: (flags & 1) !== 0, leadsOff: (flags & 2) !== 0, motion: (flags & 4) !== 0, interlock: (flags & 8) !== 0,
    battery: battery === 255 ? null : battery, bpState, bpError: dv.getUint8(4), seq: dv.getUint16(6, true),
  };
}
