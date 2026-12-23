import type { Request, Response, NextFunction } from 'express';
import { config } from '../config.js';
import { generateToken, safeEqual } from '../crypto.js';
import type { BaileysManager } from '../baileys/manager.js';
import type { RateLimiter } from '../services/rateLimit.js';
import type { DataStore } from '../store/types.js';
import { mergeSettings } from '../utils.js';
import { DEFAULT_INSTANCE_SETTINGS } from '../types.js';

const PARTNER_RE = /^\/partner\/([a-zA-Z]+)\/([^/]+)\/?$/;

export function createPartnerApiMiddleware(deps: {
  store: DataStore;
  baileys: BaileysManager;
  limiter: RateLimiter;
}) {
  const { store, baileys, limiter } = deps;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const match = PARTNER_RE.exec(req.path);
    if (!match) {
      next();
      return;
    }

    const methodName = match[1];
    const token = decodeURIComponent(match[2]);

    if (!config.partnerToken || !safeEqual(config.partnerToken, token)) {
      res.status(401).json({ error: 'Invalid or unconfigured partnerToken' });
      return;
    }

    const rl = limiter.consume('partner:global');
    if (!rl.allowed) {
      res.status(429).json({ statusCode: 429, message: 'Too Many Requests' });
      return;
    }

    try {
      switch (methodName) {
        case 'getInstances': {
          const all = await store.listInstances(true);
          res.json(
            all.map((i) => ({
              idInstance: i.id,
              name: i.name,
              apiTokenInstance: i.apiToken,
              deleted: i.deleted,
              stateInstance: i.state,
              phone: i.phoneNumber,
              tariff: 'self-hosted',
              isFree: true,
              isPartner: true,
              isExpired: false,
            }))
          );
          return;
        }
        case 'createInstance': {
          const body = (req.body || {}) as Record<string, unknown>;
          const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : `Instance`;
          const settings = mergeSettings(DEFAULT_INSTANCE_SETTINGS, body);
          const created = await store.createInstance({
            name,
            apiToken: generateToken('pb_live_'),
            settings,
          });
          res.json({
            idInstance: created.id,
            typeInstance: 'whatsapp',
            apiTokenInstance: created.apiToken,
          });
          return;
        }
        case 'deleteInstanceAccount': {
          const idInstance = Number(req.body?.idInstance);
          if (!Number.isFinite(idInstance) || idInstance <= 0) {
            res.status(400).json({ error: 'idInstance is required' });
            return;
          }
          await baileys.stopSocket(idInstance);
          await Promise.all([
            store.clearOutgoingQueue(idInstance),
            store.clearNotifications(idInstance),
          ]);
          const ok = await store.softDeleteInstance(idInstance);
          res.json({ deleteInstanceAccount: ok });
          return;
        }
        default: {
          res.status(404).json({ error: `Unknown partner method: ${methodName}` });
          return;
        }
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Partner API error' });
    }
  };
}
