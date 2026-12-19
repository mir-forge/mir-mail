import { mkdir, readFile, writeFile, rename, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir, platform } from 'node:os';
import { randomUUID } from 'node:crypto';
import { PROVIDER_PRESETS, inferPresetFromEmail } from './presets.js';

/**
 * Resolve MIR plugin data directory consistently across Main Process and MCP Server.
 * Priority:
 * 1. Explicit dataDir argument or MIR_MAIL_DATA_DIR env
 * 2. Electron userData path (~Library/Application Support/mir/plugin-data/mir-mail on macOS) if it exists or userData passed
 * 3. ~/.mir/plugins-data/mir-mail (canonical cross-process shared directory)
 *
 * We also write a mirror or resolve to a single canonical path so Main Process and MCP Server
 * always read/write the exact same accounts.json!
 */
export function resolveMailDataDir(explicitDir) {
  if (explicitDir && String(explicitDir).trim()) {
    return resolve(String(explicitDir).trim());
  }
  if (process.env.MIR_MAIL_DATA_DIR && process.env.MIR_MAIL_DATA_DIR.trim()) {
    const envDir = process.env.MIR_MAIL_DATA_DIR.trim();
    // If MIR didn't expand ${pluginDataDir}, ignore literal placeholder
    if (!envDir.includes('${')) {
      return resolve(envDir);
    }
  }
  const mirCanonical = join(homedir(), '.mir', 'plugins-data', 'mir-mail');
  if (existsSync(join(mirCanonical, 'accounts.json'))) {
    return mirCanonical;
  }
  // Check Electron userData locations (mir / mir-dev) as fallback
  const plat = platform();
  const candidates = [];
  if (plat === 'darwin') {
    candidates.push(join(homedir(), 'Library', 'Application Support', 'mir', 'plugin-data', 'mir-mail'));
    candidates.push(join(homedir(), 'Library', 'Application Support', 'mir-dev', 'plugin-data', 'mir-mail'));
  } else if (plat === 'win32' && process.env.APPDATA) {
    candidates.push(join(process.env.APPDATA, 'mir', 'plugin-data', 'mir-mail'));
  } else {
    const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
    candidates.push(join(xdg, 'mir', 'plugin-data', 'mir-mail'));
  }
  for (const c of candidates) {
    if (existsSync(join(c, 'accounts.json'))) return c;
  }
  return mirCanonical;
}

