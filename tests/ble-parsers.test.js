import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVitalsFrame, parseEcgFrame, parseStatusFrame, setPatientCommand, FLAG, CMD, BP_STATE } from '../lib/ble-parsers.js';

function vitals({ version = 1, flags, hr = 0, spo2 = 0, sys = 0, dia = 0, temp = 0, glucose = 0, quality = 90, seq = 7, len = 16 } = {}) {
  const dv = new DataView(new ArrayBuffer(len));
  dv.setUint8(0, version); dv.setUint8(1, flags);
  dv.setUint16(2, hr, true); dv.setUint8(4, spo2); dv.setUint16(5, sys, true); dv.setUint16(7, dia, true);
  if (len >= 16) { dv.setUint16(9, temp, true); dv.setUint16(11, glucose, true); dv.setUint8(13, quality); dv.setUint16(14, seq, true); }
  return dv;
}

test('إطار قياسات كامل', () => {
  const all = FLAG.HR | FLAG.SPO2 | FLAG.BP | FLAG.TEMP | FLAG.GLUCOSE;
  const f = parseVitalsFrame(vitals({ flags: all, hr: 72, spo2: 98, sys: 121, dia: 79, temp: 3660, glucose: 92, quality: 85, seq: 513 }));
  assert.deepEqual(f, { hr: 72, spo2: 98, sys: 121, dia: 79, temp: 36.6, glucose: 92, tempCore: false, quality: 85, seq: 513 });
});

test('الحقول غير المرفوعة تعود null ولا تُخترع', () => {
  const f = parseVitalsFrame(vitals({ flags: FLAG.HR, hr: 64, spo2: 99, sys: 120, dia: 80 }));
  assert.equal(f.hr, 64);
  assert.equal(f.spo2, null); assert.equal(f.sys, null); assert.equal(f.dia, null); assert.equal(f.temp, null); assert.equal(f.glucose, null);
});

test('إطار قصير أو بنسخة مجهولة يُرفض', () => {
  assert.equal(parseVitalsFrame(vitals({ flags: 1, len: 15 })), null);
  assert.equal(parseVitalsFrame(vitals({ flags: 1, version: 2 })), null);
  assert.equal(parseVitalsFrame(null), null);
});

function ecg(seq, samples, extra = 0) {
  const dv = new DataView(new ArrayBuffer(3 + samples.length * 2 + extra));
  dv.setUint16(0, seq, true); dv.setUint8(2, samples.length);
  samples.forEach((s, i) => dv.setInt16(3 + i * 2, s, true));
  return dv;
}

test('إطار ECG بقيم موجبة وسالبة', () => {
  assert.deepEqual(parseEcgFrame(ecg(300, [0, 1200, -350, -32768, 32767])), { seq: 300, samples: [0, 1200, -350, -32768, 32767] });
});

test('إطار ECG تالف يُرفض', () => {
  assert.equal(parseEcgFrame(ecg(1, [1, 2], 1)), null);   // بايت زائد
  assert.equal(parseEcgFrame(ecg(1, [])), null);           // count = 0
  assert.equal(parseEcgFrame(new DataView(new ArrayBuffer(2))), null);
});

test('علم TEMP_CORE يميّز حرارة الجسم المعايَرة عن حرارة الجلد', () => {
  const skin = parseVitalsFrame(vitals({ flags: FLAG.TEMP, temp: 3380 }));
  const core = parseVitalsFrame(vitals({ flags: FLAG.TEMP | FLAG.TEMP_CORE, temp: 3720 }));
  assert.equal(skin.tempCore, false); assert.equal(core.tempCore, true);
  assert.equal(core.temp, 37.2);
});

function status({ flags = 0, battery = 80, bp = 0, err = 0, seq = 9, version = 1, len = 8 } = {}) {
  const dv = new DataView(new ArrayBuffer(len));
  dv.setUint8(0, version); dv.setUint8(1, flags); dv.setUint8(2, battery); dv.setUint8(3, bp); dv.setUint8(4, err);
  if (len >= 8) dv.setUint16(6, seq, true);
  return dv;
}

test('إطار الحالة: بطارية، شحن، أقطاب، حركة، قفل آمن، حالة الضغط', () => {
  assert.deepEqual(parseStatusFrame(status({ flags: 0b1011, battery: 15, bp: BP_STATE.INFLATING, seq: 300 })),
    { charging: true, leadsOff: true, motion: false, interlock: true, battery: 15, bpState: 1, bpError: 0, seq: 300 });
  assert.equal(parseStatusFrame(status({ battery: 255 })).battery, null); // مجهول
  assert.equal(parseStatusFrame(status({ bp: BP_STATE.ERROR, err: 7 })).bpError, 7);
});

test('إطار الحالة التالف يُرفض', () => {
  assert.equal(parseStatusFrame(status({ len: 7 })), null);
  assert.equal(parseStatusFrame(status({ version: 2 })), null);
  assert.equal(parseStatusFrame(status({ battery: 101 })), null);
  assert.equal(parseStatusFrame(status({ bp: 9 })), null);
  assert.equal(parseStatusFrame(null), null);
});

test('أمر SET_PATIENT: 17 بايت (يتّسع في MTU الافتراضي) بترتيب UUID الصحيح', () => {
  const c = setPatientCommand('00112233-4455-6677-8899-aabbccddeeff');
  assert.equal(c.length, 17);
  assert.equal(c[0], CMD.SET_PATIENT);
  assert.deepEqual([...c.slice(1)], [0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
  assert.equal(setPatientCommand('not-a-uuid'), null);
  assert.equal(setPatientCommand(undefined), null);
});
