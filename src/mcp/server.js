import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { AccountStore, resolveMailDataDir } from '../shared/store.js';
import { MailService } from '../shared/mail-service.js';

function textResult(data) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
  };
}

function errorResult(err) {
  const msg = err?.responseText || err?.response || err?.message || String(err);
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: msg }, null, 2) }]
  };
}

export function createMailMcpServer({ dataDir, mailService: customService, accountStore: customStore } = {}) {
  const accountStore = customStore || new AccountStore(resolveMailDataDir(dataDir));
  const mailService = customService || new MailService(accountStore, { logger: console });

  const server = new McpServer({
    name: 'mir-mail',
    version: '0.1.0'
  });

  server.tool(
    'mail_list_accounts',
    '列出当前 MIR Mail 插件中已配置的邮箱账号（脱敏，不含密码/授权码，含专属 MIR 隔离文件夹与监听规则配置），用于确定 accountId。',
    {},
    async () => {
      try {
        const accounts = await accountStore.list({ includeSecrets: false });
        return textResult({
          ok: true,
          dataDir: accountStore.directory,
          count: accounts.length,
          accounts
        });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'mail_list_folders',
    '列出指定邮箱账号的 IMAP 文件夹（如 INBOX、MIR、Sent、Drafts、Trash）及未读数/总邮件数。',
    {
      accountId: z.string().optional().describe('可选：账号 ID 或邮箱地址；不传则使用默认账号')
    },
    async ({ accountId }) => {
      try {
        const folders = await mailService.listFolders(accountId);
        return textResult({ ok: true, folders });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'mail_ensure_mir_folder',
    '检查并在邮箱中创建专属 MIR 隔离文件夹（默认 MIR），防止协同邮件污染用户个人收件箱。',
    {
      accountId: z.string().optional().describe('可选：账号 ID 或邮箱地址；不传则使用默认账号'),
      folderName: z.string().optional().describe('可选：指定隔离文件夹名，不传则使用账号配置（默认 MIR）')
    },
    async ({ accountId, folderName }) => {
      try {
        const res = await mailService.ensureMirFolder(accountId, folderName);
        return textResult({ ok: true, ...res });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'mail_isolate_mir_messages',
    '将收件箱（INBOX）中带 [MIR] / [MIR-TASK] / [MIR-REPLY] 等协同标识的邮件批量移动到专属 MIR 文件夹，保持个人收件箱整洁。',
    {
      accountId: z.string().optional().describe('可选：账号 ID 或邮箱地址；不传则使用默认账号'),
      sourceFolder: z.string().default('INBOX').describe('源文件夹，默认 INBOX'),
      limit: z.number().int().min(1).max(100).default(30).describe('单次最多隔离条数')
    },
    async ({ accountId, sourceFolder, limit }) => {
      try {
        const res = await mailService.isolateMirEmails({ accountId, sourceFolder, limit });
        return textResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'mail_move_message',
    '将指定 UID 的邮件移动到目标文件夹（如将协同邮件归档到 MIR 文件夹）。',
    {
      accountId: z.string().optional().describe('可选：账号 ID 或邮箱地址；不传则使用默认账号'),
      folder: z.string().default('INBOX').describe('当前所在文件夹'),
      targetFolder: z.string().optional().describe('目标文件夹，不传则默认移动到账号专属 MIR 文件夹'),
      uid: z.number().int().positive().describe('邮件 UID')
    },
    async ({ accountId, folder, targetFolder, uid }) => {
      try {
        const res = await mailService.moveMessage({ accountId, folder, targetFolder, uid });
        return textResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'mail_list_messages',
    '分页拉取指定文件夹的邮件列表（含 uid、主题、发件人、时间、未读标记 seen、isMir 协同标识、摘要 snippet、是否有附件）。',
    {
      accountId: z.string().optional().describe('可选：账号 ID 或邮箱地址；不传则使用默认账号'),
      folder: z.string().default('INBOX').describe('文件夹路径，默认 INBOX（查 Mir 协同邮件可传 MIR）'),
      page: z.number().int().min(1).default(1).describe('页码（从 1 开始，最新邮件在最前）'),
      pageSize: z.number().int().min(1).max(100).default(20).describe('每页条数，默认 20'),
      unseenOnly: z.boolean().default(false).describe('是否仅拉取未读邮件')
    },
    async ({ accountId, folder, page, pageSize, unseenOnly }) => {
      try {
        const res = await mailService.listMessages({ accountId, folder, page, pageSize, unseenOnly });
        return textResult({ ok: true, ...res });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'mail_read_message',
    '按 UID 读取指定邮件的完整正文（纯文本与安全清洗后的 HTML）、发件人/收件人/抄送、Message-ID、References 与附件列表。',
    {
      accountId: z.string().optional().describe('可选：账号 ID 或邮箱地址；不传则使用默认账号'),
      folder: z.string().default('INBOX').describe('文件夹路径，默认 INBOX'),
      uid: z.number().int().positive().describe('邮件 UID'),
      markSeen: z.boolean().default(false).describe('读取后是否自动标记为已读（AI 查询摘要时建议传 false，避免误清未读状态）')
    },
    async ({ accountId, folder, uid, markSeen }) => {
      try {
        const message = await mailService.readMessage({ accountId, folder, uid, markSeen });
        return textResult({ ok: true, message });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'mail_search_messages',
    '按关键词搜索指定文件夹中的邮件（匹配主题、发件人或正文）。',
    {
      accountId: z.string().optional().describe('可选：账号 ID 或邮箱地址；不传则使用默认账号'),
      folder: z.string().default('INBOX').describe('文件夹路径，默认 INBOX'),
      query: z.string().describe('搜索关键词'),
      limit: z.number().int().min(1).max(100).default(20).describe('最多返回条数'),
      unseenOnly: z.boolean().default(false).describe('是否仅搜索未读邮件')
    },
    async ({ accountId, folder, query, limit, unseenOnly }) => {
      try {
        const res = await mailService.searchMessages({ accountId, folder, query, limit, unseenOnly });
        return textResult({ ok: true, ...res });
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  server.tool(
    'mail_send_message',
    '通过 SMTP 发送新邮件或回复邮件（支持抄送 CC、密送 BCC、In-Reply-To 与 References 线程头）。若为跨 Mir 协同邮件，设置 isMirCollaborative=true（或使用 [MIR]/[MIR-TASK]/[MIR-REPLY] 主题前缀），将自动注入 X-Mir-Agent 头并将副本隔离保存到专属 MIR 文件夹。',
    {
      accountId: z.string().optional().describe('可选：发件账号 ID 或邮箱地址；不传则使用默认账号'),
      to: z.union([z.string(), z.array(z.string())]).describe('收件人邮箱（单个或多个）'),
      cc: z.union([z.string(), z.array(z.string())]).optional().describe('可选：抄送（CC）'),
      bcc: z.union([z.string(), z.array(z.string())]).optional().describe('可选：密送（BCC）'),
      subject: z.string().describe('邮件主题（跨 Mir 任务推荐以 [MIR-TASK] / [MIR-REPLY] / [MIR] 开头）'),
      text: z.string().optional().describe('纯文本正文'),
      html: z.string().optional().describe('可选：HTML 正文'),
      inReplyTo: z.string().optional().describe('可选：回复原邮件的 messageId'),
      references: z.union([z.string(), z.array(z.string())]).optional().describe('可选：回复线程 References 列表'),
      isMirCollaborative: z.boolean().optional().describe('可选：标记为 Mir 协同邮件（自动附带 X-Mir-Agent 头并在开启隔离时将副本存入 MIR 文件夹）'),
      mirTag: z.string().optional().describe('可选：自动前置的协同标签，如 [MIR-TASK]、[MIR-REPLY]、[MIR]'),
      isolateCopy: z.boolean().optional().describe('可选：是否强制将已发送副本 APPEND 到 MIR 文件夹'),
      hop: z.number().int().min(0).optional().describe('可选：入件邮件的 mirHop（来自 mail_read_message / 监听 prompt）；发出的协同邮件会写入 X-Mir-Hop = hop + 1，无那么默认为 1')
    },
    async ({ accountId, to, cc, bcc, subject, text, html, inReplyTo, references, isMirCollaborative, mirTag, isolateCopy, hop }) => {
      try {
        const res = await mailService.sendMessage({
          accountId,
          to,
          cc,
          bcc,
          subject,
          text,
          html,
          inReplyTo,
          references,
          isMirCollaborative,
          mirTag,
          isolateCopy,
          hop
        });
        return textResult(res);
      } catch (err) {
        return errorResult(err);
      }
    }
  );

  return { server, accountStore, mailService };
}

async function main() {
  const argDir = process.argv.find((a) => a.startsWith('--data-dir='))?.slice('--data-dir='.length);
  const { server } = createMailMcpServer({ dataDir: argDir });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isEntry = (() => {
  try {
    const argv1 = process.argv[1] || '';
    return argv1.endsWith('mcp-server.js') || argv1.endsWith('server.js');
  } catch {
    return false;
  }
})();

if (isEntry) {
  main().catch((err) => {
    console.error('[mir-mail-mcp] Fatal error:', err);
    process.exit(1);
  });
}
