/**
 * Common email provider presets (IMAP + SMTP).
 * Used by both UI quick-fill and main-process/MCP validation.
 */

export const PROVIDER_PRESETS = {
  qq: {
    id: 'qq',
    label: 'QQ 邮箱',
    imapHost: 'imap.qq.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.qq.com',
    smtpPort: 465,
    smtpSecure: true,
    authHint: '请在 QQ 邮箱「设置 → 账号 → POP3/IMAP/SMTP 服务」开启 IMAP 并生成 16 位授权码作为密码。'
  },
  '163': {
    id: '163',
    label: '163 网易邮箱',
    imapHost: 'imap.163.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.163.com',
    smtpPort: 465,
    smtpSecure: true,
    authHint: '请在 163 邮箱「设置 → POP3/SMTP/IMAP」开启 IMAP/SMTP 并使用客户端授权密码。'
  },
  '126': {
    id: '126',
    label: '126 网易邮箱',
    imapHost: 'imap.126.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.126.com',
    smtpPort: 465,
    smtpSecure: true,
    authHint: '请在 126 邮箱设置中开启 IMAP/SMTP 服务并使用授权码。'
  },
  gmail: {
    id: 'gmail',
    label: 'Gmail',
    imapHost: 'imap.gmail.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.gmail.com',
    smtpPort: 465,
    smtpSecure: true,
    authHint: '需开启两步验证并在 Google Account → Security → App passwords 生成 16 位应用专用密码。'
  },
  outlook: {
    id: 'outlook',
    label: 'Outlook / Office 365',
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.office365.com',
    smtpPort: 587,
    smtpSecure: false,
    authHint: '个人 Outlook 如禁用基本认证需使用应用密码或 OAuth2；企业邮箱请核对租户 SMTP AUTH 策略。'
  },
  feishu: {
    id: 'feishu',
    label: '飞书企业邮箱',
    imapHost: 'imap.feishu.cn',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.feishu.cn',
    smtpPort: 465,
    smtpSecure: true,
    authHint: '请在飞书邮箱安全设置中生成第三方客户端专用密码。'
  },
  exmail: {
    id: 'exmail',
    label: '腾讯企业邮箱',
    imapHost: 'imap.exmail.qq.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.exmail.qq.com',
    smtpPort: 465,
    smtpSecure: true,
    authHint: '若启用微信安全登录，请使用客户端专用密码。'
  },
  aliyun: {
    id: 'aliyun',
    label: '阿里企业邮箱',
    imapHost: 'imap.qiye.aliyun.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.qiye.aliyun.com',
    smtpPort: 465,
    smtpSecure: true,
    authHint: '请使用邮箱账号与密码（或安全中心生成的三方客户端密码）。'
  },
  custom: {
    id: 'custom',
    label: '自定义 IMAP / SMTP',
    imapHost: '',
    imapPort: 993,
    imapSecure: true,
    smtpHost: '',
    smtpPort: 465,
    smtpSecure: true,
    authHint: '填写企业或自建邮件服务器的 IMAP 与 SMTP 主机、端口与 TLS 模式。'
  }
};

export function inferPresetFromEmail(email = '') {
  const domain = String(email).trim().toLowerCase().split('@')[1] || '';
  if (domain === 'qq.com' || domain === 'foxmail.com') return 'qq';
  if (domain === '163.com') return '163';
  if (domain === '126.com') return '126';
  if (domain === 'gmail.com' || domain === 'googlemail.com') return 'gmail';
  if (domain === 'outlook.com' || domain === 'hotmail.com' || domain === 'live.com') return 'outlook';
  return 'custom';
}

export function getPresetList() {
  return Object.values(PROVIDER_PRESETS);
}
