/**
 * DSACMS - Search & Browse Page Controller
 * Manages search filters, keyword query, audio filter, and multi-state view machine.
 */

import { renderViewState, filterPublicMaterials, escapeHtml, formatDuration, formatDate } from "../core/ui-states.js?v=20261210-mushaf-playlist";
import { apiRequest, resolveMediaUrl, resolveDownloadUrl, downloadWithProgress } from "../core/api.js?v=20261210-mushaf-playlist";
import { renderMiniPlayer } from "../components/audio-player.js?v=20261210-mushaf-playlist";

const ICONS = {
  author: `<svg class="svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
  category: `<svg class="svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>`,
  calendar: `<svg class="svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`,
};

export async function initSearchPage(storeData = {}) {
  const grid = document.getElementById("results-grid");
  const countEl = document.getElementById("results-count");
  const countNum = document.getElementById("count-num");
  const qInput = document.getElementById("search-q") || document.getElementById("search-query");
  const suggestionsEl = document.getElementById("search-suggestions");
  const form = document.getElementById("search-form");
  const catSel = document.getElementById("filter-category") || document.getElementById("search-category");
  const mediaSel = document.getElementById("filter-media") || document.getElementById("search-media");
  const sortSel = document.getElementById("filter-sort");
  const clearBtn = document.getElementById("clear-filters");
  const emptyEl = document.getElementById("empty-state");
  const loadingEl = document.getElementById("loading-state");

  if (!grid) return;

  // Prevent flash of "عُثر على 0 نتيجة" during load
  if (countNum) {
    countNum.innerHTML = `<span class="skeleton-pulse" style="display:inline-block;width:24px;height:16px;"></span>`;
  }
  if (loadingEl) loadingEl.hidden = true;
  if (emptyEl) emptyEl.hidden = true;

  renderViewState(grid, "loading", { count: 6, type: "cards" });

  let allMaterials = filterPublicMaterials(storeData.contents || []);

  if (!allMaterials.length) {
    try {
      const res = await apiRequest("/materials");
      const list = Array.isArray(res) ? res : res.items || [];
      allMaterials = filterPublicMaterials(list);
    } catch (_) {
      const cached = localStorage.getItem("dsacms_contents_v1");
      if (cached) allMaterials = filterPublicMaterials(JSON.parse(cached));
    }
  }

  // Populate category options
  let categories = storeData.categories || [];
  if (!categories.length) {
    try {
      const res = await apiRequest("/categories");
      categories = Array.isArray(res) ? res : res.items || [];
    } catch (_) {}
  }

  if (catSel && categories.length) {
    const currentVal = catSel.value;
    catSel.innerHTML =
      '<option value="">جميع التصنيفات</option>' +
      categories
        .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`)
        .join("");
    if (currentVal) catSel.value = currentVal;
  }

  // Parse URL query params
  const params = new URLSearchParams(window.location.search);
  if (qInput && params.has("q")) qInput.value = params.get("q");
  if (catSel && params.has("category")) catSel.value = params.get("category");
  if (mediaSel && params.has("media")) mediaSel.value = params.get("media");
  if (sortSel && params.has("sort")) sortSel.value = params.get("sort");

  function runSearch() {
    const q = (qInput ? qInput.value : "").trim().toLowerCase();
    const cat = catSel ? catSel.value : "";
    const media = mediaSel ? mediaSel.value : "";
    const sort = sortSel ? sortSel.value : "newest";

    let results = allMaterials.filter((item) => {
      // Keyword search in title, author, description
      if (q) {
        const title = (item.title || "").toLowerCase();
        const author = (item.author || "").toLowerCase();
        const desc = (item.description || "").toLowerCase();
        if (!title.includes(q) && !author.includes(q) && !desc.includes(q)) return false;
      }
      // Category filter
      if (cat && String(item.category || item.category_id) !== String(cat)) return false;
      // Media filter
      const isAudio = !!(item.audio || item.audio_url || item.content_type === "audio");
      const isBook = !!(item.pdf || item.document_url || item.type === "book" || item.content_type === "book");
      const isArticle = (item.type === "article" || item.content_type === "article") && !isAudio && !isBook;
      if (media === "audio" && !isAudio) return false;
      if (media === "no-audio" && isAudio) return false;
      if (media === "book" && !isBook) return false;
      if (media === "article" && !isArticle) return false;

      return true;
    });

    // Sorting
    results.sort((a, b) => {
      const dateA = new Date(a.pubDate || a.published_at || a.created_at || 0);
      const dateB = new Date(b.pubDate || b.published_at || b.created_at || 0);
      if (sort === "oldest") return dateA - dateB;
      if (sort === "title-asc") return (a.title || "").localeCompare(b.title || "", "ar");
      if (sort === "title-desc") return (b.title || "").localeCompare(a.title || "", "ar");
      return dateB - dateA;
    });

    // Update count display smoothly
    if (countNum) {
      countNum.textContent = String(results.length);
    }
    if (countEl) {
      countEl.removeAttribute("aria-busy");
    }

    if (results.length === 0) {
      renderViewState(grid, "empty", {
        title: "لم يتم العثور على أي نتائج",
        message: "لم نجد أي مادة مطابقة لمعايير البحث المحددة. جرب كلمة بحث أخرى أو أعد ضبط الفلاتر.",
        actionText: "إعادة ضبط جميع الفلاتر",
        onAction: () => {
          if (qInput) qInput.value = "";
          if (catSel) catSel.value = "";
          if (mediaSel) mediaSel.value = "";
          if (sortSel) sortSel.value = "newest";
          runSearch();
        },
      });
      return;
    }

    renderViewState(grid, "success", {
      data: results,
      render: (items) => {
        grid.innerHTML = items.map((c) => buildSearchCard(c, categories)).join("");
        grid.querySelectorAll(".card-download").forEach((button) => {
          const status = button.parentElement?.querySelector(".download-progress");
          if (status) {
            button.addEventListener("click", () => {
              downloadWithProgress({
                primaryUrl: button.dataset.downloadUrl,
                backupUrl: button.dataset.backupDownloadUrl,
                filename: button.dataset.downloadName,
                button,
                statusElement: status,
              }).catch(() => {});
            });
          }
        });
        grid.querySelectorAll("[data-mini]").forEach((btn) => {
          const item = items.find((x) => String(x.id) === String(btn.dataset.contentId));
          if (item) renderMiniPlayer(btn, item);
        });
      },
    });
  }

  function updateSuggestions() {
    if (!qInput || !suggestionsEl) return;
    const normalizeArabic = (value) => String(value || "")
      .normalize("NFD")
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
      .replace(/[أإآٱ]/g, "ا")
      .toLocaleLowerCase("ar")
      .trim();
    const query = normalizeArabic(qInput.value);
    if (!query) {
      suggestionsEl.hidden = true;
      suggestionsEl.innerHTML = "";
      qInput.removeAttribute("aria-expanded");
      return;
    }

    const matches = allMaterials
      .filter((item) => normalizeArabic(item.title).startsWith(query))
      .slice(0, 8);
    suggestionsEl.innerHTML = matches.length
      ? matches.map((item, index) => `<a class="search-suggestion" role="option" aria-selected="false" href="content-detail.html?id=${encodeURIComponent(item.id)}" data-suggestion-index="${index}"><span>${escapeHtml(item.title || "مادة بدون عنوان")}</span><small>${escapeHtml(item.author || "الشيخ محمد أحمد الهادي")}</small></a>`).join("")
      : `<p class="search-suggestions-empty">لا توجد عناوين تبدأ بهذه الحروف.</p>`;
    suggestionsEl.hidden = false;
    qInput.setAttribute("aria-expanded", "true");
  }

  if (form) {
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      runSearch();
    });
  }

  [qInput, catSel, mediaSel, sortSel].forEach((el) => {
    if (el) el.addEventListener("change", runSearch);
  });

  if (qInput) {
    let debounceTimer;
    qInput.addEventListener("input", () => {
      updateSuggestions();
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(runSearch, 300);
    });
    qInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (suggestionsEl) suggestionsEl.hidden = true;
        qInput.setAttribute("aria-expanded", "false");
      }
      if (event.key === "ArrowDown" && suggestionsEl && !suggestionsEl.hidden) {
        const first = suggestionsEl.querySelector(".search-suggestion");
        if (first) { event.preventDefault(); first.focus(); }
      }
    });
  }

  if (suggestionsEl) {
    suggestionsEl.addEventListener("click", (event) => {
      if (event.target.closest(".search-suggestion")) suggestionsEl.hidden = true;
    });
    document.addEventListener("click", (event) => {
      if (!event.target.closest("#search-form")) {
        suggestionsEl.hidden = true;
        if (qInput) qInput.setAttribute("aria-expanded", "false");
      }
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      if (qInput) qInput.value = "";
      if (catSel) catSel.value = "";
      if (mediaSel) mediaSel.value = "";
      if (sortSel) sortSel.value = "newest";
      runSearch();
    });
  }

  // Initial execution
  runSearch();
}

function buildSearchCard(c, categories = []) {
  const cat = Array.isArray(categories) ? categories.find((x) => String(x.id) === String(c.category || c.category_id)) : null;
  const audioSrc = c.audio || c.audio_url || "";
  const pdfSrc = c.pdf || c.document_url || "";
  const hasAudio = !!audioSrc;
  const type = c.type || c.content_type || (hasAudio ? "audio" : "article");
  const typeLabel = type === "book" ? "كتاب PDF" : type === "article" ? "مقال مكتوب" : "مادة صوتية";

  const durSeconds = c.duration || c.duration_seconds;
  const durationText = durSeconds ? formatDuration(durSeconds) : "";
  const durationChip = durationText
    ? ` · ${durationText}`
    : (hasAudio ? ` · <span class="badge--audio-chip">ملف صوتي</span>` : "");

  const detailUrl = `content-detail.html?id=${encodeURIComponent(c.id)}`;
  const downloadUrl = audioSrc || pdfSrc || "";
  const downloadLabel = audioSrc ? "تحميل الصوت" : pdfSrc ? "تحميل PDF" : "";
  const backupDownloadUrl = (c.audioArchive || c.archiveUrl || c.pdfArchive) && ((c.audioArchive || c.archiveUrl || c.pdfArchive) !== downloadUrl)
    ? (c.audioArchive || c.archiveUrl || c.pdfArchive)
    : "";

  return `
    <article class="card item-card">
      <div class="item-media">
        ${hasAudio
          ? `<button type="button" class="btn btn--primary btn--sm" data-mini data-content-id="${escapeHtml(c.id)}" aria-label="تشغيل ${escapeHtml(c.title)}">تشغيل</button>`
          : ""}
        <span class="duration">${typeLabel}${durationChip}</span>
      </div>
      <div class="item-body">
        <h3><a href="${detailUrl}">${escapeHtml(c.title)}</a></h3>
        <ul class="item-meta">
          <li>${ICONS.author} ${escapeHtml(c.author || "الشيخ محمد أحمد الهادي")}</li>
          <li>${ICONS.category} ${cat ? escapeHtml(cat.name) : "عام"}</li>
          <li>${ICONS.calendar} ${formatDate(c.pubDate || c.published_at || c.created_at)}</li>
        </ul>
        <p class="item-excerpt">${escapeHtml(c.description || "")}</p>
        <div class="item-actions">
          <a class="btn btn--outline btn--sm" href="${detailUrl}">تفاصيل المادة</a>
          ${downloadUrl
            ? (() => {
                const audioExtMatch = String(audioSrc || downloadUrl || "").split("?")[0].match(/\.(mp3|m4a|wav|ogg|aac|flac)$/i);
                const audioExt = audioExtMatch ? "." + audioExtMatch[1].toLowerCase() : ".mp3";
                const dlName = `${(c.title || "مادة-علمية").trim()}${audioSrc ? audioExt : ".pdf"}`;
                return `<div class="download-item">
                  <button type="button" class="btn btn--accent btn--sm card-download download-trigger"
                    data-download-btn="1"
                    data-download-url="${escapeHtml(resolveDownloadUrl(downloadUrl, dlName))}"
                    data-backup-download-url="${escapeHtml(resolveDownloadUrl(backupDownloadUrl, dlName))}"
                    data-download-name="${escapeHtml(dlName)}">${downloadLabel}</button>
                  <div class="download-progress" role="status" aria-live="polite" hidden></div>
                </div>`;
              })()
            : ""}
        </div>
      </div>
    </article>
  `;
}
