# DSACMS — نظام إدارة المحتوى الدعوي

نظام عربي مفتوح المصدر لإدارة ونشر المحتوى الدعوي: موقع عام ولوحة
إدارة وواجهة برمجية على Cloudflare، مع تطبيق إدارة للأجهزة المحمولة
وتوثيق مناسب لبحث التخرج.

> هذا المستودع مرجع مفتوح المصدر ونسخة نظيفة دون تاريخ Git القديم.
> موقع الشيخ الإنتاجي مستقل عنه، وليس هذا المستودع مصدر نشر مباشر
> له. لا يحتوي المستودع على أسرار أو كلمات مرور أو بيانات مستخدمين
> أو أسئلة خاصة أو معرّفات بنية إنتاجية.

## الهيكل

| المجلد | الوصف | الحالة |
|---|---|---|
| `apps/web` | الموقع العام ولوحة الإدارة | أساسي |
| `services/api-worker` | الخادم وواجهة API على Cloudflare Worker | أساسي |
| `apps/admin` | تطبيق الإدارة بـFlutter | جاهز، يعمل فعليًا |
| `apps/khutba` | تطبيق خُطبة لعرض المحاضرات وتشغيلها | غير مدرج في هذا المستودع ولا في رخصته مفتوحة المصدر |
| `database` | مخطط D1 والبيانات التجريبية | أساسي |
| `docs/thesis` | توثيق بحث التخرج ووثيقة المتطلبات | توثيق |
| `tests` | قائمة الفحص الأمني والاختباري | توثيق |
| `legacy/backend` | خلفية سابقة بـNode.js وPostgreSQL على Vercel | قديم |
| `legacy/sheikh-android` | تطبيق الشيخ السابق بـJava لطلبات التواصل | قديم |

المكونات في `legacy` محفوظة لتوثيق تطور المشروع وليست مسار التشغيل
الحالي؛ النظام الحالي يعتمد على Worker وD1 وR2. الأدوات الخارجية
ليست جزءاً من هذا المستودع.

## المعمارية

```mermaid
flowchart LR
    Visitor[الزائر] --> Web[apps/web]
    Admin[المشرف] --> Dashboard[لوحة الإدارة]
    AdminApp[apps/admin] --> API[services/api-worker]
    Khutba[apps/khutba] --> API
    Web --> API
    Dashboard --> API
    API --> D1[(Cloudflare D1)]
    API --> R2[(Cloudflare R2)]
```

يقدّم Worker ملفات `apps/web` الثابتة ويعالج مسارات `/api`، فلا
توجد نسختان من كود الخادم.

## التشغيل المحلي

المتطلبات: Git وNode.js حديث، وFlutter SDK لتطبيق الإدارة فقط.
الدليل الكامل مع حل المشكلات في `docs/deployment.md`.

1. انسخ المستودع وادخل مجلد الخادم:

   ```bash
   git clone https://github.com/amarnasir632-bit/dsacms.git
   ```

   ```bash
   cd dsacms/services/api-worker
   ```

2. أنشئ ملف `.dev.vars` داخل `services/api-worker` وضع فيه بيانات
   مديرك الأول (قيم تعليمية، غيّر كلمة المرور، ولا ترفع الملف إلى Git):

   ```ini
   DSACMS_INITIAL_ADMIN_USERNAME=admin
   DSACMS_INITIAL_ADMIN_EMAIL=admin@example.com
   DSACMS_INITIAL_ADMIN_PASSWORD=CHANGE_ME_TO_A_STRONG_PASSWORD
   ```

3. احذف قسم `[[services]]` من `wrangler.toml` إن لم تكن لديك خدمة
   أرشفة خارجية؛ فهو ربط اختياري وقد يمنع التشغيل المحلي.

4. طبّق مخطط قاعدة البيانات والبيانات التجريبية محلياً:

   ```bash
   npx wrangler d1 execute dsacms-db --local --file=../../database/schema.sql
   ```

   ```bash
   npx wrangler d1 execute dsacms-db --local --file=../../database/seed-demo.sql
   ```

