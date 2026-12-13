# DSACMS Backend API

خدمة REST مستقلة لنظام مكتبة الشيخ محمد أحمد الهادي الكرار. تعمل على Vercel
وتستخدم Express وPostgreSQL. ترفع لوحة الإدارة الصوت وPDF مباشرة إلى Internet
Archive عبر Cloudflare Worker مجاني، ثم تحفظ الرابط العام والبيانات الوصفية
عبر الـAPI.

## طريقة رفع الملفات

يعتمد النظام على تخزين المحتوى خارج Vercel (Storage Offloading). يحصل المتصفح
على تصريح رفع موقّع لمدة 15 دقيقة من `POST /api/media-upload` ثم يرفع الملف
مباشرة إلى Internet Archive عبر Worker. بعد اكتمال الرفع يضيف الموقع رابط الملف
تلقائيًا إلى حقل الصوت أو PDF، ويحفظ الـ Backend الرابط والبيانات الوصفية في
PostgreSQL:

- يبقى لصق رابط عام من Google Drive أو أي خدمة أخرى متاحاً.
- الرفع المدمج مخصص للصوت وPDF المنشورين للعامة، والحد الأعلى 90 ميغابايت
  للملف بسبب حد الطلبات في Cloudflare Workers المجانية.
- صلاحية رابط الرفع 15 دقيقة، ويقتصر إصدار الروابط على المستخدمين المسجلين
  بأدوار مدير النظام أو مدير الموقع أو مدير المحتوى.
- يستخدم `audio_url` للصوت و`document_url` للكتب والملفات.
- لا يمر محتوى الملف عبر Vercel، مما يتجنب حد الطلب البالغ 4.5MB ويخفف زمن
  التنفيذ واستهلاك الذاكرة.
- تُرسل مفاتيح Internet Archive إلى Worker فقط، ولا تصل مفاتيح التخزين إلى
  المتصفح أو Vercel.

### وحدة الأسئلة والفتاوى (Q&A Module)

تدعم الوحدة دورة السؤال الكاملة:

1. يرسل الزائر سؤالاً مع موضوعه واسم عرض اختياريين، ويحفظ بحالة `PENDING`.
2. يتحقق reCAPTCHA v3 من الطلب على الخادم (`action=submit_question` ودرجة
   لا تقل عن 0.5)، ويمنع حقل Honeypot الطلبات الآلية،
   ويحد المعدل بسؤالين لكل عنوان IP خلال خمس دقائق.
3. لا يعرض API العام إلا الأسئلة ذات الحالة `ANSWERED`.
4. يستطيع المستخدم ذو الدور `SHEIKH` عرض المعلّق، نشر الإجابة، رفض السؤال،
   تعديل الإجابات المنشورة، وحذف أي سؤال نهائيًا عبر `DELETE`.

تستخدم مسارات الشيخ توكن جلسة موقّعاً بـ `AUTH_SECRET` مع
`requireAuth` و`requireRole("SHEIKH")`. لا تُحفظ كلمات المرور في الواجهة أو
في المستودع، وتُخزن في قاعدة البيانات كقيم مشتقة باستخدام scrypt.

يتطلب إرسال الأسئلة العامة ضبط `RECAPTCHA_SECRET_KEY` في بيئة Backend. يقبل
`RECAPTCHA_ALLOWED_HOSTNAMES` قائمة نطاقات مفصولة بفواصل، ويكون الافتراضي
`www.mohamedalahadi.com,mohamedalahadi.com,dsacms-frontend.vercel.app`.
استقبال الأسئلة متوقف افتراضياً أثناء الصيانة؛ لإعادة فتحه بعد التحقق من
reCAPTCHA اضبط `PUBLIC_QUESTIONS_ENABLED=true` في بيئة Backend.
تتحقق صفحة الأسئلة من `GET /api/questions/status` قبل تفعيل النموذج، فلا يكفي
تغيير متغير البيئة في الواجهة وحدها. سجّل نطاقات الويب المسموح بها داخل إعداد
مفتاح reCAPTCHA v3 في Google، ثم أضف السر إلى بيئة Backend. لا تضع السر في
Frontend. النطاقات الافتراضية هي `mohamedalahadi.com` و`www.mohamedalahadi.com`
و`dsacms-frontend.vercel.app`؛ لا تتضمن `https://` أو مسارات صفحات. أضف أي نطاق
معاينة Vercel تستخدمه إلى إعدادات Google وإلى `RECAPTCHA_ALLOWED_HOSTNAMES`.
تطبيق أندرويد الإداري الحالي لا يستقبل أسئلة الجمهور، لذا لا يُسجّل كمضيف
reCAPTCHA لهذا النموذج.

