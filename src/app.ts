import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { config } from './config.js';
import type { BaileysManager } from './baileys/manager.js';
import { createAdminRouter } from './routes/adminApi.js';
import { createGreenApiMiddleware } from './routes/greenApi.js';
import { createHealthRouter } from './routes/health.js';
import { createPartnerApiMiddleware } from './routes/partnerApi.js';
import { AuditLogService } from './services/audit.js';
import type { OutgoingQueueService } from './services/queue.js';
import { RateLimiter } from './services/rateLimit.js';
import type { SchedulerService } from './services/scheduler.js';
import type { WebhookService } from './services/webhooks.js';
import type { DataStore } from './store/types.js';

export interface AppContext {
  store: DataStore;
  baileys: BaileysManager;
  webhooks: WebhookService;
  queue: OutgoingQueueService;
  scheduler?: SchedulerService;
  audit?: AuditLogService;
}

export function createApp(ctx: AppContext) {
  const app = express();
  const limiter = new RateLimiter(config.rateLimitRps);
  const adminLimiter = new RateLimiter(config.adminRateLimitRps);
  const audit = ctx.audit ?? new AuditLogService();

  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          connectSrc: ["'self'", 'ws:', 'wss:'],
          fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com'],
          frameAncestors: ["'none'"],
        },
      },
      referrerPolicy: { policy: 'same-origin' },
    })
  );

  // Restrict browser CORS to configured allowed origins (same-origin always allowed)
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        const normalized = origin.replace(/\/+$/, '');
        if (
          config.allowedOrigins.includes(normalized) ||
          (!config.isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized))
        ) {
          return callback(null, true);
        }
        return callback(null, false);
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  // Health check for Render / uptime monitors
  app.use('/health', createHealthRouter(ctx.store));

  // Green-API compatible instance endpoints (/waInstance{id}/{method}/{token})
  app.use(
    createGreenApiMiddleware({
      store: ctx.store,
      baileys: ctx.baileys,
      queue: ctx.queue,
      limiter,
    })
  );

  // Partner API (/partner/{method}/{partnerToken})
  app.use(
    createPartnerApiMiddleware({
      store: ctx.store,
      baileys: ctx.baileys,
      limiter,
      audit,
    })
  );

  // Rate-limit Admin dashboard API per IP
  app.use('/api', (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const rl = adminLimiter.consume(`admin:${ip}`);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(Math.ceil(rl.retryAfterMs / 1000)));
      res.status(429).json({ error: 'Too many requests — slow down' });
      return;
    }
    next();
  });

  // PINGBOX dashboard API (/api/*)
  app.use(
    '/api',
    createAdminRouter({
      store: ctx.store,
      baileys: ctx.baileys,
      webhooks: ctx.webhooks,
      queue: ctx.queue,
      scheduler: ctx.scheduler,
      audit,
    })
  );

  // Serve built React frontend (web/dist) when available
  const webDist = path.resolve('web', 'dist');
  if (fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.use((req, res, next) => {
      if (
        req.method === 'GET' &&
        !req.path.startsWith('/api') &&
        !req.path.startsWith('/waInstance') &&
        !req.path.startsWith('/partner') &&
        !req.path.startsWith('/health')
      ) {
        res.sendFile(path.join(webDist, 'index.html'));
        return;
      }
      next();
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({
        name: 'PINGBOX WhatsApp Gateway',
        status: 'online',
        hint: 'Run `npm run build` to build and serve the dashboard UI.',
        health: '/health',
      });
    });
  }

  // Error handler — return 400 for malformed JSON, never leak stack traces in production
  app.use((err: Error & { type?: string; status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON request body' });
      return;
    }
    const status = err.status && err.status >= 400 && err.status < 500 ? err.status : 500;
    res.status(status).json({
      error: config.isProd && status === 500 ? 'Internal server error' : err.message,
    });
  });

  return app;
}
