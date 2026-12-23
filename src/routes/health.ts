import { Router } from 'express';
import { config } from '../config.js';
import type { DataStore } from '../store/types.js';

export function createHealthRouter(store: DataStore): Router {
  const router = Router();

  router.get('/', async (_req, res) => {
    const mem = process.memoryUsage();
    const instances = await store.listInstances().catch(() => []);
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
      instances: {
        total: instances.length,
        authorized: instances.filter((i) => i.state === 'authorized').length,
      },
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
