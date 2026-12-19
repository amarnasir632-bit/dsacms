/**
 * DSACMS All-in-One Cloudflare Edge Worker (Pages + D1 Database + R2 Storage)
 * يتعرف تلقائياً على ربط D1 و R2 بأي اسم متغير، وينقل البيانات تلقائياً، ويشغل الرفع المباشر إلى R2
 */

const PAGE_ALIASES = {
  "/home.html": "/index.html",
  "/index": "/index.html",
  "/about": "/pages/about.html",
  "/lectures": "/pages/lectures.html",
  "/questions": "/pages/questions.html",
  "/search": "/pages/search.html",
  "/invite": "/pages/invite.html",
  "/invite.html": "/pages/invite.html",
  "/login": "/pages/login.html",
  "/login.html": "/pages/login.html",
  "/pages/login": "/pages/login.html",
  "/dashboard": "/pages/dashboard.html",
  "/dashboard.html": "/pages/dashboard.html",
  "/pages/dashboard": "/pages/dashboard.html",
  "/account": "/pages/account.html",
  "/account.html": "/pages/account.html",
  "/pages/account": "/pages/account.html",
  "/khutba": "/pages/khutba.html",
  "/khutba-feedback": "/pages/khutba-feedback.html",
  "/admin/app-releases": "/pages/app-release-admin.html",
};

const APP_RELEASE_MAX_BYTES = 95 * 1024 * 1024;

/* إصدار تطبيق الإدارة للأندرويد: المصدر الوحيد لبيانات الإصدار.
   يقرأه قسم «تطبيق الإدارة» والإشعار العائم في اللوحة، ويقرأه التطبيق نفسه
   عبر GET /api/admin-app/release للتحقق من وجود إصدار أحدث.
   عند كل إصدار قادم حدّث هذا الثابت فقط. */
const ADMIN_APP_RELEASE = {
  version: "1.0.3",
  versionCode: 216,
  sizeLabel: "38.6 ميغابايت",
  sizeBytes: 40454499,
  downloadUrl: "https://github.com/amarnasir632-bit/-DSACMS-Admin-App-/releases/download/admin-latest/dsacms-admin.apk",
  iconUrl: "https://raw.githubusercontent.com/amarnasir632-bit/-DSACMS-Admin-App-/main/assets/icon.png",
  whatsNew: [
    "يتحقق التطبيق عند فتحه من وجود إصدار أحدث، وينبّهك إلى تحميله.",
    "يظهر حوار «الجديد في الإصدار» مرة واحدة بعد التحديث ليعرض ما أُضيف.",
    "إصلاح الأزرار والشرائح التي كانت تظهر فارغة بلا نص.",
    "إمكانية تغيير صورة الملف الشخصي من داخل التطبيق.",
    "شارات إشعارات داخل التطبيق وبطاقة «يحتاج انتباهك» في النظرة العامة.",
    "زر «تنبيه المطوّر» لإرسال تنبيه عند الحاجة.",
  ],
};

/* ----------------------------------------------------------------------
   نظام الصلاحيات والأدوار (RBAC قابل للتوسع) — الخادم هو المرجع
   مفاتيح الصلاحيات ثابتة ومحدودة، والأدوار (مدمجة أو مخصصة) مجموعات منها
   تُحفظ في جدول roles في D1 وتُزرع الأدوار الستة عند أول استعمال.
   admin مالك بكل الصلاحيات دائماً ولا تُعدّل صلاحياته.
   content.write   إنشاء/تعديل المواد والمحاضرات وقائمة المصحف (مسودات)
   content.publish نشر المادة/المحاضرة أو تحويلها لمنشورة
   ---------------------------------------------------------------------- */
const ALL_PERMISSIONS = [
  "users.manage",       // إدارة المستخدمين والدعوات والأدوار
  "audit.view",         // سجل العمليات
  "system.manage",      // إعدادات النظام (init/debug)
  "content.write",      // إنشاء/تعديل المحتوى والمحاضرات
  "content.publish",    // نشر المحتوى
  "content.delete",     // حذف المحتوى نهائياً
  "categories.write",   // التصنيفات
  "questions.moderate", // إشراف الأسئلة (عرض/أرشفة/رفض/حذف)
  "questions.answer",   // الإجابة كشيخ
  "app_releases.manage",// إصدارات تطبيق خُطبة
  "media.upload",       // رفع الملفات
  "ai.analyze",         // تحليل الصوت بالذكاء الاصطناعي
];
const BUILTIN_ROLES = [
  { key: "admin", label: "مدير النظام (المالك)", permissions: ALL_PERMISSIONS },
  { key: "site_admin", label: "مدير الموقع", permissions: ["content.write", "content.publish", "content.delete",
    "categories.write", "questions.moderate", "app_releases.manage", "media.upload", "ai.analyze"] },
  { key: "manager", label: "مدير المحتوى", permissions: ["content.write", "content.publish", "media.upload", "ai.analyze"] },
  { key: "app_developer", label: "مطور تطبيقي", permissions: ["app_releases.manage"] },
  { key: "sheikh", label: "الشيخ", permissions: ["questions.answer"] },
  { key: "viewer", label: "مشاهد فقط", permissions: [] },
];
const BUILTIN_ROLE_KEYS = BUILTIN_ROLES.map((r) => r.key);

// توحيد كتابة الدور بحروف صغيرة في كل المقارنات، فتعمل حسابات SHEIKH القديمة كما هي
function normalizeRole(role) {
  return String(role || "").trim().toLowerCase();
}
function builtinPermissions(roleKey) {
  return BUILTIN_ROLES.find((r) => r.key === normalizeRole(roleKey))?.permissions || [];
}
function hasPermission(actor, permission) {
  if (!actor) return false;
  if (normalizeRole(actor.role) === "admin") return true; // المالك دائماً بكل الصلاحيات
  const perms = Array.isArray(actor.permissions) ? actor.permissions : builtinPermissions(actor.role);
  return perms.includes(permission);
}
async function ensureRolesTable(db) {
  const existing = await db.prepare("SELECT key FROM roles WHERE key = 'admin'").first().catch(() => null);
  if (existing) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS roles (
    key TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    permissions TEXT NOT NULL DEFAULT '[]',
    is_builtin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`).run();
  for (const role of BUILTIN_ROLES) {
    await db.prepare("INSERT OR IGNORE INTO roles (key, label, permissions, is_builtin) VALUES (?, ?, ?, 1)")
      .bind(role.key, role.label, JSON.stringify(role.permissions)).run();
  }
}
async function loadRole(db, roleKey) {
  await ensureRolesTable(db);
  const row = await db.prepare("SELECT key, label, permissions, is_builtin FROM roles WHERE key = ?")
    .bind(normalizeRole(roleKey)).first();
  if (!row) return null;
  let permissions = [];
  try { permissions = JSON.parse(row.permissions || "[]"); } catch (_) {}
  return { key: row.key, label: row.label, is_builtin: Boolean(row.is_builtin),
    permissions: Array.isArray(permissions) ? permissions.filter((x) => ALL_PERMISSIONS.includes(x)) : [] };
}
async function ensureUserPermissionsTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS user_permissions (
    user_id INTEGER PRIMARY KEY,
    granted TEXT NOT NULL DEFAULT '[]',
    revoked TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT DEFAULT (datetime('now'))
  )`).run();
}
async function loadUserOverrides(db, userId) {
  await ensureUserPermissionsTable(db);
  const row = await db.prepare("SELECT granted, revoked FROM user_permissions WHERE user_id = ?").bind(userId).first();
  const parse = (v) => { try { const a = JSON.parse(v || "[]"); return Array.isArray(a) ? a.filter((x) => ALL_PERMISSIONS.includes(x)) : []; } catch (_) { return []; } };
  return { granted: parse(row?.granted), revoked: parse(row?.revoked) };
}
// الصلاحية الفعلية = صلاحيات الدور + المنح الفردي − السحب الفردي؛ admin بكل شيء دائماً
async function effectivePermissions(db, user) {
  const roleKey = normalizeRole(user.role);
  if (roleKey === "admin") return [...ALL_PERMISSIONS];
  const role = await loadRole(db, roleKey).catch(() => null);
  const { granted, revoked } = await loadUserOverrides(db, user.id).catch(() => ({ granted: [], revoked: [] }));
  return [...new Set([...(role?.permissions || []), ...granted])].filter((x) => !revoked.includes(x));
}
// عدد مديري النظام النشطين غير الحساب المستثنى؛ لحماية آخر admin من التنزيل/التعطيل/الحذف
async function countOtherActiveAdmins(db, excludeId) {
  const row = await db.prepare(
    "SELECT COUNT(*) AS count FROM users WHERE LOWER(COALESCE(role, '')) = 'admin' AND status = 'active' AND id != ?"
  ).bind(excludeId).first();
  return Number(row?.count || 0);
}

async function ensureAppReleasesTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS app_releases (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    status TEXT NOT NULL DEFAULT 'coming_soon' CHECK (status IN ('coming_soon', 'published')),
    version TEXT NOT NULL DEFAULT '',
    release_notes TEXT NOT NULL DEFAULT '',
    r2_key TEXT NOT NULL DEFAULT '',
    apk_url TEXT NOT NULL DEFAULT '',
    file_size INTEGER NOT NULL DEFAULT 0,
    downloads INTEGER NOT NULL DEFAULT 0,
    uploaded_at TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`).run();
  const columns = await db.prepare("PRAGMA table_info(app_releases)").all();
  if (!(columns.results || []).some((column) => column.name === "downloads")) {
    await db.prepare("ALTER TABLE app_releases ADD COLUMN downloads INTEGER NOT NULL DEFAULT 0").run();
  }
}

const APP_FEEDBACK_CATEGORIES = ["مشكلة في تحميل التطبيق أو تثبيته", "مشكلة في تشغيل التطبيق أو إغلاقه فجأة", "مشكلة في الاستماع أو تشغيل الصوت", "مشكلة في تحميل الخطب داخل التطبيق", "مشكلة في البحث عن خطبة أو درس", "مشكلة في الإشعارات", "بطء التطبيق أو تعليقه", "خطأ في المحتوى أو المعلومات", "اقتراح تحسين أو ميزة جديدة", "أخرى / غير مذكورة", "مشكلة تقنية", "اقتراح", "استفسار", "أخرى"];
const APP_FEEDBACK_STATUSES = ["new", "read", "resolved", "archived"];

async function ensureAppFeedbackTables(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS app_feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL DEFAULT 'زائر',
    contact TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'مشكلة تقنية',
    message TEXT NOT NULL,
    app_version TEXT NOT NULL DEFAULT '',
    device_info TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'resolved', 'archived')),
    image_key TEXT NOT NULL DEFAULT '',
    image_type TEXT NOT NULL DEFAULT '',
    image_size INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS app_feedback_rate_limits (
    ip_hash TEXT PRIMARY KEY,
    last_submitted_at INTEGER NOT NULL
  )`).run();
  const columns = await db.prepare("PRAGMA table_info(app_feedback)").all();
  const names = new Set((columns.results || []).map((column) => column.name));
  if (!names.has("image_key")) await db.prepare("ALTER TABLE app_feedback ADD COLUMN image_key TEXT NOT NULL DEFAULT ''").run();
  if (!names.has("image_type")) await db.prepare("ALTER TABLE app_feedback ADD COLUMN image_type TEXT NOT NULL DEFAULT ''").run();
  if (!names.has("image_size")) await db.prepare("ALTER TABLE app_feedback ADD COLUMN image_size INTEGER NOT NULL DEFAULT 0").run();
}

