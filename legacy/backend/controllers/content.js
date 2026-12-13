import { getPool } from "../config/database.js";
import { Readable } from "node:stream";
import crypto from "node:crypto";
import { createR2UploadUrl, getR2PublicUrl, isR2Configured } from "../utils/r2.js";
import { isIAConfigured, syncMaterialToInternetArchive } from "../services/archive-sync.js";

const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES) || 500 * 1024 * 1024; // 500 MiB default

function safeUploadName(value) {
  const name = String(value || "file").normalize("NFKC").split(/[\\/]/).pop()
    .replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(-160);
  return name || "file";
}

export async function createMediaUpload(req, res, next) {
  try {
    const { filename, contentType, size, title = "", description = "" } = req.body || {};
    const bytes = Number(size);
    const type = String(contentType || "").toLowerCase();
    const name = safeUploadName(filename);
    const requestedExtension = name.split(".").pop().toLowerCase();
    const audioExtensions = new Set(["mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus", "wma"]);
    const mimeExtensions = { "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/ogg": "ogg", "audio/flac": "flac", "audio/aac": "aac", "audio/mp4": "m4a", "audio/opus": "opus" };
    const pdf = type === "application/pdf" || (requestedExtension === "pdf" && type === "application/octet-stream");
    const audioExtension = audioExtensions.has(requestedExtension) ? requestedExtension : mimeExtensions[type];
    const audio = Boolean(audioExtension && (type.startsWith("audio/") || type === "application/octet-stream"));
    const allowed = pdf || audio;
    if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_UPLOAD_BYTES || !allowed) {
      res.status(400).json({ error: "اختر ملف صوت أو PDF صالحًا لا يتجاوز حجمه 500 ميغابايت." }); return;
    }

    const normalizedType = pdf ? "application/pdf" : (type === "application/octet-stream" ? "audio/mpeg" : type);
    const extension = pdf ? "pdf" : audioExtension;
    const randomId = crypto.randomUUID().replace(/-/g, "");

    // 1. الخيار الأساسي المباشر: Cloudflare R2 كخادم تشغيل أساسي
    if (isR2Configured()) {
      const folder = pdf ? "books" : "audio";
      const key = `media/${folder}/${randomId}.${extension}`;
      const uploadUrl = await createR2UploadUrl({ key, expiresIn: 1800 });
      const fileUrl = getR2PublicUrl(key);

      res.status(201).json({
        provider: "r2",
        uploadUrl,
        fileUrl,
        storageKey: key,
        contentType: normalizedType,
        maxBytes: MAX_UPLOAD_BYTES,
      });
      return;
    }

    // 2. خيار بديل في حال عدم ضبط مفاتيح R2 (Legacy Worker Upload)
    const secret = String(process.env.MEDIA_UPLOAD_SECRET || "");
    const workerBaseUrl = String(process.env.ARCHIVE_WORKER_URL || "").trim().replace(/\/+$/, "").replace(/\/(enqueue|upload)$/i, "");
    if (!secret || !workerBaseUrl) {
      const error = new Error("Neither Cloudflare R2 nor Archive Worker is configured for media uploads.");
      error.statusCode = 503;
      throw error;
    }

    const itemId = `dsacms-${randomId}`;
    const key = `media.${extension}`;
    const itemTitle = String(title || "").trim().slice(0, 300) || name;
    const itemDescription = String(description || "").trim().slice(0, 2000) || itemTitle;
    const payload = Buffer.from(JSON.stringify({
      itemId, key, contentType: normalizedType, size: bytes,
      origin: String(req.headers.origin || ""),
      title: itemTitle, description: itemDescription,
      expiresAt: Math.floor(Date.now() / 1000) + 15 * 60,
    })).toString("base64url");
    const signature = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
    res.status(201).json({
      provider: "worker",
      uploadUrl: `${workerBaseUrl}/upload`,
      uploadToken: `${payload}.${signature}`,
      fileUrl: `https://archive.org/download/${itemId}/${key}`,
      storageKey: key,
      contentType: normalizedType,
      maxBytes: 90 * 1024 * 1024,
    });
  } catch (error) { next(error); }
}

function normalizeDirectUrl(value, fieldName, { required = false } = {}) {
  if (value == null || String(value).trim() === "") {
    if (required) throw new TypeError(`${fieldName} is required`);
    return null;
  }

  let parsed;
  try { parsed = new URL(String(value).trim()); } catch (_) {
    throw new TypeError(`${fieldName} must be a valid URL`);
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new TypeError(`${fieldName} must use http or https`);
  }
  return parsed.toString();
}