export function normalizeAccountInput(input = {}, existing = null) {
  const email = String(input.email ?? existing?.email ?? '').trim();
  const provider = String(input.provider ?? existing?.provider ?? inferPresetFromEmail(email)).trim() || 'custom';
  const preset = PROVIDER_PRESETS[provider] || PROVIDER_PRESETS.custom;

  const id = String(input.id ?? existing?.id ?? randomUUID()).trim();
  const name = String(input.name ?? existing?.name ?? (email ? email.split('@')[0] : 'New Account')).trim();
  const username = String(input.username ?? existing?.username ?? email).trim();
  const password = input.password !== undefined && input.password !== ''
    ? String(input.password)
    : String(existing?.password ?? '');

  const imapHost = String(input.imapHost ?? existing?.imapHost ?? preset.imapHost ?? '').trim();
  const imapPort = Number(input.imapPort ?? existing?.imapPort ?? preset.imapPort ?? 993) || 993;
  const imapSecure = input.imapSecure !== undefined
    ? Boolean(input.imapSecure)
    : (existing?.imapSecure !== undefined ? Boolean(existing.imapSecure) : Boolean(preset.imapSecure));

  const smtpHost = String(input.smtpHost ?? existing?.smtpHost ?? preset.smtpHost ?? '').trim();
  const smtpPort = Number(input.smtpPort ?? existing?.smtpPort ?? preset.smtpPort ?? 465) || 465;
  const smtpSecure = input.smtpSecure !== undefined
    ? Boolean(input.smtpSecure)
    : (existing?.smtpSecure !== undefined ? Boolean(existing.smtpSecure) : Boolean(preset.smtpSecure));

  const rejectUnauthorized = input.rejectUnauthorized !== undefined
    ? Boolean(input.rejectUnauthorized)
    : (existing?.rejectUnauthorized !== undefined ? Boolean(existing.rejectUnauthorized) : true);

  const isDefault = input.isDefault !== undefined
    ? Boolean(input.isDefault)
    : Boolean(existing?.isDefault);

  const signature = input.signature !== undefined
    ? String(input.signature)
    : String(existing?.signature ?? '');

  // Isolation & near-realtime collaboration settings
  const mirIsolationEnabled = input.mirIsolationEnabled !== undefined
    ? Boolean(input.mirIsolationEnabled)
    : (existing?.mirIsolationEnabled !== undefined ? Boolean(existing.mirIsolationEnabled) : true);

  const rawFolder = input.mirFolder !== undefined ? String(input.mirFolder).trim() : (existing?.mirFolder ?? 'MIR');
  const mirFolder = rawFolder || 'MIR';

  const mirRealtimeEnabled = input.mirRealtimeEnabled !== undefined
    ? Boolean(input.mirRealtimeEnabled)
    : (existing?.mirRealtimeEnabled !== undefined ? Boolean(existing.mirRealtimeEnabled) : true);

  const mirAutoProcess = input.mirAutoProcess !== undefined
    ? Boolean(input.mirAutoProcess)
    : (existing?.mirAutoProcess !== undefined ? Boolean(existing.mirAutoProcess) : true);

  const mirTriggerRuleRaw = input.mirTriggerRule ?? existing?.mirTriggerRule ?? 'mir_only';
  const mirTriggerRule = ['mir_only', 'all_new', 'folder_only'].includes(mirTriggerRuleRaw)
    ? mirTriggerRuleRaw
    : 'mir_only';

  const mirPrefixTag = input.mirPrefixTag !== undefined
    ? (String(input.mirPrefixTag).trim() || '[MIR]')
    : (existing?.mirPrefixTag || '[MIR]');

  return {
    id,
    name,
    email,
    provider,
    username,
    password,
    imapHost,
    imapPort,
    imapSecure,
    smtpHost,
    smtpPort,
    smtpSecure,
    rejectUnauthorized,
    isDefault,
    signature,
    mirIsolationEnabled,
    mirFolder,
    mirRealtimeEnabled,
    mirAutoProcess,
    mirTriggerRule,
    mirPrefixTag,
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

export function sanitizeAccountForClient(account) {
  if (!account) return null;
  const { password, ...rest } = account;
  return {
    ...rest,
    hasPassword: Boolean(password && password.length > 0)
  };
}

export class AccountStore {
  constructor(dataDir) {
    this.directory = resolveMailDataDir(dataDir);
    this.accountsPath = join(this.directory, 'accounts.json');
    this.mirrorDirs = [];
    this._tail = Promise.resolve();
  }

  /**
   * Optional additional mirror directory (e.g. ~/.mir/plugins-data/mir-mail when primary is Electron pluginDataDir,
   * or vice-versa) so standalone CLI / MCP tools always see up-to-date accounts.
   */
  addMirrorDir(dir) {
    const resolved = resolve(String(dir));
    if (resolved !== this.directory && !this.mirrorDirs.includes(resolved)) {
      this.mirrorDirs.push(resolved);
    }
  }

  async _ensureDir(dir) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }

  async _readRaw() {
    try {
      const content = await readFile(this.accountsPath, 'utf-8');
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) {
        return { version: 1, accounts: parsed };
      }
      return {
        version: parsed.version || 1,
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : []
      };
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return { version: 1, accounts: [] };
      }
      throw new Error(`无法读取邮箱账号配置文件 ${this.accountsPath}: ${err.message}`);
    }
  }

  async _writeAtomic(filePath, payload) {
    const dir = resolve(filePath, '..');
    await this._ensureDir(dir);
    const tmp = join(dir, `.accounts-${randomUUID()}.tmp`);
    await writeFile(tmp, JSON.stringify(payload, null, 2), { mode: 0o600, flag: 'wx' });
    await rename(tmp, filePath);
    try {
      await chmod(filePath, 0o600);
    } catch {
      // ignore chmod errors on unsupported fs
    }
  }

  async _writeAll(payload) {
    await this._writeAtomic(this.accountsPath, payload);
    for (const mirror of this.mirrorDirs) {
      try {
        await this._writeAtomic(join(mirror, 'accounts.json'), payload);
      } catch {
        // non-fatal mirror failure
      }
    }
  }

  async list({ includeSecrets = false } = {}) {
    const data = await this._readRaw();
    return includeSecrets ? data.accounts : data.accounts.map(sanitizeAccountForClient);
  }

  async get(accountId, { includeSecrets = false } = {}) {
    const data = await this._readRaw();
    let found = null;
    if (accountId) {
      found = data.accounts.find((a) => a.id === accountId || a.email === accountId) || null;
    } else {
      found = data.accounts.find((a) => a.isDefault) || data.accounts[0] || null;
    }
    if (!found) return null;
    return includeSecrets ? found : sanitizeAccountForClient(found);
  }

  async save(input) {
    const work = this._tail.then(async () => {
      const data = await this._readRaw();
      const idx = input.id ? data.accounts.findIndex((a) => a.id === input.id) : -1;
      const existing = idx >= 0 ? data.accounts[idx] : null;
      const nextAcc = normalizeAccountInput(input, existing);

      if (!nextAcc.email) throw new Error('邮箱地址不能为空');
      if (!nextAcc.imapHost) throw new Error('IMAP 服务器地址不能为空');
      if (!nextAcc.smtpHost) throw new Error('SMTP 服务器地址不能为空');
      if (!nextAcc.password) throw new Error('邮箱密码或授权码不能为空');

      if (nextAcc.isDefault || data.accounts.length === 0) {
        nextAcc.isDefault = true;
        for (const a of data.accounts) a.isDefault = false;
      }

      if (idx >= 0) {
        data.accounts[idx] = nextAcc;
      } else {
        data.accounts.push(nextAcc);
      }

      await this._writeAll(data);
      return sanitizeAccountForClient(nextAcc);
    });
    this._tail = work.catch(() => {});
    return work;
  }

  async setDefault(accountId) {
    const work = this._tail.then(async () => {
      const data = await this._readRaw();
      const target = data.accounts.find((a) => a.id === accountId);
      if (!target) throw new Error(`未找到账号: ${accountId}`);
      for (const a of data.accounts) {
        a.isDefault = a.id === accountId;
      }
      await this._writeAll(data);
      return sanitizeAccountForClient(target);
    });
    this._tail = work.catch(() => {});
    return work;
  }

  async remove(accountId) {
    const work = this._tail.then(async () => {
      const data = await this._readRaw();
      const idx = data.accounts.findIndex((a) => a.id === accountId);
      if (idx < 0) return { removed: false };
      const [removed] = data.accounts.splice(idx, 1);
      if (removed.isDefault && data.accounts.length > 0) {
        data.accounts[0].isDefault = true;
      }
      await this._writeAll(data);
      return { removed: true, id: accountId };
    });
    this._tail = work.catch(() => {});
    return work;
  }
}
