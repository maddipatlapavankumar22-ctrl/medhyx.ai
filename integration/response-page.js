(function () {
  'use strict';

  const API = window.MedhyxAPI;
  const ScrollLock = window.MedhyxScrollLock;

  const STYLE_OPTIONS = [
    'Definition-based',
    'Real-life example / analogy',
    'Step-by-step',
    'Diagram / flowchart',
    'A mix of everything',
  ];

  const LANGUAGE_OPTIONS = [
    'English',
    'Telugu',
    'Hindi',
    'Tamil',
    'Kannada',
    'Malayalam',
    'Spanish',
    'French',
  ];

  const ADJUSTMENT_OPTIONS = [
    'Simpler words',
    'More examples',
    'A real-life analogy',
    'A diagram',
    'A flowchart',
    'Step-by-step',
    'Another language',
  ];

  let guestLearningPrefs = null;
  let pageEl = null;
  let isOpen = false;
  let activeConversationId = null;
  let activeDocumentSessionId = null;
  let lastExplainedQuestion = '';
  let lastExplainedAttachmentsMeta = [];
  let pendingQueryRequest = null;

  const MAX_CLIENT_FILE_BYTES = 10 * 1024 * 1024;
  const MAX_CLIENT_FILES = 5;

  function getSavedPreferences() {
    const profile = API.getProfile();
    if (profile) {
      return profile.learningPreferences || profile.settings?.learningPreferences || null;
    }
    return guestLearningPrefs;
  }

  function needsOneTimeOnboarding() {
    const profile = API.getProfile();
    if (!profile) return false;
    const saved = profile.learningPreferences || profile.settings?.learningPreferences;
    return !(saved && saved.style);
  }

  function detectStyleChangeText(text) {
    const lower = String(text || '').toLowerCase().trim();
    if (!lower) return false;
    return /\b(?:change|update|reset|switch|edit)\s+(?:my\s+)?(?:explanation|teaching|learning)\s+(?:style|preference|preferences|mode)\b|\bchange\s+how\s+you\s+explain\b|\bpick\s+(?:my\s+)?(?:style|preference)\s+again\b/.test(
      lower,
    );
  }

  async function savePreferences(prefs) {
    const payload = {
      style: String(prefs.style || 'A mix of everything').trim(),
      language: String(prefs.language || 'English').trim() || 'English',
      extraMethods: Array.isArray(prefs.extraMethods) ? prefs.extraMethods : [],
    };
    const profile = API.getProfile();
    if (profile) {
      const data = await API.request('/api/auth/profile', {
        method: 'PUT',
        body: { learningPreferences: payload },
      });
      if (data && data.profile) {
        API.setProfile(data.profile);
        return data.profile.learningPreferences || payload;
      }
      return payload;
    }
    guestLearningPrefs = payload;
    return payload;
  }

  function applyServerPreferenceUpdate(data) {
    if (!data) return;
    const profile = API.getProfile();
    if (data.updatedProfilePreferences && profile) {
      API.setProfile({
        ...profile,
        learningPreferences: data.updatedProfilePreferences,
        settings: {
          ...(profile.settings || {}),
          learningPreferences: data.updatedProfilePreferences,
        },
      });
    } else if (data.appliedPreferences && !profile) {
      guestLearningPrefs = data.appliedPreferences;
    }
  }

  function renderStylePickerInto(containerEl, opts) {
    if (!containerEl) return;
    const current = getSavedPreferences();
    let selectedStyle = current?.style || 'Real-life example / analogy';
    let selectedLanguage = current?.language || 'English';
    const isCustomLanguage =
      selectedLanguage && !LANGUAGE_OPTIONS.some((l) => l.toLowerCase() === selectedLanguage.toLowerCase());

    containerEl.innerHTML = `
      <div class="medhyx-mono-card flex flex-col gap-5 border-white/25 bg-white/[0.04]">
        <div class="flex flex-col gap-1">
          <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">PERSONALIZED TEACHER SETUP</span>
          <h2 class="font-display text-xl sm:text-2xl font-bold text-white">How do you understand best?</h2>
          <p class="font-body text-sm text-[#C7C7C7]">Choose your style and preferred language once. I'll tailor every chat and voice explanation for your account.</p>
        </div>

        <div class="flex flex-col gap-2.5">
          <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">EXPLANATION STYLE</span>
          <div class="flex flex-wrap gap-2" data-style-options>
            ${STYLE_OPTIONS.map(
              (st) => `
              <button type="button" class="medhyx-chip-btn ${st === selectedStyle ? 'is-selected' : ''}" data-style-choice="${API.escapeHtml(st)}">
                ${API.escapeHtml(st)}
              </button>
            `,
            ).join('')}
          </div>
        </div>

        <div class="flex flex-col gap-2.5">
          <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">PREFERRED LANGUAGE</span>
          <div class="flex flex-wrap gap-2" data-lang-options>
            ${LANGUAGE_OPTIONS.map(
              (lang) => `
              <button type="button" class="medhyx-chip-btn ${lang.toLowerCase() === selectedLanguage.toLowerCase() ? 'is-selected' : ''}" data-lang-choice="${API.escapeHtml(lang)}">
                ${API.escapeHtml(lang)}
              </button>
            `,
            ).join('')}
          </div>
          <input type="text" data-custom-lang-input value="${isCustomLanguage ? API.escapeHtml(selectedLanguage) : ''}" placeholder="Or type another language (e.g. Marathi, German, Japanese)..." class="w-full rounded-full px-4 py-2 text-sm text-white placeholder-[#777777] mt-1">
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span class="font-label text-label-sm text-[#777777]" data-picker-status></span>
          <div class="flex items-center gap-2 ml-auto">
            ${
              opts?.allowCancel
                ? `<button type="button" class="medhyx-btn-ghost" data-picker-cancel>Cancel</button>`
                : ''
            }
            <button type="button" class="medhyx-btn-primary" data-picker-save>
              ${API.escapeHtml(opts?.saveLabel || 'Save & Continue')}
            </button>
          </div>
        </div>
      </div>
    `;

    const styleBtns = containerEl.querySelectorAll('[data-style-choice]');
    const langBtns = containerEl.querySelectorAll('[data-lang-choice]');
    const customLangInput = containerEl.querySelector('[data-custom-lang-input]');
    const saveBtn = containerEl.querySelector('[data-picker-save]');
    const cancelBtn = containerEl.querySelector('[data-picker-cancel]');
    const statusSpan = containerEl.querySelector('[data-picker-status]');

    styleBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedStyle = btn.getAttribute('data-style-choice') || selectedStyle;
        styleBtns.forEach((b) => b.classList.toggle('is-selected', b === btn));
      });
    });

    langBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedLanguage = btn.getAttribute('data-lang-choice') || 'English';
        if (customLangInput) customLangInput.value = '';
        langBtns.forEach((b) => b.classList.toggle('is-selected', b === btn));
      });
    });

    customLangInput?.addEventListener('input', () => {
      const val = customLangInput.value.trim();
      if (val) {
        selectedLanguage = val;
        langBtns.forEach((b) => b.classList.remove('is-selected'));
      }
    });

    cancelBtn?.addEventListener('click', () => {
      if (typeof opts?.onCancel === 'function') opts.onCancel();
    });

    saveBtn?.addEventListener('click', async () => {
      const typedLang = customLangInput?.value?.trim();
      const finalLang = typedLang || selectedLanguage || 'English';
      if (saveBtn) saveBtn.disabled = true;
      if (statusSpan) statusSpan.textContent = 'Saving preference...';
      try {
        const saved = await savePreferences({
          style: selectedStyle,
          language: finalLang,
          extraMethods: opts?.resetExtraMethods ? [] : current?.extraMethods || [],
        });
        if (typeof opts?.onSaved === 'function') {
          await opts.onSaved(saved);
        }
      } catch (err) {
        if (statusSpan) statusSpan.textContent = err?.message || 'Could not save preference.';
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    });
  }

  function renderUnderstandingCheckInto(containerEl, opts) {
    if (!containerEl) return;
    containerEl.innerHTML = `
      <div class="medhyx-mono-card flex flex-col gap-4 border-white/20 bg-white/[0.03]" data-understanding-root>
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex flex-col gap-0.5">
            <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">UNDERSTANDING CHECK</span>
            <p class="font-headline text-base font-semibold text-white">Did you understand this explanation?</p>
          </div>
          <div class="flex items-center gap-2 shrink-0" data-yes-no-row>
            <button type="button" class="medhyx-btn-primary px-5 py-2" data-understand-yes>Yes</button>
            <button type="button" class="medhyx-btn-ghost px-5 py-2" data-understand-no>No</button>
          </div>
        </div>

        <div class="hidden text-sm text-[#E5E5E5] font-body" data-understand-yes-msg>
          Awesome! Keep going with this style—ask your next question whenever you're ready.
        </div>

        <div class="hidden flex flex-col gap-3 border-t border-white/15 pt-3" data-adjust-panel>
          <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">What should I change?</span>
          <div class="flex flex-wrap gap-2" data-adjust-chips>
            ${ADJUSTMENT_OPTIONS.map(
              (opt) => `
              <button type="button" class="medhyx-chip-btn" data-adjust-choice="${API.escapeHtml(opt)}">
                ${API.escapeHtml(opt)}
              </button>
            `,
            ).join('')}
          </div>

          <div class="hidden flex flex-wrap gap-2 pt-1" data-adjust-lang-row>
            ${LANGUAGE_OPTIONS.map(
              (lang) => `
              <button type="button" class="medhyx-chip-btn" data-adjust-lang="${API.escapeHtml(lang)}">
                ${API.escapeHtml(lang)}
              </button>
            `,
            ).join('')}
          </div>

          <form class="flex flex-col sm:flex-row gap-2 pt-1" data-adjust-custom-form>
            <input type="text" data-adjust-custom-input placeholder="Or tell me how to change it (e.g. 'use a cricket analogy' or 'German')..." class="flex-1 rounded-full px-4 py-2 text-sm text-white placeholder-[#777777]">
            <button type="submit" class="medhyx-btn-primary px-5 py-2">Re-explain</button>
          </form>
        </div>
      </div>
    `;

    const yesBtn = containerEl.querySelector('[data-understand-yes]');
    const noBtn = containerEl.querySelector('[data-understand-no]');
    const yesMsg = containerEl.querySelector('[data-understand-yes-msg]');
    const adjustPanel = containerEl.querySelector('[data-adjust-panel]');
    const langRow = containerEl.querySelector('[data-adjust-lang-row]');
    const customForm = containerEl.querySelector('[data-adjust-custom-form]');
    const customInput = containerEl.querySelector('[data-adjust-custom-input]');

    yesBtn?.addEventListener('click', () => {
      yesMsg?.classList.remove('hidden');
      adjustPanel?.classList.add('hidden');
      yesBtn.classList.add('opacity-60');
      if (typeof opts?.onYes === 'function') opts.onYes();
    });

    noBtn?.addEventListener('click', () => {
      yesMsg?.classList.add('hidden');
      adjustPanel?.classList.remove('hidden');
    });

    containerEl.querySelectorAll('[data-adjust-choice]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const choice = btn.getAttribute('data-adjust-choice') || '';
        if (choice === 'Another language') {
          langRow?.classList.remove('hidden');
          if (customInput) {
            customInput.placeholder = 'Type any language (e.g. Telugu, Hindi, Spanish)...';
            customInput.focus();
          }
          return;
        }
        if (typeof opts?.onAdjust === 'function') {
          opts.onAdjust(choice);
        }
      });
    });

    containerEl.querySelectorAll('[data-adjust-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lang = btn.getAttribute('data-adjust-lang') || 'English';
        if (typeof opts?.onAdjust === 'function') {
          opts.onAdjust(lang);
        }
      });
    });

    customForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = (customInput?.value || '').trim();
      if (!val) return;
      if (typeof opts?.onAdjust === 'function') {
        opts.onAdjust(val);
      }
    });
  }

  function updateStyleBadge() {
    if (!pageEl) return;
    const badgeBtn = pageEl.querySelector('#btn-response-change-style');
    if (!badgeBtn) return;
    const prefs = getSavedPreferences();
    if (prefs && prefs.style) {
      badgeBtn.textContent = `${prefs.style} · ${prefs.language || 'English'} · Change`;
    } else {
      badgeBtn.textContent = 'Set Learning Style';
    }
  }

  function ensureResponsePageDom() {
    if (pageEl) return pageEl;

    pageEl = document.createElement('section');
    pageEl.id = 'medhyx-response-page';
    pageEl.setAttribute('role', 'dialog');
    pageEl.setAttribute('aria-modal', 'true');
    pageEl.setAttribute('aria-label', 'MEDHYX AI Full Response');
    pageEl.innerHTML = `
      <header class="medhyx-response-topbar">
        <div class="flex items-center gap-3">
          <span class="w-2 h-2 rounded-full bg-white"></span>
          <span class="font-display text-sm sm:text-base font-bold uppercase tracking-widest text-white">MEDHYX AI</span>
          <span class="hidden sm:inline font-label text-label-sm uppercase tracking-widest text-[#777777]">// PERSONALIZED TEACHER</span>
        </div>
        <div class="flex items-center gap-2.5 sm:gap-3">
          <button type="button" id="btn-response-change-style" class="medhyx-btn-ghost inline-flex text-[10px] py-1.5 px-3" title="Change explanation style or language">Style</button>
          <span id="response-page-status" class="hidden sm:inline font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">READY</span>
          <button type="button" id="btn-response-page-close" class="medhyx-response-close" aria-label="Close AI response and return to homepage" title="Close (Esc)">
            <span class="material-symbols-outlined text-xl" aria-hidden="true">close</span>
          </button>
        </div>
      </header>

      <div class="medhyx-response-container">
        <!-- 1. User Question -->
        <div class="border-b border-white/15 pb-6 flex flex-col gap-3">
          <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">YOUR QUESTION</span>
          <h1 id="response-page-question" class="font-display text-2xl sm:text-3xl md:text-4xl font-bold tracking-wide text-white leading-tight"></h1>
          <div id="response-page-attachments" class="hidden flex flex-wrap gap-2 pt-1"></div>
        </div>

        <!-- One-Time / Change Learning Style Picker -->
        <div id="response-page-style-picker" class="hidden"></div>

        <!-- Loading indicator -->
        <div id="response-page-loading" class="hidden flex flex-col gap-3 py-6">
          <div class="medhyx-loading-bar w-full"></div>
          <p id="response-page-loading-text" class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">Synthesizing answer and verifying learning resources...</p>
        </div>

        <!-- 2. Complete AI-Generated Answer -->
        <article id="response-page-answer-wrap" class="flex flex-col gap-4">
          <div class="flex items-center justify-between gap-2">
            <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">AI SYNTHESIS</span>
            <span id="response-page-saved-badge" class="font-label text-label-sm uppercase tracking-widest text-[#777777]"></span>
          </div>
          <div id="response-page-answer" class="medhyx-response-markdown"></div>
        </article>

        <!-- Understanding Check Card -->
        <div id="response-page-understanding" class="hidden"></div>

        <!-- 3. Recommended YouTube Videos -->
        <section id="response-page-youtube-section" class="border-t border-white/15 pt-8 flex flex-col gap-4">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2.5">
              <span class="material-symbols-outlined text-xl text-white" aria-hidden="true">play_circle</span>
              <h2 class="font-display text-lg uppercase tracking-widest text-white">Recommended YouTube Videos</h2>
            </div>
            <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">CURATED VIDEO STUDY</span>
          </div>
          <div id="response-page-youtube-list" class="grid grid-cols-1 sm:grid-cols-2 gap-4"></div>
        </section>

        <!-- 4. Explore More Resources -->
        <section id="response-page-web-section" class="border-t border-white/15 pt-8 flex flex-col gap-4">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2.5">
              <span class="material-symbols-outlined text-xl text-white" aria-hidden="true">public</span>
              <h2 class="font-display text-lg uppercase tracking-widest text-white">Explore More Resources</h2>
            </div>
            <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">VERIFIED REFERENCES</span>
          </div>
          <div id="response-page-web-list" class="grid grid-cols-1 sm:grid-cols-2 gap-4"></div>
        </section>

        <!-- Follow-Up Prompt Bar inside Dedicated Response Page -->
        <section class="border-t border-white/15 pt-8 flex flex-col gap-4">
          <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">ASK A FOLLOW-UP QUESTION</span>
          <form id="response-page-followup-form" class="flex flex-col sm:flex-row gap-3">
            <input id="response-page-followup-input" type="text" placeholder="Ask a follow-up question, request a flowchart, or say 'change my explanation style'..." class="flex-1 rounded-full px-5 py-3 text-sm sm:text-base text-white placeholder-[#777777]">
            <button type="submit" class="medhyx-btn-primary px-6 py-3">Ask MEDHYX</button>
          </form>
        </section>
      </div>
    `;

    document.body.appendChild(pageEl);

    // Prevent wheel/touch scroll from leaking into background Lenis or homepage
    pageEl.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    pageEl.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });

    pageEl.querySelector('#btn-response-page-close')?.addEventListener('click', closeResponsePage);
    pageEl.querySelector('#btn-response-change-style')?.addEventListener('click', () => {
      showStylePickerOnPage({ allowCancel: true, resetExtraMethods: true });
    });

    pageEl.querySelector('#response-page-followup-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = pageEl.querySelector('#response-page-followup-input');
      const nextQ = (inp?.value || '').trim();
      if (!nextQ) return;
      inp.value = '';
      askAndShow(nextQ, [], { isFollowUp: true });
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen) {
        e.preventDefault();
        closeResponsePage();
      }
    });

    return pageEl;
  }

  function showStylePickerOnPage(opts) {
    openResponsePage();
    const pickerEl = pageEl.querySelector('#response-page-style-picker');
    const loadingEl = pageEl.querySelector('#response-page-loading');
    const answerWrapEl = pageEl.querySelector('#response-page-answer-wrap');
    const answerEl = pageEl.querySelector('#response-page-answer');
    const understandEl = pageEl.querySelector('#response-page-understanding');
    const ytSectionEl = pageEl.querySelector('#response-page-youtube-section');
    const webSectionEl = pageEl.querySelector('#response-page-web-section');
    const statusEl = pageEl.querySelector('#response-page-status');

    if (loadingEl) loadingEl.classList.add('hidden');
    if (understandEl) understandEl.classList.add('hidden');
    if (answerWrapEl) answerWrapEl.classList.add('hidden');
    if (ytSectionEl) ytSectionEl.classList.add('hidden');
    if (webSectionEl) webSectionEl.classList.add('hidden');
    if (statusEl) statusEl.textContent = 'LEARNING STYLE';
    if (!pickerEl) return;

    pickerEl.classList.remove('hidden');
    renderStylePickerInto(pickerEl, {
      allowCancel: Boolean(opts?.allowCancel),
      resetExtraMethods: Boolean(opts?.resetExtraMethods),
      saveLabel: pendingQueryRequest ? 'Save & Explain Now' : 'Save Preference',
      onCancel: () => {
        pickerEl.classList.add('hidden');
        if (answerWrapEl) answerWrapEl.classList.remove('hidden');
        if (ytSectionEl) ytSectionEl.classList.remove('hidden');
        if (webSectionEl) webSectionEl.classList.remove('hidden');
      },
      onSaved: async (saved) => {
        pickerEl.classList.add('hidden');
        if (answerWrapEl) answerWrapEl.classList.remove('hidden');
        updateStyleBadge();
        if (pendingQueryRequest) {
          const req = pendingQueryRequest;
          pendingQueryRequest = null;
          await executeChatRequest(req.question, req.attachments, req.options);
        } else if (answerEl) {
          if (ytSectionEl) ytSectionEl.classList.remove('hidden');
          if (webSectionEl) webSectionEl.classList.remove('hidden');
          answerEl.innerHTML = API.renderMarkdownToSafeHtml(
            `## Style Updated\nGot it! From now on I will explain in **${saved.style}** style using **${saved.language}**.\n\nType any topic below whenever you're ready!`,
          );
          if (statusEl) statusEl.textContent = 'UPDATED';
        }
      },
    });
  }

  function openResponsePage() {
    const el = ensureResponsePageDom();
    updateStyleBadge();
    if (!isOpen) {
      isOpen = true;
      ScrollLock.lock();
      el.classList.add('is-open');
    }
    el.scrollTop = 0;
  }

  function closeResponsePage() {
    if (!isOpen || !pageEl) return;
    isOpen = false;
    pageEl.classList.remove('is-open');
    ScrollLock.unlock();
  }

  function renderYoutubeCards(videos) {
    const listEl = pageEl.querySelector('#response-page-youtube-list');
    if (!listEl) return;
    if (!Array.isArray(videos) || videos.length === 0) {
      listEl.innerHTML = `<p class="font-body text-sm text-[#777777]">No video references available for this query.</p>`;
      return;
    }

    listEl.innerHTML = videos
      .map((v) => {
        const href = API.sanitizeUrl(v.url);
        const tag = v.isSearchFallback ? 'YOUTUBE SEARCH' : 'DIRECT VIDEO';
        return `
          <a href="${href}" target="_blank" rel="noopener noreferrer" class="medhyx-resource-card">
            <div class="flex items-center justify-between gap-2">
              <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">${API.escapeHtml(v.channel || 'YouTube')}</span>
              <span class="font-label text-[10px] uppercase tracking-widest text-[#777777] border border-white/15 px-2 py-0.5 rounded-full">${tag}</span>
            </div>
            <div class="font-headline text-base font-semibold text-white leading-snug">${API.escapeHtml(v.title)}</div>
            <div class="flex items-center gap-1.5 font-label text-label-sm uppercase tracking-widest text-[#C7C7C7] mt-auto pt-1">
              <span class="material-symbols-outlined text-sm" aria-hidden="true">open_in_new</span>
              <span>Open on YouTube</span>
            </div>
          </a>
        `;
      })
      .join('');
  }

  function renderWebResourceCards(resources) {
    const listEl = pageEl.querySelector('#response-page-web-list');
    if (!listEl) return;
    if (!Array.isArray(resources) || resources.length === 0) {
      listEl.innerHTML = `<p class="font-body text-sm text-[#777777]">No web resources available for this query.</p>`;
      return;
    }

    listEl.innerHTML = resources
      .map((r) => {
        const href = API.sanitizeUrl(r.url);
        return `
          <a href="${href}" target="_blank" rel="noopener noreferrer" class="medhyx-resource-card">
            <div class="flex items-center justify-between gap-2">
              <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">${API.escapeHtml(r.site || 'Reference')}</span>
              <span class="material-symbols-outlined text-sm text-[#777777]" aria-hidden="true">north_east</span>
            </div>
            <div class="font-headline text-base font-semibold text-white leading-snug">${API.escapeHtml(r.title)}</div>
            <p class="font-body text-sm text-[#C7C7C7] leading-relaxed">${API.escapeHtml(r.description || '')}</p>
          </a>
        `;
      })
      .join('');
  }

  function validateUploadAttachments(attList) {
    if (attList.length > MAX_CLIENT_FILES) {
      return `Please attach at most ${MAX_CLIENT_FILES} files at a time.`;
    }
    for (const att of attList) {
      if (att.file && att.file.size > MAX_CLIENT_FILE_BYTES) {
        return `"${att.name}" is larger than 10 MB. Please upload a smaller image or PDF.`;
      }
    }
    return null;
  }

  async function executeChatRequest(effectiveQuestion, attList, options) {
    const qEl = pageEl.querySelector('#response-page-question');
    const attEl = pageEl.querySelector('#response-page-attachments');
    const pickerEl = pageEl.querySelector('#response-page-style-picker');
    const loadingEl = pageEl.querySelector('#response-page-loading');
    const loadingTextEl = pageEl.querySelector('#response-page-loading-text');
    const answerWrapEl = pageEl.querySelector('#response-page-answer-wrap');
    const answerEl = pageEl.querySelector('#response-page-answer');
    const understandEl = pageEl.querySelector('#response-page-understanding');
    const ytSectionEl = pageEl.querySelector('#response-page-youtube-section');
    const webSectionEl = pageEl.querySelector('#response-page-web-section');
    const statusEl = pageEl.querySelector('#response-page-status');
    const savedEl = pageEl.querySelector('#response-page-saved-badge');
    const ytEl = pageEl.querySelector('#response-page-youtube-list');
    const webEl = pageEl.querySelector('#response-page-web-list');

    if (pickerEl) pickerEl.classList.add('hidden');
    if (understandEl) understandEl.classList.add('hidden');
    if (answerWrapEl) answerWrapEl.classList.remove('hidden');
    if (ytSectionEl) ytSectionEl.classList.remove('hidden');
    if (webSectionEl) webSectionEl.classList.remove('hidden');
    if (qEl) qEl.textContent = effectiveQuestion;
    if (statusEl) {
      statusEl.textContent = options?.adjustment
        ? 'RE-EXPLAINING'
        : attList.length > 0
          ? 'READING FILE'
          : 'SYNTHESIZING';
    }
    if (savedEl) savedEl.textContent = '';
    if (loadingTextEl) {
      loadingTextEl.textContent = options?.adjustment
        ? `Re-explaining with "${options.adjustment}" and updating your learning style...`
        : attList.length > 0
          ? 'Reading uploaded study material, extracting formulas & topics, and preparing explanation...'
          : 'Synthesizing friendly explanation and verifying learning resources...';
    }
    if (loadingEl) loadingEl.classList.remove('hidden');
    if (answerEl) answerEl.innerHTML = '';
    if (ytEl) ytEl.innerHTML = '';
    if (webEl) webEl.innerHTML = '';

    if (attEl) {
      if (attList.length > 0) {
        attEl.classList.remove('hidden');
        attEl.innerHTML = attList
          .map(
            (a) =>
              `<span class="px-3 py-1 rounded-full border border-white/20 bg-white/5 font-label text-label-sm text-[#E5E5E5]">${API.escapeHtml(a.name)}</span>`,
          )
          .join('');
      } else {
        attEl.classList.add('hidden');
        attEl.innerHTML = '';
      }
    }

    const validationError = validateUploadAttachments(attList);
    if (validationError) {
      if (loadingEl) loadingEl.classList.add('hidden');
      if (statusEl) statusEl.textContent = 'UPLOAD ERROR';
      if (answerEl) {
        answerEl.innerHTML = `<div class="rounded-lg border border-white/25 bg-white/5 p-4 font-body text-sm text-[#E5E5E5]">${API.escapeHtml(validationError)}</div>`;
      }
      return;
    }

    const filesToUpload = attList.filter((att) => att.file instanceof File || att.file instanceof Blob);
    const activePrefs = getSavedPreferences();

    try {
      let requestBody;
      if (filesToUpload.length > 0) {
        const formData = new FormData();
        formData.append('question', effectiveQuestion);
        if (activeConversationId) formData.append('conversationId', String(activeConversationId));
        if (activeDocumentSessionId) formData.append('documentSessionId', String(activeDocumentSessionId));
        if (options?.adjustment) {
          formData.append('adjustment', options.adjustment);
          formData.append('savePreferenceUpdate', 'true');
        }
        for (const att of filesToUpload) {
          formData.append('files', att.file, att.name);
        }
        requestBody = formData;
      } else {
        requestBody = {
          question: effectiveQuestion,
          conversationId: activeConversationId,
          documentSessionId: activeDocumentSessionId,
          ...(options?.adjustment
            ? { adjustment: options.adjustment, savePreferenceUpdate: true }
            : {}),
          ...(!API.getProfile() && activePrefs ? { learningPreferences: activePrefs } : {}),
          attachments: attList.map((a) => ({
            name: a.name,
            kind: a.kind,
            size: a.size,
          })),
        };
      }

      const data = await API.request('/api/ai/chat', {
        method: 'POST',
        body: requestBody,
      });

      if (data.conversationId) activeConversationId = data.conversationId;
      if (data.documentSessionId) activeDocumentSessionId = data.documentSessionId;
      applyServerPreferenceUpdate(data);
      updateStyleBadge();

      if (loadingEl) loadingEl.classList.add('hidden');

      if (data.styleChangeRequested) {
        showStylePickerOnPage({ allowCancel: true, resetExtraMethods: true });
        return;
      }

      lastExplainedQuestion = effectiveQuestion;
      lastExplainedAttachmentsMeta = attList.map((a) => ({
        name: a.name,
        kind: a.kind,
        size: a.size,
      }));

      if (statusEl) statusEl.textContent = data.grounded ? 'GROUNDED' : 'COMPLETE';
      if (savedEl) {
        const langLabel = data.appliedLanguage ? ` · ${data.appliedLanguage.toUpperCase()}` : '';
        savedEl.textContent =
          (data.savedToAccount ? 'SAVED TO LEARNING HISTORY' : 'SIGN IN TO SAVE HISTORY') + langLabel;
      }
      if (answerEl) {
        answerEl.innerHTML = API.renderMarkdownToSafeHtml(data.answerMarkdown);
      }

      if (understandEl) {
        understandEl.classList.remove('hidden');
        renderUnderstandingCheckInto(understandEl, {
          onYes: () => {
            const followInput = pageEl.querySelector('#response-page-followup-input');
            followInput?.focus();
          },
          onAdjust: (chosenAdjustment) => {
            executeChatRequest(lastExplainedQuestion || effectiveQuestion, [], {
              isFollowUp: true,
              adjustment: chosenAdjustment,
            });
          },
        });
      }

      renderYoutubeCards(data.youtubeVideos);
      renderWebResourceCards(data.webResources);
    } catch (err) {
      if (loadingEl) loadingEl.classList.add('hidden');
      if (statusEl) statusEl.textContent = 'ERROR';
      if (answerEl) {
        answerEl.innerHTML = `<div class="rounded-lg border border-white/25 bg-white/5 p-4 font-body text-sm text-[#E5E5E5]">${API.escapeHtml(err.message || 'Unable to reach MEDHYX AI right now.')}</div>`;
      }
    }
  }

  async function askAndShow(question, attachments, options) {
    const cleanQ = String(question || '').trim();
    const attList = Array.isArray(attachments) ? attachments : [];
    if (!cleanQ && attList.length === 0) return;

    const isFollowUp = Boolean(options && options.isFollowUp);
    if (!isFollowUp) {
      activeDocumentSessionId = null;
      activeConversationId = null;
      lastExplainedQuestion = '';
      lastExplainedAttachmentsMeta = [];
    }

    const effectiveQuestion =
      cleanQ ||
      `Read and explain all topics, definitions, formulas, and examples in the uploaded study material: ${attList.map((a) => a.name).join(', ')}`;

    openResponsePage();

    if (detectStyleChangeText(cleanQ)) {
      const qEl = pageEl.querySelector('#response-page-question');
      if (qEl) qEl.textContent = effectiveQuestion;
      pendingQueryRequest = null;
      showStylePickerOnPage({ allowCancel: true, resetExtraMethods: true });
      return;
    }

    if (needsOneTimeOnboarding()) {
      const qEl = pageEl.querySelector('#response-page-question');
      const answerEl = pageEl.querySelector('#response-page-answer');
      const ytEl = pageEl.querySelector('#response-page-youtube-list');
      const webEl = pageEl.querySelector('#response-page-web-list');
      if (qEl) qEl.textContent = effectiveQuestion;
      if (answerEl) answerEl.innerHTML = '';
      if (ytEl) ytEl.innerHTML = '';
      if (webEl) webEl.innerHTML = '';
      pendingQueryRequest = { question: effectiveQuestion, attachments: attList, options };
      showStylePickerOnPage({ allowCancel: false, resetExtraMethods: false });
      return;
    }

    await executeChatRequest(effectiveQuestion, attList, options);
  }

  window.MedhyxTeaching = {
    STYLE_OPTIONS,
    LANGUAGE_OPTIONS,
    ADJUSTMENT_OPTIONS,
    getSavedPreferences,
    needsOneTimeOnboarding,
    detectStyleChangeText,
    savePreferences,
    applyServerPreferenceUpdate,
    renderStylePickerInto,
    renderUnderstandingCheckInto,
  };

  window.MedhyxResponsePage = {
    open: openResponsePage,
    close: closeResponsePage,
    askAndShow,
    showStylePicker: showStylePickerOnPage,
    isOpen: () => isOpen,
  };
})();
