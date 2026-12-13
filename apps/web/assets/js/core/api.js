/**
 * DSACMS - Core API Client Module
 * Handles unified fetch requests, 10s timeout, credentials, and backend communication.
 */

const DEFAULT_PRODUCTION_API = "/api";

export function getApiBase() {
  if (typeof window !== "undefined") {
    try {
      const stored = localStorage.getItem("dsacms_api_base");
      if (stored) {
        if (/vercel\.app|workers\.dev|onrender\.com|localhost/i.test(stored)) {
          localStorage.removeItem("dsacms_api_base");
        }
      }
    } catch (_) {}
  }
  return DEFAULT_PRODUCTION_API;
}

export function setApiBase(url) {
  if (typeof window !== "undefined") {
    const safeUrl = /vercel\.app|workers\.dev/i.test(String(url || "")) ? DEFAULT_PRODUCTION_API : url;
    window.DSACMS_API_BASE = safeUrl;
    try {
      localStorage.setItem("dsacms_api_base", safeUrl);
    } catch (_) {}
  }
}

/**
 * Fetch wrapper with configurable AbortController timeout (default: 25s for serverless cold start)
 */
export async function fetchWithTimeout(resource, options = {}, timeoutMs = 25000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);

  const customSignal = options.signal;
  if (customSignal) {
    if (customSignal.aborted) {
      clearTimeout(id);
      controller.abort();
    } else {
      customSignal.addEventListener("abort", () => {
        clearTimeout(id);
        controller.abort();
      });
    }
  }

  try {
    const response = await fetch(resource, {
      ...options,
      signal: controller.signal,
    });
    clearTimeout(id);
    return response;
  } catch (error) {
    clearTimeout(id);
    if (error.name === "AbortError") {
      throw new Error(`انتهت مهلة الاتصال بالخادم (${timeoutMs / 1000} ثوانٍ). يرجى التحقق من اتصال الإنترنت.`);
    }
    throw error;
  }
}

/**
 * Unified API Request helper with token fallback and configurable credentials
 */
export async function apiRequest(endpoint, options = {}) {
  const base = getApiBase().replace(/\/$/, "");
  const url = endpoint.startsWith("http") ? endpoint : `${base}${endpoint.startsWith("/") ? "" : "/"}${endpoint}`;

  const headers = {
    Accept: "application/json",
    ...(options.headers || {}),
  };

  // Add Auth header if token exists in session storage
  try {
    const rawSession = localStorage.getItem("dsacms_session_v1");
    if (rawSession) {
      const session = JSON.parse(rawSession);
      if (session && session.token && !headers.Authorization) {
        headers.Authorization = `Bearer ${session.token}`;
      }
    }
  } catch (_) {}

  // Auto-stringify JSON body if plain object
  let body = options.body;
  if (body && typeof body === "object" && !(body instanceof FormData) && !(body instanceof Blob)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }

  // Cross-origin API calls must default to same-origin credentials to avoid CORS failures
  // when the backend does not return Access-Control-Allow-Credentials: true.
  const credentials = options.credentials || "same-origin";

  const response = await fetchWithTimeout(url, {
    ...options,
    headers,
    body,
    credentials,
  }, options.timeout || 25000);

  let data = null;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    data = await response.json().catch(() => null);
  } else {
    data = await response.text().catch(() => null);
  }

  if (!response.ok) {
    const message = (data && (data.message || data.error)) || `خطأ في الخادم (${response.status})`;
    const err = new Error(message);
    err.status = response.status;
    err.data = data;
    throw err;
  }

  return data;
}

/**
 * Resolve relative media paths to absolute URLs (supports Cloudflare R2 and presigned URLs)
 */
export function resolveMediaUrl(path) {
  if (!path) return "";
  if (/^(?:javascript|data|blob|vbscript|file):/i.test(String(path).trim())) return "";
  if (path.startsWith("http://") || path.startsWith("https://")) {
    return path;
  }
  const base = getApiBase().replace(/\/$/, "");
  return `${base}${path.startsWith("/") ? "" : "/"}${path}`;
}

