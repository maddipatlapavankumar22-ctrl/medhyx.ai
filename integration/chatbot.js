(function () {
  'use strict';

  const API = window.MedhyxAPI;

  const CLIENT_LANG_TO_BCP47 = {
    english: 'en-US',
    en: 'en-US',
    telugu: 'te-IN',
    te: 'te-IN',
    hindi: 'hi-IN',
    hi: 'hi-IN',
    tamil: 'ta-IN',
    ta: 'ta-IN',
    kannada: 'kn-IN',
    kn: 'kn-IN',
    malayalam: 'ml-IN',
    ml: 'ml-IN',
    marathi: 'mr-IN',
    mr: 'mr-IN',
    bengali: 'bn-IN',
    bn: 'bn-IN',
    spanish: 'es-ES',
    es: 'es-ES',
    french: 'fr-FR',
    fr: 'fr-FR',
    german: 'de-DE',
    de: 'de-DE',
    japanese: 'ja-JP',
    ja: 'ja-JP',
    korean: 'ko-KR',
    ko: 'ko-KR',
    chinese: 'zh-CN',
    zh: 'zh-CN',
    arabic: 'ar-SA',
    ar: 'ar-SA',
    portuguese: 'pt-BR',
    pt: 'pt-BR',
  };

  function getBcp47ForLanguage(lang) {
    const key = String(lang || 'English').trim().toLowerCase();
    return CLIENT_LANG_TO_BCP47[key] || 'en-US';
  }

  function cleanSpeechTextClient(markdown) {
    return String(markdown || '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\$\$[\s\S]*?\$\$/g, ' ')
      .replace(/\$([^$\n]+)\$/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[┌┐└┘│─═║╔╗╚╝├┤┬┴┼►▼▲◄→←↔⇒#*`_>~]/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s*\n+\s*/g, '. ')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function getAvailableVoicesAsync() {
    return new Promise((resolve) => {
      if (!window.speechSynthesis || typeof window.speechSynthesis.getVoices !== 'function') {
        resolve([]);
        return;
      }
      const initial = window.speechSynthesis.getVoices();
      if (initial && initial.length > 0) {
        resolve(initial);
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve(window.speechSynthesis.getVoices() || []);
      };
      const timer = setTimeout(done, 450);
      window.speechSynthesis.addEventListener(
        'voiceschanged',
        () => {
          clearTimeout(timer);
          done();
        },
        { once: true },
      );
    });
  }

  function findVoiceForLang(voices, bcp47) {
    if (!Array.isArray(voices) || voices.length === 0) return null;
    const target = String(bcp47 || 'en-US').toLowerCase();
    const prefix = target.split('-')[0];
    return (
      voices.find((v) => String(v.lang || '').toLowerCase() === target) ||
      voices.find((v) => String(v.lang || '').toLowerCase().startsWith(`${prefix}-`)) ||
      voices.find((v) => String(v.lang || '').toLowerCase() === prefix) ||
      null
    );
  }

  function chunkSpeechSentences(text, maxLen = 210) {
    const clean = String(text || '').trim();
    if (!clean) return [];
    const parts = clean.split(/(?<=[.!?।])\s+/);
    const chunks = [];
    let current = '';
    for (const part of parts) {
      if (!part) continue;
      if ((current + ' ' + part).trim().length <= maxLen) {
        current = (current + ' ' + part).trim();
      } else {
        if (current) chunks.push(current);
        current = part.length > maxLen ? part.slice(0, maxLen) : part;
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function wireScene5SearchAndVoice() {
    const Teaching = window.MedhyxTeaching;
    const searchForm = document.getElementById('ai-search-form');
    const searchInput = document.getElementById('ai-search-input');
    const inlinePanel = document.getElementById('ai-response-panel');

    function launchResponse(rawQuery) {
      const core = window.__MEDHYX_CORE__;
      const currentAttachments =
        core && typeof core.getAttachments === 'function' ? core.getAttachments().slice() : [];
      const q = String(rawQuery || '').trim();
      if (!q && currentAttachments.length === 0) return;

      if (inlinePanel) inlinePanel.classList.add('hidden');

      if (window.MedhyxResponsePage && typeof window.MedhyxResponsePage.askAndShow === 'function') {
        window.MedhyxResponsePage.askAndShow(q, currentAttachments);
      }

      if (core && typeof core.clearAttachments === 'function') {
        core.clearAttachments();
      }
      if (searchInput) searchInput.value = '';
    }

    // Capture-phase intercept so the dedicated full-screen Response Page opens instead of legacy inline preview
    searchForm?.addEventListener(
      'submit',
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        launchResponse(searchInput?.value || '');
      },
      true,
    );

    document.querySelectorAll('[data-quick-query]').forEach((btn) => {
      btn.addEventListener(
        'click',
        (e) => {
          e.preventDefault();
          e.stopImmediatePropagation();
          const q = btn.getAttribute('data-quick-query') || '';
          if (searchInput) searchInput.value = q;
          launchResponse(q);
        },
        true,
      );
    });

    // =========================================================
    // UPGRADED VOICE ASSISTANT (#voice-overlay)
    // =========================================================
    const openVoiceBtn = document.getElementById('btn-open-voice');
    const voiceListenBtn = document.getElementById('btn-voice-listen');
    const voiceStopBtn = document.getElementById('btn-voice-stop');
    const voiceExitBtn = document.getElementById('btn-exit-voice');
    const voiceStateBadge = document.getElementById('voice-state-badge');
    const voiceTranscript = document.getElementById('voice-transcript');
    const voiceReply = document.getElementById('voice-reply');
    const voiceOverlay = document.getElementById('voice-overlay');

    let activeRecognition = null;
    let voiceConversationId = null;
    let lastVoiceQuestion = '';
    let speechCancelled = false;

    function setVoiceBadge(label) {
      if (voiceStateBadge) voiceStateBadge.textContent = label;
    }

    function stopAllSpeechAndMic() {
      speechCancelled = true;
      if (activeRecognition) {
        try {
          activeRecognition.stop();
        } catch (_) {}
      }
      if (window.speechSynthesis) {
        try {
          window.speechSynthesis.cancel();
        } catch (_) {}
      }
    }

    function ensureVoiceEnhancementSlots() {
      if (!voiceOverlay) return {};

      // 1. Style pill button in top header
      let styleBtn = document.getElementById('btn-voice-change-style');
      if (!styleBtn && voiceStateBadge?.parentElement) {
        styleBtn = document.createElement('button');
        styleBtn.id = 'btn-voice-change-style';
        styleBtn.type = 'button';
        styleBtn.className = 'medhyx-btn-ghost inline-flex text-[10px] py-1 px-2.5';
        voiceStateBadge.parentElement.insertBefore(styleBtn, voiceStateBadge);
        styleBtn.addEventListener('click', () => showVoiceStylePicker(true));
      }

      const replyContainer = voiceReply?.parentElement;

      // 2. Polite notice when device lacks voice for selected language
      let voiceNotice = document.getElementById('voice-lang-notice');
      if (!voiceNotice && replyContainer && voiceReply) {
        voiceNotice = document.createElement('div');
        voiceNotice.id = 'voice-lang-notice';
        voiceNotice.className =
          'hidden rounded-lg border border-white/20 bg-white/5 px-3.5 py-2 font-body text-xs text-[#E5E5E5] text-left';
        replyContainer.insertBefore(voiceNotice, voiceReply);
      }

      // 3. Dynamic slot for one-time style onboarding OR understanding check
      let dynamicSlot = document.getElementById('voice-dynamic-slot');
      if (!dynamicSlot && replyContainer) {
        dynamicSlot = document.createElement('div');
        dynamicSlot.id = 'voice-dynamic-slot';
        dynamicSlot.className = 'hidden w-full max-w-2xl mx-auto text-left mt-2';
        replyContainer.appendChild(dynamicSlot);
      }

      // 4. Optional fallback text bar inside voice overlay (shown cleanly if mic unavailable)
      let fallbackForm = document.getElementById('voice-text-fallback-form');
      if (!fallbackForm && voiceOverlay) {
        fallbackForm = document.createElement('form');
        fallbackForm.id = 'voice-text-fallback-form';
        fallbackForm.className = 'hidden w-full max-w-xl flex flex-col sm:flex-row gap-2 mt-2';
        fallbackForm.innerHTML = `
          <input id="voice-text-fallback-input" type="text" placeholder="Type your question in Voice Mode..." class="flex-1 rounded-full px-4 py-2.5 text-sm text-white placeholder-[#777777]">
          <button type="submit" class="medhyx-btn-primary px-5 py-2.5">Ask &amp; Speak</button>
        `;
        const controlsRow = voiceListenBtn?.parentElement;
        if (controlsRow && controlsRow.parentElement) {
          controlsRow.parentElement.insertBefore(fallbackForm, controlsRow);
        }
        fallbackForm.addEventListener('submit', (e) => {
          e.preventDefault();
          const inp = document.getElementById('voice-text-fallback-input');
          const q = (inp?.value || '').trim();
          if (!q) return;
          inp.value = '';
          if (voiceTranscript) voiceTranscript.textContent = q;
          processVoiceQuestion(q);
        });
      }

      return { styleBtn, voiceNotice, dynamicSlot, fallbackForm };
    }

    function updateVoiceStyleButton() {
      const styleBtn = document.getElementById('btn-voice-change-style');
      if (!styleBtn) return;
      const prefs = Teaching?.getSavedPreferences?.();
      if (prefs && prefs.style) {
        styleBtn.textContent = `${prefs.style} · ${prefs.language || 'English'} · Change`;
      } else {
        styleBtn.textContent = 'Set Learning Style';
      }
    }

    function showVoiceStylePicker(allowCancel) {
      const { dynamicSlot, voiceNotice } = ensureVoiceEnhancementSlots();
      if (!dynamicSlot || !Teaching) return;
      stopAllSpeechAndMic();
      if (voiceNotice) voiceNotice.classList.add('hidden');
      if (voiceReply) voiceReply.textContent = '';
      setVoiceBadge('SETUP');
      dynamicSlot.classList.remove('hidden');

      Teaching.renderStylePickerInto(dynamicSlot, {
        allowCancel: Boolean(allowCancel),
        resetExtraMethods: Boolean(allowCancel),
        saveLabel: 'Save & Start Voice',
        onCancel: () => {
          dynamicSlot.classList.add('hidden');
          setVoiceBadge('IDLE');
        },
        onSaved: (saved) => {
          dynamicSlot.classList.add('hidden');
          updateVoiceStyleButton();
          setVoiceBadge('IDLE');
          if (voiceTranscript) {
            voiceTranscript.textContent = `Ready in ${saved.language} (${saved.style}). Tap Speak to ask a question.`;
          }
        },
      });
    }

    async function speakWithFallback(speechText, langCode, languageName, fullDisplayText) {
      const { voiceNotice } = ensureVoiceEnhancementSlots();
      if (voiceReply) voiceReply.textContent = fullDisplayText || speechText;

      if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') {
        if (voiceNotice) {
          voiceNotice.classList.remove('hidden');
          voiceNotice.textContent = `Voice playback is not supported on this device, so I've shown the full ${languageName} explanation below.`;
        }
        setVoiceBadge('TEXT ONLY');
        return;
      }

      const voices = await getAvailableVoicesAsync();
      const matchedVoice = findVoiceForLang(voices, langCode);

      if (!matchedVoice) {
        if (voiceNotice) {
          voiceNotice.classList.remove('hidden');
          voiceNotice.textContent = `Voice playback for ${languageName} (${langCode}) isn't available on this device, so I've displayed the full explanation below.`;
        }
        setVoiceBadge('TEXT ONLY');
        return;
      }

      if (voiceNotice) voiceNotice.classList.add('hidden');
      speechCancelled = false;
      try {
        window.speechSynthesis.cancel();
      } catch (_) {}

      const chunks = chunkSpeechSentences(speechText);
      if (chunks.length === 0) {
        setVoiceBadge('IDLE');
        return;
      }

      setVoiceBadge('SPEAKING');
      let idx = 0;
      const speakNext = () => {
        if (speechCancelled || idx >= chunks.length) {
          if (!speechCancelled) setVoiceBadge('IDLE');
          return;
        }
        const utter = new SpeechSynthesisUtterance(chunks[idx]);
        utter.voice = matchedVoice;
        utter.lang = matchedVoice.lang || langCode;
        utter.rate = 0.98;
        utter.onend = () => {
          idx += 1;
          speakNext();
        };
        utter.onerror = () => {
          setVoiceBadge('IDLE');
        };
        window.speechSynthesis.speak(utter);
      };
      speakNext();
    }

    async function processVoiceQuestion(rawQuestion, options) {
      const q = String(rawQuestion || '').trim();
      if (!q) return;

      const { dynamicSlot, voiceNotice } = ensureVoiceEnhancementSlots();
      if (voiceNotice) voiceNotice.classList.add('hidden');

      if (Teaching?.detectStyleChangeText?.(q)) {
        showVoiceStylePicker(true);
        return;
      }

      if (Teaching?.needsOneTimeOnboarding?.()) {
        showVoiceStylePicker(false);
        return;
      }

      if (dynamicSlot) dynamicSlot.classList.add('hidden');
      setVoiceBadge(options?.adjustment ? 'RE-EXPLAINING' : 'THINKING');
      if (voiceReply) voiceReply.textContent = 'Preparing a warm, clear explanation...';

      const activePrefs = Teaching?.getSavedPreferences?.();

      try {
        const data = await API.request('/api/ai/chat', {
          method: 'POST',
          body: {
            question: q,
            conversationId: voiceConversationId,
            ...(options?.adjustment
              ? { adjustment: options.adjustment, savePreferenceUpdate: true }
              : {}),
            ...(!API.getProfile() && activePrefs ? { learningPreferences: activePrefs } : {}),
          },
        });

        if (data.conversationId) voiceConversationId = data.conversationId;
        Teaching?.applyServerPreferenceUpdate?.(data);
        updateVoiceStyleButton();

        if (data.styleChangeRequested) {
          showVoiceStylePicker(true);
          return;
        }

        lastVoiceQuestion = q;
        const speechText = data.speechText || cleanSpeechTextClient(data.answerMarkdown);
        const langCode = data.speechLangCode || getBcp47ForLanguage(data.appliedLanguage);
        const langName = data.appliedLanguage || activePrefs?.language || 'English';

        await speakWithFallback(speechText, langCode, langName, speechText);

        // Render "Did you understand this explanation?" Yes / No check right inside #voice-overlay
        if (dynamicSlot && Teaching) {
          dynamicSlot.classList.remove('hidden');
          Teaching.renderUnderstandingCheckInto(dynamicSlot, {
            onYes: () => {
              if (voiceTranscript) {
                voiceTranscript.textContent = 'Great! Tap Speak whenever you want to ask another question.';
              }
            },
            onAdjust: (chosenAdjustment) => {
              processVoiceQuestion(lastVoiceQuestion || q, { adjustment: chosenAdjustment });
            },
          });
        }

        // Keep quick button to open full formatted view + YouTube/web links + flowcharts
        let openFullBtn = document.getElementById('btn-voice-open-full');
        if (!openFullBtn && voiceOverlay) {
          openFullBtn = document.createElement('button');
          openFullBtn.id = 'btn-voice-open-full';
          openFullBtn.type = 'button';
          openFullBtn.className = 'medhyx-btn-ghost mt-2';
          openFullBtn.textContent = 'Open Full Visual Answer & Resources';
          voiceReply?.parentElement?.appendChild(openFullBtn);
        }
        if (openFullBtn) {
          openFullBtn.onclick = () => {
            stopAllSpeechAndMic();
            voiceOverlay?.classList.add('hidden');
            window.MedhyxResponsePage?.askAndShow(lastVoiceQuestion || q, []);
          };
        }
      } catch (err) {
        setVoiceBadge('ERROR');
        if (voiceReply) voiceReply.textContent = err.message || 'Voice synthesis failed.';
      }
    }

    openVoiceBtn?.addEventListener(
      'click',
      () => {
        ensureVoiceEnhancementSlots();
        updateVoiceStyleButton();
        const fallbackForm = document.getElementById('voice-text-fallback-form');
        const dynamicSlot = document.getElementById('voice-dynamic-slot');
        const voiceNotice = document.getElementById('voice-lang-notice');
        if (voiceNotice) voiceNotice.classList.add('hidden');
        if (fallbackForm) fallbackForm.classList.add('hidden');

        if (Teaching?.needsOneTimeOnboarding?.()) {
          setTimeout(() => showVoiceStylePicker(false), 10);
        } else {
          if (dynamicSlot) dynamicSlot.classList.add('hidden');
          const prefs = Teaching?.getSavedPreferences?.();
          if (prefs && voiceTranscript) {
            voiceTranscript.textContent = `Tap Speak to ask MEDHYX (${prefs.language || 'English'} · ${prefs.style})...`;
          }
        }
      },
      false,
    );

    voiceStopBtn?.addEventListener(
      'click',
      () => {
        stopAllSpeechAndMic();
      },
      true,
    );

    voiceExitBtn?.addEventListener(
      'click',
      () => {
        stopAllSpeechAndMic();
      },
      true,
    );

    voiceListenBtn?.addEventListener(
      'click',
      (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();

        const { fallbackForm, dynamicSlot } = ensureVoiceEnhancementSlots();

        if (Teaching?.needsOneTimeOnboarding?.()) {
          showVoiceStylePicker(false);
          return;
        }

        const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SR) {
          setVoiceBadge('TEXT MODE');
          if (voiceTranscript) {
            voiceTranscript.textContent = 'Microphone speech recognition is unavailable in this browser.';
          }
          if (voiceReply) {
            voiceReply.textContent = 'Type your question below to get a spoken & written answer.';
          }
          if (fallbackForm) fallbackForm.classList.remove('hidden');
          return;
        }

        stopAllSpeechAndMic();

        const prefs = Teaching?.getSavedPreferences?.();
        const langBcp47 = getBcp47ForLanguage(prefs?.language || 'English');

        activeRecognition = new SR();
        activeRecognition.lang = langBcp47;
        activeRecognition.interimResults = true;
        setVoiceBadge('LISTENING');
        if (dynamicSlot) dynamicSlot.classList.add('hidden');
        if (voiceTranscript) voiceTranscript.textContent = `Listening (${prefs?.language || 'English'})...`;
        if (voiceReply) voiceReply.textContent = '';

        activeRecognition.onresult = async (event) => {
          const transcript = Array.from(event.results)
            .map((r) => r[0].transcript)
            .join('');
          if (voiceTranscript) voiceTranscript.textContent = transcript;
          if (event.results[event.results.length - 1].isFinal) {
            await processVoiceQuestion(transcript);
          }
        };

        activeRecognition.onerror = () => {
          setVoiceBadge('MIC UNAVAILABLE');
          if (voiceReply) {
            voiceReply.textContent =
              'Microphone permission was denied or unavailable. You can type your question below instead.';
          }
          if (fallbackForm) fallbackForm.classList.remove('hidden');
        };

        try {
          activeRecognition.start();
        } catch (_) {
          setVoiceBadge('MIC UNAVAILABLE');
          if (fallbackForm) fallbackForm.classList.remove('hidden');
        }
      },
      true,
    );

    window.MedhyxVoice = {
      askByText: processVoiceQuestion,
      showStylePicker: showVoiceStylePicker,
      stop: stopAllSpeechAndMic,
    };
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', wireScene5SearchAndVoice);
  } else {
    wireScene5SearchAndVoice();
  }
})();
