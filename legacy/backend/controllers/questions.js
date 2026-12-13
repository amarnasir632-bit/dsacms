import { getPool } from "../config/database.js";

const requestsByIp = new Map();
const WINDOW_MS = 5 * 60 * 1000;
const MAX_REQUESTS = 2;
const QUESTION_CATEGORIES = ["عام", "العقيدة", "العبادات", "الأسرة", "المعاملات", "الآداب والسلوك", "أخرى"];

export function getPublicQuestionStatus(_req, res) {
  const accepting = process.env.PUBLIC_QUESTIONS_ENABLED === "true"
    && Boolean(String(process.env.RECAPTCHA_SECRET_KEY || "").trim());
  res.set("Cache-Control", "no-store");
  res.json({ accepting });
}

function checkRateLimit(ip) {
  const now = Date.now();
  const recent = (requestsByIp.get(ip) || []).filter((time) => now - time < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS) return false;
  recent.push(now);
  requestsByIp.set(ip, recent);
  return true;
}

function publicQuestion(row) {
  return {
    id: String(row.id),
    asker_name: row.asker_name || "بدون اسم",
    category: row.category || "عام",
    question_text: row.question_text,
    answer_text: row.answer_text,
    answered_at: row.updated_at,
  };
}

export async function listPublicQuestions(_req, res, next) {
  try {
    const { rows } = await getPool().query(`
      SELECT id, asker_name, category, question_text, answer_text, updated_at
      FROM questions
      WHERE status = 'ANSWERED'
      ORDER BY updated_at DESC, id DESC
    `);
    res.json(rows.map(publicQuestion));
  } catch (error) {
    next(error);
  }
}

export async function createQuestion(req, res, next) {
  try {
    if (process.env.PUBLIC_QUESTIONS_ENABLED !== "true") {
      res.status(503).json({ error: "استقبال الأسئلة متوقف مؤقتاً للصيانة." });
      return;
    }
    const { asker_name = "", category = "عام", question_text, website_url = "", captcha_token: captchaToken = "" } = req.body || {};
    if (String(website_url).trim()) {
      res.status(400).json({ error: "Spam detected." });
      return;
    }
    const question = String(question_text || "").trim();
    if (question.length < 10 || question.length > 10000) {
      res.status(400).json({ error: "question_text must be between 10 and 10000 characters" });
      return;
    }
    const captchaSecret = process.env.RECAPTCHA_SECRET_KEY;
    if (!captchaSecret) {
      res.status(503).json({ error: "خدمة التحقق غير مهيأة حالياً. حاول لاحقاً." });
      return;
    }
    if (!String(captchaToken).trim()) {
      res.status(400).json({ error: "يرجى إكمال التحقق من أنك لست روبوتاً." });
      return;
    }
    let captchaResult;
    try {
      const captchaResponse = await fetch("https://www.google.com/recaptcha/api/siteverify", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ secret: captchaSecret, response: String(captchaToken) }),
        signal: AbortSignal.timeout(8000),
      });
      if (!captchaResponse.ok) throw new Error(`reCAPTCHA returned HTTP ${captchaResponse.status}`);
      captchaResult = await captchaResponse.json();
    } catch (error) {
      console.error("reCAPTCHA verification unavailable", error?.message || "unknown error");
      res.status(503).json({ error: "تعذر التحقق حالياً. أعد المحاولة بعد قليل." });
      return;
    }
    const captchaErrors = Array.isArray(captchaResult["error-codes"]) ? captchaResult["error-codes"] : [];
    if (captchaErrors.includes("invalid-input-secret") || captchaErrors.includes("missing-input-secret")) {
      console.error("reCAPTCHA verification rejected the configured secret", captchaErrors);
      res.status(503).json({ error: "مفتاح reCAPTCHA السري في إعدادات الخادم غير صحيح. راجع RECAPTCHA_SECRET_KEY." });
      return;
    }
    if (!captchaResult.success) {
      if (captchaErrors.length) {
        console.warn("Google reCAPTCHA rejected the response token", captchaErrors);
      }
      const error = captchaErrors.includes("timeout-or-duplicate")
        ? "انتهت صلاحية رمز reCAPTCHA أو استُخدم من قبل. أعد المحاولة."
        : captchaErrors.includes("invalid-input-response")
          ? "رمز reCAPTCHA غير صالح. تأكد أن مفتاح الموقع العام والسر في الخادم تابعان لإعداد reCAPTCHA v3 نفسه."
          : captchaErrors.includes("missing-input-response")
            ? "لم يصل رمز reCAPTCHA إلى الخادم. أعد تحميل الصفحة وحاول مجدداً."
            : "لم يقبل Google رمز reCAPTCHA. راجع إعداد المفتاحين والنطاقات في Google.";
      res.status(400).json({ error });
      return;
    }
    const allowedHostnames = String(process.env.RECAPTCHA_ALLOWED_HOSTNAMES || "www.mohamedalahadi.com,mohamedalahadi.com,dsacms-frontend.vercel.app")
      .split(",")
      .map((hostname) => hostname.trim().toLowerCase())
      .filter(Boolean);
    const captchaScore = Number(captchaResult.score);
    if (captchaResult.action !== "submit_question") {
      res.status(400).json({ error: "إجراء reCAPTCHA لا يطابق نموذج الأسئلة. حدّث الصفحة وأعد المحاولة." });
      return;
    }
    if (!Number.isFinite(captchaScore) || captchaScore < 0.5) {
      res.status(400).json({ error: "درجة reCAPTCHA منخفضة. أوقف VPN أو مانع الإعلانات وجرب متصفحاً آخر." });
      return;
    }
    if (!allowedHostnames.includes(String(captchaResult.hostname || "").toLowerCase())) {
      res.status(400).json({ error: "نطاق الموقع غير مسجل ضمن RECAPTCHA_ALLOWED_HOSTNAMES." });
      return;
    }
    if (!checkRateLimit(req.ip || req.socket.remoteAddress || "unknown")) {
      res.status(429).json({ error: "تم تجاوز الحد المسموح. حاول بعد خمس دقائق." });
      return;
    }
    const name = String(asker_name || "").trim().slice(0, 255) || "بدون اسم";
    const safeCategory = QUESTION_CATEGORIES.includes(String(category)) ? String(category) : "عام";
    const { rows } = await getPool().query(
      `INSERT INTO questions (asker_name, category, question_text)
       VALUES ($1, $2, $3)
       RETURNING id, asker_name, category, question_text, status, created_at`,
      [name, safeCategory, question]
    );
    res.status(201).json(rows[0]);
  } catch (error) {
    next(error);
  }
}