function downloadFilename(url) {
  const name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "download");
  return name.replace(/[\r\n"]/g, "").trim() || "download";
}

export async function downloadMediaHandler(req, res, next) {
  try {
    const target = String(req.query.url || "").trim();
    let url;
    try { url = new URL(target); } catch (_) {
      res.status(400).json({ error: "a valid media URL is required" }); return;
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      res.status(400).json({ error: "only public http and https media URLs are supported" }); return;
    }

    const response = await fetch(url, { redirect: "follow" });
    if (!response.ok || !response.body) {
      res.status(response.status || 502).json({ error: "unable to fetch the media file" }); return;
    }

    const filename = downloadFilename(response.url || url.toString());
    res.set({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Expose-Headers": "Content-Disposition, Content-Length, Content-Range",
      "Content-Type": response.headers.get("content-type") || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8'${encodeURIComponent(filename)}`,
      "Cache-Control": "private, max-age=3600",
    });
    Readable.fromWeb(response.body).pipe(res);
  } catch (error) { next(error); }
}

export async function listCategories(_req, res, next) {
  try {
    const { rows } = await getPool().query("SELECT id, name, description, created_at FROM categories ORDER BY name ASC");
    res.json(rows);
  } catch (error) { next(error); }
}

export async function createCategory(req, res, next) {
  try {
    const { name, description = "" } = req.body || {};
    if (!name || !String(name).trim()) { res.status(400).json({ error: "name is required" }); return; }
    const { rows } = await getPool().query(
      "INSERT INTO categories (name, description) VALUES ($1, $2) RETURNING id, name, description, created_at",
      [String(name).trim(), description]
    );
    res.status(201).json(rows[0]);
  } catch (error) { next(error); }
}

export async function deleteCategory(req, res, next) {
  try {
    const { rowCount } = await getPool().query(
      "DELETE FROM categories WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM materials WHERE category_id = $1)",
      [req.params.id]
    );
    if (!rowCount) { res.status(409).json({ error: "category is missing or still has materials" }); return; }
    res.status(204).end();
  } catch (error) { next(error); }
}

export async function listMaterials(_req, res, next) {
  try {
    const { rows } = await getPool().query(`
      SELECT m.id, m.title, m.description, m.author, m.category_id,
        c.name AS category_name, m.audio_url, m.document_url, m.content_type,
        m.body, m.keywords, m.duration_seconds, m.status, m.created_at,
        m.storage_key, m.archive_url, m.archive_status
      FROM materials m LEFT JOIN categories c ON c.id = m.category_id
      ORDER BY m.created_at DESC
    `);
    res.json(rows);
  } catch (error) { next(error); }
}

export async function archiveStatusHandler(req, res, next) {
  try {
    const expected = process.env.INTERNAL_CALLBACK_TOKEN;
    if (!expected || (req.headers.authorization || "") !== "Bearer " + expected) {
      res.status(401).json({ error: "unauthorized" }); return;
    }
    const { materialId, status, archiveUrl = null } = req.body || {};
    if (!materialId || !["ARCHIVED", "ARCHIVE_FAILED"].includes(status)) {
      res.status(400).json({ error: "materialId and a valid archive status are required" }); return;
    }
    const { rows } = await getPool().query(
      `UPDATE materials SET archive_status = $1, archive_url = $2,
       archive_updated_at = NOW(), archive_last_error = NULL
       WHERE id = $3 RETURNING id`,
      [status, archiveUrl, materialId]
    );
    if (!rows[0]) { res.status(404).json({ error: "material not found" }); return; }
    res.status(204).end();
  } catch (error) { next(error); }
}

export async function createMaterial(req, res, next) {
  try {
    const {
      title, description = "", author = "", categoryId = null,
      audioUrl = null, documentUrl = null, contentType = "audio",
      body = [], keywords = [], durationSeconds = 0, status = "published",
      storageKey = null, archiveUrl = null, archiveStatus = null,
    } = req.body;
    if (!title || !["audio", "article", "book"].includes(contentType)) {
      res.status(400).json({ error: "title and a valid contentType are required" }); return;
    }
    let resolvedAudioUrl;
    let resolvedDocumentUrl;
    let resolvedArchiveUrl;
    try {
      resolvedAudioUrl = normalizeDirectUrl(audioUrl, "audioUrl", { required: contentType === "audio" });
      resolvedDocumentUrl = normalizeDirectUrl(documentUrl, "documentUrl", { required: contentType === "book" });
      resolvedArchiveUrl = archiveUrl ? normalizeDirectUrl(archiveUrl, "archiveUrl") : null;
    } catch (error) {
      res.status(400).json({ error: error.message }); return;
    }
    const initialArchiveStatus = archiveStatus || (resolvedArchiveUrl ? "ARCHIVED" : (storageKey ? "UPLOADED_TO_R2" : "ARCHIVED"));
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `INSERT INTO materials
          (title, description, author, category_id, audio_url, document_url,
           content_type, body, keywords, duration_seconds, status,
           storage_key, archive_url, archive_status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12, $13, $14)
         RETURNING *`,
        [title, description, author, categoryId, resolvedAudioUrl, resolvedDocumentUrl,
          contentType, JSON.stringify(Array.isArray(body) ? body : []),
          JSON.stringify(Array.isArray(keywords) ? keywords : []), Number(durationSeconds) || 0, status,
          storageKey, resolvedArchiveUrl, initialArchiveStatus]
      );
      await client.query("COMMIT");
      const newMaterial = rows[0];

      // إذا نُشرت المادة ومخزنة في R2 ولا يوجد لها رابط أرشيف بعد، شغّل المزامنة الاحتياطية في الخلفية (SRS 23.2)
      if (status === "published" && storageKey && !resolvedArchiveUrl && isIAConfigured()) {
        syncMaterialToInternetArchive({
          materialId: newMaterial.id,
          storageKey,
          contentType: contentType === "book" ? "application/pdf" : "audio/mpeg",
          title,
          description,
        }).catch((err) => console.error("Background IA sync failed:", err));
      }

      res.status(201).json({ material: newMaterial });
    } catch (error) {
      await client.query("ROLLBACK"); throw error;
    } finally { client.release(); }
  } catch (error) { next(error); }
}

