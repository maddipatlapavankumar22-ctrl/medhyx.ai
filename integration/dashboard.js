(function () {
  'use strict';

  const API = window.MedhyxAPI;
  const ScrollLock = window.MedhyxScrollLock;

  let modalEl = null;
  let isOpen = false;
  let currentModuleIdx = 0;

  const MODULE_META = [
    { num: '01', name: 'HOME DASHBOARD' },
    { num: '02', name: 'MY LEARNING' },
    { num: '03', name: 'KNOWLEDGE RETENTION' },
    { num: '04', name: 'LEARNING PREDICTION' },
    { num: '05', name: 'ADAPTIVE QUIZZES' },
    { num: '06', name: 'SMART REVISION PLANNER' },
    { num: '07', name: 'FLASHCARDS' },
    { num: '08', name: 'SMART NOTES' },
    { num: '09', name: 'PERFORMANCE ANALYTICS' },
    { num: '10', name: 'SETTINGS' },
    { num: '11', name: 'ACCOUNT DETAILS' },
  ];

  function renderAuthRequiredNotice(featureName) {
    return `
      <div class="medhyx-mono-card flex flex-col items-center text-center gap-4 py-12 max-w-lg mx-auto">
        <span class="material-symbols-outlined text-4xl text-white" aria-hidden="true">lock</span>
        <div>
          <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">PERSONALIZED WORKSPACE</span>
          <h3 class="font-display text-xl font-bold uppercase text-white mt-1">${API.escapeHtml(featureName)}</h3>
        </div>
        <p class="font-body text-sm text-[#C7C7C7]">Sign in or create your MEDHYX AI student account in Scene 2 to track real progress, compute retention curves, and save quizzes to PostgreSQL.</p>
        <button type="button" id="btn-jump-to-auth-scene" class="medhyx-btn-primary">Go to Sign In / Register</button>
      </div>
    `;
  }

  function ensureModalDom() {
    if (modalEl) return modalEl;

    modalEl = document.createElement('div');
    modalEl.id = 'medhyx-module-modal';
    modalEl.setAttribute('role', 'dialog');
    modalEl.setAttribute('aria-modal', 'true');
    modalEl.setAttribute('aria-label', 'MEDHYX Dimension Workspace');
    modalEl.innerHTML = `
      <div class="medhyx-module-shell">
        <header class="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-white/15 bg-black/80">
          <div>
            <span id="mod-modal-num" class="font-label text-label-sm uppercase tracking-widest text-[#777777]">DIMENSION 01</span>
            <h2 id="mod-modal-title" class="font-display text-lg sm:text-xl font-bold uppercase tracking-widest text-white">HOME DASHBOARD</h2>
          </div>
          <button type="button" id="btn-close-mod-modal" class="medhyx-response-close" aria-label="Close workspace">
            <span class="material-symbols-outlined text-lg" aria-hidden="true">close</span>
          </button>
        </header>
        <div id="mod-modal-tabs" class="flex items-center gap-1.5 overflow-x-auto px-6 py-2.5 border-b border-white/10 bg-[#080808]"></div>
        <div id="mod-modal-body" class="medhyx-module-body"></div>
      </div>
    `;

    document.body.appendChild(modalEl);

    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl) closeModule();
    });
    modalEl.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    modalEl.querySelector('#btn-close-mod-modal')?.addEventListener('click', closeModule);

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen) {
        e.preventDefault();
        closeModule();
      }
    });

    return modalEl;
  }

  function renderTabs() {
    const tabsEl = modalEl.querySelector('#mod-modal-tabs');
    if (!tabsEl) return;
    tabsEl.innerHTML = MODULE_META.map(
      (m, idx) => `
      <button type="button" data-tab-idx="${idx}" class="px-3 py-1.5 rounded-full font-label text-[10px] uppercase tracking-wider whitespace-nowrap transition ${
        idx === currentModuleIdx
          ? 'bg-white text-black font-bold'
          : 'bg-white/5 text-[#C7C7C7] border border-white/15 hover:border-white/40'
      }">${m.num}. ${m.name}</button>
    `,
    ).join('');
    tabsEl.querySelectorAll('[data-tab-idx]').forEach((btn) => {
      btn.addEventListener('click', () => openModule(Number(btn.getAttribute('data-tab-idx'))));
    });
  }

  // DIMENSION 01: HOME DASHBOARD
  async function renderHomeDashboard(container) {
    if (!API.getProfile()) {
      container.innerHTML = renderAuthRequiredNotice('Home Dashboard');
      return;
    }
    const dash = await API.request('/api/student/dashboard');
    const m = dash.metrics;
    const p = dash.profile;

    container.innerHTML = `
      <div class="flex flex-col gap-5">
        <div class="medhyx-mono-card flex flex-wrap items-center justify-between gap-4">
          <div>
            <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">STUDENT WORKSPACE</span>
            <h3 class="font-display text-2xl font-bold text-white mt-0.5">${API.escapeHtml(p?.fullName || 'MEDHYX Learner')}</h3>
            <p class="font-body text-xs text-[#C7C7C7]">${API.escapeHtml([p?.course, p?.college, p?.yearOfStudy].filter(Boolean).join(' • ') || p?.email || '')}</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" data-quick-mod="1" class="medhyx-btn-primary">Log Study Session</button>
            <button type="button" data-quick-mod="4" class="medhyx-btn-ghost">Take Quiz</button>
          </div>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div class="medhyx-mono-card">
            <span class="font-label text-label-sm uppercase text-[#777777]">STUDY TIME</span>
            <div class="font-display text-2xl font-bold text-white mt-1 tabular-nums">${m.totalStudyMinutes}m</div>
          </div>
          <div class="medhyx-mono-card">
            <span class="font-label text-label-sm uppercase text-[#777777]">AVG RETENTION</span>
            <div class="font-display text-2xl font-bold text-white mt-1 tabular-nums">${m.averageRetentionPercent !== null ? `${m.averageRetentionPercent}%` : '—'}</div>
          </div>
          <div class="medhyx-mono-card">
            <span class="font-label text-label-sm uppercase text-[#777777]">QUIZ ACCURACY</span>
            <div class="font-display text-2xl font-bold text-white mt-1 tabular-nums">${m.averageQuizScore !== null ? `${m.averageQuizScore}%` : '—'}</div>
          </div>
          <div class="medhyx-mono-card">
            <span class="font-label text-label-sm uppercase text-[#777777]">STREAK</span>
            <div class="font-display text-2xl font-bold text-white mt-1 tabular-nums">${m.studyStreak} Days</div>
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div class="medhyx-mono-card flex flex-col gap-3">
            <span class="font-label text-label-sm uppercase tracking-widest text-white">UPCOMING REVISIONS (${m.pendingRevisionsCount})</span>
            ${
              (dash.upcomingRevisions || []).length === 0
                ? '<p class="font-body text-sm text-[#777777]">No pending revisions right now.</p>'
                : dash.upcomingRevisions
                    .map(
                      (r) => `
                  <div class="flex items-center justify-between p-2.5 rounded-lg bg-white/5 border border-white/10">
                    <span class="font-headline text-sm text-white">${API.escapeHtml(r.topic)}</span>
                    <span class="font-label text-label-sm text-[#C7C7C7]">${new Date(r.scheduledFor).toLocaleDateString()}</span>
                  </div>`,
                    )
                    .join('')
            }
          </div>

          <div class="medhyx-mono-card flex flex-col gap-3">
            <span class="font-label text-label-sm uppercase tracking-widest text-white">NOTIFICATIONS</span>
            ${
              (dash.notifications || []).length === 0
                ? '<p class="font-body text-sm text-[#777777]">All caught up.</p>'
                : dash.notifications
                    .slice(0, 5)
                    .map(
                      (n) => `
                  <div class="p-2.5 rounded-lg bg-white/5 border border-white/10">
                    <div class="font-headline text-xs font-semibold text-white">${API.escapeHtml(n.title)}</div>
                    <p class="font-body text-xs text-[#C7C7C7] mt-0.5">${API.escapeHtml(n.message)}</p>
                  </div>`,
                    )
                    .join('')
            }
          </div>
        </div>
      </div>
    `;

    container.querySelectorAll('[data-quick-mod]').forEach((btn) => {
      btn.addEventListener('click', () => openModule(Number(btn.getAttribute('data-quick-mod'))));
    });
  }

  // DIMENSION 10: SETTINGS
  async function renderSettings(container) {
    const profile = API.getProfile();
    if (!profile) {
      container.innerHTML = renderAuthRequiredNotice('Settings');
      return;
    }
    const s = profile.settings || {};
    container.innerHTML = `
      <form id="medhyx-settings-form" class="medhyx-mono-card max-w-xl flex flex-col gap-4">
        <span class="font-label text-label-sm uppercase tracking-widest text-white">LEARNING &amp; INTERFACE PREFERENCES</span>
        <label class="flex flex-col gap-1">
          <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Daily Study Target (Minutes)</span>
          <input id="set-daily-mins" type="number" min="10" max="480" value="${s.dailyTargetMinutes || 45}" class="rounded-md px-3 py-2 text-sm tabular-nums">
        </label>
        <label class="flex flex-col gap-1">
          <span class="font-label text-label-sm uppercase text-[#C7C7C7]">AI Explanation Depth</span>
          <select id="set-ai-depth" class="rounded-md px-3 py-2 text-sm">
            <option value="concise" ${s.aiDepth === 'concise' ? 'selected' : ''}>Concise</option>
            <option value="balanced" ${!s.aiDepth || s.aiDepth === 'balanced' ? 'selected' : ''}>Balanced</option>
            <option value="deep" ${s.aiDepth === 'deep' ? 'selected' : ''}>Deep Academic Rigor</option>
          </select>
        </label>
        <label class="inline-flex items-center gap-2.5 cursor-pointer">
          <input id="set-reminders" type="checkbox" ${s.emailReminders !== false ? 'checked' : ''} class="accent-white">
          <span class="font-body text-sm text-[#E5E5E5]">Enable spaced-repetition revision reminders</span>
        </label>
        <div id="set-feedback" class="hidden font-label text-label-sm text-[#C7C7C7]"></div>
        <div class="flex justify-end">
          <button type="submit" class="medhyx-btn-primary">Save Preferences</button>
        </div>
      </form>
    `;

    container.querySelector('#medhyx-settings-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = await API.request('/api/auth/profile', {
        method: 'PUT',
        body: {
          settings: {
            dailyTargetMinutes: parseInt(container.querySelector('#set-daily-mins')?.value || '45', 10),
            aiDepth: container.querySelector('#set-ai-depth')?.value || 'balanced',
            emailReminders: Boolean(container.querySelector('#set-reminders')?.checked),
          },
        },
      });
      API.setProfile(data.profile);
      const fb = container.querySelector('#set-feedback');
      if (fb) {
        fb.classList.remove('hidden');
        fb.textContent = 'Preferences saved to your profile.';
      }
    });
  }

  // DIMENSION 11: ACCOUNT DETAILS
  async function renderAccountDetails(container) {
    const profile = API.getProfile();
    if (!profile) {
      container.innerHTML = renderAuthRequiredNotice('Account Details');
      return;
    }
    container.innerHTML = `
      <form id="medhyx-account-form" class="medhyx-mono-card max-w-2xl flex flex-col gap-4">
        <div class="flex items-center justify-between border-b border-white/15 pb-3">
          <div>
            <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">STUDENT IDENTITY</span>
            <h3 class="font-display text-lg font-bold text-white">${API.escapeHtml(profile.email)}</h3>
          </div>
          <button type="button" id="btn-acc-signout" class="medhyx-btn-ghost">Sign Out</button>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label class="flex flex-col gap-1">
            <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Full Name</span>
            <input id="acc-name" type="text" required value="${API.escapeHtml(profile.fullName)}" class="rounded-md px-3 py-2 text-sm">
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-label text-label-sm uppercase text-[#C7C7C7]">College / University</span>
            <input id="acc-college" type="text" value="${API.escapeHtml(profile.college || '')}" class="rounded-md px-3 py-2 text-sm">
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Course / Degree</span>
            <input id="acc-course" type="text" value="${API.escapeHtml(profile.course || '')}" class="rounded-md px-3 py-2 text-sm">
          </label>
          <label class="flex flex-col gap-1">
            <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Year of Study</span>
            <input id="acc-year" type="text" value="${API.escapeHtml(profile.yearOfStudy || '')}" class="rounded-md px-3 py-2 text-sm">
          </label>
        </div>
        <label class="flex flex-col gap-1">
          <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Academic Interests (comma-separated)</span>
          <input id="acc-interests" type="text" value="${API.escapeHtml((profile.interests || []).join(', '))}" class="rounded-md px-3 py-2 text-sm">
        </label>
        <div id="acc-feedback" class="hidden font-label text-label-sm text-[#C7C7C7]"></div>
        <div class="flex justify-end">
          <button type="submit" class="medhyx-btn-primary">Update Profile</button>
        </div>
      </form>
    `;

    container.querySelector('#btn-acc-signout')?.addEventListener('click', async () => {
      await window.MedhyxAuth?.signOut();
      closeModule();
    });

    container.querySelector('#medhyx-account-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const interests = (container.querySelector('#acc-interests')?.value || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const data = await API.request('/api/auth/profile', {
        method: 'PUT',
        body: {
          fullName: container.querySelector('#acc-name')?.value || profile.fullName,
          college: container.querySelector('#acc-college')?.value || '',
          course: container.querySelector('#acc-course')?.value || '',
          yearOfStudy: container.querySelector('#acc-year')?.value || '',
          interests,
        },
      });
      API.setProfile(data.profile);
      const fb = container.querySelector('#acc-feedback');
      if (fb) {
        fb.classList.remove('hidden');
        fb.textContent = 'Profile updated in PostgreSQL.';
      }
    });
  }

  async function openModule(idx) {
    const safeIdx = Math.max(0, Math.min(10, Number(idx) || 0));
    currentModuleIdx = safeIdx;
    const el = ensureModalDom();
    if (!isOpen) {
      isOpen = true;
      ScrollLock.lock();
      el.classList.add('is-open');
    }

    const meta = MODULE_META[safeIdx];
    const numEl = el.querySelector('#mod-modal-num');
    const titleEl = el.querySelector('#mod-modal-title');
    const bodyEl = el.querySelector('#mod-modal-body');
    if (numEl) numEl.textContent = `DIMENSION ${meta.num} / 11`;
    if (titleEl) titleEl.textContent = meta.name;
    renderTabs();

    if (bodyEl) {
      bodyEl.scrollTop = 0;
      bodyEl.innerHTML = `<div class="medhyx-loading-bar w-full my-6"></div>`;
      try {
        switch (safeIdx) {
          case 0:
            await renderHomeDashboard(bodyEl);
            break;
          case 1:
            await window.MedhyxLearning.renderMyLearning(bodyEl);
            break;
          case 2:
            await window.MedhyxLearning.renderRetention(bodyEl);
            break;
          case 3:
            await window.MedhyxLearning.renderPredictions(bodyEl);
            break;
          case 4:
            await window.MedhyxQuiz.render(bodyEl);
            break;
          case 5:
            await window.MedhyxLearning.renderRevisionPlanner(bodyEl);
            break;
          case 6:
            await window.MedhyxLearning.renderFlashcards(bodyEl);
            break;
          case 7:
            await window.MedhyxLearning.renderNotes(bodyEl);
            break;
          case 8:
            await window.MedhyxLearning.renderAnalytics(bodyEl);
            break;
          case 9:
            await renderSettings(bodyEl);
            break;
          case 10:
            await renderAccountDetails(bodyEl);
            break;
        }
        // Wire Jump-to-Auth button if rendered
        bodyEl.querySelector('#btn-jump-to-auth-scene')?.addEventListener('click', () => {
          closeModule();
          const core = window.__MEDHYX_CORE__;
          const lenis = core && typeof core.getLenis === 'function' ? core.getLenis() : null;
          const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
          const targetY = 0.22 * maxScroll;
          if (lenis && typeof lenis.scrollTo === 'function') {
            lenis.scrollTo(targetY, { duration: 1.0 });
          } else {
            window.scrollTo({ top: targetY, behavior: 'smooth' });
          }
        });
      } catch (err) {
        bodyEl.innerHTML = `<div class="medhyx-mono-card text-sm text-[#E5E5E5]">${API.escapeHtml(err.message || 'Unable to load dimension data.')}</div>`;
      }
    }
  }

  function closeModule() {
    if (!isOpen || !modalEl) return;
    isOpen = false;
    modalEl.classList.remove('is-open');
    ScrollLock.unlock();
  }

  function enhanceScene4WithWorkspaceTrigger() {
    const activeDesc = document.getElementById('active-card-desc');
    if (activeDesc && !document.getElementById('btn-open-active-module')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'btn-open-active-module';
      btn.className = 'medhyx-btn-primary';
      btn.textContent = 'Open Workspace';
      btn.addEventListener('click', () => {
        const idxText = document.getElementById('active-card-index')?.textContent || '01';
        const match = idxText.match(/(\d+)/);
        const idx = match ? Math.max(0, parseInt(match[1], 10) - 1) : 0;
        openModule(idx);
      });
      activeDesc.parentElement?.appendChild(btn);
    }

    // Allow clicking an already-selected Dimension button (or double-clicking any Dimension) to open its full-stack workspace
    const navList = document.getElementById('module-nav-list');
    let lastSelectedIdx = 0;
    navList?.addEventListener('click', (e) => {
      const btn = e.target.closest('.module-nav-btn');
      if (!btn) return;
      const idx = Number(btn.dataset.moduleIndex || '0');
      if (idx === lastSelectedIdx) {
        openModule(idx);
      }
      lastSelectedIdx = idx;
    });
    navList?.addEventListener('dblclick', (e) => {
      const btn = e.target.closest('.module-nav-btn');
      if (!btn) return;
      openModule(Number(btn.dataset.moduleIndex || '0'));
    });
  }

  window.MedhyxDashboard = {
    openModule,
    closeModule,
    renderAuthRequiredNotice,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', enhanceScene4WithWorkspaceTrigger);
  } else {
    enhanceScene4WithWorkspaceTrigger();
  }
})();
