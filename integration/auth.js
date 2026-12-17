// MEDHYX AI — Non-Destructive Authentication Integration (Firebase Google Auth + PostgreSQL Email/Password)
const API = window.MedhyxAPI;

let firebaseAuth = null;
let googleProvider = null;
let signInWithPopupFn = null;
let signOutFn = null;

async function initFirebaseClientAsync() {
  try {
    const res = await fetch('/api/auth/config', { credentials: 'same-origin' });
    if (!res.ok) return;
    const { firebaseConfig } = await res.json();
    if (!firebaseConfig || !firebaseConfig.apiKey || !firebaseConfig.projectId) return;

    const [{ initializeApp, getApps, getApp }, authMod] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js'),
    ]);

    const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
    firebaseAuth = authMod.getAuth(app);
    googleProvider = new authMod.GoogleAuthProvider();
    signInWithPopupFn = authMod.signInWithPopup;
    signOutFn = authMod.signOut;

    API.setFirebaseTokenProvider(async () => {
      await firebaseAuth.authStateReady();
      const user = firebaseAuth.currentUser;
      return user ? user.getIdToken() : null;
    });

    authMod.onAuthStateChanged(firebaseAuth, async (user) => {
      if (user) {
        try {
          const data = await API.request('/api/auth/profile');
          API.setProfile(data.profile);
        } catch (err) {
          console.error('Firebase session sync error:', err);
        }
      }
    });
  } catch (err) {
    // Non-blocking: Three.js and email/password auth continue smoothly even offline
    console.warn('Firebase client init skipped:', err?.message || err);
  }
}

async function hydrateExistingSession() {
  try {
    const data = await API.request('/api/auth/session');
    if (data && data.authenticated && data.profile) {
      API.setProfile(data.profile);
    }
  } catch (_) {
    // Guest state — completely normal on first load
  }
}

function enhanceRegisterFormNonDestructively() {
  const registerForm = document.getElementById('register-form');
  if (!registerForm || document.getElementById('reg-confirm-password')) return;

  const feedbackEl = document.getElementById('reg-feedback');
  const extraFields = document.createElement('div');
  extraFields.className = 'flex flex-col gap-3';
  extraFields.innerHTML = `
    <label class="flex flex-col gap-1.5">
      <span class="font-label text-label-sm uppercase tracking-widest text-on-surface-variant">Confirm Password</span>
      <input id="reg-confirm-password" type="password" required placeholder="Re-enter password" class="w-full rounded-sm bg-white/5 border border-white/20 px-4 py-2 text-body-md text-on-surface placeholder-muted focus:border-primary focus:ring-0 focus:outline-none">
    </label>
    <details class="rounded-sm border border-white/15 bg-white/5 px-3 py-2">
      <summary class="cursor-pointer font-label text-label-sm uppercase tracking-widest text-on-surface-variant select-none">Academic Profile (Optional)</summary>
      <div class="mt-3 flex flex-col gap-2.5">
        <input id="reg-college" type="text" placeholder="College / University" class="w-full rounded-sm bg-black/50 border border-white/20 px-3 py-2 text-body-md text-on-surface placeholder-muted focus:border-primary focus:outline-none">
        <div class="grid grid-cols-2 gap-2">
          <input id="reg-course" type="text" placeholder="Course / Degree" class="w-full rounded-sm bg-black/50 border border-white/20 px-3 py-2 text-body-md text-on-surface placeholder-muted focus:border-primary focus:outline-none">
          <input id="reg-year" type="text" placeholder="Year (e.g. 2nd Year)" class="w-full rounded-sm bg-black/50 border border-white/20 px-3 py-2 text-body-md text-on-surface placeholder-muted focus:border-primary focus:outline-none">
        </div>
        <input id="reg-interests" type="text" placeholder="Interests (comma-separated, e.g. AI, Physics)" class="w-full rounded-sm bg-black/50 border border-white/20 px-3 py-2 text-body-md text-on-surface placeholder-muted focus:border-primary focus:outline-none">
        <input id="reg-goals" type="text" placeholder="Learning Goal (e.g. Ace Algorithms)" class="w-full rounded-sm bg-black/50 border border-white/20 px-3 py-2 text-body-md text-on-surface placeholder-muted focus:border-primary focus:outline-none">
      </div>
    </details>
  `;
  if (feedbackEl) {
    registerForm.insertBefore(extraFields, feedbackEl);
  } else {
    registerForm.appendChild(extraFields);
  }
}