export async function updateMaterial(req, res, next) {
  try {
    const {
      title, description = "", author = "", categoryId = null,
      audioUrl = null, documentUrl = null, contentType = "audio",
      body = [], keywords = [], durationSeconds = 0, status = "published",
      storageKey = null, archiveUrl = null, archiveStatus = null,
    } = req.body;
    if (!title || !["audio", "article", "book"].includes(contentType)) {
      res.status(400).json({ error: "title and a valid contentType are required" }); return;
    }

    let resolvedAudioUrl;
    let resolvedDocumentUrl;
    let resolvedArchiveUrl;
    try {
      resolvedAudioUrl = normalizeDirectUrl(audioUrl, "audioUrl", { required: contentType === "audio" });
      resolvedDocumentUrl = normalizeDirectUrl(documentUrl, "documentUrl", { required: contentType === "book" });
      resolvedArchiveUrl = archiveUrl ? normalizeDirectUrl(archiveUrl, "archiveUrl") : null;
    } catch (error) {
      res.status(400).json({ error: error.message }); return;
    }

    const { rows } = await getPool().query(
      `UPDATE materials SET
        title = $1, description = $2, author = $3, category_id = $4,
        audio_url = $5, document_url = $6, content_type = $7,
        body = $8::jsonb, keywords = $9::jsonb, duration_seconds = $10, status = $11,
        storage_key = COALESCE($12, storage_key),
        archive_url = COALESCE($13, archive_url),
        archive_status = COALESCE($14, archive_status)
       WHERE id = $15
       RETURNING *`,
      [title, description, author, categoryId, resolvedAudioUrl, resolvedDocumentUrl,
        contentType, JSON.stringify(Array.isArray(body) ? body : []),
        JSON.stringify(Array.isArray(keywords) ? keywords : []), Number(durationSeconds) || 0,
        status, storageKey, resolvedArchiveUrl, archiveStatus, req.params.id]
    );
    if (!rows[0]) { res.status(404).json({ error: "material not found" }); return; }
    const updated = rows[0];

    // تشغيل المزامنة للأرشيف في الخلفية إذا نُشرت ولم تؤرشف بعد
    if (status === "published" && updated.storage_key && !updated.archive_url && isIAConfigured()) {
      syncMaterialToInternetArchive({
        materialId: updated.id,
        storageKey: updated.storage_key,
        contentType: contentType === "book" ? "application/pdf" : "audio/mpeg",
        title: updated.title,
        description: updated.description,
      }).catch((err) => console.error("Background IA sync failed:", err));
    }

    res.json({ material: updated });
  } catch (error) { next(error); }
}

export async function updateMaterialStatus(req, res, next) {
  try {
    const { status } = req.body || {};
    if (!["published", "draft", "archived"].includes(status)) {
      res.status(400).json({ error: "a valid status is required" }); return;
    }
    const { rows } = await getPool().query(
      "UPDATE materials SET status = $1 WHERE id = $2 RETURNING *", [status, req.params.id]
    );
    if (!rows[0]) { res.status(404).json({ error: "material not found" }); return; }
    const material = rows[0];

    if (status === "published" && material.storage_key && !material.archive_url && isIAConfigured()) {
      syncMaterialToInternetArchive({
        materialId: material.id,
        storageKey: material.storage_key,
        contentType: material.content_type === "book" ? "application/pdf" : "audio/mpeg",
        title: material.title,
        description: material.description,
      }).catch((err) => console.error("Background IA sync failed:", err));
    }

    res.json({ material });
  } catch (error) { next(error); }
}

export async function deleteMaterial(req, res, next) {
  try {
    const { rowCount } = await getPool().query("DELETE FROM materials WHERE id = $1", [req.params.id]);
    if (!rowCount) { res.status(404).json({ error: "material not found" }); return; }
    res.status(204).end();
  } catch (error) { next(error); }
}
