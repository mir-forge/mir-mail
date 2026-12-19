<template>
  <div class="mm-workbench">
    <!-- Top toolbar -->
    <header class="mm-topbar">
      <div class="mm-topbar-left">
        <span class="mm-brand-icon">✉️</span>
        <span class="mm-brand-title">MIR Mail</span>
        <span v-if="activeAccount" class="mm-active-pill">{{ activeAccount.email }}</span>
        <span
          v-if="activeWatcherStatus"
          class="mm-realtime-pill"
          :class="activeWatcherStatus.state"
          :title="activeWatcherStatus.lastError || `IMAP IDLE 状态: ${activeWatcherStatus.state}`"
        >
          {{ watcherLabel(activeWatcherStatus.state) }}
        </span>
      </div>

      <div class="mm-search-wrap">
        <input
          v-model="searchQuery"
          class="mm-search-input"
          type="text"
          placeholder="搜索主题、发件人或正文（回车搜索）..."
          @keydown.enter="runSearch"
        />
        <button v-if="searchQuery" class="mm-icon-btn mm-clear-btn" type="button" title="清除搜索" @click="clearSearch">✕</button>
        <button class="mm-btn mm-btn-sm" type="button" :disabled="loadingList" @click="runSearch">搜索</button>
      </div>

      <div class="mm-topbar-actions">
        <label class="mm-check mm-unseen-toggle">
          <input v-model="unseenOnly" type="checkbox" @change="refreshList(1)" />
          <span>仅未读</span>
        </label>
        <button class="mm-btn mm-btn-sm" type="button" :disabled="loadingList || !activeAccount" @click="refreshAll">
          {{ loadingList ? '刷新中...' : '刷新' }}
        </button>
        <button class="mm-btn mm-btn-sm" type="button" @click="openWizardModal()">
          🪄 设置引导
        </button>
        <button class="mm-btn mm-btn-sm" type="button" @click="openAccountModal()">
          账号设置
        </button>
        <button class="mm-btn mm-btn-sm mm-btn-primary" type="button" :disabled="!activeAccount" @click="openNewCompose">
          写邮件
        </button>
      </div>
    </header>

    <!-- Empty state when no account configured -->
    <div v-if="!loadingInit && accounts.length === 0" class="mm-onboarding">
      <div class="mm-onboarding-card">
        <div class="mm-onboarding-icon">📬</div>
        <h2>欢迎使用 MIR Mail</h2>
        <p>支持 QQ 邮箱、163 邮箱、Gmail、飞书/腾讯/阿里企业邮箱及任意自定义 IMAP + SMTP 服务器。配置一次，桌面端与 Mir AI 助手共用，支持专属 <code>MIR</code> 文件夹隔离与 IMAP IDLE 近实时协同。</p>
        <div class="mm-onboarding-actions">
          <button class="mm-btn mm-btn-primary" type="button" @click="openWizardModal()">
            🪄 打开邮箱配置引导向导
          </button>
          <button class="mm-btn" type="button" @click="openAccountModal()">
            高级账号设置
          </button>
        </div>
      </div>
    </div>

    <!-- 3-Column Mail Workspace -->
    <div v-else class="mm-columns">
      <!-- Column 1: Accounts & Folders -->
      <aside class="mm-col-nav">
        <div class="mm-nav-section">
          <div class="mm-nav-header">
            <span>邮箱账号</span>
            <button class="mm-icon-btn" type="button" title="管理账号" @click="openAccountModal()">⚙</button>
          </div>
          <div class="mm-nav-list">
            <button
              v-for="acc in accounts"
              :key="acc.id"
              type="button"
              class="mm-nav-item"
              :class="{ active: acc.id === activeAccountId }"
              @click="selectAccount(acc.id)"
            >
              <span class="mm-dot" :class="{ default: acc.isDefault }" />
              <div class="mm-nav-text">
                <div class="mm-nav-primary">{{ acc.name || acc.email }}</div>
                <div class="mm-nav-sub">{{ acc.email }}</div>
              </div>
            </button>
          </div>
        </div>

        <!-- Dedicated MIR Folder Quick Access -->
        <div v-if="activeAccount && activeAccount.mirIsolationEnabled !== false" class="mm-nav-section mm-mir-shortcut-section">
          <div class="mm-nav-header">
            <span>Mir 协同隔离</span>
            <button
              class="mm-icon-btn"
              type="button"
              title="将收件箱中的 [MIR] 邮件一键归档到专属文件夹"
              :disabled="isolating"
              @click="isolateInboxNow"
            >
              {{ isolating ? '…' : '🧹' }}
            </button>
          </div>
          <button
            type="button"
            class="mm-mir-shortcut-btn"
            :class="{ active: activeFolder.toLowerCase() === activeMirFolderName.toLowerCase() }"
            @click="selectMirFolderShortcut"
          >
            <div class="mm-mir-shortcut-left">
              <span class="mm-mir-icon">🤖</span>
              <div>
                <div class="mm-mir-title">{{ activeMirFolderName }} 专属文件夹</div>
                <div class="mm-mir-sub">AI 协同任务与自动隔离邮件</div>
              </div>
            </div>
            <span v-if="mirFolderObj?.unseen > 0" class="mm-unseen-badge">{{ mirFolderObj.unseen }}</span>
            <span v-else-if="mirFolderObj?.total !== null && mirFolderObj?.total !== undefined" class="mm-total-count">{{ mirFolderObj.total }}</span>
          </button>
        </div>

        <div class="mm-nav-section mm-folders-section">
          <div class="mm-nav-header">
            <span>全部文件夹</span>
            <span v-if="loadingFolders" class="mm-mini-spin">...</span>
          </div>
          <div class="mm-nav-list">
            <button
              v-for="f in folders"
              :key="f.path"
              type="button"
              class="mm-folder-item"
              :class="{ active: f.path === activeFolder, mir: f.isMirFolder }"
              @click="selectFolder(f.path)"
            >
              <span class="mm-folder-name">{{ formatFolderLabel(f) }}</span>
              <span v-if="f.unseen > 0" class="mm-unseen-badge">{{ f.unseen }}</span>
              <span v-else-if="f.total !== null" class="mm-total-count">{{ f.total }}</span>
            </button>
          </div>
        </div>
      </aside>

      <!-- Column 2: Message List -->
      <section class="mm-col-list">
        <div class="mm-list-header">
          <div class="mm-list-title">
            <span>{{ activeFolderLabel }}</span>
            <span v-if="isSearchMode" class="mm-search-tag">搜索: "{{ activeQuery }}"</span>
          </div>
          <span class="mm-list-count">{{ totalMessages }} 封</span>
        </div>

        <div v-if="listError" class="mm-error-banner mm-m-2">{{ listError }}</div>

        <div v-if="loadingList && messages.length === 0" class="mm-empty-state">
          正在同步邮件列表...
        </div>
        <div v-else-if="!loadingList && messages.length === 0" class="mm-empty-state">
          {{ isSearchMode ? '未找到匹配的邮件' : '当前文件夹暂无邮件' }}
        </div>

        <div v-else class="mm-message-list">
          <div
            v-for="m in messages"
            :key="m.uid"
            class="mm-msg-item"
            :class="{
              active: selectedUid === m.uid,
              unread: !m.seen
            }"
            @click="selectMessage(m)"
          >
            <div class="mm-msg-top">
              <span class="mm-msg-sender">
                <span v-if="!m.seen" class="mm-unread-dot" title="未读" />
                <span v-if="m.isMir" class="mm-mir-mini-tag">MIR</span>
                {{ m.from?.name || m.from?.address || '(未知发件人)' }}
              </span>
              <span class="mm-msg-date">{{ formatShortDate(m.date) }}</span>
            </div>
            <div class="mm-msg-subject">
              <span v-if="m.hasAttachments" class="mm-att-icon" title="包含附件">📎</span>
              <span>{{ m.subject || '(无主题)' }}</span>
            </div>
            <div v-if="m.snippet" class="mm-msg-snippet">{{ m.snippet }}</div>
          </div>
        </div>

        <!-- Pagination -->
        <div v-if="!isSearchMode && (page > 1 || hasMore)" class="mm-pagination">
          <button class="mm-btn mm-btn-sm" type="button" :disabled="page <= 1 || loadingList" @click="refreshList(page - 1)">
            上一页
          </button>
          <span class="mm-page-info">第 {{ page }} 页</span>
          <button class="mm-btn mm-btn-sm" type="button" :disabled="!hasMore || loadingList" @click="refreshList(page + 1)">
            下一页
          </button>
        </div>
      </section>

      <!-- Column 3: Message Reader -->
      <main class="mm-col-reader">
        <div v-if="!selectedUid" class="mm-empty-reader">
          <div class="mm-empty-reader-icon">✉️</div>
          <div>从左侧选择一封邮件开始阅读</div>
        </div>

        <div v-else-if="loadingDetail" class="mm-empty-reader">
          正在加载邮件正文...
        </div>

        <div v-else-if="detailError" class="mm-error-banner mm-m-3">
          {{ detailError }}
        </div>

        <template v-else-if="activeMessage">
          <div class="mm-reader-header">
            <div class="mm-reader-subject-row">
              <h1 class="mm-reader-subject">
                <span v-if="activeMessage.isMir" class="mm-mir-badge-inline">MIR 协同</span>
                {{ activeMessage.subject || '(无主题)' }}
              </h1>
              <div class="mm-reader-actions">
                <button
                  v-if="activeAccount?.mirIsolationEnabled !== false && activeFolder.toLowerCase() !== activeMirFolderName.toLowerCase()"
                  class="mm-btn mm-btn-sm"
                  type="button"
                  title="归档移动到专属 MIR 文件夹"
                  @click="moveActiveToMirFolder"
                >
                  归入 {{ activeMirFolderName }}
                </button>
                <button class="mm-btn mm-btn-sm" type="button" @click="toggleSeen">
                  {{ activeMessage.seen ? '标为未读' : '标为已读' }}
                </button>
                <button class="mm-btn mm-btn-sm" type="button" @click="openReply(false)">回复</button>
                <button
                  v-if="activeMessage.cc?.length || (activeMessage.to?.length > 1)"
                  class="mm-btn mm-btn-sm"
                  type="button"
                  @click="openReply(true)"
                >
                  回复全部
                </button>
                <button class="mm-btn mm-btn-sm" type="button" @click="openForward">转发</button>
              </div>
            </div>

            <div class="mm-reader-meta">
              <div class="mm-meta-row">
                <span class="mm-meta-k">发件人</span>
                <span class="mm-meta-v">{{ activeMessage.from?.display }}</span>
              </div>
              <div v-if="activeMessage.to?.length" class="mm-meta-row">
                <span class="mm-meta-k">收件人</span>
                <span class="mm-meta-v">{{ formatAddressArr(activeMessage.to) }}</span>
              </div>
              <div v-if="activeMessage.cc?.length" class="mm-meta-row">
                <span class="mm-meta-k">抄送</span>
                <span class="mm-meta-v">{{ formatAddressArr(activeMessage.cc) }}</span>
              </div>
              <div class="mm-meta-row">
                <span class="mm-meta-k">时间</span>
                <span class="mm-meta-v">{{ formatFullDate(activeMessage.date) }}</span>
              </div>
            </div>

            <div v-if="activeMessage.attachments?.length" class="mm-attachments-bar">
              <span class="mm-att-label">附件 ({{ activeMessage.attachments.length }})：</span>
              <button
                v-for="att in activeMessage.attachments"
                :key="att.index"
                type="button"
                class="mm-att-chip"
                :title="`点击下载 ${att.filename}`"
                @click="downloadAttachment(att)"
              >
                <span>📎 {{ att.filename }}</span>
                <span class="mm-att-size">({{ formatBytes(att.size) }})</span>
              </button>
            </div>

            <div v-if="activeMessage.html && activeMessage.text" class="mm-view-mode-bar">
              <button
                type="button"
                class="mm-mode-tab"
                :class="{ active: viewMode === 'html' }"
                @click="viewMode = 'html'"
              >
                HTML 富文本
              </button>
              <button
                type="button"
                class="mm-mode-tab"
                :class="{ active: viewMode === 'text' }"
                @click="viewMode = 'text'"
              >
                纯文本
              </button>
            </div>
          </div>

          <div class="mm-reader-body">
            <iframe
              v-if="activeMessage.html && viewMode === 'html'"
              class="mm-html-frame"
              sandbox="allow-popups allow-popups-to-escape-sandbox"
              referrerpolicy="no-referrer"
              :srcdoc="wrappedHtml"
            />
            <pre v-else class="mm-text-body">{{ activeMessage.text || '(邮件正文为空)' }}</pre>
          </div>
        </template>
      </main>
    </div>

    <!-- Onboarding Wizard Modal -->
    <OnboardingWizardModal
      v-if="showWizardModal"
      :presets="presets"
      :has-existing-accounts="accounts.length > 0"
      @close="showWizardModal = false"
      @completed="onWizardCompleted"
    />

    <!-- Account Management Modal -->
    <AccountModal
      v-if="showAccountModal"
      :accounts="accounts"
      :presets="presets"
      :data-dir="dataDir"
      :initial-account-id="activeAccountId"
      @close="showAccountModal = false"
      @saved="onAccountSaved"
      @remove="onAccountRemove"
      @set-default="onAccountSetDefault"
    />

    <!-- Compose / Reply Modal -->
    <ComposeModal
      v-if="showComposeModal"
      :accounts="accounts"
      :active-account-id="activeAccountId"
      :draft="composeDraft"
      @close="showComposeModal = false"
      @sent="onMailSent"
    />
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { invoke, notify, getPluginContext } from '../api';
import AccountModal from './AccountModal.vue';
import ComposeModal from './ComposeModal.vue';
import OnboardingWizardModal from './OnboardingWizardModal.vue';