5. افحص صياغة الخادم ثم شغّله:

   ```bash
   npm run check
   ```

   ```bash
   npx wrangler dev
   ```

   افتح `http://localhost:8787` وسجّل الدخول إلى لوحة الإدارة ببيانات
   المدير الأول، ثم غيّر كلمة المرور من داخل اللوحة.

## النشر على Cloudflare Workers

1. سجّل الدخول وأنشئ قاعدة D1 وحاوية R2 خاصتين بك:

   ```bash
   npx wrangler login
   ```

   ```bash
   npx wrangler d1 create dsacms-db
   ```

   ```bash
   npx wrangler r2 bucket create your-dsacms-media-bucket
   ```

2. عدّل `services/api-worker/wrangler.toml`: ضع معرّف D1 الذي أعطاك
   إياه الأمر السابق مكان `REPLACE_WITH_YOUR_D1_DATABASE_ID`، واسم
   حاوية R2 الخاصة بك، واحذف قسم `[[services]]` إن لم تستخدمه.

3. طبّق المخطط على القاعدة البعيدة، دون البيانات التجريبية:

   ```bash
   npx wrangler d1 execute dsacms-db --remote --file=../../database/schema.sql
   ```

4. اضبط أسرار المدير الأول؛ سيطلب Wrangler القيمة منك، فلا تكتبها
   في الكود أو Git:

   ```bash
   npx wrangler secret put DSACMS_INITIAL_ADMIN_USERNAME
   ```

   ```bash
   npx wrangler secret put DSACMS_INITIAL_ADMIN_EMAIL
   ```

   ```bash
   npx wrangler secret put DSACMS_INITIAL_ADMIN_PASSWORD
   ```

   أسرار اختيارية بحسب الميزات: `GEMINI_API_KEY` لتحليل المحتوى،
   و`FIREBASE_SERVICE_ACCOUNT_JSON` لإشعارات الأسئلة،
   و`FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON` لإشعارات تطبيق الإدارة،
   و`MEDIA_UPLOAD_SECRET` و`DSACMS_MIGRATION_SECRET` لعمليات داخلية،
   وتُضبط بنفس أمر `wrangler secret put` متبوعاً باسم السر.
   القائمة الكاملة في قسم متغيرات البيئة أدناه.

5. انشر، ثم افتح عنوان Worker وسجّل الدخول وغيّر كلمة المرور:

   ```bash
   npx wrangler deploy
   ```

   لربط نطاقك الخاص أضفه إلى Cloudflare واربطه بالـWorker من
   إعدادات Custom Domains، وحدّث روابط SEO في `apps/web` إلى نطاقك.

## تطبيق الإدارة

من جذر المستودع:

```bash
cd apps/admin
```

```bash
flutter pub get
```

```bash
flutter run --dart-define=DSACMS_API_BASE=http://localhost:8787/api
```

على محاكي أندرويد استخدم `http://10.0.2.2:8787/api` بدل
`localhost`، وعلى هاتف حقيقي استخدم عنوان جهازك على الشبكة المحلية.
دون تمرير `DSACMS_API_BASE` يتصل التطبيق بالموقع الإنتاجي، فوجّهه
إلى بيئة اختبار قبل أي عملية كتابة أو حذف.

## متغيرات البيئة والأسرار

الأسماء فقط؛ القيم لا تُكتب في الكود أو Git أبدًا. محليًا توضع في
`.dev.vars` داخل `services/api-worker` (غير مرفوع إلى Git)، وفي
الإنتاج تُضبط بـ`wrangler secret put`.

| الاسم | النوع | الغرض |
|---|---|---|
| `DSACMS_INITIAL_ADMIN_USERNAME` | سر | اسم مستخدم المدير الأول عند أول تشغيل |
| `DSACMS_INITIAL_ADMIN_EMAIL` | سر | بريد المدير الأول |
| `DSACMS_INITIAL_ADMIN_PASSWORD` | سر | كلمة مرور المدير الأول؛ تُغيَّر بعد أول دخول |
| `GEMINI_API_KEY` | سر اختياري | تحليل المحتوى |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | سر اختياري | إشعارات الأسئلة |
| `FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON` | سر اختياري | إشعارات تطبيق الإدارة |
| `MEDIA_UPLOAD_SECRET` | سر اختياري | عمليات رفع الوسائط الداخلية |
| `DSACMS_MIGRATION_SECRET` | سر اختياري | عمليات الترحيل الداخلية |
| `PUBLIC_QUESTIONS_ENABLED` | متغير | `false` يوقف استقبال الأسئلة العامة مؤقتًا؛ مفعّل افتراضيًا |
| `DSACMS_API_BASE` | `--dart-define` | عنوان API لتطبيق الإدارة؛ دون تمريره يتصل بالإنتاج |

