import { useMemo, useState } from 'react';
import { Copy, Play } from 'lucide-react';
import type { WaInstance } from '../types';

interface ApiMethodSpec {
  key: string;
  verb: 'GET' | 'POST' | 'DELETE';
  cat: string;
  desc: string;
  body?: Record<string, unknown>;
}

const METHODS: ApiMethodSpec[] = [
  // Account & Profile
  { key: 'getStateInstance', verb: 'GET', cat: 'Account', desc: 'Check live Baileys socket authorization state.' },
  { key: 'getStateInstanceHistory', verb: 'GET', cat: 'Account', desc: 'View timestamped state transition history.' },
  { key: 'qr', verb: 'GET', cat: 'Account', desc: 'Fetch active QR image data URL (refreshes every 20s).' },
  { key: 'getSettings', verb: 'GET', cat: 'Account', desc: 'Retrieve webhook URL, secret token, and event switches.' },
  { key: 'setSettings', verb: 'POST', cat: 'Account', desc: 'Update instance webhook settings and anti-ban delay.', body: { webhookUrl: '', delaySendMessagesMilliseconds: 3000, incomingWebhook: 'yes' } },
  { key: 'getAuthorizationCode', verb: 'POST', cat: 'Account', desc: 'Link WhatsApp using phone number pairing code.', body: { phoneNumber: 919876543210 } },
  { key: 'reboot', verb: 'GET', cat: 'Account', desc: 'Reboot Baileys WebSocket session.' },
  { key: 'logout', verb: 'GET', cat: 'Account', desc: 'Unlink device and clear encrypted auth keys.' },
  { key: 'getWaSettings', verb: 'GET', cat: 'Account', desc: 'Fetch basic phone & device state metadata.' },
  { key: 'getWaVersion', verb: 'GET', cat: 'Account', desc: 'Fetch current WhatsApp Web protocol version.' },
  { key: 'setProfilePicture', verb: 'POST', cat: 'Profile', desc: 'Set own avatar via urlFile or multipart "file".', body: { urlFile: 'https://example.com/avatar.jpg' } },
  { key: 'setProfileName', verb: 'POST', cat: 'Profile', desc: 'Update own WhatsApp display name.', body: { name: 'PINGBOX Support' } },
  { key: 'setProfileStatus', verb: 'POST', cat: 'Profile', desc: 'Update own WhatsApp About text.', body: { status: 'Automated via PINGBOX + n8n' } },
  // Files
  { key: 'uploadFile', verb: 'POST', cat: 'Files', desc: 'Upload media (multipart "file" or base64) and get reusable urlFile.', body: { fileName: 'note.txt', mimeType: 'text/plain', base64: 'SGVsbG8gUElOR0JPWCE=' } },
  { key: 'downloadFile', verb: 'POST', cat: 'Files', desc: 'Get downloadUrl for a received media message.', body: { chatId: '919876543210@c.us', idMessage: '3EB0...' } },
  // Sending
  { key: 'sendMessage', verb: 'POST', cat: 'Send', desc: 'Queue a text message via the anti-ban FIFO queue.', body: { chatId: '919876543210@c.us', message: 'Hello from PINGBOX + n8n!' } },
  { key: 'sendFileByUrl', verb: 'POST', cat: 'Send', desc: 'Send image, video, audio, or PDF from public or uploadFile URL.', body: { chatId: '919876543210@c.us', urlFile: 'https://example.com/invoice.pdf', fileName: 'invoice.pdf', caption: 'Invoice' } },
  { key: 'sendFileByUpload', verb: 'POST', cat: 'Send', desc: 'Upload multipart "file" + "chatId" directly (100 MB max).', body: { chatId: '919876543210@c.us', caption: 'Use multipart/form-data in n8n/curl' } },
  { key: 'sendLocation', verb: 'POST', cat: 'Send', desc: 'Share GPS coordinates and venue label.', body: { chatId: '919876543210@c.us', nameLocation: 'Hyderabad', latitude: 17.385, longitude: 78.4867 } },
  { key: 'sendContact', verb: 'POST', cat: 'Send', desc: 'Send a vCard contact card.', body: { chatId: '919876543210@c.us', contact: { phoneContact: 919876543210, firstName: 'Support' } } },
  { key: 'sendPoll', verb: 'POST', cat: 'Send', desc: 'Create an interactive WhatsApp poll.', body: { chatId: '919876543210@c.us', message: 'Best slot?', options: [{ optionName: '10 AM' }, { optionName: '4 PM' }] } },
  { key: 'forwardMessages', verb: 'POST', cat: 'Send', desc: 'Forward stored text or media messages.', body: { chatId: '919876543210@c.us', chatIdFrom: '919876543210@c.us', messages: ['3EB0...'] } },
  { key: 'sendReaction', verb: 'POST', cat: 'Send', desc: 'React to a message with an emoji.', body: { chatId: '919876543210@c.us', idMessage: '3EB0...', emoji: '👍' } },
  // Receiving (Polling)
  { key: 'receiveNotification', verb: 'GET', cat: 'Poll', desc: 'Peek oldest notification from FIFO queue.' },
  { key: 'deleteNotification', verb: 'DELETE', cat: 'Poll', desc: 'Delete acknowledged notification (append /{receiptId}).' },
  // Journals
  { key: 'getChatHistory', verb: 'POST', cat: 'Journal', desc: 'Read chat history from persistent DB.', body: { chatId: '919876543210@c.us', count: 20 } },
  { key: 'lastIncomingMessages', verb: 'GET', cat: 'Journal', desc: 'List recent incoming messages.' },
  { key: 'lastOutgoingMessages', verb: 'GET', cat: 'Journal', desc: 'List recent outgoing messages.' },
  { key: 'getMessage', verb: 'POST', cat: 'Journal', desc: 'Fetch single stored message by idMessage.', body: { idMessage: '3EB0...' } },
  { key: 'lastIncomingCalls', verb: 'GET', cat: 'Calls', desc: 'List recent incoming voice/video calls.' },
  { key: 'lastOutgoingCalls', verb: 'GET', cat: 'Calls', desc: 'List recent outgoing calls.' },
  { key: 'getCallsHistory', verb: 'POST', cat: 'Calls', desc: 'List full call history over given minutes.', body: { minutes: 1440 } },
  // Service & Contacts
  { key: 'checkWhatsapp', verb: 'POST', cat: 'Service', desc: 'Verify whether phone number is registered on WhatsApp.', body: { phoneNumber: 919876543210 } },
  { key: 'getContacts', verb: 'GET', cat: 'Contacts', desc: 'List cached WhatsApp contacts and groups.' },
  { key: 'getContactInfo', verb: 'POST', cat: 'Contacts', desc: 'Fetch cached metadata & LID for a chatId.', body: { chatId: '919876543210@c.us' } },
  { key: 'getAvatar', verb: 'POST', cat: 'Contacts', desc: 'Fetch WhatsApp profile picture URL.', body: { chatId: '919876543210@c.us' } },
  { key: 'editMessage', verb: 'POST', cat: 'Service', desc: 'Edit text of a previously sent message.', body: { chatId: '919876543210@c.us', idMessage: '3EB0...', message: 'Updated!' } },
  { key: 'deleteMessage', verb: 'POST', cat: 'Service', desc: 'Delete for everyone or sender-only (onlySenderDelete: true).', body: { chatId: '919876543210@c.us', idMessage: '3EB0...', onlySenderDelete: false } },
  { key: 'readChat', verb: 'POST', cat: 'Chat', desc: 'Mark unread messages in a chat as read.', body: { chatId: '919876543210@c.us' } },
  { key: 'setPresence', verb: 'POST', cat: 'Chat', desc: 'Send typing/recording presence indicator.', body: { chatId: '919876543210@c.us', presence: 'composing' } },
  { key: 'archiveChat', verb: 'POST', cat: 'Chat', desc: 'Archive a chat.', body: { chatId: '919876543210@c.us' } },
  { key: 'unarchiveChat', verb: 'POST', cat: 'Chat', desc: 'Unarchive a chat.', body: { chatId: '919876543210@c.us' } },
  { key: 'pinChat', verb: 'POST', cat: 'Chat', desc: 'Pin a chat to the top.', body: { chatId: '919876543210@c.us' } },
  { key: 'unpinChat', verb: 'POST', cat: 'Chat', desc: 'Unpin a chat.', body: { chatId: '919876543210@c.us' } },
  // Groups
  { key: 'createGroup', verb: 'POST', cat: 'Group', desc: 'Create a WhatsApp group.', body: { groupName: 'n8n Alerts', chatIds: ['919876543210@c.us'] } },
  { key: 'getGroupData', verb: 'POST', cat: 'Group', desc: 'Fetch group metadata, settings & participants.', body: { groupId: '120363000000000@g.us' } },
  { key: 'updateGroupName', verb: 'POST', cat: 'Group', desc: 'Rename a group.', body: { groupId: '120363000000000@g.us', groupName: 'New Name' } },
  { key: 'setGroupDescription', verb: 'POST', cat: 'Group', desc: 'Update group description.', body: { groupId: '120363000000000@g.us', description: 'Team alerts' } },
  { key: 'updateGroupSettings', verb: 'POST', cat: 'Group', desc: 'Restrict who can send messages or edit info.', body: { groupId: '120363000000000@g.us', sendMessage: 'admins', editGroupInfo: 'admins' } },
  { key: 'setGroupPicture', verb: 'POST', cat: 'Group', desc: 'Update group avatar via urlFile or multipart.', body: { groupId: '120363000000000@g.us', urlFile: 'https://example.com/group.jpg' } },
  { key: 'getGroupInviteLink', verb: 'POST', cat: 'Group', desc: 'Fetch current group invite link.', body: { groupId: '120363000000000@g.us' } },
  { key: 'revokeGroupInviteLink', verb: 'POST', cat: 'Group', desc: 'Revoke and generate new group invite link.', body: { groupId: '120363000000000@g.us' } },
  { key: 'addGroupParticipant', verb: 'POST', cat: 'Group', desc: 'Add member to group.', body: { groupId: '120363000000000@g.us', participantChatId: '919876543210@c.us' } },
  { key: 'removeGroupParticipant', verb: 'POST', cat: 'Group', desc: 'Remove member from group.', body: { groupId: '120363000000000@g.us', participantChatId: '919876543210@c.us' } },
  { key: 'setGroupAdmin', verb: 'POST', cat: 'Group', desc: 'Promote member to group admin.', body: { groupId: '120363000000000@g.us', participantChatId: '919876543210@c.us' } },
  { key: 'removeAdmin', verb: 'POST', cat: 'Group', desc: 'Demote group admin to regular member.', body: { groupId: '120363000000000@g.us', participantChatId: '919876543210@c.us' } },
  { key: 'leaveGroup', verb: 'POST', cat: 'Group', desc: 'Leave a WhatsApp group.', body: { groupId: '120363000000000@g.us' } },
  // Queues
  { key: 'getMessagesCount', verb: 'GET', cat: 'Queue', desc: 'Count pending outgoing messages in queue.' },
  { key: 'showMessagesQueue', verb: 'GET', cat: 'Queue', desc: 'List pending outgoing jobs.' },
  { key: 'clearMessagesQueue', verb: 'GET', cat: 'Queue', desc: 'Cancel all pending outgoing jobs.' },
  { key: 'getWebhooksCount', verb: 'GET', cat: 'Queue', desc: 'Count pending polling notifications.' },
  { key: 'clearIncomingQueue', verb: 'GET', cat: 'Queue', desc: 'Clear all pending polling notifications.' },
  // Statuses (Stories)
  { key: 'sendTextStatus', verb: 'POST', cat: 'Status', desc: 'Post a text WhatsApp Status (Story).', body: { message: 'All systems online!', backgroundColor: '#059669' } },
  { key: 'sendMediaStatus', verb: 'POST', cat: 'Status', desc: 'Post an image/video WhatsApp Status.', body: { urlFile: 'https://example.com/banner.jpg', caption: 'Launch day!' } },
  { key: 'deleteStatus', verb: 'POST', cat: 'Status', desc: 'Delete a previously posted status.', body: { idMessage: '3EB0...' } },
  { key: 'getIncomingStatuses', verb: 'GET', cat: 'Status', desc: 'List incoming WhatsApp statuses.' },
  { key: 'getOutgoingStatuses', verb: 'GET', cat: 'Status', desc: 'List outgoing WhatsApp statuses.' },
  { key: 'getStatusStatistic', verb: 'POST', cat: 'Status', desc: 'View delivery/read statistics for a status.', body: { idMessage: '3EB0...' } },
];

