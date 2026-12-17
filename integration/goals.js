(function () {
  'use strict';

  const API = window.MedhyxAPI;
  let activeRoadmapDbId = null;
  let activeGoalRecord = null;
  let savedPlansList = [];
  let activeInProgressAssignment = null;
  let lastLevelEvaluation = null;
  let isBehindScheduleFlag = false;
  let currentDayNum = 1;
  let selectedQuickCategory = 'GATE';
  let pendingSwitchPayload = null;

  // Assignment modal state
  let currentAssignment = null;
  let currentQuestionIdx = 0;
  let assignmentReviewState = null;

  function escHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function normKey(s) {
    return String(s || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  }

  let isModalScrollLocked = false;
  function lockBodyScroll(lock) {
    if (lock === isModalScrollLocked) return;
    isModalScrollLocked = lock;
    if (window.MedhyxScrollLock) {
      if (lock) window.MedhyxScrollLock.lock();
      else window.MedhyxScrollLock.unlock();
      return;
    }
    document.documentElement.classList.toggle('medhyx-overlay-open', lock);
    document.body.classList.toggle('medhyx-overlay-open', lock);
  }

  /* ==========================================================================
     1. MONOCHROME ROADMAP VISUAL PRESERVATION
     ========================================================================== */
  function enforceRoadmapMonochrome() {
    const svg = document.getElementById('roadmap-svg-path');
    if (svg) {
      const stops = svg.querySelectorAll('#cosmicPathGrad stop');
      if (stops.length >= 3) {
        stops[0].setAttribute('stop-color', 'rgba(255, 255, 255, 0.78)');
        stops[1].setAttribute('stop-color', 'rgba(199, 199, 199, 0.55)');
        stops[2].setAttribute('stop-color', 'rgba(255, 255, 255, 0.90)');
      }
      const paths = svg.querySelectorAll('path');
      if (paths.length >= 1) {
        paths[0].setAttribute('stroke', 'rgba(255, 255, 255, 0.14)');
      }
    }

    const nodesList = document.getElementById('roadmap-nodes-list');
    if (nodesList) {
      const orbs = nodesList.querySelectorAll('.roadmap-node-orb');
      orbs.forEach((orb) => {
        const iconText = (orb.querySelector('.material-symbols-outlined')?.textContent || '').trim();
        let state = 'locked';
        if (iconText === 'check') state = 'completed';
        else if (iconText === 'rocket_launch') state = 'current';
        orb.setAttribute('data-state', state);
      });
    }

    const portal = document.getElementById('final-portal-orb');
    if (portal) {
      portal.style.boxShadow =
        '0 0 42px rgba(255, 255, 255, 0.28), 0 0 80px rgba(255, 255, 255, 0.12)';
    }
  }

  function observeRoadmapForMonochrome() {
    enforceRoadmapMonochrome();
    const targets = [
      document.getElementById('roadmap-svg-path'),
      document.getElementById('roadmap-nodes-list'),
      document.getElementById('final-portal-orb'),
    ].filter(Boolean);

    const observer = new MutationObserver(() => {
      enforceRoadmapMonochrome();
    });
    targets.forEach((el) => {
      observer.observe(el, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style'],
      });
    });
  }

  /* ==========================================================================
     2. EXTEND #roadmap-goal-form WITH DYNAMIC GOAL OPTIONS & STATUS BANNERS
     ========================================================================== */
  const QUICK_GOALS = [
    { label: 'GATE', goal: 'GATE', placeholder: 'e.g. GATE ECE, GATE CSE' },
    { label: 'JEE', goal: 'JEE', placeholder: 'e.g. JEE Main & Advanced' },
    { label: 'NEET', goal: 'NEET', placeholder: 'e.g. NEET UG Biology/Physics/Chem' },
    { label: 'CAT', goal: 'CAT', placeholder: 'e.g. CAT Quantitative & VARC' },
    { label: 'UPSC', goal: 'UPSC', placeholder: 'e.g. UPSC CSE Prelims + Mains' },
    { label: 'Campus Placements', goal: 'Campus Placements', placeholder: 'e.g. SDE DSA + Core CS' },
    { label: 'Semester Exams', goal: 'Semester Exams', placeholder: 'e.g. B.Tech Sem 4 Signals & DBMS' },
    { label: 'Learning a Skill', goal: 'Python', placeholder: 'e.g. Python, Web Development, AI' },
    { label: 'Other', goal: '', placeholder: 'Type any custom goal...' },
  ];

  function enhanceGoalFormUI() {
    const form = document.getElementById('roadmap-goal-form');
    if (!form || document.getElementById('planner-quick-picks')) return;

    const goalInput = document.getElementById('roadmap-goal-input');
    const daysInput = document.getElementById('roadmap-days-input');
    const targetInput = document.getElementById('roadmap-target-input');
    if (goalInput) {
      goalInput.placeholder = 'e.g. GATE, JEE, Python, Web Development, or any custom goal';
    }
    if (targetInput) {
      const labelSpan = targetInput.closest('label')?.querySelector('span');
      if (labelSpan) labelSpan.textContent = 'Variant / Focus';
      targetInput.placeholder = 'e.g. GATE ECE, Python for data analysis';
    }

    // Quick-pick bar before grid
    const quickBar = document.createElement('div');
    quickBar.id = 'planner-quick-picks';
    quickBar.className = 'flex flex-col gap-2';
    quickBar.innerHTML = `
      <span class="font-label text-label-sm uppercase tracking-widest text-on-surface-variant">Quick-Pick Goal or Choose Other</span>
      <div class="medhyx-planner-chips" id="planner-chips-row">
        ${QUICK_GOALS.map(
          (q) =>
            `<button type="button" class="medhyx-planner-chip" data-category="${escHtml(q.label)}" data-goal="${escHtml(q.goal)}" data-placeholder="${escHtml(q.placeholder)}">${escHtml(q.label)}</button>`,
        ).join('')}
      </div>
    `;

    // Optional fields row (Exam Date, Study Hours/Day, Knowledge Level)
    const extraRow = document.createElement('div');
    extraRow.id = 'planner-extra-inputs';
    extraRow.className = 'grid grid-cols-1 md:grid-cols-12 gap-3 items-end pt-1 border-t border-white/10';
    extraRow.innerHTML = `
      <label class="md:col-span-4 flex flex-col gap-1.5">
        <span class="font-label text-label-sm uppercase tracking-widest text-on-surface-variant">Or Exam / Target Date (Optional)</span>
        <input id="planner-exam-date-input" type="date" class="w-full rounded-sm px-3 py-2 text-body-md focus:outline-none">
      </label>
      <label class="md:col-span-4 flex flex-col gap-1.5">
        <span class="font-label text-label-sm uppercase tracking-widest text-on-surface-variant">Study Hours / Day (Optional)</span>
        <input id="planner-hours-input" type="number" min="0.5" max="16" step="0.5" value="3" placeholder="3" class="w-full rounded-sm px-3 py-2 text-body-md tabular-nums focus:outline-none">
      </label>
      <label class="md:col-span-4 flex flex-col gap-1.5">
        <span class="font-label text-label-sm uppercase tracking-widest text-on-surface-variant">Knowledge Level (Optional)</span>
        <select id="planner-knowledge-select" class="w-full rounded-sm px-3 py-2 text-body-md focus:outline-none">
          <option value="beginner">Beginner (Foundations First)</option>
          <option value="intermediate" selected>Intermediate (Standard Pace)</option>
          <option value="advanced">Advanced (Accelerated Depth)</option>
        </select>
      </label>
    `;

    // Inline Goal Switch Confirmation + Form Error Box
    const noticeBox = document.createElement('div');
    noticeBox.id = 'planner-form-feedback';
    noticeBox.className = 'hidden';

    const gridEl = form.querySelector('.grid');
    if (gridEl) {
      const goalCol = goalInput?.closest('label');
      const submitCol = form.querySelector('button[type="submit"]')?.parentElement;
      if (goalCol) {
        goalCol.classList.remove('md:col-span-5');
        goalCol.classList.add('md:col-span-4');
      }
      if (submitCol) {
        submitCol.classList.remove('md:col-span-2');
        submitCol.classList.add('md:col-span-3');
      }
      form.insertBefore(quickBar, gridEl);
      gridEl.after(extraRow);
      extraRow.after(noticeBox);
    } else {
      form.appendChild(quickBar);
      form.appendChild(extraRow);
      form.appendChild(noticeBox);
    }

    // Wire quick-pick chips
    const chipsRow = document.getElementById('planner-chips-row');
    chipsRow?.addEventListener('click', (e) => {
      const btn = e.target.closest('.medhyx-planner-chip');
      if (!btn) return;
      chipsRow.querySelectorAll('.medhyx-planner-chip').forEach((c) => c.classList.remove('is-active'));
      btn.classList.add('is-active');

      const cat = btn.dataset.category || 'Other';
      const defaultGoal = btn.dataset.goal || '';
      const placeholder = btn.dataset.placeholder || 'Enter your goal';
      selectedQuickCategory = cat;

      if (goalInput) {
        if (cat === 'Other') {
          goalInput.value = '';
          goalInput.placeholder = 'Type any custom goal (e.g. AWS Architect, Spanish B2)';
          goalInput.focus();
        } else if (cat === 'Learning a Skill') {
          if (!goalInput.value || QUICK_GOALS.some((q) => q.goal === goalInput.value)) {
            goalInput.value = 'Python';
          }
          goalInput.placeholder = placeholder;
          goalInput.focus();
        } else {
          goalInput.value = defaultGoal;
          goalInput.placeholder = placeholder;
        }
      }
      if (targetInput) {
        targetInput.placeholder = placeholder;
        targetInput.value = '';
        delete targetInput.dataset.userEdited;
      }
    });

    targetInput?.addEventListener('input', () => {
      targetInput.dataset.userEdited = '1';
    });

    // Auto-calculate days when Exam Date changes
    const examDateInput = document.getElementById('planner-exam-date-input');
    if (examDateInput) {
      const minDate = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
      examDateInput.min = minDate;
      examDateInput.addEventListener('change', () => {
        if (!examDateInput.value || !daysInput) return;
        const todayStr = new Date().toISOString().slice(0, 10);
        const ms =
          new Date(examDateInput.value + 'T00:00:00Z').getTime() -
          new Date(todayStr + 'T00:00:00Z').getTime();
        const calcDays = Math.ceil(ms / 86400000);
        if (calcDays >= 3) {
          daysInput.value = String(Math.min(365, calcDays));
        }
      });
    }

    // Status Banners Container right above #roadmap-container
    const roadmapContainer = document.getElementById('roadmap-container');
    if (roadmapContainer && !document.getElementById('planner-status-banners')) {
      const banners = document.createElement('div');
      banners.id = 'planner-status-banners';
      banners.className = 'flex flex-col gap-3';
      roadmapContainer.parentNode.insertBefore(banners, roadmapContainer);
    }
  }

  function showFormFeedback(html, isWarn) {
    const box = document.getElementById('planner-form-feedback');
    if (!box) return;
    if (!html) {
      box.className = 'hidden';
      box.innerHTML = '';
      return;
    }
    box.className = `medhyx-planner-banner ${isWarn ? 'is-warn' : ''}`;
    box.innerHTML = html;
  }

  function renderPlannerStatusBanners() {
    const container = document.getElementById('planner-status-banners');
    if (!container) return;

    const parts = [];

    // 1. Saved plans switcher if user switched goals earlier
    if (savedPlansList.length > 0) {
      parts.push(`
        <div class="medhyx-planner-banner flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-col gap-0.5">
            <span class="font-label text-label-sm uppercase tracking-widest text-on-surface">Saved Goal Plans (${savedPlansList.length})</span>
            <span class="text-xs text-on-surface-variant">Previous plans are preserved when you switch goals. Click any plan to resume it:</span>
          </div>
          <div class="flex flex-wrap gap-2">
            ${savedPlansList
              .slice(0, 5)
              .map(
                (p) =>
                  `<button type="button" class="medhyx-planner-chip" data-restore-goal-id="${p.id}">${escHtml(p.title)} (Lvl ${Math.min((p.currentLevelIdx || 0) + 1, p.totalLevels || 1)}/${p.totalLevels || 1})</button>`,
              )
              .join('')}
          </div>
        </div>
      `);
    }

    if (!activeGoalRecord) {
      if (!API.getProfile()) {
        parts.push(`
          <div class="medhyx-planner-banner">
            <strong>Sign in to use the Dynamic Goal Planner:</strong> Your researched syllabus, 10-question-per-topic assignments, adaptive replanning, and saved plans persist securely to your account.
          </div>
        `);
      }
      container.innerHTML = parts.join('');
      wireBannerActions(container);
      return;
    }

    const pData = activeGoalRecord.plannerData;
    const levels = activeGoalRecord.milestones || [];
    const curLvl = levels[activeGoalRecord.currentLevelIdx] || levels[0];

    // 2. Search verification status banner (never hide unverified status!)
    if (pData) {
      const citationsHtml =
        pData.searchCitations && pData.searchCitations.length > 0
          ? `<div class="flex flex-wrap gap-2 mt-1.5">${pData.searchCitations
              .slice(0, 4)
              .map(
                (c) =>
                  `<a href="${escHtml(c.url)}" target="_blank" rel="noopener noreferrer" class="text-xs underline text-white/80 hover:text-white">${escHtml(c.title || c.url)}</a>`,
              )
              .join('')}</div>`
          : '';

      parts.push(`
        <div class="medhyx-planner-banner ${pData.searchVerified ? '' : 'is-warn'}">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-label text-label-sm uppercase tracking-widest">
              ${pData.searchVerified ? 'Web-Researched Syllabus & Weightage' : 'Unverified Syllabus Notice'}
            </span>
            <span class="text-xs text-white/70">Day ${currentDayNum} of ${activeGoalRecord.targetDays} · Pass Mark: ${pData.passMarkPercent || 70}%</span>
          </div>
          <p class="text-xs text-white/85 mt-1">${escHtml(pData.searchNotice)}</p>
          ${citationsHtml}
        </div>
      `);
    }

    // 3. Day 1 / Current Day Guidance
    if (curLvl && Array.isArray(curLvl.dailySchedule) && curLvl.dailySchedule.length > 0) {
      const dayEntry =
        curLvl.dailySchedule.find((d) => d.day === currentDayNum) || curLvl.dailySchedule[0];
      if (dayEntry) {
        parts.push(`
          <div class="medhyx-planner-banner">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="font-label text-label-sm uppercase tracking-widest">Today's Focus — Day ${dayEntry.day} (Level ${escHtml(curLvl.num)})</span>
              <span class="text-xs text-white/70">${escHtml(curLvl.estTime)}</span>
            </div>
            <p class="text-sm text-white mt-1">${dayEntry.tasks.map(escHtml).join(' · ')}</p>
          </div>
        `);
      }
    }

    // 4. Behind schedule compression trigger
    if (isBehindScheduleFlag && curLvl) {
      parts.push(`
        <div class="medhyx-planner-banner is-warn flex flex-wrap items-center justify-between gap-3">
          <div>
            <span class="font-label text-label-sm uppercase tracking-widest">Behind Schedule (Day ${currentDayNum})</span>
            <p class="text-xs text-white/85 mt-0.5">Level ${escHtml(curLvl.num)} started on Day ${curLvl.dayStart}. Compress remaining uncompleted levels into Days ${currentDayNum}–${activeGoalRecord.targetDays} without resetting completed levels.</p>
          </div>
          <button type="button" id="btn-compress-plan" class="medhyx-btn-ghost">Compress Remaining Plan</button>
        </div>
      `);
    }

    // 5. Adaptive replanning log messages
    if (pData?.replanLogs && pData.replanLogs.length > 0) {
      const recentLogs = pData.replanLogs.slice(-4).reverse();
      parts.push(`
        <div class="medhyx-planner-banner is-warn">
          <span class="font-label text-label-sm uppercase tracking-widest">Adaptive Replanning Updates</span>
          <ul class="mt-1.5 space-y-1 text-xs text-white/90 list-disc pl-4">
            ${recentLogs.map((l) => `<li>${escHtml(l.message)}</li>`).join('')}
          </ul>
        </div>
      `);
    }

    // 6. Final Readiness Report Banner if completed
    if (pData?.finalReadinessReport) {
      const rep = pData.finalReadinessReport;
      parts.push(`
        <div class="medhyx-planner-banner flex flex-wrap items-center justify-between gap-3">
          <div>
            <span class="font-label text-label-sm uppercase tracking-widest">Final Readiness Report · ${escHtml(rep.readinessVerdict)}</span>
            <p class="text-xs text-white/90 mt-1">${escHtml(rep.summaryText)}</p>
          </div>
          <button type="button" id="btn-view-final-report" class="medhyx-btn-primary">View Full Report</button>
        </div>
      `);
    }

    container.innerHTML = parts.join('');
    wireBannerActions(container);
  }

  function wireBannerActions(container) {
    container.querySelectorAll('[data-restore-goal-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const goalId = Number(btn.getAttribute('data-restore-goal-id'));
        if (!goalId) return;
        btn.disabled = true;
        try {
          await API.request(`/api/planner/restore/${goalId}`, { method: 'POST' });
          await hydrateRoadmapFromDb();
        } catch (err) {
          showFormFeedback(escHtml(err?.message || 'Could not restore saved goal.'), true);
        }
      });
    });

    const compressBtn = document.getElementById('btn-compress-plan');
    compressBtn?.addEventListener('click', async () => {
      if (!activeRoadmapDbId) return;
      compressBtn.disabled = true;
      compressBtn.textContent = 'Compressing...';
      try {
        const res = await API.request(`/api/planner/${activeRoadmapDbId}/compress`, {
          method: 'POST',
        });
        showFormFeedback(escHtml(res.summary || 'Schedule compressed.'), false);
        await hydrateRoadmapFromDb();
      } catch (err) {
        showFormFeedback(escHtml(err?.message || 'Compression failed.'), true);
      }
    });

    const viewReportBtn = document.getElementById('btn-view-final-report');
    viewReportBtn?.addEventListener('click', () => {
      if (activeGoalRecord?.plannerData?.finalReadinessReport) {
        openFinalReadinessReportModal(activeGoalRecord.plannerData.finalReadinessReport);
      }
    });
  }

  /* ==========================================================================
     3. HYDRATE FROM DB & APPLY TO WINDOW.__MEDHYX_CORE__
     ========================================================================== */
  function applyActiveGoalToCore(goal) {
    const core = window.__MEDHYX_CORE__;
    if (!core || !core.roadmapState || !goal) return;
    activeRoadmapDbId = goal.id;
    activeGoalRecord = goal;
    core.roadmapState.goal = goal.title;
    core.roadmapState.days = goal.targetDays || 30;
    core.roadmapState.target = goal.learningTarget || '';
    core.roadmapState.levels = goal.milestones || [];
    core.roadmapState.currentIdx = goal.currentLevelIdx ?? 0;

    const gInput = document.getElementById('roadmap-goal-input');
    const dInput = document.getElementById('roadmap-days-input');
    const tInput = document.getElementById('roadmap-target-input');
    const pData = goal.plannerData;
    if (gInput && pData?.goalName) gInput.value = pData.goalName;
    else if (gInput) gInput.value = goal.title;
    if (dInput) dInput.value = String(goal.targetDays || 30);
    if (tInput && pData?.variant !== undefined) tInput.value = pData.variant;
    if (pData?.studyHoursPerDay) {
      const hEl = document.getElementById('planner-hours-input');
      if (hEl) hEl.value = String(pData.studyHoursPerDay);
    }
    if (pData?.knowledgeLevel) {
      const kEl = document.getElementById('planner-knowledge-select');
      if (kEl) kEl.value = pData.knowledgeLevel;
    }

    core.renderRoadmap();
    enforceRoadmapMonochrome();
    renderPlannerStatusBanners();
  }

  async function hydrateRoadmapFromDb() {
    if (!API.getProfile()) {
      renderPlannerStatusBanners();
      return;
    }
    try {
      const data = await API.request('/api/planner/active');
      savedPlansList = data.savedPlans || [];
      activeInProgressAssignment = data.activeAssignment || null;
      lastLevelEvaluation = data.lastEvaluation || null;
      isBehindScheduleFlag = Boolean(data.isBehindSchedule);
      currentDayNum = data.currentDayNumber || 1;

      if (data.activeGoal && Array.isArray(data.activeGoal.milestones) && data.activeGoal.milestones.length > 0) {
        applyActiveGoalToCore(data.activeGoal);
      } else {
        activeRoadmapDbId = null;
        activeGoalRecord = null;
        const core = window.__MEDHYX_CORE__;
        if (core?.roadmapState) {
          core.roadmapState.currentIdx = 0;
          core.renderRoadmap();
          enforceRoadmapMonochrome();
        }
        renderPlannerStatusBanners();
      }
    } catch (err) {
      console.warn('Could not hydrate goal planner:', err?.message);
    }
  }

  /* ==========================================================================
     4. ENHANCE LEVEL DETAIL MODAL (#roadmap-level-modal)
     ========================================================================== */
  function enrichLevelModal() {
    const modal = document.getElementById('roadmap-level-modal');
    const core = window.__MEDHYX_CORE__;
    if (!modal || !core?.roadmapState || modal.classList.contains('hidden')) return;

    const idx = core.roadmapState.selectedIdx ?? 0;
    const levels = core.roadmapState.levels || [];
    const lvl = levels[idx];
    if (!lvl) return;

    const currentIdx = core.roadmapState.currentIdx ?? 0;
    const isCompleted = idx < currentIdx;
    const isCurrent = idx === currentIdx;
    const isLocked = idx > currentIdx;

    let detailPanel = document.getElementById('planner-level-detail-panel');
    if (!detailPanel) {
      detailPanel = document.createElement('div');
      detailPanel.id = 'planner-level-detail-panel';
      detailPanel.className = 'flex flex-col gap-3 pt-2 border-t border-white/15';
      const timeRow = document.getElementById('modal-level-time')?.parentElement;
      if (timeRow) timeRow.after(detailPanel);
    }

    const pData = activeGoalRecord?.plannerData;
    const perTopicScores = pData?.perTopicScores || {};
    const topics = Array.isArray(lvl.topics) ? lvl.topics : [];
    const revSlots = Array.isArray(lvl.revisionSlots) ? lvl.revisionSlots : [];
    const daily = Array.isArray(lvl.dailySchedule) ? lvl.dailySchedule : [];

    const topicsHtml =
      topics.length > 0
        ? `
      <div>
        <span class="font-label text-label-sm uppercase tracking-widest text-muted">
          ${lvl.isFinalLevel ? `All Covered Topics (${topics.length})` : `Level Topics (${topics.length} × 10 Questions = ${topics.length * 10} Qs)`}
        </span>
        <div class="flex flex-col gap-1.5 mt-1.5">
          ${topics
            .map((t) => {
              const sc = perTopicScores[normKey(t.topicName)];
              const badge = sc
                ? `<span class="text-xs px-2 py-0.5 rounded-full border border-white/25 ${sc.isWeak ? 'bg-white/15 text-white' : 'bg-white/5 text-white/80'}">${sc.scorePercent}% (${sc.correctCount}/${sc.totalCount})</span>`
                : `<span class="text-xs text-white/60">Wt ${t.importanceWeightage}/10 · ~${t.estimatedHours}h</span>`;
              return `<div class="flex items-center justify-between gap-2 px-3 py-1.5 rounded bg-white/5 border border-white/10 text-xs">
                <span class="text-white">${escHtml(t.topicName)}</span>
                ${badge}
              </div>`;
            })
            .join('')}
        </div>
      </div>`
        : '';

    const revHtml =
      revSlots.length > 0
        ? `
      <div>
        <span class="font-label text-label-sm uppercase tracking-widest text-muted">Adaptive Revision Slots</span>
        <div class="flex flex-col gap-1 mt-1.5">
          ${revSlots
            .map(
              (r) =>
                `<div class="px-3 py-1.5 rounded bg-white/10 border border-white/25 text-xs text-white">Day ${r.dayNumber}: Revise <strong>${escHtml(r.topicName)}</strong> — ${escHtml(r.reason)}</div>`,
            )
            .join('')}
        </div>
      </div>`
        : '';

    const dailyHtml =
      daily.length > 0
        ? `
      <div>
        <span class="font-label text-label-sm uppercase tracking-widest text-muted">Day-by-Day Plan</span>
        <div class="max-h-36 overflow-y-auto flex flex-col gap-1 mt-1.5 pr-1">
          ${daily
            .map(
              (d) =>
                `<div class="px-2.5 py-1.5 rounded bg-black/50 border border-white/10 text-xs text-white/85">
                  <strong>Day ${d.day}:</strong> ${d.tasks.map(escHtml).join(' | ')}
                </div>`,
            )
            .join('')}
        </div>
      </div>`
        : '';

    detailPanel.innerHTML = `${topicsHtml}${revHtml}${dailyHtml}`;

    // Configure action button cleanly
    const startBtn = document.getElementById('btn-start-learning');
    if (startBtn) {
      if (!API.getProfile() || !activeRoadmapDbId) {
        startBtn.textContent = API.getProfile()
          ? 'Generate a Dynamic Roadmap Above First'
          : 'Sign In to Start Level Assignment';
        startBtn.disabled = false;
        return;
      }

      if (isLocked) {
        startBtn.textContent = 'Locked — Pass Previous Level First';
        startBtn.disabled = true;
      } else if (isCurrent) {
        const hasPaused =
          activeInProgressAssignment && activeInProgressAssignment.levelIdx === idx;
        const hasFailedLast =
          !hasPaused &&
          lastLevelEvaluation &&
          !lastLevelEvaluation.ready &&
          !lvl.isFinalLevel;

        if (hasPaused) {
          startBtn.textContent = `Resume Assignment (${activeInProgressAssignment.attemptedCount}/${activeInProgressAssignment.totalQuestions} Answered)`;
        } else if (hasFailedLast) {
          const failedCount = (lastLevelEvaluation.failedTopics || []).length;
          startBtn.textContent = `Retake ${failedCount} Failed Topic${failedCount > 1 ? 's' : ''} (${failedCount * 10} Fresh Qs)`;
        } else if (lvl.isFinalLevel) {
          startBtn.textContent = `Start Final Level Assignment (${topics.length} Topics)`;
        } else {
          startBtn.textContent = `Take Level ${lvl.num} Assignment (${topics.length * 10} Questions)`;
        }
        startBtn.disabled = false;
      } else if (isCompleted) {
        if (lvl.isFinalLevel && pData?.finalReadinessReport) {
          startBtn.textContent = 'View Final Readiness Report';
        } else {
          startBtn.textContent = `Completed (${lvl.lastScorePercent ?? 100}%) — Practice / Close`;
        }
        startBtn.disabled = false;
      }
    }
  }

  /* ==========================================================================
     5. ASSIGNMENT MODAL (#medhyx-planner-assignment-modal)
     ========================================================================== */
  function ensureAssignmentModal() {
    let modal = document.getElementById('medhyx-planner-assignment-modal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'medhyx-planner-assignment-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.innerHTML = `
      <div class="medhyx-assignment-shell">
        <div class="flex items-center justify-between gap-3 px-6 py-4 border-b border-white/15 bg-black/80">
          <div>
            <span id="assign-modal-kicker" class="font-label text-label-sm uppercase tracking-widest text-white/60">LEVEL ASSIGNMENT</span>
            <h3 id="assign-modal-title" class="font-headline text-lg font-semibold text-white">Topic Assessment</h3>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" id="btn-pause-assignment" class="medhyx-btn-ghost">Pause &amp; Save</button>
            <button type="button" id="btn-close-assignment" class="medhyx-response-close" aria-label="Close assignment">
              <span class="material-symbols-outlined text-lg">close</span>
            </button>
          </div>
        </div>
        <div id="assign-modal-body" class="medhyx-assignment-body"></div>
      </div>
    `;
    document.body.appendChild(modal);

    const closeModal = () => {
      modal.classList.remove('is-open');
      lockBodyScroll(false);
    };

    document.getElementById('btn-close-assignment').addEventListener('click', closeModal);
    document.getElementById('btn-pause-assignment').addEventListener('click', async () => {
      if (currentAssignment && activeRoadmapDbId && !assignmentReviewState) {
        try {
          await API.request(
            `/api/planner/${activeRoadmapDbId}/levels/${currentAssignment.levelIdx}/assignment/${currentAssignment.id}/progress`,
            {
              method: 'PUT',
              body: {
                answers: currentAssignment.answers || {},
                currentSitting: currentAssignment.currentSitting || 0,
              },
            },
          );
          await hydrateRoadmapFromDb();
        } catch (_) {}
      }
      closeModal();
    });

    return modal;
  }

  function renderAssignmentModalBody() {
    const body = document.getElementById('assign-modal-body');
    const kicker = document.getElementById('assign-modal-kicker');
    const title = document.getElementById('assign-modal-title');
    const pauseBtn = document.getElementById('btn-pause-assignment');
    if (!body || !currentAssignment) return;

    const levels = activeGoalRecord?.milestones || [];
    const lvl = levels[currentAssignment.levelIdx];

    if (assignmentReviewState) {
      if (pauseBtn) pauseBtn.classList.add('hidden');
      renderAssignmentResultView(body, kicker, title, lvl);
      return;
    }

    if (pauseBtn) pauseBtn.classList.remove('hidden');

    const questions = currentAssignment.questions || [];
    const answers = currentAssignment.answers || {};
    if (questions.length === 0) {
      body.innerHTML = `<p class="text-white/80">No questions available for this assignment.</p>`;
      return;
    }

    currentQuestionIdx = Math.max(0, Math.min(questions.length - 1, currentQuestionIdx));
    const q = questions[currentQuestionIdx];

    // Group questions by topic for topic-by-topic progress indicator
    const topicOrder = [];
    const byTopic = new Map();
    questions.forEach((item, idx) => {
      const k = normKey(item.topicName);
      if (!byTopic.has(k)) {
        const entry = { topicName: item.topicName, indices: [] };
        byTopic.set(k, entry);
        topicOrder.push(entry);
      }
      byTopic.get(k).indices.push(idx);
    });

    const activeTopicIdx = topicOrder.findIndex((t) => t.indices.includes(currentQuestionIdx));
    const activeTopicObj = topicOrder[Math.max(0, activeTopicIdx)];
    const posInTopic = activeTopicObj ? activeTopicObj.indices.indexOf(currentQuestionIdx) + 1 : 1;
    const totalInTopic = activeTopicObj ? activeTopicObj.indices.length : questions.length;
    const totalAnswered = questions.filter((item) => typeof answers[item.id] === 'number').length;

    if (kicker) {
      kicker.textContent = lvl?.isFinalLevel
        ? `FINAL LEVEL · ${activeGoalRecord?.title || ''}`
        : `LEVEL ${lvl?.num || ''} ASSIGNMENT · ${currentAssignment.isRetake ? 'RETAKE FAILED TOPICS' : '10 Qs PER TOPIC'}`;
    }
    if (title) {
      title.textContent = `Topic ${activeTopicIdx + 1} of ${topicOrder.length}: ${q.topicName} — Question ${posInTopic} of ${totalInTopic}`;
    }

    // Sittings bar for Final Level
    const maxSitting = Math.max(...questions.map((item) => item.sittingIndex || 0));
    const sittingsHtml =
      maxSitting > 0
        ? `<div class="flex flex-wrap items-center gap-2 mb-4">
            <span class="font-label text-label-sm uppercase tracking-widest text-white/60">Sittings:</span>
            ${Array.from({ length: maxSitting + 1 }, (_, sIdx) => {
              const sQs = questions.filter((item) => (item.sittingIndex || 0) === sIdx);
              const sDone = sQs.filter((item) => typeof answers[item.id] === 'number').length;
              const isCur = (q.sittingIndex || 0) === sIdx;
              return `<button type="button" class="medhyx-planner-chip ${isCur ? 'is-active' : ''}" data-jump-sitting="${sIdx}">Sitting ${sIdx + 1} (${sDone}/${sQs.length})</button>`;
            }).join('')}
          </div>`
        : '';

    const topicTabsHtml = `
      <div class="flex flex-wrap gap-2 mb-4">
        ${topicOrder
          .map((t, tIdx) => {
            const done = t.indices.filter((i) => typeof answers[questions[i].id] === 'number').length;
            const isCur = tIdx === activeTopicIdx;
            return `<button type="button" class="medhyx-planner-chip ${isCur ? 'is-active' : ''}" data-jump-idx="${t.indices[0]}">${escHtml(t.topicName)} (${done}/${t.indices.length})</button>`;
          })
          .join('')}
      </div>
    `;

    const chosen = answers[q.id];
    const progressPct = Math.round((totalAnswered / questions.length) * 100);

    body.innerHTML = `
      <div class="flex flex-col gap-3 mb-4">
        <div class="flex items-center justify-between text-xs text-white/75">
          <span>Overall Attempted: <strong>${totalAnswered} / ${questions.length}</strong> (${progressPct}%)</span>
          <span>Difficulty: <strong class="uppercase">${escHtml(q.difficulty)}</strong> · Pass Mark: ${currentAssignment.passMarkPercent || 70}%</span>
        </div>
        <div class="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
          <div class="h-full bg-white transition-all duration-200" style="width:${progressPct}%"></div>
        </div>
      </div>

      ${sittingsHtml}
      ${topicTabsHtml}

      <div class="medhyx-mono-card flex flex-col gap-4">
        <div class="flex items-center justify-between gap-2 text-xs text-white/60">
          <span>Topic ${activeTopicIdx + 1} of ${topicOrder.length} · Question ${posInTopic} of ${totalInTopic}</span>
          <span>#${currentQuestionIdx + 1} of ${questions.length}</span>
        </div>
        <p class="text-base sm:text-lg font-medium text-white leading-relaxed">${escHtml(q.questionText)}</p>
        <div class="flex flex-col gap-2.5">
          ${q.options
            .map(
              (opt, oIdx) => `
              <button type="button" class="medhyx-option-btn ${chosen === oIdx ? 'is-chosen' : ''}" data-select-opt="${oIdx}">
                <span class="font-mono text-xs mr-2 opacity-70">${String.fromCharCode(65 + oIdx)}.</span>${escHtml(opt)}
              </button>`,
            )
            .join('')}
        </div>
      </div>

      <div id="assign-inline-error" class="hidden medhyx-planner-banner is-warn mt-3"></div>

      <div class="flex flex-wrap items-center justify-between gap-3 mt-5">
        <div class="flex items-center gap-2">
          <button type="button" id="btn-prev-q" class="medhyx-btn-ghost" ${currentQuestionIdx === 0 ? 'disabled' : ''}>Previous</button>
          <button type="button" id="btn-next-q" class="medhyx-btn-ghost" ${currentQuestionIdx >= questions.length - 1 ? 'disabled' : ''}>Next</button>
        </div>
        <button type="button" id="btn-submit-assignment" class="medhyx-btn-primary">
          ${totalAnswered === questions.length ? 'Submit Assignment for Review' : `Attempt All (${totalAnswered}/${questions.length})`}
        </button>
      </div>
    `;

    // Wire events
    body.querySelectorAll('[data-jump-idx]').forEach((el) => {
      el.addEventListener('click', () => {
        currentQuestionIdx = Number(el.getAttribute('data-jump-idx')) || 0;
        renderAssignmentModalBody();
      });
    });

    body.querySelectorAll('[data-jump-sitting]').forEach((el) => {
      el.addEventListener('click', () => {
        const sIdx = Number(el.getAttribute('data-jump-sitting')) || 0;
        currentAssignment.currentSitting = sIdx;
        const firstIdx = questions.findIndex((item) => (item.sittingIndex || 0) === sIdx);
        if (firstIdx >= 0) currentQuestionIdx = firstIdx;
        renderAssignmentModalBody();
      });
    });

    body.querySelectorAll('[data-select-opt]').forEach((el) => {
      el.addEventListener('click', async () => {
        const optIdx = Number(el.getAttribute('data-select-opt'));
        currentAssignment.answers[q.id] = optIdx;
        currentAssignment.currentSitting = q.sittingIndex || 0;
        renderAssignmentModalBody();

        // Persist immediately in background so closing/pausing loses nothing
        try {
          await API.request(
            `/api/planner/${activeRoadmapDbId}/levels/${currentAssignment.levelIdx}/assignment/${currentAssignment.id}/progress`,
            {
              method: 'PUT',
              body: {
                answers: { [q.id]: optIdx },
                currentSitting: currentAssignment.currentSitting,
              },
            },
          );
        } catch (_) {}
      });
    });

    document.getElementById('btn-prev-q')?.addEventListener('click', () => {
      if (currentQuestionIdx > 0) {
        currentQuestionIdx--;
        renderAssignmentModalBody();
      }
    });

    document.getElementById('btn-next-q')?.addEventListener('click', () => {
      if (currentQuestionIdx < questions.length - 1) {
        currentQuestionIdx++;
        renderAssignmentModalBody();
      }
    });

    document.getElementById('btn-submit-assignment')?.addEventListener('click', async () => {
      const unansweredIdx = questions.findIndex(
        (item) => typeof currentAssignment.answers[item.id] !== 'number',
      );
      if (unansweredIdx >= 0) {
        const errBox = document.getElementById('assign-inline-error');
        if (errBox) {
          errBox.classList.remove('hidden');
          errBox.textContent = `Please answer every question in every topic before submitting (${questions.length - totalAnswered} remaining). Jumping to the next unanswered question.`;
        }
        currentQuestionIdx = unansweredIdx;
        setTimeout(() => renderAssignmentModalBody(), 900);
        return;
      }

      const submitBtn = document.getElementById('btn-submit-assignment');
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Reviewing & Grading...';
      }

      try {
        const res = await API.request(
          `/api/planner/${activeRoadmapDbId}/levels/${currentAssignment.levelIdx}/assignment/${currentAssignment.id}/submit`,
          {
            method: 'POST',
            body: { answers: currentAssignment.answers },
          },
        );
        assignmentReviewState = res;
        activeInProgressAssignment = null;
        if (res.goal) {
          applyActiveGoalToCore(res.goal);
        }
        await hydrateRoadmapFromDb();
        renderAssignmentModalBody();
      } catch (err) {
        const errBox = document.getElementById('assign-inline-error');
        if (errBox) {
          errBox.classList.remove('hidden');
          errBox.textContent = err?.message || 'Submission failed.';
        }
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Submit Assignment for Review';
        }
      }
    });
  }

  function renderAssignmentResultView(body, kicker, title, lvl) {
    const ev = assignmentReviewState.evaluation;
    const replanMsgs = assignmentReviewState.replanMessages || [];
    const finalReport = assignmentReviewState.finalReadinessReport;
    const reviewQuestions = assignmentReviewState.reviewQuestions || [];

    if (kicker) kicker.textContent = `ASSISTANT REVIEW · LEVEL ${lvl?.num || ''}`;
    if (title) {
      title.textContent = ev.ready
        ? `Ready! ${ev.overallPercent}% Overall (${ev.totalCorrect}/${ev.totalQuestions})`
        : `Not Ready Yet — ${ev.overallPercent}% Overall (${ev.passMarkPercent}% Required)`;
    }

    const replanHtml =
      replanMsgs.length > 0
        ? `<div class="medhyx-planner-banner is-warn">
            <span class="font-label text-label-sm uppercase tracking-widest">Adaptive Replanning Scheduled</span>
            <ul class="mt-1.5 space-y-1 text-xs text-white list-disc pl-4">
              ${replanMsgs.map((m) => `<li>${escHtml(m.message)}</li>`).join('')}
            </ul>
          </div>`
        : '';

    const finalHtml = finalReport ? buildFinalReportHtml(finalReport) : '';

    body.innerHTML = `
      <div class="flex flex-col gap-4">
        <div class="medhyx-mono-card">
          <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
            <span class="font-label text-label-sm uppercase tracking-widest text-white">
              Assistant Decision: ${ev.ready ? 'READY — NEXT LEVEL UNLOCKED' : 'NOT READY — REVISE & RETAKE'}
            </span>
            <span class="text-sm font-bold text-white">${ev.overallPercent}% (${ev.totalCorrect}/${ev.totalQuestions})</span>
          </div>
          <p class="text-sm text-white/85 leading-relaxed">${escHtml(ev.assistantSummary)}</p>
        </div>

        ${replanHtml}

        <div>
          <h4 class="font-label text-label-sm uppercase tracking-widest text-white/70 mb-2">Per-Topic Score Breakdown</h4>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            ${(ev.topicResults || [])
              .map(
                (tr) => `
              <div class="medhyx-mono-card py-3 px-4 flex items-center justify-between gap-2">
                <div>
                  <div class="text-sm font-medium text-white">${escHtml(tr.topicName)}</div>
                  <div class="text-xs text-white/65">
                    ${tr.correctCount}/${tr.requiredCount} correct
                    ${tr.preservedFromPrior ? '· Preserved from prior pass' : ''}
                    ${tr.isWeak ? '· Weak (<60%)' : tr.passed ? '· Passed' : '· Below pass mark'}
                  </div>
                </div>
                <span class="text-sm font-bold px-2.5 py-1 rounded-full border ${tr.passed ? 'border-white/50 bg-white/15 text-white' : 'border-white/25 bg-black text-white/80'}">${tr.scorePercent}%</span>
              </div>`,
              )
              .join('')}
          </div>
        </div>

        ${finalHtml}

        <div class="flex flex-wrap items-center justify-between gap-3 pt-2">
          ${
            !ev.ready && !lvl?.isFinalLevel
              ? `<button type="button" id="btn-retake-failed-topics" class="medhyx-btn-primary">Retake Failed Topics Only (Fresh Questions)</button>`
              : `<button type="button" id="btn-finish-review" class="medhyx-btn-primary">Back to Roadmap</button>`
          }
          <button type="button" id="btn-toggle-q-review" class="medhyx-btn-ghost">Show Question Review (${reviewQuestions.length})</button>
        </div>

        <div id="assign-q-review-list" class="hidden flex-col gap-2.5 mt-2">
          ${reviewQuestions
            .map(
              (rq, i) => `
            <div class="medhyx-mono-card py-3 px-4 text-xs">
              <div class="flex items-center justify-between text-white/60 mb-1">
                <span>Q${i + 1} · ${escHtml(rq.topicName)} (${escHtml(rq.difficulty)})</span>
                <span>${rq.selectedIndex === rq.correctIndex ? 'CORRECT' : 'INCORRECT'}</span>
              </div>
              <p class="text-sm text-white mb-1.5">${escHtml(rq.questionText)}</p>
              <p class="text-white/80">Your answer: <strong>${escHtml(rq.options[rq.selectedIndex] ?? '—')}</strong></p>
              <p class="text-white">Correct answer: <strong>${escHtml(rq.options[rq.correctIndex] ?? '—')}</strong></p>
              <p class="text-white/65 mt-1">${escHtml(rq.explanation)}</p>
            </div>`,
            )
            .join('')}
        </div>
      </div>
    `;

    document.getElementById('btn-finish-review')?.addEventListener('click', () => {
      document.getElementById('medhyx-planner-assignment-modal')?.classList.remove('is-open');
      lockBodyScroll(false);
    });

    document.getElementById('btn-retake-failed-topics')?.addEventListener('click', async () => {
      await startLevelAssignment(currentAssignment.levelIdx, true);
    });

    document.getElementById('btn-toggle-q-review')?.addEventListener('click', () => {
      const list = document.getElementById('assign-q-review-list');
      if (list) {
        list.classList.toggle('hidden');
        list.classList.toggle('flex');
      }
    });
  }

  function buildFinalReportHtml(report) {
    const weakHtml =
      report.remainingWeakTopics && report.remainingWeakTopics.length > 0
        ? `<div class="mt-3">
            <span class="font-label text-label-sm uppercase tracking-widest text-white/75">Remaining Weak Topics (&lt;60%)</span>
            <div class="flex flex-wrap gap-2 mt-1.5">
              ${report.remainingWeakTopics
                .map(
                  (w) =>
                    `<span class="medhyx-planner-chip">${escHtml(w.topicName)} · ${w.scorePercent}% (Wt ${w.importanceWeightage})</span>`,
                )
                .join('')}
            </div>
          </div>`
        : '';

    const revDaysHtml =
      report.focusedRevisionPlan && report.focusedRevisionPlan.length > 0
        ? `<div class="mt-3">
            <span class="font-label text-label-sm uppercase tracking-widest text-white/75">Focused Revision Schedule (Remaining Days)</span>
            <div class="flex flex-col gap-1.5 mt-1.5">
              ${report.focusedRevisionPlan
                .map(
                  (d) =>
                    `<div class="px-3 py-1.5 rounded bg-white/5 border border-white/15 text-xs text-white">Day ${d.day} (~${d.hours}h): ${d.topics.map(escHtml).join(', ')}</div>`,
                )
                .join('')}
            </div>
          </div>`
        : '';

    return `
      <div class="medhyx-mono-card border-white/35">
        <span class="font-label text-label-sm uppercase tracking-widest text-white">Final Level Readiness Report · ${escHtml(report.readinessVerdict)}</span>
        <p class="text-sm text-white/90 mt-1.5">${escHtml(report.summaryText)}</p>
        ${weakHtml}
        ${revDaysHtml}
      </div>
    `;
  }

  function openFinalReadinessReportModal(report) {
    const modal = ensureAssignmentModal();
    const body = document.getElementById('assign-modal-body');
    const kicker = document.getElementById('assign-modal-kicker');
    const title = document.getElementById('assign-modal-title');
    const pauseBtn = document.getElementById('btn-pause-assignment');
    if (pauseBtn) pauseBtn.classList.add('hidden');
    if (kicker) kicker.textContent = 'FINAL READINESS REPORT';
    if (title) title.textContent = `${report.overallPercent}% — ${report.readinessVerdict}`;
    if (body) {
      body.innerHTML = `
        ${buildFinalReportHtml(report)}
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-4">
          ${(report.topicBreakdown || [])
            .map(
              (tr) => `
            <div class="medhyx-mono-card py-2.5 px-3.5 flex items-center justify-between text-xs">
              <span>${escHtml(tr.topicName)}</span>
              <strong>${tr.scorePercent}% (${tr.correctCount}/${tr.requiredCount})</strong>
            </div>`,
            )
            .join('')}
        </div>
        <div class="mt-4 flex justify-end">
          <button type="button" id="btn-close-final-rep" class="medhyx-btn-primary">Close Report</button>
        </div>
      `;
      document.getElementById('btn-close-final-rep')?.addEventListener('click', () => {
        modal.classList.remove('is-open');
        lockBodyScroll(false);
      });
    }
    modal.classList.add('is-open');
    lockBodyScroll(true);
  }

  async function startLevelAssignment(levelIdx, forceRetake = false) {
    if (!API.getProfile()) {
      window.__MEDHYX_CORE__?.showAuthView?.('login');
      return;
    }
    if (!activeRoadmapDbId) return;

    const modal = ensureAssignmentModal();
    const body = document.getElementById('assign-modal-body');
    const title = document.getElementById('assign-modal-title');
    if (title) title.textContent = 'Preparing Level Assignment...';
    if (body) {
      body.innerHTML = `
        <div class="flex flex-col gap-3 py-8 text-center">
          <div class="medhyx-loading-bar"></div>
          <p class="text-sm text-white/80">Generating topic-grouped, non-repeating questions matching your goal style...</p>
        </div>
      `;
    }
    modal.classList.add('is-open');
    lockBodyScroll(true);
    document.getElementById('roadmap-level-modal')?.classList.add('hidden');

    try {
      const res = await API.request(
        `/api/planner/${activeRoadmapDbId}/levels/${levelIdx}/assignment/start`,
        {
          method: 'POST',
          body: { forceRetake },
        },
      );
      currentAssignment = res.assignment;
      assignmentReviewState = null;

      // Jump directly to first unanswered question when resuming!
      const qs = currentAssignment.questions || [];
      const ans = currentAssignment.answers || {};
      const firstMissing = qs.findIndex((q) => typeof ans[q.id] !== 'number');
      currentQuestionIdx = firstMissing >= 0 ? firstMissing : 0;

      renderAssignmentModalBody();
    } catch (err) {
      if (body) {
        body.innerHTML = `<div class="medhyx-planner-banner is-warn">${escHtml(err?.message || 'Could not start level assignment.')}</div>`;
      }
    }
  }

  /* ==========================================================================
     6. WIRE GOAL FORM SUBMISSION, SWITCH CONFIRMATION & LEVEL MODAL BUTTON
     ========================================================================== */
  async function submitGoalPlan(payload) {
    const form = document.getElementById('roadmap-goal-form');
    const submitBtn = form?.querySelector('button[type="submit"]');
    const prevText = submitBtn ? submitBtn.textContent : 'Generate My Roadmap';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Researching & Planning...';
    }
    showFormFeedback(
      '<div class="medhyx-loading-bar mb-2"></div>Researching syllabus, weightages, and prerequisites before building your levels...',
      false,
    );

    try {
      const res = await API.request('/api/planner/generate', {
        method: 'POST',
        body: payload,
      });

      if (res?.requiresSwitchConfirmation && res.existingGoal) {
        pendingSwitchPayload = payload;
        const ex = res.existingGoal;
        showFormFeedback(
          `
          <div class="flex flex-col gap-2.5">
            <div>
              <strong>Switch Goal Confirmation:</strong> You currently have an active plan for <strong>${escHtml(ex.title)}</strong> (Level ${(ex.currentLevelIdx || 0) + 1}/${ex.totalLevels || 1}).
              Switching will save your old plan so you can return to it anytime, and build a new roadmap for <strong>${escHtml(payload.variant ? `${payload.goalName} — ${payload.variant}` : payload.goalName)}</strong>.
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" id="btn-confirm-switch-goal" class="medhyx-btn-primary">Confirm &amp; Save Old Plan</button>
              <button type="button" id="btn-cancel-switch-goal" class="medhyx-btn-ghost">Keep Current Plan</button>
            </div>
          </div>
          `,
          true,
        );
        document.getElementById('btn-confirm-switch-goal')?.addEventListener('click', () => {
          if (pendingSwitchPayload) {
            submitGoalPlan({ ...pendingSwitchPayload, confirmSwitch: true });
          }
        });
        document.getElementById('btn-cancel-switch-goal')?.addEventListener('click', () => {
          pendingSwitchPayload = null;
          showFormFeedback('', false);
        });
        return;
      }

      pendingSwitchPayload = null;
      showFormFeedback('', false);
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = prevText || 'Generate My Roadmap';
      }
      if (res.goal) {
        applyActiveGoalToCore(res.goal);
        hydrateRoadmapFromDb();
      }
    } catch (err) {
      showFormFeedback(escHtml(err?.message || 'Could not generate roadmap.'), true);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = prevText || 'Generate My Roadmap';
      }
    }
  }

  function wireRoadmapPersistence() {
    const roadmapForm = document.getElementById('roadmap-goal-form');
    const levelModal = document.getElementById('roadmap-level-modal');

    // Clone & replace #btn-start-learning so frontend/index.html's naive unlock listener is removed cleanly
    const origStartBtn = document.getElementById('btn-start-learning');
    if (origStartBtn && origStartBtn.parentNode) {
      const freshStartBtn = origStartBtn.cloneNode(true);
      origStartBtn.parentNode.replaceChild(freshStartBtn, origStartBtn);
      freshStartBtn.addEventListener('click', async () => {
        const core = window.__MEDHYX_CORE__;
        const idx = core?.roadmapState?.selectedIdx ?? 0;
        const currentIdx = core?.roadmapState?.currentIdx ?? 0;
        const levels = core?.roadmapState?.levels || [];
        const lvl = levels[idx];

        if (!API.getProfile()) {
          levelModal?.classList.add('hidden');
          core?.showAuthView?.('login');
          return;
        }
        if (!activeRoadmapDbId) {
          levelModal?.classList.add('hidden');
          document.getElementById('roadmap-goal-input')?.focus();
          return;
        }
        if (idx > currentIdx) return;

        if (idx < currentIdx) {
          if (lvl?.isFinalLevel && activeGoalRecord?.plannerData?.finalReadinessReport) {
            levelModal?.classList.add('hidden');
            openFinalReadinessReportModal(activeGoalRecord.plannerData.finalReadinessReport);
          } else {
            levelModal?.classList.add('hidden');
          }
          return;
        }

        await startLevelAssignment(idx, false);
      });
    }

    // Clone & replace #btn-restart-roadmap so clicking it focuses goal form instead of silently resetting DB progress
    const origRestartBtn = document.getElementById('btn-restart-roadmap');
    if (origRestartBtn && origRestartBtn.parentNode) {
      const freshRestart = origRestartBtn.cloneNode(true);
      origRestartBtn.parentNode.replaceChild(freshRestart, origRestartBtn);
      freshRestart.textContent = 'Create / Switch Goal';
      freshRestart.addEventListener('click', () => {
        document.getElementById('scene-6')?.scrollTo({ top: 0, behavior: 'smooth' });
        setTimeout(() => document.getElementById('roadmap-goal-input')?.focus(), 350);
      });
    }

    // Watch #roadmap-level-modal opening to inject topic/schedule/score details
    if (levelModal) {
      const modalObs = new MutationObserver(() => {
        if (!levelModal.classList.contains('hidden')) {
          enrichLevelModal();
        }
      });
      modalObs.observe(levelModal, { attributes: true, attributeFilter: ['class'] });
    }

    roadmapForm?.addEventListener(
      'submit',
      async (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();

        if (!API.getProfile()) {
          showFormFeedback(
            'Please <strong>Sign In</strong> first so your researched roadmap, level scores, and adaptive replanning save to your account.',
            true,
          );
          window.__MEDHYX_CORE__?.showAuthView?.('login');
          return;
        }

        const goalName = (document.getElementById('roadmap-goal-input')?.value || '').trim();
        if (!goalName) {
          showFormFeedback('Please enter or select a goal name.', true);
          return;
        }
        const days = Math.max(
          3,
          Math.min(365, parseInt(document.getElementById('roadmap-days-input')?.value || '30', 10)),
        );
        const variant = (document.getElementById('roadmap-target-input')?.value || '').trim();
        const examDate = (document.getElementById('planner-exam-date-input')?.value || '').trim();
        const studyHoursPerDay = Math.max(
          0.5,
          Math.min(16, parseFloat(document.getElementById('planner-hours-input')?.value || '3') || 3),
        );
        const knowledgeLevel =
          document.getElementById('planner-knowledge-select')?.value || 'intermediate';

        await submitGoalPlan({
          goalCategory: selectedQuickCategory,
          goalName,
          variant,
          days,
          examDate: examDate || undefined,
          studyHoursPerDay,
          knowledgeLevel,
          confirmSwitch: false,
        });
      },
      true,
    );
  }

  /* ==========================================================================
     7. PRESERVE EXISTING 12. GOALS SLIDE OVERLAY CLOUD SYNC
     ========================================================================== */
  function wireGoalsOverlaySync() {
    const saveBtn = document.getElementById('btn-save-goals');
    saveBtn?.addEventListener('click', async () => {
      if (!API.getProfile()) return;
      try {
        const raw = window.localStorage.getItem('medhyx_learning_goals_v1');
        if (!raw) return;
        const localGoals = JSON.parse(raw);
        if (!Array.isArray(localGoals)) return;

        const existingRes = await API.request('/api/goals');
        const dbMetricGoals = (existingRes.goals || []).filter((g) => g.goalType === 'metric');

        for (const lg of localGoals) {
          const match = dbMetricGoals.find(
            (dg) => dg.title.toLowerCase() === String(lg.title || '').toLowerCase(),
          );
          if (match) {
            await API.request(`/api/goals/${match.id}`, {
              method: 'PUT',
              body: {
                currentValue: Number(lg.current) || 0,
                targetValue: Math.max(1, Number(lg.target) || 5),
                unit: String(lg.unit || 'concepts'),
              },
            });
          } else if (lg.title) {
            await API.request('/api/goals', {
              method: 'POST',
              body: {
                title: String(lg.title),
                goalType: 'metric',
                currentValue: Number(lg.current) || 0,
                targetValue: Math.max(1, Number(lg.target) || 5),
                unit: String(lg.unit || 'concepts'),
              },
            });
          }
        }
      } catch (err) {
        console.warn('Goals overlay cloud sync skipped:', err?.message);
      }
    });
  }

  API.onAuthChange((profile) => {
    if (profile) {
      hydrateRoadmapFromDb();
    } else {
      activeRoadmapDbId = null;
      activeGoalRecord = null;
      savedPlansList = [];
      activeInProgressAssignment = null;
      lastLevelEvaluation = null;
      renderPlannerStatusBanners();
    }
  });

  function init() {
    enhanceGoalFormUI();
    observeRoadmapForMonochrome();
    wireRoadmapPersistence();
    wireGoalsOverlaySync();
    if (API.getProfile()) {
      hydrateRoadmapFromDb();
    } else {
      renderPlannerStatusBanners();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
