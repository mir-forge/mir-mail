import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { AccountStore, sanitizeAccountForClient } from '../src/shared/store.js';
import { sanitizeEmailHtml, stripHtmlToText, buildExcerpt } from '../src/shared/sanitize.js';
import { inferPresetFromEmail, getPresetList } from '../src/shared/presets.js';
import { MailService, isMirCollaborativeEmail, shouldTriggerMirForEmail } from '../src/shared/mail-service.js';
import { MailWatcher, ProcessedUidStore, buildBackgroundMailPrompt } from '../src/main/watcher.js';
import { activate as activateMain, deactivate as deactivateMain } from '../src/main/index.js';

test('presets inference and list', () => {
  assert.equal(inferPresetFromEmail('alice@qq.com'), 'qq');
  assert.equal(inferPresetFromEmail('alice@foxmail.com'), 'qq');
  assert.equal(inferPresetFromEmail('bob@163.com'), '163');
  assert.equal(inferPresetFromEmail('carol@gmail.com'), 'gmail');
  assert.equal(inferPresetFromEmail('dave@customcorp.io'), 'custom');
  const presets = getPresetList();
  assert.ok(presets.some((p) => p.id === 'qq' && p.imapPort === 993));
  assert.ok(presets.some((p) => p.id === '163' && p.smtpHost === 'smtp.163.com'));
});

test('HTML sanitizer strips XSS payloads and preserves safe content', () => {
  const dirty = `
    <div>Hello <b>MIR</b></div>
    <script>alert(1)</script>
    <iframe src="https://evil.test"></iframe>
    <img src="x" onerror="alert(2)" />
    <a href="javascript:alert(3)">bad</a>
    <a href="https://example.com">good</a>
  `;
  const clean = sanitizeEmailHtml(dirty);
  assert.ok(!clean.includes('<script'));
  assert.ok(!clean.includes('<iframe'));
  assert.ok(!clean.includes('onerror='));
  assert.ok(!clean.includes('javascript:alert'));
  assert.ok(clean.includes('<b>MIR</b>'));
  assert.ok(clean.includes('target="_blank"'));
  assert.equal(stripHtmlToText('<p>Line 1<br>Line 2</p>'), 'Line 1\nLine 2');
  assert.equal(buildExcerpt('   Hello   world   ', 8), 'Hello w…');
});

test('AccountStore persists, mirrors, redacts secrets, and manages default & isolation config', async () => {
  const dirA = await mkdtemp(join(tmpdir(), 'mir-mail-a-'));
  const dirB = await mkdtemp(join(tmpdir(), 'mir-mail-b-'));
  try {
    const store = new AccountStore(dirA);
    store.addMirrorDir(dirB);

    const acc1 = await store.save({
      email: 'user1@qq.com',
      password: 'secret-auth-code-1',
      provider: 'qq',
      mirIsolationEnabled: true,
      mirFolder: 'MIR-Work',
      mirRealtimeEnabled: true,
      mirAutoProcess: true,
      mirTriggerRule: 'mir_only'
    });
    assert.equal(acc1.email, 'user1@qq.com');
    assert.equal(acc1.imapHost, 'imap.qq.com');
    assert.equal(acc1.isDefault, true);
    assert.equal(acc1.hasPassword, true);
    assert.equal(acc1.mirIsolationEnabled, true);
    assert.equal(acc1.mirFolder, 'MIR-Work');
    assert.equal(acc1.mirTriggerRule, 'mir_only');
    assert.equal('password' in acc1, false);

    // Check file permissions (0600) & mirror sync
    const st = await stat(join(dirA, 'accounts.json'));
    assert.equal(st.mode & 0o777, 0o600);
    const mirrorRaw = JSON.parse(await readFile(join(dirB, 'accounts.json'), 'utf-8'));
    assert.equal(mirrorRaw.accounts.length, 1);
    assert.equal(mirrorRaw.accounts[0].password, 'secret-auth-code-1');
    assert.equal(mirrorRaw.accounts[0].mirFolder, 'MIR-Work');

    // Add second account as default
    const acc2 = await store.save({
      email: 'user2@163.com',
      password: 'secret-auth-code-2',
      provider: '163',
      isDefault: true
    });
    assert.equal(acc2.isDefault, true);
    assert.equal(acc2.mirFolder, 'MIR');

    const list = await store.list();
    assert.equal(list.length, 2);
    assert.equal(list.find((a) => a.id === acc1.id).isDefault, false);

    // Update acc1 without overwriting password
    const updated1 = await store.save({ id: acc1.id, name: 'QQ Work', email: 'user1@qq.com' });
    assert.equal(updated1.name, 'QQ Work');
    const full1 = await store.get(acc1.id, { includeSecrets: true });
    assert.equal(full1.password, 'secret-auth-code-1');

    // Remove default account promotes remaining one
    await store.remove(acc2.id);
    const afterRemove = await store.list();
    assert.equal(afterRemove.length, 1);
    assert.equal(afterRemove[0].isDefault, true);

    assert.equal(sanitizeAccountForClient(null), null);
  } finally {
    await rm(dirA, { recursive: true, force: true });
    await rm(dirB, { recursive: true, force: true });
  }
});

