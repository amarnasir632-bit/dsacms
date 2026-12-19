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
| `apps/khutba` | تطبيق خُطبة لعرض المحاضرات وتشغيلها | قيد التطوير، مصدره لم يُضمَّن بعد |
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

لدليل كامل يشمل التشغيل المحلي والنشر على Cloudflare المجاني أو
المدفوع وحدود الاستضافة التقليدية، راجع `docs/deployment.md`.

المتطلبات: Node.js وCloudflare Wrangler، وFlutter SDK لتطبيق
الإدارة.

```bash
cd services/api-worker
npm run check
npx wrangler dev
```

قبل التشغيل الكامل، أنشئ قاعدة D1 وحاوية R2 خاصتين ببيئتك وعدّل
`services/api-worker/wrangler.toml`. القيم الموجودة توضيحية، والأسرار
تُضبط خارج Git. لتطبيق البيانات التجريبية راجع `database/README.md`.

تطبيق الإدارة:

```bash
cd apps/admin
flutter pub get
flutter run --dart-define=DSACMS_API_BASE=http://localhost:8787/api
```

## الترخيص

الكود مرخّص برخصة MIT، راجع `LICENSE`. محتوى الشيخ وشعاره وهويته
البصرية والمواد المنشورة ليست مشمولة بترخيص الكود، راجع `NOTICE.md`.

## English Summary

DSACMS is an open-source Arabic RTL content management system for
da'wah media: a public website and administration dashboard in
`apps/web`, a Cloudflare Worker API in `services/api-worker` backed by
D1 and R2, and a Flutter administration app in `apps/admin`. This is a
clean-history reference repository, independent from the production
website, and contains no secrets or real user data. Code is MIT
licensed; the sheikh's content, logo, and visual identity are excluded
from that license.