function renderSignedInCardBanner(profile) {
  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');
  const forgotForm = document.getElementById('forgot-form');
  const authCard = loginForm ? loginForm.parentElement : null;
  const badge = document.getElementById('auth-mode-badge');
  if (!authCard) return;

  let banner = document.getElementById('medhyx-signed-in-banner');
  if (!profile) {
    if (banner) banner.remove();
    if (badge) badge.textContent = 'ACCESS';
    if (window.__MEDHYX_CORE__ && typeof window.__MEDHYX_CORE__.showAuthView === 'function') {
      window.__MEDHYX_CORE__.showAuthView('login');
    } else if (loginForm) {
      loginForm.classList.remove('hidden');
      loginForm.classList.add('flex');
    }
    return;
  }

  // Hide guest forms cleanly so card stays compact and never overlaps top nav
  [loginForm, registerForm, forgotForm].forEach((f) => {
    if (f) {
      f.classList.add('hidden');
      f.classList.remove('flex');
    }
  });

  if (badge) badge.textContent = 'ACTIVE';
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'medhyx-signed-in-banner';
    banner.className = 'flex flex-col gap-4';
    authCard.insertBefore(banner, loginForm);
  }

  banner.innerHTML = `
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0">
        <div class="font-label text-label-sm uppercase tracking-widest text-on-surface-variant">AUTHENTICATED LEARNER</div>
        <div class="font-headline text-headline-md font-semibold text-on-surface truncate mt-0.5">${API.escapeHtml(profile.fullName)}</div>
        <div class="font-label text-label-sm text-muted truncate mt-0.5">${API.escapeHtml(profile.email)}</div>
      </div>
      <span class="px-3 py-1 rounded-full border border-white/25 bg-white/5 font-label text-label-sm text-on-surface tabular-nums whitespace-nowrap shrink-0">${profile.studyStreak || 0}D STREAK</span>
    </div>
    <p class="font-body text-body-md text-on-surface-variant">
      Your PostgreSQL learning profile, retention curves, adaptive quizzes, and cosmic goal roadmap are synced across sessions.
    </p>
    <div class="flex flex-col gap-2.5 pt-1">
      <button type="button" id="btn-banner-open-dashboard" class="w-full py-3 rounded-full bg-primary text-on-primary font-label text-label-md uppercase tracking-widest font-bold transition hover:bg-secondary">Open Student Dashboard</button>
      <div class="grid grid-cols-2 gap-2">
        <button type="button" id="btn-banner-open-quiz" class="medhyx-btn-ghost py-2.5">Adaptive Quiz</button>
        <button type="button" id="btn-banner-signout" class="medhyx-btn-ghost py-2.5">Sign Out</button>
      </div>
    </div>
  `;

  banner.querySelector('#btn-banner-open-dashboard')?.addEventListener('click', () => {
    if (window.MedhyxDashboard && typeof window.MedhyxDashboard.openModule === 'function') {
      window.MedhyxDashboard.openModule(0);
    }
  });
  banner.querySelector('#btn-banner-open-quiz')?.addEventListener('click', () => {
    if (window.MedhyxDashboard && typeof window.MedhyxDashboard.openModule === 'function') {
      window.MedhyxDashboard.openModule(4);
    }
  });
  banner.querySelector('#btn-banner-signout')?.addEventListener('click', handleSignOut);
}

async function handleSignOut() {
  try {
    await API.request('/api/auth/logout', { method: 'POST' });
  } catch (_) {}
  if (firebaseAuth && signOutFn) {
    try {
      await signOutFn(firebaseAuth);
    } catch (_) {}
  }
  API.setProfile(null);
  const fb = document.getElementById('login-feedback');
  if (fb) {
    fb.classList.remove('hidden');
    fb.textContent = 'Signed out cleanly.';
  }
}

