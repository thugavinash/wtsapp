import { useMemo, useState } from 'react';
import { Copy, Eye, EyeOff, Play, Search, X } from 'lucide-react';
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

const CATEGORIES = ['All', 'Send', 'Account', 'Chat', 'Group', 'Journal', 'Status', 'Queue', 'Files', 'Contacts', 'Profile', 'Calls', 'Poll', 'Service'];

function verbColor(verb: ApiMethodSpec['verb']): string {
  if (verb === 'GET') return 'text-[var(--accent-text)]';
  if (verb === 'DELETE') return 'text-[var(--err-fg)]';
  return 'text-zinc-300';
}

export function ApiDocsView({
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
  const [category, setCategory] = useState('All');
  const [activeKey, setActiveKey] = useState('sendMessage');
  const [bodyText, setBodyText] = useState(
    JSON.stringify(METHODS.find((m) => m.key === 'sendMessage')!.body, null, 2)
  );
  const [resStatus, setResStatus] = useState('Ready');
  const [resOk, setResOk] = useState<boolean | null>(null);
  const [resText, setResText] = useState('// Click Send Request to test live against your gateway');
  const [snipLang, setSnipLang] = useState<'n8n' | 'curl' | 'js' | 'py'>('n8n');
  const [mobilePane, setMobilePane] = useState<'list' | 'request'>('request');
  const [revealToken, setRevealToken] = useState(false);

  const method = useMemo(() => METHODS.find((m) => m.key === activeKey) || METHODS[0], [activeKey]);
  const baseUrl = publicBaseUrl || window.location.origin;
  const suffix = method.key === 'deleteNotification' ? '/1' : '';
  const realEndpointPath = activeInstance
    ? `/waInstance${activeInstance.id}/${method.key}/${activeInstance.apiToken}${suffix}`
    : `/waInstance1101/${method.key}/YOUR_TOKEN${suffix}`;
  const displayToken = revealToken
    ? activeInstance?.apiToken || 'YOUR_TOKEN'
    : 'pb_live_••••••••••••';
  const displayPath = activeInstance
    ? `/waInstance${activeInstance.id}/${method.key}/${displayToken}${suffix}`
    : `/waInstance1101/${method.key}/YOUR_TOKEN${suffix}`;
  const fullUrl = `${baseUrl}${displayPath}`;
  const copyUrl = `${baseUrl}${realEndpointPath}`;

  const selectMethod = (m: ApiMethodSpec) => {
    setActiveKey(m.key);
    setBodyText(m.body ? JSON.stringify(m.body, null, 2) : '');
    setResStatus('Ready');
    setResOk(null);
    setMobilePane('request');
  };

  const runLive = async () => {
    if (!activeInstance) return;
    setResStatus('Sending...');
    const t0 = performance.now();
    try {
      const res = await fetch(realEndpointPath, {
        method: method.verb,
        headers: method.verb === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
        body: method.verb === 'POST' ? bodyText : undefined,
      });
      const ms = Math.round(performance.now() - t0);
      const raw = await res.text();
      setResOk(res.ok);
      setResStatus(`${res.status} · ${ms}ms`);
      try {
        setResText(JSON.stringify(JSON.parse(raw), null, 2));
      } catch {
        setResText(raw);
      }
      onNotify(`${method.key} → HTTP ${res.status}`);
    } catch (e) {
      setResOk(false);
      setResStatus('Error');
      setResText(e instanceof Error ? e.message : 'Request failed');
    }
  };

  const snippet = useMemo(() => {
    if (snipLang === 'n8n') {
      return JSON.stringify(
        {
          name: `PINGBOX ${method.key}`,
          type: 'n8n-nodes-base.httpRequest',
          parameters: {
            method: method.verb,
            url: copyUrl,
            sendBody: method.verb === 'POST',
            jsonBody: method.verb === 'POST' ? bodyText : undefined,
          },
        },
        null,
        2
      );
    }
    if (snipLang === 'curl') {
      return method.verb === 'GET' || method.verb === 'DELETE'
        ? `curl -X ${method.verb} "${copyUrl}"`
        : `curl -X POST "${copyUrl}" \\\n  -H "Content-Type: application/json" \\\n  -d '${bodyText}'`;
    }
    if (snipLang === 'js') {
      return method.verb === 'GET' || method.verb === 'DELETE'
        ? `const res = await fetch("${copyUrl}", { method: "${method.verb}" });\nconsole.log(await res.json());`
        : `const res = await fetch("${copyUrl}", {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify(${bodyText})\n});\nconsole.log(await res.json());`;
    }
    return method.verb === 'GET'
      ? `import requests\nprint(requests.get("${copyUrl}").json())`
      : method.verb === 'DELETE'
      ? `import requests\nprint(requests.delete("${copyUrl}").json())`
      : `import requests\nprint(requests.post("${copyUrl}", json=${bodyText}).json())`;
  }, [snipLang, method, copyUrl, bodyText]);

  const snippetDisplay = useMemo(
    () => (revealToken || !activeInstance ? snippet : snippet.replaceAll(activeInstance.apiToken, 'pb_live_••••••••••••')),
    [snippet, revealToken, activeInstance]
  );

  const filtered = METHODS.filter((m) => {
    const matchCat = category === 'All' || m.cat === category;
    const q = search.trim().toLowerCase();
    const matchQ = !q || m.key.toLowerCase().includes(q) || m.cat.toLowerCase().includes(q) || m.desc.toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--fg)]">API Docs</h1>
          <p className="text-xs text-[var(--muted)]">
            {METHODS.length} Green-API compatible endpoints — token masked for safe screenshots.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setRevealToken((v) => !v)}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
          >
            {revealToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span>{revealToken ? 'Hide Token' : 'Show Token'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(copyUrl);
              onNotify(`Copied real URL for ${method.key}`);
            }}
            className="btn-secondary inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
          >
            <Copy className="h-3.5 w-3.5" /> Copy URL
          </button>
          {instances.length > 1 && activeInstance && (
            <select
              value={activeInstance.id}
              onChange={(e) => onSelectInstance(Number(e.target.value))}
              className="input-field rounded-lg px-2.5 py-1.5 font-mono text-xs"
            >
              {instances.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} (#{i.id})
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Mobile pane switch */}
      <div className="grid grid-cols-2 rounded-md border border-[var(--border)] bg-[var(--card)] p-0.5 text-xs lg:hidden">
        <button
          type="button"
          onClick={() => setMobilePane('list')}
          className={`rounded py-2 font-medium ${
            mobilePane === 'list' ? 'bg-[var(--elevated)] text-[var(--fg)]' : 'text-[var(--muted)]'
          }`}
        >
          Endpoints ({filtered.length})
        </button>
        <button
          type="button"
          onClick={() => setMobilePane('request')}
          className={`rounded py-2 font-medium ${
            mobilePane === 'request' ? 'bg-[var(--elevated)] text-[var(--fg)]' : 'text-[var(--muted)]'
          }`}
        >
          {method.key}
        </button>
      </div>

      <div className="panel grid grid-cols-1 overflow-hidden rounded-lg lg:grid-cols-12">
        {/* Left endpoint list */}
        <div
          className={`flex flex-col border-b border-[var(--border)] lg:col-span-4 lg:flex lg:border-b-0 lg:border-r ${
            mobilePane === 'list' ? 'flex' : 'hidden'
          }`}
        >
          <div className="space-y-2 border-b border-[var(--border)] p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search endpoints..."
                className="input-field w-full rounded-lg py-1.5 pl-8 pr-7 text-xs"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--fg)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1">
              {CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategory(cat)}
                  className={`shrink-0 rounded px-2 py-1 text-[11px] font-medium transition ${
                    category === cat
                      ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]'
                      : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-[540px] divide-y divide-[var(--border)] overflow-y-auto">
            {filtered.length === 0 ? (
              <div className="p-6 text-center text-xs text-[var(--muted)]">No matching endpoints.</div>
            ) : (
              filtered.map((m) => {
                const active = m.key === activeKey;
                return (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => selectMethod(m)}
                    className={`flex w-full items-center justify-between gap-2 border-l-2 px-3 py-2 text-left text-xs transition ${
                      active
                        ? 'border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--fg)]'
                        : 'border-transparent hover:bg-[var(--hover)]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className={`w-9 shrink-0 font-mono text-[10px] font-semibold ${verbColor(m.verb)}`}>
                        {m.verb === 'DELETE' ? 'DEL' : m.verb}
                      </span>
                      <span className="truncate font-mono text-[12px]">{m.key}</span>
                    </span>
                    <span className="shrink-0 text-[10px] text-[var(--muted)]">{m.cat}</span>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right inspector */}
        <div className={`space-y-5 p-4 sm:p-5 lg:col-span-8 lg:block ${mobilePane === 'request' ? 'block' : 'hidden'}`}>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="font-mono text-base font-semibold text-[var(--fg)]">{method.key}</h2>
                <span className="badge-neutral rounded px-1.5 py-0.5 text-[10px]">{method.cat}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(fullUrl);
                  onNotify('Endpoint URL copied');
                }}
                className="btn-ghost inline-flex items-center gap-1 rounded px-2 py-1 text-[11px]"
              >
                <Copy className="h-3 w-3" /> Copy URL
              </button>
            </div>
            <p className="text-xs text-[var(--muted)]">{method.desc}</p>
          </div>

          {/* Request bar */}
          <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg)] p-1.5">
            <span className={`rounded bg-[var(--elevated)] px-2 py-1 font-mono text-[11px] font-semibold ${verbColor(method.verb)}`}>
              {method.verb}
            </span>
            <span className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap px-1 font-mono text-[11px] text-[var(--fg-secondary)]">
              {fullUrl}
            </span>
            <button
              type="button"
              disabled={!activeInstance}
              onClick={runLive}
              className="btn-primary inline-flex shrink-0 items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium"
            >
              <Play className="h-3 w-3" /> Send Request
            </button>
          </div>

          {/* Request JSON */}
          {method.verb === 'POST' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-[var(--muted)]">Request Body (JSON)</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(bodyText);
                    onNotify('Payload copied');
                  }}
                  className="text-[var(--muted)] hover:text-[var(--fg)]"
                >
                  Copy
                </button>
              </div>
              <textarea
                rows={6}
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                className="input-field w-full rounded-md p-3 font-mono text-xs text-[var(--code-fg)]"
              />
            </div>
          )}

          {/* Response + Snippet */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-[var(--muted)]">Response</span>
                <span
                  className={`rounded px-2 py-0.5 font-mono text-[10px] ${
                    resOk === null ? 'badge-neutral' : resOk ? 'badge-ok' : 'badge-err'
                  }`}
                >
                  {resStatus}
                </span>
              </div>
              <pre className="min-h-[160px] max-h-[260px] overflow-auto rounded-md border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11px] text-[var(--code-fg)]">
                {resText}
              </pre>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <div className="flex items-center gap-1">
                  {(['n8n', 'curl', 'js', 'py'] as const).map((l) => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => setSnipLang(l)}
                      className={`rounded px-2 py-0.5 font-mono text-[10px] uppercase transition ${
                        snipLang === l
                          ? 'bg-[var(--primary-soft)] text-[var(--primary-text)]'
                          : 'text-[var(--muted)] hover:text-[var(--fg-secondary)]'
                      }`}
                    >
                      {l}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(snippet);
                    onNotify(`${snipLang.toUpperCase()} snippet copied`);
                  }}
                  className="inline-flex items-center gap-1 text-[var(--muted)] hover:text-[var(--fg)]"
                >
                  <Copy className="h-3 w-3" /> Copy
                </button>
              </div>
              <pre className="surface-inset min-h-[160px] max-h-[260px] overflow-auto rounded-lg p-3 font-mono text-[11px] text-[var(--code-fg)]">
                {snippetDisplay}
              </pre>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
