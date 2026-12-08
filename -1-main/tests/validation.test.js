import test from 'node:test';
import assert from 'node:assert/strict';
import { validateVitals, validatePatient, evaluateVitals, LABELS } from '../lib/validation.js';
import { evaluateVitals as evalRaw } from '../lib/validation.js';

const ev = (v) => evaluateVitals(validateVitals(v.temp != null && !v.temp_site ? { ...v, temp_site: 'core' } : v)); // الاختبارات القديمة تقصد حرارة الجسم
const codes = (r) => Object.fromEntries(Object.entries(r.flags).map(([k, f]) => [k, f.code]));

test('قيم طبيعية (بما فيها 120/80) تُصنَّف normal', () => {
  const r = ev({ hr: 72, spo2: 98, sys: 120, dia: 80, temp: 36.6, glucose: 92 });
  assert.equal(r.status, 'normal');
});

test('قيم حرجة', () => {
  const r = ev({ hr: 130, spo2: 88, sys: 185, dia: 110, temp: 39.8, glucose: 320 });
  assert.equal(r.status, 'critical');
  assert.deepEqual(codes(r), { hr: 'severe_tachycardia', spo2: 'hypoxemia', bp: 'hypertensive_crisis', temp: 'high_fever', glucose: 'severe_hyperglycemia' });
});

test('تحذيرات متوسطة', () => {
  const r = ev({ hr: 55, spo2: 93, sys: 135, dia: 85, temp: 37.5, glucose: 110 });
  assert.equal(r.status, 'warning');
  assert.deepEqual(codes(r), { hr: 'bradycardia', spo2: 'low_spo2', bp: 'high_normal', temp: 'low_grade_fever', glucose: 'prediabetes_range' });
});

test('حدود فاصلة', () => {
  assert.equal(ev({ hr: 60 }).flags.hr.level, 'normal');
  assert.equal(ev({ hr: 100 }).flags.hr.level, 'normal');
  assert.equal(ev({ hr: 101 }).flags.hr.level, 'warning');
  assert.equal(ev({ spo2: 95 }).flags.spo2.level, 'normal');
  assert.equal(ev({ spo2: 90 }).flags.spo2.level, 'warning');
  assert.equal(ev({ temp: 38 }).flags.temp.code, 'fever');
  assert.equal(ev({ glucose: 99 }).flags.glucose.level, 'normal');
  assert.equal(ev({ glucose: 126 }).flags.glucose.code, 'hyperglycemia');
});

test('كل رمز تقييم له تسمية بالعربية والفرنسية', () => {
  const samples = [{ hr: 30 }, { hr: 130 }, { hr: 50 }, { hr: 110 }, { spo2: 85 }, { spo2: 92 }, { sys: 200, dia: 100 }, { sys: 70, dia: 40 },
    { sys: 165, dia: 95 }, { sys: 145, dia: 85 }, { sys: 132, dia: 80 }, { sys: 85, dia: 55 }, { temp: 34 }, { temp: 35.5 }, { temp: 37.5 }, { temp: 38.5 },
    { temp: 40 }, { glucose: 40 }, { glucose: 60 }, { glucose: 110 }, { glucose: 140 }, { glucose: 350 }];
  for (const s of samples) for (const f of Object.values(ev(s).flags)) {
    assert.ok(LABELS[f.code]?.ar && LABELS[f.code]?.fr, `no label for ${f.code}`);
  }
});

test('قيم مستحيلة أو ناقصة تُرفض', () => {
  assert.throws(() => validateVitals({ hr: 500 }), /invalid_hr/);
  assert.throws(() => validateVitals({ spo2: 101 }), /invalid_spo2/);
  assert.throws(() => validateVitals({ sys: 120 }), /bp_requires/);
  assert.throws(() => validateVitals({ sys: 80, dia: 90 }), /invalid_bp/);
  assert.throws(() => validateVitals({}), /no_vitals/);
  assert.throws(() => validateVitals({ hr: 'abc' }), /invalid_hr/);
  assert.equal(validateVitals({ hr: '72' }).hr, 72);
});

test('التحقق من بيانات المريض', () => {
  assert.deepEqual(validatePatient({ name: ' سارة ', age: '30', gender: 'F', height: '165', weight: '60' }),
    { name: 'سارة', age: 30, gender: 'F', height_cm: 165, weight_kg: 60 });
  assert.equal(validatePatient({ name: 'x', age: '', height: '', weight: '' }).age, null);
  assert.throws(() => validatePatient({ name: '' }), /invalid_name/);
  assert.throws(() => validatePatient({ name: 'a', age: 200 }), /invalid_age/);
  assert.throws(() => validatePatient({ name: 'a', gender: 'X' }), /invalid_gender/);
  assert.throws(() => validatePatient({ name: 'a'.repeat(121) }), /invalid_name/);
});

test('حرارة الجلد (الافتراضي) لا تُصنَّف ولا تؤثر على الحالة العامة', () => {
  // 33.8°C طبيعية للجلد، لكنها كانت ستُصنَّف "انخفاض حرارة حرج" لو عوملت كحرارة جسم
  const v = validateVitals({ hr: 72, temp: 33.8 });
  assert.equal(v.temp_site, 'skin');
  const r = evaluateVitals(v);
  assert.equal(r.flags.temp, undefined);
  assert.equal(r.status, 'normal');
  assert.equal(evaluateVitals(validateVitals({ temp: 29.9 + 0.2, temp_site: 'skin' })).status, 'normal'); // لا حرج حتى لقيمة منخفضة
});

test('حرارة الجسم (core) تُصنَّف: ميزان يدوي أو جهاز معايَر', () => {
  assert.equal(evaluateVitals(validateVitals({ temp: 38.4, temp_site: 'core' })).flags.temp.code, 'fever');
  assert.equal(evaluateVitals(validateVitals({ temp: 33.8, temp_site: 'core' })).flags.temp.code, 'hypothermia');
  assert.throws(() => validateVitals({ temp: 37, temp_site: 'oral' }), /invalid_temp_site/);
  assert.equal(validateVitals({ hr: 70 }).temp_site, null); // بلا حرارة بلا موضع
});

test('مصدر القيم: اليدوي فقط يُحفظ، ومفاتيح/قيم غريبة تُرفض', () => {
  assert.deepEqual(validateVitals({ glucose: 95, sources: { glucose: 'manual' } }).sources, { glucose: 'manual' });
  assert.deepEqual(validateVitals({ hr: 70, sources: { glucose: 'manual' } }).sources, {}); // قيمة غير موجودة
  assert.deepEqual(validateVitals({ hr: 70, sources: { hr: 'device' } }).sources, {});
  assert.deepEqual(validateVitals({ sys: 120, dia: 80, sources: { bp: 'manual' } }).sources, { bp: 'manual' });
  for (const bad of [{ glucose: 'typed' }, { x: 'manual' }, 'manual', ['glucose']]) assert.throws(() => validateVitals({ glucose: 90, sources: bad }), /invalid_sources/);
});
