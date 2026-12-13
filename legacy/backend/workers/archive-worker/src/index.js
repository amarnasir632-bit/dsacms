const MAX_UPLOAD_BYTES = 90 * 1024 * 1024;

function allowedOrigins(env) {
  return new Set(String(env.FRONTEND_ORIGINS || "")
    .split(",").map((origin) => origin.trim()).filter(Boolean));
}

function corsHeaders(request, env) {
  const headers = new Headers();
  headers.set("Access-Control-Allow-Origin", "*");
  return headers;
}

function jsonResponse(request, env, data, status = 200) {
  const headers = corsHeaders(request, env);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(data), { status, headers });
}

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function verifyUploadToken(token, secret) {
  const [payload, signature, extra] = String(token || "").split(".");
  if (!payload || !signature || extra || !secret) return null;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]
  );
  const valid = await crypto.subtle.verify("HMAC", key, decodeBase64Url(signature), new TextEncoder().encode(payload));
  if (!valid) return null;
  try { return JSON.parse(new TextDecoder().decode(decodeBase64Url(payload))); } catch { return null; }
}

function encodeMetadata(value) {
  return `uri(${encodeURIComponent(value)})`;
}

function isValidUpload(payload, request, env) {
  if (!payload || !/^[a-z0-9-]{5,80}$/.test(payload.itemId || "")) return false;
  if (!/^media\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|wma|pdf)$/.test(payload.key || "")) return false;
  if (!Number.isInteger(payload.expiresAt) || payload.expiresAt < Math.floor(Date.now() / 1000)) return false;
  if (!Number.isSafeInteger(payload.size) || payload.size < 1 || payload.size > MAX_UPLOAD_BYTES) return false;
  const contentType = request.headers.get("Content-Type") || "";
  const requestOrigin = request.headers.get("Origin") || "";
  if (!requestOrigin || payload.origin !== requestOrigin || !allowedOrigins(env).has(requestOrigin)) return false;
  const isPdf = payload.key.endsWith(".pdf");
  return contentType === payload.contentType &&
    (isPdf ? contentType === "application/pdf" : contentType.startsWith("audio/"));
}

async function uploadToInternetArchive(request, env, payload) {
  const target = `https://${encodeURIComponent(payload.itemId)}.s3.us.archive.org/${encodeURIComponent(payload.key)}`;
  const isPdf = payload.key.endsWith(".pdf");
  const headers = new Headers({
    Authorization: `LOW ${env.IA_ACCESS_KEY}:${env.IA_SECRET_KEY}`,
    "Content-Type": payload.contentType,
    "x-amz-auto-make-bucket": "1",
    "x-archive-meta-title": encodeMetadata(payload.title),
    "x-archive-meta-description": encodeMetadata(payload.description),
    "x-archive-meta-mediatype": isPdf ? "texts" : "audio",
    "x-archive-meta-creator": encodeMetadata("الشيخ محمد أحمد الهادي"),
    "x-archive-meta-language": "ara",
    "x-archive-meta01-subject": encodeMetadata("الشيخ محمد أحمد الهادي"),
  });
  let receivedBytes = 0;
  if (!request.body) throw new Error("Upload body is missing");
  const fixedLengthBody = new FixedLengthStream(payload.size);
  const streamComplete = request.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      receivedBytes += chunk.byteLength;
      if (receivedBytes > payload.size || receivedBytes > MAX_UPLOAD_BYTES) {
        throw new Error("Upload exceeds the signed file size");
      }
      controller.enqueue(chunk);
    },
    flush() {
      if (receivedBytes !== payload.size) throw new Error("Upload size does not match the signed file size");
    },
  })).pipeTo(fixedLengthBody.writable);
  const [response] = await Promise.all([
    fetch(target, { method: "PUT", headers, body: fixedLengthBody.readable, redirect: "follow" }),
    streamComplete,
  ]);
  if (!response.ok) {
    const detail = (await response.text()).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 220);
    return { error: `Internet Archive rejected upload (${response.status})${detail ? `: ${detail}` : ""}`, status: response.status };
  }
  return {
    fileUrl: `https://archive.org/download/${encodeURIComponent(payload.itemId)}/${encodeURIComponent(payload.key)}`,
    itemUrl: `https://archive.org/details/${encodeURIComponent(payload.itemId)}`,
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/upload") return new Response("Not found", { status: 404 });

    const origin = request.headers.get("Origin");
    if (origin && !allowedOrigins(env).has(origin)) return jsonResponse(request, env, { error: "Origin not allowed" }, 403);
    if (request.method === "OPTIONS") {
      const headers = corsHeaders(request, env);
      headers.set("Access-Control-Allow-Methods", "PUT, OPTIONS");
      headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Upload-Token, *");
      headers.set("Access-Control-Max-Age", "3600");
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== "PUT") return jsonResponse(request, env, { error: "Method not allowed" }, 405);
    if (!env.IA_ACCESS_KEY || !env.IA_SECRET_KEY || !env.MEDIA_UPLOAD_SECRET) {
      return jsonResponse(request, env, { error: "Internet Archive upload secrets are not configured" }, 503);
    }

    try {
      const token = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      const payload = await verifyUploadToken(token, env.MEDIA_UPLOAD_SECRET);
      if (!isValidUpload(payload, request, env)) return jsonResponse(request, env, { error: "Invalid or expired upload authorization" }, 403);
      const result = await uploadToInternetArchive(request, env, payload);
      if (result.error) return jsonResponse(request, env, { error: result.error }, result.status >= 500 ? 502 : 400);
      return jsonResponse(request, env, result, 201);
    } catch (error) {
      console.error("Internet Archive upload failed", error);
      return jsonResponse(request, env, { error: "Upload to Internet Archive failed. Please try again." }, 502);
    }
  },
};