export async function updateQuestionCategory(req, res, next) {
  try {
    const category = String(req.body?.category || "").trim();
    if (!QUESTION_CATEGORIES.includes(category)) {
      res.status(400).json({ error: "اختر تصنيفاً صالحاً للسؤال." });
      return;
    }
    const { rows } = await getPool().query(
      `UPDATE questions SET category = $1
       WHERE id = $2
       RETURNING id, asker_name, category, question_text, answer_text, status, sheikh_id, created_at, updated_at`,
      [category, req.params.id]
    );
    if (!rows[0]) {
      res.status(404).json({ error: "question not found" });
      return;
    }
    res.json(rows[0]);
  } catch (error) {
    next(error);
  }
}

export async function listPendingQuestions(_req, res, next) {
  try {
    const { rows } = await getPool().query(
      `SELECT id, asker_name, category, question_text, answer_text, status, sheikh_id, created_at, updated_at
       FROM questions WHERE status = 'PENDING' ORDER BY created_at ASC, id ASC`
    );
    res.json(rows.map((row) => ({ ...row, id: String(row.id), sheikh_id: row.sheikh_id && String(row.sheikh_id) })));
  } catch (error) {
    next(error);
  }
}

export async function listAnsweredQuestions(_req, res, next) {
  try {
    const { rows } = await getPool().query(
      `SELECT id, asker_name, category, question_text, answer_text, status, sheikh_id, created_at, updated_at
       FROM questions WHERE status = 'ANSWERED' ORDER BY updated_at DESC, id DESC`
    );
    res.json(rows.map((row) => ({ ...row, id: String(row.id), sheikh_id: row.sheikh_id && String(row.sheikh_id) })));
  } catch (error) {
    next(error);
  }
}

export async function answerQuestion(req, res, next) {
  try {
    const answer = String(req.body?.answer_text || "").trim();
    if (!answer || answer.length > 20000) {
      res.status(400).json({ error: "answer_text is required and must be under 20000 characters" });
      return;
    }
    const { rows } = await getPool().query(
      `UPDATE questions
       SET answer_text = $1, sheikh_id = $2, status = 'ANSWERED', updated_at = NOW()
       WHERE id = $3 AND status = 'PENDING'
       RETURNING id, asker_name, category, question_text, answer_text, status, sheikh_id, created_at, updated_at`,
      [answer, req.user.sub, req.params.id]
    );
    if (!rows[0]) {
      res.status(404).json({ error: "pending question not found" });
      return;
    }
    res.json(rows[0]);
  } catch (error) {
    next(error);
  }
}

export async function editAnswer(req, res, next) {
  try {
    const answer = String(req.body?.answer_text || "").trim();
    if (!answer || answer.length > 20000) {
      res.status(400).json({ error: "answer_text is required and must be under 20000 characters" });
      return;
    }
    const { rows } = await getPool().query(
      `UPDATE questions
       SET answer_text = $1, updated_at = NOW()
       WHERE id = $2 AND status = 'ANSWERED'
       RETURNING id, asker_name, category, question_text, answer_text, status, sheikh_id, created_at, updated_at`,
      [answer, req.params.id]
    );
    if (!rows[0]) {
      res.status(404).json({ error: "answered question not found" });
      return;
    }
    res.json(rows[0]);
  } catch (error) {
    next(error);
  }
}

export async function rejectQuestion(req, res, next) {
  try {
    const { rows } = await getPool().query(
      `UPDATE questions SET status = 'REJECTED', updated_at = NOW()
       WHERE id = $1 AND status = 'PENDING'
       RETURNING id, status, updated_at`,
      [req.params.id]
    );
    if (!rows[0]) {
      res.status(404).json({ error: "pending question not found" });
      return;
    }
    res.json(rows[0]);
  } catch (error) {
    next(error);
  }
}

export async function deleteQuestion(req, res, next) {
  try {
    if (!/^\d+$/.test(String(req.params.id))) {
      res.status(400).json({ error: "a numeric question id is required" });
      return;
    }
    const { rowCount } = await getPool().query(
      "DELETE FROM questions WHERE id = $1",
      [req.params.id]
    );
    if (!rowCount) {
      res.status(404).json({ error: "question not found" });
      return;
    }
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}
