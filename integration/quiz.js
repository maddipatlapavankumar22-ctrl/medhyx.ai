(function () {
  'use strict';

  const API = window.MedhyxAPI;
  let activeQuiz = null; // { attemptId, subject, topic, difficulty, questions, selections }
  let lastResult = null;

  async function renderQuizModule(container) {
    if (!API.getProfile()) {
      container.innerHTML = window.MedhyxDashboard.renderAuthRequiredNotice('Adaptive Quizzes');
      return;
    }

    let history = [];
    try {
      const hData = await API.request('/api/quiz/history');
      history = hData.attempts || [];
    } catch (_) {}

    if (activeQuiz) {
      renderActiveQuiz(container);
      return;
    }

    container.innerHTML = `
      <div class="flex flex-col gap-6">
        <form id="medhyx-quiz-gen-form" class="medhyx-mono-card flex flex-col gap-4">
          <div class="flex items-center justify-between border-b border-white/15 pb-3">
            <div>
              <div class="font-label text-label-sm uppercase tracking-widest text-[#777777]">ADAPTIVE ASSESSMENT ENGINE</div>
              <h3 class="font-display text-lg font-bold uppercase tracking-wider text-white mt-0.5">Generate AI Quiz</h3>
            </div>
            <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">UPDATES RETENTION R(t)</span>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <label class="sm:col-span-4 flex flex-col gap-1">
              <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Subject</span>
              <input id="quiz-subject" type="text" required placeholder="e.g. Computer Science" value="Computer Science" class="rounded-md px-3 py-2 text-sm">
            </label>
            <label class="sm:col-span-4 flex flex-col gap-1">
              <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Topic</span>
              <input id="quiz-topic" type="text" required placeholder="e.g. Pointers in C" value="Memory & Spaced Repetition" class="rounded-md px-3 py-2 text-sm">
            </label>
            <label class="sm:col-span-2 flex flex-col gap-1">
              <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Difficulty</span>
              <select id="quiz-difficulty" class="rounded-md px-3 py-2 text-sm">
                <option value="beginner">Beginner</option>
                <option value="intermediate" selected>Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
            </label>
            <label class="sm:col-span-2 flex flex-col gap-1">
              <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Questions</span>
              <select id="quiz-count" class="rounded-md px-3 py-2 text-sm">
                <option value="3">3</option>
                <option value="5" selected>5</option>
                <option value="7">7</option>
              </select>
            </label>
          </div>
          <div id="quiz-gen-status" class="hidden font-label text-label-sm text-[#C7C7C7]"></div>
          <div class="flex justify-end">
            <button type="submit" id="btn-start-quiz-gen" class="medhyx-btn-primary">Generate Adaptive Quiz</button>
          </div>
        </form>

        ${lastResult ? renderQuizResultHtml(lastResult) : ''}

        <div class="medhyx-mono-card flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">QUIZ ATTEMPT HISTORY</span>
            <span class="font-label text-label-sm text-[#777777] tabular-nums">${history.length} RECORDED</span>
          </div>
          ${
            history.length === 0
              ? '<p class="font-body text-sm text-[#777777]">No quizzes completed yet. Generate your first adaptive quiz above.</p>'
              : `<div class="flex flex-col gap-2">
                  ${history
                    .map(
                      (a) => `
                    <div class="flex flex-wrap items-center justify-between gap-2 py-2.5 px-3 rounded-lg bg-white/5 border border-white/10">
                      <div>
                        <div class="font-headline text-sm font-semibold text-white">${API.escapeHtml(a.topic)}</div>
                        <div class="font-label text-label-sm text-[#777777]">${API.escapeHtml(a.subjectName)} • ${API.escapeHtml(a.difficulty.toUpperCase())}</div>
                      </div>
                      <div class="flex items-center gap-3 font-label text-label-sm tabular-nums">
                        <span class="text-white font-bold">${a.status === 'completed' ? `${a.scorePercent}% (${a.correctCount}/${a.totalQuestions})` : 'IN PROGRESS'}</span>
                        <span class="text-[#777777]">${new Date(a.createdAt).toLocaleDateString()}</span>
                      </div>
                    </div>`,
                    )
                    .join('')}
                </div>`
          }
        </div>
      </div>
    `;

    container.querySelector('#medhyx-quiz-gen-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const subject = (container.querySelector('#quiz-subject')?.value || '').trim();
      const topic = (container.querySelector('#quiz-topic')?.value || '').trim();
      const difficulty = container.querySelector('#quiz-difficulty')?.value || 'intermediate';
      const count = parseInt(container.querySelector('#quiz-count')?.value || '5', 10);
      const statusEl = container.querySelector('#quiz-gen-status');
      const btn = container.querySelector('#btn-start-quiz-gen');
      if (btn) btn.disabled = true;
      if (statusEl) {
        statusEl.classList.remove('hidden');
        statusEl.textContent = 'Generating adaptive multiple-choice questions...';
      }
      try {
        const data = await API.request('/api/quiz/generate', {
          method: 'POST',
          body: { subject, topic, difficulty, count },
        });
        activeQuiz = {
          attemptId: data.attemptId,
          subject: data.subject,
          topic: data.topic,
          difficulty: data.difficulty,
          questions: data.questions,
          selections: {},
        };
        lastResult = null;
        renderActiveQuiz(container);
      } catch (err) {
        if (statusEl) statusEl.textContent = err.message || 'Quiz generation failed.';
        if (btn) btn.disabled = false;
      }
    });
  }

  function renderActiveQuiz(container) {
    const qz = activeQuiz;
    container.innerHTML = `
      <form id="medhyx-quiz-take-form" class="flex flex-col gap-5">
        <div class="medhyx-mono-card flex flex-wrap items-center justify-between gap-3">
          <div>
            <span class="font-label text-label-sm uppercase tracking-widest text-[#777777]">${API.escapeHtml(qz.subject)} • ${API.escapeHtml(qz.difficulty)}</span>
            <h3 class="font-display text-lg font-bold uppercase text-white">${API.escapeHtml(qz.topic)}</h3>
          </div>
          <button type="button" id="btn-cancel-quiz" class="medhyx-btn-ghost">Exit Quiz</button>
        </div>

        ${qz.questions
          .map(
            (q, idx) => `
          <div class="medhyx-mono-card flex flex-col gap-3">
            <div class="font-label text-label-sm uppercase tracking-widest text-[#777777]">QUESTION ${String(idx + 1).padStart(2, '0')} / ${String(qz.questions.length).padStart(2, '0')}</div>
            <div class="font-headline text-base font-semibold text-white">${API.escapeHtml(q.questionText)}</div>
            <div class="flex flex-col gap-2 mt-1">
              ${q.options
                .map(
                  (opt, oIdx) => `
                <label class="flex items-start gap-3 p-3 rounded-lg border border-white/15 bg-white/5 hover:border-white/40 cursor-pointer transition">
                  <input type="radio" name="q_${q.id}" value="${oIdx}" required class="mt-0.5 accent-white">
                  <span class="font-body text-sm text-[#E5E5E5]">${API.escapeHtml(opt)}</span>
                </label>`,
                )
                .join('')}
            </div>
          </div>`,
          )
          .join('')}

        <div id="quiz-submit-status" class="hidden font-label text-label-sm text-[#C7C7C7]"></div>
        <div class="flex justify-end gap-3">
          <button type="submit" id="btn-submit-quiz" class="medhyx-btn-primary">Submit &amp; Grade Quiz</button>
        </div>
      </form>
    `;

    container.querySelector('#btn-cancel-quiz')?.addEventListener('click', () => {
      activeQuiz = null;
      renderQuizModule(container);
    });

    container.querySelector('#medhyx-quiz-take-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const answers = [];
      for (const q of qz.questions) {
        const checked = container.querySelector(`input[name="q_${q.id}"]:checked`);
        if (checked) {
          answers.push({ questionId: q.id, selectedIndex: parseInt(checked.value, 10) });
        }
      }
      const btn = container.querySelector('#btn-submit-quiz');
      const statusEl = container.querySelector('#quiz-submit-status');
      if (btn) btn.disabled = true;
      if (statusEl) {
        statusEl.classList.remove('hidden');
        statusEl.textContent = 'Grading answers and updating knowledge retention model...';
      }
      try {
        const result = await API.request('/api/quiz/submit', {
          method: 'POST',
          body: { attemptId: qz.attemptId, answers },
        });
        activeQuiz = null;
        lastResult = result;
        renderQuizModule(container);
      } catch (err) {
        if (statusEl) statusEl.textContent = err.message || 'Submission failed.';
        if (btn) btn.disabled = false;
      }
    });
  }

  function renderQuizResultHtml(res) {
    return `
      <div class="medhyx-mono-card flex flex-col gap-4 border-white/30">
        <div class="flex flex-wrap items-center justify-between gap-3 border-b border-white/15 pb-3">
          <div>
            <span class="font-label text-label-sm uppercase tracking-widest text-[#C7C7C7]">ASSESSMENT COMPLETE</span>
            <h4 class="font-display text-xl font-bold text-white">${API.escapeHtml(res.topic)} — ${res.scorePercent}%</h4>
          </div>
          <div class="text-right font-label text-label-sm text-[#C7C7C7] tabular-nums">
            <div>${res.correctCount} / ${res.totalQuestions} CORRECT</div>
            <div class="text-[#777777]">NEXT REVISION: ${new Date(res.nextReviewAt).toLocaleDateString()}</div>
          </div>
        </div>
        <div class="flex flex-col gap-3">
          ${(res.review || [])
            .map(
              (item, idx) => `
            <div class="p-3.5 rounded-lg bg-white/5 border ${item.isCorrect ? 'border-white/25' : 'border-white/15'} flex flex-col gap-1.5">
              <div class="flex items-center justify-between gap-2">
                <span class="font-label text-label-sm uppercase text-[#C7C7C7]">Q${idx + 1}</span>
                <span class="font-label text-label-sm uppercase px-2 py-0.5 rounded-full border border-white/25 text-white">${item.isCorrect ? 'CORRECT' : 'REVIEW NEEDED'}</span>
              </div>
              <div class="font-headline text-sm font-semibold text-white">${API.escapeHtml(item.questionText)}</div>
              <div class="font-body text-xs text-[#C7C7C7]">Correct Answer: <strong class="text-white">${API.escapeHtml(item.options[item.correctIndex] || '')}</strong></div>
              <div class="font-body text-xs text-[#777777]">${API.escapeHtml(item.explanation)}</div>
            </div>`,
            )
            .join('')}
        </div>
      </div>
    `;
  }

  window.MedhyxQuiz = {
    render: renderQuizModule,
  };
})();