روابط D1 وR2 والخدمات الخارجية تُعرَّف في
`services/api-worker/wrangler.toml` بمعرّفات بيئتك أنت، لا بمعرّفات
إنتاجية لغيرك. سياسة الأمان الكاملة في `SECURITY.md`.

## الاختبارات والتحقق

لا توجد مجموعة اختبارات آلية شاملة؛ التحقق الحالي فحص صياغة وقائمة
فحص أمني يدوية:

```bash
cd services/api-worker && npm run check
```

```bash
cd apps/web && npm run check
```

```bash
cd apps/admin && flutter analyze && flutter test
```

قبل أي نشر راجع أيضًا `tests/security-checklist.md`، وجرّب تسجيل
الدخول وإضافة مادة وحذفها على بيئة اختبار لا على الإنتاج.

## الحالة والحدود

- هذا المستودع مرجع مفتوح المصدر بتاريخ نظيف، وموقع الشيخ الإنتاجي
  مستقل عنه؛ الدفع هنا لا ينشر شيئًا إلى الموقع الإنتاجي.
- لا يحتوي على بيانات إنتاجية أو مستخدمين أو أسئلة خاصة؛ البيانات
  التجريبية في `database/seed-demo.sql` للتجربة المحلية فقط.
- مكونات `legacy` للتوثيق التاريخي، وليست مسار التشغيل أو النشر
  الحالي.
- تطبيق خُطبة غير مدرج هنا أصلًا (انظر الترخيص)، فلا يُبنى من هذا
  المستودع.
- النظام مبني على Cloudflare Worker وD1 وR2؛ لا يعمل مباشرة على
  استضافة PHP مشتركة دون إعادة هيكلة، والتفصيل في
  `docs/deployment.md`.

## المساهمة وقاعدة الأيقونات

- أبقِ التغيير صغيرًا ومحدد الغرض، وشغّل فحوص القسم السابق قبل
  طلب الدمج، ولا تُدخل أي سر أو بيانات حقيقية في أي ملف.
- لا تُعِد إدخال تاريخ Git القديم أو محتوى الشيخ أو هويته؛ راجع
  `NOTICE.md` و`SECURITY.md`.
- **الأيقونات من مكتبة واحدة لكل واجهة**: في `apps/web` أيقونات SVG
  مضمّنة في الصفحات، وفي `apps/admin` أيقونات Material
  (`Icons`) فقط. لا تُضاف مكتبة أيقونات ثانية لأي واجهة، ولا
  تُستخدم الرموز التعبيرية (emoji) أيقوناتٍ في الواجهة.

## الترخيص

الكود مرخّص برخصة MIT، راجع `LICENSE`. محتوى الشيخ وشعاره وهويته
البصرية والمواد المنشورة ليست مشمولة بترخيص الكود، راجع `NOTICE.md`.
تطبيق خُطبة ومصدره وموارده غير مدرجة في هذا المستودع، وغير مشمولة
برخصة MIT ولا بأي رخصة مفتوحة المصدر فيه. جميع حقوق تطبيق خُطبة محفوظة لمطوّره أبو بكر حافظ.

## English Summary

DSACMS is an open-source Arabic RTL content management system for
da'wah media: a public website and administration dashboard in
`apps/web`, a Cloudflare Worker API in `services/api-worker` backed by
D1 and R2, and a Flutter administration app in `apps/admin`. This is a
clean-history reference repository, independent from the production
website, and contains no secrets or real user data. Code is MIT
licensed; the sheikh's content, logo, and visual identity are excluded
from that license. The Khutba application, its source code, and its
assets are not included in this repository and are not covered by the
MIT or any other open-source license here; all rights to the Khutba
application are reserved to its developer, Abu Bakr Hafiz.
