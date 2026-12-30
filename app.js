(() => {
  const DATA = window.FLASHCARD_DATA;
  if (!DATA || !Array.isArray(DATA.cards)) {
    console.error('FLASHCARD_DATA is missing.');
    return;
  }

  const cardById = new Map(DATA.cards.map((c) => [c.id, c]));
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
  // Spaced Repetition (SM-2 inspired) Persistence & Scheduling
  // =========================================================================
  function createEmptyStore() {
    return { version: 1, cards: {}, daily: {}, history: [] };
  }

  function loadSrsStore() {
    try {
      const raw = window.localStorage.getItem(SRS_STORAGE_KEY);
      if (!raw) return createEmptyStore();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return createEmptyStore();
      return {
        version: 1,
        cards: parsed.cards && typeof parsed.cards === 'object' ? parsed.cards : {},
        daily: parsed.daily && typeof parsed.daily === 'object' ? parsed.daily : {},
        history: Array.isArray(parsed.history) ? parsed.history : [],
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

  function getCardRecord(cardId) {
    return srsStore.cards[String(cardId)] || null;
  }

  function getCardStatus(cardId, now = Date.now()) {
    const rec = getCardRecord(cardId);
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

  function recordCardReview(cardId, rating) {
    const now = Date.now();
    const prev = getCardRecord(cardId);
    const next = previewNextSchedule(prev, rating, now);

    srsStore.cards[String(cardId)] = {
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
    if (!srsStore.daily[todayKey]) {
      srsStore.daily[todayKey] = { reviewed: 0, again: 0, hard: 0, good: 0, easy: 0 };
    }
    srsStore.daily[todayKey].reviewed += 1;
    srsStore.daily[todayKey][rating] = (srsStore.daily[todayKey][rating] || 0) + 1;

    srsStore.history.unshift({
      cardId,
      rating,
      timestamp: now,
      nextLabel: next.label,
    });
    if (srsStore.history.length > 150) {
      srsStore.history.length = 150;
    }

    saveSrsStore();
    return next;
  }

  function computeStreak(now = Date.now()) {
    let streak = 0;
    const cursor = new Date(now);
    cursor.setHours(12, 0, 0, 0);

    const todayKey = toDateKey(cursor);
    const todayReviewed = srsStore.daily[todayKey] && srsStore.daily[todayKey].reviewed > 0;
    if (!todayReviewed) {
      cursor.setDate(cursor.getDate() - 1);
    }

    while (true) {
      const key = toDateKey(cursor);
      if (srsStore.daily[key] && srsStore.daily[key].reviewed > 0) {
        streak += 1;
        cursor.setDate(cursor.getDate() - 1);
      } else {
        break;
      }
    }
    return streak;
  }

  function countStatuses(cardsList, now = Date.now()) {
    const counts = { all: cardsList.length, due: 0, new: 0, learning: 0, mastered: 0 };
    for (const c of cardsList) {
      const st = getCardStatus(c.id, now);
      counts[st] += 1;
    }
    return counts;
  }

  // =========================================================================
  // Last Session Position Persistence (Resume Where You Left Off)
  // =========================================================================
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

  function saveSessionState() {
    try {
      const currentCard = state.deck[state.index];
      const payload = {
        direction: state.direction,
        category: state.category,
        srsFilter: state.srsFilter,
        shuffled: state.shuffled,
        cardId: currentCard ? currentCard.id : null,
        index: state.index,
        deckOrder: state.shuffled ? state.deck.map((c) => c.id) : null,
        updatedAt: Date.now(),
      };
      window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or private mode restrictions
    }
  }

  // =========================================================================
  // App State
  // =========================================================================
  const state = {
    direction: 'zh-ja', // 'zh-ja' | 'ja-zh'
    view: 'focus',      // 'focus' | 'grid' | 'stats'
    category: 'ALL',
    srsFilter: 'all',   // 'all' | 'due' | 'new' | 'learning' | 'mastered'
    logTab: 'schedule', // 'schedule' | 'history'
    shuffled: false,
    deck: [...DATA.cards],
    index: 0,
    isFlipped: false,
    searchQuery: '',
    gridFlippedIds: new Set(),
    menuOpen: false,
  };

  // DOM references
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

  const kpiDueCountEl = document.getElementById('kpi-due-count');
  const kpiDueSubEl = document.getElementById('kpi-due-sub');
  const kpiMasteredCountEl = document.getElementById('kpi-mastered-count');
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

  function speakCard(card, rate = 1.0, triggerBtn = null) {
    if (!card) return;
    speakText(card.tts || card.ja, rate, triggerBtn);
  }

  if ('speechSynthesis' in window) {
    window.speechSynthesis.getVoices();
    if (typeof window.speechSynthesis.onvoiceschanged !== 'undefined') {
      window.speechSynthesis.onvoiceschanged = () => pickNaturalJapaneseVoice();
    }
  }

  // =========================================================================
  // Deck & Card Rendering
  // =========================================================================
  function shuffleArray(list) {
    const arr = [...list];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function getCategoryBaseCards() {
    return state.category === 'ALL'
      ? DATA.cards
      : DATA.cards.filter((c) => c.category === state.category);
  }

  function rebuildDeck(preserveIndex = false) {
    const now = Date.now();
    const base = getCategoryBaseCards();
    let filtered = base;

    if (state.srsFilter !== 'all') {
      filtered = base.filter((c) => getCardStatus(c.id, now) === state.srsFilter);
      if (state.srsFilter === 'due') {
        filtered.sort((a, b) => {
          const da = (getCardRecord(a.id) || {}).dueAt || 0;
          const db = (getCardRecord(b.id) || {}).dueAt || 0;
          return da - db;
        });
      }
    }

    state.deck = state.shuffled ? shuffleArray(filtered) : [...filtered];
    if (preserveIndex) {
      state.index = state.deck.length === 0 ? 0 : Math.min(state.index, state.deck.length - 1);
    } else {
      state.index = 0;
    }
    state.isFlipped = false;
  }

  function statusBadgeHtml(cardId) {
    const now = Date.now();
    const status = getCardStatus(cardId, now);
    const rec = getCardRecord(cardId);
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

  function audioControlsHtml(card, compact = false) {
    return `
      <div class="audio-controls">
        <button type="button" class="audio-btn" data-speak-id="${card.id}" data-rate="1.0" title="播放日文發音">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
          </svg>
          <span>${compact ? '發音' : '播放日文發音'}</span>
        </button>
        <button type="button" class="audio-btn secondary" data-speak-id="${card.id}" data-rate="0.72" title="慢速播放日文發音">
          <span>${compact ? '0.7x' : '慢速 0.7x'}</span>
        </button>
      </div>
    `;
  }

  function vocabBoxHtml(card, compact = false) {
    if (!Array.isArray(card.vocab) || card.vocab.length === 0) return '';
    const chipsHtml = card.vocab
      .map((item) => {
        const speakPayload = escapeHtml(item.tts || item.word);
        const readingHtml = item.reading
          ? `<span class="vocab-reading">${escapeHtml(item.reading)}</span>`
          : '';
        return `
          <button type="button" class="vocab-chip" data-speak-word="${speakPayload}" title="點擊聽「${escapeHtml(item.word)}」發音">
            <span class="vocab-top">
              <span class="vocab-word">${escapeHtml(item.word)}</span>
              ${readingHtml}
              <svg class="vocab-speaker" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
              </svg>
            </span>
            <span class="vocab-meaning">${escapeHtml(item.meaning)}</span>
          </button>
        `;
      })
      .join('');

    const hintHtml = compact ? '' : '<span class="vocab-hint">點擊單字可聽發音</span>';
    return `
      <div class="vocab-box" aria-label="重點單字">
        <div class="vocab-header">
          <div class="vocab-title">重點單字</div>
          ${hintHtml}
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

  function buildCardFaces(card, compact = false) {
    const numLabel = `#${String(card.id).padStart(2, '0')}`;
    const catLabel = escapeHtml(card.category);
    const jaText = escapeHtml(card.ja);
    const kanaText = escapeHtml(card.kana);
    const romajiText = escapeHtml(card.romaji);
    const zhText = escapeHtml(card.zh);
    const vocabHtml = vocabBoxHtml(card, compact);
    const grammarHtml = grammarBoxHtml(card);
    const srsBadge = statusBadgeHtml(card.id);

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
            ${audioControlsHtml(card, compact)}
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
              ${audioControlsHtml(card, compact)}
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
          <span>點擊翻回正面 · 下方可評分排定下次複習</span>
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
        ${audioControlsHtml(card, compact)}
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
          ${audioControlsHtml(card, compact)}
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
            ${audioControlsHtml(card, compact)}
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
        <span>點擊翻回正面 · 下方可評分排定下次複習</span>
      </div>
    `;
    return { frontHtml, backHtml };
  }

  function updateGlobalSrsBadges() {
    const now = Date.now();
    const globalCounts = countStatuses(DATA.cards, now);
    const catCounts = countStatuses(getCategoryBaseCards(), now);

    headerDueSummaryEl.textContent = `今日待複習 ${globalCounts.due} 句 · 已熟記 ${globalCounts.mastered} 句`;
    if (globalCounts.due > 0) {
      navDueDotEl.textContent = String(globalCounts.due);
      navDueDotEl.classList.remove('hidden');
      slimDueDotEl.textContent = String(globalCounts.due);
      slimDueDotEl.classList.remove('hidden');
    } else {
      navDueDotEl.classList.add('hidden');
      slimDueDotEl.classList.add('hidden');
    }

    const viewNames = { focus: '專注翻卡', grid: '全部卡片', stats: '複習紀錄' };
    const filterNames = { all: '', due: ' · 到期複習', new: ' · 未學新卡', learning: ' · 學習中', mastered: ' · 已熟記' };
    if (state.view === 'stats') {
      slimStatusEl.textContent = '複習紀錄';
    } else {
      const catText = state.category === 'ALL' ? '全部情境' : state.category;
      const filterSuffix = state.view === 'focus' ? (filterNames[state.srsFilter] || '') : '';
      slimStatusEl.textContent = `${viewNames[state.view]} · ${catText}${filterSuffix}`;
    }

    document.getElementById('filter-count-all').textContent = String(catCounts.all);
    document.getElementById('filter-count-due').textContent = String(catCounts.due);
    document.getElementById('filter-count-new').textContent = String(catCounts.new);
    document.getElementById('filter-count-learning').textContent = String(catCounts.learning);
    document.getElementById('filter-count-mastered').textContent = String(catCounts.mastered);

    document.querySelectorAll('[data-srs-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.srsFilter === state.srsFilter);
    });
  }

  function renderCategories() {
    const counts = new Map();
    for (const card of DATA.cards) {
      counts.set(card.category, (counts.get(card.category) || 0) + 1);
    }

    const chips = [
      { key: 'ALL', label: '全部情境', count: DATA.cards.length },
      ...DATA.categories.map((cat) => ({
        key: cat,
        label: cat,
        count: counts.get(cat) || 0,
      })),
    ];

    categoryChipsEl.innerHTML = chips
      .map(
        (c) => `
          <button
            type="button"
            class="cat-chip ${state.category === c.key ? 'active' : ''}"
            data-category="${escapeHtml(c.key)}"
          >
            <span>${escapeHtml(c.label)}</span>
            <span class="cat-count">${c.count}</span>
          </button>
        `
      )
      .join('');
  }

  function updateRatingPreview(card) {
    if (!card) return;
    const rec = getCardRecord(card.id);
    const now = Date.now();
    for (const rating of ['again', 'hard', 'good', 'easy']) {
      const next = previewNextSchedule(rec, rating, now);
      const el = document.getElementById(`next-label-${rating}`);
      if (el) el.textContent = next.label;
    }
  }

  function updateRatingPanelVisibility() {
    const hasCards = state.deck.length > 0;
    srsRatePanelEl.classList.toggle('hidden', !hasCards);
    if (!hasCards) return;

    srsRatePromptEl.classList.toggle('hidden', state.isFlipped);
    srsRateButtonsEl.classList.toggle('hidden', !state.isFlipped);
    if (state.isFlipped) {
      updateRatingPreview(state.deck[state.index]);
    }
  }

  function updateScrubberUI(index, total, card, isScrubbing = false) {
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

    if (card) {
      const snippet = state.direction === 'zh-ja' ? card.zh : card.ja;
      scrubberPreviewEl.textContent = `#${String(card.id).padStart(2, '0')} · ${card.category} · ${snippet}`;
    } else {
      scrubberPreviewEl.textContent = '';
    }
    scrubberPreviewEl.classList.toggle('is-scrubbing', isScrubbing);
  }

  function renderFocus() {
    updateGlobalSrsBadges();
    const total = state.deck.length;

    if (total === 0) {
      cardStageEl.classList.add('hidden');
      focusNavBarEl.classList.add('hidden');
      srsRatePanelEl.classList.add('hidden');
      scrubberBarEl.classList.add('hidden');
      scrubberPreviewEl.textContent = '';
      focusEmptyEl.classList.remove('hidden');

      deckCounterEl.textContent = '0 / 0';

      const messages = {
        due: ['目前沒有到期的複習卡片！', '做得很好！您可以先練習「未學新卡」或切換到「全部」自由複習。'],
        new: ['此分類的新卡片都已學過了！', '可以切換至「到期複習」或「學習中」繼續鞏固記憶。'],
        learning: ['目前沒有「學習中」的卡片', '開始翻卡並評分後，需要短期複習的句子會出現在這裡。'],
        mastered: ['尚未有「已熟記」卡片', '連續記住並將複習間隔拉長至 7 天以上，卡片就會升級為「已熟記」。'],
      };
      const [title, desc] = messages[state.srsFilter] || ['目前沒有符合條件的卡片', '請切換其他篩選條件。'];
      focusEmptyTitleEl.textContent = title;
      focusEmptyDescEl.textContent = desc;
      saveSessionState();
      return;
    }

    focusEmptyEl.classList.add('hidden');
    cardStageEl.classList.remove('hidden');
    focusNavBarEl.classList.remove('hidden');

    const card = state.deck[state.index];
    const { frontHtml, backHtml } = buildCardFaces(card, false);

    focusFrontEl.innerHTML = frontHtml;
    focusBackEl.innerHTML = backHtml;

    focusCardEl.classList.toggle('is-flipped', state.isFlipped);
    focusCardEl.setAttribute('aria-pressed', String(state.isFlipped));

    deckCounterEl.textContent = `${state.index + 1} / ${total}`;
    updateScrubberUI(state.index, total, card, false);

    btnPrev.disabled = state.index === 0;
    btnNext.disabled = state.index === total - 1;
    btnFlip.querySelector('span').textContent = state.isFlipped ? '翻回正面' : '翻看答案';

    updateRatingPanelVisibility();
    saveSessionState();
  }

  function getGridCards() {
    const base = getCategoryBaseCards();
    const q = state.searchQuery.trim().toLowerCase();
    if (!q) return base;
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
    const list = getGridCards();
    gridCountEl.textContent = `顯示 ${list.length} 張`;

    if (list.length === 0) {
      cardsGridEl.innerHTML = `
        <div class="empty-state">
          找不到符合「${escapeHtml(state.searchQuery)}」的練習卡片，請試試其他關鍵字。
        </div>
      `;
      return;
    }

    cardsGridEl.innerHTML = list
      .map((card) => {
        const { frontHtml, backHtml } = buildCardFaces(card, true);
        const flipped = state.gridFlippedIds.has(card.id);
        return `
          <div class="grid-card-wrap">
            <div
              class="grid-flashcard ${flipped ? 'is-flipped' : ''}"
              data-card-id="${card.id}"
              role="button"
              tabindex="0"
              aria-pressed="${flipped}"
              aria-label="第 ${card.id} 題卡片，點擊翻面"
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
  // Stats & Review Record Dashboard Rendering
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
    const now = Date.now();
    const counts = countStatuses(DATA.cards, now);

    // KPIs
    kpiDueCountEl.textContent = String(counts.due);
    kpiDueSubEl.textContent =
      counts.due > 0
        ? `目前有 ${counts.due} 句待複習，建議趁記憶鮮明時加強`
        : `目前沒有到期卡片，還有 ${counts.new} 句未學新卡`;
    btnStartDue.textContent = counts.due > 0 ? `開始複習 (${counts.due}) →` : '開始學習新卡 →';

    kpiMasteredCountEl.textContent = String(counts.mastered);
    const masteryPct = Math.round((counts.mastered / DATA.cards.length) * 100);
    kpiMasteredBarEl.style.width = `${masteryPct}%`;
    kpiMasteredSubEl.textContent = `學習中 ${counts.learning} · 待複習 ${counts.due} · 未學 ${counts.new}`;

    const todayKey = toDateKey(now);
    const todayRec = srsStore.daily[todayKey] || { reviewed: 0 };
    const totalReviews = Object.values(srsStore.daily).reduce((s, d) => s + (d.reviewed || 0), 0);
    const totalPassed = Object.values(srsStore.daily).reduce(
      (s, d) => s + (d.hard || 0) + (d.good || 0) + (d.easy || 0),
      0
    );

    kpiTodayReviewsEl.textContent = String(todayRec.reviewed || 0);
    kpiTotalReviewsEl.textContent = `累計完成 ${totalReviews} 次複習`;

    const streak = computeStreak(now);
    kpiStreakDaysEl.textContent = String(streak);
    if (totalReviews > 0) {
      const rate = Math.round((totalPassed / totalReviews) * 100);
      kpiRetentionSubEl.textContent = `整體記住率 ${rate}%`;
    } else {
      kpiRetentionSubEl.textContent = '翻卡評分後開始統計';
    }

    // 7-day forecast (Today + next 6 days)
    const todayStart = startOfLocalDay(now);
    const forecast = [];
    for (let offset = 0; offset < 7; offset++) {
      const dayStart = todayStart + offset * DAY_MS;
      const dayEnd = dayStart + DAY_MS;
      let cnt = 0;
      for (const c of DATA.cards) {
        const rec = getCardRecord(c.id);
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
      const val = (srsStore.daily[key] && srsStore.daily[key].reviewed) || 0;
      const label = offset === 0 ? '今日' : `${d.getMonth() + 1}/${d.getDate()}`;
      activity.push({ label, value: val, isToday: offset === 0 });
    }
    renderBarColumns(activityBarsEl, activity, 'activity');

    // 12 Scenarios mastery breakdown
    scenarioProgressListEl.innerHTML = DATA.categories
      .map((cat) => {
        const list = DATA.cards.filter((c) => c.category === cat);
        const c = countStatuses(list, now);
        const total = list.length || 1;
        const pMaster = (c.mastered / total) * 100;
        const pLearn = (c.learning / total) * 100;
        const pDue = (c.due / total) * 100;
        return `
          <div class="scenario-row">
            <div class="scenario-row-top">
              <span class="scenario-name">${escapeHtml(cat)}</span>
              <button type="button" class="scenario-mini-btn" data-jump-category="${escapeHtml(cat)}">練習</button>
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

    // Tab: Schedule table (sorted: due first, then earliest dueAt, then new)
    const statusOrder = { due: 0, learning: 1, mastered: 2, new: 3 };
    const sortedCards = [...DATA.cards].sort((a, b) => {
      const sa = getCardStatus(a.id, now);
      const sb = getCardStatus(b.id, now);
      if (statusOrder[sa] !== statusOrder[sb]) return statusOrder[sa] - statusOrder[sb];
      const ra = getCardRecord(a.id);
      const rb = getCardRecord(b.id);
      if (ra && rb && ra.dueAt !== rb.dueAt) return (ra.dueAt || 0) - (rb.dueAt || 0);
      return a.id - b.id;
    });

    logTabScheduleEl.innerHTML = `
      <table class="schedule-table">
        <thead>
          <tr>
            <th>#</th>
            <th>日文 / 中文</th>
            <th>狀態</th>
            <th>下次複習</th>
            <th>次數</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          ${sortedCards
            .map((card) => {
              const rec = getCardRecord(card.id);
              const dueText = rec && rec.dueAt ? formatRelativeDue(rec.dueAt, now) : '—';
              const reviews = rec ? rec.totalReviews || 0 : 0;
              return `
                <tr>
                  <td>#${String(card.id).padStart(2, '0')}</td>
                  <td>
                    <span class="sched-phrase">${escapeHtml(card.ja)}</span>
                    <span class="sched-zh">${escapeHtml(card.zh)}</span>
                  </td>
                  <td>${statusBadgeHtml(card.id)}</td>
                  <td>${escapeHtml(dueText)}</td>
                  <td>${reviews}</td>
                  <td>
                    <button type="button" class="sched-jump-btn" data-jump-card="${card.id}">練習</button>
                  </td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    `;

    // Tab: Recent review log
    if (srsStore.history.length === 0) {
      logTabHistoryEl.innerHTML = `
        <div class="empty-state">
          尚無複習紀錄。前往「專注翻卡」翻面並點擊記憶評分（再複習／有點難／記住了／很簡單），系統就會自動建立您的間隔複習紀錄。
        </div>
      `;
    } else {
      logTabHistoryEl.innerHTML = `
        <div class="history-list">
          ${srsStore.history
            .slice(0, 50)
            .map((entry) => {
              const card = cardById.get(entry.cardId);
              const meta = RATING_META[entry.rating] || { label: entry.rating, cls: 'good' };
              const ja = card ? card.ja : `#${entry.cardId}`;
              const zh = card ? card.zh : '';
              return `
                <div class="history-item">
                  <div class="history-left">
                    <span class="history-rating-badge ${meta.cls}">${meta.label}</span>
                    <div>
                      <div class="sched-phrase">#${String(entry.cardId).padStart(2, '0')} ${escapeHtml(ja)}</div>
                      <div class="sched-zh">${escapeHtml(zh)}</div>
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

  function setMenuOpen(open) {
    state.menuOpen = Boolean(open);
    menuDrawerEl.classList.toggle('hidden', !state.menuOpen);
    btnToggleMenu.setAttribute('aria-expanded', String(state.menuOpen));
    menuToggleLabelEl.textContent = state.menuOpen ? '收合' : '選單';
  }

  function switchView(view) {
    stopAudio();
    state.view = view;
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
    if (state.deck.length === 0) return;
    state.isFlipped = !state.isFlipped;
    focusCardEl.classList.toggle('is-flipped', state.isFlipped);
    focusCardEl.setAttribute('aria-pressed', String(state.isFlipped));
    btnFlip.querySelector('span').textContent = state.isFlipped ? '翻回正面' : '翻看答案';
    updateRatingPanelVisibility();
  }

  function goToCard(newIndex) {
    if (newIndex < 0 || newIndex >= state.deck.length) return;
    stopAudio();
    state.index = newIndex;
    state.isFlipped = false;
    renderFocus();
  }

  function handleRateCurrentCard(rating) {
    if (state.view !== 'focus' || state.deck.length === 0 || !state.isFlipped) return;
    const card = state.deck[state.index];
    if (!card) return;

    stopAudio();
    const next = recordCardReview(card.id, rating);
    const meta = RATING_META[rating];
    showToast(`已記錄「${meta.label}」· 下次複習：${next.label}`);

    if (state.srsFilter === 'all') {
      if (state.index < state.deck.length - 1) {
        state.index += 1;
      }
      state.isFlipped = false;
      renderFocus();
      return;
    }

    if (state.srsFilter === 'due' && rating === 'again') {
      // Re-queue "again" card at the end of current session so user sees it again shortly
      const [current] = state.deck.splice(state.index, 1);
      state.deck.push(current);
      if (state.index >= state.deck.length) state.index = 0;
      state.isFlipped = false;
      renderFocus();
      return;
    }

    // Card status changed; refresh filtered queue keeping position
    rebuildDeck(true);
    renderFocus();
  }

  // =========================================================================
  // Event Bindings
  // =========================================================================
  btnToggleMenu.addEventListener('click', () => {
    setMenuOpen(!state.menuOpen);
  });

  document.querySelectorAll('[data-direction]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dir = btn.dataset.direction;
      if (dir === state.direction) return;
      stopAudio();
      state.direction = dir;
      state.isFlipped = false;
      state.gridFlippedIds.clear();
      document.querySelectorAll('[data-direction]').forEach((b) => {
        b.classList.toggle('active', b.dataset.direction === dir);
      });
      renderAll();
    });
  });

  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.view;
      if (view === state.view) return;
      if (view === 'focus') rebuildDeck(true);
      switchView(view);
    });
  });

  document.querySelectorAll('[data-srs-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const filter = btn.dataset.srsFilter;
      if (filter === state.srsFilter) return;
      stopAudio();
      state.srsFilter = filter;
      rebuildDeck(false);
      renderFocus();
    });
  });

  document.querySelectorAll('[data-rating]').forEach((btn) => {
    btn.addEventListener('click', () => {
      handleRateCurrentCard(btn.dataset.rating);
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
    if (cat === state.category) return;
    stopAudio();
    state.category = cat;
    state.gridFlippedIds.clear();
    rebuildDeck(false);
    renderCategories();
    renderAll();
  });

  // Delegated handlers for audio & stats quick-jump buttons
  document.addEventListener('click', (e) => {
    const speakWordBtn = e.target.closest('[data-speak-word]');
    if (speakWordBtn) {
      e.stopPropagation();
      speakText(speakWordBtn.dataset.speakWord, 1.0, speakWordBtn);
      return;
    }

    const speakBtn = e.target.closest('[data-speak-id]');
    if (speakBtn) {
      e.stopPropagation();
      const id = Number(speakBtn.dataset.speakId);
      const rate = parseFloat(speakBtn.dataset.rate || '1.0');
      const card = cardById.get(id);
      if (card) speakCard(card, rate, speakBtn);
      return;
    }

    const jumpCatBtn = e.target.closest('[data-jump-category]');
    if (jumpCatBtn) {
      state.category = jumpCatBtn.dataset.jumpCategory;
      state.srsFilter = 'all';
      renderCategories();
      rebuildDeck(false);
      setMenuOpen(false);
      switchView('focus');
      return;
    }

    const jumpCardBtn = e.target.closest('[data-jump-card]');
    if (jumpCardBtn) {
      const targetId = Number(jumpCardBtn.dataset.jumpCard);
      state.category = 'ALL';
      state.srsFilter = 'all';
      state.shuffled = false;
      btnShuffle.setAttribute('aria-pressed', 'false');
      renderCategories();
      rebuildDeck(false);
      const idx = state.deck.findIndex((c) => c.id === targetId);
      state.index = idx >= 0 ? idx : 0;
      state.isFlipped = false;
      setMenuOpen(false);
      switchView('focus');
    }
  });

  focusCardEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-speak-id], [data-speak-word]')) return;
    toggleFocusFlip();
  });

  focusCardEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleFocusFlip();
    }
  });

  btnFlip.addEventListener('click', toggleFocusFlip);
  btnPrev.addEventListener('click', () => goToCard(state.index - 1));
  btnNext.addEventListener('click', () => goToCard(state.index + 1));

  // Quick Jump Slider (拉 bar) interactions
  cardScrubberEl.addEventListener('input', (e) => {
    const total = state.deck.length;
    if (total === 0) return;
    const newIndex = Math.max(0, Math.min(total - 1, Number(e.target.value) - 1));
    stopAudio();
    state.index = newIndex;
    state.isFlipped = false;
    renderFocus();
    updateScrubberUI(state.index, total, state.deck[state.index], true);
  });

  cardScrubberEl.addEventListener('change', () => {
    const total = state.deck.length;
    if (total > 0) {
      updateScrubberUI(state.index, total, state.deck[state.index], false);
    }
    saveSessionState();
  });

  window.addEventListener('pagehide', saveSessionState);
  window.addEventListener('beforeunload', saveSessionState);

  btnShuffle.addEventListener('click', () => {
    stopAudio();
    state.shuffled = !state.shuffled;
    btnShuffle.setAttribute('aria-pressed', String(state.shuffled));
    rebuildDeck(false);
    renderFocus();
  });

  btnReset.addEventListener('click', () => {
    stopAudio();
    state.index = 0;
    state.isFlipped = false;
    renderFocus();
  });

  btnEmptyAll.addEventListener('click', () => {
    state.srsFilter = 'all';
    rebuildDeck(false);
    renderFocus();
  });

  btnEmptyStats.addEventListener('click', () => {
    switchView('stats');
  });

  btnStartDue.addEventListener('click', () => {
    const counts = countStatuses(DATA.cards, Date.now());
    state.category = 'ALL';
    state.srsFilter = counts.due > 0 ? 'due' : counts.new > 0 ? 'new' : 'all';
    renderCategories();
    rebuildDeck(false);
    setMenuOpen(false);
    switchView('focus');
  });

  // Backup Export / Import / Clear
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
    showToast('已匯出間隔複習紀錄 JSON 檔案');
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
          version: 1,
          cards: parsed.cards || {},
          daily: parsed.daily && typeof parsed.daily === 'object' ? parsed.daily : {},
          history: Array.isArray(parsed.history) ? parsed.history : [],
        };
        saveSrsStore();
        rebuildDeck(false);
        renderAll();
        showToast('已成功匯入間隔複習紀錄！');
      } catch {
        showToast('檔案格式錯誤，請選擇先前匯出的 JSON 紀錄檔。');
      }
    };
    reader.readAsText(file, 'utf-8');
  });

  btnClearSrs.addEventListener('click', () => {
    const ok = window.confirm('確定要清除所有間隔複習紀錄與排程嗎？此動作無法復原（建議先匯出備份）。');
    if (!ok) return;
    srsStore = createEmptyStore();
    saveSrsStore();
    rebuildDeck(false);
    renderAll();
    showToast('已清除所有複習紀錄');
  });

  // Grid interactions
  cardsGridEl.addEventListener('click', (e) => {
    if (e.target.closest('[data-speak-id], [data-speak-word]')) return;
    const cardEl = e.target.closest('.grid-flashcard');
    if (!cardEl) return;
    const id = Number(cardEl.dataset.cardId);
    if (state.gridFlippedIds.has(id)) {
      state.gridFlippedIds.delete(id);
      cardEl.classList.remove('is-flipped');
      cardEl.setAttribute('aria-pressed', 'false');
    } else {
      state.gridFlippedIds.add(id);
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
    getGridCards().forEach((c) => state.gridFlippedIds.add(c.id));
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
      goToCard(state.index + 1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      goToCard(state.index - 1);
    } else if (e.key === ' ' && document.activeElement !== focusCardEl) {
      e.preventDefault();
      toggleFocusFlip();
    } else if (e.key === 's' || e.key === 'S') {
      const current = state.deck[state.index];
      if (current) speakCard(current, 1.0);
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
        if (dx < 0) goToCard(state.index + 1);
        else goToCard(state.index - 1);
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

  // Restore previous session state if available
  function restoreLastSession() {
    const saved = loadSessionState();
    if (!saved) {
      rebuildDeck(false);
      return false;
    }

    if (saved.direction === 'zh-ja' || saved.direction === 'ja-zh') {
      state.direction = saved.direction;
      document.querySelectorAll('[data-direction]').forEach((b) => {
        b.classList.toggle('active', b.dataset.direction === state.direction);
      });
    }

    if (saved.category === 'ALL' || DATA.categories.includes(saved.category)) {
      state.category = saved.category;
    }

    if (['all', 'due', 'new', 'learning', 'mastered'].includes(saved.srsFilter)) {
      state.srsFilter = saved.srsFilter;
    }

    state.shuffled = Boolean(saved.shuffled);
    btnShuffle.setAttribute('aria-pressed', String(state.shuffled));

    rebuildDeck(false);

    // Restore exact shuffled order if saved
    if (state.shuffled && Array.isArray(saved.deckOrder) && saved.deckOrder.length > 0 && state.deck.length > 0) {
      const currentMap = new Map(state.deck.map((c) => [c.id, c]));
      const ordered = [];
      for (const id of saved.deckOrder) {
        if (currentMap.has(id)) {
          ordered.push(currentMap.get(id));
          currentMap.delete(id);
        }
      }
      for (const leftover of currentMap.values()) {
        ordered.push(leftover);
      }
      state.deck = ordered;
    }

    if (state.deck.length > 0) {
      let restoredIdx = -1;
      if (saved.cardId != null) {
        restoredIdx = state.deck.findIndex((c) => c.id === Number(saved.cardId));
      }
      if (restoredIdx < 0 && typeof saved.index === 'number') {
        restoredIdx = Math.max(0, Math.min(state.deck.length - 1, saved.index));
      }
      if (restoredIdx >= 0) {
        state.index = restoredIdx;
        return restoredIdx > 0;
      }
    }

    return false;
  }

  // Init
  totalCountEl.textContent = String(DATA.cards.length);
  const resumed = restoreLastSession();
  renderCategories();
  renderAll();
  if (resumed && state.deck[state.index]) {
    showToast(`已接續上次進度：第 ${state.index + 1} / ${state.deck.length} 張`);
  }
})();
