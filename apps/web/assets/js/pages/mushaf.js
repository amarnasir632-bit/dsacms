import { apiRequest, resolveMediaUrl } from "../core/api.js?v=20261210-mushaf-playlist";

const SURAH_INDEX_URL = "https://raw.githubusercontent.com/quran-ws/quran-svg/main/mushafs/hafs/kfqc/json/surah.json";
const MUSHAF_PAGE_URL = "https://cdn.quran.ws/svg/pages/v1.1.1/hafs-kfqc/";
const PAGE_COUNT = 604;

export async function initMushafPage() {
  const pageImage = document.getElementById("mushaf-page-image");
  const pageInput = document.getElementById("mushaf-page-number");
  const surahSelect = document.getElementById("mushaf-surah");
  const pageStatus = document.getElementById("mushaf-status");
  const pageLoading = document.getElementById("mushaf-page-loading");
  const pageError = document.getElementById("mushaf-page-error");
  const pageFrame = document.getElementById("mushaf-page-frame");
  const prevButton = document.getElementById("mushaf-prev");
  const nextButton = document.getElementById("mushaf-next");
  const audio = document.getElementById("mushaf-audio");
  const audioStatus = document.getElementById("mushaf-audio-status");
  const audioCurrent = document.getElementById("mushaf-audio-current");
  const playlistElement = document.getElementById("mushaf-playlist");
  const playlistCount = document.getElementById("mushaf-playlist-count");
  if (!pageImage || !pageInput || !surahSelect || !pageStatus) return;

  let surahs = [];
  let requestedPage = Number(new URLSearchParams(location.search).get("page")) || 1;
  requestedPage = Math.max(1, Math.min(PAGE_COUNT, requestedPage));

  const renderPage = (page) => {
    const safePage = Math.max(1, Math.min(PAGE_COUNT, Number(page) || 1));
    requestedPage = safePage;
    pageInput.value = String(safePage);
    pageStatus.textContent = `الصفحة ${safePage} من ${PAGE_COUNT}`;
    if (prevButton) prevButton.disabled = safePage <= 1;
    if (nextButton) nextButton.disabled = safePage >= PAGE_COUNT;
    if (pageFrame) pageFrame.setAttribute("aria-busy", "true");
    if (pageLoading) { pageLoading.hidden = false; pageLoading.textContent = `جارٍ تحميل الصفحة ${safePage}…`; }
    if (pageError) pageError.hidden = true;
    pageImage.hidden = true;
    pageImage.alt = `صفحة ${safePage} من مصحف المدينة بالرسم العثماني`;
    pageImage.onload = () => {
      if (Number(pageImage.dataset.requestedPage) !== safePage) return;
      pageImage.hidden = false;
      if (pageLoading) pageLoading.hidden = true;
      if (pageFrame) pageFrame.setAttribute("aria-busy", "false");
      if (pageError) pageError.hidden = true;
    };
    pageImage.onerror = () => {
      if (Number(pageImage.dataset.requestedPage) !== safePage) return;
      if (pageImage.dataset.sourceAttempt === "primary") {
        pageImage.dataset.sourceAttempt = "fallback";
        pageImage.src = `https://raw.githubusercontent.com/quran-ws/quran-svg/main/mushafs/hafs/kfqc/svg/${String(safePage).padStart(3, "0")}.svg`;
        return;
      }
      if (pageLoading) pageLoading.hidden = true;
      if (pageFrame) pageFrame.setAttribute("aria-busy", "false");
      if (pageError) pageError.hidden = false;
    };
    pageImage.dataset.requestedPage = String(safePage);
    pageImage.dataset.sourceAttempt = "primary";
    pageImage.src = `${MUSHAF_PAGE_URL}${String(safePage).padStart(3, "0")}.svg`;
    const url = new URL(location.href);
    url.searchParams.set("page", String(safePage));
    history.replaceState({}, "", url);
    updateSurahForPage(safePage);
  };

  const updateSurahForPage = (page) => {
    if (!surahs.length) return;
    let active = surahs[0];
    for (const surah of surahs) {
      if (Number(surah.pageNumber) > Number(page)) break;
      active = surah;
    }
    surahSelect.value = String(active.number);
  };

  const loadSurahs = async () => {
    try {
      const response = await fetch(SURAH_INDEX_URL, { headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error(`Surah index request failed: ${response.status}`);
      const data = await response.json();
      if (!Array.isArray(data) || data.length !== 114 || !data.every((item) => item.nameArabic && Number(item.pageNumber) >= 1)) {
        throw new Error("The Surah index has an unexpected format.");
      }
      surahs = data;
      surahSelect.innerHTML = data.map((surah) => `<option value="${Number(surah.number)}">${Number(surah.number)}. ${surah.nameArabic}</option>`).join("");
      surahSelect.disabled = false;
      updateSurahForPage(requestedPage);
    } catch (error) {
      console.error("Unable to load Mushaf surah index", error);
      surahSelect.innerHTML = '<option value="">تعذر تحميل أسماء السور</option>';
      surahSelect.disabled = true;
      if (pageStatus) pageStatus.textContent = `تعذر تحميل فهرس السور. يمكنك التنقل برقم الصفحة. ${pageStatus.textContent}`;
    }
  };

  let playlist = [];
  let currentTrack = -1;

  const renderPlaylist = () => {
    if (!playlistElement) return;
    if (playlistCount) playlistCount.textContent = playlist.length ? `${playlist.length} أجزاء` : "";
    if (!playlist.length) {
      playlistElement.innerHTML = '<li class="mushaf-playlist-empty" role="status">لا توجد تلاوات مضافة للمصحف حالياً.</li>';
      return;
    }
    playlistElement.innerHTML = playlist.map((track, index) => {
      const isCurrent = index === currentTrack;
      const start = Number(track.start_ayah);
      const end = Number(track.end_ayah);
      return `<li class="mushaf-playlist-item${isCurrent ? " is-current" : ""}">
        <button type="button" data-mushaf-track="${index}" aria-current="${isCurrent ? "true" : "false"}">
          <span>${index + 1}. تلاوة سورة البقرة</span>
          <small>الآيات ${start}–${end}</small>
        </button>
      </li>`;
    }).join("");
  };

  const selectTrack = async (index, autoplay = false) => {
    if (!Number.isInteger(index) || index < 0 || index >= playlist.length) return;
    const track = playlist[index];
    const start = Number(track.start_ayah);
    const end = Number(track.end_ayah);
    currentTrack = index;
    renderPlaylist();
    if (audioCurrent) audioCurrent.textContent = `الجزء ${index + 1} من ${playlist.length} — الآيات ${start}–${end}`;
    audio.hidden = false;
    const rawAudioUrl = String(track.audio_url || "");
    audio.src = /^https?:\/\//i.test(rawAudioUrl)
      ? rawAudioUrl
      : rawAudioUrl.startsWith("/api/")
        ? rawAudioUrl
        : rawAudioUrl.startsWith("/media/")
          ? `/api${rawAudioUrl}`
          : resolveMediaUrl(rawAudioUrl);
    audio.load();
    if (autoplay) {
      try {
        await audio.play();
        if (audioStatus) audioStatus.textContent = "سيبدأ الجزء التالي تلقائياً بعد انتهاء هذا الجزء.";
      } catch (error) {
        console.warn("Browser did not allow automatic playback of the next Mushaf track", error);
        if (audioStatus) audioStatus.textContent = "انتهى الجزء السابق. اضغط تشغيل للمتابعة إلى الجزء التالي.";
      }
    } else if (audioStatus) {
      audioStatus.textContent = "اختر تشغيل؛ سيتابع المشغل الأجزاء بالترتيب عند انتهائها.";
    }
  };

  const loadBaqaraPlaylist = async () => {
    try {
      const result = await apiRequest("/mushaf/playlist");
      playlist = (Array.isArray(result?.items) ? result.items : [])
        .filter((item) => item.audio_url && Number(item.start_ayah) >= 1 && Number(item.end_ayah) <= 286)
        .sort((a, b) => Number(a.start_ayah) - Number(b.start_ayah));
      if (!playlist.length) {
        audio.hidden = true;
        if (audioCurrent) audioCurrent.textContent = "لم تُضف تلاوات سورة البقرة إلى القائمة بعد.";
        if (audioStatus) audioStatus.textContent = "يمكن لمدير الموقع استيراد التسجيلات من لوحة الإدارة.";
        renderPlaylist();
        return;
      }
      await selectTrack(0, false);
    } catch (error) {
      console.error("Unable to load the Baqarah recitation playlist", error);
      audio.hidden = true;
      if (audioCurrent) audioCurrent.textContent = "تعذر تحميل قائمة التلاوة حالياً.";
      if (audioStatus) audioStatus.textContent = "تحقق من اتصال الموقع ثم أعد تحميل الصفحة.";
      renderPlaylist();
    }
  };

  playlistElement?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-mushaf-track]");
    if (button) selectTrack(Number(button.dataset.mushafTrack), false);
  });
  audio?.addEventListener("ended", () => {
    if (currentTrack >= 0 && currentTrack + 1 < playlist.length) selectTrack(currentTrack + 1, true);
    else if (audioStatus) audioStatus.textContent = "اكتملت تلاوة سورة البقرة.";
  });
  audio?.addEventListener("error", () => {
    if (audioStatus) audioStatus.textContent = "تعذر تشغيل هذا الجزء. اختر جزءاً آخر أو حاول مرة أخرى لاحقاً.";
  });

  document.getElementById("mushaf-retry")?.addEventListener("click", () => renderPage(requestedPage));
  prevButton?.addEventListener("click", () => renderPage(requestedPage - 1));
  nextButton?.addEventListener("click", () => renderPage(requestedPage + 1));
  pageInput.addEventListener("change", () => renderPage(pageInput.value));
  pageInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); renderPage(pageInput.value); pageInput.blur(); }
  });
  surahSelect.addEventListener("change", () => {
    const selected = surahs.find((surah) => String(surah.number) === surahSelect.value);
    if (selected) renderPage(selected.pageNumber);
  });

  renderPage(requestedPage);
  await Promise.all([loadSurahs(), loadBaqaraPlaylist()]);
}
