# تشغيل DSACMS محلياً أو على استضافة

هذا الدليل لمن يريد تشغيل نسخته الخاصة من النظام. النظام الحالي
مبني على Cloudflare Worker وقاعدة D1 وتخزين R2، وليس تطبيق PHP
تقليدياً؛ لذلك لا يعمل مباشرة على الاستضافة المشتركة العادية
(PHP/MySQL) دون إعادة هيكلة.

## الخيارات باختصار

| الخيار | المناسب له | ملاحظة |
|---|---|---|
| التشغيل المحلي | التجربة والتطوير وبحث التخرج | مجاني، ولا يحتاج حساب استضافة |
| Cloudflare | النشر الحقيقي | الطبقة المجانية قد تكفي موقعاً صغيراً، والمدفوعة عند تجاوز الحدود أو الحاجة إلى R2 |
| خادم VPS أو استضافة تقليدية | من يصر على خادمه الخاص | لا يعمل النظام الحالي مباشرة؛ يحتاج تكييفاً، أو استخدام الخلفية القديمة في `legacy/backend` |

## أولاً: التشغيل المحلي

### المتطلبات

- Git.
- Node.js بإصدار حديث.
- متصفح حديث.

### الخطوات

1. انسخ المستودع وادخل مجلد الخادم:

   ```bash
   git clone https://github.com/amarnasir632-bit/dsacms.git
   cd dsacms/services/api-worker
   ```

2. أنشئ ملف الأسرار المحلي `.dev.vars` داخل `services/api-worker`
   وضع فيه بيانات مديرك الأول:

   ```ini
   DSACMS_INITIAL_ADMIN_USERNAME=admin
   DSACMS_INITIAL_ADMIN_EMAIL=admin@example.com
   DSACMS_INITIAL_ADMIN_PASSWORD=ضع-كلمة-مرور-قوية-هنا
   ```

   هذا الملف مستثنى من Git، فلا ترفعه إلى أي مستودع.

3. طبّق مخطط قاعدة البيانات والبيانات التجريبية على قاعدة محلية:

   ```bash
   npx wrangler d1 execute dsacms-db --local --file=../../database/schema.sql
   npx wrangler d1 execute dsacms-db --local --file=../../database/seed-demo.sql
   ```

4. افحص صياغة الخادم ثم شغّله محلياً:

   ```bash
   npm run check
   ```

   ```bash
   npx wrangler dev
   ```

   يحاكي Wrangler قاعدة D1 وتخزين R2 محلياً، ويقدّم الموقع ولوحة
   الإدارة وواجهة API من عنوان واحد، غالباً `http://localhost:8787`.

5. افتح العنوان في المتصفح، ثم سجّل الدخول إلى لوحة الإدارة ببيانات
   المدير الأول التي ضبطتها، وغيّر كلمة المرور من داخل اللوحة.

إذا ظهر خطأ متعلق بربط `ARCHIVE_WORKER` أثناء التشغيل المحلي، فاحذف
قسم `[[services]]` من `wrangler.toml` مؤقتاً؛ فهو ربط اختياري
لخدمة أرشفة خارجية.

### تطبيق الإدارة محلياً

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
دون تمرير `DSACMS_API_BASE` يتصل التطبيق بالموقع الإنتاجي.

## ثانياً: النشر على Cloudflare (مجاني أو مدفوع)

### ما تحتاجه

- حساب Cloudflare.
- نطاق خاص بك إذا أردت عنواناً رسمياً، وهو اختياري للتجربة.
- وسيلة دفع إذا فعّلت R2 أو تجاوزت حدود الطبقة المجانية؛ راجع
  أسعار Cloudflare الحالية قبل الاشتراك، فالحدود والأسعار تتغير.

### الخطوات

1. سجّل الدخول من الطرفية:

   ```bash
   cd services/api-worker
   npx wrangler login
   ```

2. أنشئ قاعدة D1 وحاوية R2 خاصتين بك:

   ```bash
   npx wrangler d1 create dsacms-db
   npx wrangler r2 bucket create your-dsacms-media-bucket
   ```