تقبل الأسئلة من 10 إلى 10000 حرف، وتُعرض الإجابات المنشورة مع البحث حسب
النص والموضوع. يتضمن `database/schema.sql` إضافة عمود `category` إلى القواعد
الحالية؛ شغّله على قاعدة الإنتاج قبل نشر التحديث، لأن Vercel لا يطبق SQL تلقائياً.

## الخدمات

| المسار | الوظيفة |
| --- | --- |
| `GET /api/status` | فحص تشغيل الخدمة |
| `GET /api/categories` | جلب التصنيفات |
| `GET /api/materials` | جلب المواد المنشورة |
| `GET /api/lectures` | جلب جدول المحاضرات الأسبوعي |
| `POST /api/lectures` | إضافة موعد (للمديرين) |
| `PUT /api/lectures/:id` | تعديل موعد (للمديرين) |
| `DELETE /api/lectures/:id` | حذف موعد (للمديرين) |
| `POST /api/materials` | إنشاء مادة |
| `POST /api/auth/login` | تسجيل الدخول المركزي |
| `GET /api/questions` | عرض الأسئلة المجاب عنها فقط |
| `POST /api/questions` | إرسال سؤال عام محمي بـ Honeypot وRate Limit |
| `POST /api/contact-requests` | طلب تواصل خاص مع تحقق من رقم السودان ومكافحة الإرسال الآلي |
| `GET /api/contact-requests/sheikh` | قائمة الطلبات للشيخ فقط (`?status=new|viewed|contacted|ignored`) |
| `GET /api/contact-requests/sheikh/:id` | تفاصيل طلب للشيخ فقط |
| `PATCH /api/contact-requests/sheikh/:id/status` | تغيير حالة الطلب للشيخ فقط |
| `POST /api/contact-requests/sheikh/push-token` | تسجيل جهاز FCM لحساب الشيخ |
| `DELETE /api/contact-requests/sheikh/push-token` | إلغاء تسجيل جهاز FCM عند تسجيل الخروج |
| `GET /api/questions/sheikh/pending` | أسئلة معلقة للشيخ فقط |
| `GET /api/questions/sheikh/answered` | أرشيف الإجابات للشيخ فقط |
| `PATCH /api/questions/sheikh/:id/answer` | نشر إجابة جديدة للشيخ فقط |
| `PATCH /api/questions/sheikh/:id/edit` | تعديل إجابة منشورة للشيخ فقط |
| `PATCH /api/questions/sheikh/:id/category` | تغيير تصنيف السؤال للشيخ فقط |
| `PATCH /api/questions/sheikh/:id/reject` | رفض سؤال معلق للشيخ فقط |
| `DELETE /api/questions/sheikh/:id` | حذف سؤال نهائيًا (مجاب أو معلّق) للشيخ فقط |
| `PATCH /api/materials/:id/status` | تغيير حالة المادة |
| `DELETE /api/materials/:id` | حذف المادة من PostgreSQL |
| `POST /api/internal/archive-status` | callback داخلي من Worker |
## 🛠️ الصيانة والأتمتة (Automation)

- **Supabase Keep-Alive:** تم إضافة خدمة أتمتة عبر GitHub Actions (`.github/workflows/keep_alive.yml`) تعمل تلقائياً كل 3 أيام لإرسال استعلام خفيف لقاعدة بيانات Supabase لتفادي إيقاف المشروع تلقائياً (Auto-pause) في الخطة المجانية.
## المتطلبات

- Node.js 20 أو أحدث.
- PostgreSQL (يفضل اتصالًا متوافقًا مع Serverless).
- حساب Vercel.

## الإعداد

```bash
npm install
cp .env.example .env
npm run check
npm run dev
```

طبّق المخطط على قاعدة البيانات:

```bash
psql "$DATABASE_URL" -f database/schema.sql
```

