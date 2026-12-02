import { API_URL } from './config.js';

const $ = id => document.getElementById(id);
const elements = {
  form: $('composer'), input: $('message'), send: $('send'), notice: $('notice'),
  conversation: $('conversation'), welcome: $('welcome'), scroll: $('scroll-area'),
  title: $('chat-title'), history: $('history-items'), empty: $('no-history'),
  dialog: $('invite-dialog'), invite: $('invite-input'), sidebar: $('sidebar')
};
const roomName = 'Maria';
// Existing links retain their previous storage keys and active conversation.
const usesTrialHistory = new URLSearchParams(location.search).get('room') === 'maria';
const siteNamespace = 'huiyin.' + location.pathname.replace(/index\.html$/, '') + '.';
const namespace = usesTrialHistory ? siteNamespace + 'maria.' : siteNamespace;
const prefix = namespace + 'chat.';
const inviteKey = siteNamespace + 'invite';
const activeKey = namespace + 'active';
const draftPrefix = namespace + 'draft.';
const chats = new Map();
let loading = false;
let sendAfterInvite = false;
let active = '';
let invite = '';
let storageWarning = '';
const drafts = new Map();
const segmentLength = text => Array.from(text).length;
const newId = () => crypto.randomUUID();
const isNarrow = window.matchMedia('(max-width: 720px)');