export function resolveDownloadUrl(path, filename = "") {
  if (!path) return "";
  const resolved = resolveMediaUrl(path);
  const fnParam = filename ? `&filename=${encodeURIComponent(filename)}` : "";
  if (/^https?:\/\//i.test(resolved)) {
    return `/api/download?url=${encodeURIComponent(resolved)}${fnParam}`;
  }
  return resolved;
}

export function triggerBlobDownload(blob, filename = "download") {
  const safeName = String(filename || "download")
    .trim()
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ") || "download";

  const binaryBlob = new Blob([blob], { type: "application/octet-stream" });
  const url = URL.createObjectURL(binaryBlob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safeName;
  link.dataset.internalTrigger = "true";
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 3000);
}

export function downloadWithProgress({
  primaryUrl,
  backupUrl,
  filename,
  button,
  statusElement,
}) {
  const finalFilename = String(filename || "dsacms-download").trim() || "dsacms-download";

  const updateStatus = (message, progress = null) => {
    if (statusElement) {
      statusElement.hidden = !message;
      statusElement.textContent = message || "";
      if (typeof progress === "number") {
        statusElement.dataset.progress = String(progress);
      } else {
        delete statusElement.dataset.progress;
      }
    }
  };

  const resolveTarget = (u) => {
    if (!u) return "";
    if (/^https?:\/\//i.test(u) && !u.includes("/api/download") && !u.includes("/download?url=")) {
      return `/api/download?url=${encodeURIComponent(u)}&filename=${encodeURIComponent(finalFilename)}`;
    }
    return u;
  };

  const targetPrimary = resolveTarget(primaryUrl);
  const targetBackup = resolveTarget(backupUrl);
  let activeDownloadXhr = null;
  let resumeButton = null;

  const downloadResumable = async (targetUrl) => {
    let totalBytes = 0;
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("dsacms-downloads", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("chunks");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const key = `${targetUrl}|${finalFilename}`;
    const transaction = (mode) => db.transaction("chunks", mode).objectStore("chunks");
    const getSaved = (storeKey) => new Promise((resolve, reject) => {
      const request = transaction("readonly").get(storeKey);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const save = (storeKey, value) => new Promise((resolve, reject) => {
      const request = transaction("readwrite").put(value, storeKey);
      request.onsuccess = resolve;
      request.onerror = () => reject(request.error);
    });
    const remove = (storeKey) => new Promise((resolve, reject) => {
      const request = transaction("readwrite").delete(storeKey);
      request.onsuccess = resolve;
      request.onerror = () => reject(request.error);
    });
    const requestRange = (start, end) => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", targetUrl);
      xhr.responseType = "blob";
      xhr.setRequestHeader("Range", `bytes=${start}-${end}`);
      xhr.onload = () => xhr.status === 206 || (xhr.status === 200 && start === 0) ? resolve(xhr.response) : reject(new Error(`Range request failed: ${xhr.status}`));
      xhr.onerror = () => reject(new Error("Download connection failed"));
      xhr.onabort = () => reject(new Error("Download paused"));
      activeDownloadXhr = xhr;
      if (resumeButton) { resumeButton.hidden = false; resumeButton.textContent = "⏸ إيقاف مؤقت"; }
      xhr.onprogress = (event) => {
        if (!event.lengthComputable || !totalBytes) return;
        const percent = Math.min(100, Math.round(((start + event.loaded) / totalBytes) * 100));
        updateStatus(`جاري التحميل: ${percent}% — محفوظ ويمكن استكماله`, percent);
      };
      xhr.onloadend = () => { if (activeDownloadXhr === xhr) activeDownloadXhr = null; };
      xhr.send();
    });

    const head = await fetch(targetUrl, { method: "HEAD" });
    const total = Number(head.headers.get("Content-Length"));
    totalBytes = total;
    if (!head.ok || !total || head.headers.get("Accept-Ranges") !== "bytes") throw new Error("Resumable download is unavailable");
    const chunkSize = 4 * 1024 * 1024;
    const chunkCount = Math.ceil(total / chunkSize);
    let downloaded = 0;
    const chunks = [];
    for (let index = 0; index < chunkCount; index++) {
      const chunkKey = `${key}|${index}`;
      let blob = await getSaved(chunkKey);
      const start = index * chunkSize;
      const expected = Math.min(chunkSize, total - start);
      if (!blob || blob.size !== expected) {
        if (blob) await remove(chunkKey);
        blob = await requestRange(start, start + expected - 1);
        if (blob.size !== expected) throw new Error("Incomplete download chunk");
        await save(chunkKey, blob);
      }
      chunks.push(blob);
      downloaded += blob.size;
      updateStatus(`جاري التحميل: ${Math.round((downloaded / total) * 100)}% — محفوظ ويمكن استكماله`, Math.round((downloaded / total) * 100));
    }
    triggerBlobDownload(new Blob(chunks), finalFilename);
    await Promise.all(Array.from({ length: chunkCount }, (_, index) => remove(`${key}|${index}`)));
    db.close();
    if (resumeButton) resumeButton.remove();
    updateStatus("اكتمل التحميل.", 100);
  };

  const runDownload = (targetUrl, isBackup = false) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", targetUrl, true);
    xhr.responseType = "blob";

    if (button) button.disabled = true;
    updateStatus(isBackup ? "جارٍ التحميل من الأرشيف الاحتياطي…" : "جارٍ تجهيز التحميل…");

    xhr.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) {
        const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
        updateStatus(`جاري التحميل: ${percent}%`, percent);
      } else {
        updateStatus("جاري التحميل…");
      }
    });

    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        triggerBlobDownload(xhr.response, finalFilename);
        updateStatus("اكتمل التحميل.", 100);
        resolve();
        return;
      }

      reject(new Error(`Download failed: ${xhr.status}`));
    });

    xhr.addEventListener("error", () => reject(new Error("Download connection failed")));
    xhr.addEventListener("abort", () => reject(new Error("Download aborted")));
    xhr.send();
  });

  if (button) {
    resumeButton = document.createElement("button");
    resumeButton.type = "button";
    resumeButton.className = "btn btn--outline btn--sm";
    resumeButton.textContent = "⏸ إيقاف مؤقت";
    resumeButton.hidden = true;
    button.insertAdjacentElement("afterend", resumeButton);
    resumeButton.addEventListener("click", () => {
      if (activeDownloadXhr) {
        resumeButton.textContent = "جارٍ الإيقاف…";
        activeDownloadXhr.abort();
      } else {
        resumeButton.remove();
        button.click();
      }
    });
  }

  if (button) button.disabled = true;
  return downloadResumable(targetPrimary)
    .catch((error) => {
      if (error?.message === "Download paused") {
        if (resumeButton) resumeButton.textContent = "▶ استكمال التحميل";
        updateStatus("توقف التحميل مؤقتًا. اضغط تنزيل مرة أخرى للاستكمال من آخر جزء محفوظ.");
        return;
      }
      if (resumeButton) resumeButton.remove();
      if (targetBackup && targetBackup !== targetPrimary) {
        console.warn("[Download Failover] فشل التحميل من الرابط الأساسي؛ الانتقال التلقائي للرابط الاحتياطي:", targetBackup);
        return runDownload(targetBackup, true);
      }
      throw error;
    })
    .catch((error) => {
      console.warn("XHR blob download failed, triggering direct attachment download:", error);
      updateStatus("جارٍ التحميل إلى جهازك…");
      const fallbackUrl = targetPrimary || primaryUrl;
      const link = document.createElement("a");
      link.href = fallbackUrl;
      link.download = finalFilename;
      link.dataset.internalTrigger = "true";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      setTimeout(() => link.remove(), 3000);
    })
    .finally(() => {
      if (button) button.disabled = false;
      if (resumeButton && !resumeButton.isConnected) resumeButton = null;
    });
}
