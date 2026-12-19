<template>
  <div class="mm-modal-backdrop" @click.self="$emit('close')">
    <div class="mm-modal mm-wizard-modal">
      <div class="mm-modal-header">
        <div class="mm-modal-title">
          <span class="mm-title-icon">🪄</span>
          <span>邮箱配置引导向导</span>
        </div>
        <div class="mm-wizard-steps-bar">
          <button
            v-for="s in 3"
            :key="s"
            type="button"
            class="mm-step-pill"
            :class="{ active: step === s, done: step > s }"
            @click="goToStep(s)"
          >
            <span class="mm-step-num">{{ step > s ? '✓' : s }}</span>
            <span>{{ stepLabels[s - 1] }}</span>
          </button>
        </div>
        <button class="mm-icon-btn" type="button" title="关闭" @click="$emit('close')">✕</button>
      </div>

      <div class="mm-modal-body mm-wizard-body">
        <!-- Step 1: Choose Provider & Auth Code Guide -->
        <div v-if="step === 1" class="mm-wizard-pane">
          <h3 class="mm-wizard-heading">第 1 步：选择你的邮箱类型</h3>
          <p class="mm-wizard-desc">
            选择常用邮箱服务商将自动填充 IMAP / SMTP 服务器参数。大多数邮箱需要使用<strong>授权码 / 应用专用密码</strong>（而非网页登录密码）。
          </p>

          <div class="mm-wizard-provider-grid">
            <button
              v-for="p in featuredPresets"
              :key="p.id"
              type="button"
              class="mm-provider-card"
              :class="{ active: form.provider === p.id }"
              @click="selectProvider(p)"
            >
              <div class="mm-provider-top">
                <span class="mm-provider-icon">{{ providerIcon(p.id) }}</span>
                <span class="mm-provider-label">{{ p.label }}</span>
              </div>
              <div class="mm-provider-hosts">
                {{ p.id === 'custom' ? '手动配置 IMAP / SMTP 服务器' : `${p.imapHost} · ${p.smtpHost}` }}
              </div>
            </button>
          </div>

          <div v-if="selectedPreset" class="mm-guide-box">
            <div class="mm-guide-title">
              🔑 {{ selectedPreset.label }} 授权码获取指引
            </div>
            <div class="mm-guide-text">{{ selectedPreset.authHint }}</div>
            <ul class="mm-guide-tips">
              <li v-if="selectedPreset.id === 'qq'">登录 QQ 邮箱网页版 → 设置 → 账号 → POP3/IMAP/SMTP/Exchange/CardDAV/CalDAV 服务 → 开启「IMAP/SMTP服务」→ 短信验证后复制 16 位授权码。</li>
              <li v-else-if="selectedPreset.id === '163' || selectedPreset.id === '126'">登录网易邮箱网页版 → 设置 → POP3/SMTP/IMAP → 开启「IMAP/SMTP服务」→ 新增授权密码并保存（仅显示一次）。</li>
              <li v-else-if="selectedPreset.id === 'gmail'">先在 Google 账号开启「两步验证」，再搜索「App passwords（应用专用密码）」生成一个 16 位密码。</li>
              <li v-else>若使用企业邮箱或自建邮局，可在下一步微调 IMAP / SMTP 主机地址、端口与 TLS 设置。</li>
            </ul>
          </div>
        </div>

        <!-- Step 2: Credentials & Test Connection -->
        <div v-else-if="step === 2" class="mm-wizard-pane">
          <h3 class="mm-wizard-heading">第 2 步：填写邮箱凭证并测试连接</h3>
          <p class="mm-wizard-desc">
            填写邮箱地址、显示名称与授权码后，点击「测试连接并自动配置」验证 IMAP 与 SMTP 是否畅通。
          </p>

          <div class="mm-form-grid">
            <label class="mm-field">
              <span>邮箱地址 *</span>
              <input
                v-model.trim="form.email"
                class="mm-input"
                type="email"
                placeholder="example@qq.com"
                @blur="onEmailBlur"
              />
            </label>
            <label class="mm-field">
              <span>显示名称</span>
              <input
                v-model.trim="form.name"
                class="mm-input"
                type="text"
                placeholder="如：我的工作邮箱 / Mir 助手"
              />
            </label>
          </div>

          <label class="mm-field mm-mt-10">
            <span>授权码 / 应用专用密码 *（非网页登录密码）</span>
            <div class="mm-pass-row">
              <input
                v-model="form.password"
                class="mm-input"
                :type="showPassword ? 'text' : 'password'"
                placeholder="请粘贴 16 位授权码或邮箱客户端密码"
              />
              <button class="mm-btn mm-btn-sm" type="button" @click="showPassword = !showPassword">
                {{ showPassword ? '隐藏' : '显示' }}
              </button>
            </div>
          </label>

          <div class="mm-adv-toggle-row">
            <button class="mm-link-btn" type="button" @click="showAdvanced = !showAdvanced">
              {{ showAdvanced || form.provider === 'custom' ? '▾ 收起服务器高级参数' : '▸ 展开自定义 IMAP / SMTP 服务器参数' }}
            </button>
          </div>

          <div v-if="showAdvanced || form.provider === 'custom'" class="mm-adv-panel">
            <div class="mm-form-grid">
              <label class="mm-field">
                <span>登录用户名</span>
                <input v-model.trim="form.username" class="mm-input" type="text" :placeholder="form.email || '默认同邮箱地址'" />
              </label>
              <div />
              <label class="mm-field">
                <span>IMAP 服务器 *</span>
                <input v-model.trim="form.imapHost" class="mm-input" type="text" placeholder="imap.qq.com" />
              </label>
              <div class="mm-field-row">
                <label class="mm-field">
                  <span>IMAP 端口</span>
                  <input v-model.number="form.imapPort" class="mm-input" type="number" />
                </label>
                <label class="mm-check">
                  <input v-model="form.imapSecure" type="checkbox" />
                  <span>SSL/TLS</span>
                </label>
              </div>
              <label class="mm-field">
                <span>SMTP 服务器 *</span>
                <input v-model.trim="form.smtpHost" class="mm-input" type="text" placeholder="smtp.qq.com" />
              </label>
              <div class="mm-field-row">
                <label class="mm-field">
                  <span>SMTP 端口</span>
                  <input v-model.number="form.smtpPort" class="mm-input" type="number" />
                </label>
                <label class="mm-check">
                  <input v-model="form.smtpSecure" type="checkbox" />
                  <span>SSL/TLS</span>
                </label>
              </div>
            </div>
          </div>

          <div class="mm-wizard-test-bar">
            <button class="mm-btn mm-btn-primary" type="button" :disabled="testing" @click="testAndAutoConfig">
              {{ testing ? '正在测试 IMAP / SMTP...' : '🔌 测试连接并自动配置' }}
            </button>
            <span class="mm-hint-inline">将自动校验收发信连通性</span>
          </div>

          <div v-if="testResult" class="mm-test-box" :class="testResult.ok ? 'ok' : 'err'">
            <div class="mm-test-title">
              {{ testResult.ok ? '✓ 连接测试全部通过，可以进入下一步' : '✕ 连接测试存在异常' }}
              <span class="mm-test-time">({{ testResult.durationMs }}ms)</span>
            </div>
            <div class="mm-test-detail">
              <span>IMAP: {{ testResult.imap?.ok ? `成功（发现 ${testResult.imap.folders} 个文件夹）` : testResult.imap?.error }}</span>
              <span>SMTP: {{ testResult.smtp?.ok ? '认证成功' : testResult.smtp?.error }}</span>
            </div>
          </div>

          <div v-if="errorMsg" class="mm-error-banner">{{ errorMsg }}</div>
        </div>

        <!-- Step 3: Isolation & Near-Realtime Collaboration Mode -->
        <div v-else class="mm-wizard-pane">
          <h3 class="mm-wizard-heading">第 3 步：选择隔离与协同模式</h3>
          <p class="mm-wizard-desc">
            如果你使用自己的个人邮箱连接 Mir，强烈建议开启专属文件夹隔离，避免 AI 协同邮件与日常邮件混杂。
          </p>

          <div class="mm-option-card" :class="{ active: form.mirIsolationEnabled }">
            <label class="mm-option-header">
              <input v-model="form.mirIsolationEnabled" type="checkbox" />
              <div class="mm-option-title-wrap">
                <div class="mm-option-title">
                  <span>📁 专属 MIR 文件夹隔离</span>
                  <span class="mm-badge">推荐 · 普通个人邮箱必选</span>
                </div>
                <div class="mm-option-sub">
                  保存后将自动在邮箱中创建专属隔离文件夹；Mir 发出的协同邮件会自动留存副本于此，收到带 <code>[MIR]</code> / <code>[MIR-TASK]</code> 等标识的邮件也会自动归入该文件夹，不弄乱你的个人收件箱。
                </div>
              </div>
            </label>

            <div v-if="form.mirIsolationEnabled" class="mm-option-extra">
              <label class="mm-field mm-inline-field">
                <span>隔离文件夹名称：</span>
                <input v-model.trim="form.mirFolder" class="mm-input mm-input-sm" type="text" placeholder="MIR" />
              </label>
            </div>
          </div>

          <div class="mm-option-card" :class="{ active: form.mirRealtimeEnabled }">
            <label class="mm-option-header">
              <input v-model="form.mirRealtimeEnabled" type="checkbox" />
              <div class="mm-option-title-wrap">
                <div class="mm-option-title">
                  <span>⚡ 开启近实时监听（IMAP IDLE）与 Mir 后台自动处理</span>
                </div>
                <div class="mm-option-sub">
                  通过 IMAP IDLE 长连接 + 60 秒兜底巡检秒级感知新邮件，并在<strong>独立后台 Worker 会话</strong>中主动触发 Mir 阅读分析或响应跨 Mir 任务，绝不打断你的主会话。
                </div>
              </div>
            </label>

            <div v-if="form.mirRealtimeEnabled" class="mm-option-extra mm-rule-block">
              <label class="mm-check">
                <input v-model="form.mirAutoProcess" type="checkbox" />
                <span>收到符合条件的新邮件时自动唤醒后台 Mir 处理</span>
              </label>

              <div v-if="form.mirAutoProcess" class="mm-rule-radios">
                <div class="mm-rule-label">触发过滤规则：</div>
                <label class="mm-radio-item">
                  <input v-model="form.mirTriggerRule" type="radio" value="mir_only" />
                  <span><strong>仅处理 MIR 协同邮件（推荐）</strong>：主题含 <code>[MIR]</code> / <code>[MIR-TASK]</code> / <code>[MIR-REPLY]</code> 或位于专属 <code>{{ form.mirFolder || 'MIR' }}</code> 文件夹</span>
                </label>
                <label class="mm-radio-item">
                  <input v-model="form.mirTriggerRule" type="radio" value="folder_only" />
                  <span><strong>仅专属文件夹</strong>：仅当邮件处于 <code>{{ form.mirFolder || 'MIR' }}</code> 文件夹时自动处理</span>
                </label>
                <label class="mm-radio-item">
                  <input v-model="form.mirTriggerRule" type="radio" value="all_new" />
                  <span><strong>处理全部新邮件</strong>：所有新到达的未读邮件均自动指派 Mir 阅读摘要（适合 Mir 专属邮箱）</span>
                </label>
              </div>
            </div>
          </div>

          <div v-if="errorMsg" class="mm-error-banner">{{ errorMsg }}</div>
        </div>
      </div>

      <div class="mm-modal-footer">
        <button v-if="step > 1" class="mm-btn" type="button" :disabled="saving" @click="step -= 1">
          ← 上一步
        </button>
        <span v-else class="mm-hint-inline">
          也可随时在右上角「账号设置」或「设置引导」重新调整
        </span>

        <div class="mm-footer-btns">
          <button class="mm-btn" type="button" :disabled="saving" @click="$emit('close')">取消</button>
          <button v-if="step < 3" class="mm-btn mm-btn-primary" type="button" @click="nextStep">
            下一步 →
          </button>
          <button v-else class="mm-btn mm-btn-primary" type="button" :disabled="saving" @click="finishWizard">
            {{ saving ? '正在配置与创建文件夹...' : '✓ 完成配置并启用' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed } from 'vue';
import { invoke, notify } from '../api';

const props = defineProps({
  presets: { type: Array, default: () => [] },
  hasExistingAccounts: { type: Boolean, default: false }
});

const emit = defineEmits(['close', 'completed']);

const step = ref(1);
const stepLabels = ['选择邮箱类型', '凭证与测试', '隔离与协同'];

const showPassword = ref(false);
const showAdvanced = ref(false);
const testing = ref(false);
const saving = ref(false);
const testResult = ref(null);
const errorMsg = ref('');

const form = ref({
  provider: 'qq',
  name: '',
  email: '',
  username: '',
  password: '',
  imapHost: 'imap.qq.com',
  imapPort: 993,
  imapSecure: true,
  smtpHost: 'smtp.qq.com',
  smtpPort: 465,
  smtpSecure: true,
  rejectUnauthorized: true,
  isDefault: !props.hasExistingAccounts,
  mirIsolationEnabled: true,
  mirFolder: 'MIR',
  mirRealtimeEnabled: true,
  mirAutoProcess: true,
  mirTriggerRule: 'mir_only'
});

const featuredPresets = computed(() => {
  const order = ['qq', '163', 'gmail', 'feishu', 'exmail', 'aliyun', 'outlook', '126', 'custom'];
  const list = [...props.presets];
  list.sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return list;
});

const selectedPreset = computed(() =>
  props.presets.find((p) => p.id === form.value.provider) || null
);

function providerIcon(id) {
  const map = {
    qq: '🐧',
    '163': '📮',
    '126': '✉️',
    gmail: '📧',
    outlook: '🪟',
    feishu: '🪽',
    exmail: '🏢',
    aliyun: '☁️',
    custom: '⚙️'
  };
  return map[id] || '✉️';
}

function selectProvider(p) {
  form.value.provider = p.id;
  if (p.id !== 'custom') {
    form.value.imapHost = p.imapHost;
    form.value.imapPort = p.imapPort;
    form.value.imapSecure = p.imapSecure;
    form.value.smtpHost = p.smtpHost;
    form.value.smtpPort = p.smtpPort;
    form.value.smtpSecure = p.smtpSecure;
  }
}

async function onEmailBlur() {
  if (!form.value.email) return;
  if (!form.value.username) form.value.username = form.value.email;
  if (!form.value.name) form.value.name = form.value.email.split('@')[0];
  try {
    const res = await invoke('presets:infer', form.value.email);
    if (res?.provider && res.provider !== 'custom') {
      const p = props.presets.find((item) => item.id === res.provider);
      if (p) selectProvider(p);
    }
  } catch {
    // ignore
  }
}

function buildPayload() {
  const payload = { ...form.value };
  if (!payload.username) payload.username = payload.email;
  if (!payload.mirFolder) payload.mirFolder = 'MIR';
  return payload;
}

async function testAndAutoConfig() {
  errorMsg.value = '';
  testResult.value = null;
  if (!form.value.email) {
    errorMsg.value = '请先填写邮箱地址';
    return;
  }
  if (!form.value.password) {
    errorMsg.value = '请先填写授权码或邮箱密码';
    return;
  }
  testing.value = true;
  try {
    const res = await invoke('accounts:test', {
      ...buildPayload(),
      ensureMirFolder: false
    });
    testResult.value = res;
    if (res.ok) {
      notify('连接测试通过，邮箱配置有效', 'success');
    } else {
      notify('连接测试未全部通过，请检查服务器或授权码', 'warning');
    }
  } catch (err) {
    errorMsg.value = err?.message || String(err);
  } finally {
    testing.value = false;
  }
}

function goToStep(s) {
  errorMsg.value = '';
  if (s === 3 && (!form.value.email || !form.value.password)) {
    errorMsg.value = '请先在第 2 步填写邮箱地址与授权码';
    step.value = 2;
    return;
  }
  step.value = s;
}

function nextStep() {
  errorMsg.value = '';
  if (step.value === 2) {
    if (!form.value.email) {
      errorMsg.value = '请填写邮箱地址';
      return;
    }
    if (!form.value.password) {
      errorMsg.value = '请填写授权码或密码';
      return;
    }
    if (!form.value.imapHost || !form.value.smtpHost) {
      errorMsg.value = '请完善 IMAP / SMTP 服务器地址';
      return;
    }
  }
  step.value += 1;
}

async function finishWizard() {
  errorMsg.value = '';
  saving.value = true;
  try {
    const res = await invoke('accounts:save', buildPayload());
    const folderMsg = res?.mirFolder?.created
      ? `，并已创建专属文件夹「${res.mirFolder.path}」`
      : res?.mirFolder?.existed
        ? `，已关联专属文件夹「${res.mirFolder.path}」`
        : '';
    notify(`邮箱 ${res.account.email} 配置成功${folderMsg}`, 'success');
    emit('completed', res.account);
  } catch (err) {
    errorMsg.value = err?.message || String(err);
  } finally {
    saving.value = false;
  }
}
</script>
