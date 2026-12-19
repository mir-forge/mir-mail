<template>
  <div class="mm-modal-backdrop" @click.self="$emit('close')">
    <div class="mm-modal mm-modal-lg">
      <div class="mm-modal-header">
        <div class="mm-modal-title">
          <span class="mm-title-icon">✉️</span>
          <span>邮箱账号管理</span>
        </div>
        <button class="mm-icon-btn" type="button" title="关闭" @click="$emit('close')">✕</button>
      </div>

      <div class="mm-modal-body mm-account-body">
        <!-- Left existing accounts list -->
        <div class="mm-account-sidebar">
          <div class="mm-section-head">
            <span>已配置账号 ({{ accounts.length }})</span>
            <button class="mm-btn mm-btn-sm mm-btn-primary" type="button" @click="startNew">+ 新增</button>
          </div>

          <div v-if="accounts.length === 0" class="mm-empty-sm">
            尚未配置邮箱账号，请在右侧填写配置并测试连接。
          </div>

          <div
            v-for="acc in accounts"
            :key="acc.id"
            class="mm-account-card"
            :class="{ active: editingId === acc.id }"
            @click="selectAccount(acc)"
          >
            <div class="mm-acc-top">
              <span class="mm-acc-name">{{ acc.name || acc.email }}</span>
              <span v-if="acc.isDefault" class="mm-badge">默认</span>
            </div>
            <div class="mm-acc-email">{{ acc.email }}</div>
            <div class="mm-acc-meta">{{ acc.imapHost }}:{{ acc.imapPort }} · {{ acc.smtpHost }}:{{ acc.smtpPort }}</div>
            <div class="mm-acc-tags">
              <span v-if="acc.mirIsolationEnabled !== false" class="mm-tag-pill">📁 {{ acc.mirFolder || 'MIR' }}</span>
              <span v-if="acc.mirRealtimeEnabled !== false" class="mm-tag-pill">⚡ 实时</span>
            </div>
            <div class="mm-acc-actions" @click.stop>
              <button
                v-if="!acc.isDefault"
                class="mm-link-btn"
                type="button"
                @click="$emit('set-default', acc.id)"
              >
                设为默认
              </button>
              <button
                class="mm-link-btn mm-danger"
                type="button"
                @click="$emit('remove', acc.id)"
              >
                删除
              </button>
            </div>
          </div>
        </div>

        <!-- Right form -->
        <div class="mm-account-form">
          <div class="mm-section-head">
            <span>{{ editingId ? '编辑邮箱账号' : '添加新邮箱账号' }}</span>
            <span class="mm-hint-inline">快速填充常用服务商参数</span>
          </div>

          <!-- Preset chips -->
          <div class="mm-preset-grid">
            <button
              v-for="p in presets"
              :key="p.id"
              type="button"
              class="mm-preset-chip"
              :class="{ active: form.provider === p.id }"
              @click="applyPreset(p)"
            >
              {{ p.label }}
            </button>
          </div>

          <div v-if="activePresetHint" class="mm-callout">
            {{ activePresetHint }}
          </div>

          <div class="mm-form-grid">
            <label class="mm-field">
              <span>显示名称</span>
              <input v-model.trim="form.name" class="mm-input" type="text" placeholder="如：工作邮箱 / QQ 邮箱" />
            </label>
            <label class="mm-field">
              <span>邮箱地址 *</span>
              <input
                v-model.trim="form.email"
                class="mm-input"
                type="email"
                placeholder="name@example.com"
                @blur="onEmailBlur"
              />
            </label>
            <label class="mm-field">
              <span>登录用户名（默认同邮箱）</span>
              <input v-model.trim="form.username" class="mm-input" type="text" :placeholder="form.email || 'name@example.com'" />
            </label>
            <label class="mm-field">
              <span>密码 / 授权码 {{ editingId ? '(留空保留原密码)' : '*' }}</span>
              <div class="mm-pass-row">
                <input
                  v-model="form.password"
                  class="mm-input"
                  :type="showPassword ? 'text' : 'password'"
                  placeholder="IMAP/SMTP 授权码或密码"
                />
                <button class="mm-btn mm-btn-sm" type="button" @click="showPassword = !showPassword">
                  {{ showPassword ? '隐藏' : '显示' }}
                </button>
              </div>
            </label>
          </div>

          <div class="mm-divider" />

          <div class="mm-form-grid">
            <label class="mm-field">
              <span>IMAP 服务器 *</span>
              <input v-model.trim="form.imapHost" class="mm-input" type="text" placeholder="imap.qq.com" />
            </label>
            <div class="mm-field-row">
              <label class="mm-field">
                <span>IMAP 端口</span>
                <input v-model.number="form.imapPort" class="mm-input" type="number" placeholder="993" />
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
                <input v-model.number="form.smtpPort" class="mm-input" type="number" placeholder="465" />
              </label>
              <label class="mm-check">
                <input v-model="form.smtpSecure" type="checkbox" />
                <span>SSL/TLS (465 勾选，587 STARTTLS 不勾选)</span>
              </label>
            </div>
          </div>

          <div class="mm-divider" />

          <!-- MIR Isolation & Realtime Watcher settings -->
          <div class="mm-section-head">
            <span>MIR 隔离与近实时协同</span>
          </div>

          <div class="mm-collab-box">
            <div class="mm-form-grid">
              <label class="mm-check">
                <input v-model="form.mirIsolationEnabled" type="checkbox" />
                <span>启用专属文件夹隔离（不弄乱个人收件箱）</span>
              </label>
              <label class="mm-field">
                <span>隔离文件夹名称</span>
                <input
                  v-model.trim="form.mirFolder"
                  class="mm-input"
                  type="text"
                  :disabled="!form.mirIsolationEnabled"
                  placeholder="MIR"
                />
              </label>
            </div>

            <div class="mm-form-options">
              <label class="mm-check">
                <input v-model="form.mirRealtimeEnabled" type="checkbox" />
                <span>开启 IMAP IDLE 近实时收信监听</span>
              </label>
              <label class="mm-check">
                <input v-model="form.mirAutoProcess" type="checkbox" :disabled="!form.mirRealtimeEnabled" />
                <span>后台独立触发 Mir 自动处理</span>
              </label>
            </div>

            <label v-if="form.mirRealtimeEnabled && form.mirAutoProcess" class="mm-field mm-mt-10">
              <span>后台触发过滤规则</span>
              <select v-model="form.mirTriggerRule" class="mm-input">
                <option value="mir_only">仅处理 MIR 协同邮件（[MIR] / [MIR-TASK] / [MIR-REPLY] 或专属文件夹）</option>
                <option value="folder_only">仅处理位于专属 MIR 文件夹中的新邮件</option>
                <option value="all_new">处理全部新邮件（适合 Mir 专属邮箱）</option>
              </select>
            </label>
          </div>

          <div class="mm-form-options">
            <label class="mm-check">
              <input v-model="form.isDefault" type="checkbox" />
              <span>设为默认发信账号</span>
            </label>
            <label class="mm-check">
              <input v-model="form.rejectUnauthorized" type="checkbox" />
              <span>严格校验 TLS 证书</span>
            </label>
          </div>

          <div v-if="testResult" class="mm-test-box" :class="testResult.ok ? 'ok' : 'err'">
            <div class="mm-test-title">
              {{ testResult.ok ? '✓ IMAP 与 SMTP 连接测试全部通过' : '✕ 连接测试存在异常' }}
              <span class="mm-test-time">({{ testResult.durationMs }}ms)</span>
            </div>
            <div class="mm-test-detail">
              <span>IMAP: {{ testResult.imap?.ok ? `成功 (${testResult.imap.folders} 个文件夹)` : testResult.imap?.error }}</span>
              <span>SMTP: {{ testResult.smtp?.ok ? '认证成功' : testResult.smtp?.error }}</span>
            </div>
          </div>

          <div v-if="errorMsg" class="mm-error-banner">{{ errorMsg }}</div>
        </div>
      </div>

      <div class="mm-modal-footer">
        <span class="mm-data-path" title="账号配置同步持久化路径，供内置 MCP Server 读取">
          数据目录：{{ dataDir || '~/.mir/plugins-data/mir-mail' }}
        </span>
        <div class="mm-footer-btns">
          <button class="mm-btn" type="button" :disabled="testing || saving" @click="runTest">
            {{ testing ? '测试中...' : '测试连接' }}
          </button>
          <button class="mm-btn mm-btn-primary" type="button" :disabled="saving || testing" @click="saveAccount">
            {{ saving ? '保存中...' : '保存账号' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import { invoke, notify } from '../api';

const props = defineProps({
  accounts: { type: Array, default: () => [] },
  presets: { type: Array, default: () => [] },
  dataDir: { type: String, default: '' },
  initialAccountId: { type: String, default: '' }
});

const emit = defineEmits(['close', 'saved', 'remove', 'set-default']);

const editingId = ref('');
const showPassword = ref(false);
const testing = ref(false);
const saving = ref(false);
const errorMsg = ref('');
const testResult = ref(null);

const createBlankForm = () => ({
  id: '',
  name: '',
  email: '',
  username: '',
  password: '',
  provider: 'qq',
  imapHost: 'imap.qq.com',
  imapPort: 993,
  imapSecure: true,
  smtpHost: 'smtp.qq.com',
  smtpPort: 465,
  smtpSecure: true,
  rejectUnauthorized: true,
  isDefault: props.accounts.length === 0,
  mirIsolationEnabled: true,
  mirFolder: 'MIR',
  mirRealtimeEnabled: true,
  mirAutoProcess: true,
  mirTriggerRule: 'mir_only'
});

const form = ref(createBlankForm());

const activePresetHint = computed(() => {
  const found = props.presets.find((p) => p.id === form.value.provider);
  return found?.authHint || '';
});

function selectAccount(acc) {
  editingId.value = acc.id;
  errorMsg.value = '';
  testResult.value = null;
  form.value = {
    id: acc.id,
    name: acc.name || '',
    email: acc.email || '',
    username: acc.username || acc.email || '',
    password: '',
    provider: acc.provider || 'custom',
    imapHost: acc.imapHost || '',
    imapPort: acc.imapPort || 993,
    imapSecure: acc.imapSecure !== false,
    smtpHost: acc.smtpHost || '',
    smtpPort: acc.smtpPort || 465,
    smtpSecure: acc.smtpSecure !== false,
    rejectUnauthorized: acc.rejectUnauthorized !== false,
    isDefault: Boolean(acc.isDefault),
    mirIsolationEnabled: acc.mirIsolationEnabled !== false,
    mirFolder: acc.mirFolder || 'MIR',
    mirRealtimeEnabled: acc.mirRealtimeEnabled !== false,
    mirAutoProcess: acc.mirAutoProcess !== false,
    mirTriggerRule: acc.mirTriggerRule || 'mir_only'
  };
}

function startNew() {
  editingId.value = '';
  errorMsg.value = '';
  testResult.value = null;
  form.value = createBlankForm();
}

function applyPreset(preset) {
  form.value.provider = preset.id;
  if (preset.id !== 'custom') {
    form.value.imapHost = preset.imapHost;
    form.value.imapPort = preset.imapPort;
    form.value.imapSecure = preset.imapSecure;
    form.value.smtpHost = preset.smtpHost;
    form.value.smtpPort = preset.smtpPort;
    form.value.smtpSecure = preset.smtpSecure;
  }
}

async function onEmailBlur() {
  if (!form.value.email) return;
  if (!form.value.username) form.value.username = form.value.email;
  if (!form.value.name) form.value.name = form.value.email.split('@')[0];
  if (!editingId.value) {
    try {
      const res = await invoke('presets:infer', form.value.email);
      if (res?.provider && res.provider !== 'custom') {
        const p = props.presets.find((item) => item.id === res.provider);
        if (p) applyPreset(p);
      }
    } catch {
      // ignore
    }
  }
}

function buildPayload() {
  const payload = { ...form.value };
  if (!payload.username) payload.username = payload.email;
  if (!payload.mirFolder) payload.mirFolder = 'MIR';
  if (!payload.id) delete payload.id;
  return payload;
}

async function runTest() {
  errorMsg.value = '';
  testResult.value = null;
  testing.value = true;
  try {
    const res = await invoke('accounts:test', buildPayload());
    testResult.value = res;
    if (res.ok) notify('IMAP & SMTP 连接测试成功', 'success');
    else notify('连接测试未全部通过，请查看详情', 'warning');
  } catch (err) {
    errorMsg.value = err?.message || String(err);
  } finally {
    testing.value = false;
  }
}

async function saveAccount() {
  errorMsg.value = '';
  saving.value = true;
  try {
    const res = await invoke('accounts:save', buildPayload());
    notify(`已保存邮箱账号 ${res.account.email}`, 'success');
    emit('saved', res.account);
  } catch (err) {
    errorMsg.value = err?.message || String(err);
  } finally {
    saving.value = false;
  }
}

onMounted(() => {
  if (props.initialAccountId) {
    const target = props.accounts.find((a) => a.id === props.initialAccountId);
    if (target) selectAccount(target);
  } else if (props.accounts.length > 0 && !editingId.value) {
    selectAccount(props.accounts[0]);
  }
});

watch(() => props.accounts, (next) => {
  if (editingId.value && !next.some((a) => a.id === editingId.value)) {
    startNew();
  }
});
</script>