عند إضافة جدول المحاضرات، أعد تطبيق المخطط على قاعدة البيانات حتى يُنشأ جدول
`lectures` قبل استخدام واجهة إدارة المحاضرات.

المخطط قابل لإعادة التشغيل ويضيف جدول `questions` ودور `SHEIKH` وقيود الحالة
باستخدام أوامر آمنة لإعادة التشغيل. نشر Vercel للكود لا ينفذ SQL تلقائياً،
لذلك يجب تطبيق المخطط على قاعدة الإنتاج بعد كل تغيير في قاعدة البيانات. لا
تضع قيم الأسرار في `schema.sql`.

التغييرات اللاحقة على قاعدة البيانات توضع في `database/migrations/`. يجب تطبيق
كل ترحيل إضافي على مشروع Supabase الصحيح قبل نشر نسخة Backend التي تعتمد عليه.
ترحيل طلبات التواصل هو `database/migrations/20261002_contact_requests.sql`.

## متغيرات البيئة

| المتغير | الوظيفة |
| --- | --- |
| `FRONTEND_ORIGIN` | origins المسموح لها بطلب API، مفصولة بفواصل |
| `DATABASE_URL` | اتصال PostgreSQL |
| `AUTH_SECRET` | سر توقيع توكنات الجلسات (مطلوب في الإنتاج) |
| `ARCHIVE_WORKER_URL` | عنوان Worker على `workers.dev` |
| `MEDIA_UPLOAD_SECRET` | سر HMAC مشترك بين Vercel وWorker لتصاريح الرفع |
| `INTERNAL_CALLBACK_TOKEN` | حماية callback الداخلي |
| `RATE_LIMIT_SECRET` | مفتاح HMAC لتجزئة عنوان IP لمحدد الإرسال |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | بيانات Firebase Admin لإرسال FCM؛ تحفظ في Vercel فقط |

استخدم [`.env.example`](./.env.example) كقالب فقط. لا تنسخ مفاتيح حقيقية إلى
الملف أو المستودع.

### إعداد الرفع المجاني إلى Internet Archive

