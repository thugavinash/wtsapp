import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

process.env.NODE_ENV = 'test';
process.env.STORAGE_MODE = 'local';
process.env.ADMIN_API_KEY = 'test-admin-secret-12345';
process.env.PARTNER_TOKEN = 'test-partner-secret-12345';
process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.RATE_LIMIT_RPS = '100';
process.env.ADMIN_RATE_LIMIT_RPS = '200';

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pingbox-test-'));
process.env.LOCAL_DATA_DIR = tmpDir;

const { createApp } = await import('../src/app.js');
const { BaileysManager } = await import('../src/baileys/manager.js');
const { decryptString, encryptString } = await import('../src/crypto.js');
const { MessageBurstDebouncer } = await import('../src/services/burstDebounce.js');
const { OutgoingQueueService } = await import('../src/services/queue.js');
const { RateLimiter } = await import('../src/services/rateLimit.js');
const { computeNextDailyRun, parseRssItems } = await import('../src/services/scheduler.js');
const { WebhookService } = await import('../src/services/webhooks.js');
const { LocalStore } = await import('../src/store/localStore.js');
const {
  assertSafeHttpUrl,
  chatIdToJid,
  createSessionCookieValue,
  evaluateAutomationFilter,
  isPrivateOrReservedIp,
  isWithinQuietHours,
  jidToChatId,
  mergeSettings,
  signWebhookPayload,
  verifySessionCookieValue,
} = await import('../src/utils.js');
const { DEFAULT_INSTANCE_SETTINGS } = await import('../src/types.js');

describe('Core utilities & security', () => {
  it('encrypts and decrypts AES-256-GCM auth payloads cleanly', () => {
    const secret = JSON.stringify({ creds: { me: { id: '919876543210@s.whatsapp.net' } } });
    const enc = encryptString(secret);
    assert.notEqual(enc, secret);
    assert.equal(enc.split(':').length, 3);
    assert.equal(decryptString(enc), secret);
  });

  it('normalizes Green-API chatId and Baileys JIDs accurately', () => {
    assert.equal(chatIdToJid('919876543210@c.us'), '919876543210@s.whatsapp.net');
    assert.equal(chatIdToJid('120363043968066561@g.us'), '120363043968066561@g.us');
    assert.equal(jidToChatId('919876543210:12@s.whatsapp.net'), '919876543210@c.us');
    assert.equal(jidToChatId('120363043968066561@g.us'), '120363043968066561@g.us');
  });

  it('clamps delaySendMessagesMilliseconds >= 500ms', () => {
    const updated = mergeSettings(DEFAULT_INSTANCE_SETTINGS, { delaySendMessagesMilliseconds: 100 });
    assert.equal(updated.delaySendMessagesMilliseconds, 500);
  });

  it('blocks internal SSRF hosts when allowLocal is false', () => {
    assert.throws(() => assertSafeHttpUrl('http://127.0.0.1:8080/hook', false));
    assert.throws(() => assertSafeHttpUrl('http://169.254.169.254/latest/meta-data', false));
    assert.doesNotThrow(() => assertSafeHttpUrl('https://n8n.example.com/webhook/wa', false));
  });

  it('enforces per-instance rate limit', () => {
    const rl = new RateLimiter(2);
    assert.equal(rl.consume('a').allowed, true);
    assert.equal(rl.consume('a').allowed, true);
    assert.equal(rl.consume('a').allowed, false);
    assert.equal(rl.consume('b').allowed, true);
  });

  it('evaluates automationMode, ignoreGroups & pausedChats accurately', () => {
    const base = { ...DEFAULT_INSTANCE_SETTINGS };
    // ignoreGroups
    const noGrp = mergeSettings(base, { ignoreGroups: 'yes' });
    assert.equal(evaluateAutomationFilter(noGrp, '120363000111@g.us', 'incomingMessageReceived').allowed, false);
    assert.equal(evaluateAutomationFilter(noGrp, '919876543210@c.us', 'incomingMessageReceived').allowed, true);
    // allowlist
    const allow = mergeSettings(base, { automationMode: 'allowlist', automationAllowlist: ['919876543210'] });
    assert.equal(evaluateAutomationFilter(allow, '919876543210@c.us', 'incomingMessageReceived').allowed, true);
    assert.equal(evaluateAutomationFilter(allow, '919000000000@c.us', 'incomingMessageReceived').allowed, false);
    // blocklist
    const block = mergeSettings(base, { automationMode: 'blocklist', automationBlocklist: ['919000000000@c.us'] });
    assert.equal(evaluateAutomationFilter(block, '919000000000@c.us', 'incomingMessageReceived').allowed, false);
    assert.equal(evaluateAutomationFilter(block, '919876543210@c.us', 'incomingMessageReceived').allowed, true);
    // pausedChats always wins even in allowlist
    const paused = mergeSettings(allow, { pausedChats: ['919876543210@c.us'] });
    assert.equal(evaluateAutomationFilter(paused, '919876543210@c.us', 'incomingMessageReceived').reason, 'chat_paused');
    // system state events are never filtered
    assert.equal(evaluateAutomationFilter(paused, undefined, 'stateInstanceChanged').allowed, true);
    assert.equal(
      chatIdToJid('120363302448066246@newsletter'),
      '120363302448066246@newsletter'
    );
    assert.deepEqual(
      evaluateAutomationFilter(DEFAULT_INSTANCE_SETTINGS, '120363302448066246@newsletter', 'incomingMessageReceived'),
      { allowed: false, reason: 'newsletter_ignored' }
    );
    assert.deepEqual(
      evaluateAutomationFilter(DEFAULT_INSTANCE_SETTINGS, '919999999999@broadcast', 'incomingMessageReceived'),
      { allowed: false, reason: 'broadcast_ignored' }
    );
  });

  it('batches rapid back-to-back incoming messages into one combined webhook burst', async () => {
    const flushed: Array<{ idMessage: string; combinedText: string; texts: string[] }> = [];
    const debouncer = new MessageBurstDebouncer((b) => {
      flushed.push(b);
    }, { debounceMs: 80, maxWaitMs: 220 });

    const senderData = {
      chatId: '919876543210@c.us',
      sender: '919876543210@c.us',
      senderName: 'Avinash',
      chatName: 'Avinash',
    };
    debouncer.enqueue(1101, { idMessage: 'M1', text: 'hi', senderData });
    await new Promise((r) => setTimeout(r, 35));
    debouncer.enqueue(1101, { idMessage: 'M2', text: 'em chestunnav', senderData });
    await new Promise((r) => setTimeout(r, 35));
    debouncer.enqueue(1101, { idMessage: 'M3', text: 'call cheyava', senderData });
    await new Promise((r) => setTimeout(r, 35));
    debouncer.enqueue(1101, { idMessage: 'M4', text: 'urgent', senderData });
    await new Promise((r) => setTimeout(r, 150));

    assert.equal(flushed.length, 1);
    assert.equal(flushed[0].idMessage, 'M4');
    assert.equal(flushed[0].texts.length, 4);
    assert.equal(flushed[0].combinedText, 'hi\nem chestunnav\ncall cheyava\nurgent');

    // Manual reply cancels pending burst
    debouncer.enqueue(1101, { idMessage: 'M5', text: 'waiting', senderData });
    debouncer.cancelChat(1101, '919876543210@c.us');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(flushed.length, 1);

    // Media/non-text flushes pending burst immediately
    debouncer.enqueue(1101, { idMessage: 'M6', text: 'see this pic', senderData });
    debouncer.flushChat(1101, '919876543210@c.us');
    assert.equal(flushed.length, 2);
    assert.equal(flushed[1].combinedText, 'see this pic');
  });
});