function readSessions() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        const data = JSON.parse(localStorage.getItem(key));
        if (data?.id === key.slice(prefix.length) && Number.isFinite(data.updated) && Array.isArray(data.messages) &&
            data.messages.length && data.messages.every(m => ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string')) {
          chats.set(data.id, data);
        }
      } catch { /* One unreadable conversation can be skipped. */ }
    }
  } catch { storageWarning = '此浏览器限制了本地存储，关闭页面后聊天记录可能丢失。'; }
}
function readTemp(key) { try { return sessionStorage.getItem(key) || ''; } catch { return ''; } }
function saveTemp(key, value) {
  try {
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  } catch { /* The current page still keeps its state in memory. */ }
}
function notice(text = '') {
  elements.notice.textContent = text || storageWarning;
  elements.notice.hidden = !elements.notice.textContent;
}
function resizeInput() {
  elements.input.style.height = 'auto';
  elements.input.style.height = Math.min(elements.input.scrollHeight, 160) + 'px';
  elements.send.disabled = loading || !elements.input.value.trim();
}
function saveDraft() {
  drafts.set(active, elements.input.value);
  saveTemp(draftPrefix + active, elements.input.value);
  resizeInput();
}
function chatTitle(chat) {
  const first = chat?.messages[0]?.content.trim().split(/\s*\n\s*/)[0];
  if (!first) return '新对话';
  const chars = Array.from(first);
  return chars.slice(0, 24).join('') + (chars.length > 24 ? '…' : '');
}
function renderHistory() {
  const items = Array.from(chats.values()).sort((a, b) => b.updated - a.updated);
  elements.empty.hidden = !!items.length;
  elements.history.replaceChildren();
  for (const chat of items) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'history-item';
    button.textContent = chatTitle(chat);
    button.title = button.textContent;
    if (chat.id === active) button.setAttribute('aria-current', 'page');
    button.disabled = loading;
    button.addEventListener('click', () => selectChat(chat.id));
    elements.history.append(button);
  }
}
function addTurn(role, content, pending = false, speaker = roomName) {
  const row = document.createElement('article');
  row.className = 'turn ' + role + (pending ? ' pending' : '');
  row.setAttribute('aria-label', role === 'user' ? '你' : speaker);
  if (role === 'assistant') {
    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.setAttribute('aria-hidden', 'true');
    const wave = document.createElement('i');
    wave.className = 'mini-wave';
    avatar.append(wave);
    row.append(avatar);
  }
  const box = document.createElement('div');
  box.className = 'message-box';
  if (role === 'assistant') {
    const label = document.createElement('strong');
    label.textContent = speaker;
    box.append(label);
  }
  const body = document.createElement('p');
  body.textContent = content;
  box.append(body);
  row.append(box);
  elements.conversation.append(row);
  return row;
}
function scrollToLatest() { elements.scroll.scrollTop = elements.scroll.scrollHeight; }
function renderChat() {
  const chat = chats.get(active);
  elements.conversation.replaceChildren();
  elements.welcome.hidden = Boolean(chat);
  elements.conversation.hidden = !chat;
  elements.title.textContent = chatTitle(chat);
  document.title = elements.title.textContent + ' · ' + roomName;
  if (chat) {
    for (const message of chat.messages) {
      const speaker = message.speaker === roomName || usesTrialHistory ? roomName : '回音';
      addTurn(message.role, message.content, false, speaker);
    }
    scrollToLatest();
  } else { elements.scroll.scrollTop = 0; }
  renderHistory();
}
function selectChat(id) {
  if (loading) return;
  setMenu(false);
  active = id;
  saveTemp(activeKey, id);
  elements.input.value = drafts.get(active) ?? readTemp(draftPrefix + active);
  resizeInput();
  notice();
  renderChat();
}
function setMenu(open) {
  elements.sidebar.classList.toggle('open', open);
  $('scrim').hidden = !open;
  $('open-menu').setAttribute('aria-expanded', String(open));
  document.querySelector('main').inert = open;
  if (isNarrow.matches) {
    if (open) $('close-menu').focus();
    else if (elements.sidebar.contains(document.activeElement)) $('open-menu').focus();
  }
}
function updateInviteState() {
  $('invite-state').textContent = invite ? '已填写' : '未填写';
  $('clear-invite').hidden = !invite;
}
function openInvite(forSending) {
  setMenu(false);
  sendAfterInvite = forSending;
  elements.invite.value = invite;
  $('save-invite').textContent = forSending ? '保存并发送' : '保存';
  elements.dialog.showModal();
  elements.invite.focus();
  elements.invite.select();
}
function buildContext(history, current) {
  const context = [{role: 'user', content: current}];
  let length = segmentLength(current);
  for (let i = history.length - 2; i >= 0 && context.length + 2 <= 24; i -= 2) {
    const [question, answer] = [history[i], history[i + 1]];
    if (question.role !== 'user' || answer.role !== 'assistant') break;
    const nextLength = length + segmentLength(question.content) + segmentLength(answer.content);
    if (nextLength > 16000) break;
    context.unshift({role: 'user', content: question.content}, {role: 'assistant', content: answer.content});
    length = nextLength;
  }
  return context;
}
function toggleLoading(state) {
  loading = state;
  elements.input.readOnly = state;
  $('new-chat').disabled = state;
  $('open-invite').disabled = state;
  for (const item of elements.history.children) item.disabled = state;
  resizeInput();
}
async function send() {
  const message = elements.input.value.trim();
  if (loading || !message) return;
  if (segmentLength(message) > 4000) { notice('每条消息最多可以写 4,000 个字符。'); return; }
  if (!invite) { openInvite(true); return; }
  const history = chats.get(active)?.messages || [];
  const messages = buildContext(history, message);
  toggleLoading(true);
  $('announcement').textContent = '正在等待' + roomName + '回复。';
  notice();
  elements.welcome.hidden = true;
  elements.conversation.hidden = false;
  addTurn('user', message);
  addTurn('assistant', '正在回复…', true);
  scrollToLatest();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 125000);
  try {
    const response = await fetch(API_URL.replace(/\/$/, '') + '/chat', {
      method: 'POST', headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + invite},
      body: JSON.stringify({messages}), signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer'
    });
    let data;
    try { data = await response.json(); } catch { data = {}; }
    if (response.status === 401) {
      invite = '';
      saveTemp(inviteKey, '');
      updateInviteState();
      throw new Error('邀请码未通过验证。重新发送时可以填写新的邀请码。');
    }
    if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : '服务暂时未能回复，请稍后重新发送。');
    if (typeof data.reply !== 'string' || !data.reply.trim()) throw new Error('本次没有收到完整回复，可以重新发送。');
    const chat = {id: active, updated: Date.now(), messages: [...history, {role: 'user', content: message}, {role: 'assistant', content: data.reply, speaker: roomName}]};
    chats.set(chat.id, chat);
    try { localStorage.setItem(prefix + chat.id, JSON.stringify(chat)); }
    catch { storageWarning = '浏览器没有保存这段聊天。关闭页面前可复制需要保留的内容。'; }
    elements.input.value = '';
    saveDraft();
    $('announcement').textContent = roomName + '回复：' + data.reply;
    notice();
  } catch (error) {
    const detail = error?.name === 'AbortError' ? '回复超时，你写的消息还在，可以再试一次。'
      : error instanceof TypeError ? '连接未成功。请检查网络，稍后重新发送。' : error.message;
    $('announcement').textContent = '';
    notice(detail);
  } finally {
    clearTimeout(timer);
    toggleLoading(false);
    renderChat();
  }
}
function drawArt() {
  const canvas = $('art');
  const {width, height} = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(scale, scale);
  const bg = ctx.createLinearGradient(0, height, width, 0);
  bg.addColorStop(0, '#f2e8d5'); bg.addColorStop(.57, '#edddc2'); bg.addColorStop(1, '#eabe94');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, width, height);
  // Concentric modulated curves draw the printed wave motif in the page's wordmark palette.
  const compact = width < 500;
  const middle = width * (compact ? 1.01 : .84);
  const radius = Math.min(width * (compact ? .49 : .35), height * 1.19);
  ctx.lineJoin = 'round';
  for (let ring = 1; ring <= 74; ring++) {
    const f = ring / 74;
    ctx.beginPath();
    for (let j = 0; j <= 240; j++) {
      const t = j * Math.PI / 120;
      const warp = 1 + .14 * Math.sin(3 * t + f * 3.4) + .09 * Math.sin(2 * t - f * 3.7);
      const r = radius * (.025 + f * .975) * warp;
      const x = middle + r * Math.cos(t) + (1 - f) * radius * .075;
      const y = height * .49 + r * Math.sin(t) * .87 - (1 - f) * height * .035;
      if (j === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    const strength = (compact ? .51 : .75) * (.67 + .3 * Math.sin(f * Math.PI));
    ctx.strokeStyle = 'rgba(143, 63, 38,' + strength + ')';
    ctx.lineWidth = .75 + f * .57; ctx.closePath(); ctx.stroke();
  }
  const fade = ctx.createLinearGradient(width * (compact ? .32 : .37), 0, width * (compact ? .68 : .61), 0);
  fade.addColorStop(0, '#f2e8d5'); fade.addColorStop(1, 'rgba(242,232,213,0)');
  ctx.fillStyle = fade; ctx.fillRect(0, 0, width, height);
}

elements.input.addEventListener('input', saveDraft);
elements.input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !isNarrow.matches) {
    event.preventDefault(); elements.form.requestSubmit();
  }
});
elements.form.addEventListener('submit', event => { event.preventDefault(); send(); });
for (const starter of document.querySelectorAll('.starter')) {
  starter.addEventListener('click', () => { elements.input.value = starter.dataset.prompt; saveDraft(); elements.input.focus(); });
}
$('new-chat').addEventListener('click', () => { selectChat(newId()); elements.input.focus(); });
$('open-menu').addEventListener('click', () => setMenu(true));
$('close-menu').addEventListener('click', () => setMenu(false));
$('scrim').addEventListener('click', () => setMenu(false));
isNarrow.addEventListener('change', () => setMenu(false));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && elements.sidebar.classList.contains('open')) setMenu(false);
});
$('open-invite').addEventListener('click', () => openInvite(false));
$('close-invite').addEventListener('click', () => elements.dialog.close());
$('clear-invite').addEventListener('click', () => {
  invite = ''; saveTemp(inviteKey, ''); updateInviteState(); sendAfterInvite = false;
  elements.dialog.close(); notice('已清除当前标签页的邀请码。');
});
$('invite-form').addEventListener('submit', event => {
  event.preventDefault();
  const value = elements.invite.value.trim();
  if (!value) { elements.invite.focus(); return; }
  invite = value; saveTemp(inviteKey, invite); updateInviteState(); elements.dialog.close();
  if (sendAfterInvite) { sendAfterInvite = false; send(); } else notice('邀请码已保存。');
});
window.addEventListener('resize', resizeInput);
// Upgrade previously cached markup when it loads this script.
if (!document.body.classList.contains('maria-room')) {
  for (const label of document.querySelectorAll('[data-room-name]')) label.textContent = roomName;
  const attribution = $('model-attribution');
  $('model-label').textContent = attribution ? '聊天角色' : 'GPT-4o 聊天角色';
  if (attribution) {
    attribution.hidden = false;
    elements.input.setAttribute('aria-describedby', 'model-attribution privacy');
    document.body.classList.add('maria-room');
  }
  $('welcome-title').replaceChildren('嗨，我是 Maria。', document.createElement('br'), '今天还好吗？');
  $('welcome-copy').textContent = '想到什么，咱们就聊什么。';
  elements.input.placeholder = '和 Maria 说点什么…';
}
const viewport = window.visualViewport;
if (viewport) {
  const fitViewport = () => {
    if (viewport.scale === 1) document.body.style.setProperty('--room-height', viewport.height + 'px');
  };
  fitViewport();
  viewport.addEventListener('resize', fitViewport);
}
readSessions();
invite = readTemp(inviteKey); updateInviteState();
selectChat(readTemp(activeKey) || newId());
new ResizeObserver(drawArt).observe($('art'));
