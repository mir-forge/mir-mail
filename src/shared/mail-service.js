import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { sanitizeEmailHtml, stripHtmlToText, buildExcerpt } from './sanitize.js';

export const DEFAULT_MIR_FOLDER = 'MIR';
export const MIR_SUBJECT_TAGS = ['[MIR]', '[MIR-TASK]', '[MIR-REPLY]', '[MIR-ACK]', '[MIR-SYNC]'];
export const MIR_HOP_HEADER = 'X-Mir-Hop';
// Hard cap: chains with hop >= MAX_MIR_HOP never auto-trigger a background Mir worker (prevents ping-pong loops)
export const MAX_MIR_HOP = 3;

export function getHeaderValue(headers, key) {
  if (!headers) return null;
  const k = String(key);
  const lower = k.toLowerCase();
  let val = null;
  if (typeof headers.get === 'function') {
    val = headers.get(k) ?? headers.get(lower) ?? null;
  } else if (typeof headers === 'object') {
    val = headers[k] ?? headers[lower] ?? null;
  }
  if (Array.isArray(val)) val = val[0];
  return val === undefined ? null : val;
}

export function getMirHop(headers) {
  const raw = getHeaderValue(headers, 'x-mir-hop');
  const n = Number.parseInt(String(raw ?? '').trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function isMirCollaborativeEmail({ subject = '', headers = null, folder = '', mirFolder = DEFAULT_MIR_FOLDER, fromAddress = '' } = {}) {
  const subj = String(subject || '').toUpperCase();
  if (subj.includes('[MIR]') || subj.includes('[MIR-TASK]') || subj.includes('[MIR-REPLY]') || subj.includes('[MIR-ACK]') || subj.includes('[MIR-SYNC]')) {
    return true;
  }
  if (folder && mirFolder && folder.toLowerCase() === mirFolder.toLowerCase()) {
    return true;
  }
  if (headers) {
    // mailparser headers can be a Map or plain object
    const getHeader = (key) => {
      if (typeof headers.get === 'function') return headers.get(key);
      return headers[key] ?? headers[key.toLowerCase()];
    };
    const xMir = getHeader('x-mir-agent') || getHeader('x-mir-task') || getHeader('x-mir-collab');
    if (xMir) return true;
    const xMailer = String(getHeader('x-mailer') || '');
    if (/mir-mail/i.test(xMailer)) return true;
  }
  if (fromAddress && /\+mir@/i.test(fromAddress)) {
    return true;
  }
  return false;
}

export function shouldTriggerMirForEmail(account, meta = {}) {
  if (!account || account.mirAutoProcess === false) return false;

  // Hard block #1: do not trigger on mail we sent to ourselves (prevents Mir <-> Mir self loops)
  const fromAddress = String(meta.from?.address || meta.fromAddress || '').trim().toLowerCase();
  const selfAddress = String(account.email || '').trim().toLowerCase();
  if (fromAddress && selfAddress && fromAddress === selfAddress) return false;

  // Hard block #2: hop budget exhausted -> chain is too long, never auto-trigger
  const hop = meta.hop !== undefined && meta.hop !== null ? Number(meta.hop) || 0 : getMirHop(meta.headers);
  if (hop >= MAX_MIR_HOP) return false;

  const rule = account.mirTriggerRule || 'mir_only';
  if (rule === 'all_new') return true;
  const mirFolder = account.mirFolder || DEFAULT_MIR_FOLDER;
  if (rule === 'folder_only') {
    return Boolean(meta.folder && meta.folder.toLowerCase() === mirFolder.toLowerCase());
  }
  // default: 'mir_only'
  return isMirCollaborativeEmail({
    subject: meta.subject,
    headers: meta.headers,
    folder: meta.folder,
    mirFolder,
    fromAddress: meta.from?.address || meta.fromAddress || ''
  });
}

function formatAddressList(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((entry) => ({
      name: entry?.name ? String(entry.name) : '',
      address: entry?.address ? String(entry.address) : ''
    }))
    .filter((entry) => entry.address || entry.name);
}

function formatSingleAddress(list) {
  const arr = formatAddressList(list);
  if (arr.length === 0) return { name: '', address: '', display: '(未知发件人)' };
  const first = arr[0];
  return {
    ...first,
    display: first.name ? `${first.name} <${first.address}>` : first.address
  };
}

function normalizeFlags(flags) {
  if (!flags) return [];
  if (Array.isArray(flags)) return flags.map(String);
  if (flags instanceof Set) return Array.from(flags).map(String);
  return [];
}

export function buildImapOptions(account, overrides = {}) {
  return {
    host: account.imapHost,
    port: Number(account.imapPort) || 993,
    secure: Boolean(account.imapSecure),
    auth: {
      user: account.username || account.email,
      pass: account.password
    },
    tls: {
      rejectUnauthorized: account.rejectUnauthorized !== false
    },
    logger: false,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    ...overrides
  };
}

function buildSmtpOptions(account) {
  const port = Number(account.smtpPort) || 465;
  const secure = account.smtpSecure !== undefined ? Boolean(account.smtpSecure) : port === 465;
  return {
    host: account.smtpHost,
    port,
    secure,
    auth: {
      user: account.username || account.email,
      pass: account.password
    },
    tls: {
      rejectUnauthorized: account.rejectUnauthorized !== false
    },
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000
  };
}

function findSnippetPartId(structure) {
  if (!structure) return null;
  if (structure.type === 'text/plain' && structure.part) return structure.part;
  if (Array.isArray(structure.childNodes)) {
    for (const child of structure.childNodes) {
      const found = findSnippetPartId(child);
      if (found) return found;
    }
  }
  if (structure.type === 'text/html' && structure.part) return structure.part;
  return null;
}

async function compileRawMime(mailOptions) {
  const composer = new MailComposer(mailOptions);
  const compiled = composer.compile();
  return new Promise((resolve, reject) => {
    compiled.build((err, message) => {
      if (err) reject(err);
      else resolve(message);
    });
  });
}

export async function resolveMailboxPathOnClient(client, folderName = 'INBOX') {
  const targetName = String(folderName || 'INBOX').trim() || 'INBOX';
  if (typeof client?.list !== 'function') return null;
  const list = await client.list();
  if (!Array.isArray(list)) return null;
  const targetLower = targetName.toLowerCase();
  const exactPath = list.find((f) => f?.path === targetName);
  if (exactPath?.path) return exactPath.path;
  const exactName = list.find((f) => f?.name === targetName);
  if (exactName?.path) return exactName.path;
  const ciPath = list.find((f) => typeof f?.path === 'string' && f.path.toLowerCase() === targetLower);
  if (ciPath?.path) return ciPath.path;
  const ciName = list.find((f) => typeof f?.name === 'string' && f.name.toLowerCase() === targetLower);
  if (ciName?.path) return ciName.path;
  return null;
}

export async function lockMailboxWithCaseFallback(client, folderName = 'INBOX') {
  const target = String(folderName || 'INBOX').trim() || 'INBOX';
  try {
    const lock = await client.getMailboxLock(target);
    return { lock, path: target };
  } catch (err) {
    if (client?.isClosed || typeof client?.list !== 'function') {
      throw err;
    }
    let resolved = null;
    try {
      resolved = await resolveMailboxPathOnClient(client, target);
    } catch {
      throw err;
    }
    if (resolved && resolved !== target) {
      const lock = await client.getMailboxLock(resolved);
      return { lock, path: resolved };
    }
    throw err;
  }
}

export class MailService {
  constructor(accountStore, options = {}) {
    this.accountStore = accountStore;
    this.logger = options.logger || console;
    this._createImapClient = options.createImapClient || ((account, overrides) => new ImapFlow(buildImapOptions(account, overrides)));
    this._createSmtpTransport = options.createSmtpTransport || ((account) => nodemailer.createTransport(buildSmtpOptions(account)));
  }

  async _resolveAccount(accountInputOrId) {
    if (accountInputOrId && typeof accountInputOrId === 'object' && accountInputOrId.imapHost && accountInputOrId.password) {
      return accountInputOrId;
    }
    const id = typeof accountInputOrId === 'string' ? accountInputOrId : accountInputOrId?.id;
    const acc = await this.accountStore.get(id, { includeSecrets: true });
    if (!acc) {
      throw new Error(id ? `未找到邮箱账号: ${id}` : '尚未配置任何邮箱账号，请先添加邮箱账号');
    }
    if (!acc.password) {
      throw new Error(`账号 ${acc.email} 缺少密码或授权码`);
    }
    return acc;
  }

  async _withImap(account, fn) {
    const client = this._createImapClient(account);
    client.on('error', (err) => {
      this.logger?.warn?.('[mir-mail] IMAP client error:', err?.message || err);
    });
    await client.connect();
    try {
      return await fn(client);
    } finally {
      try {
        await client.logout();
      } catch {
        try {
          client.close();
        } catch {
          // ignore
        }
      }
    }
  }

  /**
   * Ensure the dedicated MIR isolation mailbox exists on an already-connected ImapFlow client.
   */
  async ensureMirFolderOnClient(client, folderName = DEFAULT_MIR_FOLDER) {
    const targetName = String(folderName || DEFAULT_MIR_FOLDER).trim() || DEFAULT_MIR_FOLDER;
    const existingPath = await resolveMailboxPathOnClient(client, targetName);
    if (existingPath) {
      return { path: existingPath, created: false, existed: true };
    }
    try {
      const res = await client.mailboxCreate(targetName);
      return { path: res?.path || targetName, created: Boolean(res?.created ?? true), existed: false };
    } catch (err) {
      // Some servers throw ALREADYEXISTS even if list missed it or due to namespace prefix
      const msg = String(err?.responseText || err?.message || err);
      if (/already\s*exists/i.test(msg)) {
        return { path: targetName, created: false, existed: true };
      }
      throw err;
    }
  }

  /**
   * Ensure the dedicated MIR folder exists for the given account (opens a short IMAP session).
   */
  async ensureMirFolder(accountIdOrInput, folderName) {
    const account = await this._resolveAccount(accountIdOrInput);
    const target = folderName || account.mirFolder || DEFAULT_MIR_FOLDER;
    return this._withImap(account, async (client) => {
      return this.ensureMirFolderOnClient(client, target);
    });
  }

  /**
   * Move message(s) by UID from sourceFolder to targetFolder (auto-creating targetFolder if needed).
   */
  async moveMessage({ accountId, folder = 'INBOX', targetFolder, uid, uids } = {}) {
    const account = await this._resolveAccount(accountId);
    const dest = String(targetFolder || account.mirFolder || DEFAULT_MIR_FOLDER).trim() || DEFAULT_MIR_FOLDER;
    const targetUids = Array.isArray(uids) ? uids.map(Number).filter(Boolean) : uid ? [Number(uid)] : [];
    if (targetUids.length === 0) throw new Error('uid 或 uids 不能为空');
    if (folder.toLowerCase() === dest.toLowerCase()) {
      return { ok: true, moved: false, folder, targetFolder: dest, uids: targetUids };
    }

    return this._withImap(account, async (client) => {
      const ensured = await this.ensureMirFolderOnClient(client, dest);
      const { lock, path: resolvedFolder } = await lockMailboxWithCaseFallback(client, folder);
      try {
        const range = targetUids.join(',');
        const moveRes = await client.messageMove(range, ensured.path, { uid: true });
        return {
          ok: true,
          moved: true,
          fromFolder: resolvedFolder,
          targetFolder: ensured.path,
          uids: targetUids,
          uidMap: moveRes?.uidMap ? Object.fromEntries(moveRes.uidMap) : null
        };
      } finally {
        lock.release();
      }
    });
  }

  /**
   * Append a copy of a sent/collaborative message into the MIR folder so both sent & received
   * MIR collaboration mails stay neatly isolated in the MIR folder.
   */
  async appendMessageToFolder({ accountId, folder, rawMime, flags = ['\\Seen'] } = {}) {
    const account = await this._resolveAccount(accountId);
    const dest = String(folder || account.mirFolder || DEFAULT_MIR_FOLDER).trim() || DEFAULT_MIR_FOLDER;
    return this._withImap(account, async (client) => {
      const ensured = await this.ensureMirFolderOnClient(client, dest);
      const res = await client.append(ensured.path, rawMime, flags);
      return {
        ok: true,
        folder: ensured.path,
        uid: res?.uid || null,
        uidValidity: res?.uidValidity ? String(res.uidValidity) : null
      };
    });
  }

  /**
   * Test both IMAP and SMTP connectivity + credentials.
   * Optionally ensures the MIR folder if ensureMirFolder: true is passed.
   */
  async testConnection(accountInput, options = {}) {
    const start = Date.now();
    const account = await this._resolveAccount(accountInput);
    const result = {
      ok: false,
      email: account.email,
      imap: { ok: false, folders: 0, error: null },
      smtp: { ok: false, error: null },
      mirFolder: null,
      durationMs: 0
    };

    try {
      await this._withImap(account, async (client) => {
        const list = await client.list();
        result.imap.ok = true;
        result.imap.folders = Array.isArray(list) ? list.length : 0;
        if (options.ensureMirFolder && account.mirIsolationEnabled !== false) {
          try {
            result.mirFolder = await this.ensureMirFolderOnClient(client, account.mirFolder || DEFAULT_MIR_FOLDER);
          } catch (folderErr) {
            result.mirFolder = {
              path: account.mirFolder || DEFAULT_MIR_FOLDER,
              created: false,
              error: folderErr?.message || String(folderErr)
            };
          }
        }
      });
    } catch (err) {
      result.imap.error = err?.responseText || err?.message || String(err);
    }

    try {
      const transport = this._createSmtpTransport(account);
      await transport.verify();
      result.smtp.ok = true;
      if (typeof transport.close === 'function') transport.close();
    } catch (err) {
      result.smtp.error = err?.response || err?.message || String(err);
    }

    result.ok = result.imap.ok && result.smtp.ok;
    result.durationMs = Date.now() - start;
    return result;
  }

  /**
   * List IMAP mailboxes/folders with unread/total counts.
   */
  async listFolders(accountId) {
    const account = await this._resolveAccount(accountId);
    const mirFolderLower = (account.mirFolder || DEFAULT_MIR_FOLDER).toLowerCase();
    return this._withImap(account, async (client) => {
      const folders = await client.list({ statusQuery: { messages: true, unseen: true } });
      const roleOrder = {
        '\\Inbox': 0,
        '\\Sent': 2,
        '\\Drafts': 3,
        '\\Flagged': 4,
        '\\Archive': 5,
        '\\Trash': 6,
        '\\Junk': 7
      };

      return folders
        .map((f) => ({
          path: f.path,
          name: f.name,
          delimiter: f.delimiter || '/',
          specialUse: f.specialUse || null,
          isMirFolder: f.path.toLowerCase() === mirFolderLower || f.name.toLowerCase() === mirFolderLower,
          flags: normalizeFlags(f.flags),
          total: f.status?.messages ?? null,
          unseen: f.status?.unseen ?? null,
          listed: f.listed !== false
        }))
        .sort((a, b) => {
          const oa = a.isMirFolder
            ? 1
            : (a.specialUse && a.specialUse in roleOrder ? roleOrder[a.specialUse] : (a.path.toUpperCase() === 'INBOX' ? 0 : 50));
          const ob = b.isMirFolder
            ? 1
            : (b.specialUse && b.specialUse in roleOrder ? roleOrder[b.specialUse] : (b.path.toUpperCase() === 'INBOX' ? 0 : 50));
          if (oa !== ob) return oa - ob;
          return a.path.localeCompare(b.path);
        });
    });
  }

  /**
   * Paginated list of messages in a folder (newest first).
   * If isolateMirOnList is requested (or auto-archive on MIR folder sync), moves matching MIR emails from INBOX to MIR folder.
   */
  async listMessages({ accountId, folder = 'INBOX', page = 1, pageSize = 25, unseenOnly = false } = {}) {
    const account = await this._resolveAccount(accountId);
    const safePage = Math.max(1, Number(page) || 1);
    const safeSize = Math.min(100, Math.max(1, Number(pageSize) || 25));

    return this._withImap(account, async (client) => {
      const { lock, path: resolvedFolder } = await lockMailboxWithCaseFallback(client, folder);
      try {
        const mailbox = client.mailbox;
        const totalInBox = mailbox?.exists || 0;
        if (totalInBox === 0) {
          return {
            accountId: account.id,
            folder: resolvedFolder,
            page: safePage,
            pageSize: safeSize,
            total: 0,
            hasMore: false,
            messages: []
          };
        }

        let targetUids = null;
        if (unseenOnly) {
          const matchedUids = await client.search({ seen: false }, { uid: true });
          const sorted = [...matchedUids].sort((a, b) => b - a);
          const startIdx = (safePage - 1) * safeSize;
          targetUids = sorted.slice(startIdx, startIdx + safeSize);
          if (targetUids.length === 0) {
            return {
              accountId: account.id,
              folder: resolvedFolder,
              page: safePage,
              pageSize: safeSize,
              total: sorted.length,
              hasMore: false,
              messages: []
            };
          }
          const messages = await this._fetchSummaries(client, targetUids, { uid: true });
          messages.sort((a, b) => b.uid - a.uid);
          return {
            accountId: account.id,
            folder: resolvedFolder,
            page: safePage,
            pageSize: safeSize,
            total: sorted.length,
            hasMore: startIdx + messages.length < sorted.length,
            messages
          };
        }

        const endSeq = Math.max(1, totalInBox - (safePage - 1) * safeSize);
        const startSeq = Math.max(1, endSeq - safeSize + 1);
        if ((safePage - 1) * safeSize >= totalInBox) {
          return {
            accountId: account.id,
            folder: resolvedFolder,
            page: safePage,
            pageSize: safeSize,
            total: totalInBox,
            hasMore: false,
            messages: []
          };
        }

        const range = `${startSeq}:${endSeq}`;
        const messages = await this._fetchSummaries(client, range, { uid: false });
        messages.sort((a, b) => b.uid - a.uid);

        return {
          accountId: account.id,
          folder: resolvedFolder,
          page: safePage,
          pageSize: safeSize,
          total: totalInBox,
          hasMore: startSeq > 1,
          messages
        };
      } finally {
        lock.release();
      }
    });
  }

  async _fetchSummaries(client, rangeOrUids, { uid = false } = {}) {
    const items = [];
    const fetchOpts = uid ? { uid: true } : undefined;

    for await (const msg of client.fetch(
      rangeOrUids,
      {
        uid: true,
        flags: true,
        envelope: true,
        size: true,
        bodyStructure: true,
        internalDate: true
      },
      fetchOpts
    )) {
      const flags = normalizeFlags(msg.flags);
      const from = formatSingleAddress(msg.envelope?.from);
      const to = formatAddressList(msg.envelope?.to);
      const cc = formatAddressList(msg.envelope?.cc);
      const dateIso = (msg.envelope?.date || msg.internalDate)
        ? new Date(msg.envelope?.date || msg.internalDate).toISOString()
        : null;
      const snippetPart = findSnippetPartId(msg.bodyStructure);
      const subject = msg.envelope?.subject || '(无主题)';

      items.push({
        uid: msg.uid,
        seq: msg.seq,
        messageId: msg.envelope?.messageId || null,
        subject,
        from,
        to,
        cc,
        date: dateIso,
        size: msg.size || 0,
        flags,
        seen: flags.includes('\\Seen'),
        flagged: flags.includes('\\Flagged'),
        isMir: isMirCollaborativeEmail({ subject, fromAddress: from.address }),
        hasAttachments: this._hasAttachmentInStructure(msg.bodyStructure),
        snippet: '',
        _snippetPart: snippetPart
      });
    }

    for (const item of items) {
      if (item._snippetPart && items.length <= 30) {
        try {
          const dl = await client.download(String(item.uid), item._snippetPart, { uid: true, maxBytes: 4096 });
          const chunks = [];
          for await (const chunk of dl.content) chunks.push(chunk);
          const raw = Buffer.concat(chunks).toString('utf-8');
          item.snippet = buildExcerpt(stripHtmlToText(raw), 140);
        } catch {
          item.snippet = '';
        }
      }
      delete item._snippetPart;
    }

    return items;
  }

  _hasAttachmentInStructure(node) {
    if (!node) return false;
    if (node.disposition === 'attachment') return true;
    if (node.dispositionParameters?.filename || node.parameters?.name) return true;
    if (Array.isArray(node.childNodes)) {
      return node.childNodes.some((c) => this._hasAttachmentInStructure(c));
    }
    return false;
  }

  /**
   * Read full message content (sanitized HTML + plain text + attachment metadata).
   */
  async readMessage({ accountId, folder = 'INBOX', uid, markSeen = true, includeAttachmentContent = false } = {}) {
    if (!uid) throw new Error('uid 参数不能为空');
    const account = await this._resolveAccount(accountId);
    const numericUid = Number(uid);

    return this._withImap(account, async (client) => {
      const { lock, path: resolvedFolder } = await lockMailboxWithCaseFallback(client, folder);
      try {
        const fetched = await client.fetchOne(
          String(numericUid),
          { uid: true, flags: true, source: true, size: true, envelope: true },
          { uid: true }
        );
        if (!fetched || !fetched.source) {
          throw new Error(`未找到邮件 UID=${numericUid} (folder=${resolvedFolder})`);
        }

        const parsed = await simpleParser(fetched.source);
        const flags = normalizeFlags(fetched.flags);

        if (markSeen && !flags.includes('\\Seen')) {
          try {
            await client.messageFlagsAdd(String(numericUid), ['\\Seen'], { uid: true });
            flags.push('\\Seen');
          } catch {
            // ignore flag update failure on read-only folders
          }
        }

        const rawHtml = typeof parsed.html === 'string' ? parsed.html : '';
        const textBody = parsed.text || (rawHtml ? stripHtmlToText(rawHtml) : '');
        const safeHtml = rawHtml ? sanitizeEmailHtml(rawHtml) : '';

        const attachments = (parsed.attachments || []).map((att, idx) => ({
          index: idx,
          filename: att.filename || `attachment-${idx + 1}`,
          contentType: att.contentType || 'application/octet-stream',
          size: att.size || att.content?.length || 0,
          contentDisposition: att.contentDisposition || 'attachment',
          contentId: att.cid || null,
          ...(includeAttachmentContent && att.content
            ? { contentBase64: att.content.toString('base64') }
            : {})
        }));

        const references = Array.isArray(parsed.references)
          ? parsed.references
          : parsed.references
            ? [String(parsed.references)]
            : [];

        const from = formatSingleAddress(parsed.from?.value || fetched.envelope?.from);

        return {
          accountId: account.id,
          folder: resolvedFolder,
          uid: fetched.uid,
          messageId: parsed.messageId || fetched.envelope?.messageId || null,
          inReplyTo: parsed.inReplyTo || null,
          references,
          subject: parsed.subject || '(无主题)',
          from,
          to: formatAddressList(parsed.to?.value || fetched.envelope?.to),
          cc: formatAddressList(parsed.cc?.value || fetched.envelope?.cc),
          replyTo: formatAddressList(parsed.replyTo?.value),
          date: parsed.date ? parsed.date.toISOString() : null,
          flags,
          seen: flags.includes('\\Seen'),
          flagged: flags.includes('\\Flagged'),
          isMir: isMirCollaborativeEmail({
            subject: parsed.subject,
            headers: parsed.headers,
            folder: resolvedFolder,
            mirFolder: account.mirFolder || DEFAULT_MIR_FOLDER,
            fromAddress: from.address
          }),
          mirHop: getMirHop(parsed.headers),
          text: textBody,
          html: safeHtml,
          attachments
        };
      } finally {
        lock.release();
      }
    });
  }

  /**
   * Download a specific attachment buffer by UID & attachment index.
   */
  async getAttachment({ accountId, folder = 'INBOX', uid, attachmentIndex = 0 } = {}) {
    const detail = await this.readMessage({
      accountId,
      folder,
      uid,
      markSeen: false,
      includeAttachmentContent: true
    });
    const att = detail.attachments[Number(attachmentIndex)];
    if (!att) throw new Error(`未找到附件 #${attachmentIndex}`);
    return att;
  }

  /**
   * Search messages by keyword (matches subject/from/to/body via IMAP SEARCH OR).
   */
  async searchMessages({ accountId, folder = 'INBOX', query = '', limit = 30, unseenOnly = false } = {}) {
    const account = await this._resolveAccount(accountId);
    const trimmed = String(query || '').trim();
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));

    if (!trimmed && !unseenOnly) {
      const pageRes = await this.listMessages({ accountId, folder, page: 1, pageSize: safeLimit });
      return { ...pageRes, query: '' };
    }

    return this._withImap(account, async (client) => {
      const { lock, path: resolvedFolder } = await lockMailboxWithCaseFallback(client, folder);
      try {
        let uids = [];
        const baseCriteria = unseenOnly ? { seen: false } : {};
        if (trimmed) {
          try {
            uids = await client.search(
              {
                ...baseCriteria,
                or: [
                  { subject: trimmed },
                  { from: trimmed },
                  { body: trimmed }
                ]
              },
              { uid: true }
            );
          } catch {
            uids = await client.search({ ...baseCriteria, subject: trimmed }, { uid: true });
          }
        } else {
          uids = await client.search(baseCriteria, { uid: true });
        }

        const sorted = [...uids].sort((a, b) => b - a).slice(0, safeLimit);
        if (sorted.length === 0) {
          return {
            accountId: account.id,
            folder: resolvedFolder,
            query: trimmed,
            total: 0,
            messages: []
          };
        }

        const messages = await this._fetchSummaries(client, sorted, { uid: true });
        messages.sort((a, b) => b.uid - a.uid);

        return {
          accountId: account.id,
          folder: resolvedFolder,
          query: trimmed,
          total: uids.length,
          messages
        };
      } finally {
        lock.release();
      }
    });
  }

  /**
   * Mark message(s) as read/unread or flagged/unflagged.
   */
  async setFlags({ accountId, folder = 'INBOX', uid, uids, seen, flagged } = {}) {
    const account = await this._resolveAccount(accountId);
    const targetUids = Array.isArray(uids) ? uids.map(Number) : uid ? [Number(uid)] : [];
    if (targetUids.length === 0) throw new Error('uid 或 uids 不能为空');

    return this._withImap(account, async (client) => {
      const { lock, path: resolvedFolder } = await lockMailboxWithCaseFallback(client, folder);
      try {
        const range = targetUids.join(',');
        if (seen === true) {
          await client.messageFlagsAdd(range, ['\\Seen'], { uid: true });
        } else if (seen === false) {
          await client.messageFlagsRemove(range, ['\\Seen'], { uid: true });
        }
        if (flagged === true) {
          await client.messageFlagsAdd(range, ['\\Flagged'], { uid: true });
        } else if (flagged === false) {
          await client.messageFlagsRemove(range, ['\\Flagged'], { uid: true });
        }
        return { ok: true, folder: resolvedFolder, uids: targetUids, seen, flagged };
      } finally {
        lock.release();
      }
    });
  }

  /**
   * Isolate collaborative MIR emails currently sitting in INBOX (or another folder) into the dedicated MIR folder.
   */
  async isolateMirEmails({ accountId, sourceFolder = 'INBOX', limit = 30 } = {}) {
    const account = await this._resolveAccount(accountId);
    if (account.mirIsolationEnabled === false) {
      return { ok: true, isolatedCount: 0, targetFolder: null, uids: [] };
    }
    const dest = account.mirFolder || DEFAULT_MIR_FOLDER;
    if (sourceFolder.toLowerCase() === dest.toLowerCase()) {
      return { ok: true, isolatedCount: 0, targetFolder: dest, uids: [] };
    }

    return this._withImap(account, async (client) => {
      const ensured = await this.ensureMirFolderOnClient(client, dest);
      const { lock } = await lockMailboxWithCaseFallback(client, sourceFolder);
      try {
        let uids = [];
        try {
          uids = await client.search(
            {
              or: [
                { subject: '[MIR]' },
                { subject: '[MIR-TASK]' },
                { subject: '[MIR-REPLY]' },
                { subject: '[MIR-ACK]' },
                { header: { 'X-Mir-Agent': '' } }
              ]
            },
            { uid: true }
          );
        } catch {
          uids = await client.search({ subject: '[MIR' }, { uid: true }).catch(() => []);
        }

        const targetUids = [...uids].sort((a, b) => b - a).slice(0, limit);
        if (targetUids.length === 0) {
          return { ok: true, isolatedCount: 0, targetFolder: ensured.path, uids: [] };
        }
        await client.messageMove(targetUids.join(','), ensured.path, { uid: true });
        return {
          ok: true,
          isolatedCount: targetUids.length,
          targetFolder: ensured.path,
          uids: targetUids
        };
      } finally {
        lock.release();
      }
    });
  }

  /**
   * Send an email (or reply with In-Reply-To & References) via SMTP.
   * When collaborative / mirIsolation is enabled, appends a copy into the dedicated MIR folder
   * and optionally tags the subject / adds X-Mir-Agent headers.
   */
  async sendMessage({
    accountId,
    to,
    cc,
    bcc,
    subject,
    text,
    html,
    inReplyTo,
    references,
    attachments,
    isMirCollaborative = false,
    mirTag = '',
    isolateCopy,
    hop = 0
  } = {}) {
    const account = await this._resolveAccount(accountId);
    const toList = Array.isArray(to) ? to.join(', ') : String(to || '').trim();
    if (!toList) throw new Error('收件人 (to) 不能为空');

    let safeSubject = String(subject ?? '').trim() || '(无主题)';
    const explicitTag = String(mirTag || '').trim();
    const hasMirPrefix = isMirCollaborativeEmail({ subject: safeSubject });
    const collab = Boolean(isMirCollaborative || explicitTag || hasMirPrefix);

    if (collab && !hasMirPrefix) {
      const tag = explicitTag || account.mirPrefixTag || '[MIR]';
      safeSubject = `${tag} ${safeSubject}`;
    }

    const transport = this._createSmtpTransport(account);

    const incomingHop = Math.max(0, Number.parseInt(String(hop ?? 0), 10) || 0);
    const outboundHop = incomingHop + 1;

    const extraHeaders = {};
    if (collab) {
      extraHeaders['X-Mir-Agent'] = 'mir-mail/1.0';
      extraHeaders['X-Mir-Collab'] = 'true';
      // Anti ping-pong: outbound collaborative mail carries incoming hop + 1 (1 when no hop given)
      extraHeaders[MIR_HOP_HEADER] = String(outboundHop);
    }

    const mailOptions = {
      from: account.name ? `"${account.name.replace(/"/g, '')}" <${account.email}>` : account.email,
      to: toList,
      ...(cc ? { cc: Array.isArray(cc) ? cc.join(', ') : String(cc) } : {}),
      ...(bcc ? { bcc: Array.isArray(bcc) ? bcc.join(', ') : String(bcc) } : {}),
      subject: safeSubject,
      ...(text !== undefined ? { text: String(text) } : {}),
      ...(html !== undefined ? { html: String(html) } : {}),
      ...(inReplyTo ? { inReplyTo: String(inReplyTo) } : {}),
      ...(references ? { references: Array.isArray(references) ? references : String(references) } : {}),
      ...(Array.isArray(attachments) && attachments.length > 0 ? { attachments } : {}),
      ...(Object.keys(extraHeaders).length > 0 ? { headers: extraHeaders } : {})
    };

    if (!mailOptions.text && !mailOptions.html) {
      mailOptions.text = '';
    }

    let info;
    try {
      info = await transport.sendMail(mailOptions);
    } finally {
      if (typeof transport.close === 'function') transport.close();
    }

    const shouldAppendToMir =
      isolateCopy !== undefined
        ? Boolean(isolateCopy)
        : (account.mirIsolationEnabled !== false && collab);

    let isolatedToFolder = null;
    let isolationError = null;
    if (shouldAppendToMir) {
      try {
        const mimeBuffer = await compileRawMime({
          ...mailOptions,
          ...(info.messageId && !mailOptions.messageId ? { messageId: info.messageId } : {})
        });
        const appendRes = await this.appendMessageToFolder({
          accountId: account,
          folder: account.mirFolder || DEFAULT_MIR_FOLDER,
          rawMime: mimeBuffer,
          flags: ['\\Seen']
        });
        isolatedToFolder = appendRes.folder;
      } catch (err) {
        isolationError = err?.message || String(err);
        this.logger?.warn?.('[mir-mail] Failed to append sent collaborative mail to MIR folder:', isolationError);
      }
    }

    return {
      ok: true,
      accountId: account.id,
      from: account.email,
      to: toList,
      subject: safeSubject,
      messageId: info.messageId || null,
      accepted: info.accepted || [],
      rejected: info.rejected || [],
      response: info.response || '',
      isMirCollaborative: collab,
      hop: collab ? outboundHop : null,
      isolatedToFolder,
      ...(isolationError ? { isolationError } : {})
    };
  }
}