export function ConsoleView({
  instances,
  activeInstance,
  publicBaseUrl,
  onSelectInstance,
  onNotify,
}: {
  instances: WaInstance[];
  activeInstance: WaInstance | null;
  publicBaseUrl: string;
  onSelectInstance: (id: number) => void;
  onNotify: (msg: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [activeKey, setActiveKey] = useState('sendMessage');
  const [bodyText, setBodyText] = useState(JSON.stringify(METHODS.find((m) => m.key === 'sendMessage')!.body, null, 2));
  const [resStatus, setResStatus] = useState('ready');
  const [resOk, setResOk] = useState<boolean | null>(null);
  const [resText, setResText] = useState('// Click Send to test live');
  const [snipLang, setSnipLang] = useState<'n8n' | 'curl' | 'js' | 'py'>('n8n');
  const [mobilePane, setMobilePane] = useState<'list' | 'request'>('request');

  const method = useMemo(() => METHODS.find((m) => m.key === activeKey) || METHODS[0], [activeKey]);
  const baseUrl = publicBaseUrl || window.location.origin;
  const endpointPath = activeInstance ? `/waInstance${activeInstance.id}/${method.key}/${activeInstance.apiToken}` : `/waInstance1101/${method.key}/YOUR_TOKEN`;
  const fullUrl = `${baseUrl}${endpointPath}`;

  const selectMethod = (m: ApiMethodSpec) => {
    setActiveKey(m.key);
    setBodyText(m.body ? JSON.stringify(m.body, null, 2) : '');
    setResStatus('ready');
    setResOk(null);
    setMobilePane('request');
  };

  const runLive = async () => {
    if (!activeInstance) return;
    setResStatus('sending...');
    const t0 = performance.now();
    try {
      const res = await fetch(endpointPath, {
        method: method.verb,
        headers: method.verb === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
        body: method.verb === 'POST' ? bodyText : undefined,
      });
      const ms = Math.round(performance.now() - t0);
      const raw = await res.text();
      setResOk(res.ok);
      setResStatus(`${res.status} · ${ms} ms`);
      try { setResText(JSON.stringify(JSON.parse(raw), null, 2)); } catch { setResText(raw); }
      onNotify(`${method.key} → HTTP ${res.status}`);
    } catch (e) {
      setResOk(false);
      setResStatus('error');
      setResText(e instanceof Error ? e.message : 'Request failed');
    }
  };

  const snippet = useMemo(() => {
    if (snipLang === 'n8n') return JSON.stringify({ name: `PINGBOX ${method.key}`, type: 'n8n-nodes-base.httpRequest', parameters: { method: method.verb, url: fullUrl, sendBody: method.verb === 'POST', jsonBody: method.verb === 'POST' ? bodyText : undefined } }, null, 2);
    if (snipLang === 'curl') return method.verb === 'GET' ? `curl "${fullUrl}"` : `curl -X POST "${fullUrl}" \\\n  -H "Content-Type: application/json" \\\n  -d '${bodyText}'`;
    if (snipLang === 'js') return method.verb === 'GET' ? `const res = await fetch("${fullUrl}");\nconsole.log(await res.json());` : `const res = await fetch("${fullUrl}", {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify(${bodyText})\n});\nconsole.log(await res.json());`;
    return method.verb === 'GET' ? `import requests\nprint(requests.get("${fullUrl}").json())` : `import requests\nprint(requests.post("${fullUrl}", json=${bodyText}).json())`;
  }, [snipLang, method, fullUrl, bodyText]);

  const filtered = METHODS.filter((m) => m.key.toLowerCase().includes(search.toLowerCase()) || m.cat.toLowerCase().includes(search.toLowerCase()));

  return (
    <section className="screen-in space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">API Studio</h1>
          <p className="text-xs text-[var(--muted)]">Live Green-API compatible playground — test directly against your backend &amp; copy into n8n.</p>
        </div>
        {instances.length > 0 && activeInstance && (
          <select value={activeInstance.id} onChange={(e) => onSelectInstance(Number(e.target.value))} className="rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 font-mono text-xs">
            {instances.map((i) => <option key={i.id} value={i.id}>{i.name} (#{i.id})</option>)}
          </select>
        )}
      </div>

      <div className="flex gap-1.5 rounded-2xl border border-[var(--border)] bg-[var(--card)]/85 p-1 text-xs lg:hidden">
        <button onClick={() => setMobilePane('list')} className={`flex-1 rounded-xl py-2 font-semibold ${mobilePane === 'list' ? 'chip-pri' : 'text-[var(--muted)]'}`}>Endpoints ({METHODS.length})</button>
        <button onClick={() => setMobilePane('request')} className={`flex-1 rounded-xl py-2 font-semibold ${mobilePane === 'request' ? 'chip-pri' : 'text-[var(--muted)]'}`}>{method.key}</button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className={`bento space-y-2.5 rounded-3xl p-3 lg:col-span-4 lg:block ${mobilePane === 'list' ? 'block' : 'hidden'}`}>
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter endpoints..." className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-[var(--primary)]" />
          <div className="max-h-[460px] space-y-1.5 overflow-y-auto pr-1">
            {filtered.map((m) => (
              <button key={m.key} onClick={() => selectMethod(m)} className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs ${m.key === activeKey ? 'chip-pri font-semibold' : 'border-transparent bg-[var(--bg)]/75 hover:border-[var(--border)]'}`}>
                <span className="flex min-w-0 items-center gap-2">
                  <span className={`font-mono font-bold ${m.verb === 'GET' ? 'text-[var(--success)]' : 'text-[var(--primary)]'}`}>{m.verb}</span>
                  <span className="truncate font-mono">{m.key}</span>
                </span>
                <span className="shrink-0 text-[var(--muted)]">{m.cat}</span>
              </button>
            ))}
          </div>
        </div>

        <div className={`space-y-4 lg:col-span-8 lg:block ${mobilePane === 'request' ? 'block' : 'hidden'}`}>
          <div className="bento space-y-3.5 rounded-3xl p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-1.5">
              <span className="rounded-xl chip-pri px-3 py-1.5 font-mono text-xs font-bold">{method.verb}</span>
              <span className="min-w-0 flex-1 truncate px-1 font-mono text-xs">{fullUrl}</span>
              <button disabled={!activeInstance} onClick={runLive} className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--primary)] px-4 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] disabled:opacity-50">
                <Play className="h-3 w-3" /> Send
              </button>
            </div>
            <p className="text-xs text-[var(--muted)]">{method.desc}</p>
            {method.verb === 'POST' && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="font-mono text-[var(--muted)]">REQUEST JSON</span>
                  <button onClick={() => { void navigator.clipboard?.writeText(bodyText); onNotify('Payload copied'); }} className="text-[var(--link)] hover:underline">Copy</button>
                </div>
                <textarea rows={6} value={bodyText} onChange={(e) => setBodyText(e.target.value)} className="w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3.5 font-mono text-xs text-[var(--code-fg)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]" />
              </div>
            )}
          </div>
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="bento space-y-2 rounded-3xl p-4">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs font-bold text-[var(--muted)]">LIVE RESPONSE</span>
                <span className={`rounded-full px-2.5 py-0.5 font-mono text-xs ${resOk === null ? 'chip-dim' : resOk ? 'chip-ok' : 'chip-err'}`}>{resStatus}</span>
              </div>
              <pre className="min-h-[150px] overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3.5 font-mono text-xs text-[var(--code-fg)]">{resText}</pre>
            </div>
            <div className="bento space-y-2 rounded-3xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-1">
                  {(['n8n', 'curl', 'js', 'py'] as const).map((l) => (
                    <button key={l} onClick={() => setSnipLang(l)} className={`rounded-lg px-2 py-0.5 font-mono text-xs uppercase ${snipLang === l ? 'chip-pri' : 'chip-dim'}`}>{l}</button>
                  ))}
                </div>
                <button onClick={() => { void navigator.clipboard?.writeText(snippet); onNotify(`${snipLang.toUpperCase()} snippet copied`); }} className="inline-flex items-center gap-1 text-xs text-[var(--link)] hover:underline">
                  <Copy className="h-3 w-3" /> Copy
                </button>
              </div>
              <pre className="min-h-[150px] overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3.5 font-mono text-xs text-[var(--code-fg)]">{snippet}</pre>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
