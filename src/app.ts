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
import type { OutgoingQueueService } from './services/queue.js';
import { RateLimiter } from './services/rateLimit.js';
import type { WebhookService } from './services/webhooks.js';
import type { DataStore } from './store/types.js';

export interface AppContext {
  store: DataStore;
  baileys: BaileysManager;
  webhooks: WebhookService;
  queue: OutgoingQueueService;
}

export function createApp(ctx: AppContext) {
  const app = express();
  const limiter = new RateLimiter(config.rateLimitRps);

  app.set('trust proxy', 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          connectSrc: ["'self'", 'ws:', 'wss:', 'http:', 'https:'],
          fontSrc: ["'self'", 'data:'],
        },
      },
    })
  );
  app.use(cors());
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
    })
  );

  // PINGBOX dashboard API (/api/*)
  app.use(
    '/api',
    createAdminRouter({
      store: ctx.store,
      baileys: ctx.baileys,
      webhooks: ctx.webhooks,
      queue: ctx.queue,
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
        hint: 'Run `npm run build` to build and serve the Signal OS dashboard UI.',
        health: '/health',
      });
    });
  }

  // Error handler (never leak stack traces in production)
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({
      error: config.isProd ? 'Internal server error' : err.message,
    });
  });

  return app;
}