function bindAuthForms() {
  enhanceRegisterFormNonDestructively();

  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');
  const forgotForm = document.getElementById('forgot-form');
  const googleBtn = document.getElementById('btn-google-login');

  // Capture-phase intercept overrides the original preview-only listeners without editing original source
  loginForm?.addEventListener(
    'submit',
    async (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const email = (document.getElementById('login-email')?.value || '').trim();
      const password = document.getElementById('login-password')?.value || '';
      const fb = document.getElementById('login-feedback');
      if (fb) {
        fb.classList.remove('hidden');
        fb.textContent = 'Verifying credentials...';
      }
      try {
        const data = await API.request('/api/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        API.setProfile(data.profile);
        if (fb) fb.textContent = `Welcome back, ${data.profile.fullName}. Workspace synchronized.`;
      } catch (err) {
        if (fb) fb.textContent = err.message || 'Sign in failed.';
      }
    },
    true,
  );

  googleBtn?.addEventListener(
    'click',
    async (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const fb = document.getElementById('login-feedback');
      if (fb) {
        fb.classList.remove('hidden');
        fb.textContent = 'Opening Google authentication popup...';
      }
      if (!firebaseAuth || !signInWithPopupFn || !googleProvider) {
        if (fb) fb.textContent = 'Initializing Google Sign-In... please try again in a moment.';
        await initFirebaseClientAsync();
        if (!firebaseAuth || !signInWithPopupFn) {
          if (fb) fb.textContent = 'Google Sign-In is unavailable in this browser context. Use Email Sign In below.';
          return;
        }
      }
      try {
        await signInWithPopupFn(firebaseAuth, googleProvider);
        const data = await API.request('/api/auth/profile');
        API.setProfile(data.profile);
        if (fb) fb.textContent = `Signed in with Google as ${data.profile.fullName}.`;
      } catch (err) {
        if (fb) fb.textContent = err?.message || 'Google Sign-In was cancelled or blocked by popup settings.';
      }
    },
    true,
  );

  registerForm?.addEventListener(
    'submit',
    async (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const fullName = (document.getElementById('reg-name')?.value || '').trim();
      const email = (document.getElementById('reg-email')?.value || '').trim();
      const password = document.getElementById('reg-password')?.value || '';
      const confirmPassword = document.getElementById('reg-confirm-password')?.value || password;
      const college = (document.getElementById('reg-college')?.value || '').trim();
      const course = (document.getElementById('reg-course')?.value || '').trim();
      const yearOfStudy = (document.getElementById('reg-year')?.value || '').trim();
      const interestsRaw = (document.getElementById('reg-interests')?.value || '').trim();
      const goalsRaw = (document.getElementById('reg-goals')?.value || '').trim();
      const fb = document.getElementById('reg-feedback');

      if (fb) {
        fb.classList.remove('hidden');
        fb.textContent = 'Creating your MEDHYX neural profile...';
      }

      if (password !== confirmPassword) {
        if (fb) fb.textContent = 'Passwords do not match.';
        return;
      }

      const interests = interestsRaw
        ? interestsRaw.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
      const preferredGoals = goalsRaw
        ? goalsRaw.split(',').map((s) => s.trim()).filter(Boolean)
        : [];

      try {
        const data = await API.request('/api/auth/register', {
          method: 'POST',
          body: {
            fullName,
            email,
            password,
            confirmPassword,
            college,
            course,
            yearOfStudy,
            interests,
            preferredGoals,
          },
        });
        API.setProfile(data.profile);
        if (fb) fb.textContent = `Account initialized for ${data.profile.fullName}. All modules unlocked.`;
      } catch (err) {
        if (fb) fb.textContent = err.message || 'Registration failed.';
      }
    },
    true,
  );

  forgotForm?.addEventListener(
    'submit',
    async (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const email = (document.getElementById('forgot-email')?.value || '').trim();
      const fb = document.getElementById('forgot-feedback');
      if (fb) {
        fb.classList.remove('hidden');
        fb.textContent = 'Processing recovery request...';
      }
      try {
        const data = await API.request('/api/auth/forgot-password', {
          method: 'POST',
          body: { email },
        });
        if (fb) fb.textContent = data.message || 'Recovery request recorded.';
      } catch (err) {
        if (fb) fb.textContent = err.message || 'Please enter a valid email address.';
      }
    },
    true,
  );
}

API.onAuthChange(renderSignedInCardBanner);
window.MedhyxAuth = {
  signOut: handleSignOut,
  hydrateExistingSession,
};

function bootstrapAuth() {
  bindAuthForms();
  // Asynchronous non-blocking hydration so Three.js canvas starts instantaneously
  setTimeout(() => {
    hydrateExistingSession();
    initFirebaseClientAsync();
  }, 50);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrapAuth);
} else {
  bootstrapAuth();
}
