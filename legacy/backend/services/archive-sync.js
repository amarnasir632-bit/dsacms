import { getPool } from "../config/database.js";
import { getR2ObjectStream, isR2Configured } from "../utils/r2.js";
import { Readable } from "node:stream";

function encodeMetadata(value) {
  return `uri(${encodeURIComponent(value)})`;
}

export function isIAConfigured() {
  const accessKey = (process.env.IA_ACCESS_KEY || "").trim();
  const secretKey = (process.env.IA_SECRET_KEY || "").trim();
  const bucket = (process.env.IA_BUCKET || "").trim();
  return Boolean(accessKey && secretKey && bucket);
}

export async function syncMaterialToInternetArchive({ materialId, storageKey, contentType, title, description }) {
  if (!isIAConfigured() || !isR2Configured() || !storageKey) {
    return null;
  }

  const endpoint = (process.env.IA_ENDPOINT || "https://s3.us.archive.org").replace(/\/+$/, "");
  const bucket = process.env.IA_BUCKET.trim();
  const accessKey = process.env.IA_ACCESS_KEY.trim();
  const secretKey = process.env.IA_SECRET_KEY.trim();

  const isPdf = contentType === "application/pdf" || storageKey.endsWith(".pdf");
  const targetUrl = `${endpoint}/${encodeURIComponent(bucket)}/${storageKey.split("/").map(encodeURIComponent).join("/")}`;

  try {
    await getPool().query(
      "UPDATE materials SET archive_status = $1, archive_attempts = archive_attempts + 1, archive_updated_at = NOW() WHERE id = $2",
      ["ARCHIVING", materialId]
    );

    const s3Stream = await getR2ObjectStream(storageKey);
    const bodyStream = Readable.toWeb(s3Stream);

    const headers = new Headers({
      Authorization: `LOW ${accessKey}:${secretKey}`,
      "Content-Type": contentType || (isPdf ? "application/pdf" : "audio/mpeg"),
      "x-amz-auto-make-bucket": "1",
      "x-archive-meta-title": encodeMetadata(title || "مادة علمية - الشيخ محمد أحمد الهادي"),
      "x-archive-meta-description": encodeMetadata(description || title || ""),
      "x-archive-meta-mediatype": isPdf ? "texts" : "audio",
      "x-archive-meta-creator": encodeMetadata("الشيخ محمد أحمد الهادي"),
      "x-archive-meta-language": "ara",
      "x-archive-meta01-subject": encodeMetadata("الشيخ محمد أحمد الهادي"),
    });

    const response = await fetch(targetUrl, {
      method: "PUT",
      headers,
      body: bodyStream,
      duplex: "half",
    });

    if (!response.ok) {
      const errText = (await response.text()).slice(0, 240);
      throw new Error(`Internet Archive rejected upload (${response.status}): ${errText}`);
    }

    const archiveUrl = `https://archive.org/download/${encodeURIComponent(bucket)}/${storageKey.split("/").map(encodeURIComponent).join("/")}`;
    await getPool().query(
      `UPDATE materials SET
        archive_status = ARCHIVED,
        archive_url = $1,
        archive_last_error = NULL,
        archive_updated_at = NOW()
       WHERE id = $2`,
      [archiveUrl, materialId]
    );

    return archiveUrl;
  } catch (error) {
    console.error(`Failed to archive material ${materialId} to Internet Archive:`, error);
    await getPool().query(
      `UPDATE materials SET
        archive_status = ARCHIVE_FAILED,
        archive_last_error = $1,
        archive_updated_at = NOW()
       WHERE id = $2`,
      [String(error.message || error).slice(0, 500), materialId]
    ).catch(() => {});
    return null;
  }
}
