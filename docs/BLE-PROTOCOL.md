# بروتوكول BLE بين ESP32-S3 والواجهة (النسخة 1)

الواجهة تتوقع هذا التخطيط. إن كان للـ firmware الحالي تخطيط مختلف فعدّل `lib/ble-parsers.js` (ثابت `PROFILE` والدالتان) واترك الاختبارات تحرسك. الإطارات little-endian. يعمل الاتصال بطريقتين: Web Bluetooth في Chrome/Edge على Android أو الحاسوب (صفحة HTTPS؛ لا يعمل على iOS Safari ولا داخل WebView)، أو عبر التطبيق الأصلي (APK من `docs/ANDROID.md`) الذي يستعمل إضافة بلوتوث أصلية ويعمل بنفس البروتوكول.

| العنصر | UUID | الخاصية |
|---|---|---|
| Service | `7c3a0001-5f1e-4c8b-9a52-3d1f6b0a8e10` | يُعلَن في الإعلان (advertising) أو يكون اسم الجهاز يبدأ بـ `ESP32-S3-Cardio` |
| Vitals | `7c3a0002-…` | Notify |
| ECG | `7c3a0003-…` | Notify |
| Control | `7c3a0004-…` | Write (مع استجابة) |

## Control
بايت واحد: `0x01` بدء الاكتساب، `0x00` إيقافه. لا يُرسل الجهاز إطارات إلا بين الأمرين.

## Vitals: 16 بايت
| الإزاحة | النوع | الحقل |
|---|---|---|
| 0 | u8 | version (=1) |
| 1 | u8 | flags: bit0 HR، bit1 SpO₂، bit2 ضغط، bit3 حرارة، bit4 سكر |
| 2 | u16 | hr (نبضة/د) |
| 4 | u8 | spo2 (%) |
| 5 | u16 | sys (mmHg) |
| 7 | u16 | dia (mmHg) |
| 9 | u16 | الحرارة ×100 (3660 = 36.6°C) |
| 11 | u16 | glucose (mg/dL) |
| 13 | u8 | جودة الإشارة 0–100 (أقل من 40 تُتجاهل الإطارات) |
| 14 | u16 | seq |

الحقل الذي لم يُقَس بعد يُترك علمه صفراً؛ الواجهة تعرض `--` ولا تحفظ قيمة لم يقسها الجهاز.

## ECG
`u16 seq | u8 count | count × i16` والعينات بالميكروفولت بعد الفلترة (±1500µV تملأ الشاشة). طول الإطار يجب أن يطابق `3 + 2×count` بالضبط وإلا يُهمل. **حجم الإطار:** الحمولة الافتراضية في BLE (MTU=23) هي 20 بايت فقط، والإطار 3+2×count بايت، فاجعل count ≤ 8 (19 بايت) ليصل سليماً على أي هاتف دون اعتماد على تفاوض MTU. عند 250 هرتز هذا نحو 31 إطاراً في الثانية. إن رفع الجهاز MTU فيمكن زيادة count.

الواجهة ترسم الإشارة بسرعة تقريبية لا تطابق 25 mm/s المعيارية؛ عرض ECG للمعاينة فقط وليس للتشخيص.

## مثال جهة الجهاز (مخطط غير مُجرَّب على عتاد)
```cpp
#pragma pack(push, 1)
struct VitalsFrame { uint8_t ver=1, flags; uint16_t hr; uint8_t spo2; uint16_t sys, dia, temp100, glucose; uint8_t quality; uint16_t seq; };
#pragma pack(pop)
static_assert(sizeof(VitalsFrame) == 16, "frame must be 16 bytes");
// vitalsChar->setValue((uint8_t*)&frame, sizeof(frame)); vitalsChar->notify();
```
على ESP32 (little-endian) تُملأ البنية مباشرة دون تحويل.