async function ensureAppReviewsTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS app_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL DEFAULT 'question' CHECK (kind IN ('question','rating')),
    name TEXT NOT NULL DEFAULT 'زائر',
    rating INTEGER,
    message TEXT NOT NULL,
    answer TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    content_hash TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`).run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_app_reviews_status ON app_reviews(status, id DESC)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_app_reviews_hash ON app_reviews(content_hash)").run();
}

// صورة البروفايل: عمودان يُضافان بترحيل آمن، والصورة في R2 بمفتاح خاص
// (avatars/...) لا يمر عبر مسار الوسائط العامة، وتُجلب فقط لصاحبها.
async function ensureAvatarColumns(db) {
  try { await db.prepare("ALTER TABLE users ADD COLUMN avatar_key TEXT NOT NULL DEFAULT ''").run(); } catch (_) {}
  try { await db.prepare("ALTER TABLE users ADD COLUMN avatar_type TEXT NOT NULL DEFAULT ''").run(); } catch (_) {}
}
const AVATAR_IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const AVATAR_MAX_SIDE = 2000;
const AVATAR_MAX_PIXELS = 4 * 1000 * 1000;

// إشعارات داخل تطبيق الإدارة (لا push خارجي): تنبيهات يدوية للمطوّر
// (أصحاب app_releases.manage) + حالة «آخر ما شاهده» لكل مستخدم لعدّ الجديد.
async function ensureNotificationTables(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS developer_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL,
    sender_name TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS developer_alert_reads (
    alert_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    read_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (alert_id, user_id)
  )`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS user_notification_state (
    user_id INTEGER PRIMARY KEY,
    feedback_seen_id INTEGER NOT NULL DEFAULT 0,
    reviews_seen_id INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`).run();
}
// من يرسل تنبيهاً للمطوّر: المديرون (نظام/موقع/محتوى) لا كل حساب.
function canSendDeveloperAlert(actor) {
  return hasPermission(actor, "users.manage") || hasPermission(actor, "questions.moderate") ||
    hasPermission(actor, "content.publish");
}

const APP_FEEDBACK_IMAGE_TYPES = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
};
// حد صارم لصور البلاغات (لقطات شاشة): يُفحص طول الجسم قبل قراءته أصلاً،
// فلا تُقرأ صورة 200MB في الذاكرة ولا تصل إلى التخزين.
const APP_FEEDBACK_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const APP_FEEDBACK_BODY_MAX_BYTES = APP_FEEDBACK_IMAGE_MAX_BYTES + 64 * 1024;
const APP_FEEDBACK_IMAGE_MAX_SIDE = 6000;
const APP_FEEDBACK_IMAGE_MAX_PIXELS = 20 * 1000 * 1000;
function feedbackImageDimensions(bytes, type) {
  const u16le = (o) => bytes[o] | (bytes[o + 1] << 8);
  const u16be = (o) => (bytes[o] << 8) | bytes[o + 1];
  const u32be = (o) => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
  if (type === "image/png" && bytes.length > 24) return [u32be(16), u32be(20)];
  if (type === "image/gif" && bytes.length > 10) return [u16le(6), u16le(8)];
  if (type === "image/webp" && bytes.length > 30) {
    const chunk = String.fromCharCode(...bytes.slice(12, 16));
    if (chunk === "VP8X") {
      const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return [w, h];
    }
    if (chunk === "VP8L" && bytes.length > 25) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      return [1 + (bits & 0x3fff), 1 + ((bits >> 14) & 0x3fff)];
    }
    if (chunk === "VP8 " && bytes.length > 30) return [u16le(26) & 0x3fff, u16le(28) & 0x3fff];
    return null;
  }
  if (type === "image/jpeg") {
    let o = 2;
    while (o + 9 < bytes.length) {
      if (bytes[o] !== 0xff) { o += 1; continue; }
      const marker = bytes[o + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return [u16be(o + 7), u16be(o + 5)];
      }
      const len = u16be(o + 2);
      if (len < 2) break;
      o += 2 + len;
    }
  }
  return null;
}
function detectFeedbackImageType(bytes) {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length > 6 && ["GIF87a", "GIF89a"].includes(String.fromCharCode(...bytes.slice(0, 6)))) return "image/gif";
  return "";
}

function decodeHeaderValue(value) {
  const raw = String(value || "").trim();
  const prefix = "dsacms-utf8-base64:";
  if (!raw.startsWith(prefix)) return raw;
  try {
    const binary = atob(raw.slice(prefix.length));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes).trim();
  } catch (_) {
    return raw;
  }
}

function publicRelease(row, objectExists = false) {
  const published = row?.status === "published" && row?.r2_key && row?.apk_url && objectExists;
  return {
    status: published ? "published" : "coming_soon",
    version: published ? String(row.version || "") : "",
    apk_url: published ? String(row.apk_url) : "",
    release_notes: published ? String(row.release_notes || "") : "",
  };
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const ALLOWED_CORS_ORIGINS = new Set([
  "https://mohamedalahadi.com",
  "https://mohamedalahadi.com",
  "https://media.mohamedalahadi.com",
]);

function allowedCorsOrigin(origin, requestUrl) {
  if (!origin || origin === "*") return "*";
  try {
    const parsed = new URL(origin);
    if (ALLOWED_CORS_ORIGINS.has(parsed.origin)) return parsed.origin;
    if (requestUrl && parsed.origin === requestUrl.origin) return parsed.origin;
    if (["localhost", "127.0.0.1"].includes(parsed.hostname)) return parsed.origin;
  } catch (_) {}
  return "https://mohamedalahadi.com";
}

function corsHeaders(origin = "*") {
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Upload-Token, X-Session-Token, X-Migration-Secret, Range, Accept, X-App-Filename, X-App-File-Size, X-App-Version, X-App-Status, X-Release-Notes",
    "Access-Control-Expose-Headers": "Content-Length, Content-Type, Content-Disposition, Accept-Ranges, Content-Range",
    "Vary": "Origin",
  };
}

function encodeBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function signArchiveUpload(payload, secret) {
  const encodedPayload = encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encodedPayload));
  return `${encodedPayload}.${encodeBase64Url(new Uint8Array(signature))}`;
}

function jsonResponse(data, status = 200, origin = "*") {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(origin),
    },
  });
}

function parseJsonField(value, fallback = []) {
  if (Array.isArray(value) || (value && typeof value === "object")) return value;
  try { return JSON.parse(value || ""); } catch (_) { return fallback; }
}

// استخدم أسماء bindings الصريحة حتى لا يُكتشف Service binding كأنه D1.
function getDbBinding(env) {
  if (!env || typeof env !== "object") return null;
  return env.DB || env.D1 || env.DATABASE || env.DSACMS_DB || null;
}

// استخدم binding R2 الصريح؛ Service bindings قد تعرض RPC عامّاً لأي اسم دالة.
function getR2Binding(env) {
  if (!env || typeof env !== "object") return null;
  return env.R2 || env.MEDIA_BUCKET || env.STORAGE || null;
}

function escapeHtmlAttribute(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function previewDescription(material) {
  let description = String(material.description || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!description) {
    const body = parseJsonField(material.body, []);
    const extractText = (value) => {
      if (typeof value === "string") return value;
      if (Array.isArray(value)) return value.map(extractText).join(" ");
      if (value && typeof value === "object") return extractText(value.text || value.content || value.children || "");
      return "";
    };
    description = extractText(body).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  }
  if (!description) description = "درس من المكتبة العلمية والصوتية للشيخ محمد أحمد الهادي الكرار.";
  if (description.length > 200) description = `${description.slice(0, 197).replace(/\s+\S*$/, "").trim()}…`;
  return description;
}

function replaceMetaContent(html, attribute, key, content) {
  const escapedContent = escapeHtmlAttribute(content);
  const tagPattern = new RegExp(`<meta\\b(?=[^>]*\\b${attribute}=["']${key}["'])(?=[^>]*\\bcontent=)[^>]*>`, "i");
  return html.replace(tagPattern, (tag) => tag.replace(/\bcontent=(["'])[^"']*\1/i, `content="${escapedContent}"`));
}

async function addContentShareMetadata(response, request, assetPath, env) {
  if (!/^\/pages\/content-detail(?:\.html)?\/?$/i.test(assetPath)) return response;
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const db = getDbBinding(env);
  if (!id || !db) return response;

  try {
    const material = await db.prepare("SELECT * FROM materials WHERE id = ?").bind(id).first();
    if (!material || (material.status && String(material.status).toLowerCase() !== "published")) return response;

    const title = `${material.title || material.name || "درس علمي"} | الشيخ محمد أحمد الهادي الكرار`;
    const description = previewDescription(material);
    const canonicalUrl = `https://mohamedalahadi.com/pages/content-detail.html?id=${encodeURIComponent(id)}`;
    let html = await response.text();
    html = html.replace(/<title\b[^>]*>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttribute(title)}</title>`);
    html = replaceMetaContent(html, "name", "description", description);
    html = replaceMetaContent(html, "property", "og:title", title);
    html = replaceMetaContent(html, "property", "og:description", description);
    html = replaceMetaContent(html, "property", "og:url", canonicalUrl);
    html = replaceMetaContent(html, "name", "twitter:title", title);
    html = replaceMetaContent(html, "name", "twitter:description", description);
    if (!/<meta\b[^>]*property=["']og:url["']/i.test(html)) {
      html = html.replace("</head>", `<meta property="og:url" content="${escapeHtmlAttribute(canonicalUrl)}">\n</head>`);
    }
    // canonical لكل مادة برابطها الخاص (id) حتى لا تُجمع الخطب والدروس في صفحة واحدة
    if (/<link\b[^>]*rel=["']canonical["']/i.test(html)) {
      html = html.replace(/<link\b[^>]*rel=["']canonical["'][^>]*>/i, `<link rel="canonical" href="${escapeHtmlAttribute(canonicalUrl)}">`);
    } else {
      html = html.replace("</head>", `<link rel="canonical" href="${escapeHtmlAttribute(canonicalUrl)}">\n</head>`);
    }
    // عنوان ونبذة وكلمات مفتاحية من الخادم: تظهر للزاحف والذكاء الاصطناعي دون انتظار JS
    const keywords = parseJsonField(material.keywords, []);
    const keywordList = (Array.isArray(keywords) ? keywords : []).filter(Boolean).join("، ");
    if (keywordList) {
      html = html.replace("</head>", `<meta name="keywords" content="${escapeHtmlAttribute(keywordList)}">\n</head>`);
    }
    html = html.replace(/(<h1\b[^>]*id=["']article-title["'][^>]*>)[\s\S]*?(<\/h1>)/i,
      `$1${escapeHtmlAttribute(material.title || "درس علمي")}$2`);
    html = html.replace(/(<span\b[^>]*id=["']breadcrumb-current["'][^>]*>)[\s\S]*?(<\/span>)/i,
      `$1${escapeHtmlAttribute(material.title || "المادة")}$2`);
    const prose = `<p>${escapeHtmlAttribute(description)}</p>` +
      (keywordList ? `<p>${escapeHtmlAttribute(keywordList)}</p>` : "");
    html = html.replace(/(<div\b[^>]*id=["']article-prose["'][^>]*>\s*<h3>[\s\S]*?<\/h3>)/i, `$1${prose}`);
    const typeMap = { audio: "AudioObject", article: "Article", book: "Book", pdf: "Book" };
    const ldType = typeMap[String(material.content_type || "audio").toLowerCase()] || "CreativeWork";
    const jsonLd = {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": ldType,
          "name": material.title || "درس علمي",
          "description": description,
          "url": canonicalUrl,
          "inLanguage": "ar",
          ...(keywordList ? { "keywords": keywordList } : {}),
          ...(ldType === "AudioObject" && material.audio_url ? { "contentUrl": String(material.audio_url) } : {}),
          ...(material.published_at ? { "datePublished": String(material.published_at).slice(0, 10) } : {}),
          "author": { "@type": "Person", "@id": "https://mohamedalahadi.com/pages/about.html#person", "name": material.author || "الشيخ محمد أحمد الهادي الكرار" },
          "isPartOf": { "@type": "WebSite", "name": "المكتبة العلمية والصوتية للشيخ محمد أحمد الهادي الكرار", "url": "https://mohamedalahadi.com/" },
        },
        {
          "@type": "BreadcrumbList",
          "itemListElement": [
            { "@type": "ListItem", "position": 1, "name": "الرئيسية", "item": "https://mohamedalahadi.com/" },
            { "@type": "ListItem", "position": 2, "name": "المحتوى", "item": "https://mohamedalahadi.com/pages/search.html" },
            { "@type": "ListItem", "position": 3, "name": material.title || "درس علمي", "item": canonicalUrl },
          ],
        },
      ],
    };
    const ldScript = `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>`;
    if (/<script\b[^>]*type=["']application\/ld\+json["'][\s\S]*?<\/script>/i.test(html)) {
      html = html.replace(/<script\b[^>]*type=["']application\/ld\+json["'][\s\S]*?<\/script>/i, ldScript);
    } else {
      html = html.replace("</head>", `${ldScript}\n</head>`);
    }
    const headers = new Headers(response.headers);
    headers.delete("Content-Length");
    headers.delete("Content-Encoding");
    headers.delete("ETag");
    return new Response(html, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    console.error("Unable to add content share metadata", { id, message: error?.message || String(error) });
    return response;
  }
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text || ""));
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function normalizeUsername(value) {
  return String(value || "").trim().toLowerCase();
}

// اسم المستخدم: رقم هاتف دولي، أو اسم بحروف إنجليزية يبدأ بحرف مع أرقام ونقطة وشرطة سفلية
function isValidUsername(username) {
  return /^\+?\d{7,15}$/.test(username) || /^[a-z][a-z0-9._]{2,29}$/.test(username);
}
const USERNAME_HINT = "اسم المستخدم إما رقم هاتف بصيغة دولية مثل ‎+2499xxxxxxxx‎، أو اسم بحروف إنجليزية يبدأ بحرف (3–30 حرفاً) مع أرقام ونقطة وشرطة سفلية، دون مسافات.";

function passwordPolicyOk(password) {
  return password.length >= 8 && /[A-Z\u0621-\u064a]/.test(password) && /[0-9]/.test(password);
}

const PBKDF2_ITERATIONS = 100000;

function timingSafeEqual(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

async function pbkdf2Hash(password, saltBytes, iterations) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(password)), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: saltBytes, iterations }, key, 256);
  return new Uint8Array(bits);
}

async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const hash = await pbkdf2Hash(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${bytesToBase64Url(salt)}$${bytesToBase64Url(hash)}`;
}

function base64UrlToBytes(value) {
  const base64 = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

async function verifyPassword(password, storedHash) {
  const stored = String(storedHash || "");
  if (stored.startsWith("pbkdf2-sha256$")) {
    const [, iterationsRaw, saltRaw, hashRaw] = stored.split("$");
    const iterations = Number(iterationsRaw);
    if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 1000000 || !saltRaw || !hashRaw) {
      return { ok: false, needsUpgrade: false };
    }
    try {
      const actual = bytesToBase64Url(await pbkdf2Hash(password, base64UrlToBytes(saltRaw), iterations));
      return { ok: timingSafeEqual(actual, hashRaw), needsUpgrade: iterations < PBKDF2_ITERATIONS };
    } catch (_) {
      return { ok: false, needsUpgrade: false };
    }
  }
  // Legacy unsalted SHA-256 hex; verified once, then upgraded on successful login.
  if (/^[0-9a-f]{64}$/i.test(stored)) {
    return { ok: timingSafeEqual(await sha256Hex(password), stored.toLowerCase()), needsUpgrade: true };
  }
  return { ok: false, needsUpgrade: false };
}

function sanitizeCategoryIcon(value) {
  const icon = String(value || "").trim();
  if (!icon || icon.length > 16 || /[<>&"'`]/.test(icon)) return "📚";
  return icon;
}

function isPrivateHostname(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) return true;
  const parts = host.split(".").map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = parts;
    return a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return false;
}

const TRUSTED_DOWNLOAD_HOSTS = new Set([
  "mohamedalahadi.com", "www.mohamedalahadi.com", "media.mohamedalahadi.com",
  "archive.org", "drive.google.com", "drive.usercontent.google.com",
]);

function isTrustedDownloadUrl(parsed) {
  if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (isPrivateHostname(host)) return false;
  return TRUSTED_DOWNLOAD_HOSTS.has(host) || host.endsWith(".archive.org");
}

// Returns normalized URL string, "" for empty, or null when rejected.
function validateMaterialUrl(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (/^(?:javascript|data|blob|vbscript|file):/i.test(raw)) return null;
  if (raw.startsWith("/api/media/")) {
    const key = decodeURIComponent(raw.slice("/api/media/".length).split("?")[0]);
    return isPublicMediaKey(key) ? raw : null;
  }
  if (/^media\/(?:audio|books)\//.test(raw)) return raw;
  let parsed;
  try { parsed = new URL(raw); } catch (_) { return null; }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || isPrivateHostname(parsed.hostname)) return null;
  return parsed.toString();
}

function isPublicMediaKey(key) {
  const clean = String(key || "");
  if (!clean || clean.includes("..") || clean.includes("\\") || clean.startsWith("/")) return false;
  return /^media\/(?:audio|books)\/[A-Za-z0-9._/-]+$/.test(clean);
}

async function isAccessibleMediaKey(db, key) {
  if (isPublicMediaKey(key)) return true;
  if (!db) return false;
  if (/^questions\/answers\/\d+\/[A-Za-z0-9._-]+$/.test(key)) {
    const row = await db.prepare(
      "SELECT id FROM questions WHERE LOWER(status) = 'answered' AND answer_audio_url LIKE ?"
    ).bind(`%/api/media/${key}`).first().catch(() => null);
    return Boolean(row);
  }
  if (/^apps\/khutba\/[A-Za-z0-9._+/-]+\.apk$/i.test(key)) {
    const row = await db.prepare(
      "SELECT id FROM app_releases WHERE id = 1 AND status = 'published' AND r2_key = ?"
    ).bind(key).first().catch(() => null);
    return Boolean(row);
  }
  return false;
}

const PUBLIC_MATERIAL_FIELDS = ["id", "title", "description", "author", "category_id", "category_name",
  "content_type", "audio_url", "document_url", "archive_url", "duration", "body", "keywords",
  "status", "published_at", "created_at"];

function shapeMaterial(row, privileged) {
  const shaped = {};
  for (const field of PUBLIC_MATERIAL_FIELDS) shaped[field] = row[field] ?? null;
  if (privileged) shaped.storage_key = row.storage_key ?? null;
  shaped.id = String(row.id ?? "");
  shaped.title = row.title || row.name || "";
  shaped.body = parseJsonField(row.body, []);
  shaped.keywords = parseJsonField(row.keywords, []);
  return shaped;
}

function shapeLecture(row, privileged) {
  const shaped = {
    id: row.id, title: row.title, mosque: row.mosque,
    lecture_date: row.lecture_date, lecture_time: row.lecture_time, status: row.status,
  };
  if (privileged) shaped.notes = row.notes ?? "";
  return shaped;
}

async function ensureLoginAttemptsTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS login_attempts (
    key_hash TEXT PRIMARY KEY,
    failures INTEGER NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL,
    locked_until INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`).run();
}

function randomInviteToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}


async function ensureAdminInvitesTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS admin_invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT UNIQUE NOT NULL,
    intended_username TEXT DEFAULT '',
    created_by INTEGER,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by_user_id INTEGER,
    revoked_at TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`).run();
}

async function ensureD1SchemaAndMigrate(db, env = {}) {
  if (!db) return { initialized: false, reason: "لم يتم العثور على ربط D1" };

  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      icon TEXT DEFAULT '📚',
      created_at TEXT DEFAULT (datetime('now'))
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      author TEXT DEFAULT 'الشيخ محمد أحمد الهادي الكرار',
      category_id INTEGER,
      category_name TEXT DEFAULT 'عام',
      content_type TEXT DEFAULT 'audio',
      audio_url TEXT,
      document_url TEXT,
      archive_url TEXT,
      storage_key TEXT,
      duration INTEGER DEFAULT 0,
      body TEXT DEFAULT '[]',
      keywords TEXT DEFAULT '[]',
      status TEXT DEFAULT 'published',
      published_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now'))
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS mushaf_playlist_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      playlist_key TEXT NOT NULL DEFAULT 'baqarah-recitation',
      material_id INTEGER NOT NULL,
      surah_number INTEGER NOT NULL DEFAULT 2,
      start_ayah INTEGER NOT NULL,
      end_ayah INTEGER NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE (playlist_key, material_id)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS app_releases (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      status TEXT NOT NULL DEFAULT 'coming_soon' CHECK (status IN ('coming_soon', 'published')),
      version TEXT NOT NULL DEFAULT '',
      release_notes TEXT NOT NULL DEFAULT '',
      r2_key TEXT NOT NULL DEFAULT '',
      apk_url TEXT NOT NULL DEFAULT '',
      file_size INTEGER NOT NULL DEFAULT 0,
      downloads INTEGER NOT NULL DEFAULT 0,
      uploaded_at TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS app_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL DEFAULT 'زائر',
      contact TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'مشكلة تقنية',
      message TEXT NOT NULL,
      app_version TEXT NOT NULL DEFAULT '',
      device_info TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'resolved', 'archived')),
      image_key TEXT NOT NULL DEFAULT '',
      image_type TEXT NOT NULL DEFAULT '',
      image_size INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS app_feedback_rate_limits (
      ip_hash TEXT PRIMARY KEY,
      last_submitted_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS lectures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      mosque TEXT DEFAULT '',
      lecture_date TEXT,
      lecture_time TEXT DEFAULT '',
      notes TEXT DEFAULT '',
      status TEXT DEFAULT 'scheduled',
      created_at TEXT DEFAULT (datetime('now'))
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question TEXT NOT NULL,
      asker_name TEXT DEFAULT 'زائر',
      answer TEXT DEFAULT '',
      status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')),
      answered_at TEXT,
      answer_audio_url TEXT
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS public_question_rate_limits (
      ip_hash TEXT PRIMARY KEY,
      last_submitted_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      username TEXT,
      password_hash TEXT NOT NULL,
      role TEXT DEFAULT 'admin',
      status TEXT DEFAULT 'active',
      must_change_password INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS auth_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS admin_invites (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT UNIQUE NOT NULL,
      intended_username TEXT DEFAULT '',
      created_by INTEGER,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_by_user_id INTEGER,
      revoked_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS login_attempts (
      key_hash TEXT PRIMARY KEY,
      failures INTEGER NOT NULL DEFAULT 0,
      window_start INTEGER NOT NULL,
      locked_until INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sheikh_push_devices (
      registration_token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      actor TEXT DEFAULT 'admin',
      details TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now'))
    )`),
  ]);
  try { await db.prepare("ALTER TABLE questions ADD COLUMN category TEXT DEFAULT 'عام'").run(); } catch (_) {}
  try { await db.prepare("ALTER TABLE questions ADD COLUMN answer_audio_url TEXT").run(); } catch (_) {}
  try { await db.prepare("ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'active'").run(); } catch (_) {}
  try { await db.prepare("ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0").run(); } catch (_) {}
  try { await db.prepare("ALTER TABLE users ADD COLUMN admin_notice_seen TEXT DEFAULT ''").run(); } catch (_) {}
  await ensureAvatarColumns(db);
  await ensureNotificationTables(db);
  await ensureAdminPushTable(db);

  const userCount = await db.prepare("SELECT COUNT(*) as total FROM users").first();
  if (Number(userCount?.total || 0) === 0) {
    const identifier = String(env.DSACMS_INITIAL_ADMIN_USERNAME || "admin").trim().toLowerCase();
    const email = String(env.DSACMS_INITIAL_ADMIN_EMAIL || "admin@dsacms.local").trim().toLowerCase();
    const password = String(env.DSACMS_INITIAL_ADMIN_PASSWORD || "");
    if (!password) return { initialized: true, usersSeeded: false, adminSetupRequired: true };
    await db.prepare(
      "INSERT INTO users (name, email, username, password_hash, role, status, must_change_password) VALUES (?, ?, ?, ?, 'admin', 'active', 1)"
    ).bind("مدير النظام", email, identifier, await hashPassword(password)).run();
  }
  return { initialized: true, usersSeeded: Number(userCount?.total || 0) === 0 };
}

async function writeAuditLog(db, request, action, details = "") {
  const session = await getD1SessionUser(db, request).catch(() => null);
  const actor = String(session?.username || session?.email || "system").slice(0, 160);
  await db.prepare("INSERT INTO audit_logs (action, actor, details) VALUES (?, ?, ?)")
    .bind(action, actor, String(details || "").slice(0, 1000)).run();
}

async function getD1SessionUser(db, request) {
  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const user = await db.prepare(
    `SELECT u.id, u.name, u.email, u.username, u.role, u.status, u.must_change_password
     FROM auth_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`
  ).bind(await sha256Hex(token), new Date().toISOString()).first();
  if (!user) return null;
  // صلاحيات الدور الحالية من جدول الأدوار، فتسري تعديلات الأدوار فوراً دون إعادة دخول
  const role = await loadRole(db, user.role).catch(() => null);
  user.role = normalizeRole(user.role);
  user.roleLabel = role?.label || user.role;
  user.permissions = await effectivePermissions(db, user);
  return user;
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToBytes(pem) {
  const base64 = String(pem || "").replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function getFirebaseAccessToken(account) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${bytesToBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })))}.${bytesToBase64Url(new TextEncoder().encode(JSON.stringify({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })))}`;
  const key = await crypto.subtle.importKey("pkcs8", pemToBytes(account.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const assertion = `${unsigned}.${bytesToBase64Url(new Uint8Array(signature))}`;
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!response.ok) throw new Error(`Firebase OAuth returned ${response.status}`);
  const result = await response.json();
  return result.access_token;
}

async function sendQuestionPush(db, env, question, userId = null, isTest = false, custom = null) {
  if (!env.FIREBASE_SERVICE_ACCOUNT_JSON) return { registered: 0, accepted: 0, failures: ["service_account_missing"] };
  const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (!account.project_id || !account.client_email || !account.private_key) throw new Error("Firebase service account configuration is incomplete");
  const query = userId == null
    ? db.prepare("SELECT registration_token FROM sheikh_push_devices")
    : db.prepare("SELECT registration_token FROM sheikh_push_devices WHERE user_id = ?").bind(userId);
  const { results = [] } = await query.all();
  if (!results.length) return { registered: 0, accepted: 0, failures: [] };
  const bearer = await getFirebaseAccessToken(account);
  const outcomes = await Promise.all(results.map(async ({ registration_token: token }) => {
    try {
      const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: {
          token,
          notification: custom
            ? { title: custom.title, body: custom.body }
            : isTest
            ? { title: "اختبار إشعارات التطبيق", body: "إشعارات الأسئلة تعمل على هذا الجهاز." }
            : { title: "سؤال عام جديد", body: "وصل سؤال جديد للشيخ." },
          data: custom ? { type: "sheikh_reminder", pending_count: String(custom.pendingCount || 0) }
            : isTest ? { test: "true" } : { question_id: String(question.id) },
          android: { priority: "high", notification: { channel_id: "contact_requests" } },
        } }),
      });
      if (response.ok) return { accepted: true };
      const error = await response.json().catch(() => ({}));
      const details = error.error?.details || [];
      if (details.some((detail) => detail.errorCode === "UNREGISTERED")) {
        await db.prepare("DELETE FROM sheikh_push_devices WHERE registration_token = ?").bind(token).run();
      }
      const code = details.find((detail) => detail.errorCode)?.errorCode || error.error?.status || `HTTP_${response.status}`;
      console.warn("Question push rejected by FCM", response.status, code);
      return { accepted: false, code };
    } catch (error) {
      console.warn("Question push delivery failed", error?.message || "unknown error");
      return { accepted: false, code: "network_or_auth_error" };
    }
  }));
  return {
    registered: results.length,
    accepted: outcomes.filter((outcome) => outcome.accepted).length,
    failures: outcomes.filter((outcome) => !outcome.accepted).map((outcome) => outcome.code),
  };
}

// Push تطبيق الإدارة: مشروع Firebase مستقل (AmmarTec) وسر حساب خدمة مستقل
// FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON في بيئة Cloudflare فقط. لا يُستخدم سر
// إشعارات الشيخ FIREBASE_SERVICE_ACCOUNT_JSON هنا أبداً: توكنات مشروع مختلف
// لن تصل، وقد تُحذف توكنات صالحة بوصفها UNREGISTERED في المشروع الخطأ.
// إن غاب السر الثاني، يُبلَّغ بصدق أن إعداد Push الإدارة غير مكتمل، وتعمل
// الإشعارات داخل التطبيق. التوكنات مربوطة بالمستخدم، والإرسال حسب الصلاحية.
async function ensureAdminPushTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS admin_push_devices (
    registration_token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    platform TEXT NOT NULL DEFAULT 'android',
    updated_at TEXT DEFAULT (datetime('now'))
  )`).run();
}
async function sendFcm(db, env, tokens, title, body, data, table) {
  if (!env.FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON) return { registered: tokens.length, accepted: 0, failures: ["admin_service_account_missing"] };
  if (!tokens.length) return { registered: 0, accepted: 0, failures: [] };
  const account = JSON.parse(env.FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON);
  if (!account.project_id || !account.client_email || !account.private_key) {
    return { registered: tokens.length, accepted: 0, failures: ["admin_service_account_incomplete"] };
  }
  const bearer = await getFirebaseAccessToken(account);
  const outcomes = await Promise.all(tokens.map(async (token) => {
    try {
      const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: {
          token,
          notification: { title, body },
          data,
          android: { priority: "high", notification: { channel_id: "admin_alerts" } },
        } }),
      });
      if (response.ok) return { accepted: true };
      const error = await response.json().catch(() => ({}));
      const details = error.error?.details || [];
      if (details.some((d) => d.errorCode === "UNREGISTERED") && table) {
        await db.prepare(`DELETE FROM ${table} WHERE registration_token = ?`).bind(token).run().catch(() => {});
      }
      return { accepted: false, code: details.find((d) => d.errorCode)?.errorCode || error.error?.status || `HTTP_${response.status}` };
    } catch (_) {
      return { accepted: false, code: "network_or_auth_error" };
    }
  }));
  return { registered: tokens.length,
    accepted: outcomes.filter((o) => o.accepted).length,
    failures: outcomes.filter((o) => !o.accepted).map((o) => o.code) };
}
// إرسال لأجهزة مستخدمين نشطين يملكون أيّاً من الصلاحيات (عدا المستثنى).
async function sendAdminPush(db, env, { title, body, data = {}, permissions = [], excludeUserId = null, onlyUserId = null }) {
  await ensureAdminPushTable(db);
  const { results: devices = [] } = await db.prepare(
    `SELECT d.registration_token, d.user_id, u.role FROM admin_push_devices d
     JOIN users u ON u.id = d.user_id WHERE u.status = 'active'`
  ).all();
  const tokens = [];
  for (const device of devices) {
    if (onlyUserId != null && Number(device.user_id) !== Number(onlyUserId)) continue;
    if (excludeUserId != null && Number(device.user_id) === Number(excludeUserId)) continue;
    if (onlyUserId == null && permissions.length) {
      const perms = await effectivePermissions(db, { id: device.user_id, role: device.role }).catch(() => []);
      if (!permissions.some((perm) => perms.includes(perm))) continue;
    }
    tokens.push(device.registration_token);
  }
  return sendFcm(db, env, [...new Set(tokens)], title, body,
    Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)])), "admin_push_devices");
}
function queueAdminPush(context, promise) {
  const safe = promise.catch((error) =>
    console.warn("Admin push delivery unavailable", error?.message || "unknown error"));
  if (context?.waitUntil) context.waitUntil(safe);
  return safe;
}

function getRealExt(urlStr, fallback = ".mp3") {
  try {
    const p = new URL(urlStr, "https://mohamedalahadi.com").pathname;
    const m = p.match(/\.(mp3|m4a|wav|ogg|aac|flac|pdf|docx?|zip)$/i);
    if (m) return "." + m[1].toLowerCase();
  } catch (_) {}
  return fallback;
}


const UPLOAD_TYPES = {
  mp3: ["audio/mpeg", "audio/mp3"], wav: ["audio/wav", "audio/x-wav"],
  ogg: ["audio/ogg", "application/ogg"], oga: ["audio/ogg", "application/ogg"],
  opus: ["audio/opus", "audio/ogg"], m4a: ["audio/mp4", "audio/x-m4a", "audio/m4a"],
  aac: ["audio/aac", "audio/x-aac"], flac: ["audio/flac", "audio/x-flac"],
  wma: ["audio/x-ms-wma", "audio/wma"], pdf: ["application/pdf"],
};
const UPLOAD_MAX_BYTES = 500 * 1024 * 1024;

function uploadSignatureOk(ext, bytes) {
  const starts = (...vals) => vals.every((v, i) => bytes[i] === v);
  const ascii = (offset, text) => [...text].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
  switch (ext) {
    case "pdf": return ascii(0, "%PDF");
    case "mp3": return ascii(0, "ID3") || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
    case "aac": return ascii(0, "ID3") || (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0);
    case "wav": return ascii(0, "RIFF") && ascii(8, "WAVE");
    case "ogg": case "oga": case "opus": return ascii(0, "OggS");
    case "flac": return ascii(0, "fLaC");
    case "m4a": return ascii(4, "ftyp");
    case "wma": return starts(0x30, 0x26, 0xb2, 0x75);
    default: return false;
  }
}

async function readUploadPrefix(body, needed = 16) {
  const reader = body.getReader();
  const chunks = [];
  const prefix = [];
  while (prefix.length < needed) {
    const part = await reader.read();
    if (part.done) break;
    chunks.push(part.value);
    for (const byte of part.value) {
      if (prefix.length < needed) prefix.push(byte);
    }
  }
  let index = 0;
  const replay = new ReadableStream({
    async pull(controller) {
      if (index < chunks.length) { controller.enqueue(chunks[index++]); return; }
      const part = await reader.read();
      if (part.done) controller.close();
      else controller.enqueue(part.value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  return { prefix, stream: replay };
}

const DOWNLOAD_MAX_BYTES = 600 * 1024 * 1024;

function boundedStream(body, maxBytes) {
  if (!body) return body;
  let seen = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > maxBytes) throw new Error("DOWNLOAD_TOO_LARGE");
      controller.enqueue(chunk);
    },
  }));
}

async function fetchTrustedDownload(target, request) {
  let current = target;
  for (let hop = 0; hop <= 5; hop++) {
    if (!isTrustedDownloadUrl(current)) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    let upstream;
    try {
      upstream = await fetch(current.toString(), {
        method: request.method === "HEAD" ? "HEAD" : "GET",
        headers: request.headers.get("Range") ? { Range: request.headers.get("Range") } : {},
        redirect: "manual",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if ([301, 302, 303, 307, 308].includes(upstream.status)) {
      const location = upstream.headers.get("Location");
      if (!location || hop === 5) return null;
      current = new URL(location, current);
      continue;
    }
    return upstream;
  }
  return null;
}

async function handleDownloadProxy(request, env, url) {
  const origin = allowedCorsOrigin(request.headers.get("Origin") || "", url);
  const targetUrl = url.searchParams.get("url") || "";
  const rawFilename = url.searchParams.get("filename") || "";
  const r2 = getR2Binding(env);
  const db = getDbBinding(env);

  if (!targetUrl) {
    return jsonResponse({ error: "يرجى تحديد رابط الملف للتحميل" }, 400, origin);
  }
  let parsedTarget;
  try { parsedTarget = new URL(targetUrl, url.origin); } catch (_) {
    return jsonResponse({ error: "رابط التحميل غير صالح." }, 400, origin);
  }

  const ext = getRealExt(targetUrl, ".mp3");
  let cleanTitle = String(rawFilename || "مادة-علمية")
    .replace(/^dsacms-(media|download|audio|doc)(\.[a-z0-9]+)?$/i, "")
    .replace(/[\/\\:*?"<>|\r\n]+/g, " ")
    .replace(/\.(mp3|m4a|wav|ogg|aac|flac|pdf|docx?|zip)$/i, "")
    .trim();
  if (!cleanTitle) cleanTitle = "مادة-علمية";
  const finalFilename = `${cleanTitle}${ext}`;
  const contentDisposition = `attachment; filename="media${ext}"; filename*=UTF-8''${encodeURIComponent(finalFilename)}`;
  const rangeHeader = request.headers.get("Range");

  // Own media files are served from R2 only when the key is public/accessible.
  const mediaIndex = parsedTarget.pathname.indexOf("/api/media/");
  const isOwnHost = ["mohamedalahadi.com", "www.mohamedalahadi.com", "media.mohamedalahadi.com"].includes(parsedTarget.hostname) ||
    parsedTarget.origin === url.origin;
  if (mediaIndex >= 0 && isOwnHost) {
    if (!r2) return jsonResponse({ error: "الملف غير موجود" }, 404, origin);
    let r2Key;
    try { r2Key = decodeURIComponent(parsedTarget.pathname.slice(mediaIndex + "/api/media/".length)); }
    catch (_) { return jsonResponse({ error: "رابط التحميل غير صالح." }, 400, origin); }
    if (!(await isAccessibleMediaKey(db, r2Key))) {
      return jsonResponse({ error: "الملف غير موجود" }, 404, origin);
    }
    const meta = request.method === "HEAD" || rangeHeader ? await r2.head(r2Key) : null;
    if ((request.method === "HEAD" || rangeHeader) && !meta) return jsonResponse({ error: "الملف غير موجود في R2" }, 404, origin);
    let range = null;
    if (rangeHeader && meta) {
      const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i);
      if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { ...corsHeaders(origin), "Content-Range": `bytes */${meta.size}` } });
      const start = match[1] ? Number(match[1]) : Math.max(0, meta.size - Number(match[2]));
      const end = match[1] ? Math.min(meta.size - 1, match[2] ? Number(match[2]) : meta.size - 1) : meta.size - 1;
      if (start >= meta.size || end < start) return new Response(null, { status: 416, headers: { ...corsHeaders(origin), "Content-Range": `bytes */${meta.size}` } });
      range = { offset: start, length: end - start + 1 };
    }
    const obj = request.method === "HEAD" ? meta : await r2.get(r2Key, range ? { range } : {});
    if (!obj) return jsonResponse({ error: "الملف غير موجود في R2" }, 404, origin);
    const headers = new Headers(corsHeaders(origin));
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Content-Disposition", contentDisposition);
    headers.set("Accept-Ranges", "bytes");
    headers.set("Cache-Control", "public, max-age=86400");
    if (range) {
      headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${meta.size}`);
      headers.set("Content-Length", String(range.length));
    } else if (obj.size != null) headers.set("Content-Length", String(obj.size));
    return new Response(request.method === "HEAD" ? null : obj.body, { status: range ? 206 : 200, headers });
  }

  if (!isTrustedDownloadUrl(parsedTarget)) {
    return jsonResponse({ error: "نطاق التحميل غير مسموح به." }, 403, origin);
  }
  let upstream;
  try {
    upstream = await fetchTrustedDownload(parsedTarget, request);
  } catch (_) {
    return jsonResponse({ error: "تعذر الوصول إلى ملف التحميل." }, 502, origin);
  }
  if (!upstream) return jsonResponse({ error: "نطاق التحميل غير مسموح به." }, 403, origin);
  const declaredSize = Number(upstream.headers.get("Content-Length") || 0);
  if (declaredSize > DOWNLOAD_MAX_BYTES) {
    return jsonResponse({ error: "حجم الملف أكبر من الحد المسموح للتحميل." }, 413, origin);
  }
  const headers = new Headers(corsHeaders(origin));
  headers.set("Content-Type", "application/octet-stream");
  headers.set("Content-Disposition", contentDisposition);
  if (upstream.headers.get("Content-Length")) headers.set("Content-Length", upstream.headers.get("Content-Length"));
  if (upstream.headers.get("Content-Range")) headers.set("Content-Range", upstream.headers.get("Content-Range"));
  if (upstream.headers.get("Accept-Ranges")) headers.set("Accept-Ranges", upstream.headers.get("Accept-Ranges"));
  return new Response(
    request.method === "HEAD" ? null : boundedStream(upstream.body, DOWNLOAD_MAX_BYTES),
    { status: upstream.status, headers }
  );
}

class AiAnalyzeError extends Error {
  constructor(message, code, status = 500) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function normalizeGeminiAudioMime(rawMime, pathOrUrl = "") {
  const lowerUrl = String(pathOrUrl || "").toLowerCase().split("?")[0];
  if (lowerUrl.endsWith(".mp3")) return "audio/mp3";
  if (lowerUrl.endsWith(".m4a")) return "audio/m4a";
  if (lowerUrl.endsWith(".wav")) return "audio/wav";
  if (lowerUrl.endsWith(".opus")) return "audio/opus";
  if (lowerUrl.endsWith(".ogg") || lowerUrl.endsWith(".oga")) return "audio/ogg";
  if (lowerUrl.endsWith(".flac")) return "audio/flac";
  if (lowerUrl.endsWith(".aac")) return "audio/aac";
  const clean = String(rawMime || "").toLowerCase().split(";")[0].trim();
  if (clean === "audio/mpeg" || clean === "audio/mp3") return "audio/mp3";
  if (clean === "audio/x-m4a" || clean === "audio/m4a" || clean === "audio/mp4") return "audio/m4a";
  if (clean === "audio/x-wav") return "audio/wav";
  if (clean === "audio/x-aac") return "audio/aac";
  if (clean === "audio/x-flac") return "audio/flac";
  if (["audio/wav", "audio/aac", "audio/ogg", "audio/flac", "audio/opus"].includes(clean)) return clean;
  return "audio/mp3";
}

// ترجمة خطأ Google إلى رسالة عربية دقيقة دون كشف المفتاح أو تفاصيل حساسة
function geminiErrorFromGoogle(status, errText, stage) {
  let googleMessage = "";
  let googleStatus = "";
  try {
    const parsed = JSON.parse(errText || "{}");
    googleMessage = String(parsed?.error?.message || "");
    googleStatus = String(parsed?.error?.status || "");
  } catch (_) {}
  const haystack = `${googleStatus} ${googleMessage}`.toLowerCase();
  if (status === 400 && (haystack.includes("api key") || haystack.includes("api_key"))) {
    return new AiAnalyzeError("مفتاح Gemini غير صالح أو مقيد؛ راجع GEMINI_API_KEY في Cloudflare وقيود المفتاح في Google AI Studio.", "gemini_key_invalid", 502);
  }
  if (status === 401 || status === 403) {
    return new AiAnalyzeError("Google رفض مفتاح Gemini (صلاحية أو قيود على المفتاح أو المشروع)؛ راجع المفتاح في Google AI Studio.", "gemini_key_forbidden", 502);
  }
  if (status === 429 || haystack.includes("quota") || haystack.includes("resource_exhausted")) {
    return new AiAnalyzeError("تجاوزت حصة Gemini المجانية أو حد الطلبات مؤقتاً؛ انتظر ثم حاول، أو راجع حدود مشروعك في Google AI Studio.", "gemini_quota", 429);
  }
  if (status === 404) {
    return new AiAnalyzeError("نموذج Gemini المطلوب غير متاح لهذا المفتاح أو المشروع.", "gemini_model_unavailable", 502);
  }
  if (status === 413 || haystack.includes("too large") || haystack.includes("payload")) {
    return new AiAnalyzeError("الملف الصوتي أكبر مما تقبله خدمة Gemini في هذا الطلب؛ جرّب ملفاً أصغر أو مضغوطاً.", "gemini_file_too_large", 413);
  }
  if (status >= 500) {
    return new AiAnalyzeError(`خدمة Gemini غير متاحة مؤقتاً أثناء ${stage} (HTTP ${status})؛ حاول بعد قليل.`, "gemini_unavailable", 502);
  }
  return new AiAnalyzeError(`رفضت Google طلب التحليل أثناء ${stage} (HTTP ${status})${googleMessage ? `: ${googleMessage.slice(0, 180)}` : ""}.`, "gemini_rejected", 502);
}

async function geminiFetch(apiKey, url, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("x-goog-api-key", apiKey);
  return fetch(url, { ...options, headers });
}

// فحص خفيف: وجود المفتاح وقبول Google له عبر بيانات النموذج، دون توليد أو تحليل
async function checkGeminiHealth(env) {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return { ok: false, configured: false, code: "gemini_key_missing",
      error: "مفتاح GEMINI_API_KEY غير مضاف في إعدادات Cloudflare Variables and Secrets." };
  }
  try {
    const res = await geminiFetch(apiKey, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash");
    if (res.ok) return { ok: true, configured: true, model: "gemini-2.5-flash" };
    const err = geminiErrorFromGoogle(res.status, await res.text().catch(() => ""), "فحص المفتاح");
    return { ok: false, configured: true, code: err.code, error: err.message };
  } catch (_) {
    return { ok: false, configured: true, code: "gemini_unreachable",
      error: "تعذر الوصول إلى خدمة Gemini لفحص المفتاح؛ حاول بعد قليل." };
  }
}

async function analyzeAudioWithGemini(env, { audioUrl, storageKey, mode = "full", categories = [] }, originUrl) {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) throw new AiAnalyzeError("مفتاح GEMINI_API_KEY غير مضاف في إعدادات Cloudflare Variables and Secrets.", "gemini_key_missing", 503);
  const cleanMode = mode === "metadata" ? "metadata" : "full";
  const r2 = getR2Binding(env);
  let audioStream = null, contentLength = 0, mimeType = "audio/mpeg";
  const GEMINI_MAX_BYTES = 500 * 1024 * 1024;
  const audioKeyPattern = /^media\/audio\/[A-Za-z0-9][A-Za-z0-9._/-]*\.(?:mp3|m4a|wav|ogg|oga|opus|aac|flac)$/i;
  let keyToTry = String(storageKey || "").trim();
  if (keyToTry && (!audioKeyPattern.test(keyToTry) || keyToTry.includes(".."))) keyToTry = "";
  if (!keyToTry && audioUrl) {
    try {
      const parsed = new URL(audioUrl, originUrl);
      let candidate = decodeURIComponent(parsed.pathname.replace(/^\/api\/media\//, "").replace(/^\/+/, ""));
      if (!audioKeyPattern.test(candidate) && candidate.startsWith("audio/")) {
        candidate = `media/${candidate}`;
      }
      if (audioKeyPattern.test(candidate) && !candidate.includes("..")) keyToTry = candidate;
    } catch (_) {}
  }
  if (r2 && keyToTry) {
    const obj = await r2.get(keyToTry).catch(() => null);
    if (obj) {
      if (Number(obj.size || 0) > GEMINI_MAX_BYTES) {
        throw new AiAnalyzeError("حجم الملف الصوتي أكبر من 500 ميغابايت، وهو حد التحليل الحالي في الموقع؛ ضغطه أو قسّمه أولاً.", "file_too_large", 413);
      }
      audioStream = obj.body; contentLength = Number(obj.size || 0);
      mimeType = obj.httpMetadata?.contentType || "audio/mpeg";
    }
  }
  if (!audioStream && audioUrl) {
    let parsed;
    try { parsed = new URL(audioUrl, originUrl); } catch (_) { parsed = null; }
    if (!parsed || !isTrustedDownloadUrl(parsed)) {
      throw new AiAnalyzeError("رابط الملف الصوتي غير مسموح به للتحليل؛ ارفع الملف إلى R2 أو استعمل رابطاً من نطاق الموقع.", "audio_url_untrusted", 400);
    }
    if (/\.wma(?:\?|$)/i.test(parsed.pathname)) {
      throw new AiAnalyzeError("صيغة WMA غير مدعومة في Gemini؛ حوّل الملف إلى MP3 أو M4A أولاً.", "audio_format_unsupported", 415);
    }
    let current = parsed;
    let upstream = null;
    for (let hop = 0; hop <= 5; hop++) {
      if (!isTrustedDownloadUrl(current)) throw new AiAnalyzeError("رابط الملف الصوتي غير مسموح به للتحليل.", "audio_url_untrusted", 400);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 60000);
      try {
        upstream = await fetch(current.toString(), { redirect: "manual", signal: controller.signal });
      } catch (_) {
        throw new AiAnalyzeError("تعذر الوصول إلى الملف الصوتي من الرابط المحدد لتحليله.", "audio_fetch_failed", 502);
      } finally { clearTimeout(timer); }
      if ([301, 302, 303, 307, 308].includes(upstream.status)) {
        const location = upstream.headers.get("Location");
        if (!location || hop === 5) throw new AiAnalyzeError("تعذر الوصول إلى الملف الصوتي من الرابط المحدد لتحليله.", "audio_fetch_failed", 502);
        current = new URL(location, current);
        continue;
      }
      break;
    }
    if (!upstream || !upstream.ok) throw new AiAnalyzeError("تعذر الوصول إلى الملف الصوتي من الرابط المحدد لتحليله.", "audio_fetch_failed", 502);
    contentLength = Number(upstream.headers.get("Content-Length") || 0);
    if (contentLength > GEMINI_MAX_BYTES) {
      throw new AiAnalyzeError("حجم الملف الصوتي أكبر من 500 ميغابايت، وهو حد التحليل الحالي في الموقع؛ ضغطه أو قسّمه أولاً.", "file_too_large", 413);
    }
    audioStream = boundedStream(upstream.body, GEMINI_MAX_BYTES);
    const ct = upstream.headers.get("Content-Type"); if (ct && ct.includes("audio/")) mimeType = ct.split(";")[0].trim();
  }
  if (!audioStream) throw new AiAnalyzeError("لم يتم العثور على الملف الصوتي لتحليله. تأكد من رفع الملف أولاً.", "audio_not_found", 404);
  mimeType = normalizeGeminiAudioMime(mimeType, keyToTry || audioUrl);
  const startHeaders = { "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Type": mimeType, "Content-Type": "application/json" };
  if (contentLength > 0) startHeaders["X-Goog-Upload-Header-Content-Length"] = String(contentLength);
  const startRes = await geminiFetch(apiKey, "https://generativelanguage.googleapis.com/upload/v1beta/files", { method: "POST", headers: startHeaders, body: JSON.stringify({ file: { display_name: `dsacms_audio_${Date.now()}` } }) });
  if (!startRes.ok) {
    throw geminiErrorFromGoogle(startRes.status, await startRes.text().catch(() => ""), "بدء رفع الملف إلى Gemini");
  }
  const googleUploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!googleUploadUrl) throw new AiAnalyzeError("لم يرجع خادم Gemini رابط استلام الملف الصوتي.", "gemini_upload_no_url", 502);
  const uploadHeaders = { "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize", "Content-Type": mimeType };
  if (contentLength > 0) uploadHeaders["Content-Length"] = String(contentLength);
  let uploadRes;
  try {
    uploadRes = await fetch(googleUploadUrl, { method: "POST", headers: uploadHeaders, body: audioStream });
  } catch (_) {
    throw new AiAnalyzeError("انقطع نقل الملف الصوتي إلى Gemini؛ تحقق من حجم الملف وحاول مرة أخرى.", "gemini_upload_interrupted", 502);
  }
  if (!uploadRes.ok) {
    throw geminiErrorFromGoogle(uploadRes.status, await uploadRes.text().catch(() => ""), "رفع الملف إلى Gemini");
  }
  const uploadedFileInfo = await uploadRes.json().catch(() => null);
  const fileUri = uploadedFileInfo?.file?.uri, googleFileName = uploadedFileInfo?.file?.name;
  if (!fileUri) throw new AiAnalyzeError("لم يتم استلام معرف الملف الصوتي من Gemini.", "gemini_upload_no_file", 502);
  try {
    let fileState = uploadedFileInfo?.file?.state || "ACTIVE";
    for (let i = 0; i < 30 && fileState === "PROCESSING"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const checkRes = await geminiFetch(apiKey, `https://generativelanguage.googleapis.com/v1beta/${googleFileName}`);
      if (checkRes.ok) fileState = (await checkRes.json().catch(() => null))?.state || fileState;
    }
    if (fileState === "FAILED") {
      throw new AiAnalyzeError("فشلت معالجة الملف الصوتي داخل Gemini؛ غالباً الصيغة أو الترميز غير مقبول، حوّله إلى MP3 أو M4A قياسي وحاول.", "gemini_file_failed", 422);
    }
    if (fileState === "PROCESSING") {
      throw new AiAnalyzeError("ما زال Gemini يعالج الملف بعد دقيقة؛ حاول مرة أخرى بعد قليل، وفضّل ملفاً أقصر للتجربة الأولى.", "gemini_file_processing", 503);
    }
    const cleanCategories = (Array.isArray(categories) ? categories : [])
      .map((c) => String(c?.name || c || "").trim()).filter(Boolean).slice(0, 40);
    const catListText = cleanCategories.length ? cleanCategories.join("، ") : "خطب جمعة، تفسير، دروس عامة، محاضرات، عقيدة، فقه";
    const basePrompt = `أنت مساعد علمي شرعي متخصص في أرشفة دروس وخطب فضيلة الشيخ محمد أحمد الهادي الكرار. أخرج كائن JSON صالحاً باللغة العربية الفصحى يحتوي title عنواناً دقيقاً وجذاباً، suggestedTitles مصفوفة من 3 بدائل، description نبذة وافية من سطرين إلى ثلاثة، categoryName تصنيفاً من هذه القائمة فقط (${catListText})، وkeywords من 5 إلى 8 كلمات مفتاحية.`;
    const promptText = cleanMode === "metadata"
      ? `${basePrompt} استمع إلى التسجيل بما يكفي لتحديد موضوعه بدقة، ولا تُخرج أي تفريغ نصي.`
      : `${basePrompt} أضف markdownBody تفريغاً كاملاً منسقاً بـ Markdown: استخدم ## للعناوين، وضع الآيات بين ﴿...﴾ داخل اقتباس >، والأحاديث والاقتباسات في >، والنقاط بالقوائم، وأبرز المهم بخط عريض. صحح العفوي إملائياً مع الحفاظ على كلام الشيخ ومعانيه.`;
    const responseSchema = {
      type: "object",
      properties: {
        title: { type: "string" },
        suggestedTitles: { type: "array", items: { type: "string" } },
        description: { type: "string" },
        categoryName: { type: "string" },
        keywords: { type: "array", items: { type: "string" } },
        ...(cleanMode === "full" ? { markdownBody: { type: "string" } } : {}),
      },
      required: ["title", "suggestedTitles", "description", "categoryName", "keywords",
        ...(cleanMode === "full" ? ["markdownBody"] : [])],
    };
    const modelAttempts = cleanMode === "metadata"
      ? [
          { model: "gemini-2.5-flash", config: { temperature: 0.2, maxOutputTokens: 4096, responseMimeType: "application/json", responseSchema, thinkingConfig: { thinkingBudget: 0 } } },
          { model: "gemini-2.5-flash-lite", config: { temperature: 0.2, maxOutputTokens: 4096, responseMimeType: "application/json", responseSchema } },
        ]
      : [
          { model: "gemini-2.5-flash", config: { temperature: 0.2, maxOutputTokens: 65536, responseMimeType: "application/json", responseSchema, thinkingConfig: { thinkingBudget: 0 } } },
          { model: "gemini-2.5-flash", config: { temperature: 0.2, maxOutputTokens: 32768, responseMimeType: "application/json", responseSchema } },
          { model: "gemini-2.5-flash-lite", config: { temperature: 0.2, maxOutputTokens: 8192, responseMimeType: "application/json", responseSchema } },
        ];
    let lastError = null;
    for (const attempt of modelAttempts) {
      const genRes = await geminiFetch(apiKey, `https://generativelanguage.googleapis.com/v1beta/models/${attempt.model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ fileData: { mimeType, fileUri } }, { text: promptText }] }],
          generationConfig: attempt.config,
        }),
      });
      if (!genRes.ok) {
        lastError = geminiErrorFromGoogle(genRes.status, await genRes.text().catch(() => ""), "توليد التحليل");
        // أخطاء المفتاح والحصة لا يصلحها تبديل النموذج غالباً، عدا الحصة فقد تختلف بين النماذج
        if (["gemini_key_invalid", "gemini_key_forbidden"].includes(lastError.code)) throw lastError;
        continue;
      }
      const genData = await genRes.json().catch(() => null);
      const candidate = genData?.candidates?.[0];
      const finishReason = String(candidate?.finishReason || "");
      if (finishReason === "MAX_TOKENS") {
        throw new AiAnalyzeError(cleanMode === "full"
          ? "اقتُطع رد Gemini قبل اكتمال التفريغ لأن المحاضرة طويلة؛ جرّب وضع العنوان والوصف فقط، أو قسّم الصوت لأجزاء أقصر للتفريغ."
          : "اقتُطع رد Gemini قبل اكتماله؛ حاول مرة أخرى.", "gemini_output_truncated", 502);
      }
      if (finishReason && finishReason !== "STOP") {
        lastError = new AiAnalyzeError(`توقف توليد Gemini بسبب ${finishReason}؛ حاول مرة أخرى أو بملف أقصر.`, "gemini_generation_stopped", 502);
        continue;
      }
      const parts = candidate?.content?.parts || [];
      const textPart = parts.find((part) => typeof part.text === "string" && !part.thought) || parts[0];
      let rawJsonText = String(textPart?.text || "").trim();
      rawJsonText = rawJsonText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
      const firstBrace = rawJsonText.indexOf("{");
      const lastBrace = rawJsonText.lastIndexOf("}");
      if (firstBrace !== -1 && lastBrace > firstBrace) rawJsonText = rawJsonText.slice(firstBrace, lastBrace + 1);
      let parsed;
      try {
        parsed = JSON.parse(rawJsonText);
      } catch (_) {
        lastError = new AiAnalyzeError("رجع Gemini بنص غير مكتمل أو غير صالح للقراءة؛ حاول مرة أخرى، وإن تكرر مع التفريغ الكامل فالمحاضرة أطول من حد الإخراج.", "gemini_bad_json", 502);
        continue;
      }
      return {
        title: String(parsed.title || "").trim(),
        suggestedTitles: Array.isArray(parsed.suggestedTitles) ? parsed.suggestedTitles.slice(0, 3) : [],
        description: String(parsed.description || "").trim(),
        categoryName: String(parsed.categoryName || "").trim(),
        keywords: Array.isArray(parsed.keywords) ? parsed.keywords : [],
        markdownBody: cleanMode === "full" ? String(parsed.markdownBody || "").trim() : "",
      };
    }
    throw lastError || new AiAnalyzeError("تعذر إكمال التحليل الذكي للملف الصوتي.", "gemini_failed", 502);
  } finally {
    if (googleFileName) {
      await geminiFetch(apiKey, `https://generativelanguage.googleapis.com/v1beta/${googleFileName}`, { method: "DELETE" }).catch(() => {});
    }
  }
}

async function handleApiRoute(request, env, url, context) {
  const origin = allowedCorsOrigin(request.headers.get("Origin") || "", url);
  const method = request.method.toUpperCase();
  const path = url.pathname.replace(/^\/api\/?/, "/").replace(/\/+$/, "") || "/";
  const db = getDbBinding(env);
  const r2 = getR2Binding(env);

  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  if (path === "/sitemap" && method === "GET") {
    const SITE = "https://mohamedalahadi.com";
    const escapeXml = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const entry = (loc, lastmod) => `  <url>\n    <loc>${escapeXml(loc)}</loc>${lastmod ? `\n    <lastmod>${escapeXml(lastmod)}</lastmod>` : ""}\n  </url>`;
    const urls = [
      entry(`${SITE}/`),
      entry(`${SITE}/pages/about.html`),
      entry(`${SITE}/pages/search.html`),
      entry(`${SITE}/pages/questions.html`),
      entry(`${SITE}/pages/lectures.html`),
      entry(`${SITE}/pages/mushaf.html`),
      entry(`${SITE}/khutba`),
    ];
    if (db) {
      try {
        const { results } = await db.prepare(
          "SELECT id, published_at, created_at FROM materials WHERE status = 'published' ORDER BY id ASC"
        ).all();
        for (const m of results || []) {
          const date = m.published_at || m.created_at;
          const lastmod = date && !Number.isNaN(new Date(date).getTime())
            ? new Date(date).toISOString().slice(0, 10) : undefined;
          urls.push(entry(`${SITE}/pages/content-detail.html?id=${encodeURIComponent(m.id)}`, lastmod));
        }
      } catch (error) {
        console.error("Unable to load published materials for sitemap", error);
      }
    }
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>`;
    return new Response(xml, {
      status: 200,
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=3600",
      },
    });
  }

  if (db && request.headers.get("Authorization") &&
      !["/auth/change-password", "/auth/logout"].includes(path)) {
    const actor = await getD1SessionUser(db, request).catch(() => null);
    if (actor && Number(actor.must_change_password) === 1) {
      return jsonResponse({
        error: "يجب تغيير كلمة المرور المؤقتة قبل استخدام لوحة الإدارة.",
        code: "MUST_CHANGE_PASSWORD",
      }, 403, origin);
    }
  }

  /* بيانات إصدار تطبيق الإدارة: قراءة عامة بلا أسرار، يقرأها التطبيق للتحقق من تحديث
     وتقرأها لوحة الإدارة للإشعار العائم وقسم التطبيق، من مصدر واحد ADMIN_APP_RELEASE */
  if (path === "/admin-app/release" && method === "GET") {
    return jsonResponse({ ...ADMIN_APP_RELEASE }, 200, origin);
  }

  if (path === "/app-release" && method === "GET") {
    if (!db) return jsonResponse({ error: "خدمة الإصدارات غير متاحة حالياً." }, 503, origin);
    await ensureAppReleasesTable(db);
    const row = await db.prepare("SELECT status, version, release_notes, r2_key, apk_url FROM app_releases WHERE id = 1").first();
    const objectExists = Boolean(row?.r2_key && r2 && await r2.head(row.r2_key));
    return jsonResponse(publicRelease(row, objectExists), 200, origin);
  }

  if (path === "/app-feedback" && method === "POST") {
    if (!db) return jsonResponse({ error: "خدمة استقبال الملاحظات غير متاحة حالياً." }, 503, origin);
    // رفض مبكر قبل قراءة الجسم: صورة أكبر من الحد لا تُقرأ ولا تُخزَّن.
    const declaredLength = Number(request.headers.get("Content-Length") || 0);
    if (declaredLength > APP_FEEDBACK_BODY_MAX_BYTES) {
      return jsonResponse({ error: "حجم الصورة أكبر من 5 ميغابايت. اختر لقطة شاشة أصغر." }, 413, origin);
    }
    let body = {};
    let imageFile = null;
    if ((request.headers.get("Content-Type") || "").includes("multipart/form-data")) {
      const form = await request.formData().catch(() => null);
      if (!form) return jsonResponse({ error: "تعذر قراءة البلاغ المرسل." }, 400, origin);
      body = Object.fromEntries(["name", "contact", "category", "message", "app_version", "device_info", "website_url"]
        .map((field) => [field, String(form.get(field) || "")]));
      const candidate = form.get("image");
      if (candidate && typeof candidate === "object" && candidate.size > 0) imageFile = candidate;
    } else {
      body = await request.json().catch(() => ({}));
    }
    let imageBytes = null;
    let imageType = "";
    if (imageFile) {
      if (!r2) return jsonResponse({ error: "خدمة رفع الصور غير متاحة حالياً." }, 503, origin);
      if (imageFile.size > APP_FEEDBACK_IMAGE_MAX_BYTES) {
        return jsonResponse({ error: "حجم الصورة أكبر من 5 ميغابايت. اختر لقطة شاشة أصغر." }, 413, origin);
      }
      imageBytes = new Uint8Array(await imageFile.arrayBuffer());
      if (imageBytes.byteLength > APP_FEEDBACK_IMAGE_MAX_BYTES) {
        return jsonResponse({ error: "حجم الصورة أكبر من 5 ميغابايت. اختر لقطة شاشة أصغر." }, 413, origin);
      }
      imageType = detectFeedbackImageType(imageBytes);
      if (!imageType || !APP_FEEDBACK_IMAGE_TYPES[imageType]) {
        return jsonResponse({ error: "الصورة المرفقة يجب أن تكون بصيغة JPG أو PNG أو WebP أو GIF." }, 400, origin);
      }
      const dims = feedbackImageDimensions(imageBytes, imageType);
      if (!dims || dims[0] < 1 || dims[1] < 1 ||
          dims[0] > APP_FEEDBACK_IMAGE_MAX_SIDE || dims[1] > APP_FEEDBACK_IMAGE_MAX_SIDE ||
          dims[0] * dims[1] > APP_FEEDBACK_IMAGE_MAX_PIXELS) {
        return jsonResponse({ error: "أبعاد الصورة كبيرة جداً. أرفق لقطة شاشة عادية." }, 400, origin);
      }
    }
    if (String(body.website_url || "").trim()) return jsonResponse({ error: "تعذر إرسال الملاحظة." }, 400, origin);
    const message = String(body.message || "").trim();
    if (message.length < 10 || message.length > 4000) {
      return jsonResponse({ error: "اكتب المشكلة أو الملاحظة في 10 إلى 4000 حرف." }, 400, origin);
    }
    const category = APP_FEEDBACK_CATEGORIES.includes(String(body.category || ""))
      ? String(body.category) : "مشكلة تقنية";
    await ensureAppFeedbackTables(db);
    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipHash = await sha256Hex(`app-feedback:${clientIp}`);
    const slot = await db.prepare(
      `INSERT INTO app_feedback_rate_limits (ip_hash, last_submitted_at)
       VALUES (?, unixepoch())
       ON CONFLICT (ip_hash) DO UPDATE SET last_submitted_at = unixepoch()
       WHERE app_feedback_rate_limits.last_submitted_at <= unixepoch() - 60
       RETURNING last_submitted_at`
    ).bind(ipHash).first();
    if (!slot) {
      const previous = await db.prepare("SELECT last_submitted_at FROM app_feedback_rate_limits WHERE ip_hash = ?").bind(ipHash).first();
      const retryAfter = Math.max(1, 60 - (Math.floor(Date.now() / 1000) - Number(previous?.last_submitted_at || Math.floor(Date.now() / 1000))));
      return new Response(JSON.stringify({ error: `يمكنك إرسال ملاحظة جديدة بعد ${retryAfter} ثانية.`, retry_after: retryAfter }), {
        status: 429,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Retry-After": String(retryAfter), ...corsHeaders(origin) },
      });
    }
    let imageKey = "";
    if (imageBytes) {
      imageKey = `app-feedback/${crypto.randomUUID()}.${APP_FEEDBACK_IMAGE_TYPES[imageType]}`;
      await r2.put(imageKey, imageBytes, { httpMetadata: { contentType: imageType, cacheControl: "private, no-store" } });
    }
    let result;
    try {
      result = await db.prepare(
        "INSERT INTO app_feedback (name, contact, category, message, app_version, device_info, image_key, image_type, image_size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(
        String(body.name || "زائر").trim().slice(0, 120) || "زائر",
        String(body.contact || "").trim().slice(0, 160),
        category,
        message,
        String(body.app_version || "").trim().slice(0, 40),
        String(body.device_info || "").trim().slice(0, 160),
        imageKey,
        imageType,
        imageBytes ? imageBytes.byteLength : 0
      ).run();
    } catch (error) {
      if (imageKey) await r2.delete(imageKey).catch(() => {});
      throw error;
    }
    queueAdminPush(context, sendAdminPush(db, env, {
      title: "بلاغ جديد عن تطبيق خُطبة",
      body: category,
      data: { type: "app_feedback", section: "developer", feedback_id: result.meta.last_row_id },
      permissions: ["app_releases.manage"],
    }));
    return jsonResponse({ ok: true, id: String(result.meta.last_row_id), has_image: Boolean(imageKey) }, 201, origin);
  }

  if (path === "/app-reviews" && (method === "GET" || method === "POST")) {
    if (!db) return jsonResponse({ error: "خدمة الأسئلة والتقييمات غير متاحة حالياً." }, 503, origin);
    await ensureAppReviewsTable(db);
    if (method === "GET") {
      const { results = [] } = await db.prepare(
        "SELECT id, kind, name, rating, message, answer, created_at FROM app_reviews WHERE status = 'approved' ORDER BY id DESC LIMIT 100"
      ).all();
      const agg = await db.prepare(
        "SELECT COUNT(*) AS ratings, AVG(rating) AS average FROM app_reviews WHERE status = 'approved' AND kind = 'rating' AND rating IS NOT NULL"
      ).first();
      return jsonResponse({ items: results.map((r) => ({ ...r, id: String(r.id) })),
        ratings_count: Number(agg?.ratings || 0),
        average_rating: agg?.average ? Math.round(Number(agg.average) * 10) / 10 : null }, 200, origin);
    }
    if (Number(request.headers.get("Content-Length") || 0) > 16 * 1024) {
      return jsonResponse({ error: "المشاركة كبيرة جداً." }, 413, origin);
    }
    const body = await request.json().catch(() => ({}));
    if (String(body.website_url || "").trim()) return jsonResponse({ error: "تعذر إرسال المشاركة." }, 400, origin);
    const kind = body.kind === "rating" ? "rating" : "question";
    const message = String(body.message || "").trim();
    if (message.length < 5 || message.length > 2000) {
      return jsonResponse({ error: "اكتب سؤالك أو تقييمك في 5 إلى 2000 حرف." }, 400, origin);
    }
    if (/(https?:\/\/|www\.|[a-z0-9-]+\.(com|net|org|io|me|info|xyz|top|site|online)\b)/i.test(message)) {
      return jsonResponse({ error: "لا يُسمح بإضافة روابط في الأسئلة والتقييمات." }, 400, origin);
    }
    let rating = null;
    if (kind === "rating") {
      rating = Number(body.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return jsonResponse({ error: "اختر تقييماً من نجمة إلى خمس نجوم." }, 400, origin);
      }
    }
    const contentHash = await sha256Hex(`app-review:${kind}:${message.toLowerCase().replace(/\s+/g, " ")}`);
    const duplicate = await db.prepare(
      "SELECT id FROM app_reviews WHERE content_hash = ? AND status IN ('pending','approved') LIMIT 1"
    ).bind(contentHash).first();
    if (duplicate) return jsonResponse({ error: "هذه المشاركة مرسلة من قبل." }, 409, origin);
    await ensureAppFeedbackTables(db);
    const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipHash = await sha256Hex(`app-review:${clientIp}`);
    const slot = await db.prepare(
      `INSERT INTO app_feedback_rate_limits (ip_hash, last_submitted_at)
       VALUES (?, unixepoch())
       ON CONFLICT (ip_hash) DO UPDATE SET last_submitted_at = unixepoch()
       WHERE app_feedback_rate_limits.last_submitted_at <= unixepoch() - 60
       RETURNING last_submitted_at`
    ).bind(ipHash).first();
    if (!slot) return jsonResponse({ error: "يمكنك إرسال مشاركة جديدة بعد دقيقة." }, 429, origin);
    const result = await db.prepare(
      "INSERT INTO app_reviews (kind, name, rating, message, content_hash) VALUES (?, ?, ?, ?, ?)"
    ).bind(kind, String(body.name || "زائر").trim().slice(0, 80) || "زائر", rating, message, contentHash).run();
    queueAdminPush(context, sendAdminPush(db, env, {
      title: kind === "rating" ? "تقييم جديد لتطبيق خُطبة" : "سؤال جديد للمطوّر",
      body: message.slice(0, 160),
      data: { type: "app_review", section: "developer", review_id: result.meta.last_row_id },
      permissions: ["app_releases.manage"],
    }));
    return jsonResponse({ ok: true, id: String(result.meta.last_row_id), status: "pending" }, 201, origin);
  }

  if (path === "/admin/app-reviews" || /^\/admin\/app-reviews\/\d+$/.test(path)) {
    if (!db) return jsonResponse({ error: "خدمة الأسئلة والتقييمات غير متاحة حالياً." }, 503, origin);
    const actor = await getD1SessionUser(db, request).catch(() => null);
    if (!actor) return jsonResponse({ error: "سجّل الدخول أولاً." }, 401, origin);
    if (!hasPermission(actor, "app_releases.manage")) {
      return jsonResponse({ error: "ليس لديك صلاحية مراجعة أسئلة التطبيق وتقييماته." }, 403, origin);
    }
    await ensureAppReviewsTable(db);
    if (path === "/admin/app-reviews" && method === "GET") {
      const { results = [] } = await db.prepare(
        "SELECT id, kind, name, rating, message, answer, status, created_at, updated_at FROM app_reviews ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, id DESC LIMIT 200"
      ).all();
      const counts = await db.prepare(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_count FROM app_reviews"
      ).first();
      return jsonResponse({ items: results.map((r) => ({ ...r, id: String(r.id) })),
        total: Number(counts?.total || 0), pending_count: Number(counts?.pending_count || 0) }, 200, origin);
    }
    const reviewId = path.split("/")[3];
    if (method === "PATCH") {
      const body = await request.json().catch(() => ({}));
      const status = String(body.status || "");
      if (!["pending", "approved", "rejected"].includes(status)) {
        return jsonResponse({ error: "حالة المشاركة غير معروفة." }, 400, origin);
      }
      const answer = String(body.answer || "").trim().slice(0, 2000);
      const result = await db.prepare(
        "UPDATE app_reviews SET status = ?, answer = ?, updated_at = datetime('now') WHERE id = ?"
      ).bind(status, answer, reviewId).run();
      if (Number(result.meta?.changes || 0) === 0) return jsonResponse({ error: "المشاركة غير موجودة." }, 404, origin);
      await writeAuditLog(db, request, "UPDATE_APP_REVIEW", `${reviewId}:${status}`);
      return jsonResponse({ ok: true, id: reviewId, status }, 200, origin);
    }
    if (method === "DELETE") {
      const result = await db.prepare("DELETE FROM app_reviews WHERE id = ?").bind(reviewId).run();
      if (Number(result.meta?.changes || 0) === 0) return jsonResponse({ error: "المشاركة غير موجودة." }, 404, origin);
      await writeAuditLog(db, request, "DELETE_APP_REVIEW", reviewId);
      return jsonResponse({ ok: true, id: reviewId }, 200, origin);
    }
    return jsonResponse({ error: "الطريقة غير مدعومة." }, 405, origin);
  }

  if (path === "/admin/app-feedback" || /^\/admin\/app-feedback\/\d+(\/image)?$/.test(path)) {
    if (!db) return jsonResponse({ error: "خدمة الملاحظات غير متاحة حالياً." }, 503, origin);
    const actor = await getD1SessionUser(db, request).catch(() => null);
    if (!actor) return jsonResponse({ error: "سجّل الدخول أولاً." }, 401, origin);
    if (!hasPermission(actor, "app_releases.manage")) {
      return jsonResponse({ error: "ليس لديك صلاحية عرض ملاحظات التطبيق." }, 403, origin);
    }
    await ensureAppFeedbackTables(db);
    if (path === "/admin/app-feedback" && method === "GET") {
      const { results = [] } = await db.prepare(
        "SELECT id, name, contact, category, message, app_version, device_info, status, image_type, image_size, CASE WHEN image_key != '' THEN 1 ELSE 0 END AS has_image, created_at, updated_at FROM app_feedback ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'read' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END, id DESC LIMIT 200"
      ).all();
      const counts = await db.prepare(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS new_count FROM app_feedback"
      ).first();
      return jsonResponse({
        items: results.map((row) => ({ ...row, id: String(row.id) })),
        total: Number(counts?.total || 0),
        new_count: Number(counts?.new_count || 0),
      }, 200, origin);
    }
    const feedbackId = path.split("/")[3];
    if (path.endsWith("/image") && method === "GET") {
      if (!r2) return jsonResponse({ error: "خدمة الصور غير متاحة حالياً." }, 503, origin);
      const row = await db.prepare("SELECT image_key, image_type FROM app_feedback WHERE id = ?").bind(feedbackId).first();
      if (!row?.image_key) return jsonResponse({ error: "لا توجد صورة مرفقة مع هذا البلاغ." }, 404, origin);
      const object = await r2.get(row.image_key);
      if (!object) return jsonResponse({ error: "الصورة المرفقة غير موجودة." }, 404, origin);
      return new Response(object.body, {
        headers: {
          "Content-Type": APP_FEEDBACK_IMAGE_TYPES[row.image_type] ? row.image_type : "application/octet-stream",
          "Content-Length": String(object.size),
          "Cache-Control": "private, no-store",
          "Content-Security-Policy": "sandbox",
          "X-Content-Type-Options": "nosniff",
          ...corsHeaders(origin),
        },
      });
    }
    if (method === "PATCH") {
      const body = await request.json().catch(() => ({}));
      const status = String(body.status || "");
      if (!APP_FEEDBACK_STATUSES.includes(status)) return jsonResponse({ error: "حالة الملاحظة غير معروفة." }, 400, origin);
      const result = await db.prepare("UPDATE app_feedback SET status = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(status, feedbackId).run();
      if (Number(result.meta?.changes || 0) === 0) return jsonResponse({ error: "الملاحظة غير موجودة." }, 404, origin);
      await writeAuditLog(db, request, "UPDATE_APP_FEEDBACK", `${feedbackId}:${status}`);
      return jsonResponse({ ok: true, id: feedbackId, status }, 200, origin);
    }
    if (method === "DELETE") {
      const existing = await db.prepare("SELECT image_key FROM app_feedback WHERE id = ?").bind(feedbackId).first();
      const result = await db.prepare("DELETE FROM app_feedback WHERE id = ?").bind(feedbackId).run();
      if (Number(result.meta?.changes || 0) === 0) return jsonResponse({ error: "الملاحظة غير موجودة." }, 404, origin);
      if (existing?.image_key && r2) await r2.delete(existing.image_key).catch(() => {});
      await writeAuditLog(db, request, "DELETE_APP_FEEDBACK", feedbackId);
      return jsonResponse({ ok: true, id: feedbackId }, 200, origin);
    }
    return jsonResponse({ error: "الطريقة غير مدعومة." }, 405, origin);
  }

  if (["/admin/app-release", "/admin/app-release/upload"].includes(path)) {
    if (!db) return jsonResponse({ error: "خدمة الإصدارات غير متاحة حالياً." }, 503, origin);
    const actor = await getD1SessionUser(db, request).catch(() => null);
    if (!actor) return jsonResponse({ error: "سجّل الدخول أولاً." }, 401, origin);
    if (!hasPermission(actor, "app_releases.manage")) {
      return jsonResponse({ error: "ليس لديك صلاحية إدارة إصدارات التطبيق." }, 403, origin);
    }
    await ensureAppReleasesTable(db);

    if (path === "/admin/app-release" && method === "GET") {
      const row = await db.prepare("SELECT status, version, release_notes, r2_key, apk_url, file_size, downloads, uploaded_at, updated_at FROM app_releases WHERE id = 1").first();
      return jsonResponse(row || { status: "coming_soon", version: "", release_notes: "", r2_key: "", apk_url: "", file_size: 0, downloads: 0, uploaded_at: null }, 200, origin);
    }

    if (path === "/admin/app-release" && method === "PATCH") {
      const body = await request.json().catch(() => ({}));
      const existing = await db.prepare("SELECT * FROM app_releases WHERE id = 1").first();
      const status = String(body.status || existing?.status || "coming_soon");
      const version = String(body.version ?? existing?.version ?? "").trim();
      const notes = String(body.release_notes ?? existing?.release_notes ?? "").trim().slice(0, 4000);
      if (!["coming_soon", "published"].includes(status)) return jsonResponse({ error: "حالة الإصدار غير معروفة." }, 400, origin);
      if (version && !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) return jsonResponse({ error: "اكتب رقم الإصدار بصيغة مثل 1.0.0." }, 400, origin);
      if (version && existing?.version && version !== existing.version) return jsonResponse({ error: "ارفع ملف APK جديداً عند تغيير رقم الإصدار." }, 400, origin);
      if (status === "published" && (!existing?.r2_key || !version || !r2 || !(await r2.head(existing.r2_key)))) return jsonResponse({ error: "ارفع ملف APK ورقم إصدار قبل نشره." }, 400, origin);
      await db.prepare(`INSERT INTO app_releases (id, status, version, release_notes, r2_key, apk_url, file_size, uploaded_at, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(id) DO UPDATE SET status=excluded.status, version=excluded.version, release_notes=excluded.release_notes,
          r2_key=excluded.r2_key, apk_url=excluded.apk_url, file_size=excluded.file_size, uploaded_at=excluded.uploaded_at, updated_at=datetime('now')`)
        .bind(status, version, notes, existing?.r2_key || "", existing?.apk_url || "", Number(existing?.file_size || 0), existing?.uploaded_at || null).run();
      await writeAuditLog(db, request, "UPDATE_APP_RELEASE", `${status}:${version}`);
      const row = await db.prepare("SELECT status, version, release_notes, r2_key, apk_url, file_size, downloads, uploaded_at, updated_at FROM app_releases WHERE id = 1").first();
      return jsonResponse(row, 200, origin);
    }

    if (path === "/admin/app-release/upload" && method === "POST") {
      if (!r2) return jsonResponse({ error: "تخزين R2 غير متاح حالياً." }, 503, origin);
      const filename = decodeHeaderValue(request.headers.get("X-App-Filename"));
      const version = String(request.headers.get("X-App-Version") || "").trim();
      const releaseNotes = decodeHeaderValue(request.headers.get("X-Release-Notes")).slice(0, 4000);
      const desiredStatus = String(request.headers.get("X-App-Status") || "coming_soon");
      const contentType = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
      const size = Number(request.headers.get("Content-Length") || request.headers.get("X-App-File-Size") || 0);
      if (!/\.apk$/i.test(filename)) return jsonResponse({ error: "اختر ملفاً بامتداد APK فقط." }, 415, origin);
      if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) return jsonResponse({ error: "اكتب رقم الإصدار بصيغة مثل 1.0.0." }, 400, origin);
      if (!["coming_soon", "published"].includes(desiredStatus)) return jsonResponse({ error: "حالة الإصدار غير معروفة." }, 400, origin);
      if (!["application/vnd.android.package-archive", "application/octet-stream"].includes(contentType)) return jsonResponse({ error: "نوع الملف غير مدعوم؛ ارفع ملف APK." }, 415, origin);
      if (!Number.isFinite(size) || size < 1) return jsonResponse({ error: "تعذر تحديد حجم الملف." }, 400, origin);
      if (size > APP_RELEASE_MAX_BYTES) return jsonResponse({ error: "الحد الأقصى لحجم APK هو 95 ميغابايت حالياً." }, 413, origin);
      if (!request.body) return jsonResponse({ error: "ملف APK فارغ أو غير قابل للقراءة." }, 400, origin);

      const sourceReader = request.body.getReader();
      const prefixChunks = [];
      const signature = [];
      while (signature.length < 4) {
        const part = await sourceReader.read();
        if (part.done) break;
        prefixChunks.push(part.value);
        for (const byte of part.value) {
          signature.push(byte);
          if (signature.length === 4) break;
        }
      }
      if (signature.length < 4 || signature[0] !== 0x50 || signature[1] !== 0x4b || signature[2] !== 0x03 || signature[3] !== 0x04) {
        await sourceReader.cancel().catch(() => {});
        return jsonResponse({ error: "محتوى الملف لا يبدو ملف APK صالحاً." }, 415, origin);
      }
      let prefixIndex = 0;
      const replayBody = new ReadableStream({
        async pull(controller) {
          if (prefixIndex < prefixChunks.length) {
            controller.enqueue(prefixChunks[prefixIndex++]);
            return;
          }
          const part = await sourceReader.read();
          if (part.done) controller.close();
          else controller.enqueue(part.value);
        },
        cancel(reason) { return sourceReader.cancel(reason); },
      });

      const key = `apps/khutba/${version}/${crypto.randomUUID()}.apk`;
      let streamedBytes = 0;
      // R2 يرفض أي stream مجهول الطول؛ FixedLengthStream يعيد الطول المعلن بعد الفحص.
      const boundedBody = replayBody.pipeThrough(new TransformStream({
        transform(chunk, controller) {
          streamedBytes += chunk.byteLength;
          if (streamedBytes > APP_RELEASE_MAX_BYTES) throw new Error("APP_RELEASE_TOO_LARGE");
          controller.enqueue(chunk);
        },
      })).pipeThrough(new FixedLengthStream(size));
      try {
        await r2.put(key, boundedBody, { httpMetadata: { contentType: "application/vnd.android.package-archive", cacheControl: "public, max-age=31536000, immutable" } });
      } catch (uploadError) {
        await r2.delete(key).catch(() => {});
        if (streamedBytes > APP_RELEASE_MAX_BYTES) {
          return jsonResponse({ error: "الحد الأقصى لحجم APK هو 95 ميغابايت حالياً." }, 413, origin);
        }
        console.error("app-release upload failed", uploadError);
        return jsonResponse({ error: "تعذر حفظ ملف APK في التخزين؛ حاول مرة أخرى." }, 502, origin);
      }
      if (streamedBytes !== size) {
        await r2.delete(key).catch(() => {});
        return jsonResponse({ error: "حجم الملف المرسل لا يطابق الحجم المحدد." }, 400, origin);
      }
      const apkUrl = `${url.origin}/api/media/${key}`;
      const uploadedAt = new Date().toISOString();
      await db.prepare(`INSERT INTO app_releases (id, status, version, release_notes, r2_key, apk_url, file_size, uploaded_at, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(id) DO UPDATE SET status=excluded.status, version=excluded.version, release_notes=excluded.release_notes,
          r2_key=excluded.r2_key, apk_url=excluded.apk_url, file_size=excluded.file_size, uploaded_at=excluded.uploaded_at, updated_at=datetime('now')`)
        .bind(desiredStatus, version, releaseNotes, key, apkUrl, size, uploadedAt).run();
      await writeAuditLog(db, request, "UPLOAD_APP_RELEASE", `${version}:${size}`);
      const row = await db.prepare("SELECT status, version, release_notes, r2_key, apk_url, file_size, downloads, uploaded_at, updated_at FROM app_releases WHERE id = 1").first();
      return jsonResponse(row, 201, origin);
    }

    return jsonResponse({ error: "الطريقة غير مدعومة." }, 405, origin);
  }

  // أبقِ ترحيل قاعدة البيانات صريحاً؛ تشغيل DDL مع كل طلب API يسبب تعارضات ويعطل القراءة.
  if (path === "/init-d1") {
    if (method !== "POST") return jsonResponse({ error: "الطريقة غير مدعومة." }, 405, origin);
    const migrationSecret = String(env.DSACMS_MIGRATION_SECRET || "");
    const providedSecret = String(request.headers.get("X-Migration-Secret") || "");
    const secretOk = Boolean(migrationSecret && providedSecret &&
      timingSafeEqual(await sha256Hex(providedSecret), await sha256Hex(migrationSecret)));
    const actor = db ? await getD1SessionUser(db, request).catch(() => null) : null;
    const adminOk = hasPermission(actor, "system.manage");
    if (!secretOk && !adminOk) return jsonResponse({ error: "غير مصرح." }, 401, origin);
    if (!db) return jsonResponse({ error: "ربط قاعدة البيانات غير مهيأ." }, 503, origin);
    const migInfo = await ensureD1SchemaAndMigrate(db, env);
    return jsonResponse({ status: "ok", migration: migInfo }, 200, origin);
  }

  if ((path === "/ai/analyze-audio" && method === "POST") || (path === "/ai/health" && method === "GET")) {
    // ميزة الذكاء الاصطناعي معطّلة مؤقتاً بطلب عمار حتى يعود إليها.
    return jsonResponse({ ok: false, code: "ai_disabled", error: "ميزة الذكاء الاصطناعي معطّلة مؤقتاً." }, 503, origin);
    try {
      if (!db) return jsonResponse({ ok: false, error: "خدمة الدخول غير متاحة حالياً." }, 503, origin);
      const sessionUser = await getD1SessionUser(db, request);
      if (!sessionUser) return jsonResponse({ ok: false, error: "يلزم تسجيل الدخول لتحليل الصوت." }, 401, origin);
      if (!hasPermission(sessionUser, "ai.analyze")) return jsonResponse({ ok: false, error: "ليس لديك صلاحية تحليل الصوت." }, 403, origin);
      if (path === "/ai/health") {
        const health = await checkGeminiHealth(env);
        return jsonResponse(health, health.ok ? 200 : 503, origin);
      }
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") {
        return jsonResponse({ ok: false, code: "bad_request", error: "طلب التحليل غير صالح." }, 400, origin);
      }
      const result = await analyzeAudioWithGemini(env, body, url.origin);
      return jsonResponse({ ok: true, ...result }, 200, origin);
    } catch (err) {
      return jsonResponse(
        { ok: false, code: err?.code || "ai_analyze_failed", error: err?.message || "تعذر تحليل الملف الصوتي بالذكاء الاصطناعي." },
        Number(err?.status) || 500, origin);
    }
  }

  if (path === "/download") {
    return handleDownloadProxy(request, env, url);
  }

  // الرفع المباشر إلى حاوية R2 المربوطة بالـ Worker
  if (path === "/r2-upload" && method === "PUT") {
    if (!r2) {
      return jsonResponse({ error: "حاوية R2 غير مربوطة بعد في إعدادات Cloudflare Bindings" }, 503, origin);
    }
    const uploader = db ? await getD1SessionUser(db, request).catch(() => null) : null;
    if (!uploader) return jsonResponse({ error: "authentication is required" }, 401, origin);
    if (!hasPermission(uploader, "media.upload")) return jsonResponse({ error: "forbidden" }, 403, origin);
    const key = url.searchParams.get("key") || "";
    const keyMatch = key.match(/^media\/(audio|books)\/[A-Za-z0-9][A-Za-z0-9._-]{0,180}\.([a-z0-9]+)$/i);
    if (!keyMatch || key.includes("..")) return jsonResponse({ error: "مسار التخزين غير صالح." }, 400, origin);
    const folder = keyMatch[1].toLowerCase();
    const ext = keyMatch[2].toLowerCase();
    if (!UPLOAD_TYPES[ext]) return jsonResponse({ error: "صيغة الملف غير مدعومة." }, 415, origin);
    if ((folder === "books") !== (ext === "pdf")) return jsonResponse({ error: "نوع الملف لا يطابق مجلد التخزين." }, 415, origin);
    const contentType = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    if (!UPLOAD_TYPES[ext].includes(contentType)) return jsonResponse({ error: "نوع الملف لا يطابق امتداده." }, 415, origin);
    const declaredSize = Number(request.headers.get("Content-Length") || 0);
    if (declaredSize > UPLOAD_MAX_BYTES) return jsonResponse({ error: "حجم الملف أكبر من 500 ميغابايت." }, 413, origin);
    if (!request.body) return jsonResponse({ error: "الملف فارغ." }, 400, origin);
    if (await r2.head(key)) return jsonResponse({ error: "يوجد ملف بهذا المسار مسبقاً؛ لن تتم الكتابة فوقه." }, 409, origin);
    const { prefix, stream } = await readUploadPrefix(request.body);
    if (!uploadSignatureOk(ext, prefix)) return jsonResponse({ error: "محتوى الملف لا يطابق صيغته المعلنة." }, 415, origin);
    let streamedBytes = 0;
    let bounded = stream.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        streamedBytes += chunk.byteLength;
        if (streamedBytes > UPLOAD_MAX_BYTES) throw new Error("UPLOAD_TOO_LARGE");
        controller.enqueue(chunk);
      },
    }));
    if (declaredSize > 0) bounded = bounded.pipeThrough(new FixedLengthStream(declaredSize));
    try {
      await r2.put(key, bounded, {
        httpMetadata: { contentType: UPLOAD_TYPES[ext][0], cacheControl: "public, max-age=2592000" },
      });
    } catch (uploadError) {
      await r2.delete(key).catch(() => {});
      if (streamedBytes > UPLOAD_MAX_BYTES) return jsonResponse({ error: "حجم الملف أكبر من 500 ميغابايت." }, 413, origin);
      throw uploadError;
    }
    const fileUrl = `${url.origin}/api/media/${key}`;
    return jsonResponse({ ok: true, fileUrl, storageKey: key }, 200, origin);
  }

  // تمرير الرفع الاحتياطي إلى Worker الأرشيف عبر Service Binding؛ تبقى مفاتيح IA على الخادم.
  if (path === "/archive-upload" && method === "PUT") {
    if (!env.ARCHIVE_WORKER || !env.MEDIA_UPLOAD_SECRET) {
      return jsonResponse({ error: "مسار Internet Archive الاحتياطي غير مهيأ" }, 503, origin);
    }
    const sessionRequest = new Request(request.url, {
      headers: { Authorization: `Bearer ${String(request.headers.get("X-Session-Token") || "")}` },
    });
    const actor = db ? await getD1SessionUser(db, sessionRequest).catch(() => null) : null;
    if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
    if (!hasPermission(actor, "media.upload")) {
      return jsonResponse({ error: "forbidden" }, 403, origin);
    }
    const archiveSize = Number(request.headers.get("Content-Length") || 0);
    if (archiveSize > 90 * 1024 * 1024) return jsonResponse({ error: "حجم الملف أكبر من حد الأرشيف الاحتياطي." }, 413, origin);
    const archiveType = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
    const allowedArchiveTypes = new Set(Object.values(UPLOAD_TYPES).flat());
    if (!allowedArchiveTypes.has(archiveType)) return jsonResponse({ error: "نوع الملف غير مدعوم." }, 415, origin);
    const headers = new Headers({
      "Authorization": request.headers.get("Authorization") || "",
      "Content-Type": request.headers.get("Content-Type") || "application/octet-stream",
      "Origin": request.headers.get("Origin") || "",
    });
    let archiveRequest;
    try {
      archiveRequest = new Request("https://dsacms-archive-worker/upload", {
        method: "PUT", headers, body: request.body,
      });
    } catch (_) {
      archiveRequest = new Request("https://dsacms-archive-worker/upload", {
        method: "PUT", headers, body: request.body, duplex: "half",
      });
    }
    const archiveResponse = await env.ARCHIVE_WORKER.fetch(archiveRequest);
    return new Response(archiveResponse.body, {
      status: archiveResponse.status,
      headers: { "Content-Type": archiveResponse.headers.get("Content-Type") || "application/json; charset=utf-8", "Cache-Control": "no-store", ...corsHeaders(origin) },
    });
  }

  // قراءة الملفات من R2 مع دعم طلبات الوسائط ذات النطاق الجزئي (stream seeking).
  if (path.startsWith("/media/") && (method === "GET" || method === "HEAD")) {
    if (!r2) return jsonResponse({ error: "R2 not bound" }, 404, origin);
    let key;
    try { key = decodeURIComponent(path.replace(/^\/media\//, "")); }
    catch (_) { return jsonResponse({ error: "الملف غير موجود في R2" }, 404, origin); }
    if (!(await isAccessibleMediaKey(db, key))) {
      return jsonResponse({ error: "الملف غير موجود في R2" }, 404, origin);
    }
    const rangeHeader = request.headers.get("Range");
    const meta = method === "HEAD" || rangeHeader ? await r2.head(key) : null;
    if ((method === "HEAD" || rangeHeader) && !meta) return jsonResponse({ error: "الملف غير موجود في R2" }, 404, origin);
    let range = null;
    if (rangeHeader && meta) {
      const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i);
      if (!match || (!match[1] && !match[2])) {
        return new Response(null, { status: 416, headers: { ...corsHeaders(origin), "Content-Range": `bytes */${meta.size}` } });
      }
      const start = match[1] ? Number(match[1]) : Math.max(0, meta.size - Number(match[2]));
      const end = match[1] ? Math.min(meta.size - 1, match[2] ? Number(match[2]) : meta.size - 1) : meta.size - 1;
      if (start >= meta.size || end < start) {
        return new Response(null, { status: 416, headers: { ...corsHeaders(origin), "Content-Range": `bytes */${meta.size}` } });
      }
      range = { offset: start, length: end - start + 1 };
    }
    const obj = method === "HEAD" ? meta : await r2.get(key, range ? { range } : {});
    if (!obj) return jsonResponse({ error: "الملف غير موجود في R2" }, 404, origin);
    // عدّ تحميلات تطبيق خُطبة: طلب GET كامل (أو بدء نطاق من الصفر)، دون معاينة الإدارة.
    const isAppDownload = /^apps\/khutba\/[A-Za-z0-9._+/-]+\.apk$/i.test(key)
      && method === "GET" && (!range || range.offset === 0)
      && url.searchParams.get("preview") !== "1";
    if (isAppDownload && db) {
      const countDownload = (async () => {
        await ensureAppReleasesTable(db);
        await db.prepare("UPDATE app_releases SET downloads = downloads + 1 WHERE id = 1").run();
      })().catch(() => {});
      if (context?.waitUntil) context.waitUntil(countDownload); else await countDownload;
    }
    const headers = new Headers(corsHeaders(origin));
    const extName = (key.match(/\.([a-z0-9]+)$/i)?.[1] || "").toLowerCase();
    const mime = extName === "apk"
      ? "application/vnd.android.package-archive"
      : (UPLOAD_TYPES[extName]?.[0] || "application/octet-stream");
    headers.set("Content-Type", mime);
    headers.set("Content-Security-Policy", "sandbox");
    headers.set("Accept-Ranges", "bytes");
    headers.set("Cache-Control", key.startsWith("apps/khutba/") ? "private, no-store" : key.startsWith("media/") ? "public, max-age=2592000" : "public, max-age=86400");
    if (range) {
      const first = range.offset;
      const last = first + range.length - 1;
      headers.set("Content-Range", `bytes ${first}-${last}/${meta.size}`);
      headers.set("Content-Length", String(range.length));
    } else if (obj.size != null) {
      headers.set("Content-Length", String(obj.size));
    }
    return new Response(method === "HEAD" ? null : obj.body, { status: range ? 206 : 200, headers });
  }

  if ((path === "/media-upload" || path === "/uploads/presigned-url") && method === "POST") {
    const actor = db ? await getD1SessionUser(db, request).catch(() => null) : null;
    if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
    if (!hasPermission(actor, "media.upload")) return jsonResponse({ error: "forbidden" }, 403, origin);
    const body = await request.json().catch(() => ({}));
      const rawName = String(body.filename || body.name || "file.mp3");
      const extMatch = rawName.match(/\.([a-zA-Z0-9]+)$/);
      const ext = extMatch ? extMatch[1].toLowerCase() : "mp3";
      const allowedExts = Object.keys(UPLOAD_TYPES);
      if (!allowedExts.includes(ext)) return jsonResponse({ error: "صيغة الملف غير مدعومة" }, 400, origin);
      if (Number(body.size) > UPLOAD_MAX_BYTES) return jsonResponse({ error: "حجم الملف أكبر من 500 ميغابايت." }, 413, origin);
      const declaredType = String(body.contentType || "").split(";")[0].trim().toLowerCase();
      if (declaredType && !UPLOAD_TYPES[ext].includes(declaredType)) {
        return jsonResponse({ error: "نوع الملف لا يطابق امتداده." }, 415, origin);
      }
      const isPdf = ext === "pdf";
      const folder = isPdf ? "books" : "audio";
      const randomId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const key = `media/${folder}/${randomId}.${ext}`;
      const fileUrl = `${url.origin}/api/media/${key}`;
      const archiveReady = Boolean(env.ARCHIVE_WORKER && env.MEDIA_UPLOAD_SECRET && Number(body.size) > 0 && Number(body.size) <= 90 * 1024 * 1024);
      const archiveItemId = `dsacms-${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
      const archiveToken = archiveReady ? await signArchiveUpload({
        itemId: archiveItemId,
        key: `media.${ext}`,
        size: Number(body.size),
        contentType: UPLOAD_TYPES[ext][0],
        title: String(body.title || rawName).slice(0, 500),
        description: String(body.description || "").slice(0, 2000),
        origin,
        expiresAt: Math.floor(Date.now() / 1000) + 15 * 60,
      }, env.MEDIA_UPLOAD_SECRET) : null;
      const archiveUploadUrl = archiveReady ? `${url.origin}/api/archive-upload` : null;
      if (!r2 && !archiveReady) return jsonResponse({ error: "لا يتوفر تخزين R2 ولا مسار أرشيف احتياطي مهيأ" }, 503, origin);
      return jsonResponse(
        {
          provider: r2 ? "cloudflare-r2" : "internet-archive-fallback",
          uploadUrl: r2 ? `${url.origin}/api/r2-upload?key=${encodeURIComponent(key)}` : archiveUploadUrl,
          fileUrl: r2 ? fileUrl : null,
          publicUrl: r2 ? fileUrl : null,
          storageKey: r2 ? key : null,
          contentType: UPLOAD_TYPES[ext][0],
          maxBytes: 500 * 1024 * 1024,
          archiveUploadUrl,
          archiveUploadToken: archiveToken,
          archiveMaxBytes: archiveReady ? 90 * 1024 * 1024 : 0,
        },
        201,
        origin
      );
  }


  if (path === "/status" || path === "/health") {
    return jsonResponse({ status: "ok" }, 200, origin);
  }

  // 2. تشغيل جميع مسارات الموقع من قاعدة بيانات Cloudflare D1 مباشرة
  if (db) {
    if (path === "/debug-d1" && method === "GET") {
      const actor = await getD1SessionUser(db, request).catch(() => null);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      if (!hasPermission(actor, "system.manage")) return jsonResponse({ error: "forbidden" }, 403, origin);
      const [tables, categoryColumns, materialColumns, categoryCount, materialCount, categorySample, materialSample] = await Promise.all([
        db.prepare("PRAGMA table_list").all(),
        db.prepare("PRAGMA table_info(categories)").all(),
        db.prepare("PRAGMA table_info(materials)").all(),
        db.prepare("SELECT COUNT(*) AS count FROM categories").first(),
        db.prepare("SELECT COUNT(*) AS count FROM materials").first(),
        db.prepare("SELECT * FROM categories LIMIT 1").first(),
        db.prepare("SELECT * FROM materials LIMIT 1").first(),
      ]);
      return jsonResponse({
        tables: tables.results || [],
        categoryColumns: categoryColumns.results || [],
        materialColumns: materialColumns.results || [],
        categoriesCount: Number(categoryCount?.count || 0),
        materialsCount: Number(materialCount?.count || 0),
        categorySample: categorySample || null,
        materialSample: materialSample || null,
      }, 200, origin);
    }

    if (path === "/questions/status" && method === "GET") {
      return jsonResponse({ accepting: String(env.PUBLIC_QUESTIONS_ENABLED || "true").toLowerCase() !== "false" }, 200, origin);
    }

    if (path === "/auth/logout" && method === "POST") {
      const authorization = request.headers.get("Authorization") || "";
      const token = authorization.replace(/^Bearer\s+/i, "").trim();
      if (!token) return jsonResponse({ error: "authentication is required" }, 401, origin);
      const result = await db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?")
        .bind(await sha256Hex(token)).run();
      return jsonResponse({ ok: true, loggedOut: Number(result.meta?.changes || 0) > 0 }, 200, origin);
    }

    if (path === "/auth/login" && method === "POST") {
      await ensureLoginAttemptsTable(db);
      const b = await request.json().catch(() => ({}));
      const identifier = String(b.email || b.username || b.identifier || "").trim().toLowerCase();
      const pass = String(b.password || "");
      const clientIp = String(request.headers.get("CF-Connecting-IP") ||
        String(request.headers.get("X-Forwarded-For") || "").split(",")[0] || "unknown").trim();
      const nowSec = Math.floor(Date.now() / 1000);
      const attemptLimits = [
        { keyHash: await sha256Hex(`ip:${clientIp}|user:${identifier}`), limit: 5 },
        { keyHash: await sha256Hex(`ip:${clientIp}`), limit: 20 },
      ];
      const attemptKeys = attemptLimits.map((entry) => entry.keyHash);
      const placeholders = attemptKeys.map(() => "?").join(",");
      const { results: attemptRows = [] } = await db.prepare(
        `SELECT key_hash, failures, window_start, locked_until FROM login_attempts WHERE key_hash IN (${placeholders})`
      ).bind(...attemptKeys).all();
      const lockedUntil = Math.max(0, ...(attemptRows || []).map((row) => Number(row.locked_until || 0)));
      if (lockedUntil > nowSec) {
        const retryAfter = lockedUntil - nowSec;
        return new Response(JSON.stringify({
          error: `محاولات دخول فاشلة كثيرة. حاول مرة أخرى بعد ${Math.ceil(retryAfter / 60)} دقيقة.`,
          retry_after: retryAfter,
        }), {
          status: 429,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Retry-After": String(retryAfter), ...corsHeaders(origin) },
        });
      }
      const recordFailure = async () => {
        for (const { keyHash, limit } of attemptLimits) {
          await db.prepare(
            `INSERT INTO login_attempts (key_hash, failures, window_start, locked_until, updated_at)
             VALUES (?, 1, ?, 0, ?)
             ON CONFLICT(key_hash) DO UPDATE SET
               failures = CASE WHEN login_attempts.window_start <= ? - 900 THEN 1 ELSE login_attempts.failures + 1 END,
               window_start = CASE WHEN login_attempts.window_start <= ? - 900 THEN ? ELSE login_attempts.window_start END,
               locked_until = CASE
                 WHEN (CASE WHEN login_attempts.window_start <= ? - 900 THEN 1 ELSE login_attempts.failures + 1 END) >= ?
                 THEN ? + 900 ELSE login_attempts.locked_until END,
               updated_at = ?`
          ).bind(keyHash, nowSec, nowSec, nowSec, nowSec, nowSec, nowSec, limit, nowSec, nowSec).run();
        }
      };

      const localUser = identifier ? await db
        .prepare("SELECT * FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?")
        .bind(identifier, identifier)
        .first() : null;
      const verification = localUser
        ? await verifyPassword(pass, localUser.password_hash)
        : { ok: false, needsUpgrade: false };

      if (localUser && verification.ok && localUser.status === "pending") {
        return jsonResponse({ error: "حسابك بانتظار موافقة مدير الموقع. ستتمكن من تسجيل الدخول بعد اعتماد الطلب وتحديد دورك.", code: "account_pending" }, 403, origin);
      }
      if (localUser && verification.ok && localUser.status !== "active" && localUser.status !== "pending") {
        return jsonResponse({ error: "حسابك غير مفعّل. تواصل مع الإدارة لإذابة الثلج.", code: "account_disabled" }, 403, origin);
      }
      if (localUser && verification.ok && localUser.status === "active") {
        await db.prepare(`DELETE FROM login_attempts WHERE key_hash IN (${placeholders})`)
          .bind(...attemptKeys).run();
        if (verification.needsUpgrade) {
          await db.prepare("UPDATE users SET password_hash = ? WHERE id = ?")
            .bind(await hashPassword(pass), localUser.id).run();
        }
        const token = `d1_${crypto.randomUUID()}_${await sha256Hex(localUser.email + ":" + Date.now())}`;
        const tokenHash = await sha256Hex(token);
        const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
        if (normalizeRole(localUser.role) === "sheikh") {
          const inserted = await db.prepare(
            `INSERT INTO auth_sessions (user_id, token_hash, expires_at)
             SELECT ?, ?, ? WHERE NOT EXISTS (
               SELECT 1 FROM auth_sessions WHERE user_id = ? AND expires_at > ?
             )`
          ).bind(localUser.id, tokenHash, expiresAt, localUser.id, new Date().toISOString()).run();
          if (Number(inserted.meta?.changes || 0) === 0) {
            return jsonResponse({ error: "الحساب مسجل دخول بالفعل على جهاز آخر. سجّل الخروج من الجهاز الحالي أولاً." }, 409, origin);
          }
        } else {
          await db.prepare("INSERT INTO auth_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)")
            .bind(localUser.id, tokenHash, expiresAt).run();
        }
        return jsonResponse(
          {
            token,
            user: await (async () => {
              const roleKey = normalizeRole(localUser.role || "viewer");
              const role = await loadRole(db, roleKey).catch(() => null);
              return { id: localUser.id, name: localUser.name, email: localUser.email, username: localUser.username,
                role: roleKey, roleLabel: role?.label || roleKey,
                permissions: await effectivePermissions(db, localUser),
                hasAvatar: await (async () => {
                  await ensureAvatarColumns(db);
                  const r = await db.prepare("SELECT avatar_key FROM users WHERE id = ?").bind(localUser.id).first().catch(() => null);
                  return Boolean(r?.avatar_key);
                })(),
                mustChangePassword: Boolean(localUser.must_change_password) };
            })(),
          },
          200,
          origin
        );
      }
      await recordFailure();
      return jsonResponse({ error: "اسم المستخدم أو كلمة المرور غير صحيحة" }, 401, origin);
    }

    if (path === "/auth/me" && method === "GET") {
      const actor = await getD1SessionUser(db, request);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      let adminNoticeSeen = "";
      try {
        const row = await db.prepare("SELECT admin_notice_seen FROM users WHERE id = ?").bind(actor.id).first();
        adminNoticeSeen = String(row?.admin_notice_seen || "");
      } catch (_) { /* العمود يُنشأ عند أول تسجيل مشاهدة */ }
      await ensureAvatarColumns(db);
      const avatarRow = await db.prepare("SELECT avatar_key FROM users WHERE id = ?").bind(actor.id).first().catch(() => null);
      return jsonResponse({ id: actor.id, name: actor.name, email: actor.email, username: actor.username,
        role: actor.role, roleLabel: actor.roleLabel, permissions: actor.permissions, adminNoticeSeen,
        hasAvatar: Boolean(avatarRow?.avatar_key) }, 200, origin);
    }

    if (path === "/auth/admin-notice-seen" && method === "POST") {
      const actor = await getD1SessionUser(db, request);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      const b = await request.json().catch(() => ({}));
      const version = String(b.version || "").trim();
      if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(version)) {
        return jsonResponse({ error: "نسخة التنبيه غير صالحة." }, 400, origin);
      }
      try { await db.prepare("ALTER TABLE users ADD COLUMN admin_notice_seen TEXT DEFAULT ''").run(); } catch (_) {}
      await db.prepare("UPDATE users SET admin_notice_seen = ? WHERE id = ?").bind(version, actor.id).run();
      return jsonResponse({ ok: true, adminNoticeSeen: version }, 200, origin);
    }


    // صورة بروفايل المستخدم نفسه فقط: رفع/عرض/حذف، ولا يقدر أحد على صورة غيره.
    if (path === "/auth/avatar" && ["GET", "POST", "DELETE"].includes(method)) {
      const actor = await getD1SessionUser(db, request);
      if (!actor) return jsonResponse({ error: "سجّل الدخول أولاً." }, 401, origin);
      await ensureAvatarColumns(db);
      const current = await db.prepare("SELECT avatar_key, avatar_type FROM users WHERE id = ?")
        .bind(actor.id).first().catch(() => null);
      if (method === "GET") {
        if (!current?.avatar_key) return jsonResponse({ error: "لا توجد صورة بروفايل." }, 404, origin);
        if (!r2) return jsonResponse({ error: "خدمة الصور غير متاحة حالياً." }, 503, origin);
        const object = await r2.get(current.avatar_key);
        if (!object) return jsonResponse({ error: "صورة البروفايل غير موجودة." }, 404, origin);
        return new Response(object.body, { headers: {
          "Content-Type": AVATAR_IMAGE_TYPES[current.avatar_type] ? current.avatar_type : "application/octet-stream",
          "Content-Length": String(object.size),
          "Cache-Control": "private, no-store",
          "Content-Security-Policy": "sandbox",
          "X-Content-Type-Options": "nosniff",
          ...corsHeaders(origin),
        } });
      }
      if (method === "DELETE") {
        await db.prepare("UPDATE users SET avatar_key = '', avatar_type = '' WHERE id = ?").bind(actor.id).run();
        if (current?.avatar_key && r2) await r2.delete(current.avatar_key).catch(() => {});
        await writeAuditLog(db, request, "DELETE_AVATAR", actor.username || actor.email);
        return jsonResponse({ ok: true, hasAvatar: false }, 200, origin);
      }
      // POST: نفس صرامة صور البلاغات لكن بحد أصغر يناسب صورة بروفايل.
      if (!r2) return jsonResponse({ error: "خدمة رفع الصور غير متاحة حالياً." }, 503, origin);
      if (Number(request.headers.get("Content-Length") || 0) > AVATAR_MAX_BYTES + 64 * 1024) {
        return jsonResponse({ error: "حجم الصورة أكبر من 2 ميغابايت. اختر صورة أصغر." }, 413, origin);
      }
      const form = await request.formData().catch(() => null);
      const file = form?.get("image");
      if (!file || typeof file !== "object" || !file.size) {
        return jsonResponse({ error: "اختر صورة أولاً." }, 400, origin);
      }
      if (file.size > AVATAR_MAX_BYTES) {
        return jsonResponse({ error: "حجم الصورة أكبر من 2 ميغابايت. اختر صورة أصغر." }, 413, origin);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (bytes.byteLength > AVATAR_MAX_BYTES) {
        return jsonResponse({ error: "حجم الصورة أكبر من 2 ميغابايت. اختر صورة أصغر." }, 413, origin);
      }
      const type = detectFeedbackImageType(bytes);
      if (!AVATAR_IMAGE_TYPES[type]) {
        return jsonResponse({ error: "صورة البروفايل يجب أن تكون بصيغة JPG أو PNG أو WebP." }, 400, origin);
      }
      const dims = feedbackImageDimensions(bytes, type);
      if (!dims || dims[0] < 1 || dims[1] < 1 || dims[0] > AVATAR_MAX_SIDE ||
          dims[1] > AVATAR_MAX_SIDE || dims[0] * dims[1] > AVATAR_MAX_PIXELS) {
        return jsonResponse({ error: "أبعاد الصورة كبيرة جداً. اختر صورة عادية لا تتجاوز 2000×2000." }, 400, origin);
      }
      const key = `avatars/${actor.id}/${crypto.randomUUID()}.${AVATAR_IMAGE_TYPES[type]}`;
      await r2.put(key, bytes, { httpMetadata: { contentType: type, cacheControl: "private, no-store" } });
      try {
        await db.prepare("UPDATE users SET avatar_key = ?, avatar_type = ? WHERE id = ?")
          .bind(key, type, actor.id).run();
      } catch (error) {
        await r2.delete(key).catch(() => {});
        throw error;
      }
      if (current?.avatar_key && current.avatar_key !== key) {
        await r2.delete(current.avatar_key).catch(() => {});
      }
      await writeAuditLog(db, request, "UPDATE_AVATAR", actor.username || actor.email);
      return jsonResponse({ ok: true, hasAvatar: true }, 200, origin);
    }

    // إشعارات داخل تطبيق الإدارة: عدّادات الجديد حسب الصلاحية + تنبيهات المطوّر.
    // تظهر عند فتح التطبيق/تحديثه فقط؛ لا push والتلفون مقفل.
    if (path.startsWith("/admin/notifications")) {
      const actor = await getD1SessionUser(db, request).catch(() => null);
      if (!actor) return jsonResponse({ error: "سجّل الدخول أولاً." }, 401, origin);
      await ensureNotificationTables(db);
      const isDeveloperRecipient = hasPermission(actor, "app_releases.manage");
      if (path === "/admin/notifications" && method === "GET") {
        const state = await db.prepare(
          "SELECT feedback_seen_id, reviews_seen_id FROM user_notification_state WHERE user_id = ?"
        ).bind(actor.id).first().catch(() => null);
        const out = { feedback_new: 0, feedback_unseen: 0, reviews_pending: 0, reviews_unseen: 0,
          sheikh_questions_pending: 0, alerts_unread: 0, alerts: [],
          is_developer_recipient: isDeveloperRecipient,
          can_send_alert: canSendDeveloperAlert(actor) };
        if (isDeveloperRecipient) {
          await ensureAppFeedbackTables(db);
          await ensureAppReviewsTable(db);
          const fb = await db.prepare(
            "SELECT SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS new_count, SUM(CASE WHEN id > ? THEN 1 ELSE 0 END) AS unseen FROM app_feedback"
          ).bind(Number(state?.feedback_seen_id || 0)).first();
          out.feedback_new = Number(fb?.new_count || 0);
          out.feedback_unseen = Number(fb?.unseen || 0);
          const rv = await db.prepare(
            "SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending, SUM(CASE WHEN status = 'pending' AND id > ? THEN 1 ELSE 0 END) AS unseen FROM app_reviews"
          ).bind(Number(state?.reviews_seen_id || 0)).first();
          out.reviews_pending = Number(rv?.pending || 0);
          out.reviews_unseen = Number(rv?.unseen || 0);
          const unread = await db.prepare(
            `SELECT COUNT(*) AS count FROM developer_alerts a
             WHERE NOT EXISTS (SELECT 1 FROM developer_alert_reads r WHERE r.alert_id = a.id AND r.user_id = ?)`
          ).bind(actor.id).first();
          out.alerts_unread = Number(unread?.count || 0);
          const { results = [] } = await db.prepare(
            `SELECT a.id, a.sender_name, a.message, a.created_at,
                    EXISTS (SELECT 1 FROM developer_alert_reads r WHERE r.alert_id = a.id AND r.user_id = ?) AS is_read
             FROM developer_alerts a ORDER BY a.id DESC LIMIT 20`
          ).bind(actor.id).all();
          out.alerts = results.map((r) => ({ ...r, id: String(r.id), is_read: Boolean(r.is_read) }));
        }
        if (hasPermission(actor, "questions.moderate") || hasPermission(actor, "questions.answer")) {
          const q = await db.prepare(
            "SELECT COUNT(*) AS count FROM questions WHERE LOWER(COALESCE(status, 'pending')) = 'pending'"
          ).first().catch(() => null);
          out.sheikh_questions_pending = Number(q?.count || 0);
        }
        out.total_unseen = out.feedback_unseen + out.reviews_unseen + out.alerts_unread;
        return jsonResponse(out, 200, origin);
      }
      if (path === "/admin/notifications/seen" && method === "POST") {
        if (!isDeveloperRecipient) return jsonResponse({ error: "ليس لديك صلاحية إشعارات التطبيق." }, 403, origin);
        await ensureAppFeedbackTables(db);
        await ensureAppReviewsTable(db);
        const fb = await db.prepare("SELECT COALESCE(MAX(id), 0) AS max_id FROM app_feedback").first();
        const rv = await db.prepare("SELECT COALESCE(MAX(id), 0) AS max_id FROM app_reviews").first();
        await db.prepare(
          `INSERT INTO user_notification_state (user_id, feedback_seen_id, reviews_seen_id, updated_at)
           VALUES (?, ?, ?, datetime('now'))
           ON CONFLICT (user_id) DO UPDATE SET feedback_seen_id = excluded.feedback_seen_id,
             reviews_seen_id = excluded.reviews_seen_id, updated_at = datetime('now')`
        ).bind(actor.id, Number(fb?.max_id || 0), Number(rv?.max_id || 0)).run();
        return jsonResponse({ ok: true }, 200, origin);
      }
      if (path === "/admin/notifications/alert" && method === "POST") {
        if (!canSendDeveloperAlert(actor)) {
          return jsonResponse({ error: "تنبيه المطوّر متاح للمديرين فقط." }, 403, origin);
        }
        if (Number(request.headers.get("Content-Length") || 0) > 16 * 1024) {
          return jsonResponse({ error: "التنبيه كبير جداً." }, 413, origin);
        }
        const body = await request.json().catch(() => ({}));
        const message = String(body.message || "").trim();
        if (message.length < 3 || message.length > 500) {
          return jsonResponse({ error: "اكتب التنبيه في 3 إلى 500 حرف." }, 400, origin);
        }
        // حد ضد الإزعاج كنمط تذكير الشيخ: تنبيه واحد في الساعة لكل مرسِل.
        const last = await db.prepare(
          "SELECT id FROM developer_alerts WHERE sender_id = ? AND created_at > datetime('now', '-1 hour') LIMIT 1"
        ).bind(actor.id).first();
        if (last) {
          return jsonResponse({ error: "أرسلت تنبيهاً خلال الساعة الماضية. انتظر قليلاً قبل إرسال تنبيه آخر." }, 429, origin);
        }
        const result = await db.prepare(
          "INSERT INTO developer_alerts (sender_id, sender_name, message) VALUES (?, ?, ?)"
        ).bind(actor.id, String(actor.name || actor.username || "").slice(0, 80), message).run();
        await writeAuditLog(db, request, "DEVELOPER_ALERT", message.slice(0, 200));
        queueAdminPush(context, sendAdminPush(db, env, {
          title: "تنبيه للمطوّر",
          body: message.slice(0, 160),
          data: { type: "developer_alert", section: "developer", alert_id: result.meta.last_row_id },
          permissions: ["app_releases.manage"],
          excludeUserId: actor.id,
        }));
        return jsonResponse({ ok: true, id: String(result.meta.last_row_id) }, 201, origin);
      }
      if (path === "/admin/notifications/alerts/read" && method === "POST") {
        if (!isDeveloperRecipient) return jsonResponse({ error: "ليس لديك صلاحية إشعارات التطبيق." }, 403, origin);
        await db.prepare(
          `INSERT OR IGNORE INTO developer_alert_reads (alert_id, user_id)
           SELECT id, ? FROM developer_alerts`
        ).bind(actor.id).run();
        return jsonResponse({ ok: true }, 200, origin);
      }
      if (path === "/admin/notifications/push-token" && ["POST", "DELETE"].includes(method)) {
        await ensureAdminPushTable(db);
        const token = String((await request.json().catch(() => ({}))).registration_token || "").trim();
        if (token.length < 20 || token.length > 4096 || /\s/.test(token)) {
          return jsonResponse({ error: "رمز الجهاز غير صالح." }, 400, origin);
        }
        if (method === "POST") {
          await db.prepare(`INSERT INTO admin_push_devices (registration_token, user_id, platform, updated_at)
            VALUES (?, ?, 'android', datetime('now'))
            ON CONFLICT(registration_token) DO UPDATE SET user_id = excluded.user_id, updated_at = datetime('now')`)
            .bind(token, actor.id).run();
        } else {
          await db.prepare("DELETE FROM admin_push_devices WHERE user_id = ? AND registration_token = ?")
            .bind(actor.id, token).run();
        }
        return jsonResponse({ ok: true }, 200, origin);
      }
      if (path === "/admin/notifications/push-test" && method === "POST") {
        const result = await sendAdminPush(db, env, {
          title: "اختبار إشعارات الإدارة",
          body: "إشعارات تطبيق الإدارة تعمل على هذا الجهاز.",
          data: { type: "test", section: "overview" },
          onlyUserId: actor.id,
        }).catch(() => ({ registered: 0, accepted: 0, failures: ["service_account_or_oauth_error"] }));
        return jsonResponse(result, 200, origin);
      }
      return jsonResponse({ error: "الطريقة غير مدعومة." }, 405, origin);
    }

    if (path === "/auth/change-password" && method === "POST") {
      const actor = await getD1SessionUser(db, request);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      const b = await request.json().catch(() => ({}));
      if (!passwordPolicyOk(String(b.newPassword || ""))) {
        return jsonResponse({ error: "كلمة المرور يجب ألا تقل عن 8 أحرف وتحتوي على حرف كبير ورقم." }, 400, origin);
      }
      const user = await db.prepare("SELECT password_hash FROM users WHERE id = ?").bind(actor.id).first();
      const verification = user
        ? await verifyPassword(String(b.currentPassword || ""), user.password_hash)
        : { ok: false };
      if (!user || !verification.ok) {
        return jsonResponse({ error: "كلمة المرور الحالية غير صحيحة" }, 401, origin);
      }
      await db.prepare("UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?")
        .bind(await hashPassword(String(b.newPassword)), actor.id).run();
      const currentToken = String(request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
      await db.prepare("DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ?")
        .bind(actor.id, await sha256Hex(currentToken)).run();
      await writeAuditLog(db, request, "CHANGE_PASSWORD", actor.username || actor.email);
      return jsonResponse({ ok: true }, 200, origin);
    }


    if (path === "/auth/invite" && method === "GET") {
      await ensureAdminInvitesTable(db);
      const token = String(url.searchParams.get("token") || "").trim();
      if (!token) return jsonResponse({ error: "رابط الدعوة غير صالح." }, 400, origin);
      const invite = await db.prepare("SELECT * FROM admin_invites WHERE token_hash = ?")
        .bind(await sha256Hex(token)).first();
      if (!invite || invite.revoked_at || invite.used_at) {
        return jsonResponse({ error: "رابط الدعوة غير صالح أو تم استخدامه من قبل." }, 404, origin);
      }
      if (new Date(invite.expires_at).getTime() <= Date.now()) {
        return jsonResponse({ error: "انتهت صلاحية رابط الدعوة. اطلب رابطاً جديداً من مدير الموقع." }, 410, origin);
      }
      return jsonResponse({ valid: true, intendedUsername: invite.intended_username || "", expiresAt: invite.expires_at }, 200, origin);
    }

    if (path === "/auth/invite/register" && method === "POST") {
      await ensureAdminInvitesTable(db);
      const b = await request.json().catch(() => ({}));
      const token = String(b.token || "").trim();
      const name = String(b.name || "").trim().slice(0, 80);
      const username = normalizeUsername(b.username);
      const password = String(b.password || "");
      if (!token || name.length < 2) return jsonResponse({ error: "الاسم ورابط الدعوة مطلوبان." }, 400, origin);
      if (!isValidUsername(username)) return jsonResponse({ error: USERNAME_HINT }, 400, origin);
      if (!passwordPolicyOk(password)) return jsonResponse({ error: "كلمة المرور يجب ألا تقل عن 8 أحرف وتحتوي على حرف كبير ورقم." }, 400, origin);
      const invite = await db.prepare("SELECT * FROM admin_invites WHERE token_hash = ?")
        .bind(await sha256Hex(token)).first();
      if (!invite || invite.revoked_at || invite.used_at) {
        return jsonResponse({ error: "رابط الدعوة غير صالح أو تم استخدامه من قبل." }, 404, origin);
      }
      if (new Date(invite.expires_at).getTime() <= Date.now()) {
        return jsonResponse({ error: "انتهت صلاحية رابط الدعوة. اطلب رابطاً جديداً من مدير الموقع." }, 410, origin);
      }
      if (invite.intended_username && invite.intended_username !== username) {
        return jsonResponse({ error: "هذه الدعوة مقفولة على اسم مستخدم أو رقم هاتف محدد؛ أدخل الاسم نفسه الذي أرسله لك مدير الموقع." }, 403, origin);
      }
      const email = username.includes("@") ? username : `${username.replace(/^\+/, "")}@dsacms.local`;
      const existing = await db.prepare("SELECT id FROM users WHERE LOWER(username) = ? OR LOWER(email) = ?")
        .bind(username, email).first();
      if (existing) return jsonResponse({ error: "اسم المستخدم هذا مستخدم مسبقاً؛ اختر اسماً آخر أو رقم هاتفك." }, 409, origin);
      const claim = await db.prepare(
        "UPDATE admin_invites SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL"
      ).bind(new Date().toISOString(), invite.id).run();
      if (Number(claim.meta?.changes || 0) === 0) {
        return jsonResponse({ error: "رابط الدعوة تم استخدامه من قبل." }, 409, origin);
      }
      try {
        const result = await db.prepare(
          "INSERT INTO users (name, email, username, password_hash, role, status) VALUES (?, ?, ?, ?, 'viewer', 'pending')"
        ).bind(name, email, username, await hashPassword(password)).run();
        await db.prepare("UPDATE admin_invites SET used_by_user_id = ? WHERE id = ?")
          .bind(result.meta.last_row_id, invite.id).run();
        await db.prepare("INSERT INTO audit_logs (action, actor, details) VALUES (?, ?, ?)")
          .bind("INVITE_REGISTER", username, name).run();
        return jsonResponse({ ok: true, pending: true }, 201, origin);
      } catch (_) {
        await db.prepare("UPDATE admin_invites SET used_at = NULL WHERE id = ?").bind(invite.id).run();
        return jsonResponse({ error: "تعذر إنشاء الحساب. تحقق من البيانات وحاول مرة أخرى." }, 409, origin);
      }
    }

    // إدارة الأدوار (مدمجة ومخصصة) — لمدير النظام فقط
    const roleKeyPath = path.match(/^\/auth\/roles\/([a-z0-9_]+)$/)?.[1];
    if (path === "/auth/roles" || roleKeyPath) {
      await ensureRolesTable(db);
      const actor = await getD1SessionUser(db, request);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      if (!hasPermission(actor, "users.manage")) return jsonResponse({ error: "forbidden" }, 403, origin);
      const cleanPermissions = (value) => Array.isArray(value)
        ? [...new Set(value.filter((x) => ALL_PERMISSIONS.includes(x)))] : null;
      if (path === "/auth/roles" && method === "GET") {
        const { results } = await db.prepare("SELECT key, label, permissions, is_builtin FROM roles ORDER BY is_builtin DESC, label ASC").all();
        const roles = [];
        for (const row of results || []) {
          let permissions = [];
          try { permissions = JSON.parse(row.permissions || "[]"); } catch (_) {}
          const assigned = await db.prepare("SELECT COUNT(*) AS count FROM users WHERE LOWER(COALESCE(role, '')) = ?").bind(row.key).first();
          roles.push({ key: row.key, label: row.label, is_builtin: Boolean(row.is_builtin),
            permissions: row.key === "admin" ? [...ALL_PERMISSIONS] : permissions,
            assigned_users: Number(assigned?.count || 0) });
        }
        return jsonResponse({ roles, all_permissions: ALL_PERMISSIONS }, 200, origin);
      }
      if (path === "/auth/roles" && method === "POST") {
        const b = await request.json().catch(() => ({}));
        const label = String(b.label || "").trim().slice(0, 60);
        const permissions = cleanPermissions(b.permissions);
        if (label.length < 2) return jsonResponse({ error: "اكتب اسماً عربياً واضحاً للدور." }, 400, origin);
        if (!permissions) return jsonResponse({ error: "اختر صلاحيات الدور." }, 400, origin);
        if (permissions.includes("users.manage") && b.confirm_users_manage !== true) {
          return jsonResponse({ error: "هذا الدور سيقدر على إدارة المستخدمين والدعوات والأدوار. أكّد المنح صراحة أولاً.", code: "CONFIRM_USERS_MANAGE" }, 400, origin);
        }
        const duplicate = await db.prepare("SELECT key FROM roles WHERE label = ?").bind(label).first();
        if (duplicate) return jsonResponse({ error: "يوجد دور بهذا الاسم مسبقاً." }, 409, origin);
        const key = `role_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
        await db.prepare("INSERT INTO roles (key, label, permissions, is_builtin) VALUES (?, ?, ?, 0)")
          .bind(key, label, JSON.stringify(permissions)).run();
        await writeAuditLog(db, request, "CREATE_ROLE", `${label} (${key})`);
        return jsonResponse({ key, label, permissions, is_builtin: false, assigned_users: 0 }, 201, origin);
      }
      if (roleKeyPath && method === "PATCH") {
        if (roleKeyPath === "admin") return jsonResponse({ error: "صلاحيات مدير النظام (المالك) ثابتة ولا تُعدّل." }, 403, origin);
        const existing = await loadRole(db, roleKeyPath);
        if (!existing) return jsonResponse({ error: "الدور غير موجود." }, 404, origin);
        const b = await request.json().catch(() => ({}));
        const label = b.label !== undefined ? String(b.label).trim().slice(0, 60) : existing.label;
        const permissions = b.permissions !== undefined ? cleanPermissions(b.permissions) : existing.permissions;
        if (label.length < 2) return jsonResponse({ error: "اكتب اسماً عربياً واضحاً للدور." }, 400, origin);
        if (!permissions) return jsonResponse({ error: "اختر صلاحيات الدور." }, 400, origin);
        if (permissions.includes("users.manage") && !existing.permissions.includes("users.manage") && b.confirm_users_manage !== true) {
          return jsonResponse({ error: "هذا الدور سيقدر على إدارة المستخدمين والدعوات والأدوار. أكّد المنح صراحة أولاً.", code: "CONFIRM_USERS_MANAGE" }, 400, origin);
        }
        await db.prepare("UPDATE roles SET label = ?, permissions = ?, updated_at = datetime('now') WHERE key = ?")
          .bind(label, JSON.stringify(permissions), roleKeyPath).run();
        await writeAuditLog(db, request, "UPDATE_ROLE", `${label} (${roleKeyPath})`);
        return jsonResponse({ key: roleKeyPath, label, permissions, is_builtin: existing.is_builtin }, 200, origin);
      }
      if (roleKeyPath && method === "DELETE") {
        const existing = await loadRole(db, roleKeyPath);
        if (!existing) return jsonResponse({ error: "الدور غير موجود." }, 404, origin);
        if (existing.is_builtin) return jsonResponse({ error: "الأدوار المدمجة لا تُحذف؛ عدّل صلاحياتها إن احتجت." }, 403, origin);
        const assigned = await db.prepare("SELECT COUNT(*) AS count FROM users WHERE LOWER(COALESCE(role, '')) = ?").bind(roleKeyPath).first();
        if (Number(assigned?.count || 0) > 0) {
          return jsonResponse({ error: `الدور مسند إلى ${assigned.count} مستخدم؛ انقلهم لدور آخر قبل الحذف.` }, 409, origin);
        }
        await db.prepare("DELETE FROM roles WHERE key = ?").bind(roleKeyPath).run();
        await writeAuditLog(db, request, "DELETE_ROLE", `${existing.label} (${roleKeyPath})`);
        return jsonResponse({ ok: true }, 200, origin);
      }
      return jsonResponse({ error: "الطريقة غير مدعومة." }, 405, origin);
    }

    if (path === "/auth/invites" && ["GET", "POST"].includes(method)) {
      await ensureAdminInvitesTable(db);
      const actor = await getD1SessionUser(db, request);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      if (!hasPermission(actor, "users.manage")) return jsonResponse({ error: "forbidden" }, 403, origin);
      if (method === "GET") {
        const { results } = await db.prepare(
          "SELECT id, intended_username, expires_at, used_at, used_by_user_id, revoked_at, created_at FROM admin_invites ORDER BY id DESC LIMIT 20"
        ).all();
        return jsonResponse(results || [], 200, origin);
      }
      const b = await request.json().catch(() => ({}));
      const intendedUsername = normalizeUsername(b.username);
      if (intendedUsername && !isValidUsername(intendedUsername)) {
        return jsonResponse({ error: `اسم القفل غير صالح. ${USERNAME_HINT}` }, 400, origin);
      }
      const token = randomInviteToken();
      const expiresAt = new Date(Date.now() + 48 * 3600000).toISOString();
      const result = await db.prepare(
        "INSERT INTO admin_invites (token_hash, intended_username, created_by, expires_at) VALUES (?, ?, ?, ?)"
      ).bind(await sha256Hex(token), intendedUsername, actor.id, expiresAt).run();
      await writeAuditLog(db, request, "CREATE_INVITE", intendedUsername || "open");
      return jsonResponse({
        id: result.meta.last_row_id,
        inviteUrl: `https://mohamedalahadi.com/invite?token=${encodeURIComponent(token)}`,
        intendedUsername,
        expiresAt,
      }, 201, origin);
    }

    const inviteId = path.match(/^\/auth\/invites\/(\d+)$/)?.[1];
    if (inviteId && method === "DELETE") {
      await ensureAdminInvitesTable(db);
      const actor = await getD1SessionUser(db, request);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      if (!hasPermission(actor, "users.manage")) return jsonResponse({ error: "forbidden" }, 403, origin);
      await db.prepare("UPDATE admin_invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL")
        .bind(new Date().toISOString(), inviteId).run();
      await writeAuditLog(db, request, "REVOKE_INVITE", inviteId);
      return jsonResponse({ ok: true }, 200, origin);
    }

    // استثناءات صلاحيات حساب بعينه (منح/سحب فردي فوق الدور) — لمدير النظام فقط
    const userPermsId = path.match(/^\/auth\/users\/(\d+)\/permissions$/)?.[1];
    if (userPermsId && ["GET", "PUT"].includes(method)) {
      const actor = await getD1SessionUser(db, request);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      if (!hasPermission(actor, "users.manage")) return jsonResponse({ error: "forbidden" }, 403, origin);
      const target = await db.prepare("SELECT id, name, username, role, status FROM users WHERE id = ?").bind(userPermsId).first();
      if (!target) return jsonResponse({ error: "المستخدم غير موجود" }, 404, origin);
      const role = await loadRole(db, target.role);
      if (method === "GET") {
        const overrides = await loadUserOverrides(db, target.id);
        return jsonResponse({ user: { ...target, role: normalizeRole(target.role), roleLabel: role?.label || target.role },
          role_permissions: role?.permissions || [], granted: overrides.granted, revoked: overrides.revoked,
          effective_permissions: await effectivePermissions(db, target), all_permissions: ALL_PERMISSIONS }, 200, origin);
      }
      if (normalizeRole(target.role) === "admin") {
        return jsonResponse({ error: "صلاحيات حساب مدير النظام (المالك) ثابتة كاملة ولا تُعدّل ولا تُسحب." }, 403, origin);
      }
      const b = await request.json().catch(() => ({}));
      const clean = (v) => Array.isArray(v) ? [...new Set(v.filter((x) => ALL_PERMISSIONS.includes(x)))] : null;
      const granted = clean(b.granted);
      const revoked = clean(b.revoked);
      if (!granted || !revoked) return jsonResponse({ error: "أرسل قوائم المنح والسحب." }, 400, origin);
      if (granted.some((x) => revoked.includes(x))) return jsonResponse({ error: "الصلاحية الواحدة لا تكون ممنوحة ومسحوبة معاً." }, 400, origin);
      const before = await loadUserOverrides(db, target.id);
      if (granted.includes("users.manage") && !before.granted.includes("users.manage") &&
          !(role?.permissions || []).includes("users.manage") && b.confirm_users_manage !== true) {
        return jsonResponse({ error: "ستمنح هذا الحساب إدارة المستخدمين والدعوات والأدوار. أكّد المنح صراحة أولاً.", code: "CONFIRM_USERS_MANAGE" }, 400, origin);
      }
      await ensureUserPermissionsTable(db);
      await db.prepare(`INSERT INTO user_permissions (user_id, granted, revoked, updated_at) VALUES (?, ?, ?, datetime('now'))
        ON CONFLICT(user_id) DO UPDATE SET granted = excluded.granted, revoked = excluded.revoked, updated_at = datetime('now')`)
        .bind(target.id, JSON.stringify(granted), JSON.stringify(revoked)).run();
      await writeAuditLog(db, request, "UPDATE_USER_PERMISSIONS", `${target.username}: +${granted.join(",")} -${revoked.join(",")}`);
      return jsonResponse({ ok: true, granted, revoked, effective_permissions: await effectivePermissions(db, target) }, 200, origin);
    }

    const usersBasePath = path === "/auth/users" || path === "/users";
    const userId = usersBasePath ? null : path.match(/^\/(?:auth\/)?users\/([^/]+)$/)?.[1];
    if (usersBasePath || (userId && ["PUT", "PATCH", "DELETE"].includes(method))) {
      const actor = await getD1SessionUser(db, request);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      if (!hasPermission(actor, "users.manage")) return jsonResponse({ error: "forbidden" }, 403, origin);
      if (method === "GET" && usersBasePath) {
        await ensureUserPermissionsTable(db);
        const { results } = await db.prepare(
          `SELECT u.id, u.name, u.email, u.username, u.role, u.status, u.created_at,
                  COALESCE(up.granted, '[]') AS granted_permissions, COALESCE(up.revoked, '[]') AS revoked_permissions
           FROM users u LEFT JOIN user_permissions up ON up.user_id = u.id ORDER BY u.id ASC`).all();
        return jsonResponse((results || []).map((u) => ({ ...u, role: normalizeRole(u.role) })), 200, origin);
      }
      if (method === "POST" && usersBasePath) {
        const b = await request.json().catch(() => ({}));
        const username = String(b.username || b.email || "").trim().toLowerCase();
        const password = String(b.password || "");
        const email = String(b.email || (username.includes("@") ? username : `${username}@dsacms.local`)).trim().toLowerCase();
        const newRole = b.role ? normalizeRole(b.role) : "manager";
        if (!(await loadRole(db, newRole))) return jsonResponse({ error: "الدور المحدد غير موجود." }, 400, origin);
        if (!username || !passwordPolicyOk(password)) {
          return jsonResponse({ error: "كلمة المرور يجب ألا تقل عن 8 أحرف وتحتوي على حرف كبير ورقم." }, 400, origin);
        }
        const duplicate = await db.prepare("SELECT id FROM users WHERE LOWER(username) = ? OR LOWER(email) = ?")
          .bind(username, email).first();
        if (duplicate) return jsonResponse({ error: "اسم المستخدم أو البريد مستخدم مسبقاً" }, 409, origin);
        try {
          const result = await db.prepare("INSERT INTO users (name, email, username, password_hash, role, status) VALUES (?, ?, ?, ?, ?, 'active')")
            .bind(String(b.name || username), email, username, await hashPassword(password), newRole).run();
          const created = await db.prepare("SELECT id, name, email, username, role, status FROM users WHERE id = ?").bind(result.meta.last_row_id).first();
          await writeAuditLog(db, request, "CREATE_USER", username);
          return jsonResponse(created, 201, origin);
        } catch (_) { return jsonResponse({ error: "اسم المستخدم أو البريد مستخدم مسبقاً" }, 409, origin); }
      }
      if (userId && method === "DELETE") {
        if (String(actor.id) === decodeURIComponent(userId)) return jsonResponse({ error: "لا يمكنك حذف حسابك الحالي." }, 403, origin);
        const target = await db.prepare("SELECT id, role, status FROM users WHERE id = ?").bind(decodeURIComponent(userId)).first();
        if (!target) return jsonResponse({ error: "المستخدم غير موجود" }, 404, origin);
        if (normalizeRole(target.role) === "admin" && target.status === "active" &&
            (await countOtherActiveAdmins(db, target.id)) === 0) {
          return jsonResponse({ error: "لا يمكن حذف آخر مدير نظام نشط في الموقع." }, 403, origin);
        }
        await db.prepare("DELETE FROM users WHERE id = ?").bind(decodeURIComponent(userId)).run();
        await db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").bind(decodeURIComponent(userId)).run();
        await writeAuditLog(db, request, "DELETE_USER", userId);
        return jsonResponse({ ok: true }, 200, origin);
      }
      if (userId && ["PUT", "PATCH"].includes(method)) {
        const b = await request.json().catch(() => ({}));
        if (b.role && !(await loadRole(db, b.role))) return jsonResponse({ error: "الدور المحدد غير موجود." }, 400, origin);
        if (b.status && !["active", "pending", "inactive"].includes(String(b.status))) return jsonResponse({ error: "حالة المستخدم غير صالحة." }, 400, origin);
        const existing = await db.prepare("SELECT * FROM users WHERE id = ?").bind(decodeURIComponent(userId)).first();
        if (!existing) return jsonResponse({ error: "المستخدم غير موجود" }, 404, origin);
        const nextRole = b.role ? normalizeRole(b.role) : normalizeRole(existing.role);
        const nextStatus = b.status ?? existing.status;
        if (existing.status === "pending" && nextStatus === "active" && nextRole === "viewer") {
          return jsonResponse({ error: "حدد دور المستخدم قبل اعتماد طلب الانضمام." }, 400, origin);
        }
        // لا يغيّر المستخدم دور نفسه ولا يعطّل حسابه من إدارة المستخدمين
        if (String(actor.id) === String(existing.id) &&
            (nextRole !== normalizeRole(existing.role) || nextStatus !== existing.status)) {
          return jsonResponse({ error: "لا يمكنك تغيير دور حسابك أو تعطيله بنفسك." }, 403, origin);
        }
        // حماية آخر مدير نظام نشط من التنزيل أو التعطيل
        if (normalizeRole(existing.role) === "admin" && existing.status === "active" &&
            (nextRole !== "admin" || nextStatus !== "active") &&
            (await countOtherActiveAdmins(db, existing.id)) === 0) {
          return jsonResponse({ error: "لا يمكن تنزيل أو تعطيل آخر مدير نظام نشط في الموقع." }, 403, origin);
        }
        const nextUsername = normalizeUsername(b.username ?? existing.username);
        const nextEmail = String(b.email ?? existing.email).trim().toLowerCase();
        const duplicate = await db.prepare("SELECT id FROM users WHERE id != ? AND (LOWER(username) = ? OR LOWER(email) = ?)")
          .bind(existing.id, nextUsername, nextEmail).first();
        if (duplicate) return jsonResponse({ error: "اسم المستخدم أو البريد مستخدم مسبقاً" }, 409, origin);
        if (b.password && !passwordPolicyOk(String(b.password))) {
          return jsonResponse({ error: "كلمة المرور يجب ألا تقل عن 8 أحرف وتحتوي على حرف كبير ورقم." }, 400, origin);
        }
        const passwordHash = b.password ? await hashPassword(String(b.password)) : existing.password_hash;
        await db.prepare("UPDATE users SET name = ?, email = ?, username = ?, role = ?, status = ?, password_hash = ? WHERE id = ?")
          .bind(b.name ?? existing.name, nextEmail, nextUsername, b.role ? nextRole : existing.role, nextStatus, passwordHash, existing.id).run();
        if (b.password || nextRole !== normalizeRole(existing.role) || nextStatus !== existing.status) await db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").bind(existing.id).run();
        const updated = await db.prepare("SELECT id, name, email, username, role, status FROM users WHERE id = ?").bind(existing.id).first();
        await writeAuditLog(db, request, "UPDATE_USER", userId);
        return jsonResponse(updated, 200, origin);
      }
    }

    if (path.startsWith("/questions/sheikh")) {
      const actor = await getD1SessionUser(db, request).catch(() => null);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      const canAnswerQuestions = hasPermission(actor, "questions.answer");
      if (!canAnswerQuestions && !hasPermission(actor, "questions.moderate")) return jsonResponse({ error: "forbidden" }, 403, origin);


      if (path === "/questions/sheikh/remind" && method === "POST") {
        if (!hasPermission(actor, "users.manage")) return jsonResponse({ error: "تذكير الشيخ متاح لمدير النظام فقط." }, 403, origin);
        const pendingRow = await db.prepare("SELECT COUNT(*) AS total FROM questions WHERE LOWER(status) = 'pending'").first();
        const pendingCount = Number(pendingRow?.total || 0);
        if (!pendingCount) return jsonResponse({ ok: false, error: "لا توجد أسئلة معلقة حالياً، فلا حاجة للتذكير." }, 400, origin);
        const last = await db.prepare(
          "SELECT created_at FROM audit_logs WHERE action = 'SHEIKH_REMINDER' AND created_at > datetime('now', '-1 hour') ORDER BY id DESC LIMIT 1"
        ).first().catch(() => null);
        if (last) return jsonResponse({ ok: false, error: "أُرسل تذكير خلال الساعة الماضية. انتظر قليلاً قبل إرسال تذكير آخر." }, 429, origin);
        const result = await sendQuestionPush(db, env, { id: "reminder" }, null, false, {
          title: "تذكير بالأسئلة",
          body: pendingCount === 1 ? "لديك سؤال واحد بانتظار الإجابة." : `لديك ${pendingCount} أسئلة بانتظار الإجابة.`,
          pendingCount,
        }).catch((error) => {
          console.warn("Sheikh reminder push failed", error?.message || "unknown error");
          return { registered: 0, accepted: 0, failures: ["service_account_or_oauth_error"] };
        });
        await writeAuditLog(db, request, "SHEIKH_REMINDER", `pending=${pendingCount} registered=${result.registered} accepted=${result.accepted}`).catch(() => {});
        return jsonResponse({ ok: result.accepted > 0, pendingCount, ...result }, 200, origin);
      }
      if (path === "/questions/sheikh/push-token" && method === "POST") {
        if (!canAnswerQuestions) return jsonResponse({ error: "forbidden" }, 403, origin);
        const token = String((await request.json().catch(() => ({}))).registration_token || "").trim();
        if (token.length < 20 || token.length > 4096 || /\s/.test(token)) return jsonResponse({ error: "رمز الجهاز غير صالح." }, 400, origin);
        await db.prepare(`INSERT INTO sheikh_push_devices (user_id, registration_token, updated_at) VALUES (?, ?, datetime('now'))
          ON CONFLICT(registration_token) DO UPDATE SET user_id = excluded.user_id, updated_at = datetime('now')`)
          .bind(actor.id, token).run();
        return jsonResponse({ ok: true }, 200, origin);
      }
      if (path === "/questions/sheikh/push-token" && method === "DELETE") {
        if (!canAnswerQuestions) return jsonResponse({ error: "forbidden" }, 403, origin);
        const token = String((await request.json().catch(() => ({}))).registration_token || "").trim();
        await db.prepare("DELETE FROM sheikh_push_devices WHERE user_id = ? AND registration_token = ?").bind(actor.id, token).run();
        return jsonResponse({ ok: true }, 200, origin);
      }
      if (path === "/questions/sheikh/test-notification" && method === "POST") {
        if (!canAnswerQuestions) return jsonResponse({ error: "forbidden" }, 403, origin);
        const result = await sendQuestionPush(db, env, { id: "test" }, actor.id, true).catch((error) => {
          console.warn("FCM test failed", error?.message || "unknown error");
          return { registered: 0, accepted: 0, failures: ["service_account_or_oauth_error"] };
        });
        return jsonResponse(result, 200, origin);
      }
      const audioUpload = path.match(/^\/questions\/sheikh\/(\d+)\/answer-audio$/);
      if (audioUpload && method === "PUT") {
        if (!canAnswerQuestions) return jsonResponse({ error: "forbidden" }, 403, origin);
        const audioTypes = {
          mp3: ["audio/mpeg", "audio/mp3"], m4a: ["audio/mp4", "audio/x-m4a"],
          aac: ["audio/aac", "audio/x-aac"], wav: ["audio/wav", "audio/x-wav"],
          ogg: ["audio/ogg", "application/ogg"], oga: ["audio/ogg", "application/ogg"], opus: ["audio/opus", "audio/ogg"],
          webm: ["audio/webm"],
          flac: ["audio/flac", "audio/x-flac"], "3gp": ["audio/3gpp", "video/3gpp"],
        };
        const ext = String(url.searchParams.get("ext") || "").toLowerCase();
        const contentType = String(request.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
      const size = Number(request.headers.get("Content-Length") || request.headers.get("X-App-File-Size") || 0);
        const r2 = getR2Binding(env);
        if (!audioTypes[ext]) return jsonResponse({ error: "صيغة الصوت غير مدعومة. استخدم MP3 أو M4A أو AAC أو WAV أو OGG أو OPUS أو FLAC أو 3GP." }, 415, origin);
        if (!audioTypes[ext].includes(contentType)) return jsonResponse({ error: "نوع الملف لا يطابق امتداد الصوت." }, 415, origin);
        if (size > 20 * 1024 * 1024) return jsonResponse({ error: "الحد الأقصى لملف الصوت 20 ميجابايت." }, 413, origin);
        if (!r2) return jsonResponse({ error: "تخزين R2 غير مربوط في إعدادات Cloudflare." }, 503, origin);
        const questionId = audioUpload[1];
        const exists = await db.prepare("SELECT id FROM questions WHERE id = ?").bind(questionId).first();
        if (!exists) return jsonResponse({ error: "السؤال غير موجود." }, 404, origin);
        const bytes = await request.arrayBuffer();
        if (!bytes.byteLength || bytes.byteLength > 20 * 1024 * 1024) return jsonResponse({ error: "ملف الصوت فارغ أو أكبر من 20 ميجابايت." }, bytes.byteLength ? 413 : 400, origin);
        const key = `questions/answers/${questionId}/${crypto.randomUUID()}.${ext}`;
        await r2.put(key, bytes, { httpMetadata: { contentType } });
        return jsonResponse({ ok: true, key, fileUrl: `${url.origin}/api/media/${key}` }, 201, origin);
      }
      if (path === "/questions/sheikh/pending" && method === "GET") {
        const { results = [] } = await db.prepare("SELECT id, asker_name, category, question, answer, answer_audio_url, status, created_at, answered_at FROM questions WHERE LOWER(status) = 'pending' ORDER BY id DESC LIMIT 200").all();
        return jsonResponse(results.map((row) => ({ ...row, id: String(row.id), question_text: row.question, answer_text: row.answer })), 200, origin);
      }
      if (path === "/questions/sheikh/answered" && method === "GET") {
        const { results = [] } = await db.prepare("SELECT id, asker_name, category, question, answer, answer_audio_url, status, created_at, answered_at FROM questions WHERE LOWER(status) = 'answered' ORDER BY id DESC LIMIT 200").all();
        return jsonResponse(results.map((row) => ({ ...row, id: String(row.id), question_text: row.question, answer_text: row.answer })), 200, origin);
      }
      if (path === "/questions/sheikh/archived" && method === "GET") {
        const { results = [] } = await db.prepare("SELECT id, asker_name, category, question, answer, answer_audio_url, status, created_at, answered_at FROM questions WHERE LOWER(status) = 'archived' ORDER BY id DESC LIMIT 200").all();
        return jsonResponse(results.map((row) => ({ ...row, id: String(row.id), question_text: row.question, answer_text: row.answer })), 200, origin);
      }
      const questionPath = path.match(/^\/questions\/sheikh\/(\d+)(?:\/(answer|edit|archive|restore|reject|category))?$/);
      if (questionPath) {
        const [, id, action] = questionPath;
        if (method === "DELETE" && !action) {
          const result = await db.prepare("DELETE FROM questions WHERE id = ?").bind(id).run();
          if (Number(result.meta?.changes || 0) === 0) return jsonResponse({ error: "السؤال غير موجود." }, 404, origin);
          return jsonResponse({ ok: true }, 200, origin);
        }
        if (method === "GET" && !action) {
          const row = await db.prepare("SELECT id, asker_name, category, question, answer, answer_audio_url, status, created_at, answered_at FROM questions WHERE id = ?").bind(id).first();
          if (!row) return jsonResponse({ error: "السؤال غير موجود." }, 404, origin);
          return jsonResponse({ ...row, id: String(row.id), question_text: row.question, answer_text: row.answer }, 200, origin);
        }
        if (method === "PATCH" && ["answer", "edit"].includes(action)) {
          if (!canAnswerQuestions) return jsonResponse({ error: "forbidden" }, 403, origin);
          const body = await request.json().catch(() => ({}));
          const answer = String(body.answer_text ?? body.answer ?? "").trim();
          const hasAudioField = Object.prototype.hasOwnProperty.call(body, "answer_audio_url");
          const rawAudioUrl = hasAudioField ? body.answer_audio_url : null;
           const normalizedAudioUrl = rawAudioUrl == null ? "" : String(rawAudioUrl).trim();
          const audioUrl = ["", "null", "undefined"].includes(normalizedAudioUrl.toLowerCase())
           ? ""
  : normalizedAudioUrl;          if ((answer.length < 2 && !audioUrl) || answer.length > 10000) return jsonResponse({ error: "اكتب إجابة أو أرفق تسجيلاً صوتياً." }, 400, origin);
          if (audioUrl) {
            const parsedAudioUrl = new URL(audioUrl, url.origin);
            if (parsedAudioUrl.origin !== url.origin || !parsedAudioUrl.pathname.startsWith(`/api/media/questions/answers/${id}/`)) {
              return jsonResponse({ error: "رابط ملف الإجابة الصوتية غير صالح." }, 400, origin);
            }
          }
          const current = await db.prepare("SELECT id, status, answer_audio_url FROM questions WHERE id = ?").bind(id).first();
          if (!current) return jsonResponse({ error: "السؤال غير موجود." }, 404, origin);
          const status = "answered";
          await db.prepare("UPDATE questions SET answer = ?, answer_audio_url = ?, status = ?, answered_at = COALESCE(answered_at, datetime('now')) WHERE id = ?")
            .bind(answer, hasAudioField ? (audioUrl || null) : (current.answer_audio_url || null), status, id).run();
          return jsonResponse({ ok: true, id, status }, 200, origin);
        }
        if (method === "PATCH" && action === "reject") {
          const result = await db.prepare("UPDATE questions SET status = 'rejected' WHERE id = ?").bind(id).run();
          if (Number(result.meta?.changes || 0) === 0) return jsonResponse({ error: "السؤال غير موجود." }, 404, origin);
          return jsonResponse({ ok: true, id, status: "rejected" }, 200, origin);
        }
        if (method === "PATCH" && action === "category") {
          const body = await request.json().catch(() => ({}));
          const category = String(body.category || "").trim().slice(0, 80);
          if (!category) return jsonResponse({ error: "اختر تصنيف السؤال." }, 400, origin);
          const result = await db.prepare("UPDATE questions SET category = ? WHERE id = ?").bind(category, id).run();
          if (Number(result.meta?.changes || 0) === 0) return jsonResponse({ error: "السؤال غير موجود." }, 404, origin);
          return jsonResponse({ ok: true, id, category }, 200, origin);
        }
        if (method === "PATCH" && ["archive", "restore"].includes(action)) {
          const current = await db.prepare("SELECT id, answer FROM questions WHERE id = ?").bind(id).first();
          if (!current) return jsonResponse({ error: "السؤال غير موجود." }, 404, origin);
          const status = action === "archive" ? "archived" : (String(current.answer || "").trim() ? "answered" : "pending");
          await db.prepare("UPDATE questions SET status = ? WHERE id = ?").bind(status, id).run();
          return jsonResponse({ ok: true, id, status }, 200, origin);
        }
      }
      return jsonResponse({ error: "المسار غير موجود" }, 404, origin);
    }

    const protectedWrite = ["POST", "PUT", "PATCH", "DELETE"].includes(method) && (
      path === "/categories" || path.startsWith("/categories/") ||
      path === "/materials" || path.startsWith("/materials/") ||
      path === "/lectures" || path.startsWith("/lectures/") ||
      path.startsWith("/mushaf/playlist") ||
      (path.startsWith("/questions/") && path !== "/questions")
    );
    if (protectedWrite) {
      const actor = await getD1SessionUser(db, request);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      const requiredPermission =
        path === "/categories" || path.startsWith("/categories/") ? "categories.write"
        : path.startsWith("/questions/") ? "questions.moderate"
        : method === "DELETE" && (path.startsWith("/materials/") || path.startsWith("/lectures/")) ? "content.delete"
        : "content.write";
      if (!hasPermission(actor, requiredPermission)) return jsonResponse({ error: "forbidden" }, 403, origin);
    }

    if (path === "/mushaf/playlist" && method === "GET") {
      try {
        const { results = [] } = await db.prepare(`
          SELECT p.material_id, p.surah_number, p.start_ayah, p.end_ayah, p.position,
                 m.title, m.description, m.audio_url, m.duration
          FROM mushaf_playlist_items p
          INNER JOIN materials m ON m.id = p.material_id
          WHERE p.playlist_key = 'baqarah-recitation'
            AND LOWER(COALESCE(m.status, 'published')) = 'published'
            AND COALESCE(m.audio_url, '') <> ''
          ORDER BY p.start_ayah ASC, p.position ASC
        `).all();
        return jsonResponse({
          title: "تلاوة سورة البقرة كاملة",
          surah_number: 2,
          items: results || [],
        }, 200, origin);
      } catch (error) {
        console.error("Unable to load Mushaf playlist", error?.message || error);
        return jsonResponse({ title: "تلاوة سورة البقرة كاملة", surah_number: 2, items: [], needs_setup: true }, 200, origin);
      }
    }

    if (path === "/mushaf/playlist/import-baqara" && method === "POST") {
      await db.prepare(`CREATE TABLE IF NOT EXISTS mushaf_playlist_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        playlist_key TEXT NOT NULL DEFAULT 'baqarah-recitation',
        material_id INTEGER NOT NULL,
        surah_number INTEGER NOT NULL DEFAULT 2,
        start_ayah INTEGER NOT NULL,
        end_ayah INTEGER NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')),
        UNIQUE (playlist_key, material_id)
      )`).run();

      const normalizeArabic = (value) => String(value || "")
        .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
        .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
        .normalize("NFD")
        .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
        .replace(/[أإآٱ]/g, "ا")
        .toLocaleLowerCase("ar");
      const { results = [] } = await db.prepare(`
        SELECT m.id, m.title, m.description, m.audio_url, m.duration,
               COALESCE(c.name, m.category_name, '') AS category_name
        FROM materials m
        LEFT JOIN categories c ON c.id = m.category_id
        WHERE LOWER(COALESCE(m.status, 'published')) = 'published'
          AND COALESCE(m.audio_url, '') <> ''
      `).all();
      const entries = [];
      for (const row of results || []) {
        const category = normalizeArabic(row.category_name);
        if (!category.includes("تلاو") || !category.includes("بقر")) continue;
        const text = normalizeArabic(`${row.title || ""} ${row.description || ""}`);
        if (!text.includes("بقر")) continue;
        const range = text.match(/(\d{1,3})\s*[-–—]\s*(\d{1,3})/);
        if (!range) continue;
        const a = Number(range[1]);
        const b = Number(range[2]);
        const startAyah = Math.min(a, b);
        const endAyah = Math.max(a, b);
        if (startAyah < 1 || endAyah > 286 || startAyah === endAyah) continue;
        entries.push({ ...row, startAyah, endAyah });
      }
      entries.sort((a, b) => a.startAyah - b.startAyah || a.endAyah - b.endAyah);
      let nextAyah = 1;
      for (const entry of entries) {
        if (entry.startAyah !== nextAyah) {
          return jsonResponse({
            error: `تعذر استيراد القائمة كاملة: يوجد تكرار أو فجوة قرب الآية ${nextAyah}. راجع نطاقات الآيات في عناوين التسجيلات.`,
          }, 422, origin);
        }
        nextAyah = entry.endAyah + 1;
      }
      if (!entries.length || nextAyah !== 287) {
        return jsonResponse({ error: "لم أجد تلاوات منشورة بتصنيف «تلاوة سورة البقرة» تغطي الآيات 1 إلى 286 كاملة." }, 422, origin);
      }

      const statements = [db.prepare("DELETE FROM mushaf_playlist_items WHERE playlist_key = 'baqarah-recitation'")];
      entries.forEach((entry, index) => {
        const title = `تلاوة سورة البقرة — الآيات ${entry.startAyah}-${entry.endAyah}`;
        const description = `تلاوة سورة البقرة من الآية ${entry.startAyah} إلى الآية ${entry.endAyah} بصوت الشيخ محمد أحمد الهادي الكرار.`;
        statements.push(db.prepare("UPDATE materials SET title = ?, description = ? WHERE id = ?")
          .bind(title, description, entry.id));
        statements.push(db.prepare(`INSERT INTO mushaf_playlist_items
          (playlist_key, material_id, surah_number, start_ayah, end_ayah, position)
          VALUES ('baqarah-recitation', ?, 2, ?, ?, ?)`)
          .bind(entry.id, entry.startAyah, entry.endAyah, index + 1));
      });
      await db.batch(statements);
      await writeAuditLog(db, request, "IMPORT_MUSHAF_RECITATION", `${entries.length} أجزاء لسورة البقرة`);
      const { results: saved = [] } = await db.prepare(`
        SELECT p.material_id, p.surah_number, p.start_ayah, p.end_ayah, p.position,
               m.title, m.description, m.audio_url, m.duration
        FROM mushaf_playlist_items p INNER JOIN materials m ON m.id = p.material_id
        WHERE p.playlist_key = 'baqarah-recitation'
        ORDER BY p.start_ayah ASC
      `).all();
      return jsonResponse({ title: "تلاوة سورة البقرة كاملة", surah_number: 2, items: saved || [] }, 200, origin);
    }

    if (path === "/mushaf/playlist" && method === "PUT") {
      const body = await request.json().catch(() => ({}));
      const items = Array.isArray(body.items) ? body.items : [];
      if (items.length > 100) return jsonResponse({ error: "عدد المقاطع أكبر من الحد المسموح." }, 400, origin);
      const normalizedItems = items.map((item) => ({
        materialId: String(item.material_id || item.materialId || ""),
        startAyah: Number(item.start_ayah ?? item.startAyah),
        endAyah: Number(item.end_ayah ?? item.endAyah),
      })).sort((a, b) => a.startAyah - b.startAyah);
      const ids = new Set();
      let nextAyah = 1;
      for (const item of normalizedItems) {
        if (!item.materialId || ids.has(item.materialId) || !Number.isInteger(item.startAyah) || !Number.isInteger(item.endAyah) ||
            item.startAyah < 1 || item.endAyah > 286 || item.startAyah > item.endAyah || item.startAyah !== nextAyah) {
          return jsonResponse({ error: `تأكد من عدم تكرار التسجيلات أو وجود فجوات في نطاق الآيات؛ المتوقع أن يبدأ المقطع التالي من الآية ${nextAyah}.` }, 400, origin);
        }
        ids.add(item.materialId);
        nextAyah = item.endAyah + 1;
      }
      if (normalizedItems.length && nextAyah !== 287) return jsonResponse({ error: `القائمة لا تغطي سورة البقرة كاملة؛ آخر آية محفوظة هي ${nextAyah - 1} من 286.` }, 400, origin);
      if (normalizedItems.length) {
        const placeholders = normalizedItems.map(() => "?").join(",");
        const { results: validMaterials = [] } = await db.prepare(`SELECT id FROM materials
          WHERE id IN (${placeholders}) AND LOWER(COALESCE(status, 'published')) = 'published'
            AND COALESCE(audio_url, '') <> ''`).bind(...normalizedItems.map((item) => item.materialId)).all();
        if (validMaterials.length !== normalizedItems.length) return jsonResponse({ error: "بعض التسجيلات غير موجودة أو غير منشورة أو لا تحتوي ملفاً صوتياً." }, 400, origin);
      }
      await db.prepare(`CREATE TABLE IF NOT EXISTS mushaf_playlist_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        playlist_key TEXT NOT NULL DEFAULT 'baqarah-recitation',
        material_id INTEGER NOT NULL,
        surah_number INTEGER NOT NULL DEFAULT 2,
        start_ayah INTEGER NOT NULL,
        end_ayah INTEGER NOT NULL,
        position INTEGER NOT NULL DEFAULT 0,
        created_at TEXT DEFAULT (datetime('now')),
        UNIQUE (playlist_key, material_id)
      )`).run();
      const statements = [db.prepare("DELETE FROM mushaf_playlist_items WHERE playlist_key = 'baqarah-recitation'")];
      normalizedItems.forEach((item, index) => statements.push(db.prepare(`INSERT INTO mushaf_playlist_items
        (playlist_key, material_id, surah_number, start_ayah, end_ayah, position)
        VALUES ('baqarah-recitation', ?, 2, ?, ?, ?)`)
        .bind(item.materialId, item.startAyah, item.endAyah, index + 1)));
      await db.batch(statements);
      await writeAuditLog(db, request, "UPDATE_MUSHAF_PLAYLIST", `${normalizedItems.length} مقاطع`);
      return jsonResponse({ ok: true, items: normalizedItems }, 200, origin);
    }

    if (path === "/categories" && method === "GET") {
      const { results } = await db.prepare("SELECT * FROM categories").all();
      const formatted = (results || []).map((row) => ({
        ...row,
        id: String(row.id ?? ""),
        name: row.name || row.title || "",
        description: row.description || "",
        icon: sanitizeCategoryIcon(row.icon),
      })).sort((a, b) => Number(a.id) - Number(b.id));
      return jsonResponse(formatted, 200, origin);
    }
    if (path === "/categories" && method === "POST") {
      const b = await request.json();
      const res = await db
        .prepare("INSERT INTO categories (name, description, icon) VALUES (?, ?, ?)")
        .bind(b.name || b.title, b.description || "", sanitizeCategoryIcon(b.icon))
        .run();
      const created = await db.prepare("SELECT * FROM categories WHERE id = ?").bind(res.meta.last_row_id).first();
      await writeAuditLog(db, request, "CREATE_CATEGORY", created?.name || b.name || b.title || "");
      return jsonResponse(created, 201, origin);
    }
    if (path.startsWith("/categories/") && (method === "PUT" || method === "PATCH")) {
      const id = path.split("/")[2];
      const b = await request.json();
      await db.batch([
        db.prepare("UPDATE categories SET name = COALESCE(?, name), description = COALESCE(?, description), icon = COALESCE(?, icon) WHERE id = ?")
          .bind(b.name || b.title || null, b.description ?? null, b.icon === undefined ? null : sanitizeCategoryIcon(b.icon), id),
        db.prepare("UPDATE materials SET category_name = (SELECT name FROM categories WHERE id = ?) WHERE CAST(category_id AS TEXT) = ?")
          .bind(id, String(id)),
      ]);
      const updated = await db.prepare("SELECT * FROM categories WHERE id = ?").bind(id).first();
      await writeAuditLog(db, request, "UPDATE_CATEGORY", updated?.name || id);
      return jsonResponse(updated, 200, origin);
    }
    if (path.startsWith("/categories/") && method === "DELETE") {
      const id = path.split("/")[2];
      const removed = await db.prepare("SELECT name FROM categories WHERE id = ?").bind(id).first();
      await db.prepare("DELETE FROM categories WHERE id = ?").bind(id).run();
      await writeAuditLog(db, request, "DELETE_CATEGORY", removed?.name || id);
      return jsonResponse({ ok: true }, 200, origin);
    }

    if (path === "/materials" && method === "GET") {
      const actor = await getD1SessionUser(db, request).catch(() => null);
      const privileged = hasPermission(actor, "content.write") || hasPermission(actor, "content.publish");
      const [matsRes, catsRes] = await Promise.all([
        privileged
          ? db.prepare("SELECT * FROM materials").all()
          : db.prepare("SELECT * FROM materials WHERE LOWER(COALESCE(status, 'published')) = 'published'").all(),
        db.prepare("SELECT * FROM categories").all().catch(() => ({ results: [] })),
      ]);
      const catsById = new Map((catsRes.results || []).map((row) => [String(row.id), row.name || row.title || ""]));
      const formatted = (matsRes.results || []).map((row) => {
        const shaped = shapeMaterial(row, privileged);
        shaped.category_name = row.category_name || catsById.get(String(row.category_id ?? row.categoryId ?? "")) || "عام";
        return shaped;
      }).sort((a, b) => {
        const dateA = new Date(a.published_at || a.created_at || a.id || 0).getTime() || Number(a.id) || 0;
        const dateB = new Date(b.published_at || b.created_at || b.id || 0).getTime() || Number(b.id) || 0;
        return dateB - dateA;
      });
      return jsonResponse(formatted, 200, origin);
    }
    if (path.startsWith("/materials/") && method === "GET") {
      const id = path.split("/")[2];
      const actor = await getD1SessionUser(db, request).catch(() => null);
      const privileged = hasPermission(actor, "content.write") || hasPermission(actor, "content.publish");
      const r = await db.prepare("SELECT * FROM materials WHERE id = ?").bind(id).first();
      if (!r || (!privileged && String(r.status || "published").toLowerCase() !== "published")) {
        return jsonResponse({ error: "المادة غير موجودة" }, 404, origin);
      }
      return jsonResponse(shapeMaterial(r, privileged), 200, origin);
    }
    if (path === "/materials" && method === "POST") {
      const b = await request.json();
      const catId = b.category_id ?? b.categoryId ?? b.category ?? null;
      let catName = b.category_name || b.categoryName || "عام";
      if (catId) {
        const cRow = await db.prepare("SELECT name FROM categories WHERE CAST(id AS TEXT) = ?").bind(String(catId)).first();
        if (cRow?.name) catName = cRow.name;
      }
      const audioUrl = validateMaterialUrl(b.audio_url || b.audioUrl || b.audio || "");
      const docUrl = validateMaterialUrl(b.document_url || b.documentUrl || b.pdf || "");
      const archiveUrl = validateMaterialUrl(b.archive_url || b.archiveUrl || "");
      if (audioUrl === null || docUrl === null || archiveUrl === null) {
        return jsonResponse({ error: "روابط الصوت أو PDF أو الأرشيف يجب أن تكون HTTPS أو مسارات وسائط معروفة." }, 400, origin);
      }
      const storageKey = String(b.storage_key || b.storageKey || "").trim() || null;
      if (storageKey && !isPublicMediaKey(storageKey)) {
        return jsonResponse({ error: "مفتاح التخزين غير صالح." }, 400, origin);
      }
      let materialStatus = String(b.status || "published").toLowerCase();
      if (!["published", "draft", "archived"].includes(materialStatus)) {
        return jsonResponse({ error: "حالة المادة غير صالحة." }, 400, origin);
      }
      const creator = await getD1SessionUser(db, request).catch(() => null);
      const forcedDraft = materialStatus === "published" && !hasPermission(creator, "content.publish");
      if (forcedDraft) materialStatus = "draft";
      const cType = b.content_type || b.contentType || b.type || (audioUrl ? "audio" : docUrl ? "book" : "article");
      // منع تكرار المادة عند إعادة الحفظ بعد انقطاع الرد: العنوان نفسه مع رابط الملف نفسه.
      const duplicate = await db.prepare(
        `SELECT * FROM materials WHERE TRIM(title) = TRIM(?)
         AND ((? != '' AND audio_url = ?) OR (? != '' AND document_url = ?) OR (? IS NOT NULL AND storage_key = ?))
         ORDER BY id ASC LIMIT 1`
      ).bind(b.title || "مادة جديدة", audioUrl || "", audioUrl || "", docUrl || "", docUrl || "", storageKey, storageKey).first();
      if (duplicate) return jsonResponse({ ...duplicate, duplicate: true }, 200, origin);
      const res = await db
        .prepare(
          `INSERT INTO materials
           (title, description, author, category_id, category_name, content_type, audio_url, document_url, archive_url, storage_key, duration, body, keywords, status, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          b.title || "مادة جديدة",
          b.description || "",
          b.author || "الشيخ محمد أحمد الهادي الكرار",
          catId,
          catName,
          cType,
          audioUrl || null,
          docUrl || null,
          archiveUrl || null,
          storageKey,
          Number(b.duration_seconds ?? b.durationSeconds ?? b.duration ?? 0),
          JSON.stringify(b.body || []),
          JSON.stringify(b.keywords || []),
          materialStatus,
          b.published_at || b.pubDate || new Date().toISOString()
        )
        .run();
      const created = await db.prepare("SELECT * FROM materials WHERE id = ?").bind(res.meta.last_row_id).first();
      await writeAuditLog(db, request, "CREATE_MATERIAL", created?.title || b.title || "");
      return jsonResponse(forcedDraft ? { ...created, forced_draft: true } : created, 201, origin);
    }
    if (path.startsWith("/materials/") && (method === "PUT" || method === "PATCH")) {
      const id = path.split("/")[2];
      const b = await request.json();
      const existing = await db.prepare("SELECT * FROM materials WHERE id = ?").bind(id).first();
      if (!existing) return jsonResponse({ error: "المادة غير موجودة" }, 404, origin);

      const catId = b.category_id !== undefined ? b.category_id : b.categoryId !== undefined ? b.categoryId : b.category !== undefined ? b.category : existing.category_id;
      let catName = b.category_name || b.categoryName || existing.category_name || "عام";
      if (catId) {
        const cRow = await db.prepare("SELECT name FROM categories WHERE CAST(id AS TEXT) = ?").bind(String(catId)).first();
        if (cRow?.name) catName = cRow.name;
      }
      const rawAudioUrl = b.audio_url !== undefined ? b.audio_url : b.audioUrl !== undefined ? b.audioUrl : b.audio !== undefined ? b.audio : existing.audio_url;
      const rawDocUrl = b.document_url !== undefined ? b.document_url : b.documentUrl !== undefined ? b.documentUrl : b.pdf !== undefined ? b.pdf : existing.document_url;
      const rawArchiveUrl = b.archive_url !== undefined ? b.archive_url : b.archiveUrl !== undefined ? b.archiveUrl : existing.archive_url;
      const audioUrl = validateMaterialUrl(rawAudioUrl || "");
      const docUrl = validateMaterialUrl(rawDocUrl || "");
      const archiveUrl = validateMaterialUrl(rawArchiveUrl || "");
      if (audioUrl === null || docUrl === null || archiveUrl === null) {
        return jsonResponse({ error: "روابط الصوت أو PDF أو الأرشيف يجب أن تكون HTTPS أو مسارات وسائط معروفة." }, 400, origin);
      }
      const materialStatus = String(b.status || existing.status || "published").toLowerCase();
      if (!["published", "draft", "archived"].includes(materialStatus)) {
        return jsonResponse({ error: "حالة المادة غير صالحة." }, 400, origin);
      }
      if (materialStatus === "published" && String(existing.status || "").toLowerCase() !== "published") {
        const editor = await getD1SessionUser(db, request).catch(() => null);
        if (!hasPermission(editor, "content.publish")) {
          return jsonResponse({ error: "ليس لديك صلاحية نشر المحتوى؛ تبقى المادة مسودة حتى يعتمدها من يملك النشر." }, 403, origin);
        }
      }
      const cType = b.content_type || b.contentType || b.type || existing.content_type || (audioUrl ? "audio" : "article");

      await db
        .prepare(
          `UPDATE materials SET
           title = ?, description = ?, author = ?, category_id = ?, category_name = ?, content_type = ?,
           audio_url = ?, document_url = ?, archive_url = ?, duration = ?, body = ?, keywords = ?, status = ?, published_at = ?
           WHERE id = ?`
        )
        .bind(
          b.title ?? existing.title,
          b.description ?? existing.description,
          b.author ?? existing.author,
          catId,
          catName,
          cType,
          audioUrl || null,
          docUrl || null,
          archiveUrl || null,
          Number(b.duration_seconds ?? b.durationSeconds ?? b.duration ?? existing.duration ?? 0),
          b.body !== undefined ? JSON.stringify(b.body) : existing.body,
          b.keywords !== undefined ? JSON.stringify(b.keywords) : existing.keywords,
          materialStatus,
          b.published_at || b.pubDate || existing.published_at,
          id
        )
        .run();
      const updated = await db.prepare("SELECT * FROM materials WHERE id = ?").bind(id).first();
      await writeAuditLog(db, request, "UPDATE_MATERIAL", updated?.title || id);
      return jsonResponse(updated, 200, origin);
    }
    if (path.startsWith("/materials/") && method === "DELETE") {
      const id = path.split("/")[2];
      const removed = await db.prepare("SELECT title FROM materials WHERE id = ?").bind(id).first();
      await db.prepare("DELETE FROM materials WHERE id = ?").bind(id).run();
      await writeAuditLog(db, request, "DELETE_MATERIAL", removed?.title || id);
      return jsonResponse({ ok: true }, 200, origin);
    }

    if (path === "/lectures" && method === "GET") {
      const actor = await getD1SessionUser(db, request).catch(() => null);
      const privileged = hasPermission(actor, "content.write") || hasPermission(actor, "content.publish");
      const { results } = privileged
        ? await db.prepare("SELECT * FROM lectures ORDER BY lecture_date ASC, id DESC").all()
        : await db.prepare(
            "SELECT * FROM lectures WHERE LOWER(COALESCE(status, 'scheduled')) IN ('scheduled', 'published') ORDER BY lecture_date ASC, id DESC"
          ).all();
      return jsonResponse((results || []).map((row) => shapeLecture(row, privileged)), 200, origin);
    }
    if (path === "/lectures" && method === "POST") {
      const b = await request.json();
      if (b.status && !["scheduled", "published", "cancelled", "draft"].includes(String(b.status).toLowerCase())) {
        return jsonResponse({ error: "حالة المحاضرة غير صالحة." }, 400, origin);
      }
      let lectureStatus = String(b.status || "scheduled").toLowerCase();
      const creator = await getD1SessionUser(db, request).catch(() => null);
      const forcedDraft = ["scheduled", "published"].includes(lectureStatus) && !hasPermission(creator, "content.publish");
      if (forcedDraft) lectureStatus = "draft";
      const res = await db
        .prepare("INSERT INTO lectures (title, mosque, lecture_date, lecture_time, notes, status) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(b.title, b.mosque || "", b.lecture_date || null, b.lecture_time || "", b.notes || "", lectureStatus)
        .run();
      const created = await db.prepare("SELECT * FROM lectures WHERE id = ?").bind(res.meta.last_row_id).first();
      return jsonResponse(forcedDraft ? { ...created, forced_draft: true } : created, 201, origin);
    }
    if (path.startsWith("/lectures/") && ["PUT", "PATCH"].includes(method)) {
      const id = path.split("/")[2];
      const b = await request.json().catch(() => ({}));
      const current = await db.prepare("SELECT * FROM lectures WHERE id = ?").bind(id).first();
      if (!current) return jsonResponse({ error: "المحاضرة غير موجودة" }, 404, origin);
      if (b.status && !["scheduled", "published", "cancelled", "draft"].includes(String(b.status).toLowerCase())) {
        return jsonResponse({ error: "حالة المحاضرة غير صالحة." }, 400, origin);
      }
      const nextLectureStatus = String(b.status ?? current.status ?? "scheduled").toLowerCase();
      if (["scheduled", "published"].includes(nextLectureStatus) &&
          !["scheduled", "published"].includes(String(current.status || "").toLowerCase())) {
        const editor = await getD1SessionUser(db, request).catch(() => null);
        if (!hasPermission(editor, "content.publish")) {
          return jsonResponse({ error: "ليس لديك صلاحية نشر المحاضرات؛ تبقى مسودة حتى يعتمدها من يملك النشر." }, 403, origin);
        }
      }
      await db.prepare(`UPDATE lectures SET title = ?, mosque = ?, lecture_date = ?, lecture_time = ?, notes = ?, status = ? WHERE id = ?`)
        .bind(b.title ?? current.title, b.mosque ?? current.mosque, b.lecture_date ?? b.lectureDate ?? current.lecture_date,
          b.lecture_time ?? b.lectureTime ?? current.lecture_time, b.notes ?? current.notes, b.status ?? current.status, id).run();
      return jsonResponse(await db.prepare("SELECT * FROM lectures WHERE id = ?").bind(id).first(), 200, origin);
    }
    if (path.startsWith("/lectures/") && method === "DELETE") {
      const id = path.split("/")[2];
      await db.prepare("DELETE FROM lectures WHERE id = ?").bind(id).run();
      return jsonResponse({ ok: true }, 200, origin);
    }

    if (path === "/questions" && method === "GET") {
      const { results } = await db.prepare("SELECT id, asker_name, category, question, answer, answer_audio_url, status, answered_at FROM questions WHERE LOWER(status) = 'answered' ORDER BY id DESC").all();
      return jsonResponse((results || []).map((row) => ({
        ...row,
        id: String(row.id),
        question_text: row.question,
        answer_text: row.answer,
        answer_audio_url: row.answer_audio_url || null,
      })), 200, origin);
    }
    if (path === "/questions" && method === "POST") {
      if (String(env.PUBLIC_QUESTIONS_ENABLED || "true").toLowerCase() === "false") {
        return jsonResponse({ error: "استقبال الأسئلة متوقف مؤقتاً للصيانة." }, 503, origin);
      }
      const b = await request.json().catch(() => ({}));
      if (String(b.website_url || "").trim()) return jsonResponse({ error: "Spam detected." }, 400, origin);
      const question = String(b.question_text || b.question || b.text || "").trim();
      if (question.length < 10 || question.length > 10000) {
        return jsonResponse({ error: "يجب أن يكون السؤال بين 10 و10000 حرف." }, 400, origin);
      }
      const clientIp = request.headers.get("CF-Connecting-IP") || "unknown";
      const ipHash = await sha256Hex(clientIp);
      const slot = await db.prepare(
        `INSERT INTO public_question_rate_limits (ip_hash, last_submitted_at)
         VALUES (?, unixepoch())
         ON CONFLICT (ip_hash) DO UPDATE SET last_submitted_at = unixepoch()
         WHERE public_question_rate_limits.last_submitted_at <= unixepoch() - 60
         RETURNING last_submitted_at`
      ).bind(ipHash).first();
      if (!slot) {
        const previous = await db.prepare("SELECT last_submitted_at FROM public_question_rate_limits WHERE ip_hash = ?").bind(ipHash).first();
        const retryAfter = Math.max(1, 60 - (Math.floor(Date.now() / 1000) - Number(previous?.last_submitted_at || Math.floor(Date.now() / 1000))));
        return new Response(JSON.stringify({ error: `يمكنك إرسال سؤال جديد بعد ${retryAfter} ثانية.`, retry_after: retryAfter }), {
          status: 429,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Retry-After": String(retryAfter), ...corsHeaders(origin) },
        });
      }
      const res = await db
        .prepare("INSERT INTO questions (question, asker_name, category, status) VALUES (?, ?, ?, 'pending')")
        .bind(question, String(b.asker_name || b.name || "زائر").trim().slice(0, 255) || "زائر", String(b.category || "عام").slice(0, 80))
        .run();
      const created = await db.prepare("SELECT * FROM questions WHERE id = ?").bind(res.meta.last_row_id).first();
      const pushDelivery = sendQuestionPush(db, env, created)
        .catch((error) => console.warn("Question saved; push delivery unavailable", error?.message || "unknown error"));
      if (context?.waitUntil) context.waitUntil(pushDelivery);
      else await pushDelivery;
      queueAdminPush(context, sendAdminPush(db, env, {
        title: "سؤال جديد للشيخ",
        body: "وصل سؤال جديد بانتظار الإجابة.",
        data: { type: "sheikh_question", section: "questions", question_id: created.id },
        permissions: ["questions.answer", "questions.moderate"],
      }));
      return jsonResponse(created, 201, origin);
    }
    if (path.startsWith("/questions/") && ["PUT", "PATCH"].includes(method)) {
      const id = path.split("/")[2];
      const b = await request.json().catch(() => ({}));
      const current = await db.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first();
      if (!current) return jsonResponse({ error: "السؤال غير موجود" }, 404, origin);
      await db.prepare("UPDATE questions SET question = ?, asker_name = ?, answer = ?, status = ?, answered_at = ? WHERE id = ?")
        .bind(b.question ?? b.text ?? current.question, b.asker_name ?? b.askerName ?? current.asker_name,
          b.answer ?? current.answer, b.status ?? current.status, b.answered_at ?? b.answeredAt ?? current.answered_at, id).run();
      return jsonResponse(await db.prepare("SELECT * FROM questions WHERE id = ?").bind(id).first(), 200, origin);
    }
    if (path.startsWith("/questions/") && method === "DELETE") {
      const id = path.split("/")[2];
      await db.prepare("DELETE FROM questions WHERE id = ?").bind(id).run();
      return jsonResponse({ ok: true }, 200, origin);
    }
    if (path === "/audit-logs" && method === "GET") {
      const actor = await getD1SessionUser(db, request).catch(() => null);
      if (!actor) return jsonResponse({ error: "authentication is required" }, 401, origin);
      if (!hasPermission(actor, "audit.view")) {
        return jsonResponse({ error: "forbidden" }, 403, origin);
      }
      const { results } = await db.prepare(
        "SELECT id, action, actor, details, created_at FROM audit_logs ORDER BY id DESC LIMIT 100"
      ).all();
      return jsonResponse(results || [], 200, origin);
    }
  }

  if (!db) return jsonResponse({ error: "Cloudflare D1 binding is not configured" }, 503, origin);
  return jsonResponse({ error: "المسار غير موجود" }, 404, origin);
}

export default {
  async fetch(request, env, context) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/") || url.pathname === "/api") {
      try {
        return withSecurityHeaders(await handleApiRoute(request, env, url, context));
      } catch (err) {
        const origin = request.headers.get("Origin") || "*";
        console.error("Unhandled API worker exception", { path: url.pathname, message: err?.message || String(err), stack: err?.stack || null });
        return withSecurityHeaders(jsonResponse({
          error: "Internal Worker Exception",
          path: url.pathname,
        }, 500, origin));
      }
    }

    if (env.ASSETS && typeof env.ASSETS.fetch === "function") {
      const normalizedPath = url.pathname.replace(/\/+$/, "") || "/";
      const mappedPath = PAGE_ALIASES[normalizedPath];

      const fetchAssetWithoutRedirectLoop = async (targetPathname) => {
        const candidates = [
          targetPathname,
          targetPathname.replace(/\.html$/i, ""),
          targetPathname.endsWith(".html") ? targetPathname : `${targetPathname}.html`,
        ];

        for (const candidate of candidates) {
          const reqUrl = new URL(request.url);
          reqUrl.pathname = candidate;
          const res = await env.ASSETS.fetch(new Request(reqUrl.toString(), request), {
            redirect: "manual",
          });

          if (res.status >= 200 && res.status < 300) {
            const headers = new Headers(res.headers);
            if (candidate.endsWith(".html") || mappedPath || normalizedPath.startsWith("/pages/")) {
              headers.set("Content-Type", "text/html; charset=utf-8");
              headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
            }
            const assetResponse = new Response(res.body, { status: 200, headers });
            return await addContentShareMetadata(assetResponse, request, candidate, env);
          }

          if ([301, 302, 307, 308].includes(res.status)) {
            const loc = res.headers.get("Location");
            if (loc) {
              const locUrl = new URL(loc, request.url);
              const followed = await env.ASSETS.fetch(new Request(locUrl.toString(), request), {
                redirect: "manual",
              });
              if (followed.status >= 200 && followed.status < 300) {
                const headers = new Headers(followed.headers);
                headers.set("Content-Type", "text/html; charset=utf-8");
                headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
                const assetResponse = new Response(followed.body, { status: 200, headers });
                return await addContentShareMetadata(assetResponse, request, locUrl.pathname, env);
              }
            }
          }
        }
        return null;
      };

      if (mappedPath || normalizedPath.startsWith("/pages/")) {
        const resolvedResponse = await fetchAssetWithoutRedirectLoop(mappedPath || normalizedPath);
        if (resolvedResponse) return withSecurityHeaders(resolvedResponse);
      }

      let response = await env.ASSETS.fetch(request);
      if (response.status === 404 && !url.pathname.includes(".") && url.pathname !== "/") {
        const cleanResponse = await fetchAssetWithoutRedirectLoop(`${url.pathname}.html`);
        if (cleanResponse) return withSecurityHeaders(cleanResponse);
      }
      return withSecurityHeaders(response);
    }

    return withSecurityHeaders(new Response("Not Found", { status: 404 }));
  },
};
