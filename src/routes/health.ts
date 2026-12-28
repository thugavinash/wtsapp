import { Router } from 'express';
import { config } from '../config.js';
import type { DataStore } from '../store/types.js';

export function createHealthRouter(store: DataStore): Router {
  const router = Router();

  // Pure in-memory health response so uptime monitors (cron-job.org) burn 0 Supabase Log Ingestion/Egress!
  router.get('/', (_req, res) => {
    const mem = process.memoryUsage();
    res.json({
      status: 'ok',
      service: 'pingbox-whatsapp-gateway',
      storageMode: store.mode,
      env: config.nodeEnv,
      uptimeSec: Math.floor(process.uptime()),
      memoryMb: {
        rss: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
        heapUsed: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      },
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
