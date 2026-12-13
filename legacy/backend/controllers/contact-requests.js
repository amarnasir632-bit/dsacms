import crypto from "node:crypto";
import { getPool } from "../config/database.js";
import { sendContactRequestPush } from "../services/firebase-push.js";
import { normalizeSudanPhone } from "../utils/sudan-phone.js";

const REQUEST_STATUSES = new Set(["new", "viewed", "contacted", "ignored"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function safeRequestId(value) {
  return /^\d{1,18}$/.test(String(value || ""));
}

function requestIpHash(req) {
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  const secret = process.env.RATE_LIMIT_SECRET || process.env.AUTH_SECRET || process.env.SESSION_SECRET || "dsacms-development-secret";
  return crypto.createHmac("sha256", secret).update(String(ip)).digest("hex");
}

function safeName(value) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ");
}

function safeQuestion(value) {
  return String(value || "").replace(/\u0000/g, "").trim();
}

export async function createContactRequest(req, res, next) {
  const { name: submittedName, phone, question: submittedQuestion, website_url: honeypot = "", submission_key: submittedKey } = req.body || {};
  if (String(honeypot).trim()) {
    res.status(201).json({ received: true });
    return;
  }

  const name = safeName(submittedName);
  const normalizedPhone = normalizeSudanPhone(phone);
  const question = safeQuestion(submittedQuestion);
  if (name.length < 2 || name.length > 120) {
    res.status(400).json({ error: "أدخل اسماً بين حرفين و120 حرفاً." });
    return;
  }
  if (!normalizedPhone) {
    res.status(400).json({ error: "أدخل رقم هاتف سوداني صحيحاً مثل 0912345678." });
    return;
  }
  if (question.length < 5 || question.length > 1500) {
    res.status(400).json({ error: "اكتب سبب التواصل بين 5 و1500 حرف." });
    return;
  }
  const submissionKey = String(submittedKey || "");
  if (submissionKey && !UUID_PATTERN.test(submissionKey)) {
    res.status(400).json({ error: "مفتاح إرسال غير صالح." });
    return;
  }

  const pool = getPool();
  const client = await pool.connect();
  let request;
  let shouldNotify = false;
  try {
    await client.query("BEGIN");
    if (submissionKey) {
      const existing = await client.query(
        `SELECT id, status, created_at FROM contact_requests WHERE submission_key = $1`,
        [submissionKey]
      );
      if (existing.rows[0]) {
        await client.query("COMMIT");
        res.status(200).json({ received: true, request: existing.rows[0] });
        return;
      }
    }

    const rate = await client.query(
      `INSERT INTO contact_request_rate_limits (client_hash, window_started_at, request_count, updated_at)
       VALUES ($1, NOW(), 1, NOW())
       ON CONFLICT (client_hash) DO UPDATE SET
         request_count = CASE
           WHEN contact_request_rate_limits.window_started_at <= NOW() - INTERVAL '15 minutes' THEN 1
           ELSE contact_request_rate_limits.request_count + 1
         END,
         window_started_at = CASE
           WHEN contact_request_rate_limits.window_started_at <= NOW() - INTERVAL '15 minutes' THEN NOW()
           ELSE contact_request_rate_limits.window_started_at
         END,
         updated_at = NOW()
       WHERE contact_request_rate_limits.window_started_at <= NOW() - INTERVAL '15 minutes'
          OR contact_request_rate_limits.request_count < 3
       RETURNING request_count`,
      [requestIpHash(req)]
    );
    if (!rate.rows[0]) {
      await client.query("ROLLBACK");
      res.status(429).json({ error: "وصلت للحد المسموح. حاول بعد 15 دقيقة." });
      return;
    }

    const result = await client.query(
      `INSERT INTO contact_requests (submission_key, name, phone_e164, question)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, status, created_at`,
      [submissionKey || crypto.randomUUID(), name, normalizedPhone, question]
    );
    request = result.rows[0];
    await client.query("COMMIT");
    shouldNotify = true;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (_) { /* transaction already closed */ }
    next(error);
    return;
  } finally {
    client.release();
  }

  if (shouldNotify) {
    try {
      await sendContactRequestPush(pool, request);
    } catch (error) {
      // The request is saved even if push configuration or FCM is temporarily unavailable.
      console.warn("Contact request saved; push delivery unavailable", error?.message || "unknown error");
    }
  }
  res.status(201).json({
    received: true,
    request: { id: String(request.id), status: request.status, created_at: request.created_at },
  });
}

export async function listSheikhContactRequests(req, res, next) {
  try {
    const status = String(req.query.status || "");
    if (status && !REQUEST_STATUSES.has(status)) {
      res.status(400).json({ error: "حالة الطلب غير صالحة." });
      return;
    }
    const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 100, 1), 200);
    const { rows } = status
      ? await getPool().query(
        `SELECT id, name, phone_e164 AS phone, question, status, created_at, updated_at, viewed_at, contacted_at, ignored_at
         FROM contact_requests WHERE status = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
        [status, limit]
      )
      : await getPool().query(
        `SELECT id, name, phone_e164 AS phone, question, status, created_at, updated_at, viewed_at, contacted_at, ignored_at
         FROM contact_requests ORDER BY created_at DESC, id DESC LIMIT $1`,
        [limit]
      );
    res.json(rows.map((row) => ({ ...row, id: String(row.id) })));
  } catch (error) {
    next(error);
  }
}

export async function getSheikhContactRequest(req, res, next) {
  if (!safeRequestId(req.params.id)) {
    res.status(400).json({ error: "رقم الطلب غير صالح." });
    return;
  }
  try {
    const { rows } = await getPool().query(
      `SELECT id, name, phone_e164 AS phone, question, status, created_at, updated_at, viewed_at, contacted_at, ignored_at
       FROM contact_requests WHERE id = $1`,
      [req.params.id]
    );
    if (!rows[0]) {
      res.status(404).json({ error: "الطلب غير موجود." });
      return;
    }
    res.json({ ...rows[0], id: String(rows[0].id) });
  } catch (error) {
    next(error);
  }
}

export async function updateSheikhContactRequestStatus(req, res, next) {
  if (!safeRequestId(req.params.id)) {
    res.status(400).json({ error: "رقم الطلب غير صالح." });
    return;
  }
  const status = String(req.body?.status || "");
  if (!REQUEST_STATUSES.has(status)) {
    res.status(400).json({ error: "حالة الطلب غير صالحة." });
    return;
  }
  try {
    const { rows } = await getPool().query(
      `UPDATE contact_requests SET
         status = $1,
         updated_at = NOW(),
         viewed_at = CASE WHEN $1 = 'viewed' THEN COALESCE(viewed_at, NOW()) ELSE viewed_at END,
         contacted_at = CASE WHEN $1 = 'contacted' THEN NOW() ELSE contacted_at END,
         ignored_at = CASE WHEN $1 = 'ignored' THEN NOW() ELSE ignored_at END
       WHERE id = $2
       RETURNING id, status, updated_at, viewed_at, contacted_at, ignored_at`,
      [status, req.params.id]
    );
    if (!rows[0]) {
      res.status(404).json({ error: "الطلب غير موجود." });
      return;
    }
    res.json({ ...rows[0], id: String(rows[0].id) });
  } catch (error) {
    next(error);
  }
}

export async function registerSheikhPushToken(req, res, next) {
  const token = String(req.body?.registration_token || "").trim();
  if (token.length < 20 || token.length > 4096 || /\s/.test(token)) {
    res.status(400).json({ error: "تعذر تسجيل الإشعارات على هذا الجهاز." });
    return;
  }
  try {
    await getPool().query(
      `INSERT INTO sheikh_push_devices (user_id, registration_token)
       VALUES ($1, $2)
       ON CONFLICT (registration_token) DO UPDATE SET user_id = EXCLUDED.user_id, updated_at = NOW()`,
      [req.user.sub, token]
    );
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}

export async function unregisterSheikhPushToken(req, res, next) {
  const token = String(req.body?.registration_token || "").trim();
  if (!token) {
    res.status(400).json({ error: "رمز الجهاز غير صالح." });
    return;
  }
  try {
    await getPool().query(
      "DELETE FROM sheikh_push_devices WHERE user_id = $1 AND registration_token = $2",
      [req.user.sub, token]
    );
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}
