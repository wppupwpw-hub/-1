import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVitalsFrame, parseEcgFrame, FLAG } from '../lib/ble-parsers.js';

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
  assert.deepEqual(f, { hr: 72, spo2: 98, sys: 121, dia: 79, temp: 36.6, glucose: 92, quality: 85, seq: 513 });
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
