(function () {
  'use strict';

  const authListeners = new Set();
  let currentProfile = null;
  let firebaseTokenProvider = null;

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => {
      switch (ch) {
        case '&':
          return '&amp;';
        case '<':
          return '&lt;';
        case '>':
          return '&gt;';
        case '"':
          return '&quot;';
        case "'":
          return '&#39;';
        default:
          return ch;
      }
    });
  }

  function sanitizeUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '#';
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch (_) {}
    return '#';
  }

  function cleanReadableMath(text) {
    return String(text || '')
      .replace(/\$\$([\s\S]+?)\$\$/g, '$1')
      .replace(/\$([^$\n]+?)\$/g, '$1')
      .replace(/\\omega\b/g, 'ω')
      .replace(/\\pi\b/g, 'π')
      .replace(/\\phi\b/g, 'φ')
      .replace(/\\theta\b/g, 'θ')
      .replace(/\\alpha\b/g, 'α')
      .replace(/\\beta\b/g, 'β')
      .replace(/\\infty\b/g, '∞')
      .replace(/\\leq\b/g, '≤')
      .replace(/\\geq\b/g, '≥')
      .replace(/\\in\b/g, '∈')
      .replace(/\\cdot\b/g, '·')
      .replace(/\\times\b/g, '×')
      .replace(/\\sin\b/g, 'sin')
      .replace(/\\cos\b/g, 'cos')
      .replace(/\\tan\b/g, 'tan')
      .replace(/\\int(?:_([^\s^]+))?(?:\^([^\s]+))?/g, '∫')
      .replace(/\\mathbb\{R\}/g, 'ℝ')
      .replace(/\\text\{([^}]*)\}/g, '$1')
      .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)');
  }

  function formatInlineMarkdown(escapedLine) {
    return escapedLine
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>');
  }

  function renderMarkdownToSafeHtml(markdown) {
    const raw = cleanReadableMath(String(markdown || '').replace(/\r\n/g, '\n'));
    const lines = raw.split('\n');
    const htmlParts = [];
    let inUl = false;
    let inOl = false;
    let inCode = false;
    let codeLines = [];

    function closeLists() {
      if (inUl) {
        htmlParts.push('</ul>');
        inUl = false;
      }
      if (inOl) {
        htmlParts.push('</ol>');
        inOl = false;
      }
    }

    for (const line of lines) {
      if (line.trim().startsWith('```')) {
        closeLists();
        if (!inCode) {
          inCode = true;
          codeLines = [];
        } else {
          inCode = false;
          htmlParts.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
        }
        continue;
      }
      if (inCode) {
        codeLines.push(line);
        continue;
      }

      const trimmed = line.trim();
      if (!trimmed) {
        closeLists();
        continue;
      }

      if (/^[-*_]{3,}$/.test(trimmed)) {
        closeLists();
        htmlParts.push('<hr class="border-white/15 my-4" />');
      } else if (/^#{4,6}\s+/.test(trimmed)) {
        closeLists();
        htmlParts.push(`<h3>${formatInlineMarkdown(escapeHtml(trimmed.replace(/^#{4,6}\s+/, '')))}</h3>`);
      } else if (trimmed.startsWith('### ')) {
        closeLists();
        htmlParts.push(`<h3>${formatInlineMarkdown(escapeHtml(trimmed.slice(4)))}</h3>`);
      } else if (trimmed.startsWith('## ')) {
        closeLists();
        htmlParts.push(`<h2>${formatInlineMarkdown(escapeHtml(trimmed.slice(3)))}</h2>`);
      } else if (trimmed.startsWith('# ')) {
        closeLists();
        htmlParts.push(`<h2>${formatInlineMarkdown(escapeHtml(trimmed.slice(2)))}</h2>`);
      } else if (trimmed.startsWith('> ')) {
        closeLists();
        htmlParts.push(`<blockquote>${formatInlineMarkdown(escapeHtml(trimmed.slice(2)))}</blockquote>`);
      } else if (/^[-*•]\s+/.test(trimmed)) {
        if (inOl) {
          htmlParts.push('</ol>');
          inOl = false;
        }
        if (!inUl) {
          htmlParts.push('<ul>');
          inUl = true;
        }
        const body = trimmed.replace(/^[-*•]\s+/, '');
        htmlParts.push(`<li>${formatInlineMarkdown(escapeHtml(body))}</li>`);
      } else if (/^\d+\.\s+/.test(trimmed)) {
        if (inUl) {
          htmlParts.push('</ul>');
          inUl = false;
        }
        if (!inOl) {
          htmlParts.push('<ol>');
          inOl = true;
        }
        const body = trimmed.replace(/^\d+\.\s+/, '');
        htmlParts.push(`<li>${formatInlineMarkdown(escapeHtml(body))}</li>`);
      } else {
        closeLists();
        htmlParts.push(`<p>${formatInlineMarkdown(escapeHtml(trimmed))}</p>`);
      }
    }

    if (inCode) {
      htmlParts.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
    }
    closeLists();
    return htmlParts.join('\n');
  }

  async function request(path, options) {
    const opts = Object.assign({ method: 'GET', credentials: 'same-origin' }, options || {});
    const headers = new Headers(opts.headers || {});
    if (opts.body !== undefined && typeof opts.body !== 'string' && !(opts.body instanceof FormData)) {
      opts.body = JSON.stringify(opts.body);
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    }

    if (typeof firebaseTokenProvider === 'function' && !headers.has('Authorization')) {
      try {
        const token = await firebaseTokenProvider();
        if (token) headers.set('Authorization', `Bearer ${token}`);
      } catch (_) {}
    }

    opts.headers = headers;
    const res = await fetch(path, opts);
    let data = null;
    try {
      data = await res.json();
    } catch (_) {}

    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function setProfile(profile) {
    currentProfile = profile || null;
    authListeners.forEach((fn) => {
      try {
        fn(currentProfile);
      } catch (e) {
        console.error('Auth listener error:', e);
      }
    });
  }

  function getProfile() {
    return currentProfile;
  }

  function onAuthChange(listener) {
    authListeners.add(listener);
    return () => authListeners.delete(listener);
  }

  function setFirebaseTokenProvider(fn) {
    firebaseTokenProvider = fn;
  }

  // Scroll lock controller preserving exact homepage scrollY & Lenis state
  let lockCount = 0;
  let savedScrollY = 0;

  function lockBackgroundScroll() {
    if (lockCount === 0) {
      savedScrollY = window.scrollY || window.pageYOffset || document.documentElement.scrollTop || 0;
      const core = window.__MEDHYX_CORE__;
      const lenis = core && typeof core.getLenis === 'function' ? core.getLenis() : null;
      if (lenis && typeof lenis.stop === 'function') {
        lenis.stop();
      }
      document.documentElement.classList.add('medhyx-overlay-open');
      document.body.classList.add('medhyx-overlay-open');
    }
    lockCount += 1;
  }

  function unlockBackgroundScroll() {
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount === 0) {
      document.documentElement.classList.remove('medhyx-overlay-open');
      document.body.classList.remove('medhyx-overlay-open');
      const core = window.__MEDHYX_CORE__;
      const lenis = core && typeof core.getLenis === 'function' ? core.getLenis() : null;
      if (lenis && typeof lenis.start === 'function') {
        lenis.start();
      }
      window.scrollTo({ top: savedScrollY, behavior: 'instant' });
      if (lenis && typeof lenis.scrollTo === 'function') {
        try {
          lenis.scrollTo(savedScrollY, { immediate: true });
        } catch (_) {}
      }
    }
  }

  window.MedhyxScrollLock = {
    lock: lockBackgroundScroll,
    unlock: unlockBackgroundScroll,
    getSavedScrollY: () => savedScrollY,
    isLocked: () => lockCount > 0,
  };

  window.MedhyxAPI = {
    request,
    setProfile,
    getProfile,
    onAuthChange,
    setFirebaseTokenProvider,
    escapeHtml,
    sanitizeUrl,
    renderMarkdownToSafeHtml,
  };
})();
