# قاعدة البيانات

قاعدة البيانات الحالية Cloudflare D1، ويرتبط بها Worker عبر الربط
`DB`.

- `schema.sql`: مخطط الجداول الحالي المستخرج من Worker، مع الأعمدة
  التي أضيفت بترحيلات تطبيقية.
- `migrations/`: موضع الترحيلات المستقبلية المرقّمة.
- `seed-demo.sql`: بيانات تجريبية وهمية للتشغيل المحلي فقط.

ينشئ Worker الجداول عند الحاجة أيضاً، ويهيئ حساب مدير أول من
متغيرات بيئة يضبطها المشغّل خارج Git؛ لا توجد كلمة مرور افتراضية
في الكود.

لتطبيق المخطط والبيانات التجريبية على قاعدة محلية:

```bash
cd services/api-worker
npx wrangler d1 execute dsacms-db --local --file=../../database/schema.sql
npx wrangler d1 execute dsacms-db --local --file=../../database/seed-demo.sql
```

لا تطبّق البيانات التجريبية على قاعدة الإنتاج.
