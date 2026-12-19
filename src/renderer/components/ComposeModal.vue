<template>
  <div class="mm-modal-backdrop" @click.self="$emit('close')">
    <div class="mm-modal mm-modal-compose">
      <div class="mm-modal-header">
        <div class="mm-modal-title">
          <span class="mm-title-icon">📝</span>
          <span>{{ modeTitle }}</span>
        </div>
        <button class="mm-icon-btn" type="button" title="关闭" @click="$emit('close')">✕</button>
      </div>

      <div class="mm-modal-body mm-compose-body">
        <div class="mm-compose-row">
          <span class="mm-compose-label">发件人</span>
          <select v-model="form.accountId" class="mm-input mm-select">
            <option v-for="acc in accounts" :key="acc.id" :value="acc.id">
              {{ acc.name ? `${acc.name} <${acc.email}>` : acc.email }}
            </option>
          </select>
        </div>

        <div class="mm-compose-row">
          <span class="mm-compose-label">收件人 *</span>
          <input
            v-model.trim="form.to"
            class="mm-input"
            type="text"
            placeholder="多个收件人用英文逗号分隔，如 a@example.com, b@example.com"
          />
          <button
            v-if="!showCcBcc"
            class="mm-link-btn"
            type="button"
            @click="showCcBcc = true"
          >
            抄送/密送
          </button>
        </div>

        <template v-if="showCcBcc">
          <div class="mm-compose-row">
            <span class="mm-compose-label">抄送 CC</span>
            <input v-model.trim="form.cc" class="mm-input" type="text" placeholder="cc@example.com" />
          </div>
          <div class="mm-compose-row">
            <span class="mm-compose-label">密送 BCC</span>
            <input v-model.trim="form.bcc" class="mm-input" type="text" placeholder="bcc@example.com" />
          </div>
        </template>

        <div class="mm-compose-row">
          <span class="mm-compose-label">主题</span>
          <input v-model="form.subject" class="mm-input" type="text" placeholder="请输入邮件主题" />
        </div>

        <div class="mm-compose-collab-bar">
          <label class="mm-check">
            <input v-model="form.isMirCollaborative" type="checkbox" />
            <span>标记为 MIR 协同邮件（自动加 <code>[MIR]</code> 前缀并存入专属文件夹）</span>
          </label>
        </div>

        <div v-if="form.inReplyTo" class="mm-reply-banner">
          <span>正在回复线程：<code>{{ form.inReplyTo }}</code></span>
        </div>

        <textarea
          v-model="form.text"
          class="mm-compose-editor"
          placeholder="请输入邮件正文..."
        />

        <div v-if="errorMsg" class="mm-error-banner">{{ errorMsg }}</div>
      </div>

      <div class="mm-modal-footer">
        <span class="mm-hint-inline">通过 SMTP 发送（支持 In-Reply-To / References 线程追踪）</span>
        <div class="mm-footer-btns">
          <button class="mm-btn" type="button" :disabled="sending" @click="$emit('close')">取消</button>
          <button class="mm-btn mm-btn-primary" type="button" :disabled="sending" @click="send">
            {{ sending ? '发送中...' : '发送邮件' }}
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue';
import { invoke, notify } from '../api';

const props = defineProps({
  accounts: { type: Array, default: () => [] },
  activeAccountId: { type: String, default: '' },
  draft: { type: Object, default: () => ({}) }
});

const emit = defineEmits(['close', 'sent']);

const sending = ref(false);
const errorMsg = ref('');
const showCcBcc = ref(false);

const form = ref({
  accountId: '',
  to: '',
  cc: '',
  bcc: '',
  subject: '',
  text: '',
  inReplyTo: '',
  references: [],
  isMirCollaborative: false
});

const modeTitle = computed(() => {
  if (props.draft?.mode === 'reply') return '回复邮件';
  if (props.draft?.mode === 'replyAll') return '回复全部';
  if (props.draft?.mode === 'forward') return '转发邮件';
  return '撰写新邮件';
});

onMounted(() => {
  const defaultAcc =
    props.accounts.find((a) => a.id === (props.draft?.accountId || props.activeAccountId)) ||
    props.accounts.find((a) => a.isDefault) ||
    props.accounts[0];

  form.value.accountId = defaultAcc?.id || '';
  form.value.to = props.draft?.to || '';
  form.value.cc = props.draft?.cc || '';
  form.value.bcc = props.draft?.bcc || '';
  form.value.subject = props.draft?.subject || '';
  form.value.text = props.draft?.text || '';
  form.value.inReplyTo = props.draft?.inReplyTo || '';
  form.value.references = Array.isArray(props.draft?.references) ? props.draft.references : [];
  form.value.isMirCollaborative = Boolean(props.draft?.isMirCollaborative || /^\[MIR/i.test(form.value.subject));
  if (form.value.cc || form.value.bcc) showCcBcc.value = true;
});

async function send() {
  errorMsg.value = '';
  if (!form.value.accountId) {
    errorMsg.value = '请先选择发件邮箱账号';
    return;
  }
  if (!form.value.to) {
    errorMsg.value = '请填写至少一个收件人邮箱';
    return;
  }
  sending.value = true;
  try {
    const res = await invoke('mail:send', {
      accountId: form.value.accountId,
      to: form.value.to,
      cc: form.value.cc || undefined,
      bcc: form.value.bcc || undefined,
      subject: form.value.subject,
      text: form.value.text,
      inReplyTo: form.value.inReplyTo || undefined,
      references: form.value.references?.length ? form.value.references : undefined,
      isMirCollaborative: form.value.isMirCollaborative
    });
    const isoNote = res.isolatedToFolder ? `，已同步归档至 ${res.isolatedToFolder}` : '';
    notify(`邮件已发送 (Message-ID: ${res.messageId || 'OK'})${isoNote}`, 'success');
    emit('sent', res);
  } catch (err) {
    errorMsg.value = err?.message || String(err);
  } finally {
    sending.value = false;
  }
}
</script>
