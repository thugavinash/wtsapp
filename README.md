# PINGBOX — Signal OS · Self-Hosted Green-API Compatible WhatsApp Gateway

A lightweight, **Green-API-compatible** WhatsApp HTTP & Webhook gateway built for **n8n automation**, powered by **Baileys v7** (no Chromium — fits comfortably inside Render Free's 512 MB RAM), **Supabase Postgres + Storage** (AES-256-GCM encrypted WhatsApp sessions), and an animated **Signal OS** dashboard UI.

---

## Features Built

- **Living Animated Signal OS UI (`web/`):** Floating glass pill dock, living SVG signal wires & glowing packet background, animated **Live Signal Pipeline**, **Radial Anti-Ban Pacing Dial**, **Phone-Frame Lines Studio** with live QR & Pairing Code, **Bezier Wire n8n Flow Patchbay**, **Split-Pane API Studio** with `n8n` / `cURL` / `JS` / `Python` snippets, **Signal Inbox & Outgoing Queue**, `Ctrl+K` Command Palette, and Dark/Light toggle.
- **Green-API Compatible REST Routes:**
  - **Account:** `getStateInstance`, `getSettings`, `setSettings`, `qr`, `getAuthorizationCode`, `reboot`, `logout`, `getWaSettings`, plus WebSocket `WSS /waInstance{id}/scanqrcode/{token}`
  - **Sending:** `sendMessage`, `sendFileByUrl`, `sendFileByUpload` (100 MB multipart via Supabase Storage), `sendLocation`, `sendContact`, `sendPoll`, `forwardMessages`
  - **Receiving (Polling FIFO):** `receiveNotification`, `deleteNotification/{receiptId}`
  - **Journals:** `getChatHistory`, `lastIncomingMessages`, `lastOutgoingMessages`, `getMessage`
  - **Service & Contacts:** `checkWhatsapp`, `getContacts`, `getContactInfo`, `getAvatar`, `editMessage`, `deleteMessage`, `readChat`
  - **Groups:** `createGroup`, `getGroupData`, `updateGroupName`, `addGroupParticipant`, `removeGroupParticipant`, `setGroupAdmin`, `removeAdmin`, `leaveGroup`
  - **Queues:** `getMessagesCount`, `showMessagesQueue`, `clearMessagesQueue`, `getWebhooksCount`, `clearIncomingQueue`
  - **Statuses:** `sendTextStatus`, `sendMediaStatus`, `deleteStatus`
  - **Partner API:** `GET /partner/getInstances/:token`, `POST /partner/createInstance/:token`, `POST /partner/deleteInstanceAccount/:token`
- **Production Protections:** AES-256-GCM encrypted auth keys, per-instance FIFO anti-ban queue (`delaySendMessagesMilliseconds`, min 500 ms), 50 req/sec per-instance rate limiter (`HTTP 429`), SSRF URL guard, 60s webhook retry worker (up to 24 hrs), constant-time token comparison, Helmet CSP, strict Supabase RLS deny-by-default.

---

## 1. Local Quick Start (Zero Setup!)

Without Supabase credentials, PINGBOX automatically runs in `local` mode using `./.data/` so you can test right away:

```bash
npm install
npm --prefix web install
npm run build
npm start
```

Open `http://localhost:3000` in your browser.  
*(Optional dev mode with hot reload: `npm run dev` in one terminal and `npm run dev:web` in another.)*

---

## 2. Supabase Setup (Persistent Free DB + Storage)

1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor** → paste and run [`supabase/schema.sql`](supabase/schema.sql).
   - Creates all 7 tables (`wa_instances`, `wa_auth_keys`, `wa_messages`, `wa_contacts`, `wa_outgoing_queue`, `wa_notifications`, `wa_webhook_deliveries`) with strict **RLS enabled**.
   - Creates the private `pingbox-media` Storage bucket (100 MB limit).
3. Copy **Project URL** and **service_role key** (keep server-side ONLY — never put it in frontend!).

---

## 3. Deploy to Render Free

1. Push this repo to GitHub.
2. In Render Dashboard → **New +** → **Blueprint** → select your repo (reads [`render.yaml`](render.yaml)).
3. Fill the prompted env vars:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `PUBLIC_BASE_URL` (your Render URL, e.g. `https://pingbox-whatsapp-gateway.onrender.com`)
4. Deploy! Note your generated `ADMIN_API_KEY` from Render Environment to unlock the dashboard.

> **Free-Tier Heads-Up:** Render Free spins down after 15 minutes with no inbound HTTP/WS traffic (wakes in ~45–60s). Because auth keys are encrypted in Supabase Postgres, your WhatsApp login survives restarts/redeploys. When you need true 24/7 always-on incoming webhooks, deploy the exact same `Dockerfile` to an Oracle Cloud Always Free VM or any VPS.

---

## 4. Connect to n8n

### Send Messages from n8n (HTTP Request Node)
- **Method:** `POST`
- **URL:** `https://YOUR_HOST/waInstance{idInstance}/sendMessage/{apiTokenInstance}`
- **JSON Body:**
```json
{
  "chatId": "919876543210@c.us",
  "message": "Hello from n8n!"
}
```
*(Or click **Copy n8n Node** inside the PINGBOX **Deck** or **Console** view!)*

### Receive Messages in n8n
- **Push (Recommended):** In **n8n Flow** tab, paste your n8n Webhook trigger URL, wire the events you want (`incomingMessageReceived`, etc.), save, and click **Ping n8n**.
- **Polling:** Use an n8n Schedule trigger → `GET /waInstance{id}/receiveNotification/{token}` → process → `DELETE /waInstance{id}/deleteNotification/{token}/{receiptId}`.

---

## 5. Run Tests

```bash
npm run typecheck
npm test
```

---

## Important Note
Baileys connects via WhatsApp's linked-device protocol (same risk model as Green-API's standard QR API). Use a dedicated number, keep `delaySendMessagesMilliseconds` ≥ `3000`, warm up new numbers, and message opt-in users only.
