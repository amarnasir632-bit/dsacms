# لقطات المصدر

جُمعت هذه النسخة النظيفة في 13 ديسمبر 2026 دون نقل تاريخ Git
القديم لأي مصدر.

| المكوّن | المصدر | نسخة اللقطة |
|---|---|---|
| `apps/web` و`services/api-worker` | `DSACMS-Frontend` | `1b9a31f9ac192acc4cd6278a183858c0c6707c2f` |
| `apps/admin` | `-DSACMS-Admin-App-` | `7ce0a63e00129bb09bbfb6bd9b865870ec796a84` |
| `apps/khutba` | قيد التطوير لدى مطوّره | لم يُضمَّن مصدره بعد |
| `legacy/backend` | `DSACMS-Backend` | `25acbfe208de50bc37c65bdd5e392a0f081fd641` |
| `legacy/sheikh-android` | `DSACMS-Sheikh-Android` | `28eb9ec7d40e3e56695da7585fb82b4acb6fc66d` |

تعديلات التجميع: فصل Worker إلى `services/api-worker`، واستبدال
معرّفات البنية بقيم توضيحية، وتوجيه تطبيق الإدارة افتراضياً إلى
خادم محلي، واستخراج مخطط D1 وبيانات تجريبية وهمية، وإضافة الترخيص
والتوثيق. المكونات السابقة محفوظة في `legacy` دون تاريخها القديم،
والأدوات الخارجية خارج هذه النسخة.