const loadingInit = ref(true);
const presets = ref([]);
const accounts = ref([]);
const dataDir = ref('');
const activeAccountId = ref('');
const watcherRunners = ref([]);

const folders = ref([]);
const activeFolder = ref('INBOX');
const loadingFolders = ref(false);
const isolating = ref(false);

const messages = ref([]);
const totalMessages = ref(0);
const page = ref(1);
const pageSize = 25;
const hasMore = ref(false);
const loadingList = ref(false);
const listError = ref('');

const searchQuery = ref('');
const activeQuery = ref('');
const isSearchMode = ref(false);
const unseenOnly = ref(false);

const selectedUid = ref(null);
const activeMessage = ref(null);
const loadingDetail = ref(false);
const detailError = ref('');
const viewMode = ref('html');

const showWizardModal = ref(false);
const showAccountModal = ref(false);
const showComposeModal = ref(false);
const composeDraft = ref({});

const activeAccount = computed(() => accounts.value.find((a) => a.id === activeAccountId.value) || null);
const activeMirFolderName = computed(() => activeAccount.value?.mirFolder || 'MIR');

const mirFolderObj = computed(() => {
  const target = activeMirFolderName.value.toLowerCase();
  return folders.value.find((f) => f.isMirFolder || f.path.toLowerCase() === target || f.name.toLowerCase() === target) || null;
});

