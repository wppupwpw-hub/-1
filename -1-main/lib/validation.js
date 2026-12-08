// وحدة مشتركة بين الخادم (api/) والواجهة (lib/station.js) كي لا تختلف العتبات بينهما.
// ملاحظة: التصنيف فرز أولي وليس تشخيصاً؛ يجب اعتماد العتبات من طبيب مختص.

export class ValidationError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

export function validatePatient(p = {}) {
  const name = String(p.name ?? '').trim();
  if (!name || name.length > 120) throw new ValidationError('invalid_name');
  const out = {
    name,
    age: num(p.age),
    gender: p.gender ?? null,
    height_cm: num(p.height ?? p.height_cm),
    weight_kg: num(p.weight ?? p.weight_kg),
  };
  const inRange = (v, a, b) => v === null || (Number.isFinite(v) && v >= a && v <= b);
  if (!inRange(out.age, 0, 120)) throw new ValidationError('invalid_age');
  if (out.gender !== null && !['M', 'F'].includes(out.gender)) throw new ValidationError('invalid_gender');
  if (!inRange(out.height_cm, 30, 250)) throw new ValidationError('invalid_height');
  if (!inRange(out.weight_kg, 2, 400)) throw new ValidationError('invalid_weight');
  return out;
}

const SOURCE_KEYS = ['hr', 'spo2', 'bp', 'temp', 'glucose'];
export const LIMITS = { hr: [20, 300], spo2: [50, 100], sys: [50, 300], dia: [30, 200], temp: [30, 45], glucose: [10, 800] };

/** قيم مستحيلة فيزيولوجياً تُرفض (خلل حساس/إدخال)؛ القيم الخطرة الممكنة تُقبل وتُصنَّف. */
export function validateVitals(m = {}) {
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    const v = num(m[k]);
    if (v === null) { out[k] = null; continue; }
    if (!Number.isFinite(v) || v < lo || v > hi) throw new ValidationError(`invalid_${k}`);
    out[k] = v;
  }
  if (Object.values(out).every((v) => v === null)) throw new ValidationError('no_vitals');
  if ((out.sys === null) !== (out.dia === null)) throw new ValidationError('bp_requires_sys_and_dia');
  if (out.sys !== null && out.sys <= out.dia) throw new ValidationError('invalid_bp');

  // موضع قياس الحرارة: حرارة الجلد (الثرمستور) أبرد من حرارة الجسم بعدة درجات فلا تُصنَّف بعتبات الحمّى.
  // الافتراضي المتحفّظ 'skin'؛ 'core' فقط لقراءة ميزان حرارة طبي (يدوية) أو لقيمة معايَرة من الجهاز.
  if (out.temp !== null) {
    const site = m.temp_site ?? 'skin';
    if (!['skin', 'core'].includes(site)) throw new ValidationError('invalid_temp_site');
    out.temp_site = site;
  } else out.temp_site = null;

  // مصدر القيم: نحفظ فقط ما أُدخل يدوياً (غيابه يعني الجهاز)
  const src = m.sources ?? {};
  if (typeof src !== 'object' || src === null || Array.isArray(src)) throw new ValidationError('invalid_sources');
  const sources = {};
  for (const [k, v] of Object.entries(src)) {
    if (!SOURCE_KEYS.includes(k) || !['manual', 'device'].includes(v)) throw new ValidationError('invalid_sources');
    const present = k === 'bp' ? out.sys !== null : out[k] !== null;
    if (v === 'manual' && present) sources[k] = 'manual';
  }
  out.sources = sources;
  return out;
}

const RANK = { normal: 0, warning: 1, critical: 2 };