3. عدّل `wrangler.toml`: ضع معرّف قاعدة D1 الذي أعطاك إياه الأمر
   السابق مكان `REPLACE_WITH_YOUR_D1_DATABASE_ID`، واسم حاوية R2
   الخاصة بك، واحذف قسم `[[services]]` إن لم تكن لديك خدمة أرشفة.

4. طبّق مخطط قاعدة البيانات على القاعدة البعيدة، دون البيانات
   التجريبية:

   ```bash
   npx wrangler d1 execute dsacms-db --remote --file=../../database/schema.sql
   ```

5. اضبط الأسرار، ولا تكتبها في الكود أو Git أبداً:

   ```bash
   npx wrangler secret put DSACMS_INITIAL_ADMIN_USERNAME
   npx wrangler secret put DSACMS_INITIAL_ADMIN_EMAIL
   npx wrangler secret put DSACMS_INITIAL_ADMIN_PASSWORD
   ```

   أسرار اختيارية بحسب الميزات التي تفعّلها: `GEMINI_API_KEY`
   لتحليل المحتوى، و`FIREBASE_SERVICE_ACCOUNT_JSON` لإشعارات
   الأسئلة، و`MEDIA_UPLOAD_SECRET` و`DSACMS_MIGRATION_SECRET`
   لعمليات الرفع والترحيل الداخلية.

6. انشر:

   ```bash
   npx wrangler deploy
   ```

7. افتح عنوان Worker الذي يظهر بعد النشر، وسجّل الدخول إلى لوحة
   الإدارة، وغيّر كلمة مرور المدير الأول، ثم احذف سر
   `DSACMS_INITIAL_ADMIN_PASSWORD` من Cloudflare حتى لا يبقى
   صالحاً لتهيئة حساب جديد.

8. لربط نطاقك الخاص، أضف النطاق إلى حساب Cloudflare ثم اربطه
   بالـWorker من إعدادات Custom Domains، وحدّث الروابط الأساسية
   وبيانات SEO في `apps/web` إلى نطاقك.

### بعد النشر

- خذ نسخة احتياطية دورية من D1:

  ```bash
  npx wrangler d1 export dsacms-db --remote --output=dsacms-backup.sql
  ```
- راقب استهلاك الطلبات والتخزين؛ الترقية إلى الخطة المدفوعة تكون
  عند تجاوز الحدود لا قبلها.
- حدّث الهوية والمحتوى: محتوى الشيخ وشعاره وهويته ليست مشمولة
  بترخيص الكود، راجع `NOTICE.md`.

## ثالثاً: الاستضافة المدفوعة التقليدية أو VPS

النظام الحالي يعتمد على روابط Cloudflare الخاصة (D1 وR2 وWorker)،
فلا يُنسخ كما هو إلى استضافة PHP مشتركة أو خادم Node عادي.

البدائل الواقعية:

- البقاء على Cloudflare كما في القسم السابق، وهو المسار المدعوم.
- استخدام الخلفية القديمة في `legacy/backend` على Vercel أو VPS
  مع PostgreSQL، مع العلم أنها نسخة سابقة لا تطابق النظام الحالي.
- إعادة هيكلة طبقة الخادم وقاعدة البيانات والتخزين لبيئة أخرى،
  وهي مهمة تطوير منفصلة تحتاج اختباراً كاملاً.

## حل المشكلات الشائعة

| المشكلة | الحل |
|---|---|
| خطأ في ربط `ARCHIVE_WORKER` محلياً | احذف قسم `[[services]]` من `wrangler.toml` |
| لا تستطيع تسجيل الدخول أول مرة | تأكد من ضبط أسرار المدير الأول قبل أول تشغيل، وأن جدول المستخدمين كان فارغاً |
| الصور والخطوط لا تظهر | ملفات الموقع الثنائية قد لا تكون مكتملة في نسختك؛ راجع `docs/source-snapshots.md` |
| تطبيق الإدارة لا يتصل | تأكد من قيمة `DSACMS_API_BASE` ومن عنوان الخادم على المحاكي أو الهاتف |
