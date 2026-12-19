import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { AccountStore, resolveMailDataDir } from '../shared/store.js';
import { MailService } from '../shared/mail-service.js';
import { getPresetList, inferPresetFromEmail } from '../shared/presets.js';
import { MailWatcher } from './watcher.js';

let activeService = null;

function wrap(fn) {
  return async (...args) => {
    try {
      const data = await fn(...args);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        error: err?.responseText || err?.response || err?.message || String(err)
      };
    }
  };
}

export async function activate(ctx) {
  const canonicalDir = join(ctx.paths.home, '.mir', 'plugins-data', 'mir-mail');
  const electronDataDir = join(ctx.paths.userData, 'plugin-data', 'mir-mail');

  // Prefer canonical ~/.mir/plugins-data/mir-mail if already present, else use electron pluginDataDir
  // and mirror to canonicalDir so MCP server / CLI always stays in sync!
  const primaryDir = existsSync(join(canonicalDir, 'accounts.json'))
    ? canonicalDir
    : electronDataDir || resolveMailDataDir();

  const accountStore = new AccountStore(primaryDir);
  accountStore.addMirrorDir(canonicalDir);
  if (electronDataDir) accountStore.addMirrorDir(electronDataDir);

  const mailService = new MailService(accountStore, { logger: ctx.logger });
  const watcher = new MailWatcher({
    accountStore,
    mailService,
    ctx,
    dataDir: primaryDir
  });

  activeService = { accountStore, mailService, watcher, ctx };

  // Presets
  ctx.ipc.registerHandler('presets:list', wrap(async () => ({
    presets: getPresetList()
  })));

  ctx.ipc.registerHandler('presets:infer', wrap(async (email) => ({
    provider: inferPresetFromEmail(email)
  })));

  // Account management
  ctx.ipc.registerHandler('accounts:list', wrap(async () => {
    const accounts = await accountStore.list({ includeSecrets: false });
    return { accounts, dataDir: accountStore.directory };
  }));

  ctx.ipc.registerHandler('accounts:save', wrap(async (input) => {
    const account = await accountStore.save(input);
    let mirFolderResult = null;
    if (account.mirIsolationEnabled !== false) {
      try {
        mirFolderResult = await mailService.ensureMirFolder(account.id, account.mirFolder);
      } catch (err) {
        mirFolderResult = {
          path: account.mirFolder || 'MIR',
          created: false,
          error: err?.message || String(err)
        };
      }
    }
    await watcher.syncAccounts();
    ctx.ipc.send('accounts:changed', { action: 'save', accountId: account.id });
    return { account, mirFolder: mirFolderResult };
  }));

  ctx.ipc.registerHandler('accounts:remove', wrap(async (accountId) => {
    const res = await accountStore.remove(accountId);
    await watcher.syncAccounts();
    ctx.ipc.send('accounts:changed', { action: 'remove', accountId });
    return res;
  }));

  ctx.ipc.registerHandler('accounts:setDefault', wrap(async (accountId) => {
    const account = await accountStore.setDefault(accountId);
    ctx.ipc.send('accounts:changed', { action: 'setDefault', accountId });
    return { account };
  }));

  ctx.ipc.registerHandler('accounts:test', wrap(async (input) => {
    let payload = input;
    if (input && typeof input === 'object' && input.id && !input.password) {
      const existing = await accountStore.get(input.id, { includeSecrets: true });
      if (existing) {
        payload = { ...existing, ...input, password: existing.password };
      }
    }
    return mailService.testConnection(payload, {
      ensureMirFolder: Boolean(input?.ensureMirFolder)
    });
  }));

  // Mail folders & messages
  ctx.ipc.registerHandler('mail:folders', wrap(async (accountId) => {
    const folders = await mailService.listFolders(accountId);
    return { folders };
  }));

  ctx.ipc.registerHandler('mail:ensureMirFolder', wrap(async (params) => {
    const accountId = typeof params === 'string' ? params : params?.accountId;
    const folderName = typeof params === 'object' ? params?.folderName : undefined;
    return mailService.ensureMirFolder(accountId, folderName);
  }));

  ctx.ipc.registerHandler('mail:isolateMir', wrap(async (params) => {
    return mailService.isolateMirEmails(params || {});
  }));

  ctx.ipc.registerHandler('mail:move', wrap(async (params) => {
    return mailService.moveMessage(params || {});
  }));

  ctx.ipc.registerHandler('mail:list', wrap(async (params) => {
    return mailService.listMessages(params || {});
  }));

  ctx.ipc.registerHandler('mail:read', wrap(async (params) => {
    return mailService.readMessage(params || {});
  }));

  ctx.ipc.registerHandler('mail:search', wrap(async (params) => {
    return mailService.searchMessages(params || {});
  }));

  ctx.ipc.registerHandler('mail:setFlags', wrap(async (params) => {
    return mailService.setFlags(params || {});
  }));

  ctx.ipc.registerHandler('mail:send', wrap(async (params) => {
    return mailService.sendMessage(params || {});
  }));

  ctx.ipc.registerHandler('mail:watcherStatus', wrap(async () => {
    return { runners: watcher.getStatus() };
  }));

  ctx.ipc.registerHandler('mail:syncNow', wrap(async (accountId) => {
    const accounts = accountId
      ? [await accountStore.get(accountId, { includeSecrets: true })].filter(Boolean)
      : await accountStore.list({ includeSecrets: true });
    let processed = 0;
    for (const acc of accounts) {
      const res = await watcher.scanAccountInbox(acc);
      processed += res?.processed || 0;
    }
    return { processed, runners: watcher.getStatus() };
  }));

  ctx.ipc.registerHandler('mail:saveAttachment', wrap(async (params) => {
    const att = await mailService.getAttachment(params || {});
    const { canceled, filePath } = await ctx.dialog.showSaveDialog({
      title: '保存附件',
      defaultPath: join(ctx.paths.home, 'Downloads', att.filename || 'attachment')
    });
    if (canceled || !filePath) return { saved: false };
    const buf = Buffer.from(att.contentBase64 || '', 'base64');
    await writeFile(filePath, buf);
    return { saved: true, filePath, filename: att.filename, size: buf.length };
  }));

  ctx.ipc.registerHandler('shell:openExternal', wrap(async (url) => {
    const clean = String(url || '').trim();
    if (!/^https?:\/\//i.test(clean) && !/^mailto:/i.test(clean)) {
      throw new Error('仅支持打开 http/https/mailto 链接');
    }
    await ctx.shell.openExternal(clean);
    return { opened: true };
  }));

  // Start near-realtime IDLE watcher in background (non-blocking)
  watcher.start().catch((err) => {
    ctx.logger?.warn?.('[mir-mail] Failed to start MailWatcher:', err?.message || err);
  });

  ctx.logger.info(`mir-mail main plugin activated (dataDir=${accountStore.directory})`);
}

export async function deactivate() {
  if (activeService?.watcher) {
    try {
      await activeService.watcher.stop();
    } catch {
      // ignore
    }
  }
  activeService = null;
}