/** الضغط وفق ESC/ESH 2018؛ الحرارة تُصنَّف فقط عند temp_site='core'؛ السكر يُفترض صائماً (القياس بعد الأكل قد يتجاوز 100 دون دلالة مرضية). */
export function evaluateVitals(v) {
  const flags = {};
  const set = (k, level, code) => { flags[k] = { level, code }; };

  if (v.hr != null) {
    if (v.hr < 40) set('hr', 'critical', 'severe_bradycardia');
    else if (v.hr > 120) set('hr', 'critical', 'severe_tachycardia');
    else if (v.hr < 60) set('hr', 'warning', 'bradycardia');
    else if (v.hr > 100) set('hr', 'warning', 'tachycardia');
    else set('hr', 'normal', 'normal');
  }
  if (v.spo2 != null) {
    if (v.spo2 < 90) set('spo2', 'critical', 'hypoxemia');
    else if (v.spo2 < 95) set('spo2', 'warning', 'low_spo2');
    else set('spo2', 'normal', 'normal');
  }
  if (v.sys != null && v.dia != null) {
    if (v.sys >= 180 || v.dia >= 120) set('bp', 'critical', 'hypertensive_crisis');
    else if (v.sys < 80 || v.dia < 50) set('bp', 'critical', 'severe_hypotension');
    else if (v.sys >= 160 || v.dia >= 100) set('bp', 'warning', 'hypertension_grade2');
    else if (v.sys >= 140 || v.dia >= 90) set('bp', 'warning', 'hypertension_grade1');
    else if (v.sys >= 130 || v.dia >= 85) set('bp', 'warning', 'high_normal');
    else if (v.sys < 90 || v.dia < 60) set('bp', 'warning', 'hypotension');
    else set('bp', 'normal', 'normal');
  }
  // حرارة الجلد لا تدخل التصنيف ولا الحالة العامة (انظر validateVitals)
  if (v.temp != null && v.temp_site === 'core') {
    if (v.temp < 35) set('temp', 'critical', 'hypothermia');
    else if (v.temp > 39.5) set('temp', 'critical', 'high_fever');
    else if (v.temp < 36.1) set('temp', 'warning', 'low_temp');
    else if (v.temp >= 38) set('temp', 'warning', 'fever');
    else if (v.temp > 37.2) set('temp', 'warning', 'low_grade_fever');
    else set('temp', 'normal', 'normal');
  }
  if (v.glucose != null) {
    if (v.glucose < 54) set('glucose', 'critical', 'severe_hypoglycemia');
    else if (v.glucose >= 300) set('glucose', 'critical', 'severe_hyperglycemia');
    else if (v.glucose < 70) set('glucose', 'warning', 'hypoglycemia');
    else if (v.glucose >= 126) set('glucose', 'warning', 'hyperglycemia');
    else if (v.glucose >= 100) set('glucose', 'warning', 'prediabetes_range');
    else set('glucose', 'normal', 'normal');
  }

  let status = 'normal';
  for (const f of Object.values(flags)) if (RANK[f.level] > RANK[status]) status = f.level;
  return { status, flags };
}

/** تسميات ثنائية اللغة لرموز التقييم */
export const LABELS = {
  normal: { ar: 'طبيعي', fr: 'Normal' },
  severe_bradycardia: { ar: 'بطء قلب شديد', fr: 'Bradycardie sévère' },
  severe_tachycardia: { ar: 'تسرّع قلب شديد', fr: 'Tachycardie sévère' },
  bradycardia: { ar: 'بطء القلب', fr: 'Bradycardie' },
  tachycardia: { ar: 'تسرّع القلب', fr: 'Tachycardie' },
  hypoxemia: { ar: 'نقص أكسجة الدم', fr: 'Hypoxémie' },
  low_spo2: { ar: 'انخفاض تشبّع الأكسجين', fr: 'SpO₂ basse' },
  hypertensive_crisis: { ar: 'أزمة ارتفاع ضغط', fr: 'Crise hypertensive' },
  severe_hypotension: { ar: 'هبوط ضغط شديد', fr: 'Hypotension sévère' },
  hypertension_grade2: { ar: 'ارتفاع ضغط (درجة 2)', fr: 'HTA grade 2' },
  hypertension_grade1: { ar: 'ارتفاع ضغط (درجة 1)', fr: 'HTA grade 1' },
  high_normal: { ar: 'ضغط طبيعي مرتفع', fr: 'Pression normale haute' },
  hypotension: { ar: 'انخفاض الضغط', fr: 'Hypotension' },
  hypothermia: { ar: 'انخفاض حرارة الجسم', fr: 'Hypothermie' },
  low_temp: { ar: 'حرارة منخفضة', fr: 'Température basse' },
  low_grade_fever: { ar: 'حرارة مرتفعة قليلاً', fr: 'Fébricule' },
  fever: { ar: 'حمّى', fr: 'Fièvre' },
  high_fever: { ar: 'حمّى مرتفعة', fr: 'Fièvre élevée' },
  severe_hypoglycemia: { ar: 'نقص سكر شديد', fr: 'Hypoglycémie sévère' },
  hypoglycemia: { ar: 'نقص السكر', fr: 'Hypoglycémie' },
  prediabetes_range: { ar: 'سكر مرتفع (يُفترض صائماً)', fr: 'Glycémie élevée (à jeun présumé)' },
  hyperglycemia: { ar: 'ارتفاع السكر', fr: 'Hyperglycémie' },
  severe_hyperglycemia: { ar: 'ارتفاع سكر شديد', fr: 'Hyperglycémie sévère' },
};
