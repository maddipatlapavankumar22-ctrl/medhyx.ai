# MEDHYX AI — AI-Powered Knowledge Retention & Personalized Learning Prediction

MEDHYX AI is a full-stack academic learning platform built around the preserved 3D monochrome Three.js + GSAP ScrollTrigger + Lenis frontend.

## Architecture & Source Preservation
- `frontend/original/code for frontend.txt` — Untouched original frontend reference file.
- `frontend/index.html` — Working copy of the preserved frontend with minimal non-destructive hooks (`monochrome-overrides.css`, `window.__MEDHYX_CORE__`, and modular `/integration/*.js` scripts).
- `integration/` — Non-destructive frontend integration layer:
  - `monochrome-overrides.css` — Strict black/white/grey/transparent overrides (including Scene 6 Cosmic Goal Roadmap) + dedicated full-screen black AI Response Page styling.
  - `api.js` — Authenticated fetch client, XSS-safe Markdown renderer, URL validator, and Lenis-safe background scroll lock.
  - `auth.js` — Firebase Google Sign-In + PostgreSQL email/password authentication.
  - `response-page.js` — Full-screen independently scrollable AI Response Page (`overscroll-behavior: contain`) with X/Escape close restoring exact homepage scroll position, Recommended YouTube Videos, and Explore More Resources.
  - `chatbot.js`, `dashboard.js`, `learning.js`, `quiz.js`, `goals.js` — Full-stack module integrations across Dimensions 01–12 and Scene 6.
- `server.ts` & `backend/src/` — Node.js + Express + TypeScript REST API, Zod input validation, Helmet security headers, rate limiting, Gemini Interactions API with Google Search grounding, Ebbinghaus retention engine `R(t) = R₀ × e^(-t/S)`, and personalized learning prediction engine.
- `src/db/` — Cloud SQL (PostgreSQL) Drizzle ORM schema across all 16 tables (`profiles`, `subjects`, `learning_goals`, `study_sessions`, `learning_progress`, `quiz_attempts`, `quiz_questions`, `quiz_answers`, `retention_records`, `revision_schedule`, `chat_conversations`, `chat_messages`, `flashcards`, `student_notes`, `ai_recommendations`, `notifications`).
- `supabase/migrations/001_initial_schema.sql` — Reference SQL migration for PostgreSQL / Supabase deployments.

## Testing
Run unit tests for the retention engine, learning prediction engine, and URL resource validator:
```bash
npx tsx --test backend/tests/core-logic.test.ts
```
