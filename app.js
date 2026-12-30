(() => {
  const DATA = window.FLASHCARD_DATA;
  if (!DATA || !Array.isArray(DATA.cards)) {
    console.error('FLASHCARD_DATA is missing.');
    return;
  }

  const VOCAB_DECK = Array.isArray(DATA.vocabDeck) ? DATA.vocabDeck : [];
  const cardById = new Map(DATA.cards.map((c) => [c.id, c]));
  const vocabById = new Map(VOCAB_DECK.map((v) => [v.id, v]));
  const vocabByWord = new Map(VOCAB_DECK.map((v) => [v.word, v]));

  const SRS_STORAGE_KEY = 'restaurant_jp_srs_v1';
  const SESSION_STORAGE_KEY = 'restaurant_jp_session_v1';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const RATING_META = {
    again: { label: '再複習', cls: 'again' },
    hard: { label: '有點難', cls: 'hard' },
    good: { label: '記住了', cls: 'good' },
    easy: { label: '很簡單', cls: 'easy' },
  };

  // =========================================================================
  // Dual-Scope Spaced Repetition (Sentence & Vocab independent SRS)
  // =========================================================================
  function createEmptyStore() {
    return {
      version: 2,
      cards: {},
      daily: {},
      history: [],
      vocabCards: {},
      vocabDaily: {},
      vocabHistory: [],
    };
  }

  function loadSrsStore() {
    try {
      const raw = window.localStorage.getItem(SRS_STORAGE_KEY);
      if (!raw) return createEmptyStore();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return createEmptyStore();
      return {
        version: 2,
        cards: parsed.cards && typeof parsed.cards === 'object' ? parsed.cards : {},
        daily: parsed.daily && typeof parsed.daily === 'object' ? parsed.daily : {},
        history: Array.isArray(parsed.history) ? parsed.history : [],
        vocabCards: parsed.vocabCards && typeof parsed.vocabCards === 'object' ? parsed.vocabCards : {},
        vocabDaily: parsed.vocabDaily && typeof parsed.vocabDaily === 'object' ? parsed.vocabDaily : {},
        vocabHistory: Array.isArray(parsed.vocabHistory) ? parsed.vocabHistory : [],
      };
    } catch {
      return createEmptyStore();
    }
  }

  let srsStore = loadSrsStore();

  function saveSrsStore() {
    try {
      window.localStorage.setItem(SRS_STORAGE_KEY, JSON.stringify(srsStore));
    } catch (err) {
      console.warn('Unable to save SRS data to localStorage:', err);
    }
  }

  function getScopeBucket(scope) {
    if (scope === 'vocab') {
      return {
        items: VOCAB_DECK,
        records: srsStore.vocabCards,
        daily: srsStore.vocabDaily,
        history: srsStore.vocabHistory,
        unit: '個',
      };
    }
    return {
      items: DATA.cards,
      records: srsStore.cards,
      daily: srsStore.daily,
      history: srsStore.history,
      unit: '句',
    };
  }

  function toDateKey(dateLike) {
    const d = dateLike instanceof Date ? dateLike : new Date(dateLike);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function startOfLocalDay(dateLike) {
    const d = dateLike instanceof Date ? new Date(dateLike) : new Date(dateLike);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function formatIntervalDays(days) {
    if (days < 1) {
      const hours = Math.max(1, Math.round(days * 24));
      return `${hours} 小時後`;
    }
    if (days < 30) return `${Math.round(days)} 天後`;
    const months = Math.round((days / 30) * 10) / 10;
    return `${months % 1 === 0 ? Math.round(months) : months} 個月後`;
  }

  function formatRelativeDue(dueAt, now = Date.now()) {
    if (!dueAt) return '尚未排程';
    const diff = dueAt - now;
    if (diff <= 0) return '現在到期';
    const mins = Math.round(diff / 60000);
    if (mins < 60) return `${Math.max(1, mins)} 分鐘後`;
    const hours = Math.round(diff / 3600000);
    if (hours < 24) return `${hours} 小時後`;
    const days = Math.round(diff / DAY_MS);
    if (days < 30) return `${days} 天後`;
    const months = Math.round((days / 30) * 10) / 10;
    return `${months % 1 === 0 ? Math.round(months) : months} 個月後`;
  }

  function formatTimestamp(ts) {
    const d = new Date(ts);
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${m}/${day} ${hh}:${mm}`;
  }

  function getItemRecord(scope, id) {
    return getScopeBucket(scope).records[String(id)] || null;
  }

  function getItemStatus(scope, id, now = Date.now()) {
    const rec = getItemRecord(scope, id);
    if (!rec || !rec.totalReviews) return 'new';
    if (rec.dueAt && rec.dueAt <= now) return 'due';
    if (rec.intervalDays >= 7 || rec.reps >= 3) return 'mastered';
    return 'learning';
  }

  function previewNextSchedule(record, rating, now = Date.now()) {
    const prevReps = record ? record.reps || 0 : 0;
    const prevInterval = record ? record.intervalDays || 0 : 0;
    const prevEase = record ? record.ease || 2.5 : 2.5;

    if (rating === 'again') {
      return {
        reps: 0,
        intervalDays: 0,
        ease: Math.max(1.3, round2(prevEase - 0.2)),
        dueAt: now + 10 * 60 * 1000,
        label: '10 分鐘後',
      };
    }

    if (rating === 'hard') {
      const ease = Math.max(1.3, round2(prevEase - 0.15));
      if (prevReps === 0 || prevInterval < 1) {
        return {
          reps: 1,
          intervalDays: 0.5,
          ease,
          dueAt: now + 12 * 3600 * 1000,
          label: '12 小時後',
        };
      }
      const intervalDays = Math.max(1, Math.round(prevInterval * 1.2));
      return {
        reps: prevReps,
        intervalDays,
        ease,
        dueAt: now + intervalDays * DAY_MS,
        label: formatIntervalDays(intervalDays),
      };
    }

    if (rating === 'good') {
      const reps = prevReps + 1;
      let intervalDays;
      if (reps === 1) intervalDays = 1;
      else if (reps === 2) intervalDays = 3;
      else if (reps === 3) intervalDays = 7;
      else intervalDays = Math.max(prevInterval + 1, Math.round(prevInterval * prevEase));
      return {
        reps,
        intervalDays,
        ease: prevEase,
        dueAt: now + intervalDays * DAY_MS,
        label: formatIntervalDays(intervalDays),
      };
    }

    // easy
    const reps = prevReps + 1;
    const ease = Math.min(3.0, round2(prevEase + 0.15));
    let intervalDays;
    if (reps === 1) intervalDays = 4;
    else if (reps === 2) intervalDays = 7;
    else intervalDays = Math.max(prevInterval + 2, Math.round(prevInterval * prevEase * 1.3));
    return {
      reps,
      intervalDays,
      ease,
      dueAt: now + intervalDays * DAY_MS,
      label: formatIntervalDays(intervalDays),
    };
  }

  function recordItemReview(scope, id, rating) {
    const now = Date.now();
    const bucket = getScopeBucket(scope);
    const prev = bucket.records[String(id)] || null;
    const next = previewNextSchedule(prev, rating, now);

    bucket.records[String(id)] = {
      reps: next.reps,
      intervalDays: next.intervalDays,
      ease: next.ease,
      dueAt: next.dueAt,
      lastReviewedAt: now,
      lastRating: rating,
      lapses: (prev ? prev.lapses || 0 : 0) + (rating === 'again' ? 1 : 0),
      totalReviews: (prev ? prev.totalReviews || 0 : 0) + 1,
    };

    const todayKey = toDateKey(now);
    if (!bucket.daily[todayKey]) {
      bucket.daily[todayKey] = { reviewed: 0, again: 0, hard: 0, good: 0, easy: 0 };
    }
    bucket.daily[todayKey].reviewed += 1;
    bucket.daily[todayKey][rating] = (bucket.daily[todayKey][rating] || 0) + 1;

    bucket.history.unshift({
      cardId: id,
      rating,
      timestamp: now,
      nextLabel: next.label,
    });
    if (bucket.history.length > 150) {
      bucket.history.length = 150;
    }

    saveSrsStore();
    return next;
  }

  function computeStreak(scope, now = Date.now()) {
    const daily = getScopeBucket(scope).daily;
    let streak = 0;
    const cursor = new Date(now);
    cursor.setHours(12, 0, 0, 0);

    const todayKey = toDateKey(cursor);
    const todayReviewed = daily[todayKey] && daily[todayKey].reviewed > 0;
    if (!todayReviewed) {
      cursor.setDate(cursor.getDate() - 1);
    }

    while (true) {
      const key = toDateKey(cursor);
      if (daily[key] && daily[key].reviewed > 0) {
        streak += 1;
        cursor.setDate(cursor.getDate() - 1);
      } else {
        break;
      }
    }
    return streak;
  }

  function countStatuses(scope, itemsList, now = Date.now()) {
    const counts = { all: itemsList.length, due: 0, new: 0, learning: 0, mastered: 0 };
    for (const item of itemsList) {
      const st = getItemStatus(scope, item.id, now);
      counts[st] += 1;
    }
    return counts;
  }

  function itemMatchesCategory(scope, item, category) {
    if (category === 'ALL') return true;
    if (scope === 'vocab') {
      return Array.isArray(item.categories) && item.categories.includes(category);
    }
    return item.category === category;
  }

  // =========================================================================
  // Session Persistence (Separate Last Position for Sentence & Vocab)
  // =========================================================================
  function createDefaultModeState() {
    return {
      category: 'ALL',
      srsFilter: 'all',
      shuffled: false,
      deck: [],
      index: 0,
    };
  }

  const state = {
    studyMode: 'sentence', // 'sentence' | 'vocab'
    statsScope: 'sentence', // 'sentence' | 'vocab'
    direction: 'zh-ja',     // 'zh-ja' | 'ja-zh'
    view: 'focus',          // 'focus' | 'grid' | 'stats'
    logTab: 'schedule',     // 'schedule' | 'history'
    isFlipped: false,
    searchQuery: '',
    gridFlippedIds: new Set(),
    menuOpen: false,
    vocabMask: false,
    revealedVocabWords: new Set(),
    modes: {
      sentence: createDefaultModeState(),
      vocab: createDefaultModeState(),
    },
  };

  function curMode() {
    return state.modes[state.studyMode];
  }

  function loadSessionState() {
    try {
      const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function serializeModeState(modeObj) {
    const cur = modeObj.deck[modeObj.index];
    return {
      category: modeObj.category,
      srsFilter: modeObj.srsFilter,
      shuffled: modeObj.shuffled,
      cardId: cur ? cur.id : null,
      index: modeObj.index,
      deckOrder: modeObj.shuffled ? modeObj.deck.map((c) => c.id) : null,
    };
  }

  function saveSessionState() {
    try {
      const payload = {
        version: 2,
        studyMode: state.studyMode,
        direction: state.direction,
        vocabMask: state.vocabMask,
        sentence: serializeModeState(state.modes.sentence),
        vocab: serializeModeState(state.modes.vocab),
        updatedAt: Date.now(),
      };
      window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or private mode restrictions
    }
  }

  // =========================================================================
  // DOM References
  // =========================================================================
  const slimStatusEl = document.getElementById('slim-status');
  const slimDueDotEl = document.getElementById('slim-due-dot');
  const btnToggleMenu = document.getElementById('btn-toggle-menu');
  const menuToggleLabelEl = document.getElementById('menu-toggle-label');
  const menuDrawerEl = document.getElementById('menu-drawer');
  const srsFilterBarEl = document.getElementById('srs-filter-bar');

  const totalCountEl = document.getElementById('total-count');
  const headerDueSummaryEl = document.getElementById('header-due-summary');
  const navDueDotEl = document.getElementById('nav-due-dot');
  const categoryBarEl = document.getElementById('category-bar');
  const categoryChipsEl = document.getElementById('category-chips');

  const focusSectionEl = document.getElementById('focus-section');
  const gridSectionEl = document.getElementById('grid-section');
  const statsSectionEl = document.getElementById('stats-section');

  const deckCounterEl = document.getElementById('deck-counter');
  const scrubberPreviewEl = document.getElementById('scrubber-preview');
  const scrubberBarEl = document.getElementById('scrubber-bar');
  const cardScrubberEl = document.getElementById('card-scrubber');
  const scrubberMinEl = document.getElementById('scrubber-min');
  const scrubberMaxEl = document.getElementById('scrubber-max');
  const cardStageEl = document.getElementById('card-stage');
  const focusEmptyEl = document.getElementById('focus-empty');
  const focusEmptyTitleEl = document.getElementById('focus-empty-title');
  const focusEmptyDescEl = document.getElementById('focus-empty-desc');
  const focusCardEl = document.getElementById('focus-card');
  const focusFrontEl = document.getElementById('focus-front');
  const focusBackEl = document.getElementById('focus-back');
  const srsRatePanelEl = document.getElementById('srs-rate-panel');
  const srsRatePromptEl = document.getElementById('srs-rate-prompt');
  const srsRateButtonsEl = document.getElementById('srs-rate-buttons');
  const focusNavBarEl = document.getElementById('focus-nav-bar');
  const btnPrev = document.getElementById('btn-prev');
  const btnNext = document.getElementById('btn-next');
  const btnFlip = document.getElementById('btn-flip');
  const btnShuffle = document.getElementById('btn-shuffle');
  const btnReset = document.getElementById('btn-reset');
  const btnEmptyAll = document.getElementById('btn-empty-all');
  const btnEmptyStats = document.getElementById('btn-empty-stats');

  const cardsGridEl = document.getElementById('cards-grid');
  const gridSearchEl = document.getElementById('grid-search');
  const gridCountEl = document.getElementById('grid-count');
  const btnFlipAll = document.getElementById('btn-flip-all');
  const btnUnflipAll = document.getElementById('btn-unflip-all');

  const statsSentenceTotalEl = document.getElementById('stats-sentence-total');
  const statsVocabTotalEl = document.getElementById('stats-vocab-total');
  const kpiDueCountEl = document.getElementById('kpi-due-count');
  const kpiDueSubEl = document.getElementById('kpi-due-sub');
  const kpiMasteredCountEl = document.getElementById('kpi-mastered-count');
  const kpiMasteredTotalEl = document.getElementById('kpi-mastered-total');
  const kpiMasteredBarEl = document.getElementById('kpi-mastered-bar');
  const kpiMasteredSubEl = document.getElementById('kpi-mastered-sub');
  const kpiTodayReviewsEl = document.getElementById('kpi-today-reviews');
  const kpiTotalReviewsEl = document.getElementById('kpi-total-reviews');
  const kpiStreakDaysEl = document.getElementById('kpi-streak-days');
  const kpiRetentionSubEl = document.getElementById('kpi-retention-sub');
  const btnStartDue = document.getElementById('btn-start-due');
  const forecastBarsEl = document.getElementById('forecast-bars');
  const activityBarsEl = document.getElementById('activity-bars');
  const scenarioProgressListEl = document.getElementById('scenario-progress-list');
  const logTabScheduleEl = document.getElementById('log-tab-schedule');
  const logTabHistoryEl = document.getElementById('log-tab-history');
  const btnExportSrs = document.getElementById('btn-export-srs');
  const btnImportSrs = document.getElementById('btn-import-srs');
  const importSrsInput = document.getElementById('import-srs-input');
  const btnClearSrs = document.getElementById('btn-clear-srs');

  const sourceFooterEl = document.getElementById('source-footer');
  const audioToastEl = document.getElementById('audio-toast');

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function showToast(msg) {
    if (!audioToastEl) return;
    audioToastEl.textContent = msg;
    audioToastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      audioToastEl.classList.remove('is-visible');
    }, 3000);
  }

  // =========================================================================
  // Japanese Audio Playback
  // =========================================================================
  let playToken = 0;
  let activeAudioBtn = null;
  let currentAudio = null;
  let speakDelayTimer = null;

  const NOVELTY_VOICE_RE = /\b(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|bells|boing|bubbles|cellos|trinoids|whisper|zarvox|albert|bad news|bahh|good news|jester|organ|superstar|wobble)\b/i;

  function clearSpeakingIndicator() {
    if (activeAudioBtn) {
      activeAudioBtn.classList.remove('is-speaking');
      activeAudioBtn = null;
    }
  }

  function stopAudio() {
    playToken += 1;
    if (speakDelayTimer) {
      clearTimeout(speakDelayTimer);
      speakDelayTimer = null;
    }
    if (currentAudio) {
      currentAudio.onended = null;
      currentAudio.onerror = null;
      currentAudio.pause();
      currentAudio.src = '';
      currentAudio = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    clearSpeakingIndicator();
  }

  function pickNaturalJapaneseVoice() {
    if (!('speechSynthesis' in window)) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    const jaVoices = voices.filter((v) => /^ja([-_]|$)/i.test(v.lang || ''));
    if (jaVoices.length === 0) return null;

    const natural = jaVoices.filter((v) => !NOVELTY_VOICE_RE.test(v.name || ''));
    const pool = natural.length > 0 ? natural : jaVoices;

    const priorities = [
      /Google\s*日本語/i,
      /Nanami|Keita|Haruka|Ayumi|Ichiro|Sayaka/i,
      /Kyoko.*(Enhanced|Premium)/i,
      /Otoya.*(Enhanced|Premium)/i,
      /O-Ren|Hattori/i,
      /Kyoko/i,
      /Otoya/i,
    ];
    for (const pattern of priorities) {
      const match = pool.find((v) => pattern.test(v.name || ''));
      if (match) return match;
    }
    return pool[0];
  }

  function playGoogleTTS(text, rate, token, onFail) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&tl=ja&client=tw-ob&q=${encodeURIComponent(text)}`;
    const audio = new Audio(url);
    audio.preload = 'auto';
    audio.playbackRate = rate;
    if ('preservesPitch' in audio) audio.preservesPitch = true;
    if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;
    if ('mozPreservesPitch' in audio) audio.mozPreservesPitch = true;

    currentAudio = audio;

    let settled = false;
    const failOnce = () => {
      if (settled || token !== playToken) return;
      settled = true;
      if (currentAudio === audio) currentAudio = null;
      onFail();
    };

    const loadTimeout = setTimeout(() => {
      if (audio.readyState === 0 && !settled) {
        audio.pause();
        failOnce();
      }
    }, 4500);

    audio.onplaying = () => clearTimeout(loadTimeout);
    audio.onended = () => {
      clearTimeout(loadTimeout);
      if (token !== playToken) return;
      if (currentAudio === audio) currentAudio = null;
      clearSpeakingIndicator();
    };
    audio.onerror = () => {
      clearTimeout(loadTimeout);
      failOnce();
    };

    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {
        clearTimeout(loadTimeout);
        failOnce();
      });
    }
  }

  function playWebSpeechFallback(text, rate, token) {
    if (token !== playToken) return;
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      clearSpeakingIndicator();
      showToast('無法播放日文語音，請確認網路連線。');
      return;
    }

    const jaVoice = pickNaturalJapaneseVoice();
    if (!jaVoice) {
      clearSpeakingIndicator();
      showToast('網路語音暫時無法載入，且系統未偵測到可用的日文語音包。');
      return;
    }

    const startSpeak = () => {
      if (token !== playToken) return;
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'ja-JP';
      utter.voice = jaVoice;
      utter.rate = rate;

      utter.onend = () => {
        if (token === playToken) clearSpeakingIndicator();
      };
      utter.onerror = (e) => {
        if (token !== playToken) return;
        clearSpeakingIndicator();
        if (e && (e.error === 'canceled' || e.error === 'interrupted')) return;
        showToast('語音播放失敗，請稍後再試。');
      };

      window.speechSynthesis.speak(utter);
    };

    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      window.speechSynthesis.cancel();
      speakDelayTimer = setTimeout(startSpeak, 60);
    } else {
      startSpeak();
    }
  }

  function speakText(text, rate = 1.0, triggerBtn = null) {
    if (!text) return;
    stopAudio();
    const token = playToken;

    if (triggerBtn) {
      activeAudioBtn = triggerBtn;
      activeAudioBtn.classList.add('is-speaking');
    }

    playGoogleTTS(text, rate, token, () => {
      playWebSpeechFallback(text, rate, token);
    });
  }

  function speakCurrentItem(item, scope, rate = 1.0, triggerBtn = null) {
    if (!item) return;
    const text = scope === 'vocab' ? (item.tts || item.word) : (item.tts || item.ja);
    speakText(text, rate, triggerBtn);
  }

  if ('speechSynthesis' in window) {
    window.speechSynthesis.getVoices();
    if (typeof window.speechSynthesis.onvoiceschanged !== 'undefined') {
      window.speechSynthesis.onvoiceschanged = () => pickNaturalJapaneseVoice();
    }
  }

  // =========================================================================
  // Deck Management (Supports both 'sentence' & 'vocab')
  // =========================================================================
  function shuffleArray(list) {
    const arr = [...list];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function getCategoryBaseItems(scope, category) {
    const all = getScopeBucket(scope).items;
    return category === 'ALL'
      ? all
      : all.filter((item) => itemMatchesCategory(scope, item, category));
  }

  function rebuildDeckForMode(scope, preserveIndex = false) {
    const modeObj = state.modes[scope];
    const now = Date.now();
    const base = getCategoryBaseItems(scope, modeObj.category);
    let filtered = base;

    if (modeObj.srsFilter !== 'all') {
      filtered = base.filter((item) => getItemStatus(scope, item.id, now) === modeObj.srsFilter);
      if (modeObj.srsFilter === 'due') {
        filtered.sort((a, b) => {
          const da = (getItemRecord(scope, a.id) || {}).dueAt || 0;
          const db = (getItemRecord(scope, b.id) || {}).dueAt || 0;
          return da - db;
        });
      }
    }

    modeObj.deck = modeObj.shuffled ? shuffleArray(filtered) : [...filtered];
    if (preserveIndex) {
      modeObj.index = modeObj.deck.length === 0 ? 0 : Math.min(modeObj.index, modeObj.deck.length - 1);
    } else {
      modeObj.index = 0;
    }
    if (scope === state.studyMode) {
      state.isFlipped = false;
      state.revealedVocabWords.clear();
    }
  }

  // =========================================================================
  // Card Face Builders (Sentence Cards & Dedicated Vocab Cards)
  // =========================================================================
  function statusBadgeHtml(scope, id) {
    const now = Date.now();
    const status = getItemStatus(scope, id, now);
    const rec = getItemRecord(scope, id);
    if (status === 'new') {
      return '<span class="srs-status-pill is-new">未學新卡</span>';
    }
    if (status === 'due') {
      return '<span class="srs-status-pill is-due">待複習</span>';
    }
    if (status === 'mastered') {
      return `<span class="srs-status-pill is-mastered">已熟記 · ${escapeHtml(formatRelativeDue(rec.dueAt, now))}</span>`;
    }
    return `<span class="srs-status-pill is-learning">學習中 · ${escapeHtml(formatRelativeDue(rec.dueAt, now))}</span>`;
  }

  function audioControlsHtml(scope, item, compact = false) {
    const label = scope === 'vocab' ? (compact ? '發音' : '播放單字發音') : (compact ? '發音' : '播放日文發音');
    return `
      <div class="audio-controls">
        <button type="button" class="audio-btn" data-speak-scope="${scope}" data-speak-id="${item.id}" data-rate="1.0" title="播放日文發音">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
          </svg>
          <span>${label}</span>
        </button>
        <button type="button" class="audio-btn secondary" data-speak-scope="${scope}" data-speak-id="${item.id}" data-rate="0.72" title="慢速播放日文發音">
          <span>${compact ? '0.7x' : '慢速 0.7x'}</span>
        </button>
      </div>
    `;
  }

  function sentenceVocabBoxHtml(card, compact = false) {
    if (!Array.isArray(card.vocab) || card.vocab.length === 0) return '';
    const isMaskOn = !compact && state.vocabMask;

    const chipsHtml = card.vocab
      .map((item) => {
        const speakPayload = escapeHtml(item.tts || item.word);
        const wordEsc = escapeHtml(item.word);
        const isRevealed = !isMaskOn || state.revealedVocabWords.has(item.word);
        const readingHtml =
          isRevealed && item.reading
            ? `<span class="vocab-reading">${escapeHtml(item.reading)}</span>`
            : '';
        const meaningHtml = isRevealed
          ? `<span class="vocab-meaning">${escapeHtml(item.meaning)}</span>`
          : '<span class="vocab-masked-tag">點擊揭曉意思與讀音</span>';
        const hasVocabCard = vocabByWord.has(item.word);
        const jumpBtnHtml =
          !compact && hasVocabCard
            ? `<button type="button" class="vocab-jump-btn" data-open-vocab-word="${wordEsc}" title="前往「${wordEsc}」單字記憶卡（看聯想與片語）">↗</button>`
            : '';

        return `
          <div class="vocab-item-row">
            <button
              type="button"
              class="vocab-chip ${isRevealed ? '' : 'is-masked'}"
              data-speak-word="${speakPayload}"
              data-vocab-word="${wordEsc}"
              title="${isRevealed ? `點擊聽「${wordEsc}」發音` : `點擊揭曉「${wordEsc}」並聽發音`}"
            >
              <span class="vocab-top">
                <span class="vocab-word">${wordEsc}</span>
                ${readingHtml}
                <svg class="vocab-speaker" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                </svg>
              </span>
              ${meaningHtml}
            </button>
            ${jumpBtnHtml}
          </div>
        `;
      })
      .join('');

    const rightControl = compact
      ? ''
      : `<button type="button" class="vocab-mask-btn" data-toggle-vocab-mask aria-pressed="${state.vocabMask}">${state.vocabMask ? '遮罩自測：開' : '遮罩自測'}</button>`;

    return `
      <div class="vocab-box" aria-label="重點單字">
        <div class="vocab-header">
          <div class="vocab-title">重點單字</div>
          ${rightControl}
        </div>
        <div class="vocab-grid">${chipsHtml}</div>
      </div>
    `;
  }

  function grammarBoxHtml(card) {
    if (!Array.isArray(card.grammar) || card.grammar.length === 0) return '';
    const itemsHtml = card.grammar
      .map(
        (item) => `
          <li class="grammar-item">
            <span class="grammar-point">${escapeHtml(item.point)}</span>
            <span class="grammar-desc">${escapeHtml(item.desc)}</span>
          </li>
        `
      )
      .join('');
    return `
      <div class="grammar-box" aria-label="文法解析">
        <div class="grammar-title">文法解析</div>
        <ul class="grammar-list">${itemsHtml}</ul>
      </div>
    `;
  }

  function buildSentenceFaces(card, compact = false) {
    const numLabel = `#${String(card.id).padStart(2, '0')}`;
    const catLabel = escapeHtml(card.category);
    const jaText = escapeHtml(card.ja);
    const kanaText = escapeHtml(card.kana);
    const romajiText = escapeHtml(card.romaji);
    const zhText = escapeHtml(card.zh);
    const vocabHtml = sentenceVocabBoxHtml(card, compact);
    const grammarHtml = grammarBoxHtml(card);
    const srsBadge = statusBadgeHtml('sentence', card.id);

    if (state.direction === 'zh-ja') {
      const frontHtml = `
        <div class="card-header">
          <div class="card-meta-left">
            <span class="card-badge">${catLabel}</span>
            <span class="card-num">${numLabel}</span>
            ${srsBadge}
          </div>
          <span class="side-tag front-tag">中文題目</span>
        </div>
        <div class="card-body">
          <div class="prompt-main">${zhText}</div>
        </div>
        <div class="card-footer">
          <span>點擊卡片翻面看日文、單字與文法解析</span>
        </div>
      `;

      const backBodyHtml = compact
        ? `
          <div class="card-body">
            <div class="answer-ja">${jaText}</div>
            <div class="answer-kana">${kanaText}</div>
            <div class="answer-romaji">${romajiText}</div>
            ${audioControlsHtml('sentence', card, compact)}
            ${vocabHtml}
            ${grammarHtml}
            <div class="answer-divider"></div>
            <div class="answer-zh">${zhText}</div>
          </div>
        `
        : `
          <div class="card-body has-side-vocab">
            <div class="back-main-col">
              <div class="answer-ja">${jaText}</div>
              <div class="answer-kana">${kanaText}</div>
              <div class="answer-romaji">${romajiText}</div>
              ${audioControlsHtml('sentence', card, compact)}
              ${grammarHtml}
              <div class="answer-divider"></div>
              <div class="answer-zh">${zhText}</div>
            </div>
            <aside class="back-vocab-col">
              ${vocabHtml}
            </aside>
          </div>
        `;

      const backHtml = `
        <div class="card-header">
          <div class="card-meta-left">
            <span class="card-badge">${catLabel}</span>
            <span class="card-num">${numLabel}</span>
            ${srsBadge}
          </div>
          <span class="side-tag back-tag">日文解答</span>
        </div>
        ${backBodyHtml}
        <div class="card-footer">
          <span>點擊翻回正面 · 右側點 ↗ 可進單字記憶卡</span>
        </div>
      `;
      return { frontHtml, backHtml };
    }

    const frontHtml = `
      <div class="card-header">
        <div class="card-meta-left">
          <span class="card-badge">${catLabel}</span>
          <span class="card-num">${numLabel}</span>
          ${srsBadge}
        </div>
        <span class="side-tag front-tag">日文題目</span>
      </div>
      <div class="card-body">
        <div class="prompt-main is-ja">${jaText}</div>
        ${audioControlsHtml('sentence', card, compact)}
      </div>
      <div class="card-footer">
        <span>點擊卡片翻面看中文、單字與文法解析</span>
      </div>
    `;

    const backBodyJaZhHtml = compact
      ? `
        <div class="card-body">
          <div class="answer-zh is-primary">${zhText}</div>
          <div class="answer-divider"></div>
          <div class="answer-kana">${kanaText}</div>
          <div class="answer-romaji">${romajiText}</div>
          ${audioControlsHtml('sentence', card, compact)}
          ${vocabHtml}
          ${grammarHtml}
        </div>
      `
      : `
        <div class="card-body has-side-vocab">
          <div class="back-main-col">
            <div class="answer-zh is-primary">${zhText}</div>
            <div class="answer-divider"></div>
            <div class="answer-kana">${kanaText}</div>
            <div class="answer-romaji">${romajiText}</div>
            ${audioControlsHtml('sentence', card, compact)}
            ${grammarHtml}
          </div>
          <aside class="back-vocab-col">
            ${vocabHtml}
          </aside>
        </div>
      `;

    const backHtml = `
      <div class="card-header">
        <div class="card-meta-left">
          <span class="card-badge">${catLabel}</span>
          <span class="card-num">${numLabel}</span>
          ${srsBadge}
        </div>
        <span class="side-tag back-tag">中文、單字與文法</span>
      </div>
      ${backBodyJaZhHtml}
      <div class="card-footer">
        <span>點擊翻回正面 · 右側點 ↗ 可進單字記憶卡</span>
      </div>
    `;
    return { frontHtml, backHtml };
  }

  function buildVocabFaces(item, compact = false) {
    const numLabel = `V${String(item.id).padStart(3, '0')}`;
    const catLabel = escapeHtml((item.categories && item.categories[0]) || '餐廳日文');
    const wordText = escapeHtml(item.word);
    const readingText = escapeHtml(item.reading || item.word);
    const romajiText = escapeHtml(item.romaji || '');
    const meaningText = escapeHtml(item.meaning);
    const srsBadge = statusBadgeHtml('vocab', item.id);

    const mnemonicHtml = item.mnemonic
      ? `
        <div class="mnemonic-box" aria-label="聯想記憶法">
          <div class="mnemonic-title">聯想記憶</div>
          <div class="mnemonic-text">${escapeHtml(item.mnemonic)}</div>
        </div>
      `
      : '';

    const collocHtml =
      Array.isArray(item.collocations) && item.collocations.length > 0
        ? `
          <div class="colloc-box" aria-label="常用搭配片語">
            <div class="vocab-header">
              <div class="vocab-title">常用搭配片語</div>
              ${compact ? '' : '<span class="vocab-hint">點擊聽發音</span>'}
            </div>
            <div class="colloc-list">
              ${item.collocations
                .map((col) => {
                  const payload = escapeHtml(col.tts || col.ja);
                  return `
                    <button type="button" class="colloc-chip" data-speak-word="${payload}" title="點擊播放片語發音">
                      <span class="colloc-top">
                        <span class="colloc-ja">${escapeHtml(col.ja)}</span>
                        <svg class="vocab-speaker" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                          <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                        </svg>
                      </span>
                      <span class="colloc-kana">${escapeHtml(col.kana)}</span>
                      <span class="colloc-zh">${escapeHtml(col.zh)}</span>
                    </button>
                  `;
                })
                .join('')}
            </div>
          </div>
        `
        : '';

    const sourceCards = (item.cardIds || []).map((cid) => cardById.get(cid)).filter(Boolean);
    const sourceCardsHtml =
      !compact && sourceCards.length > 0
        ? `
          <div class="source-cards-box" aria-label="本課例句出處">
            <div class="grammar-title">本課例句出處（點擊回原句）</div>
            <div class="source-cards-list">
              ${sourceCards
                .slice(0, 3)
                .map(
                  (sc) => `
                    <button type="button" class="source-card-link" data-jump-card="${sc.id}" data-jump-scope="sentence">
                      <span class="source-card-ja">#${String(sc.id).padStart(2, '0')} ${escapeHtml(sc.ja)}</span>
                      <span class="source-card-zh">${escapeHtml(sc.zh)}</span>
                    </button>
                  `
                )
                .join('')}
            </div>
          </div>
        `
        : '';

    const readingBlock = item.reading ? `<div class="answer-kana">${readingText}</div>` : '';

    if (state.direction === 'zh-ja') {
      const frontHtml = `
        <div class="card-header">
          <div class="card-meta-left">
            <span class="card-badge">${catLabel}</span>
            <span class="card-num">${numLabel}</span>
            ${srsBadge}
          </div>
          <span class="side-tag front-tag">單字 · 中文題目</span>
        </div>
        <div class="card-body">
          <div class="prompt-main">${meaningText}</div>
        </div>
        <div class="card-footer">
          <span>點擊卡片翻面看日文單字、聯想記憶與搭配片語</span>
        </div>
      `;

      const backBodyHtml = compact
        ? `
          <div class="card-body">
            <div class="answer-ja">${wordText}</div>
            ${readingBlock}
            <div class="answer-romaji">${romajiText}</div>
            ${audioControlsHtml('vocab', item, compact)}
            ${mnemonicHtml}
            ${collocHtml}
            <div class="answer-divider"></div>
            <div class="answer-zh">${meaningText}</div>
          </div>
        `
        : `
          <div class="card-body has-side-vocab">
            <div class="back-main-col">
              <div class="vocab-word-hero">${wordText}</div>
              ${readingBlock}
              <div class="answer-romaji">${romajiText}</div>
              ${audioControlsHtml('vocab', item, compact)}
              ${mnemonicHtml}
              <div class="answer-divider"></div>
              <div class="answer-zh">${meaningText}</div>
            </div>
            <aside class="back-vocab-col">
              ${collocHtml}
              ${sourceCardsHtml}
            </aside>
          </div>
        `;

      const backHtml = `
        <div class="card-header">
          <div class="card-meta-left">
            <span class="card-badge">${catLabel}</span>
            <span class="card-num">${numLabel}</span>
            ${srsBadge}
          </div>
          <span class="side-tag back-tag">單字記憶卡</span>
        </div>
        ${backBodyHtml}
        <div class="card-footer">
          <span>點擊翻回正面 · 下方可評分排定單字複習時間</span>
        </div>
      `;
      return { frontHtml, backHtml };
    }

    // ja-zh mode for vocab
    const frontHtml = `
      <div class="card-header">
        <div class="card-meta-left">
          <span class="card-badge">${catLabel}</span>
          <span class="card-num">${numLabel}</span>
          ${srsBadge}
        </div>
        <span class="side-tag front-tag">單字 · 日文題目</span>
      </div>
      <div class="card-body">
        <div class="vocab-word-hero">${wordText}</div>
        ${audioControlsHtml('vocab', item, compact)}
      </div>
      <div class="card-footer">
        <span>點擊卡片翻面看中文意思、聯想記憶與搭配片語</span>
      </div>
    `;

    const backBodyJaZh = compact
      ? `
        <div class="card-body">
          <div class="answer-zh is-primary">${meaningText}</div>
          <div class="answer-divider"></div>
          ${readingBlock}
          <div class="answer-romaji">${romajiText}</div>
          ${audioControlsHtml('vocab', item, compact)}
          ${mnemonicHtml}
          ${collocHtml}
        </div>
      `
      : `
        <div class="card-body has-side-vocab">
          <div class="back-main-col">
            <div class="answer-zh is-primary">${meaningText}</div>
            <div class="answer-divider"></div>
            ${readingBlock}
            <div class="answer-romaji">${romajiText}</div>
            ${audioControlsHtml('vocab', item, compact)}
            ${mnemonicHtml}
          </div>
          <aside class="back-vocab-col">
            ${collocHtml}
            ${sourceCardsHtml}
          </aside>
        </div>
      `;

    const backHtml = `
      <div class="card-header">
        <div class="card-meta-left">
          <span class="card-badge">${catLabel}</span>
          <span class="card-num">${numLabel}</span>
          ${srsBadge}
        </div>
        <span class="side-tag back-tag">中文、聯想與片語</span>
      </div>
      ${backBodyJaZh}
      <div class="card-footer">
        <span>點擊翻回正面 · 下方可評分排定單字複習時間</span>
      </div>
    `;
    return { frontHtml, backHtml };
  }

  function buildFacesForScope(scope, item, compact = false) {
    return scope === 'vocab' ? buildVocabFaces(item, compact) : buildSentenceFaces(item, compact);
  }

  // =========================================================================
  // Badges, Categories, Focus, Grid, Stats Rendering
  // =========================================================================
  function updateGlobalSrsBadges() {
    const now = Date.now();
    const sentCounts = countStatuses('sentence', DATA.cards, now);
    const vocabCounts = countStatuses('vocab', VOCAB_DECK, now);
    const totalDue = sentCounts.due + vocabCounts.due;

    headerDueSummaryEl.textContent = `句子待複習 ${sentCounts.due} · 單字待複習 ${vocabCounts.due}`;
    if (totalDue > 0) {
      navDueDotEl.textContent = String(totalDue);
      navDueDotEl.classList.remove('hidden');
      slimDueDotEl.textContent = String(totalDue);
      slimDueDotEl.classList.remove('hidden');
    } else {
      navDueDotEl.classList.add('hidden');
      slimDueDotEl.classList.add('hidden');
    }

    const modeObj = curMode();
    const catBase = getCategoryBaseItems(state.studyMode, modeObj.category);
    const catCounts = countStatuses(state.studyMode, catBase, now);

    document.getElementById('filter-count-all').textContent = String(catCounts.all);
    document.getElementById('filter-count-due').textContent = String(catCounts.due);
    document.getElementById('filter-count-new').textContent = String(catCounts.new);
    document.getElementById('filter-count-learning').textContent = String(catCounts.learning);
    document.getElementById('filter-count-mastered').textContent = String(catCounts.mastered);

    document.querySelectorAll('[data-srs-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.srsFilter === modeObj.srsFilter);
    });

    document.querySelectorAll('[data-study-mode]').forEach((btn) => {
      btn.classList.toggle('active', state.view !== 'stats' && btn.dataset.studyMode === state.studyMode);
    });

    btnShuffle.setAttribute('aria-pressed', String(modeObj.shuffled));

    const filterNames = { all: '', due: ' · 到期複習', new: ' · 未學新卡', learning: ' · 學習中', mastered: ' · 已熟記' };
    if (state.view === 'stats') {
      slimStatusEl.textContent = state.statsScope === 'vocab' ? '單字複習紀錄' : '句子複習紀錄';
    } else {
      const catText = modeObj.category === 'ALL' ? '全部情境' : modeObj.category;
      const filterSuffix = state.view === 'focus' ? (filterNames[modeObj.srsFilter] || '') : ' · 全部卡片';
      slimStatusEl.textContent = `${catText}${filterSuffix}`;
    }
  }

  function renderCategories() {
    const scope = state.studyMode;
    const modeObj = curMode();
    const allItems = getScopeBucket(scope).items;

    const chips = [
      { key: 'ALL', label: '全部情境', count: allItems.length },
      ...DATA.categories.map((cat) => ({
        key: cat,
        label: cat,
        count: allItems.filter((item) => itemMatchesCategory(scope, item, cat)).length,
      })),
    ];

    categoryChipsEl.innerHTML = chips
      .map(
        (c) => `
          <button
            type="button"
            class="cat-chip ${modeObj.category === c.key ? 'active' : ''}"
            data-category="${escapeHtml(c.key)}"
          >
            <span>${escapeHtml(c.label)}</span>
            <span class="cat-count">${c.count}</span>
          </button>
        `
      )
      .join('');
  }

  function updateRatingPreview(item) {
    if (!item) return;
    const rec = getItemRecord(state.studyMode, item.id);
    const now = Date.now();
    for (const rating of ['again', 'hard', 'good', 'easy']) {
      const next = previewNextSchedule(rec, rating, now);
      const el = document.getElementById(`next-label-${rating}`);
      if (el) el.textContent = next.label;
    }
  }

  function updateRatingPanelVisibility() {
    const modeObj = curMode();
    const hasCards = modeObj.deck.length > 0;
    srsRatePanelEl.classList.toggle('hidden', !hasCards);
    if (!hasCards) return;

    srsRatePromptEl.classList.toggle('hidden', state.isFlipped);
    srsRateButtonsEl.classList.toggle('hidden', !state.isFlipped);
    if (state.isFlipped) {
      updateRatingPreview(modeObj.deck[modeObj.index]);
    }
  }

  function updateScrubberUI(index, total, item, isScrubbing = false) {
    if (total === 0) {
      scrubberBarEl.classList.add('hidden');
      scrubberPreviewEl.textContent = '';
      return;
    }

    scrubberBarEl.classList.remove('hidden');
    scrubberMinEl.textContent = '1';
    scrubberMaxEl.textContent = String(total);
    cardScrubberEl.min = '1';
    cardScrubberEl.max = String(total);
    cardScrubberEl.value = String(index + 1);
    cardScrubberEl.disabled = total <= 1;

    const pct = total <= 1 ? 100 : (index / (total - 1)) * 100;
    cardScrubberEl.style.background = `linear-gradient(90deg, var(--accent) 0%, #df6d4d ${pct}%, var(--bg-subtle) ${pct}%, var(--bg-subtle) 100%)`;

    if (item) {
      if (state.studyMode === 'vocab') {
        const snippet = state.direction === 'zh-ja' ? item.meaning : item.word;
        scrubberPreviewEl.textContent = `V${String(item.id).padStart(3, '0')} · ${snippet}`;
      } else {
        const snippet = state.direction === 'zh-ja' ? item.zh : item.ja;
        scrubberPreviewEl.textContent = `#${String(item.id).padStart(2, '0')} · ${item.category} · ${snippet}`;
      }
    } else {
      scrubberPreviewEl.textContent = '';
    }
    scrubberPreviewEl.classList.toggle('is-scrubbing', isScrubbing);
  }

  function renderFocus() {
    updateGlobalSrsBadges();
    const modeObj = curMode();
    const total = modeObj.deck.length;

    if (total === 0) {
      cardStageEl.classList.add('hidden');
      focusNavBarEl.classList.add('hidden');
      srsRatePanelEl.classList.add('hidden');
      scrubberBarEl.classList.add('hidden');
      scrubberPreviewEl.textContent = '';
      focusEmptyEl.classList.remove('hidden');

      deckCounterEl.textContent = '0 / 0';

      const kind = state.studyMode === 'vocab' ? '單字' : '句子';
      const messages = {
        due: [`目前沒有到期的${kind}複習卡片！`, `做得很好！您可以先練習「未學新卡」或切換到「全部」自由複習。`],
        new: [`此分類的新${kind}卡片都已學過了！`, '可以切換至「到期複習」或「學習中」繼續鞏固記憶。'],
        learning: [`目前沒有「學習中」的${kind}卡片`, '開始翻卡並評分後，需要短期複習的卡片會出現在這裡。'],
        mastered: [`尚未有「已熟記」的${kind}卡片`, '連續記住並將複習間隔拉長至 7 天以上，卡片就會升級為「已熟記」。'],
      };
      const [title, desc] = messages[modeObj.srsFilter] || ['目前沒有符合條件的卡片', '請切換其他篩選條件。'];
      focusEmptyTitleEl.textContent = title;
      focusEmptyDescEl.textContent = desc;
      saveSessionState();
      return;
    }

    focusEmptyEl.classList.add('hidden');
    cardStageEl.classList.remove('hidden');
    focusNavBarEl.classList.remove('hidden');

    const item = modeObj.deck[modeObj.index];
    const { frontHtml, backHtml } = buildFacesForScope(state.studyMode, item, false);

    focusFrontEl.innerHTML = frontHtml;
    focusBackEl.innerHTML = backHtml;

    focusCardEl.classList.toggle('is-flipped', state.isFlipped);
    focusCardEl.setAttribute('aria-pressed', String(state.isFlipped));

    deckCounterEl.textContent = `${modeObj.index + 1} / ${total}`;
    updateScrubberUI(modeObj.index, total, item, false);

    btnPrev.disabled = modeObj.index === 0;
    btnNext.disabled = modeObj.index === total - 1;
    btnFlip.querySelector('span').textContent = state.isFlipped ? '翻回正面' : '翻看答案';

    updateRatingPanelVisibility();
    saveSessionState();
  }

  function getGridItems() {
    const scope = state.studyMode;
    const base = getCategoryBaseItems(scope, curMode().category);
    const q = state.searchQuery.trim().toLowerCase();
    if (!q) return base;

    if (scope === 'vocab') {
      return base.filter(
        (v) =>
          v.word.toLowerCase().includes(q) ||
          (v.reading && v.reading.toLowerCase().includes(q)) ||
          (v.romaji && v.romaji.toLowerCase().includes(q)) ||
          v.meaning.toLowerCase().includes(q) ||
          (v.mnemonic && v.mnemonic.toLowerCase().includes(q)) ||
          (Array.isArray(v.collocations) &&
            v.collocations.some(
              (col) => col.ja.toLowerCase().includes(q) || col.zh.toLowerCase().includes(q)
            ))
      );
    }

    return base.filter(
      (c) =>
        c.zh.toLowerCase().includes(q) ||
        c.ja.toLowerCase().includes(q) ||
        c.kana.toLowerCase().includes(q) ||
        c.romaji.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q) ||
        (Array.isArray(c.vocab) &&
          c.vocab.some(
            (v) =>
              v.word.toLowerCase().includes(q) ||
              (v.reading && v.reading.toLowerCase().includes(q)) ||
              v.meaning.toLowerCase().includes(q)
          )) ||
        (Array.isArray(c.grammar) &&
          c.grammar.some(
            (g) =>
              g.point.toLowerCase().includes(q) ||
              g.desc.toLowerCase().includes(q)
          ))
    );
  }

  function renderGrid() {
    updateGlobalSrsBadges();
    const scope = state.studyMode;
    const list = getGridItems();
    gridCountEl.textContent = `顯示 ${list.length} 張${scope === 'vocab' ? '單字卡' : '句子卡'}`;

    if (list.length === 0) {
      cardsGridEl.innerHTML = `
        <div class="empty-state">
          找不到符合「${escapeHtml(state.searchQuery)}」的練習卡片，請試試其他關鍵字。
        </div>
      `;
      return;
    }

    cardsGridEl.innerHTML = list
      .map((item) => {
        const { frontHtml, backHtml } = buildFacesForScope(scope, item, true);
        const key = `${scope}:${item.id}`;
        const flipped = state.gridFlippedIds.has(key);
        return `
          <div class="grid-card-wrap">
            <div
              class="grid-flashcard ${flipped ? 'is-flipped' : ''}"
              data-card-key="${key}"
              role="button"
              tabindex="0"
              aria-pressed="${flipped}"
              aria-label="卡片，點擊翻面"
            >
              <div class="card-face card-front">${frontHtml}</div>
              <div class="card-face card-back">${backHtml}</div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // =========================================================================
  // Stats & Review Record Dashboard (Dual Scope: Sentence / Vocab)
  // =========================================================================
  function renderBarColumns(container, items, mode) {
    const maxVal = Math.max(1, ...items.map((x) => x.value));
    container.innerHTML = items
      .map((item) => {
        const pct = item.value > 0 ? Math.max(10, Math.round((item.value / maxVal) * 100)) : 0;
        const fillClass =
          mode === 'activity'
            ? 'is-activity'
            : item.isToday
            ? 'is-today'
            : '';
        return `
          <div class="bar-col">
            <span class="bar-val">${item.value}</span>
            <div class="bar-track-v">
              <div class="bar-fill-v ${fillClass}" style="height: ${pct}%"></div>
            </div>
            <span class="bar-day">${escapeHtml(item.label)}</span>
          </div>
        `;
      })
      .join('');
  }

  function renderStats() {
    updateGlobalSrsBadges();
    const scope = state.statsScope;
    const bucket = getScopeBucket(scope);
    const items = bucket.items;
    const now = Date.now();
    const counts = countStatuses(scope, items, now);
    const unit = bucket.unit;

    statsSentenceTotalEl.textContent = String(DATA.cards.length);
    statsVocabTotalEl.textContent = String(VOCAB_DECK.length);

    document.querySelectorAll('[data-stats-scope]').forEach((b) => {
      b.classList.toggle('active', b.dataset.statsScope === scope);
    });

    kpiDueCountEl.textContent = String(counts.due);
    kpiDueSubEl.textContent =
      counts.due > 0
        ? `目前有 ${counts.due} ${unit}待複習，建議趁記憶鮮明時加強`
        : `目前沒有到期卡片，還有 ${counts.new} ${unit}未學新卡`;
    btnStartDue.textContent = counts.due > 0 ? `開始複習 (${counts.due}) →` : `開始學習新${scope === 'vocab' ? '單字' : '句子'} →`;

    kpiMasteredCountEl.textContent = String(counts.mastered);
    kpiMasteredTotalEl.textContent = `/ ${items.length} ${unit}`;
    const masteryPct = items.length ? Math.round((counts.mastered / items.length) * 100) : 0;
    kpiMasteredBarEl.style.width = `${masteryPct}%`;
    kpiMasteredSubEl.textContent = `學習中 ${counts.learning} · 待複習 ${counts.due} · 未學 ${counts.new}`;

    const todayKey = toDateKey(now);
    const todayRec = bucket.daily[todayKey] || { reviewed: 0 };
    const totalReviews = Object.values(bucket.daily).reduce((s, d) => s + (d.reviewed || 0), 0);
    const totalPassed = Object.values(bucket.daily).reduce(
      (s, d) => s + (d.hard || 0) + (d.good || 0) + (d.easy || 0),
      0
    );

    kpiTodayReviewsEl.textContent = String(todayRec.reviewed || 0);
    kpiTotalReviewsEl.textContent = `累計完成 ${totalReviews} 次複習`;

    const streak = computeStreak(scope, now);
    kpiStreakDaysEl.textContent = String(streak);
    if (totalReviews > 0) {
      const rate = Math.round((totalPassed / totalReviews) * 100);
      kpiRetentionSubEl.textContent = `整體記住率 ${rate}%`;
    } else {
      kpiRetentionSubEl.textContent = '翻卡評分後開始統計';
    }

    // 7-day forecast
    const todayStart = startOfLocalDay(now);
    const forecast = [];
    for (let offset = 0; offset < 7; offset++) {
      const dayStart = todayStart + offset * DAY_MS;
      const dayEnd = dayStart + DAY_MS;
      let cnt = 0;
      for (const item of items) {
        const rec = getItemRecord(scope, item.id);
        if (!rec || !rec.dueAt) continue;
        if (offset === 0) {
          if (rec.dueAt < dayEnd) cnt += 1;
        } else if (rec.dueAt >= dayStart && rec.dueAt < dayEnd) {
          cnt += 1;
        }
      }
      const d = new Date(dayStart);
      const label = offset === 0 ? '今日' : offset === 1 ? '明日' : `${d.getMonth() + 1}/${d.getDate()}`;
      forecast.push({ label, value: cnt, isToday: offset === 0 });
    }
    renderBarColumns(forecastBarsEl, forecast, 'forecast');

    // Past 7-day activity
    const activity = [];
    for (let offset = 6; offset >= 0; offset--) {
      const d = new Date(todayStart - offset * DAY_MS);
      const key = toDateKey(d);
      const val = (bucket.daily[key] && bucket.daily[key].reviewed) || 0;
      const label = offset === 0 ? '今日' : `${d.getMonth() + 1}/${d.getDate()}`;
      activity.push({ label, value: val, isToday: offset === 0 });
    }
    renderBarColumns(activityBarsEl, activity, 'activity');

    // 12 Scenarios mastery breakdown
    scenarioProgressListEl.innerHTML = DATA.categories
      .map((cat) => {
        const list = items.filter((item) => itemMatchesCategory(scope, item, cat));
        const c = countStatuses(scope, list, now);
        const total = list.length || 1;
        const pMaster = (c.mastered / total) * 100;
        const pLearn = (c.learning / total) * 100;
        const pDue = (c.due / total) * 100;
        return `
          <div class="scenario-row">
            <div class="scenario-row-top">
              <span class="scenario-name">${escapeHtml(cat)}</span>
              <button type="button" class="scenario-mini-btn" data-jump-category="${escapeHtml(cat)}" data-jump-scope="${scope}">練習</button>
            </div>
            <div class="scenario-bar-stack" aria-hidden="true">
              <div class="seg-mastered" style="width:${pMaster}%"></div>
              <div class="seg-learning" style="width:${pLearn}%"></div>
              <div class="seg-due" style="width:${pDue}%"></div>
            </div>
            <div class="scenario-meta">
              <span>已熟記 ${c.mastered} / ${list.length}</span>
              <span>待複習 ${c.due} · 學習中 ${c.learning} · 未學 ${c.new}</span>
            </div>
          </div>
        `;
      })
      .join('');

    // Schedule table
    const statusOrder = { due: 0, learning: 1, mastered: 2, new: 3 };
    const sorted = [...items].sort((a, b) => {
      const sa = getItemStatus(scope, a.id, now);
      const sb = getItemStatus(scope, b.id, now);
      if (statusOrder[sa] !== statusOrder[sb]) return statusOrder[sa] - statusOrder[sb];
      const ra = getItemRecord(scope, a.id);
      const rb = getItemRecord(scope, b.id);
      if (ra && rb && ra.dueAt !== rb.dueAt) return (ra.dueAt || 0) - (rb.dueAt || 0);
      return a.id - b.id;
    });

    logTabScheduleEl.innerHTML = `
      <table class="schedule-table">
        <thead>
          <tr>
            <th>#</th>
            <th>${scope === 'vocab' ? '單字 / 中文意思' : '日文 / 中文'}</th>
            <th>狀態</th>
            <th>下次複習</th>
            <th>次數</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${sorted
            .map((item) => {
              const rec = getItemRecord(scope, item.id);
              const dueText = rec && rec.dueAt ? formatRelativeDue(rec.dueAt, now) : '—';
              const reviews = rec ? rec.totalReviews || 0 : 0;
              const code = scope === 'vocab' ? `V${String(item.id).padStart(3, '0')}` : `#${String(item.id).padStart(2, '0')}`;
              const mainText = scope === 'vocab'
                ? `${item.word}${item.reading ? `（${item.reading}）` : ''}`
                : item.ja;
              const subText = scope === 'vocab' ? item.meaning : item.zh;
              return `
                <tr>
                  <td>${code}</td>
                  <td>
                    <span class="sched-phrase">${escapeHtml(mainText)}</span>
                    <span class="sched-zh">${escapeHtml(subText)}</span>
                  </td>
                  <td>${statusBadgeHtml(scope, item.id)}</td>
                  <td>${escapeHtml(dueText)}</td>
                  <td>${reviews}</td>
                  <td>
                    <button type="button" class="sched-jump-btn" data-jump-card="${item.id}" data-jump-scope="${scope}">練習</button>
                  </td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    `;

    // History log
    if (bucket.history.length === 0) {
      logTabHistoryEl.innerHTML = `
        <div class="empty-state">
          尚無${scope === 'vocab' ? '單字' : '句子'}複習紀錄。翻面後點擊記憶評分，系統就會自動記錄您的間隔複習歷程。
        </div>
      `;
    } else {
      logTabHistoryEl.innerHTML = `
        <div class="history-list">
          ${bucket.history
            .slice(0, 50)
            .map((entry) => {
              const meta = RATING_META[entry.rating] || { label: entry.rating, cls: 'good' };
              const item = scope === 'vocab' ? vocabById.get(entry.cardId) : cardById.get(entry.cardId);
              const code = scope === 'vocab' ? `V${String(entry.cardId).padStart(3, '0')}` : `#${String(entry.cardId).padStart(2, '0')}`;
              const mainText = item ? (scope === 'vocab' ? item.word : item.ja) : code;
              const subText = item ? (scope === 'vocab' ? item.meaning : item.zh) : '';
              return `
                <div class="history-item">
                  <div class="history-left">
                    <span class="history-rating-badge ${meta.cls}">${meta.label}</span>
                    <div>
                      <div class="sched-phrase">${code} ${escapeHtml(mainText)}</div>
                      <div class="sched-zh">${escapeHtml(subText)}</div>
                    </div>
                  </div>
                  <div class="history-right">
                    下次：${escapeHtml(entry.nextLabel || '—')} · ${formatTimestamp(entry.timestamp)}
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    logTabScheduleEl.classList.toggle('hidden', state.logTab !== 'schedule');
    logTabHistoryEl.classList.toggle('hidden', state.logTab !== 'history');
  }

  // =========================================================================
  // View & Navigation Helpers
  // =========================================================================
  function setMenuOpen(open) {
    state.menuOpen = Boolean(open);
    menuDrawerEl.classList.toggle('hidden', !state.menuOpen);
    btnToggleMenu.setAttribute('aria-expanded', String(state.menuOpen));
    menuToggleLabelEl.textContent = state.menuOpen ? '收合' : '選單';
  }

  function switchStudyMode(mode, targetView = 'focus') {
    stopAudio();
    state.studyMode = mode;
    state.statsScope = mode;
    state.isFlipped = false;
    state.revealedVocabWords.clear();
    if (state.modes[mode].deck.length === 0) {
      rebuildDeckForMode(mode, false);
    }
    renderCategories();
    switchView(targetView);
  }

  function switchView(view) {
    stopAudio();
    state.view = view;
    if (view === 'stats') {
      state.statsScope = state.studyMode;
    }
    document.querySelectorAll('[data-view]').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === view);
    });
    renderAll();
  }

  function renderAll() {
    const isStats = state.view === 'stats';
    categoryBarEl.classList.toggle('hidden', isStats);
    srsFilterBarEl.classList.toggle('hidden', state.view !== 'focus');
    focusSectionEl.classList.toggle('hidden', state.view !== 'focus');
    gridSectionEl.classList.toggle('hidden', state.view !== 'grid');
    statsSectionEl.classList.toggle('hidden', !isStats);

    if (state.view === 'focus') {
      renderFocus();
    } else if (state.view === 'grid') {
      renderGrid();
    } else {
      renderStats();
    }
  }

  function toggleFocusFlip() {
    const modeObj = curMode();
    if (modeObj.deck.length === 0) return;
    state.isFlipped = !state.isFlipped;
    focusCardEl.classList.toggle('is-flipped', state.isFlipped);
    focusCardEl.setAttribute('aria-pressed', String(state.isFlipped));
    btnFlip.querySelector('span').textContent = state.isFlipped ? '翻回正面' : '翻看答案';
    updateRatingPanelVisibility();
  }

  function goToCard(newIndex) {
    const modeObj = curMode();
    if (newIndex < 0 || newIndex >= modeObj.deck.length) return;
    stopAudio();
    modeObj.index = newIndex;
    state.isFlipped = false;
    state.revealedVocabWords.clear();
    renderFocus();
  }

  function jumpToItem(scope, targetId, openFlipped = false) {
    stopAudio();
    state.studyMode = scope;
    state.statsScope = scope;
    const modeObj = state.modes[scope];
    modeObj.category = 'ALL';
    modeObj.srsFilter = 'all';
    modeObj.shuffled = false;
    rebuildDeckForMode(scope, false);
    const idx = modeObj.deck.findIndex((c) => c.id === targetId);
    modeObj.index = idx >= 0 ? idx : 0;
    state.isFlipped = Boolean(openFlipped);
    state.revealedVocabWords.clear();
    renderCategories();
    setMenuOpen(false);
    switchView('focus');
  }

  function handleRateCurrentCard(rating) {
    const modeObj = curMode();
    if (state.view !== 'focus' || modeObj.deck.length === 0 || !state.isFlipped) return;
    const item = modeObj.deck[modeObj.index];
    if (!item) return;

    stopAudio();
    const next = recordItemReview(state.studyMode, item.id, rating);
    const meta = RATING_META[rating];
    showToast(`已記錄「${meta.label}」· 下次複習：${next.label}`);

    if (modeObj.srsFilter === 'all') {
      if (modeObj.index < modeObj.deck.length - 1) {
        modeObj.index += 1;
      }
      state.isFlipped = false;
      state.revealedVocabWords.clear();
      renderFocus();
      return;
    }

    if (modeObj.srsFilter === 'due' && rating === 'again') {
      const [current] = modeObj.deck.splice(modeObj.index, 1);
      modeObj.deck.push(current);
      if (modeObj.index >= modeObj.deck.length) modeObj.index = 0;
      state.isFlipped = false;
      state.revealedVocabWords.clear();
      renderFocus();
      return;
    }

    rebuildDeckForMode(state.studyMode, true);
    renderFocus();
  }

  // =========================================================================
  // Event Bindings
  // =========================================================================
  btnToggleMenu.addEventListener('click', () => {
    setMenuOpen(!state.menuOpen);
  });

  document.querySelectorAll('[data-study-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.studyMode;
      const targetView = state.view === 'grid' ? 'grid' : 'focus';
      if (mode === state.studyMode && state.view === targetView) return;
      switchStudyMode(mode, targetView);
    });
  });

  document.querySelectorAll('[data-direction]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dir = btn.dataset.direction;
      if (dir === state.direction) return;
      stopAudio();
      state.direction = dir;
      state.isFlipped = false;
      state.revealedVocabWords.clear();
      state.gridFlippedIds.clear();
      document.querySelectorAll('[data-direction]').forEach((b) => {
        b.classList.toggle('active', b.dataset.direction === dir);
      });
      saveSessionState();
      renderAll();
    });
  });

  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.view;
      if (view === state.view) return;
      if (view === 'focus') rebuildDeckForMode(state.studyMode, true);
      switchView(view);
    });
  });

  document.querySelectorAll('[data-srs-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const filter = btn.dataset.srsFilter;
      const modeObj = curMode();
      if (filter === modeObj.srsFilter) return;
      stopAudio();
      modeObj.srsFilter = filter;
      rebuildDeckForMode(state.studyMode, false);
      renderFocus();
    });
  });

  document.querySelectorAll('[data-rating]').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleRateCurrentCard(btn.dataset.rating);
    });
  });

  document.querySelectorAll('[data-stats-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const scope = btn.dataset.statsScope;
      if (scope === state.statsScope) return;
      state.statsScope = scope;
      renderStats();
    });
  });

  document.querySelectorAll('[data-log-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.logTab;
      if (tab === state.logTab) return;
      state.logTab = tab;
      document.querySelectorAll('[data-log-tab]').forEach((b) => {
        b.classList.toggle('active', b.dataset.logTab === tab);
      });
      logTabScheduleEl.classList.toggle('hidden', tab !== 'schedule');
      logTabHistoryEl.classList.toggle('hidden', tab !== 'history');
    });
  });

  categoryChipsEl.addEventListener('click', (e) => {
    const chip = e.target.closest('.cat-chip');
    if (!chip) return;
    const cat = chip.dataset.category;
    const modeObj = curMode();
    if (cat === modeObj.category) return;
    stopAudio();
    modeObj.category = cat;
    state.gridFlippedIds.clear();
    rebuildDeckForMode(state.studyMode, false);
    renderCategories();
    renderAll();
  });

  // Delegated interactive handlers inside cards & stats
  document.addEventListener('click', (e) => {
    // Toggle vocab self-test mask on sentence card
    const maskBtn = e.target.closest('[data-toggle-vocab-mask]');
    if (maskBtn) {
      e.stopPropagation();
      state.vocabMask = !state.vocabMask;
      state.revealedVocabWords.clear();
      saveSessionState();
      renderFocus();
      showToast(state.vocabMask ? '已開啟重點單字遮罩自測（點單字揭曉）' : '已關閉單字遮罩，顯示全部詞義');
      return;
    }

    // Jump from sentence card's right-side vocab item to dedicated Vocab Card
    const openVocabBtn = e.target.closest('[data-open-vocab-word]');
    if (openVocabBtn) {
      e.stopPropagation();
      const word = openVocabBtn.dataset.openVocabWord;
      const entry = vocabByWord.get(word);
      if (entry) {
        jumpToItem('vocab', entry.id, true);
        showToast(`已跳至單字記憶卡：「${entry.word}」`);
      }
      return;
    }

    // Speak single word or collocation (and reveal if masked!)
    const speakWordBtn = e.target.closest('[data-speak-word]');
    if (speakWordBtn) {
      e.stopPropagation();
      const vocabWord = speakWordBtn.dataset.vocabWord;
      const speakPayload = speakWordBtn.dataset.speakWord;
      if (vocabWord && state.vocabMask && !state.revealedVocabWords.has(vocabWord)) {
        state.revealedVocabWords.add(vocabWord);
        renderFocus();
        // Find newly rendered button to highlight speaking state
        const freshBtn = focusBackEl.querySelector(`[data-vocab-word="${CSS.escape(vocabWord)}"]`);
        speakText(speakPayload, 1.0, freshBtn || null);
      } else {
        speakText(speakPayload, 1.0, speakWordBtn);
      }
      return;
    }

    // Speak full sentence or vocab hero
    const speakBtn = e.target.closest('[data-speak-id]');
    if (speakBtn) {
      e.stopPropagation();
      const scope = speakBtn.dataset.speakScope || state.studyMode;
      const id = Number(speakBtn.dataset.speakId);
      const rate = parseFloat(speakBtn.dataset.rate || '1.0');
      const item = scope === 'vocab' ? vocabById.get(id) : cardById.get(id);
      if (item) speakCurrentItem(item, scope, rate, speakBtn);
      return;
    }

    // Jump to category from Stats
    const jumpCatBtn = e.target.closest('[data-jump-category]');
    if (jumpCatBtn) {
      const scope = jumpCatBtn.dataset.jumpScope || state.statsScope;
      state.studyMode = scope;
      const modeObj = state.modes[scope];
      modeObj.category = jumpCatBtn.dataset.jumpCategory;
      modeObj.srsFilter = 'all';
      renderCategories();
      rebuildDeckForMode(scope, false);
      setMenuOpen(false);
      switchView('focus');
      return;
    }

    // Jump to specific sentence or vocab card (from Stats OR from Vocab source sentence links!)
    const jumpCardBtn = e.target.closest('[data-jump-card]');
    if (jumpCardBtn) {
      e.stopPropagation();
      const scope = jumpCardBtn.dataset.jumpScope || state.statsScope;
      const targetId = Number(jumpCardBtn.dataset.jumpCard);
      jumpToItem(scope, targetId, false);
    }
  });

  focusCardEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-speak-id], [data-speak-word], [data-toggle-vocab-mask], [data-open-vocab-word], [data-jump-card]')) {
      return;
    }
    toggleFocusFlip();
  });

  focusCardEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleFocusFlip();
    }
  });

  btnFlip.addEventListener('click', toggleFocusFlip);
  btnPrev.addEventListener('click', () => goToCard(curMode().index - 1));
  btnNext.addEventListener('click', () => goToCard(curMode().index + 1));

  // Quick Jump Slider (拉 bar) interactions
  cardScrubberEl.addEventListener('input', (e) => {
    const modeObj = curMode();
    const total = modeObj.deck.length;
    if (total === 0) return;
    const newIndex = Math.max(0, Math.min(total - 1, Number(e.target.value) - 1));
    stopAudio();
    modeObj.index = newIndex;
    state.isFlipped = false;
    state.revealedVocabWords.clear();
    renderFocus();
    updateScrubberUI(modeObj.index, total, modeObj.deck[modeObj.index], true);
  });

  cardScrubberEl.addEventListener('change', () => {
    const modeObj = curMode();
    const total = modeObj.deck.length;
    if (total > 0) {
      updateScrubberUI(modeObj.index, total, modeObj.deck[modeObj.index], false);
    }
    saveSessionState();
  });

  window.addEventListener('pagehide', saveSessionState);
  window.addEventListener('beforeunload', saveSessionState);

  btnShuffle.addEventListener('click', () => {
    stopAudio();
    const modeObj = curMode();
    modeObj.shuffled = !modeObj.shuffled;
    btnShuffle.setAttribute('aria-pressed', String(modeObj.shuffled));
    rebuildDeckForMode(state.studyMode, false);
    renderFocus();
  });

  btnReset.addEventListener('click', () => {
    stopAudio();
    const modeObj = curMode();
    modeObj.index = 0;
    state.isFlipped = false;
    state.revealedVocabWords.clear();
    renderFocus();
  });

  btnEmptyAll.addEventListener('click', () => {
    curMode().srsFilter = 'all';
    rebuildDeckForMode(state.studyMode, false);
    renderFocus();
  });

  btnEmptyStats.addEventListener('click', () => {
    switchView('stats');
  });

  btnStartDue.addEventListener('click', () => {
    const scope = state.statsScope;
    const counts = countStatuses(scope, getScopeBucket(scope).items, Date.now());
    state.studyMode = scope;
    const modeObj = state.modes[scope];
    modeObj.category = 'ALL';
    modeObj.srsFilter = counts.due > 0 ? 'due' : counts.new > 0 ? 'new' : 'all';
    renderCategories();
    rebuildDeckForMode(scope, false);
    setMenuOpen(false);
    switchView('focus');
  });

  // Backup Export / Import / Clear (Includes BOTH Sentence & Vocab SRS!)
  btnExportSrs.addEventListener('click', () => {
    const payload = JSON.stringify(srsStore, null, 2);
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `餐廳日文-複習紀錄-${toDateKey(new Date())}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('已匯出句子＋單字間隔複習紀錄 JSON 檔案');
  });

  btnImportSrs.addEventListener('click', () => {
    importSrsInput.value = '';
    importSrsInput.click();
  });

  importSrsInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (!parsed || typeof parsed !== 'object' || typeof parsed.cards !== 'object') {
          throw new Error('Invalid format');
        }
        srsStore = {
          version: 2,
          cards: parsed.cards || {},
          daily: parsed.daily && typeof parsed.daily === 'object' ? parsed.daily : {},
          history: Array.isArray(parsed.history) ? parsed.history : [],
          vocabCards: parsed.vocabCards && typeof parsed.vocabCards === 'object' ? parsed.vocabCards : {},
          vocabDaily: parsed.vocabDaily && typeof parsed.vocabDaily === 'object' ? parsed.vocabDaily : {},
          vocabHistory: Array.isArray(parsed.vocabHistory) ? parsed.vocabHistory : [],
        };
        saveSrsStore();
        rebuildDeckForMode('sentence', false);
        rebuildDeckForMode('vocab', false);
        renderAll();
        showToast('已成功匯入句子與單字複習紀錄！');
      } catch {
        showToast('檔案格式錯誤，請選擇先前匯出的 JSON 紀錄檔。');
      }
    };
    reader.readAsText(file, 'utf-8');
  });

  btnClearSrs.addEventListener('click', () => {
    const scopeName = state.statsScope === 'vocab' ? '單字' : '句子';
    const ok = window.confirm(`確定要清除所有「${scopeName}」的間隔複習紀錄與排程嗎？此動作無法復原（建議先匯出備份）。`);
    if (!ok) return;
    if (state.statsScope === 'vocab') {
      srsStore.vocabCards = {};
      srsStore.vocabDaily = {};
      srsStore.vocabHistory = [];
    } else {
      srsStore.cards = {};
      srsStore.daily = {};
      srsStore.history = [];
    }
    saveSrsStore();
    rebuildDeckForMode(state.statsScope, false);
    renderAll();
    showToast(`已清除所有${scopeName}複習紀錄`);
  });

  // Grid interactions
  cardsGridEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-speak-id], [data-speak-word], [data-open-vocab-word], [data-jump-card]')) return;
    const cardEl = e.target.closest('.grid-flashcard');
    if (!cardEl) return;
    const key = cardEl.dataset.cardKey;
    if (state.gridFlippedIds.has(key)) {
      state.gridFlippedIds.delete(key);
      cardEl.classList.remove('is-flipped');
      cardEl.setAttribute('aria-pressed', 'false');
    } else {
      state.gridFlippedIds.add(key);
      cardEl.classList.add('is-flipped');
      cardEl.setAttribute('aria-pressed', 'true');
    }
  });

  cardsGridEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const cardEl = e.target.closest('.grid-flashcard');
    if (!cardEl) return;
    e.preventDefault();
    cardEl.click();
  });

  gridSearchEl.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderGrid();
  });

  btnFlipAll.addEventListener('click', () => {
    const scope = state.studyMode;
    getGridItems().forEach((item) => state.gridFlippedIds.add(`${scope}:${item.id}`));
    renderGrid();
  });

  btnUnflipAll.addEventListener('click', () => {
    state.gridFlippedIds.clear();
    renderGrid();
  });

  // Keyboard shortcuts for focus mode
  document.addEventListener('keydown', (e) => {
    if (state.view !== 'focus') return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      goToCard(curMode().index + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goToCard(curMode().index - 1);
    } else if (e.key === ' ' && document.activeElement !== focusCardEl) {
      e.preventDefault();
      toggleFocusFlip();
    } else if (e.key === 's' || e.key === 'S') {
      const modeObj = curMode();
      const current = modeObj.deck[modeObj.index];
      if (current) speakCurrentItem(current, state.studyMode, 1.0);
    } else if (state.isFlipped && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault();
      const map = { '1': 'again', '2': 'hard', '3': 'good', '4': 'easy' };
      handleRateCurrentCard(map[e.key]);
    }
  });

  // Touch swipe navigation on focus card
  let touchStartX = null;
  let touchStartY = null;
  focusCardEl.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
    },
    { passive: true }
  );
  focusCardEl.addEventListener(
    'touchend',
    (e) => {
      if (touchStartX === null || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      touchStartX = null;
      touchStartY = null;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0) goToCard(curMode().index + 1);
        else goToCard(curMode().index - 1);
      }
    },
    { passive: true }
  );

  // Source footer
  if (DATA.source && DATA.source['原始影片連結']) {
    const channel = escapeHtml(DATA.source['頻道名稱'] || '');
    const url = escapeHtml(DATA.source['原始影片連結']);
    sourceFooterEl.innerHTML = `
      資料來源：出國必備餐廳日文 - 日中對照表 · ${channel} ·
      <a href="${url}" target="_blank" rel="noopener noreferrer">觀看原影片</a>
    `;
  }

  // Restore Session (Supports both v1 and v2 saved formats!)
  function restoreModeFromSaved(scope, savedMode) {
    const modeObj = state.modes[scope];
    if (!savedMode || typeof savedMode !== 'object') {
      rebuildDeckForMode(scope, false);
      return false;
    }

    if (savedMode.category === 'ALL' || DATA.categories.includes(savedMode.category)) {
      modeObj.category = savedMode.category;
    }
    if (['all', 'due', 'new', 'learning', 'mastered'].includes(savedMode.srsFilter)) {
      modeObj.srsFilter = savedMode.srsFilter;
    }
    modeObj.shuffled = Boolean(savedMode.shuffled);

    rebuildDeckForMode(scope, false);

    if (modeObj.shuffled && Array.isArray(savedMode.deckOrder) && savedMode.deckOrder.length > 0 && modeObj.deck.length > 0) {
      const currentMap = new Map(modeObj.deck.map((c) => [c.id, c]));
      const ordered = [];
      for (const id of savedMode.deckOrder) {
        if (currentMap.has(id)) {
          ordered.push(currentMap.get(id));
          currentMap.delete(id);
        }
      }
      for (const leftover of currentMap.values()) {
        ordered.push(leftover);
      }
      modeObj.deck = ordered;
    }

    if (modeObj.deck.length > 0) {
      let restoredIdx = -1;
      if (savedMode.cardId != null) {
        restoredIdx = modeObj.deck.findIndex((c) => c.id === Number(savedMode.cardId));
      }
      if (restoredIdx < 0 && typeof savedMode.index === 'number') {
        restoredIdx = Math.max(0, Math.min(modeObj.deck.length - 1, savedMode.index));
      }
      if (restoredIdx >= 0) {
        modeObj.index = restoredIdx;
        return restoredIdx > 0;
      }
    }
    return false;
  }

  function restoreLastSession() {
    const saved = loadSessionState();
    if (!saved) {
      rebuildDeckForMode('sentence', false);
      rebuildDeckForMode('vocab', false);
      return false;
    }

    if (saved.direction === 'zh-ja' || saved.direction === 'ja-zh') {
      state.direction = saved.direction;
      document.querySelectorAll('[data-direction]').forEach((b) => {
        b.classList.toggle('active', b.dataset.direction === state.direction);
      });
    }

    if (typeof saved.vocabMask === 'boolean') {
      state.vocabMask = saved.vocabMask;
    }

    if (saved.studyMode === 'vocab' || saved.studyMode === 'sentence') {
      state.studyMode = saved.studyMode;
      state.statsScope = saved.studyMode;
    }

    // Backward compatible with v1 session payload
    const sentSaved = saved.sentence || (saved.cardId != null ? saved : null);
    const vocabSaved = saved.vocab || null;
    const sentResumed = restoreModeFromSaved('sentence', sentSaved);
    const vocabResumed = restoreModeFromSaved('vocab', vocabSaved);
    return state.studyMode === 'vocab' ? vocabResumed : sentResumed;
  }

  // Init
  totalCountEl.textContent = String(DATA.cards.length);
  const resumed = restoreLastSession();
  renderCategories();
  renderAll();
  if (resumed && curMode().deck[curMode().index]) {
    const modeObj = curMode();
    const label = state.studyMode === 'vocab' ? '單字' : '句子';
    showToast(`已接續上次${label}進度：第 ${modeObj.index + 1} / ${modeObj.deck.length} 張`);
  }
})();