1. استخدم حساب Internet Archive مجانيًا، واستخرج مفتاحي IAS3 من
   [إعدادات S3 في الحساب](https://archive.org/account/s3.php).
2. من مجلد `workers/archive-worker`، أضف أسرار الرفع إلى Worker:

   ```bash
   npx wrangler secret put IA_ACCESS_KEY
   npx wrangler secret put IA_SECRET_KEY
   npx wrangler secret put MEDIA_UPLOAD_SECRET
   npx wrangler deploy
   ```

3. أضف `ARCHIVE_WORKER_URL` و`MEDIA_UPLOAD_SECRET` إلى بيئتي Production وPreview
   في مشروع Backend على Vercel. استخدم نفس سر `MEDIA_UPLOAD_SECRET` في Vercel
   وWorker، ثم أعد نشر Backend.
4. الملفات على Internet Archive عامة. ارفع الملفات التي تملك حق نشرها أو لديك
   إذن بنشرها. الملفات الأكبر من 90 ميغابايت تحتاج تقسيمًا قبل الرفع.

## سجل الأخطاء والحلول (Troubleshooting & Fixes)

### تجاوز حجم الطلبات في Vercel

**المشكلة:** كان رفع الصوت وPDF يمر عبر دالة Vercel، فتفشل الطلبات الكبيرة
عند تجاوز حد Serverless Function البالغ 4.5MB أو عند طول زمن التنفيذ.

**الحل:** لا يمر الملف عبر Vercel. يحصل المستخدم الإداري على تصريح موقّع
قصير الأجل، ثم يرفع المتصفح الملف عبر Cloudflare Worker إلى Internet Archive.
بعد اكتمال الرفع يُضاف الرابط العام تلقائيًا إلى الحقل المناسب. يتطلب الرفع
إعداد أسرار Internet Archive وWorker كما هو موضح أعلاه.

### خطأ Supabase: `relation "users" does not exist`

**المشكلة:** كانت بعض عمليات إنشاء الجداول التابعة أو قيود Foreign Key تُنفذ
قبل وجود جدول `users`، أو كان الاتصال يشير إلى قاعدة لا تحتوي على المخطط
المطلوب.

**الحل:** رُتّب المخطط بحيث تُنشأ الجداول الأساسية أولاً، وبالأخص `users`،
ثم يُنشأ `questions` الذي يعتمد على `users(id)`. يجب تنفيذ
`database/schema.sql` على قاعدة الإنتاج نفسها، لأن نشر Vercel لا ينفذ SQL
تلقائياً. تحقق من `DATABASE_URL` ومن وجود الجداول قبل إعادة النشر.

### تفعيل حماية RLS في Supabase

**المشكلة:** عند تفعيل Row Level Security أصبحت استعلامات العميل المباشر
مرفوضة إذا لم توجد سياسات مناسبة، وكان الاعتماد على واجهة العميل يؤدي إلى
تسريب منطق الصلاحيات أو إلى أخطاء صلاحيات غير واضحة.

**الحل:** تُنفذ عمليات PostgreSQL من Backend فقط عبر اتصال خادمي مضبوط في
`DATABASE_URL`، ولا تُعرض بيانات اعتماد قاعدة البيانات للمتصفح. يجب إنشاء
سياسات RLS صريحة لأي وصول عبر Supabase REST/anon، واستخدام دور خادمي محدود
الصلاحيات أو مفتاح Service Role في بيئة الخادم فقط عند الحاجة؛ الاتصال
الخادمي ليس بديلاً عن السياسات ولا يبرر تعطيل RLS. اختبر القراءة العامة
والكتابة المحمية كل واحدة على حدة بعد تفعيل RLS.

### فقدان الجداول أو المواد بعد تغيير الاتصال

**المشكلة:** ظهور `relation does not exist` أو قوائم مواد فارغة بعد تعديل
متغيرات Vercel لا يعني أن Q&A حذف البيانات. غالباً يكون `DATABASE_URL`
مشيراً إلى مشروع أو قاعدة مختلفة.

**الحل:** افحص `current_database()` و`current_user` ووجود
`categories`, `materials`, `users`, و`questions` في القاعدة الفعلية. خذ
نسخة احتياطية قبل أي ترحيل، ثم أعد ربط Vercel بالقاعدة التي تحتوي البيانات
أو استورد الجداول والبيانات من نسخة احتياطية. لا تستخدم `DROP` أو `TRUNCATE`
لإصلاح المشكلة.

## حفظ روابط الملفات

يمكن لصق رابط عام مباشر يبدأ بـ `http://` أو `https://`، أو اختيار ملف صوت/PDF
من محرر المادة. يرفع Worker الملف إلى عنصر عام مستقل في Internet Archive، ثم
يعيد رابط الملف لإضافته تلقائيًا إلى النموذج. يحفظ الصوت في `audio_url` وPDF في
`document_url`. لا تمر بيانات الملف عبر Vercel، ولا تصل مفاتيح Archive إلى
المتصفح. يتطلب الرفع حساب Archive مجانيًا وملفات يحق للموقع نشرها.

## نشر Vercel

1. اربط هذا المجلد كمشروع Vercel مستقل.
2. أضف متغيرات البيئة في إعدادات Vercel.
3. طبّق `database/schema.sql` على PostgreSQL.
4. أنشئ حساب الشيخ بدور `SHEIKH` عبر مسار المستخدمين أو SQL آمن.
5. انشر:

```bash
npx vercel --prod
```

اختبر النشر:

```bash
curl https://YOUR_PROJECT.vercel.app/api/status
curl https://YOUR_PROJECT.vercel.app/api/categories
curl https://YOUR_PROJECT.vercel.app/api/materials
```

## اختبارات وتشخيص سريع

```bash
npm run check
node --check controllers/content.js
node --check utils/r2.js
node --check workers/archive-worker/src/index.js
```

إذا فشل الاتصال:

1. افحص `/api/status`.
2. راجع `DATABASE_URL` وSSL وقيود اتصال Supabase.
3. افحص CORS و`FRONTEND_ORIGIN`.
4. راجع سجل Vercel بدل الاعتماد على رسالة المتصفح العامة.
5. تحقق من أن الـ Frontend يستخدم `https://dsacms-backend.vercel.app/api`
   وليس `localhost`.

سجل الأسباب والحلول بالتفصيل في
[docs/OPERATIONS.md](../docs/OPERATIONS.md).
