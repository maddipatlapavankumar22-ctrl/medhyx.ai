(function () {
  'use strict';

  const API = window.MedhyxAPI;

  function renderMonochromeDecaySvg(forecast) {
    if (!Array.isArray(forecast) || forecast.length < 2) return '';
    const w = 320;
    const h = 92;
    const padX = 18;
    const padY = 12;
    const maxDay = forecast[forecast.length - 1].day || 30;
    const pts = forecast.map((p) => {
      const x = padX + (p.day / maxDay) * (w - padX * 2);
      const y = h - padY - (p.retentionPercent / 100) * (h - padY * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const thresholdY = h - padY - 0.7 * (h - padY * 2);
    return `
      <svg viewBox="0 0 ${w} ${h}" class="w-full h-24" aria-label="Knowledge Retention Decay Curve">
        <line x1="${padX}" y1="${thresholdY.toFixed(1)}" x2="${w - padX}" y2="${thresholdY.toFixed(1)}" stroke="rgba(255,255,255,0.22)" stroke-dasharray="4 4" stroke-width="1"/>
        <polyline fill="none" stroke="#FFFFFF" stroke-width="2" points="${pts.join(' ')}" />
        ${forecast
          .map((p) => {
            const x = padX + (p.day / maxDay) * (w - padX * 2);
            const y = h - padY - (p.retentionPercent / 100) * (h - padY * 2);
            return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.8" fill="#FFFFFF" />`;
          })
          .join('')}
      </svg>
    `;
  }

  // DIMENSION 02: MY LEARNING (Subjects + Study Session Logger)
  async function renderMyLearning(container) {
    if (!API.getProfile()) {
      container.innerHTML = window.MedhyxDashboard.renderAuthRequiredNotice('My Learning');
      return;
    }
    const [subData, sessData] = await Promise.all([
      API.request('/api/subjects'),
      API.request('/api/study-sessions'),
    ]);
    const subjects = subData.subjects || [];
    const sessions = sessData.sessions || [];

    container.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div class="lg:col-span-5 flex flex-col gap-5">
          <form id="medhyx-subject-form" class="medhyx-mono-card flex flex-col gap-3">
            <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">ADD SUBJECT</span>
            <input id="sub-name" type="text" required placeholder="Subject Name (e.g. Data Structures)" class="rounded-md px-3 py-2 text-sm">
            <div class="grid grid-cols-2 gap-2">
              <input id="sub-code" type="text" placeholder="Code (e.g. CS201)" class="rounded-md px-3 py-2 text-sm">
              <select id="sub-difficulty" class="rounded-md px-3 py-2 text-sm">
                <option value="beginner">Beginner</option>
                <option value="intermediate" selected>Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
            </div>
            <button type="submit" class="medhyx-btn-primary">Save Subject</button>
          </form>

          <div class="medhyx-mono-card flex flex-col gap-2.5">
            <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">ENROLLED SUBJECTS (${subjects.length})</span>
            ${
              subjects.length === 0
                ? '<p class="font-body text-sm text-[#777777]">No subjects added yet.</p>'
                : subjects
                    .map(
                      (s) => `
                  <div class="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-white/5 border border-white/10">
                    <div>
                      <div class="font-headline text-sm font-semibold text-white">${API.escapeHtml(s.name)} ${s.code ? `<span class="text-[#777777] font-label text-xs">(${API.escapeHtml(s.code)})</span>` : ''}</div>
                      <div class="font-label text-label-sm uppercase text-[#777777]">${API.escapeHtml(s.difficulty)}</div>
                    </div>
                    <button type="button" data-del-subject="${s.id}" class="text-[#777777] hover:text-white" aria-label="Delete subject">
                      <span class="material-symbols-outlined text-base">delete</span>
                    </button>
                  </div>`,
                    )
                    .join('')
            }
          </div>
        </div>

        <div class="lg:col-span-7 flex flex-col gap-5">
          <form id="medhyx-session-form" class="medhyx-mono-card flex flex-col gap-3">
            <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">LOG STUDY SESSION (UPDATES STREAK &amp; RETENTION)</span>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input id="sess-subject" type="text" required placeholder="Subject" value="${API.escapeHtml(subjects[0]?.name || 'General')}" class="rounded-md px-3 py-2 text-sm">
              <input id="sess-topic" type="text" required placeholder="Topic studied (e.g. Recursion)" class="rounded-md px-3 py-2 text-sm">
            </div>
            <div class="grid grid-cols-2 gap-3">
              <label class="flex flex-col gap-1">
                <span class="font-label text-label-sm uppercase text-[#777777]">Duration (Minutes)</span>
                <input id="sess-mins" type="number" min="5" max="480" required value="35" class="rounded-md px-3 py-2 text-sm tabular-nums">
              </label>
              <label class="flex flex-col gap-1">
                <span class="font-label text-label-sm uppercase text-[#777777]">Self-Assessed Recall (10-100%)</span>
                <input id="sess-focus" type="number" min="10" max="100" required value="82" class="rounded-md px-3 py-2 text-sm tabular-nums">
              </label>
            </div>
            <input id="sess-notes" type="text" placeholder="Optional takeaway or blocker..." class="rounded-md px-3 py-2 text-sm">
            <div id="sess-feedback" class="hidden font-label text-label-sm text-[#C7C7C7]"></div>
            <div class="flex justify-end">
              <button type="submit" class="medhyx-btn-primary">Log Study Session</button>
            </div>
          </form>

          <div class="medhyx-mono-card flex flex-col gap-2.5">
            <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">RECENT STUDY SESSIONS (${sessions.length})</span>
            ${
              sessions.length === 0
                ? '<p class="font-body text-sm text-[#777777]">No study sessions logged yet. Record a session above to begin tracking.</p>'
                : sessions
                    .slice(0, 10)
                    .map(
                      (s) => `
                  <div class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg bg-white/5 border border-white/10">
                    <div>
                      <div class="font-headline text-sm font-semibold text-white">${API.escapeHtml(s.topic)}</div>
                      <div class="font-label text-label-sm text-[#777777]">${API.escapeHtml(s.subjectName)} • ${API.escapeHtml(s.sessionDate)}</div>
                    </div>
                    <div class="font-label text-label-sm text-[#C7C7C7] tabular-nums">${s.durationMinutes} min • Recall ${s.focusScore}%</div>
                  </div>`,
                    )
                    .join('')
            }
          </div>
        </div>
      </div>
    `;

    container.querySelector('#medhyx-subject-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await API.request('/api/subjects', {
        method: 'POST',
        body: {
          name: container.querySelector('#sub-name')?.value || '',
          code: container.querySelector('#sub-code')?.value || '',
          difficulty: container.querySelector('#sub-difficulty')?.value || 'intermediate',
        },
      });
      renderMyLearning(container);
    });

    container.querySelectorAll('[data-del-subject]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-del-subject');
        await API.request(`/api/subjects/${id}`, { method: 'DELETE' });
        renderMyLearning(container);
      });
    });

    container.querySelector('#medhyx-session-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fb = container.querySelector('#sess-feedback');
      if (fb) {
        fb.classList.remove('hidden');
        fb.textContent = 'Recording study session & recalculating retention curve...';
      }
      await API.request('/api/study-sessions', {
        method: 'POST',
        body: {
          subjectName: container.querySelector('#sess-subject')?.value || 'General',
          topic: container.querySelector('#sess-topic')?.value || '',
          durationMinutes: parseInt(container.querySelector('#sess-mins')?.value || '30', 10),
          focusScore: parseInt(container.querySelector('#sess-focus')?.value || '80', 10),
          notes: container.querySelector('#sess-notes')?.value || '',
        },
      });
      renderMyLearning(container);
    });
  }

  // DIMENSION 03: KNOWLEDGE RETENTION ENGINE R(t) = R0 * e^(-t/S)
  async function renderRetention(container) {
    if (!API.getProfile()) {
      container.innerHTML = window.MedhyxDashboard.renderAuthRequiredNotice('Knowledge Retention');
      return;
    }
    const data = await API.request('/api/retention');
    const records = data.records || [];

    container.innerHTML = `
      <div class="flex flex-col gap-5">
        <div class="medhyx-mono-card flex flex-wrap items-center justify-between gap-4">
          <div>
            <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">EBBINGHAUS MATHEMATICAL MODEL</span>
            <h3 class="font-display text-2xl font-bold text-white mt-1">${API.escapeHtml(data.formula || 'R(t) = R₀ × e^(-t/S)')}</h3>
            <p class="font-body text-xs text-[#C7C7C7] mt-1 max-w-2xl">${API.escapeHtml(data.disclaimer || '')}</p>
          </div>
          <div class="text-right">
            <span class="font-label text-label-sm uppercase text-[#777777]">AVG LIVE RETENTION</span>
            <div class="font-display text-3xl font-bold text-white tabular-nums">${data.averageRetention !== null ? `${data.averageRetention}%` : '—'}</div>
          </div>
        </div>

        ${
          records.length === 0
            ? `<div class="medhyx-mono-card text-center py-10 flex flex-col items-center gap-3">
                <p class="font-body text-sm text-[#C7C7C7]">No retention curves tracked yet. Log a study session in My Learning or take an Adaptive Quiz to initialize real retention estimates.</p>
                <button type="button" id="btn-ret-goto-learning" class="medhyx-btn-primary">Log First Study Session</button>
              </div>`
            : `<div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                ${records
                  .map(
                    (r) => `
                  <div class="medhyx-mono-card flex flex-col gap-3">
                    <div class="flex items-start justify-between gap-2">
                      <div>
                        <span class="font-label text-label-sm uppercase text-[#777777]">${API.escapeHtml(r.subjectName)}</span>
                        <h4 class="font-headline text-base font-semibold text-white">${API.escapeHtml(r.topic)}</h4>
                      </div>
                      <span class="font-display text-xl font-bold text-white tabular-nums">${r.evaluation.currentRetention}%</span>
                    </div>
                    <div class="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                      <div class="h-full bg-white rounded-full" style="width:${r.evaluation.currentRetention}%"></div>
                    </div>
                    <div class="grid grid-cols-3 gap-2 font-label text-[10px] uppercase text-[#C7C7C7] tabular-nums">
                      <div>R₀: ${r.evaluation.initialRetention}%</div>
                      <div>S: ${r.evaluation.stabilityDays}d</div>
                      <div>Reviews: ${r.reviewCount}</div>
                    </div>
                    ${renderMonochromeDecaySvg(r.evaluation.forecast)}
                    <div class="flex items-center justify-between gap-2 pt-2 border-t border-white/10">
                      <span class="font-label text-label-sm text-[#777777]">${API.escapeHtml(r.evaluation.statusLabel)}</span>
                      <button type="button" data-review-ret="${r.id}" class="medhyx-btn-ghost py-1.5 px-3">Mark Reviewed</button>
                    </div>
                  </div>`,
                  )
                  .join('')}
              </div>`
        }
      </div>
    `;

    container.querySelector('#btn-ret-goto-learning')?.addEventListener('click', () => {
      window.MedhyxDashboard.openModule(1);
    });
    container.querySelectorAll('[data-review-ret]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-review-ret');
        await API.request(`/api/retention/${id}/review`, {
          method: 'POST',
          body: { scorePercent: 88, durationMinutes: 20 },
        });
        renderRetention(container);
      });
    });
  }

  // DIMENSION 04: PERSONALIZED LEARNING PREDICTION ENGINE
  async function renderPredictions(container) {
    if (!API.getProfile()) {
      container.innerHTML = window.MedhyxDashboard.renderAuthRequiredNotice('Learning Prediction');
      return;
    }
    const pred = await API.request('/api/predictions');

    container.innerHTML = `
      <div class="flex flex-col gap-5">
        <div class="medhyx-mono-card flex flex-col gap-2">
          <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">PREDICTIVE INTELLIGENCE ENGINE</span>
          <p class="font-body text-xs text-[#C7C7C7]">${API.escapeHtml(pred.methodologyNote)}</p>
        </div>

        ${
          !pred.hasSufficientData
            ? `<div class="medhyx-mono-card border-white/30 flex flex-col gap-3">
                <h3 class="font-display text-lg font-bold uppercase text-white">Insufficient Data For Prediction</h3>
                <p class="font-body text-sm text-[#E5E5E5]">${API.escapeHtml(pred.insufficientDataMessage)}</p>
                <div class="flex flex-wrap gap-2 pt-1">
                  <button type="button" id="btn-pred-quiz" class="medhyx-btn-primary">Take Adaptive Quiz</button>
                  <button type="button" id="btn-pred-session" class="medhyx-btn-ghost">Log Study Session</button>
                </div>
              </div>`
            : `<div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div class="medhyx-mono-card">
                  <span class="font-label text-label-sm uppercase text-[#777777]">EXAM READINESS</span>
                  <div class="font-display text-3xl font-bold text-white mt-1 tabular-nums">${pred.overallReadinessPercent}%</div>
                </div>
                <div class="medhyx-mono-card">
                  <span class="font-label text-label-sm uppercase text-[#777777]">PREDICTED QUIZ</span>
                  <div class="font-display text-3xl font-bold text-white mt-1 tabular-nums">${pred.predictedQuizScorePercent}%</div>
                </div>
                <div class="medhyx-mono-card">
                  <span class="font-label text-label-sm uppercase text-[#777777]">14D CONSISTENCY</span>
                  <div class="font-display text-3xl font-bold text-white mt-1 tabular-nums">${pred.consistencyScorePercent}%</div>
                </div>
                <div class="medhyx-mono-card">
                  <span class="font-label text-label-sm uppercase text-[#777777]">RECOMMENDED DAILY</span>
                  <div class="font-display text-3xl font-bold text-white mt-1 tabular-nums">${pred.recommendedDailyMinutes}m</div>
                </div>
              </div>

              <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div class="medhyx-mono-card flex flex-col gap-3">
                  <span class="font-label text-label-sm uppercase tracking-widest text-white">PRIORITY KNOWLEDGE GAPS</span>
                  ${
                    pred.weakTopics.length === 0
                      ? '<p class="font-body text-sm text-[#777777]">No critical weak topics detected right now.</p>'
                      : pred.weakTopics
                          .map(
                            (w) => `
                        <div class="p-3 rounded-lg bg-white/5 border border-white/15">
                          <div class="flex justify-between font-headline text-sm font-semibold text-white">
                            <span>${API.escapeHtml(w.topic)}</span>
                            <span class="tabular-nums">${w.currentRetention}%</span>
                          </div>
                          <p class="font-body text-xs text-[#C7C7C7] mt-1">${API.escapeHtml(w.reason)}</p>
                        </div>`,
                          )
                          .join('')
                  }
                </div>
                <div class="medhyx-mono-card flex flex-col gap-3">
                  <span class="font-label text-label-sm uppercase tracking-widest text-white">ACTIONABLE AI RECOMMENDATIONS</span>
                  ${(pred.recommendations || [])
                    .map(
                      (rec) => `
                    <div class="p-3 rounded-lg bg-white/5 border border-white/15">
                      <div class="font-headline text-sm font-semibold text-white">${API.escapeHtml(rec.title)}</div>
                      <p class="font-body text-xs text-[#C7C7C7] mt-1">${API.escapeHtml(rec.summary)}</p>
                      <div class="font-label text-[10px] text-[#777777] mt-1">Basis: ${API.escapeHtml(rec.basis)}</div>
                    </div>`,
                    )
                    .join('')}
                </div>
              </div>`
        }
      </div>
    `;

    container.querySelector('#btn-pred-quiz')?.addEventListener('click', () => window.MedhyxDashboard.openModule(4));
    container.querySelector('#btn-pred-session')?.addEventListener('click', () => window.MedhyxDashboard.openModule(1));
  }

  // DIMENSION 06: SMART REVISION PLANNER
  async function renderRevisionPlanner(container) {
    if (!API.getProfile()) {
      container.innerHTML = window.MedhyxDashboard.renderAuthRequiredNotice('Smart Revision Planner');
      return;
    }
    const data = await API.request('/api/revision');
    const items = data.schedule || [];

    container.innerHTML = `
      <div class="flex flex-col gap-5">
        <form id="medhyx-rev-form" class="medhyx-mono-card grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <label class="sm:col-span-4 flex flex-col gap-1">
            <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Topic</span>
            <input id="rev-topic" type="text" required placeholder="e.g. Dynamic Programming" class="rounded-md px-3 py-2 text-sm">
          </label>
          <label class="sm:col-span-3 flex flex-col gap-1">
            <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Subject</span>
            <input id="rev-subject" type="text" value="General" class="rounded-md px-3 py-2 text-sm">
          </label>
          <label class="sm:col-span-3 flex flex-col gap-1">
            <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Target Date</span>
            <input id="rev-date" type="date" required value="${new Date(Date.now() + 86400000).toISOString().slice(0, 10)}" class="rounded-md px-3 py-2 text-sm">
          </label>
          <div class="sm:col-span-2">
            <button type="submit" class="medhyx-btn-primary w-full py-2.5">Schedule</button>
          </div>
        </form>

        <div class="medhyx-mono-card flex flex-col gap-3">
          <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">SPACED REPETITION QUEUE (${items.length})</span>
          ${
            items.length === 0
              ? '<p class="font-body text-sm text-[#777777]">No revisions scheduled yet. Logging a session, completing a quiz, or scheduling above populates your queue.</p>'
              : items
                  .map(
                    (it) => `
                <div class="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg bg-white/5 border border-white/15">
                  <div>
                    <div class="font-headline text-sm font-semibold text-white">${API.escapeHtml(it.topic)}</div>
                    <div class="font-label text-label-sm text-[#777777]">${API.escapeHtml(it.subjectName)} • Due ${new Date(it.scheduledFor).toLocaleDateString()} • Priority: ${API.escapeHtml(it.priority.toUpperCase())}</div>
                  </div>
                  <div class="flex items-center gap-2">
                    ${
                      it.status === 'completed'
                        ? '<span class="px-3 py-1 rounded-full border border-white/30 font-label text-label-sm text-white">COMPLETED</span>'
                        : `<button type="button" data-complete-rev="${it.id}" class="medhyx-btn-primary py-1.5 px-3">Mark Revised</button>`
                    }
                  </div>
                </div>`,
                  )
                  .join('')
          }
        </div>
      </div>
    `;

    container.querySelector('#medhyx-rev-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await API.request('/api/revision', {
        method: 'POST',
        body: {
          topic: container.querySelector('#rev-topic')?.value || '',
          subjectName: container.querySelector('#rev-subject')?.value || 'General',
          scheduledFor: new Date((container.querySelector('#rev-date')?.value || '') + 'T09:00:00Z').toISOString(),
          priority: 'medium',
        },
      });
      renderRevisionPlanner(container);
    });

    container.querySelectorAll('[data-complete-rev]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-complete-rev');
        await API.request(`/api/revision/${id}`, {
          method: 'PUT',
          body: { status: 'completed', scorePercent: 90 },
        });
        renderRevisionPlanner(container);
      });
    });
  }

  // DIMENSION 07: FLASHCARDS
  async function renderFlashcards(container) {
    if (!API.getProfile()) {
      container.innerHTML = window.MedhyxDashboard.renderAuthRequiredNotice('Flashcards');
      return;
    }
    const data = await API.request('/api/flashcards');
    const cards = data.flashcards || [];

    container.innerHTML = `
      <div class="flex flex-col gap-5">
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <form id="medhyx-fc-ai-form" class="medhyx-mono-card flex flex-col gap-3">
            <span class="font-label text-label-sm uppercase tracking-widest text-white">AI FLASHCARD GENERATOR</span>
            <input id="fc-ai-subject" type="text" required placeholder="Subject (e.g. Physics)" class="rounded-md px-3 py-2 text-sm">
            <input id="fc-ai-topic" type="text" required placeholder="Topic (e.g. Thermodynamics)" class="rounded-md px-3 py-2 text-sm">
            <button type="submit" id="btn-fc-ai-gen" class="medhyx-btn-primary">Generate 4 AI Cards</button>
          </form>

          <form id="medhyx-fc-manual-form" class="medhyx-mono-card flex flex-col gap-3">
            <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">CREATE CUSTOM FLASHCARD</span>
            <input id="fc-topic" type="text" required placeholder="Topic" class="rounded-md px-3 py-2 text-sm">
            <input id="fc-front" type="text" required placeholder="Question / Prompt (Front)" class="rounded-md px-3 py-2 text-sm">
            <input id="fc-back" type="text" required placeholder="Answer (Back)" class="rounded-md px-3 py-2 text-sm">
            <button type="submit" class="medhyx-btn-ghost">Add Card</button>
          </form>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          ${
            cards.length === 0
              ? '<div class="medhyx-mono-card md:col-span-2 text-center py-8 text-sm text-[#777777]">No flashcards yet. Generate a deck with AI or add one manually.</div>'
              : cards
                  .map(
                    (c) => `
                <article class="medhyx-mono-card flex flex-col gap-3">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-label text-label-sm uppercase text-[#777777]">${API.escapeHtml(c.topic)}</span>
                    <button type="button" data-del-fc="${c.id}" class="text-[#777777] hover:text-white" aria-label="Delete flashcard">
                      <span class="material-symbols-outlined text-base">delete</span>
                    </button>
                  </div>
                  <div class="font-headline text-sm font-semibold text-white">${API.escapeHtml(c.front)}</div>
                  <details class="rounded-md bg-white/5 border border-white/10 p-2.5">
                    <summary class="cursor-pointer font-label text-label-sm uppercase text-[#C7C7C7]">Reveal Answer</summary>
                    <p class="font-body text-sm text-[#E5E5E5] mt-2">${API.escapeHtml(c.back)}</p>
                  </details>
                  <div class="flex items-center justify-between gap-2 pt-1">
                    <span class="font-label text-[10px] uppercase text-[#777777]">Confidence: ${c.confidence}/5</span>
                    <div class="flex gap-1">
                      ${[1, 2, 3, 4, 5]
                        .map(
                          (lvl) =>
                            `<button type="button" data-rate-fc="${c.id}" data-conf="${lvl}" class="w-6 h-6 rounded-full border ${c.confidence === lvl ? 'bg-white text-black border-white' : 'border-white/25 text-white'} font-label text-[10px]">${lvl}</button>`,
                        )
                        .join('')}
                    </div>
                  </div>
                </article>`,
                  )
                  .join('')
          }
        </div>
      </div>
    `;

    container.querySelector('#medhyx-fc-ai-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = container.querySelector('#btn-fc-ai-gen');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Generating...';
      }
      await API.request('/api/flashcards/generate', {
        method: 'POST',
        body: {
          subjectName: container.querySelector('#fc-ai-subject')?.value || 'General',
          topic: container.querySelector('#fc-ai-topic')?.value || '',
          count: 4,
        },
      });
      renderFlashcards(container);
    });

    container.querySelector('#medhyx-fc-manual-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await API.request('/api/flashcards', {
        method: 'POST',
        body: {
          topic: container.querySelector('#fc-topic')?.value || '',
          front: container.querySelector('#fc-front')?.value || '',
          back: container.querySelector('#fc-back')?.value || '',
        },
      });
      renderFlashcards(container);
    });

    container.querySelectorAll('[data-rate-fc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await API.request(`/api/flashcards/${btn.getAttribute('data-rate-fc')}`, {
          method: 'PUT',
          body: { confidence: parseInt(btn.getAttribute('data-conf') || '3', 10) },
        });
        renderFlashcards(container);
      });
    });

    container.querySelectorAll('[data-del-fc]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await API.request(`/api/flashcards/${btn.getAttribute('data-del-fc')}`, { method: 'DELETE' });
        renderFlashcards(container);
      });
    });
  }

  // DIMENSION 08: SMART NOTES & AI SUMMARIES
  async function renderNotes(container) {
    if (!API.getProfile()) {
      container.innerHTML = window.MedhyxDashboard.renderAuthRequiredNotice('Smart Notes');
      return;
    }
    const data = await API.request('/api/notes');
    const notes = data.notes || [];

    container.innerHTML = `
      <div class="flex flex-col gap-5">
        <form id="medhyx-note-form" class="medhyx-mono-card flex flex-col gap-3">
          <span class="font-label text-label-sm uppercase tracking-widest text-white">CREATE SMART STUDY NOTE</span>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input id="note-title" type="text" required placeholder="Note Title" class="rounded-md px-3 py-2 text-sm">
            <input id="note-subject" type="text" placeholder="Subject (e.g. Algorithms)" value="General" class="rounded-md px-3 py-2 text-sm">
          </div>
          <textarea id="note-content" rows="4" required placeholder="Write lecture notes, derivations, or study passages..." class="rounded-md px-3 py-2 text-sm"></textarea>
          <div class="flex justify-end">
            <button type="submit" class="medhyx-btn-primary">Save Note</button>
          </div>
        </form>

        <div class="flex flex-col gap-3">
          ${
            notes.length === 0
              ? '<div class="medhyx-mono-card text-center py-8 text-sm text-[#777777]">No notes saved yet.</div>'
              : notes
                  .map(
                    (n) => `
                <article class="medhyx-mono-card flex flex-col gap-2.5">
                  <div class="flex items-start justify-between gap-2">
                    <div>
                      <span class="font-label text-label-sm uppercase text-[#777777]">${API.escapeHtml(n.subjectName)}</span>
                      <h4 class="font-headline text-base font-semibold text-white">${API.escapeHtml(n.title)}</h4>
                    </div>
                    <div class="flex items-center gap-2">
                      <button type="button" data-sum-note="${n.id}" class="medhyx-btn-ghost py-1 px-3">AI Summarize</button>
                      <button type="button" data-del-note="${n.id}" class="text-[#777777] hover:text-white" aria-label="Delete note">
                        <span class="material-symbols-outlined text-base">delete</span>
                      </button>
                    </div>
                  </div>
                  <p class="font-body text-sm text-[#E5E5E5] whitespace-pre-wrap">${API.escapeHtml(n.content)}</p>
                  ${
                    n.aiSummary
                      ? `<div class="p-3 rounded-lg bg-white/5 border border-white/20">
                          <span class="font-label text-[10px] uppercase tracking-widest text-[#C7C7C7]">AI SUMMARY</span>
                          <p class="font-body text-xs text-white mt-1">${API.escapeHtml(n.aiSummary)}</p>
                        </div>`
                      : ''
                  }
                </article>`,
                  )
                  .join('')
          }
        </div>
      </div>
    `;

    container.querySelector('#medhyx-note-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await API.request('/api/notes', {
        method: 'POST',
        body: {
          title: container.querySelector('#note-title')?.value || '',
          subjectName: container.querySelector('#note-subject')?.value || 'General',
          content: container.querySelector('#note-content')?.value || '',
        },
      });
      renderNotes(container);
    });

    container.querySelectorAll('[data-sum-note]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.getAttribute('data-sum-note'));
        const note = notes.find((x) => x.id === id);
        if (!note) return;
        btn.disabled = true;
        btn.textContent = 'Summarizing...';
        await API.request('/api/ai/summarize', {
          method: 'POST',
          body: { title: note.title, content: note.content, noteId: note.id },
        });
        renderNotes(container);
      });
    });

    container.querySelectorAll('[data-del-note]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await API.request(`/api/notes/${btn.getAttribute('data-del-note')}`, { method: 'DELETE' });
        renderNotes(container);
      });
    });
  }

  // DIMENSION 09: PERFORMANCE ANALYTICS (Weekly Report + Subject Mastery Bars)
  async function renderAnalytics(container) {
    if (!API.getProfile()) {
      container.innerHTML = window.MedhyxDashboard.renderAuthRequiredNotice('Performance Analytics');
      return;
    }
    const data = await API.request('/api/student/progress');
    const weekly = data.weeklyReport || [];
    const progress = data.progress || [];
    const maxMins = Math.max(30, ...weekly.map((d) => d.minutes));

    container.innerHTML = `
      <div class="flex flex-col gap-5">
        <div class="medhyx-mono-card flex flex-col gap-4">
          <div class="flex items-center justify-between">
            <span class="font-label text-label-sm uppercase tracking-widest text-white">7-DAY STUDY ACTIVITY (MINUTES)</span>
            <span class="font-label text-label-sm text-[#777777] tabular-nums">TOTAL: ${weekly.reduce((s, d) => s + d.minutes, 0)} MIN</span>
          </div>
          <div class="grid grid-cols-7 gap-2 items-end h-36 pt-4">
            ${weekly
              .map((d) => {
                const pct = Math.max(4, Math.round((d.minutes / maxMins) * 100));
                return `
                  <div class="flex flex-col items-center gap-1.5 h-full justify-end">
                    <span class="font-label text-[10px] text-[#C7C7C7] tabular-nums">${d.minutes}m</span>
                    <div class="w-full max-w-[34px] rounded-t-sm bg-white/85" style="height:${pct}%"></div>
                    <span class="font-label text-[10px] text-[#777777]">${d.date.slice(5)}</span>
                  </div>`;
              })
              .join('')}
          </div>
        </div>

        <div class="medhyx-mono-card flex flex-col gap-3">
          <span class="font-label text-label-sm uppercase tracking-widest text-white">TOPIC MASTERY BREAKDOWN</span>
          ${
            progress.length === 0
              ? '<p class="font-body text-sm text-[#777777]">No mastery analytics recorded yet. Log study sessions or complete quizzes to populate subject analytics.</p>'
              : progress
                  .map(
                    (p) => `
                <div class="flex flex-col gap-1.5 py-2 border-b border-white/10 last:border-b-0">
                  <div class="flex justify-between font-body text-sm">
                    <span class="text-white font-medium">${API.escapeHtml(p.topic)} <span class="text-[#777777] text-xs">(${API.escapeHtml(p.subjectName)})</span></span>
                    <span class="font-label text-xs text-white tabular-nums">${Math.round(p.masteryPercent)}% • ${p.totalMinutes}m</span>
                  </div>
                  <div class="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div class="h-full bg-white rounded-full" style="width:${Math.min(100, Math.round(p.masteryPercent))}%"></div>
                  </div>
                </div>`,
                  )
                  .join('')
          }
        </div>
      </div>
    `;
  }

  window.MedhyxLearning = {
    renderMyLearning,
    renderRetention,
    renderPredictions,
    renderRevisionPlanner,
    renderFlashcards,
    renderNotes,
    renderAnalytics,
  };
})();