test('MailService read/list/search/flags/send + MIR folder creation, move & sent APPEND isolation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mir-mail-svc-'));
  try {
    const store = new AccountStore(dir);
    const saved = await store.save({
      name: 'Tester',
      email: 'tester@qq.com',
      password: 'app-password',
      provider: 'qq',
      mirIsolationEnabled: true,
      mirFolder: 'MIR'
    });

    const rawMime = [
      'From: Alice <alice@example.com>',
      'To: Tester <tester@qq.com>',
      'Cc: Bob <bob@example.com>',
      'Subject: [MIR-TASK] Hello MIR Mail',
      'Message-ID: <msg-101@example.com>',
      'Date: Tue, 10 Jun 2025 08:30:00 +0000',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<html><body><p>Welcome to <b>MIR</b></p><script>alert(1)</script></body></html>'
    ].join('\r\n');

    const addedFlags = [];
    const sentPayloads = [];
    const createdBoxes = [];
    const appendedMessages = [];
    const movedMessages = [];
    let mailboxes = [
      { path: 'INBOX', name: 'INBOX', delimiter: '/', specialUse: '\\Inbox', flags: new Set(['\\HasNoChildren']), status: { messages: 1, unseen: 1 } },
      { path: 'Sent', name: 'Sent', delimiter: '/', specialUse: '\\Sent', flags: new Set(), status: { messages: 0, unseen: 0 } }
    ];

    const mockImap = {
      mailbox: { exists: 1 },
      on() {},
      async connect() {},
      async logout() {},
      close() {},
      async list() {
        return mailboxes;
      },
      async mailboxCreate(path) {
        createdBoxes.push(path);
        mailboxes.push({ path, name: path, delimiter: '/', specialUse: null, flags: new Set(), status: { messages: 0, unseen: 0 } });
        return { path, created: true };
      },
      async append(dest, content, flags) {
        appendedMessages.push({ dest, content: content.toString('utf-8'), flags });
        return { destination: dest, uid: 501, uidValidity: 1n };
      },
      async messageMove(range, dest, opts) {
        movedMessages.push({ range, dest, opts });
        return { destination: dest, uidMap: new Map([[101, 301]]) };
      },
      async getMailboxLock() {
        return { release() {} };
      },
      async *fetch() {
        yield {
          uid: 101,
          seq: 1,
          flags: new Set([]),
          size: rawMime.length,
          internalDate: new Date('2025-06-10T08:30:00Z'),
          bodyStructure: { type: 'text/html', part: '1' },
          envelope: {
            subject: '[MIR-TASK] Hello MIR Mail',
            messageId: '<msg-101@example.com>',
            date: new Date('2025-06-10T08:30:00Z'),
            from: [{ name: 'Alice', address: 'alice@example.com' }],
            to: [{ name: 'Tester', address: 'tester@qq.com' }],
            cc: [{ name: 'Bob', address: 'bob@example.com' }]
          }
        };
      },
      async download() {
        async function* gen() {
          yield Buffer.from('<p>Welcome to MIR</p>');
        }
        return { content: gen() };
      },
      async fetchOne() {
        return {
          uid: 101,
          flags: new Set([]),
          source: Buffer.from(rawMime),
          envelope: { messageId: '<msg-101@example.com>' }
        };
      },
      async search() {
        return [101];
      },
      async messageFlagsAdd(range, flags) {
        addedFlags.push({ range, flags });
      },
      async messageFlagsRemove() {}
    };

    const mockSmtp = {
      async verify() { return true; },
      async sendMail(opts) {
        sentPayloads.push(opts);
        return { messageId: '<sent-202@qq.com>', accepted: [opts.to], rejected: [], response: '250 OK' };
      },
      close() {}
    };

    const svc = new MailService(store, {
      createImapClient: () => mockImap,
      createSmtpTransport: () => mockSmtp,
      logger: { info() {}, warn() {}, error() {} }
    });

    // Test connection with ensureMirFolder: auto-creates MIR mailbox
    const conn = await svc.testConnection(saved.id, { ensureMirFolder: true });
    assert.equal(conn.ok, true);
    assert.equal(conn.mirFolder.created, true);
    assert.equal(conn.mirFolder.path, 'MIR');
    assert.deepEqual(createdBoxes, ['MIR']);

    // Second ensureMirFolder sees it already exists without recreating
    const ensured2 = await svc.ensureMirFolder(saved.id, 'MIR');
    assert.equal(ensured2.existed, true);
    assert.equal(createdBoxes.length, 1);

    const folders = await svc.listFolders(saved.id);
    assert.equal(folders[0].path, 'INBOX');
    assert.equal(folders[1].path, 'MIR');
    assert.equal(folders[1].isMirFolder, true);

    const listRes = await svc.listMessages({ accountId: saved.id, folder: 'INBOX' });
    assert.equal(listRes.total, 1);
    assert.equal(listRes.messages[0].uid, 101);
    assert.equal(listRes.messages[0].isMir, true);
    assert.equal(listRes.messages[0].snippet, 'Welcome to MIR');

    const msg = await svc.readMessage({ accountId: saved.id, uid: 101, markSeen: true });
    assert.equal(msg.subject, '[MIR-TASK] Hello MIR Mail');
    assert.equal(msg.isMir, true);
    assert.ok(!msg.html.includes('<script>'));
    assert.ok(msg.text.includes('Welcome to MIR'));
    assert.equal(addedFlags.length, 1);

    // Isolate MIR emails from INBOX -> MIR
    const isoRes = await svc.isolateMirEmails({ accountId: saved.id, sourceFolder: 'INBOX' });
    assert.equal(isoRes.isolatedCount, 1);
    assert.equal(isoRes.targetFolder, 'MIR');
    assert.equal(movedMessages.length, 1);
    assert.equal(movedMessages[0].dest, 'MIR');

    // Send collaborative mail: adds [MIR] / X-Mir-Agent and APPENDs copy into MIR folder
    const sendRes = await svc.sendMessage({
      accountId: saved.id,
      to: 'alice@example.com',
      cc: 'bob@example.com',
      subject: 'Sync status',
      text: 'Got it!',
      inReplyTo: '<msg-101@example.com>',
      references: ['<msg-101@example.com>'],
      isMirCollaborative: true
    });
    assert.equal(sendRes.ok, true);
    assert.equal(sendRes.messageId, '<sent-202@qq.com>');
    assert.equal(sendRes.subject, '[MIR] Sync status');
    assert.equal(sendRes.isMirCollaborative, true);
    assert.equal(sendRes.isolatedToFolder, 'MIR');
    assert.equal(sentPayloads[0].inReplyTo, '<msg-101@example.com>');
    assert.equal(sentPayloads[0].headers['X-Mir-Agent'], 'mir-mail/1.0');
    assert.equal(appendedMessages.length, 1);
    assert.equal(appendedMessages[0].dest, 'MIR');
    assert.ok(appendedMessages[0].content.includes('[MIR] Sync status'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ProcessedUidStore deduplicates UIDs persistently and MailWatcher isolates & dispatches background Mir worker', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mir-mail-watch-'));
  try {
    // 1. Test ProcessedUidStore persistence across instances
    const uidStore1 = new ProcessedUidStore(dir);
    await uidStore1.markProcessed('acc-1', 'INBOX', '999', [10, 11]);
    assert.equal(await uidStore1.has('acc-1', 'INBOX', '999', 10), true);
    assert.equal(await uidStore1.has('acc-1', 'INBOX', '999', 12), false);

    const uidStore2 = new ProcessedUidStore(dir);
    assert.equal(await uidStore2.has('acc-1', 'INBOX', '999', 11), true);
    assert.equal(await uidStore2.getLastUid('acc-1', 'INBOX', '999'), 11);

    // 2. Test trigger rule helper
    assert.equal(isMirCollaborativeEmail({ subject: '[MIR-TASK] Build report' }), true);
    assert.equal(isMirCollaborativeEmail({ subject: 'Weekly newsletter' }), false);
    assert.equal(shouldTriggerMirForEmail({ mirAutoProcess: true, mirTriggerRule: 'mir_only' }, { subject: 'Weekly newsletter', folder: 'INBOX' }), false);
    assert.equal(shouldTriggerMirForEmail({ mirAutoProcess: true, mirTriggerRule: 'mir_only' }, { subject: '[MIR-TASK] Run tests', folder: 'INBOX' }), true);
    assert.equal(shouldTriggerMirForEmail({ mirAutoProcess: true, mirTriggerRule: 'all_new' }, { subject: 'Weekly newsletter', folder: 'INBOX' }), true);

    // 3. Test MailWatcher scanning INBOX, moving MIR mail to MIR folder, deduplicating UID, and calling dispatchBackground
    const store = new AccountStore(dir);
    const acc = await store.save({
      name: 'Collab',
      email: 'collab@qq.com',
      password: 'pwd',
      provider: 'qq',
      mirIsolationEnabled: true,
      mirFolder: 'MIR',
      mirRealtimeEnabled: true,
      mirAutoProcess: true,
      mirTriggerRule: 'mir_only'
    });
    const fullAcc = await store.get(acc.id, { includeSecrets: true });

    const rawMirTask = [
      'From: Peer Mir <peer@163.com>',
      'To: Collab <collab@qq.com>',
      'Subject: [MIR-TASK] Check repo build status',
      'Message-ID: <mir-task-77@163.com>',
      'X-Mir-Agent: mir-mail/1.0',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Please verify npm test and reply with [MIR-REPLY].'
    ].join('\r\n');

    const rawPersonalMail = [
      'From: Bank <no-reply@bank.com>',
      'To: Collab <collab@qq.com>',
      'Subject: Monthly statement',
      'Message-ID: <bank-88@bank.com>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Your statement is ready.'
    ].join('\r\n');

    const movedCalls = [];
    const dispatches = [];
    const ipcEvents = [];
    const notifyCalls = [];

    const mockImap = {
      mailbox: { uidValidity: 42n },
      async list() {
        return [
          { path: 'INBOX', name: 'INBOX' },
          { path: 'MIR', name: 'MIR' }
        ];
      },
      async getMailboxLock(box) {
        this._currentBox = box;
        return { release() {} };
      },
      async search() {
        return this._currentBox === 'INBOX' ? [77, 88] : [];
      },
      async *fetch(uids) {
        if (uids.includes(77)) {
          yield {
            uid: 77,
            flags: new Set(),
            source: Buffer.from(rawMirTask),
            envelope: { subject: '[MIR-TASK] Check repo build status', messageId: '<mir-task-77@163.com>' }
          };
        }
        if (uids.includes(88)) {
          yield {
            uid: 88,
            flags: new Set(),
            source: Buffer.from(rawPersonalMail),
            envelope: { subject: 'Monthly statement', messageId: '<bank-88@bank.com>' }
          };
        }
      },
      async messageMove(range, dest) {
        movedCalls.push({ range, dest });
        return { destination: dest, uidMap: new Map([[77, 901]]) };
      }
    };

    const svc = new MailService(store, { logger: { info() {}, warn() {}, error() {} } });
    const ctx = {
      ipc: { send(ch, payload) { ipcEvents.push({ ch, payload }); } },
      notify(text, type) { notifyCalls.push({ text, type }); },
      assistant: {
        async dispatchBackground(payload) {
          dispatches.push(payload);
          return { ok: true, taskId: 'bg-task-1' };
        }
      },
      logger: { info() {}, warn() {}, error() {} }
    };

    const watcher = new MailWatcher({
      accountStore: store,
      mailService: svc,
      ctx,
      dataDir: dir
    });

    const scan1 = await watcher.scanAccountInbox(fullAcc, mockImap);
    assert.equal(scan1.processed, 2);

    // Only the [MIR-TASK] email (uid 77) was moved to MIR folder; personal email (uid 88) stayed in INBOX
    assert.equal(movedCalls.length, 1);
    assert.equal(movedCalls[0].range, '77');
    assert.equal(movedCalls[0].dest, 'MIR');

    // Only the [MIR-TASK] email triggered dispatchBackground (rule=mir_only)
    assert.equal(dispatches.length, 1);
    assert.ok(dispatches[0].goal.includes('[MIR-TASK] Check repo build status'));
    assert.ok(dispatches[0].prompt.includes('UID：901'));
    assert.ok(dispatches[0].prompt.includes('已自动归入 MIR 文件夹'));
    assert.equal(ipcEvents.filter((e) => e.ch === 'mail:incoming').length, 2);

    // Scanning again immediately should deduplicate both UID 77 and 88
    const scan2 = await watcher.scanAccountInbox(fullAcc, mockImap);
    assert.equal(scan2.processed, 0);
    assert.equal(dispatches.length, 1);

    // Test fallback when ctx.assistant.dispatchBackground is unavailable
    const watcherFallback = new MailWatcher({
      accountStore: store,
      mailService: svc,
      ctx: {
        ipc: { send() {} },
        notify(text, type) { notifyCalls.push({ text, type }); },
        logger: { info() {}, warn() {}, error() {} }
      },
      dataDir: dir
    });
    const fbRes = await watcherFallback._dispatchToMirBackground(fullAcc, {
      uid: 902,
      folder: 'MIR',
      isolatedToFolder: 'MIR',
      subject: '[MIR] Fallback test',
      from: { display: 'Peer <peer@163.com>', address: 'peer@163.com' },
      isMir: true,
      excerpt: 'hello'
    });
    assert.equal(fbRes.mode, 'fallback.notify');
    assert.equal(notifyCalls.length, 1);
    assert.ok(buildBackgroundMailPrompt(fullAcc, { uid: 1, subject: 'x' }).includes('mail_read_message'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('MailWatcher IDLE exists & fallback pollTimer use independent IMAP connections without INBOX lock deadlock, handle pendingRescan & case-insensitive MIR path', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mir-mail-idle-'));
  let watcher = null;
  try {
    const store = new AccountStore(dir);
    await store.save({
      name: 'QQ Realtime',
      email: 'realtime@qq.com',
      password: 'pwd',
      provider: 'qq',
      mirIsolationEnabled: true,
      mirFolder: 'MIR',
      mirRealtimeEnabled: true,
      mirAutoProcess: true,
      mirTriggerRule: 'mir_only'
    });

    const rawMirMail1 = [
      'From: Peer <peer@163.com>',
      'To: QQ Realtime <realtime@qq.com>',
      'Subject: [MIR-TASK] Realtime arrival 1',
      'Message-ID: <rt-1@163.com>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'First realtime email during IDLE.'
    ].join('\r\n');

    const rawMirMail2 = [
      'From: Peer <peer@163.com>',
      'To: QQ Realtime <realtime@qq.com>',
      'Subject: [MIR] Coalesced arrival 2',
      'Message-ID: <rt-2@163.com>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Arrived while scan #1 was in flight.'
    ].join('\r\n');

    // Simulate QQ IMAP server returning lowercase 'mir' instead of 'MIR'
    const serverInbox = [];
    const serverMir = [];
    const moveHistory = [];
    const dispatches = [];
    let scanClientCount = 0;
    let firstScanResolveGate = null;
    let firstScanStarted = false;

    // Dedicated IDLE client that strictly deadlocks if getMailboxLock('INBOX') is called while lock is held!
    class MockIdleImap extends EventEmitter {
      constructor() {
        super();
        this.isClosed = false;
        this._lockHeld = false;
        this._idleResolve = null;
      }
      async connect() {}
      async list() {
        return [
          { path: 'INBOX', name: 'INBOX' },
          { path: 'mir', name: 'mir' }
        ];
      }
      async getMailboxLock(box) {
        if (this._lockHeld) {
          // Simulate ImapFlow deadlock when same connection requests lock while lock is held
          return new Promise(() => {});
        }
        this._lockHeld = true;
        this.mailbox = { path: box, uidValidity: 100n };
        return {
          release: () => {
            this._lockHeld = false;
          }
        };
      }
      async idle() {
        if (this.isClosed) return;
        await new Promise((resolve) => {
          this._idleResolve = resolve;
        });
      }
      endIdleCycle() {
        if (this._idleResolve) {
          const r = this._idleResolve;
          this._idleResolve = null;
          r();
        }
      }
      async logout() {
        this.isClosed = true;
        this.endIdleCycle();
      }
      close() {
        this.isClosed = true;
        this.endIdleCycle();
      }
    }

    const idleClient = new MockIdleImap();

    // Independent short-lived IMAP client factory used by MailService._withImap
    const createScanClient = () => {
      const clientIdx = ++scanClientCount;
      let currentBox = null;
      let lockHeld = false;
      return {
        isClosed: false,
        mailbox: null,
        on() {},
        async connect() {},
        async logout() { this.isClosed = true; },
        close() { this.isClosed = true; },
        async list() {
          return [
            { path: 'INBOX', name: 'INBOX' },
            { path: 'mir', name: 'mir' }
          ];
        },
        async mailboxCreate() {
          throw new Error('Should not create MIR when lowercase mir exists');
        },
        async getMailboxLock(box) {
          assert.equal(lockHeld, false);
          // Reject uppercase 'MIR' to verify case-insensitive resolution to 'mir'
          if (box === 'MIR') {
            throw new Error('Command failed: Mailbox does not exist: MIR');
          }
          lockHeld = true;
          currentBox = box;
          const pool = currentBox === 'INBOX' ? serverInbox : serverMir;
          this.mailbox = { path: box, uidValidity: box === 'INBOX' ? 100n : 200n, exists: pool.length };
          return {
            release: () => {
              lockHeld = false;
            }
          };
        },
        async search() {
          if (currentBox === 'INBOX') return serverInbox.map((m) => m.uid);
          if (currentBox === 'mir') return serverMir.map((m) => m.uid);
          return [];
        },
        async *fetch(uids, query, opts) {
          // Pause on scan #2 (triggered by first exists) so we can emit a concurrent exists and test pendingRescan
          if (clientIdx === 2 && !firstScanStarted) {
            firstScanStarted = true;
            await new Promise((resolve) => {
              firstScanResolveGate = resolve;
            });
          }
          const pool = currentBox === 'INBOX' ? serverInbox : serverMir;
          let targetList = pool;
          if (opts?.uid && Array.isArray(uids)) {
            targetList = uids.map((u) => pool.find((m) => m.uid === u)).filter(Boolean);
          } else if (typeof uids === 'string' && uids.includes(':')) {
            const [s, e] = uids.split(':').map(Number);
            targetList = pool.slice(Math.max(0, s - 1), e);
          }
          for (const item of targetList) {
            yield {
              uid: item.uid,
              seq: pool.indexOf(item) + 1,
              flags: new Set(),
              size: item.raw.length,
              internalDate: new Date(),
              bodyStructure: { type: 'text/plain', part: '1' },
              source: Buffer.from(item.raw),
              envelope: {
                subject: item.subject,
                messageId: item.messageId,
                from: [{ name: 'Peer', address: 'peer@163.com' }],
                to: [{ name: 'QQ Realtime', address: 'realtime@qq.com' }]
              }
            };
          }
        },
        async messageMove(range, dest) {
          const uid = Number(range);
          moveHistory.push({ uid, from: currentBox, dest });
          const idx = serverInbox.findIndex((m) => m.uid === uid);
          const movedUid = 500 + uid;
          if (idx >= 0) {
            const [item] = serverInbox.splice(idx, 1);
            serverMir.push({ ...item, uid: movedUid });
          }
          return { destination: dest, uidMap: new Map([[uid, movedUid]]) };
        }
      };
    };

    const svc = new MailService(store, {
      createImapClient: createScanClient,
      logger: { info() {}, warn() {}, error() {} }
    });

    const ctx = {
      ipc: { send() {} },
      notify() {},
      assistant: {
        async dispatchBackground(payload) {
          dispatches.push(payload);
          return { ok: true };
        }
      },
      logger: { info() {}, warn() {}, error() {} }
    };

    watcher = new MailWatcher({
      accountStore: store,
      mailService: svc,
      ctx,
      dataDir: dir,
      fallbackPollMs: 120,
      createImapClient: () => idleClient
    });

    // Wait until IDLE loop has acquired INBOX lock and entered idle()
    const waitUntil = async (pred, timeoutMs = 3000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        if (pred()) return;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error('Timed out waiting for condition');
    };

    await watcher.start();

    await waitUntil(() => idleClient._lockHeld && idleClient._idleResolve !== null);
    assert.equal(scanClientCount >= 1, true);
    const scansBeforeExists = scanClientCount;

    // 1) While IDLE holds INBOX lock, a new [MIR-TASK] mail arrives -> exists event fires!
    serverInbox.push({
      uid: 10,
      subject: '[MIR-TASK] Realtime arrival 1',
      messageId: '<rt-1@163.com>',
      raw: rawMirMail1
    });
    idleClient.emit('exists', { path: 'INBOX', count: 1 });

    // Wait until scan #2 pauses inside fetch(), then push mail #2 and emit another exists to verify pendingRescan
    await waitUntil(() => firstScanResolveGate !== null);
    serverInbox.push({
      uid: 11,
      subject: '[MIR] Coalesced arrival 2',
      messageId: '<rt-2@163.com>',
      raw: rawMirMail2
    });
    idleClient.emit('exists', { path: 'INBOX', count: 2 });

    // Release scan #2
    firstScanResolveGate();

    // Both mails should be processed, moved to lowercase 'mir', and dispatched without deadlocking IDLE
    await waitUntil(() => dispatches.length >= 2);
    assert.equal(dispatches.length, 2, `Expected 2 dispatches, got ${dispatches.length}: ${JSON.stringify(dispatches.map(d => d.goal))}`);
    assert.equal(idleClient._lockHeld, true);
    assert.equal(moveHistory.length, 2);
    assert.deepEqual(moveHistory.map((m) => m.dest), ['mir', 'mir']);
    assert.ok(dispatches.some((d) => d.goal.includes('[MIR-TASK] Realtime arrival 1')));
    assert.ok(dispatches.some((d) => d.goal.includes('[MIR] Coalesced arrival 2')));

    // 2) Verify fallback pollTimer also triggers independent scans while IDLE remains locked
    const countBeforePoll = scanClientCount;
    assert.ok(countBeforePoll > scansBeforeExists);
    await waitUntil(() => scanClientCount > countBeforePoll, 1500);

    // 3) Verify case-insensitive listMessages / readMessage on MailService with 'MIR' -> 'mir'
    const listedMir = await svc.listMessages({ accountId: (await store.list())[0].id, folder: 'MIR' });
    assert.equal(listedMir.folder, 'mir');
    assert.equal(listedMir.total, 2);
  } finally {
    if (watcher) await watcher.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Main plugin entry registers expected IPC handlers including isolation & watcher controls', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mir-mail-main-'));
  try {
    const handlers = new Map();
    const sentEvents = [];
    const ctx = {
      ipc: {
        registerHandler(ch, fn) { handlers.set(ch, fn); },
        registerOn() {},
        send(ch, payload) { sentEvents.push({ ch, payload }); }
      },
      store: { get() {}, set() {}, delete() {} },
      paths: {
        home: dir,
        userData: join(dir, 'userdata'),
        pluginsDir: join(dir, 'plugins'),
        pluginDir: process.cwd()
      },
      dialog: {
        async showSaveDialog() { return { canceled: true }; }
      },
      shell: { async openExternal() {} },
      notify() {},
      logger: { info() {}, warn() {}, error() {} }
    };

    await activateMain(ctx);
    for (const ch of [
      'presets:list',
      'presets:infer',
      'accounts:list',
      'accounts:save',
      'accounts:remove',
      'accounts:setDefault',
      'accounts:test',
      'mail:folders',
      'mail:ensureMirFolder',
      'mail:isolateMir',
      'mail:move',
      'mail:list',
      'mail:read',
      'mail:search',
      'mail:setFlags',
      'mail:send',
      'mail:watcherStatus',
      'mail:syncNow',
      'mail:saveAttachment',
      'shell:openExternal'
    ]) {
      assert.ok(handlers.has(ch), `missing IPC handler ${ch}`);
    }

    const presetsRes = await handlers.get('presets:list')();
    assert.equal(presetsRes.ok, true);
    assert.ok(presetsRes.data.presets.length >= 6);

    const saveRes = await handlers.get('accounts:save')({
      email: 'ipc@qq.com',
      password: 'pwd',
      provider: 'qq',
      mirRealtimeEnabled: false
    });
    assert.equal(saveRes.ok, true);
    assert.equal(sentEvents[0].ch, 'accounts:changed');

    const statusRes = await handlers.get('mail:watcherStatus')();
    assert.equal(statusRes.ok, true);
    assert.ok(Array.isArray(statusRes.data.runners));

    await deactivateMain();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Built MCP server responds to initialize and tools/list over stdio', async () => {
  const mcpBundle = join(process.cwd(), 'mcp-server.js');
  assert.ok(existsSync(mcpBundle), 'mcp-server.js must exist (run npm run build first)');
  assert.ok(existsSync(join(process.cwd(), 'main.js')), 'main.js must exist');
  assert.ok(existsSync(join(process.cwd(), 'main-main.js')), 'main-main.js must exist');
  assert.ok(existsSync(join(process.cwd(), 'mir.css')), 'mir.css must exist');

  const dataDir = await mkdtemp(join(tmpdir(), 'mir-mail-mcp-'));
  try {
    const child = spawn(process.execPath, [mcpBundle, `--data-dir=${dataDir}`], {
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const lines = [];
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line) lines.push(JSON.parse(line));
      }
    });

    const sendRpc = (msg) => {
      child.stdin.write(JSON.stringify(msg) + '\n');
    };

    const waitForId = async (id, timeoutMs = 4000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const found = lines.find((m) => m.id === id);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`Timeout waiting for JSON-RPC response id=${id}`);
    };

    sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'mir-mail-test', version: '0.1.0' }
      }
    });
    const initRes = await waitForId(1);
    assert.equal(initRes.result.serverInfo.name, 'mir-mail');

    sendRpc({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
    sendRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });

    const listRes = await waitForId(2);
    const toolNames = listRes.result.tools.map((t) => t.name);
    for (const expected of [
      'mail_list_accounts',
      'mail_list_folders',
      'mail_ensure_mir_folder',
      'mail_isolate_mir_messages',
      'mail_move_message',
      'mail_list_messages',
      'mail_read_message',
      'mail_search_messages',
      'mail_send_message'
    ]) {
      assert.ok(toolNames.includes(expected), `missing MCP tool ${expected}`);
    }

    sendRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'mail_list_accounts', arguments: {} }
    });
    const callRes = await waitForId(3);
    const payload = JSON.parse(callRes.result.content[0].text);
    assert.equal(payload.ok, true);
    assert.equal(payload.count, 0);

    child.kill('SIGTERM');
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
