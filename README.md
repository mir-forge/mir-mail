# mir-mail

完全独立的 MIR 邮件插件，为 MIR IDE 提供完整的**多邮箱收发工作台 UI**与 **AI 邮件 MCP Server**（支持 IMAP 收信 + SMTP 发信）。

## 功能特性

- **多邮箱账号管理与持久化**
  - 内置常用邮箱预设一键填充：QQ 邮箱、163/126 网易邮箱、Gmail、Outlook / Office 365、飞书企业邮箱、腾讯企业邮箱、阿里企业邮箱及自定义 IMAP/SMTP。
  - 支持 IMAP + SMTP 一键连通性测试。
  - 账号配置自动同步持久化到 `~/.mir/plugins-data/mir-mail/accounts.json`（及 Electron `plugin-data/mir-mail/accounts.json`），主进程与 MCP Server 进程共享同一份配置，文件权限 `0600`。
- **完整 IMAP 收信**
  - 拉取文件夹列表及未读/总邮件统计。
  - 分页拉取邮件列表（支持仅未读过滤、附件标记、正文摘要预览）。
  - 邮件正文安全渲染：内置 HTML XSS 清洗 + `<iframe sandbox>` 隔离渲染，同时支持切换纯文本视图、查看与保存附件、切换已读/未读状态。
  - 关键词搜索（主题/发件人/正文）。
- **完整 SMTP 发信**
  - 支持新建邮件、回复（自动注入 `In-Reply-To` 与 `References` 保持线程）、回复全部、转发、抄送（CC）/ 密送（BCC）。
- **AI 原生集成（MCP + Skills + Rules）**
  - 内置 MCP Server（`mcp-server.js`），提供 6 个工具：`mail_list_accounts`、`mail_list_folders`、`mail_list_messages`、`mail_read_message`、`mail_search_messages`、`mail_send_message`。
  - 自带 `skills/mail/SKILL.md` 与 `rules/AGENTS.md`，Mir 助手安装即会查未读、总结邮件、搜索邮件与代发邮件。
- **MIR 桌面工作台 UI**
  - 注册到 MIR 左栏全局入口 `Mail`（`panels.registerGlobal`），三栏布局（账号与文件夹 / 邮件列表 / 正文阅读），完整适配 MIR 明暗主题 CSS 变量。

## 目录结构

```text
mir-mail/
├── plugin.json                        # MIR 插件清单 (main / mainMain / mcpServers / skills / rules)
├── package.json                       # 依赖与构建/测试脚本
├── scripts/build.mjs                  # Vite + esbuild 构建脚本
├── src/
│   ├── shared/
│   │   ├── presets.js                 # 邮箱服务商 IMAP/SMTP 预设
│   │   ├── sanitize.js                # HTML 安全清洗与纯文本摘要提取
│   │   ├── store.js                   # 多账号原子持久化存储 (0600)
│   │   └── mail-service.js            # ImapFlow + mailparser + Nodemailer 核心服务
│   ├── main/index.js                  # MIR 主进程插件入口与 IPC 注册
│   ├── mcp/server.js                  # 内置 stdio MCP Server
│   └── renderer/
│       ├── index.js                   # MIR 渲染进程插件入口 (registerGlobal)
│       ├── api.js                     # IPC 调用与通知封装
│       ├── styles.css                 # 适配 MIR 明暗主题变量的工作台样式
│       └── components/
│           ├── MailWorkbench.vue      # 三栏邮件工作台
│           ├── AccountModal.vue       # 多账号配置与连接测试弹窗
│           └── ComposeModal.vue       # 撰写/回复/转发弹窗
├── skills/mail/SKILL.md               # MIR Agent Skill
├── rules/AGENTS.md                    # MIR Agent Rule
├── test/mail.test.mjs                 # 单元测试与 MCP 冒烟测试
├── main.js                            # 构建产物：渲染进程入口
├── main-main.js                       # 构建产物：主进程入口
├── mcp-server.js                      # 构建产物：MCP Server 入口
└── mir.css                            # 构建产物：插件样式
```

## 构建与测试

```bash
npm install
npm run check
npm run build
npm test
```

## 安装到 MIR

1. 克隆仓库到本地（例如 `~/mir-mail`）并构建完成后，在 MIR 中通过 **插件管理 → 从本地目录安装** 选择该目录，或调用 `mir_plugins(action: "install_dir", srcDir: "~/mir-mail")`。
2. 确保插件目录中的依赖（`node_modules`）一并存在于安装目录（`installPluginFromDir` 会整目录拷贝）。
3. 启用插件后，重启 MIR 或重新加载界面，即可在左栏看到 **Mail** 全局入口，并在 ACP MCP 配置中自动注入 `plugin:mir-mail:mail`。
