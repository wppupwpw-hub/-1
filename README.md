# محطة الكشف القلبي والأيضي

PWA (عربي/فرنسي) + واجهات Vercel + Supabase. تعمل دون اتصال وتزامن لاحقاً.

## الهيكل
```
index.html, styles.css, sw.js, manifest.webmanifest   الواجهة (PWA)
lib/validation.js     العتبات والتحقق (مشتركة بين الواجهة والخادم)
lib/ble-parsers.js    بروتوكول BLE   (docs/BLE-PROTOCOL.md)
lib/station.js        مصادقة، مزامنة Offline-First، BLE، تقرير، PDF
api/                  health, auth/{signup,login,refresh,logout,forgot,reset}, patients, measurements, sync, reports/*
supabase/schema.sql   الجداول + RLS + سجل التدقيق + حاوية التقارير الخاصة
tests/                32 اختباراً (التحقق، BLE، المسارات، الواجهة على jsdom)
```

## التشغيل
1. Supabase: نفّذ `supabase/schema.sql` في SQL Editor، ثم اضبط Authentication:
   - **URL Configuration**: Site URL = نطاق Vercel (رابط تأكيد البريد يعيد المستخدم إليه).
   - **Sign In / Providers → Email**: أبقِ Confirm email مفعّلاً.
   - **SMTP**: البريد الافتراضي محدود جداً (بضع رسائل في الساعة)؛ اربط مزوّد SMTP قبل التوزيع.
   - قالب رسالة **Reset Password** في Authentication → Emails: اتركه يستعمل `{{ .ConfirmationURL }}` (يعيد المستخدم إلى Site URL).
   - التسجيل ذاتي من التطبيق (`/api/auth/signup`). لحصره بأطباء بعينهم ضع `SIGNUP_CODE` ووزّع الرمز عليهم.
2. انسخ `.env.example` إلى `.env` واملأه (أو ضع المتغيرات في Vercel). مفتاح `service_role` سري ولا يوضع في الواجهة.
3. `npm install` ثم `npx vercel dev` محلياً أو `npx vercel --prod`.
4. بعد تعديل أصناف Tailwind في `index.html` أو `lib/`: `npm run build:css` والتزم بـ `styles.css`.
5. `npm test`. وضع التدريب: افتح `/?demo=1` (بيانات محاكاة لا تُحفظ ولا تُزامَن).

## ما تحميه البنية
- كل بيانات طبيب معزولة بـ RLS (`owner_id = auth.uid()`)؛ الاستعلامات تمرّ بعميل يحمل رمز المستخدم نفسه.
- القياس لا يُربط بمريض غيرك (سياسة `with check`)، والتقارير في حاوية خاصة بروابط مؤقتة (5 دقائق).
- سجل تدقيق لكل دخول/كتابة/وصول لتقرير، وحذف مريض كاملاً (`DELETE /api/patients?id=`).
- عند تبدّل الطبيب على الجهاز تُمسح البيانات المحلية، والخروج يمسحها.
- ترويسات أمان وCSP في `vercel.json`.

## قيود معروفة وقرارات مطلوبة قبل الاستعمال السريري
- **العتبات الطبية** (`lib/validation.js`) فرز أولي؛ يجب أن يعتمدها طبيب. الضغط وفق ESC/ESH 2018، والسكر يُفترض صائماً.
- **البيانات الصحية قانونياً**: قانون 18-07 (حماية المعطيات الشخصية، الجزائر) يستلزم تصريحاً/ترخيصاً من السلطة الوطنية وإعلام المرضى بالموافقة. راجع مختصاً. اختر منطقة Supabase بعناية (البيانات تُخزَّن خارج الجزائر على الأرجح).
- الرموز في `localStorage` (لازم لـ Offline). الحماية: CSP وعدم وجود أي HTML من مصادر خارجية. الجهاز المشترك يتطلب قفل شاشة.
- لا حدّ لمعدل الطلبات على مستوى التطبيق: فعّل Vercel WAF/Rate Limiting وحدود Supabase Auth.
- سجل التدقيق best-effort: فشل كتابته يُسجَّل في logs ولا يوقف الطلب.
- BLE والـ ECG غير مجرَّبين على عتاد حقيقي (اختُبر المحلل فقط)؛ رسم ECG للمعاينة وليس تشخيصياً.
- لا واجهة لاختيار مريض سابق (البحث `GET /api/patients?q=` جاهز في الخادم)؛ المريض الحالي يُحفظ محلياً حتى "مريض جديد".