const activeWatcherStatus = computed(() => {
  if (!activeAccountId.value) return null;
  return watcherRunners.value.find((r) => r.accountId === activeAccountId.value) || null;
});

const activeFolderLabel = computed(() => {
  const f = folders.value.find((item) => item.path === activeFolder.value);
  return f ? formatFolderLabel(f) : activeFolder.value;
});

const wrappedHtml = computed(() => {
  const raw = activeMessage.value?.html || '';
  if (!raw) return '';
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<base target="_blank" />
<style>
  html, body {
    margin: 0;
    padding: 16px 20px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 14px;
    line-height: 1.65;
    color: #1f2328;
    background: #ffffff;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }
  img { max-width: 100%; height: auto; }
  pre, code { white-space: pre-wrap; word-break: break-word; }
  a { color: #0b6da9; }
  blockquote {
    margin: 8px 0;
    padding-left: 12px;
    border-left: 3px solid #d0d7de;
    color: #57606a;
  }
</style>
</head>
<body>${raw}</body>
</html>`;
});

function watcherLabel(state) {
  if (state === 'idle') return '⚡ 实时监听中';
  if (state === 'connecting') return '⟳ 连接监听...';
  if (state === 'reconnecting') return '⚠ 重连中';
  return state || '';
}

function formatFolderLabel(f) {
  if (f.isMirFolder) return `🤖 ${f.name || f.path}`;
  const map = {
    '\\Inbox': '收件箱',
    '\\Sent': '已发送',
    '\\Drafts': '草稿箱',
    '\\Trash': '已删除',
    '\\Junk': '垃圾邮件',
    '\\Archive': '归档',
    '\\Flagged': '星标邮件'
  };
  if (f.specialUse && map[f.specialUse]) return map[f.specialUse];
  if (f.path?.toUpperCase() === 'INBOX') return '收件箱';
  return f.name || f.path;
}

function formatAddressArr(arr) {
  if (!Array.isArray(arr)) return '';
  return arr.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ');
}

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

function formatFullDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

async function refreshWatcherStatus() {
  try {
    const res = await invoke('mail:watcherStatus');
    watcherRunners.value = res?.runners || [];
  } catch {
    // ignore
  }
}

async function loadInitial() {
  loadingInit.value = true;
  try {
    const [pRes, aRes] = await Promise.all([
      invoke('presets:list'),
      invoke('accounts:list')
    ]);
    presets.value = pRes?.presets || [];
    accounts.value = aRes?.accounts || [];
    dataDir.value = aRes?.dataDir || '';

    if (accounts.value.length > 0) {
      const def = accounts.value.find((a) => a.isDefault) || accounts.value[0];
      await selectAccount(def.id);
    } else {
      // Automatically open onboarding wizard when no account is configured
      showWizardModal.value = true;
    }
    await refreshWatcherStatus();
  } catch (err) {
    notify(`初始化邮件工作台失败: ${err.message}`, 'error');
  } finally {
    loadingInit.value = false;
  }
}

async function reloadAccountsOnly() {
  const aRes = await invoke('accounts:list');
  accounts.value = aRes?.accounts || [];
  dataDir.value = aRes?.dataDir || '';
  await refreshWatcherStatus();
}

async function selectAccount(accountId) {
  activeAccountId.value = accountId;
  activeFolder.value = 'INBOX';
  selectedUid.value = null;
  activeMessage.value = null;
  isSearchMode.value = false;
  activeQuery.value = '';
  searchQuery.value = '';
  await Promise.all([loadFolders(), refreshList(1), refreshWatcherStatus()]);
}

async function loadFolders() {
  if (!activeAccountId.value) return;
  loadingFolders.value = true;
  try {
    const res = await invoke('mail:folders', activeAccountId.value);
    folders.value = res?.folders || [];
  } catch (err) {
    notify(`加载文件夹失败: ${err.message}`, 'error');
  } finally {
    loadingFolders.value = false;
  }
}

async function selectFolder(folderPath) {
  activeFolder.value = folderPath;
  selectedUid.value = null;
  activeMessage.value = null;
  isSearchMode.value = false;
  activeQuery.value = '';
  await refreshList(1);
}

async function selectMirFolderShortcut() {
  if (!activeAccount.value) return;
  const target = mirFolderObj.value?.path || activeMirFolderName.value;
  if (!mirFolderObj.value) {
    try {
      await invoke('mail:ensureMirFolder', { accountId: activeAccount.value.id, folderName: target });
      await loadFolders();
    } catch (err) {
      notify(`创建 ${target} 文件夹失败: ${err.message}`, 'error');
      return;
    }
  }
  await selectFolder(mirFolderObj.value?.path || target);
}

async function isolateInboxNow() {
  if (!activeAccount.value) return;
  isolating.value = true;
  try {
    const res = await invoke('mail:isolateMir', { accountId: activeAccount.value.id, sourceFolder: 'INBOX' });
    if (res?.isolatedCount > 0) {
      notify(`已将 ${res.isolatedCount} 封 MIR 协同邮件归入 ${res.targetFolder}`, 'success');
      await refreshAll();
    } else {
      notify('收件箱暂无待归档的 MIR 协同邮件', 'info');
    }
  } catch (err) {
    notify(`隔离归档失败: ${err.message}`, 'error');
  } finally {
    isolating.value = false;
  }
}

async function moveActiveToMirFolder() {
  if (!activeMessage.value || !activeAccount.value) return;
  try {
    const res = await invoke('mail:move', {
      accountId: activeAccount.value.id,
      folder: activeFolder.value,
      targetFolder: activeMirFolderName.value,
      uid: activeMessage.value.uid
    });
    if (res?.moved) {
      notify(`已移动到 ${res.targetFolder} 文件夹`, 'success');
      selectedUid.value = null;
      activeMessage.value = null;
      await refreshAll();
    }
  } catch (err) {
    notify(`移动失败: ${err.message}`, 'error');
  }
}

async function refreshList(targetPage = page.value) {
  if (!activeAccountId.value) return;
  loadingList.value = true;
  listError.value = '';
  try {
    const res = await invoke('mail:list', {
      accountId: activeAccountId.value,
      folder: activeFolder.value,
      page: targetPage,
      pageSize,
      unseenOnly: unseenOnly.value
    });
    messages.value = res?.messages || [];
    totalMessages.value = res?.total || 0;
    page.value = res?.page || targetPage;
    hasMore.value = Boolean(res?.hasMore);
  } catch (err) {
    listError.value = err?.message || String(err);
  } finally {
    loadingList.value = false;
  }
}

async function runSearch() {
  const q = searchQuery.value.trim();
  if (!q) {
    await clearSearch();
    return;
  }
  if (!activeAccountId.value) return;
  loadingList.value = true;
  listError.value = '';
  isSearchMode.value = true;
  activeQuery.value = q;
  try {
    const res = await invoke('mail:search', {
      accountId: activeAccountId.value,
      folder: activeFolder.value,
      query: q,
      limit: 40,
      unseenOnly: unseenOnly.value
    });
    messages.value = res?.messages || [];
    totalMessages.value = res?.total ?? messages.value.length;
    hasMore.value = false;
  } catch (err) {
    listError.value = err?.message || String(err);
  } finally {
    loadingList.value = false;
  }
}

async function clearSearch() {
  searchQuery.value = '';
  activeQuery.value = '';
  isSearchMode.value = false;
  await refreshList(1);
}

async function refreshAll() {
  await loadFolders();
  if (isSearchMode.value) {
    await runSearch();
  } else {
    await refreshList(page.value);
  }
  await refreshWatcherStatus();
}

async function selectMessage(item) {
  selectedUid.value = item.uid;
  loadingDetail.value = true;
  detailError.value = '';
  try {
    const detail = await invoke('mail:read', {
      accountId: activeAccountId.value,
      folder: activeFolder.value,
      uid: item.uid,
      markSeen: true
    });
    activeMessage.value = detail;
    viewMode.value = detail.html ? 'html' : 'text';
    if (!item.seen) {
      item.seen = true;
      const folderObj = folders.value.find((f) => f.path === activeFolder.value);
      if (folderObj && folderObj.unseen > 0) folderObj.unseen -= 1;
    }
  } catch (err) {
    detailError.value = err?.message || String(err);
  } finally {
    loadingDetail.value = false;
  }
}

async function toggleSeen() {
  if (!activeMessage.value) return;
  const nextSeen = !activeMessage.value.seen;
  try {
    await invoke('mail:setFlags', {
      accountId: activeAccountId.value,
      folder: activeFolder.value,
      uid: activeMessage.value.uid,
      seen: nextSeen
    });
    activeMessage.value.seen = nextSeen;
    const item = messages.value.find((m) => m.uid === activeMessage.value.uid);
    if (item) item.seen = nextSeen;
    await loadFolders();
  } catch (err) {
    notify(`更新状态失败: ${err.message}`, 'error');
  }
}

async function downloadAttachment(att) {
  try {
    const res = await invoke('mail:saveAttachment', {
      accountId: activeAccountId.value,
      folder: activeFolder.value,
      uid: activeMessage.value.uid,
      attachmentIndex: att.index
    });
    if (res?.saved) {
      notify(`附件已保存到 ${res.filePath}`, 'success');
    }
  } catch (err) {
    notify(`保存附件失败: ${err.message}`, 'error');
  }
}

function openWizardModal() {
  showWizardModal.value = true;
}

function openAccountModal() {
  showAccountModal.value = true;
}

function openNewCompose() {
  const inMirFolder = activeFolder.value.toLowerCase() === activeMirFolderName.value.toLowerCase();
  composeDraft.value = {
    mode: 'new',
    accountId: activeAccountId.value,
    to: '',
    cc: '',
    subject: '',
    text: '',
    isMirCollaborative: inMirFolder
  };
  showComposeModal.value = true;
}

function openReply(replyAll = false) {
  if (!activeMessage.value) return;
  const m = activeMessage.value;
  const origSubject = m.subject || '';
  const subject = /^re:/i.test(origSubject) ? origSubject : `Re: ${origSubject}`;
  const replyAddr = m.replyTo?.[0]?.address || m.from?.address || '';
  let cc = '';
  if (replyAll) {
    const selfEmail = (activeAccount.value?.email || '').toLowerCase();
    const extra = [...(m.to || []), ...(m.cc || [])]
      .map((a) => a.address)
      .filter((addr) => addr && addr.toLowerCase() !== selfEmail && addr.toLowerCase() !== replyAddr.toLowerCase());
    cc = [...new Set(extra)].join(', ');
  }
  const refs = [...(m.references || [])];
  if (m.messageId && !refs.includes(m.messageId)) refs.push(m.messageId);
  const quoted = (m.text || '')
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');

  composeDraft.value = {
    mode: replyAll ? 'replyAll' : 'reply',
    accountId: activeAccountId.value,
    to: replyAddr,
    cc,
    subject,
    inReplyTo: m.messageId || '',
    references: refs,
    isMirCollaborative: Boolean(m.isMir),
    text: `\n\n--- 原始邮件 (${m.from?.display || ''} @ ${formatFullDate(m.date)}) ---\n${quoted}`
  };
  showComposeModal.value = true;
}

function openForward() {
  if (!activeMessage.value) return;
  const m = activeMessage.value;
  const origSubject = m.subject || '';
  const subject = /^fwd:/i.test(origSubject) ? origSubject : `Fwd: ${origSubject}`;
  composeDraft.value = {
    mode: 'forward',
    accountId: activeAccountId.value,
    to: '',
    cc: '',
    subject,
    isMirCollaborative: Boolean(m.isMir),
    text: `\n\n---------- 转发邮件 ----------\n发件人: ${m.from?.display || ''}\n时间: ${formatFullDate(m.date)}\n主题: ${origSubject}\n\n${m.text || ''}`
  };
  showComposeModal.value = true;
}

async function onWizardCompleted(account) {
  await reloadAccountsOnly();
  showWizardModal.value = false;
  await selectAccount(account.id);
}

async function onAccountSaved(account) {
  await reloadAccountsOnly();
  showAccountModal.value = false;
  await selectAccount(account.id);
}

async function onAccountRemove(accountId) {
  try {
    await invoke('accounts:remove', accountId);
    await reloadAccountsOnly();
    notify('已删除邮箱账号', 'info');
    if (activeAccountId.value === accountId) {
      if (accounts.value.length > 0) {
        await selectAccount(accounts.value[0].id);
      } else {
        activeAccountId.value = '';
        folders.value = [];
        messages.value = [];
        selectedUid.value = null;
        activeMessage.value = null;
      }
    }
  } catch (err) {
    notify(`删除失败: ${err.message}`, 'error');
  }
}

async function onAccountSetDefault(accountId) {
  try {
    await invoke('accounts:setDefault', accountId);
    await reloadAccountsOnly();
    notify('已更新默认发信账号', 'success');
  } catch (err) {
    notify(`操作失败: ${err.message}`, 'error');
  }
}

async function onMailSent() {
  showComposeModal.value = false;
  await loadFolders();
}

let unsubAccountsChanged = null;
let unsubMailIncoming = null;

onMounted(() => {
  void loadInitial();
  const ctx = getPluginContext();
  if (ctx?.ipc?.on) {
    unsubAccountsChanged = ctx.ipc.on('accounts:changed', () => {
      void reloadAccountsOnly();
    });
    unsubMailIncoming = ctx.ipc.on('mail:incoming', (payload) => {
      if (payload?.accountId === activeAccountId.value) {
        void refreshAll();
      }
    });
  }
});

onUnmounted(() => {
  if (typeof unsubAccountsChanged === 'function') unsubAccountsChanged();
  if (typeof unsubMailIncoming === 'function') unsubMailIncoming();
});
</script>