describe('HTTP Gateway Integration (Admin + Partner + Green-API)', () => {
  let server: http.Server;
  let baseUrl = '';
  let store: InstanceType<typeof LocalStore>;
  let webhooks: InstanceType<typeof WebhookService>;
  let instId = 0;
  let instToken = '';

  before(async () => {
    store = new LocalStore(tmpDir);
    await store.init();
    webhooks = new WebhookService(store);
    const baileys = new BaileysManager(store, webhooks);
    const queue = new OutgoingQueueService(store, baileys, webhooks);
    const app = createApp({ store, baileys, webhooks, queue });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  it('returns healthy status from /health', async () => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as { status: string; storageMode: string };
    assert.equal(json.status, 'ok');
    assert.equal(json.storageMode, 'local');
  });

  it('rejects unauthenticated /api/overview calls', async () => {
    const res = await fetch(`${baseUrl}/api/overview`);
    assert.equal(res.status, 401);
  });

  it('creates an instance via Partner API and rejects invalid token', async () => {
    const bad = await fetch(`${baseUrl}/partner/createInstance/wrong`, { method: 'POST' });
    assert.equal(bad.status, 401);

    const ok = await fetch(`${baseUrl}/partner/createInstance/test-partner-secret-12345`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test Bot', delaySendMessagesMilliseconds: 2500 }),
    });
    assert.equal(ok.status, 200);
    const data = (await ok.json()) as { idInstance: number; apiTokenInstance: string; typeInstance: string };
    assert.ok(data.idInstance >= 1101);
    assert.equal(data.typeInstance, 'whatsapp');
    instId = data.idInstance;
    instToken = data.apiTokenInstance;
  });

  it('handles Green-API getStateInstance, setSettings, sendMessage, queue & polling', async () => {
    const stRes = await fetch(`${baseUrl}/waInstance${instId}/getStateInstance/${instToken}`);
    assert.equal(stRes.status, 200);
    assert.deepEqual(await stRes.json(), { stateInstance: 'notAuthorized' });

    const setRes = await fetch(`${baseUrl}/waInstance${instId}/setSettings/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ delaySendMessagesMilliseconds: 3500, incomingWebhook: 'yes' }),
    });
    assert.deepEqual(await setRes.json(), { saveSettings: true });

    const sendRes = await fetch(`${baseUrl}/waInstance${instId}/sendMessage/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: '919876543210@c.us', message: 'Hello n8n!' }),
    });
    assert.equal(sendRes.status, 200);
    const sent = (await sendRes.json()) as { idMessage: string };
    assert.match(sent.idMessage, /^3EB0/);

    const qCount = await fetch(`${baseUrl}/waInstance${instId}/getMessagesCount/${instToken}`);
    assert.deepEqual(await qCount.json(), { messagesCount: 1 });

    // Journal contains queued message
    const histRes = await fetch(`${baseUrl}/waInstance${instId}/getChatHistory/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: '919876543210@c.us', count: 10 }),
    });
    const hist = (await histRes.json()) as Array<{ textMessage: string; statusMessage: string }>;
    assert.equal(hist.length, 1);
    assert.equal(hist[0].textMessage, 'Hello n8n!');
    assert.equal(hist[0].statusMessage, 'queued');

    // Clear queue
    const clrRes = await fetch(`${baseUrl}/waInstance${instId}/clearMessagesQueue/${instToken}`);
    assert.deepEqual(await clrRes.json(), { isCleared: true, clearedCount: 1 });

    // Push + poll + delete notification
    const inst = await store.getInstance(instId);
    assert.ok(inst);
    await webhooks.dispatch(inst, 'incomingMessageReceived', { idMessage: 'IN1' });

    const pollRes = await fetch(`${baseUrl}/waInstance${instId}/receiveNotification/${instToken}`);
    const note = (await pollRes.json()) as { receiptId: number; body: { typeWebhook: string } };
    assert.equal(note.body.typeWebhook, 'incomingMessageReceived');

    const delRes = await fetch(
      `${baseUrl}/waInstance${instId}/deleteNotification/${instToken}/${note.receiptId}`,
      { method: 'DELETE' }
    );
    assert.deepEqual(await delRes.json(), { result: true });

    const emptyRes = await fetch(`${baseUrl}/waInstance${instId}/receiveNotification/${instToken}`);
    assert.equal(await emptyRes.json(), null);
  });

  it('serves authenticated /api/overview with instance & stats', async () => {
    const res = await fetch(`${baseUrl}/api/overview`, {
      headers: { 'X-Admin-Key': 'test-admin-secret-12345' },
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as { instances: unknown[]; storageMode: string };
    assert.equal(data.storageMode, 'local');
    assert.equal(data.instances.length, 1);
  });

  it('rejects wrong instance token with 401', async () => {
    const res = await fetch(`${baseUrl}/waInstance${instId}/getStateInstance/bad_token`);
    assert.equal(res.status, 401);
  });

  it('supports uploadFile, media fetch, path traversal guard, downloadFile & self-URL sendFileByUrl', async () => {
    const upRes = await fetch(`${baseUrl}/waInstance${instId}/uploadFile/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'hello.txt',
        mimeType: 'text/plain',
        base64: Buffer.from('PINGBOX MEDIA OK').toString('base64'),
      }),
    });
    assert.equal(upRes.status, 200);
    const { urlFile } = (await upRes.json()) as { urlFile: string };
    assert.match(urlFile, new RegExp(`/waInstance${instId}/media/`));

    // Fetch uploaded file bytes via local server using path portion
    const parsedUrl = new URL(urlFile);
    const mediaRes = await fetch(`${baseUrl}${parsedUrl.pathname}`);
    assert.equal(mediaRes.status, 200);
    assert.equal(await mediaRes.text(), 'PINGBOX MEDIA OK');

    // Path traversal / cross-instance access must be blocked
    const badPath = await fetch(`${baseUrl}/waInstance${instId}/media/${instToken}/9999/secret.txt`);
    assert.equal(badPath.status, 403);

    // sendFileByUrl accepts our own uploadFile URL without SSRF self-blocking
    const sfRes = await fetch(`${baseUrl}/waInstance${instId}/sendFileByUrl/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: '919876543210@c.us', urlFile, fileName: 'hello.txt' }),
    });
    assert.equal(sfRes.status, 200);
    const sfData = (await sfRes.json()) as { idMessage: string };
    assert.match(sfData.idMessage, /^3EB0/);

    // downloadFile resolves stored incoming media message
    await store.upsertMessage({
      instanceId: instId,
      messageId: 'MEDIA_IN_1',
      chatId: '919876543210@c.us',
      direction: 'incoming',
      messageType: 'imageMessage',
      textContent: 'sample',
      mediaUrl: `${instId}/uploads/test.txt`,
      mediaMime: 'text/plain',
      status: 'received',
      timestampSec: Math.floor(Date.now() / 1000),
    });
    const dlRes = await fetch(`${baseUrl}/waInstance${instId}/downloadFile/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: '919876543210@c.us', idMessage: 'MEDIA_IN_1' }),
    });
    assert.equal(dlRes.status, 200);
    const dlData = (await dlRes.json()) as { downloadUrl: string };
    assert.match(dlData.downloadUrl, /media\//);
  });

  it('tracks state history, calls journal, status stats & returns 501 for legacy buttons', async () => {
    await store.recordStateChange(instId, 'authorized', 'test_connect');
    const stHist = await fetch(`${baseUrl}/waInstance${instId}/getStateInstanceHistory/${instToken}`);
    assert.equal(stHist.status, 200);
    const stRows = (await stHist.json()) as Array<{ state: string }>;
    assert.equal(stRows[0].state, 'authorized');

    await store.upsertCall({
      instanceId: instId,
      callId: 'CALL_1',
      chatId: '919876543210@c.us',
      direction: 'incoming',
      status: 'offer',
      isVideo: false,
      timestampSec: Math.floor(Date.now() / 1000),
    });
    const callsRes = await fetch(`${baseUrl}/waInstance${instId}/lastIncomingCalls/${instToken}`);
    assert.equal(callsRes.status, 200);
    const calls = (await callsRes.json()) as Array<{ callId: string }>;
    assert.equal(calls[0].callId, 'CALL_1');

    await store.upsertMessage({
      instanceId: instId,
      messageId: 'ST_1',
      chatId: 'status@broadcast',
      direction: 'outgoing',
      messageType: 'textMessage',
      textContent: 'Story!',
      status: 'sent',
      timestampSec: Math.floor(Date.now() / 1000),
    });
    await store.upsertStatusStat({
      instanceId: instId,
      messageId: 'ST_1',
      viewerChatId: '919876543210@c.us',
      status: 'read',
      timestampSec: Math.floor(Date.now() / 1000),
    });
    const stStat = await fetch(`${baseUrl}/waInstance${instId}/getStatusStatistic/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idMessage: 'ST_1' }),
    });
    assert.equal(stStat.status, 200);
    const statJson = (await stStat.json()) as { totalRead: number; totalDelivered: number };
    assert.equal(statJson.totalRead, 1);
    assert.equal(statJson.totalDelivered, 1);

    const outStatuses = await fetch(`${baseUrl}/waInstance${instId}/getOutgoingStatuses/${instToken}`);
    assert.equal(((await outStatuses.json()) as unknown[]).length, 1);

    const btnRes = await fetch(`${baseUrl}/waInstance${instId}/sendInteractiveButtons/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(btnRes.status, 501);
  });

  it('validates new profile, group, presence & reaction endpoints', async () => {
    const r1 = await fetch(`${baseUrl}/waInstance${instId}/setPresence/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: '919876543210@c.us', presence: 'invalid' }),
    });
    assert.equal(r1.status, 400);

    const r2 = await fetch(`${baseUrl}/waInstance${instId}/sendReaction/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: '919876543210@c.us' }),
    });
    assert.equal(r2.status, 400);

    const r3 = await fetch(`${baseUrl}/waInstance${instId}/setProfilePicture/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(r3.status, 400);

    const r4 = await fetch(`${baseUrl}/waInstance${instId}/updateGroupSettings/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(r4.status, 400);
  });

  it('shows synced WhatsApp contacts/chats in Inbox and excludes status@broadcast', async () => {
    await store.upsertContacts([
      {
        instanceId: instId,
        chatId: '919000111222@c.us',
        name: 'Synced Friend',
        isGroup: false,
        updatedAt: new Date().toISOString(),
      },
      {
        instanceId: instId,
        chatId: '1203630999888@g.us',
        name: 'Synced Group',
        isGroup: true,
        updatedAt: new Date().toISOString(),
      },
    ]);
    const chatsRes = await fetch(`${baseUrl}/api/instances/${instId}/chats`, {
      headers: { 'X-Admin-Key': 'test-admin-secret-12345' },
    });
    assert.equal(chatsRes.status, 200);
    const chats = (await chatsRes.json()) as Array<{ chatId: string; name: string; messageCount: number; lastTimestampSec: number }>;
    assert.ok(chats.some((c) => c.chatId === '919000111222@c.us' && c.name === 'Synced Friend'));
    assert.ok(chats.some((c) => c.chatId === '1203630999888@g.us' && c.name === 'Synced Group'));
    assert.ok(!chats.some((c) => c.chatId === 'status@broadcast'));
    // Real conversations with messages must ALWAYS sort strictly before zero-message contacts
    const firstZeroIdx = chats.findIndex((c) => c.messageCount === 0);
    const lastRealIdx = chats.reduce((acc, c, i) => (c.messageCount > 0 ? i : acc), -1);
    assert.ok(lastRealIdx >= 0 && firstZeroIdx > lastRealIdx);
    assert.equal(chats[firstZeroIdx].lastTimestampSec, 0);

    // Subsequent null-name contact update must NOT erase existing name
    await store.upsertContacts([
      {
        instanceId: instId,
        chatId: '919000111222@c.us',
        name: null,
        isGroup: false,
        updatedAt: new Date().toISOString(),
      },
    ]);
    const cAfter = await store.getContact(instId, '919000111222@c.us');
    assert.equal(cAfter?.name, 'Synced Friend');
  });

  it('returns URL-encoded chat messages and cleans queue/notifications on instance delete', async () => {
    const msgsRes = await fetch(
      `${baseUrl}/api/instances/${instId}/chats/${encodeURIComponent('919876543210@c.us')}/messages`,
      { headers: { 'X-Admin-Key': 'test-admin-secret-12345' } }
    );
    assert.equal(msgsRes.status, 200);
    const msgs = (await msgsRes.json()) as Array<{ chatId: string }>;
    assert.ok(msgs.length >= 1);

    // Enqueue a job & notification then delete the instance — both must be cleared
    await fetch(`${baseUrl}/waInstance${instId}/sendMessage/${instToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chatId: '919876543210@c.us', message: 'Before delete' }),
    });
    const inst = await store.getInstance(instId);
    assert.ok(inst);
    await webhooks.dispatch(inst, 'incomingMessageReceived', { idMessage: 'DEL_TEST' });

    const delRes = await fetch(`${baseUrl}/api/instances/${instId}`, {
      method: 'DELETE',
      headers: { 'X-Admin-Key': 'test-admin-secret-12345' },
    });
    assert.equal(delRes.status, 200);
    assert.deepEqual(await delRes.json(), { deleted: true });
    assert.equal((await store.listPendingQueue(instId)).length, 0);
    assert.equal(await store.countNotifications(instId), 0);
  });

  it('applies exponential retry backoff when a queued send fails', async () => {
    const created = await store.createInstance({ name: 'Retry Test', apiToken: 'pb_retry_tok' });
    const job = await store.enqueueOutgoing({
      instanceId: created.id,
      jobType: 'sendMessage',
      chatId: '919876543210@c.us',
      payload: { chatId: '919876543210@c.us', message: 'Will fail disconnected' },
      messageId: '3EB0RETRYTEST01',
      scheduledAt: new Date(Date.now() - 1000).toISOString(),
    });
    const beforeMs = Date.now();
    // LocalStore + unconnected BaileysManager throws inside drain()
    const webhooksLocal = new WebhookService(store);
    const baileysLocal = new BaileysManager(store, webhooksLocal);
    const queueLocal = new OutgoingQueueService(store, baileysLocal, webhooksLocal);
    await queueLocal.drain();

    const pending = await store.listPendingQueue(created.id);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].id, job.id);
    assert.equal(pending[0].attempts, 1);
    assert.ok(Date.parse(pending[0].scheduledAt) >= beforeMs + 4000);
  });

  it('toggles per-chat pause/resume via admin API and skips paused webhooks', async () => {
    const created = await store.createInstance({ name: 'Filter Bot', apiToken: 'pb_flt_tok' });
    const pauseRes = await fetch(
      `${baseUrl}/api/instances/${created.id}/chats/${encodeURIComponent('919111222333@c.us')}/automation`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Key': 'test-admin-secret-12345' },
        body: JSON.stringify({ action: 'pause' }),
      }
    );
    assert.equal(pauseRes.status, 200);
    const afterPause = (await pauseRes.json()) as { settings: { pausedChats: string[] } };
    assert.deepEqual(afterPause.settings.pausedChats, ['919111222333@c.us']);

    // Dispatch incoming message from paused chat -> must NOT enter polling queue
    const instPaused = await store.getInstance(created.id);
    assert.ok(instPaused);
    await webhooks.dispatch(instPaused, 'incomingMessageReceived', {
      senderData: { chatId: '919111222333@c.us' },
      idMessage: 'SKIP_ME',
    });
    assert.equal(await store.countNotifications(created.id), 0);

    // Resume chat -> incoming message MUST enter polling queue
    await fetch(
      `${baseUrl}/api/instances/${created.id}/chats/${encodeURIComponent('919111222333@c.us')}/automation`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Key': 'test-admin-secret-12345' },
        body: JSON.stringify({ action: 'resume' }),
      }
    );
    const instResumed = await store.getInstance(created.id);
    assert.ok(instResumed);
    await webhooks.dispatch(instResumed, 'incomingMessageReceived', {
      senderData: { chatId: '919111222333@c.us' },
      idMessage: 'ALLOW_ME',
    });
    // Re-emitting the exact same idMessage must be deduplicated (never double-reply!)
    await webhooks.dispatch(instResumed, 'incomingMessageReceived', {
      senderData: { chatId: '919111222333@c.us' },
      idMessage: 'ALLOW_ME',
    });
    assert.equal(await store.countNotifications(created.id), 1);

    // Resume chat -> must ALSO clear active pausedUntil auto-pause timer
    await store.updateInstanceSettings(
      created.id,
      mergeSettings(instResumed.settings, {
        pausedUntil: { '919111222333@c.us': Date.now() + 30 * 60_000 },
      })
    );
    await fetch(
      `${baseUrl}/api/instances/${created.id}/chats/${encodeURIComponent('919111222333@c.us')}/automation`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Key': 'test-admin-secret-12345' },
        body: JSON.stringify({ action: 'resume' }),
      }
    );
    const instAfterAutoResume = await store.getInstance(created.id);
    assert.equal(instAfterAutoResume?.settings.pausedUntil?.['919111222333@c.us'], undefined);
  });

  it('hardens SSRF IPv4/IPv6 checks, HMAC signing, session cookies, quiet hours & auto-pause', () => {
    assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
    assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
    assert.equal(isPrivateOrReservedIp('fe80::1'), true);
    assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
    assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
    // Cloud metadata always blocked even when allowLocal=true
    assert.throws(() => assertSafeHttpUrl('http://169.254.169.254/latest/meta-data/', true));

    const sig1 = signWebhookPayload('mysecret', 1700000000, '{"hello":"world"}');
    const sig2 = signWebhookPayload('mysecret', 1700000000, '{"hello":"world"}');
    const sigBad = signWebhookPayload('wrong', 1700000000, '{"hello":"world"}');
    assert.ok(sig1.startsWith('sha256='));
    assert.equal(sig1, sig2);
    assert.notEqual(sig1, sigBad);

    const cookie = createSessionCookieValue('admin-secret-xyz', 60);
    assert.equal(verifySessionCookieValue('admin-secret-xyz', cookie), true);
    assert.equal(verifySessionCookieValue('other-secret', cookie), false);
    assert.equal(verifySessionCookieValue('admin-secret-xyz', cookie + 'x'), false);

    // Quiet hours: 22:00 -> 08:00 UTC
    const quietSettings = mergeSettings(
      {
        webhookUrl: '',
        webhookUrlToken: '',
        delaySendMessagesMilliseconds: 3000,
        markIncomingMessagesReaded: 'no',
        incomingWebhook: 'yes',
        outgoingWebhook: 'yes',
        outgoingMessageWebhook: 'yes',
        outgoingAPIMessageWebhook: 'no',
        stateWebhook: 'yes',
        editedMessageWebhook: 'yes',
        deletedMessageWebhook: 'no',
        incomingCallWebhook: 'no',
        automationMode: 'all',
        ignoreGroups: 'no',
        automationAllowlist: [],
        automationBlocklist: [],
        pausedChats: [],
        autoPauseOnManualReply: 'yes',
        autoPauseDurationMinutes: 30,
        pausedUntil: {},
        dailyMessageLimit: 0,
        quietHoursEnabled: 'yes',
        quietHoursStart: '22:00',
        quietHoursEnd: '08:00',
        quietHoursTz: 'UTC',
        disconnectAlertUrl: '',
      },
      {}
    );
    assert.equal(isWithinQuietHours(quietSettings, new Date('2026-12-25T23:30:00Z')), true);
    assert.equal(isWithinQuietHours(quietSettings, new Date('2026-12-25T07:59:00Z')), true);
    assert.equal(isWithinQuietHours(quietSettings, new Date('2026-12-25T12:00:00Z')), false);

    // Auto-pause pausedUntil overrides incoming automation
    const now = Date.now();
    const autoPausedSettings = mergeSettings(quietSettings, {
      quietHoursEnabled: 'no',
      pausedUntil: { '919876543210@c.us': now + 60_000 },
    });
    assert.deepEqual(
      evaluateAutomationFilter(autoPausedSettings, '919876543210@c.us', 'incomingMessageReceived', now),
      { allowed: false, reason: 'auto_paused_manual_reply' }
    );
  });

  it('supports HttpOnly cookie login, token rotation, daily cap, audit log & brute-force lockout', async () => {
    // 1. Login with valid key -> sets HttpOnly SameSite=Strict cookie
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'test-admin-secret-12345' }),
    });
    assert.equal(loginRes.status, 200);
    const setCookie = loginRes.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('pingbox_session='));
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Strict'));
    const cookieHeader = setCookie.split(';')[0];

    // 2. Access protected route with cookie only (no X-Admin-Key)
    const statusRes = await fetch(`${baseUrl}/api/audit`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(statusRes.status, 200);
    const auditRows = (await statusRes.json()) as Array<{ action: string }>;
    assert.ok(auditRows.some((r) => r.action === 'login_ok'));

    // 3. Malformed JSON returns 400 instead of 500
    const badJson = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);

    // 4. Token rotation invalidates old token and enables new token
    const inst = await store.createInstance({ name: 'Rotate Me', apiToken: 'pb_old_tok_123' });
    const rotRes = await fetch(`${baseUrl}/api/instances/${inst.id}/rotate-token`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(rotRes.status, 200);
    const rotJson = (await rotRes.json()) as { apiToken: string };
    assert.notEqual(rotJson.apiToken, 'pb_old_tok_123');
    const oldCheck = await fetch(`${baseUrl}/waInstance${inst.id}/getStateInstance/pb_old_tok_123`);
    assert.equal(oldCheck.status, 401);
    const newCheck = await fetch(`${baseUrl}/waInstance${inst.id}/getStateInstance/${rotJson.apiToken}`);
    assert.equal(newCheck.status, 200);

    // 5. Daily outgoing message cap blocks sending once reached
    await fetch(`${baseUrl}/api/instances/${inst.id}/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ dailyMessageLimit: 1 }),
    });
    const send1 = await fetch(`${baseUrl}/api/instances/${inst.id}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ chatId: '919876543210@c.us', message: 'First ok' }),
    });
    assert.equal(send1.status, 200);
    const send2 = await fetch(`${baseUrl}/api/instances/${inst.id}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
      body: JSON.stringify({ chatId: '919876543210@c.us', message: 'Second blocked' }),
    });
    assert.equal(send2.status, 400);

    // 6. Webhook retries canceled on delete
    await store.createWebhookDelivery({
      instanceId: inst.id,
      webhookType: 'incomingMessageReceived',
      targetUrl: 'https://example.com/hook',
      payload: { test: true },
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    await fetch(`${baseUrl}/api/instances/${inst.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader },
    });
    const delivs = await store.listWebhookDeliveries(inst.id);
    assert.equal(delivs[0]?.status, 'failed');

    // 7. Brute-force lockout kicks in after 5 failed logins (429)
    let lastStatus = 0;
    for (let i = 0; i < 6; i++) {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'wrong-key-' + i }),
      });
      lastStatus = r.status;
    }
    assert.equal(lastStatus, 429);
  });

  it('merges duplicate @lid and @c.us chats and history into one unified conversation', async () => {
    const inst = await store.createInstance({ name: 'LID Merge Bot', apiToken: 'pb_lid_tok' });
    await store.upsertContacts([
      {
        instanceId: inst.id,
        chatId: '916305915925@c.us',
        name: 'Avinash',
        lid: '16192479723771@lid',
        isGroup: false,
        updatedAt: new Date().toISOString(),
      },
    ]);
    await store.upsertMessages([
      {
        instanceId: inst.id,
        messageId: 'LID_MSG_1',
        chatId: '16192479723771@lid',
        direction: 'incoming',
        textContent: 'Hi',
        messageType: 'textMessage',
        status: 'received',
        timestampSec: 1700000100,
      },
      {
        instanceId: inst.id,
        messageId: 'PN_MSG_2',
        chatId: '916305915925@c.us',
        direction: 'outgoing',
        textContent: 'hii',
        messageType: 'textMessage',
        status: 'read',
        timestampSec: 1700000200,
      },
    ]);

    // Before DB merge: listChatSummaries & getChatHistory MUST already unify both rows!
    const summaries = await store.listChatSummaries(inst.id, 50);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].chatId, '916305915925@c.us');
    assert.equal(summaries[0].name, 'Avinash');
    assert.equal(summaries[0].messageCount, 2);
    assert.equal(summaries[0].lastMessage, 'hii');

    const hist = await store.getChatHistory(inst.id, '916305915925@c.us', 50);
    assert.equal(hist.length, 2);

    // After mergeChatAlias: old @lid message row is rewritten cleanly to @c.us
    const moved = await store.mergeChatAlias(inst.id, '16192479723771@lid', '916305915925@c.us');
    assert.ok(moved >= 1);
    const m1 = await store.getMessage(inst.id, 'LID_MSG_1');
    assert.equal(m1?.chatId, '916305915925@c.us');

    // Multi-contact stress test: 3 people with mixed @lid / @c.us / duplicate contact rows + 1 group + 1 unsaved outgoing chat
    await store.upsertContacts([
      { instanceId: inst.id, chatId: '11111111111111@lid', name: 'Priya', isGroup: false, updatedAt: new Date().toISOString() },
      { instanceId: inst.id, chatId: '919000000001@c.us', name: null, lid: '11111111111111@lid', isGroup: false, updatedAt: new Date().toISOString() },
      { instanceId: inst.id, chatId: '919000000002@c.us', name: 'Kiran', lid: '22222222222222@lid', isGroup: false, updatedAt: new Date().toISOString() },
      { instanceId: inst.id, chatId: '120363123456@g.us', name: 'Team Group', isGroup: true, updatedAt: new Date().toISOString() },
    ]);
    await store.upsertMessages([
      { instanceId: inst.id, messageId: 'P_1', chatId: '11111111111111@lid', direction: 'incoming', textContent: 'Old LID msg', messageType: 'textMessage', status: 'received', timestampSec: 1700001000 },
      { instanceId: inst.id, messageId: 'P_2', chatId: '919000000001@c.us', direction: 'outgoing', senderName: 'My Own Name', textContent: 'New PN reply', messageType: 'textMessage', status: 'sent', timestampSec: 1700001100 },
      { instanceId: inst.id, messageId: 'K_1', chatId: '22222222222222@lid', direction: 'incoming', textContent: 'Hey from Kiran', messageType: 'textMessage', status: 'received', timestampSec: 1700001200 },
      { instanceId: inst.id, messageId: 'G_1', chatId: '120363123456@g.us', direction: 'incoming', senderName: 'Random Member', textContent: 'Standup time', messageType: 'textMessage', status: 'received', timestampSec: 1700001300 },
      { instanceId: inst.id, messageId: 'U_1', chatId: '919000000009@c.us', direction: 'outgoing', senderName: 'My Own Name', textContent: 'Hello stranger', messageType: 'textMessage', status: 'sent', timestampSec: 1700001400 },
      { instanceId: inst.id, messageId: 'UG_1', chatId: '120363999999@g.us', direction: 'incoming', senderName: 'Random Member', textContent: 'Group ping', messageType: 'textMessage', status: 'received', timestampSec: 1700001500 },
    ]);

    // Summaries must contain EXACTLY 6 unique chats (Avinash, Priya, Kiran, Team Group, +919000000009, 120363999999) — zero duplicates!
    const allSums = await store.listChatSummaries(inst.id, 50);
    assert.equal(allSums.length, 6);
    const priya = allSums.find((s) => s.chatId === '919000000001@c.us');
    assert.ok(priya && priya.name === 'Priya' && priya.messageCount === 2 && priya.lastMessage === 'New PN reply');
    const kiran = allSums.find((s) => s.chatId === '919000000002@c.us');
    assert.ok(kiran && kiran.name === 'Kiran' && kiran.messageCount === 1);
    const grp = allSums.find((s) => s.chatId === '120363123456@g.us');
    assert.ok(grp && grp.isGroup === true && grp.name === 'Team Group');
    const unsavedOut = allSums.find((s) => s.chatId === '919000000009@c.us');
    assert.ok(unsavedOut && unsavedOut.name === '+919000000009');
    const unnamedGrp = allSums.find((s) => s.chatId === '120363999999@g.us');
    assert.ok(unnamedGrp && unnamedGrp.name === '120363999999');

    // mergeChatAlias must preserve name from old @lid row when new @c.us row had name=null
    await store.mergeChatAlias(inst.id, '11111111111111@lid', '919000000001@c.us');
    const priyaAfter = await store.getContact(inst.id, '919000000001@c.us');
    assert.equal(priyaAfter?.name, 'Priya');
    assert.equal(await store.getContact(inst.id, '11111111111111@lid'), null);
    assert.equal((await store.getChatHistory(inst.id, '919000000001@c.us', 50)).length, 2);

    // Newsletter channels must hide any legacy broken @c.us phone duplicate with the same numeric prefix
    await store.upsertContacts([
      { instanceId: inst.id, chatId: '120363302448066246@newsletter', name: 'Freshershunt', isGroup: false, updatedAt: new Date().toISOString() },
    ]);
    await store.upsertMessages([
      { instanceId: inst.id, messageId: 'NL_DUP', chatId: '120363302448066246@c.us', direction: 'outgoing', textContent: 'Wrong target', messageType: 'textMessage', status: 'sent', timestampSec: 1700001600 },
    ]);
    const afterNewsletter = await store.listChatSummaries(inst.id, 50);
    assert.ok(afterNewsletter.some((s) => s.chatId === '120363302448066246@newsletter'));
    assert.ok(!afterNewsletter.some((s) => s.chatId === '120363302448066246@c.us'));

    // Full A-Z contact list (>400 contacts) must NOT stop at letter C,
    // must hide unnamed 0-message @lid clutter, and sort named A-Z BEFORE raw phone numbers!
    const bulkContacts = Array.from({ length: 450 }, (_, idx) => {
      const ch = String.fromCharCode(65 + (idx % 26));
      return {
        instanceId: inst.id,
        chatId: `919700${String(idx).padStart(6, '0')}@c.us`,
        name: `${ch} Person ${String(idx).padStart(3, '0')}`,
        isGroup: false,
        updatedAt: new Date().toISOString(),
      };
    });
    bulkContacts.push(
      { instanceId: inst.id, chatId: '919999888777@c.us', name: null as unknown as string, isGroup: false, updatedAt: new Date().toISOString() },
      { instanceId: inst.id, chatId: '88888888888888@lid', name: null as unknown as string, isGroup: false, updatedAt: new Date().toISOString() },
      { instanceId: inst.id, chatId: '919666555444@c.us', name: 'Zara Final', isGroup: false, updatedAt: new Date().toISOString() }
    );
    await store.upsertContacts(bulkContacts);
    const fullList = await store.listChatSummaries(inst.id, 3000);
    const zeroMsg = fullList.filter((s) => s.messageCount === 0);
    assert.ok(zeroMsg.some((s) => s.name === 'Zara Final'));
    assert.ok(!zeroMsg.some((s) => s.chatId === '88888888888888@lid'));
    const zaraIdx = zeroMsg.findIndex((s) => s.name === 'Zara Final');
    const rawPhoneIdx = zeroMsg.findIndex((s) => s.chatId === '919999888777@c.us');
    assert.ok(zaraIdx !== -1 && rawPhoneIdx !== -1 && zaraIdx < rawPhoneIdx);

    // Broadcast lists must be excluded, and deleteContact removes phone-deleted contacts cleanly
    await store.upsertContacts([
      { instanceId: inst.id, chatId: '123456789@broadcast', name: 'Old Broadcast', isGroup: false, updatedAt: new Date().toISOString() },
      { instanceId: inst.id, chatId: '919123456789@c.us', name: 'Deleted Contact', isGroup: false, updatedAt: new Date().toISOString() },
    ]);
    await store.deleteContact(inst.id, '919123456789@c.us');
    const cleaned = await store.listChatSummaries(inst.id, 3000);
    assert.ok(!cleaned.some((s) => s.chatId === '123456789@broadcast'));
    assert.ok(!cleaned.some((s) => s.chatId === '919123456789@c.us'));
  });

  it('rekeys outgoing messageId, recovers stuck processing queue jobs, ignores old history in daily cap, and rejects malformed URL encoding', async () => {
    const inst = await store.createInstance({
      name: 'Reliability QA',
      apiToken: 'pb_rel_qa_token',
      settings: mergeSettings(DEFAULT_INSTANCE_SETTINGS, {}),
    });

    // 1) updateMessageStatus rekeys messageId -> finalId
    await store.upsertMessage({
      instanceId: inst.id,
      messageId: 'TEMP_OUT_1',
      chatId: '919876543210@c.us',
      direction: 'outgoing',
      textContent: 'Hello',
      messageType: 'sendMessage',
      status: 'queued',
      timestampSec: Math.floor(Date.now() / 1000),
    });
    await store.updateMessageStatus(inst.id, 'TEMP_OUT_1', 'sent', undefined, 'WA_FINAL_99');
    assert.equal(await store.getMessage(inst.id, 'TEMP_OUT_1'), null);
    assert.equal((await store.getMessage(inst.id, 'WA_FINAL_99'))?.status, 'sent');

    // 2) countOutgoingSentToday ignores old synced history (timestampSec from last month)
    const oldTsSec = Math.floor(Date.now() / 1000) - 30 * 86_400;
    await store.upsertMessage({
      instanceId: inst.id,
      messageId: 'OLD_HIST_OUT',
      chatId: '919876543210@c.us',
      direction: 'outgoing',
      textContent: 'Old msg',
      messageType: 'textMessage',
      status: 'sent',
      timestampSec: oldTsSec,
    });
    assert.equal(await store.countOutgoingSentToday(inst.id), 1);

    // 3) resetStuckQueueJobs recovers 'processing' -> 'pending'
    const job = await store.enqueueOutgoing({
      instanceId: inst.id,
      jobType: 'sendMessage',
      chatId: '919876543210@c.us',
      payload: { chatId: '919876543210@c.us', message: 'hi' },
      messageId: 'STUCK_1',
      scheduledAt: new Date().toISOString(),
    });
    await store.updateQueueJob(job.id, { status: 'processing', attempts: 1 });
    assert.equal(await store.resetStuckQueueJobs(), 1);
    const pending = await store.listPendingQueue(inst.id, 10);
    assert.ok(pending.some((j) => j.id === job.id));

    // 4) Malformed percent-encoding returns 400 (never 500 URIError)
    const badRes = await fetch(`${baseUrl}/api/instances/${inst.id}/chats/%ZZ/messages`, {
      headers: { 'X-Admin-Key': 'test-admin-secret-12345' },
    });
    assert.equal(badRes.status, 400);
    const badGreen = await fetch(`${baseUrl}/waInstance${inst.id}/getStateInstance/%ZZ`);
    assert.equal(badGreen.status, 400);

    // 5) Batched auth key lookup returns matching entries and omits missing keys
    await store.setAuthKeys(inst.id, { 'session-1': 'enc1', 'session-2': 'enc2' });
    const batch = await store.getAuthKeys(inst.id, ['session-1', 'session-2', 'missing-3']);
    assert.deepEqual(batch, { 'session-1': 'enc1', 'session-2': 'enc2' });
  });

  it('supports chat AI notes, pinned chats, quick replies, scheduler CRUD, and DB purge', async () => {
    const inst = await store.createInstance({ name: 'Scheduler Line', apiToken: 'tok_sched_1' });

    // Settings sanitization for notes, pins, quick replies
    const updated = mergeSettings(DEFAULT_INSTANCE_SETTINGS, {
      contactNotes: { '919876543210': 'Best friend — casual' },
      pinnedChats: ['919876543210'],
      quickReplies: [{ id: 't1', shortcut: 'hello', text: 'Ha cheppu!' }],
    });
    assert.equal(updated.contactNotes['919876543210@c.us'], 'Best friend — casual');
    assert.deepEqual(updated.pinnedChats, ['919876543210@c.us']);
    assert.equal(updated.quickReplies[0].shortcut, '/hello');

    // Next daily IST slot is always in the future
    const nextIso = computeNextDailyRun(['07:30', '19:30'], 'Asia/Kolkata');
    assert.ok(Date.parse(nextIso) > Date.now());

    // Per-chat meta endpoint (pin + AI note)
    const metaRes = await fetch(
      `${baseUrl}/api/instances/${inst.id}/chats/${encodeURIComponent('919876543210@c.us')}/meta`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Admin-Key': 'test-admin-secret-12345' },
        body: JSON.stringify({ pinned: true, aiNote: 'Formal tone only' }),
      }
    );
    assert.equal(metaRes.status, 200);
    const metaInst = (await metaRes.json()) as { settings: { pinnedChats: string[]; contactNotes: Record<string, string> } };
    assert.ok(metaInst.settings.pinnedChats.includes('919876543210@c.us'));
    assert.equal(metaInst.settings.contactNotes['919876543210@c.us'], 'Formal tone only');

    // Scheduler CRUD
    const createRes = await fetch(`${baseUrl}/api/scheduler`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': 'test-admin-secret-12345' },
      body: JSON.stringify({
        instanceId: inst.id,
        jobKind: 'ai_digest',
        title: 'Morning & Evening AI',
        chatId: '919876543210',
        scheduleType: 'daily',
        cronTimes: ['07:30', '19:30'],
        timezone: 'Asia/Kolkata',
        payload: { language: 'english', maxItems: 10 },
      }),
    });
    assert.equal(createRes.status, 201);
    const job = (await createRes.json()) as { id: number; enabled: boolean };
    assert.equal(job.enabled, true);

    const listRes = await fetch(`${baseUrl}/api/scheduler?instanceId=${inst.id}`, {
      headers: { 'X-Admin-Key': 'test-admin-secret-12345' },
    });
    assert.equal(listRes.status, 200);
    const listed = (await listRes.json()) as Array<{ id: number }>;
    assert.ok(listed.some((j) => j.id === job.id));

    const patchRes = await fetch(`${baseUrl}/api/scheduler/${job.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': 'test-admin-secret-12345' },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal(((await patchRes.json()) as { enabled: boolean }).enabled, false);

    const delRes = await fetch(`${baseUrl}/api/scheduler/${job.id}`, {
      method: 'DELETE',
      headers: { 'X-Admin-Key': 'test-admin-secret-12345' },
    });
    assert.equal(delRes.status, 200);
    assert.equal(((await delRes.json()) as { deleted: boolean }).deleted, true);

    // 1-click DB purge endpoint
    const purgeRes = await fetch(`${baseUrl}/api/system/purge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': 'test-admin-secret-12345' },
      body: JSON.stringify({ olderThanDays: 0 }),
    });
    assert.equal(purgeRes.status, 200);
    const purged = (await purgeRes.json()) as { ok: boolean };
    assert.equal(purged.ok, true);
  });

  it('rejects non-numeric IDs, validates scheduler payloads, parses Atom feeds, and cleans jobs on delete', async () => {
    const authHeaders = { 'Content-Type': 'application/json', 'X-Admin-Key': 'test-admin-secret-12345' };

    // Non-numeric IDs return 400 (never Postgres 500 NaN cast)
    assert.equal((await fetch(`${baseUrl}/api/instances/abc/chats`, { headers: authHeaders })).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/scheduler?instanceId=abc`, { headers: authHeaders })).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/scheduler/abc`, { method: 'DELETE', headers: authHeaders })).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/webhooks/deliveries/abc/retry`, { method: 'POST', headers: authHeaders })).status, 400);

    const inst = await store.createInstance({ name: 'Guard Line', apiToken: 'tok_guard_1' });

    // One-time job without runAt rejected
    const badOnce = await fetch(`${baseUrl}/api/scheduler`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        instanceId: inst.id,
        jobKind: 'message',
        chatId: '919876543210',
        scheduleType: 'once',
        payload: { message: 'hello' },
      }),
    });
    assert.equal(badOnce.status, 400);

    // Message job with empty text rejected
    const badMsg = await fetch(`${baseUrl}/api/scheduler`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        instanceId: inst.id,
        jobKind: 'message',
        chatId: '919876543210',
        scheduleType: 'daily',
        cronTimes: ['07:30'],
        payload: { message: '   ' },
      }),
    });
    assert.equal(badMsg.status, 400);

    // Atom <entry> feed parses cleanly alongside RSS 2.0
    const atomXml = `<feed><entry><title>AI Launch</title><link href="https://example.com/ai-launch"/><summary>Summary text</summary><updated>2027-01-02T10:00:00Z</updated></entry></feed>`;
    const parsed = parseRssItems(atomXml);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].title, 'AI Launch');
    assert.equal(parsed[0].link, 'https://example.com/ai-launch');

    // Soft-deleting an instance removes its scheduled jobs in LocalStore too
    await store.createScheduledJob({
      instanceId: inst.id,
      jobKind: 'ai_digest',
      title: 'Cleanup Check',
      chatId: '919876543210@c.us',
      payload: {},
      scheduleType: 'daily',
      cronTimes: ['07:30'],
      timezone: 'Asia/Kolkata',
      enabled: true,
      nextRunAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    assert.equal((await store.listScheduledJobs(inst.id)).length, 1);
    await store.softDeleteInstance(inst.id);
    assert.equal((await store.listScheduledJobs(inst.id)).length, 0);
  });
});
