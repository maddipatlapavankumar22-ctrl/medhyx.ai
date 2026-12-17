import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import rateLimit from 'express-rate-limit';
import { authRouter } from './backend/src/routes/auth.ts';
import { learningRouter } from './backend/src/routes/learning.ts';
import { quizRouter } from './backend/src/routes/quiz.ts';
import { aiRouter } from './backend/src/routes/ai.ts';
import { toolsRouter } from './backend/src/routes/tools.ts';
import { goalPlannerRouter } from './backend/src/routes/goalPlanner.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env['PORT'] || 3000);

// Trust AI Studio / Cloud Run reverse proxy for Secure cookies and rate limiting
app.set('trust proxy', 1);

// Security headers (allowing preserved frontend CDN libraries, Google Fonts, WebGL, and Firebase popup)
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    frameguard: false,
  }),
);

// Same-origin / configured APP_URL CORS (never wildcard with credentials)
const allowedOrigins = new Set<string>(['http://localhost:3000', 'http://127.0.0.1:3000']);
if (process.env['APP_URL'] && process.env['APP_URL'] !== 'MY_APP_URL') {
  try {
    allowedOrigins.add(new URL(process.env['APP_URL']).origin);
  } catch {
    // Ignore malformed placeholder
  }
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin) || origin.endsWith('.run.app')) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
  }),
);

app.use(morgan('tiny'));
app.use(express.json({ limit: '2mb' }));

// Rate limiting on API endpoints
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment and try again.' },
});

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'AI rate limit reached. Please wait a few seconds before submitting another query.' },
});

app.use('/api', apiLimiter);
app.use('/api/ai', aiLimiter);

// Health check (no DB probe on startup; lightweight runtime check)
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'MEDHYX AI', timestamp: new Date().toISOString() });
});

// Modular REST API routes
app.use('/api/auth', authRouter);
app.use('/api/quiz', quizRouter);
app.use('/api/ai', aiRouter);
app.use('/api/planner', goalPlannerRouter);
app.use('/api', learningRouter);
app.use('/api', toolsRouter);

// API 404 handler
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Serve modular non-destructive frontend integration files
const integrationDir = path.resolve(__dirname, 'integration');
const frontendDir = path.resolve(__dirname, 'frontend');
const publicDir = path.resolve(__dirname, 'public');

app.use('/integration', express.static(integrationDir, { etag: true, maxAge: '0' }));
app.use('/assets', express.static(path.join(publicDir, 'assets')));
app.use(express.static(frontendDir, { index: false }));

// Serve preserved working copy of MEDHYX AI frontend at root and SPA fallback
app.get(['/', '/index.html', '/app', '/response'], (_req, res) => {
  res.sendFile(path.join(frontendDir, 'index.html'));
});

// Global error handler (sanitized, never leaks stack traces)
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    console.error('Unhandled Express error:', err);
    res.status(500).json({ error: 'An unexpected server error occurred.' });
  },
);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`MEDHYX AI full-stack server running on http://0.0.0.0:${PORT}`);
});
