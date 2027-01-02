import http from 'node:http';
import { WebSocketServer } from 'ws';
import { createApp } from './app.js';
import { BaileysManager } from './baileys/manager.js';
import { config } from './config.js';
import { safeEqual } from './crypto.js';
import { logger } from './logger.js';
import { AuditLogService } from './services/audit.js';
import { OutgoingQueueService } from './services/queue.js';
import { SchedulerService } from './services/scheduler.js';
import { WebhookService } from './services/webhooks.js';
import { createStore } from './store/index.js';

const WS_QR_RE = /^\/waInstance(\d+)\/scanqrcode\/([^/]+)\/?$/;

async function main() {
  const store = createStore();
  await store.init();

  const audit = new AuditLogService();
  const webhooks = new WebhookService(store);
  const baileys = new BaileysManager(store, webhooks);
  const queue = new OutgoingQueueService(store, baileys, webhooks);
  const scheduler = new SchedulerService(store, queue, webhooks);

  const app = createApp({ store, baileys, webhooks, queue, scheduler, audit });
  const server = http.createServer(app);

  // Green-API compatible WebSocket QR stream: WSS /waInstance{id}/scanqrcode/{token}
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', async (req, socket, head) => {
    const pathname = (req.url || '').split('?')[0];
    const match = WS_QR_RE.exec(pathname);
    if (!match) {
      socket.destroy();
      return;
    }
    const instanceId = Number(match[1]);
    const token = decodeURIComponent(match[2]);
    const inst = await store.getInstance(instanceId).catch(() => null);
    if (!inst || !safeEqual(inst.apiToken, token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      if (inst.state === 'authorized') {
        ws.send(JSON.stringify({ type: 'alreadyLogged', message: 'Instance is already authorized' }));
        ws.close();
        return;
      }
      const unsub = baileys.subscribeQr(instanceId, (payload) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify(payload));
        }
      });
      void baileys.startInstance(instanceId).catch((err) => {
        logger.error({ instanceId, err }, 'Failed starting socket for QR stream');
      });
      ws.on('close', unsub);
    });
  });

  webhooks.start();
  queue.start();
  scheduler.start();

  server.listen(config.port, () => {
    logger.info(
      {
        port: config.port,
        storageMode: store.mode,
        baseUrl: config.publicBaseUrl,
        adminKeyProtected: Boolean(config.adminApiKey),
      },
      'PINGBOX Signal OS server listening'
    );
  });

  // Restore previously paired WhatsApp sessions from encrypted DB store
  void baileys.bootAuthorizedInstances().catch((err) => {
    logger.error({ err }, 'Error booting authorized instances');
  });

  const shutdown = async (sig: string) => {
    logger.info({ sig }, 'Shutting down gracefully...');
    webhooks.stop();
    queue.stop();
    scheduler.stop();
    await baileys.shutdownAll();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 8000).unref();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ err }, 'Fatal startup failure');
  process.exit(1);
});
