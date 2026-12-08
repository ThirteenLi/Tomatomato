import { CARD_TYPES, TOTAL_CARDS, STORAGE_KEY, newGame, isValidState, readingOrder, performAction } from './game.mjs';
import { RoomClient, parseRoomInvitation, roomInviteHash, roomLabel } from './room-client.mjs';

const $ = (id) => document.getElementById(id);
const icon = (name, className = 'small-icon') => `<svg class="${className}" aria-hidden="true"><use href="./assets/sprites.svg#${name}"/></svg>`;
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const selected = new Set();
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let localState;
let state;
let busy = false;
let restoring = true;
let connected = false;
let connectionMessage = '';
let displayedRoom = null;
let remoteRevision = null;
let undoSnapshot;
let toastTimer;
let audioContext;
let soundEnabled = false;
let pendingModalAction;

try {
  const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
  localState = isValidState(saved) ? { ...saved, direction: saved.direction ?? 'ltr' } : newGame();
  soundEnabled = localStorage.getItem(`${STORAGE_KEY}-sound`) === 'on';
} catch { localState = newGame(); }
state = localState;

const roomClient = new RoomClient({
  onState: receiveRoom,
  onConnection: (value, message) => { connected = value; connectionMessage = message; renderRoom(); updateActionButtons(); },
  onError: (message) => toast(message),
  onClosed: (message) => {
    connected = false; displayedRoom = null; remoteRevision = null; restoring = false;
    state = localState; selected.clear(); undoSnapshot = undefined;
    history.replaceState(null, '', location.pathname + location.search);
    render(); toast(message || '房间已结束');
  },
});
const inRoom = () => !!roomClient.session;
const isHost = () => !inRoom() || roomClient.snapshot?.self.role === 'host';
const canOperate = () => !restoring && isHost();

function persist() {
  if (inRoom()) return;
  localState = state;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); $('save-status').innerHTML = `${icon('check')}本局进度自动保存`; }
  catch { $('save-status').textContent = '本局仅在当前页面保留'; }
}
function toast(message, undo = false) {
  clearTimeout(toastTimer);
  $('toast').replaceChildren(document.createTextNode(message));
  if (undo && isHost()) {
    const button = document.createElement('button');
    button.className = 'toast-undo'; button.textContent = '撤销';
    button.addEventListener('click', () => dispatch({ type: 'undo' }));
    $('toast').append(button);
  }
  $('toast').classList.add('visible');
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), undo ? 7000 : 3000);
}
function playSound(kind) {
  if (!soundEnabled) return;
  try {
    audioContext ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
    const now = audioContext.currentTime;
    (kind === 'roll' ? [310, 440, 560] : [570, 760]).forEach((frequency, index) => {
      const oscillator = audioContext.createOscillator(); const gain = audioContext.createGain();
      oscillator.type = 'sine'; oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, now + index * .055);
      gain.gain.linearRampToValueAtTime(.055, now + index * .055 + .008);
      gain.gain.exponentialRampToValueAtTime(.001, now + index * .055 + .11);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start(now + index * .055); oscillator.stop(now + index * .055 + .12);
    });
  } catch { /* Audio is optional. */ }
}
function animateAction(type) {
  playSound(type);
  const target = type === 'roll' ? $('die-button') : type === 'shuffle' ? $('deck-button') : null;
  if (!target || reducedMotion.matches) return;
  const className = type === 'roll' ? 'rolling' : 'shuffling';
  target.classList.remove(className); void target.offsetWidth; target.classList.add(className);
  setTimeout(() => target.classList.remove(className), 700);
}
function receiveRoom(snapshot) {
  const first = displayedRoom !== snapshot.code;
  const changed = !first && snapshot.revision > remoteRevision;
  const previousIds = new Set(state.table.map((card) => card.id));
  displayedRoom = snapshot.code; remoteRevision = snapshot.revision; restoring = false;
  state = { ...snapshot.game, deck: Array(snapshot.game.deckCount).fill(null) };
  if (first) {
    selected.clear(); undoSnapshot = undefined;
    history.replaceState(null, '', `${location.pathname}${location.search}${roomInviteHash(snapshot.code)}`);
  }
  render(new Set(state.table.filter((card) => !previousIds.has(card.id)).map((card) => card.id)));
  if (changed && snapshot.lastAction) {
    animateAction(snapshot.lastAction.type);
    toast(snapshot.lastAction.message, snapshot.canUndo);
  }
}
function cardMarkup(card, index, freshIds) {
  const config = CARD_TYPES[card.type]; const chosen = selected.has(card.id);
  return `<div class="card-wrap card-${config.color}${chosen ? ' selected' : ''}${freshIds.has(card.id) ? '' : ' dealt'}" role="listitem" data-card-id="${card.id}">
    <button class="playing-card" data-action="select" aria-label="${chosen ? '取消选择' : '选择'}第 ${index + 1} 张 ${config.word}${card.reverse ? '，反向牌' : ''}" aria-pressed="${chosen}" ${!isHost() ? 'disabled' : ''}>
      <span class="card-number">${String(index + 1).padStart(2, '0')}</span><span class="card-select-check">${icon('check')}</span>
      <span class="card-illustration">${icon(config.art, 'card-art')}${card.reverse ? `<span class="reverse-mark" title="反向牌：可由游戏主持人手动切换方向">${icon('reverse')}</span>` : ''}</span>
      <span class="card-word">${config.word}</span><span class="card-syllables">${config.syllables}</span>
    </button>${isHost() ? `<button class="card-remove" data-action="remove" aria-label="移除第 ${index + 1} 张 ${config.word}" title="移除这张牌">${icon('close')}</button>` : ''}</div>`;
}
function render(freshIds = new Set()) {
  for (const id of selected) if (!state.table.some((card) => card.id === id)) selected.delete(id);
  const empty = !state.table.length;
  $('deck-count').textContent = $('stat-deck').textContent = state.deck.length;
  $('table-count').textContent = $('stat-table').textContent = state.table.length;
  $('stat-discard').textContent = state.discarded.length;
  $('empty-state').hidden = !empty;
  $('empty-state').querySelector('h4').textContent = !isHost() ? '等游戏主持人翻开下一张牌' : '下一颗番茄，等你翻开';
  $('empty-state').querySelector('p').textContent = !isHost() ? '主持人操作后，大家的牌面会实时同步。' : '点击牌堆或「抽一张牌」，开始这场舌尖冒险。';
  $('empty-deck-status').textContent = `牌堆 ${state.deck.length} 张 · 移除区 ${state.discarded.length} 张`;
  const grid = $('cards-grid'); const scrollTop = grid.scrollTop;
  grid.innerHTML = state.table.map((card, index) => cardMarkup(card, index, freshIds)).join('');
  grid.scrollTop = freshIds.size ? grid.scrollHeight : scrollTop;
  $('deck-button').classList.toggle('empty-deck', !state.deck.length && !state.discarded.length);
  $('deck-button').setAttribute('aria-label', `从牌堆抽一张牌，剩余 ${state.deck.length} 张，移除区 ${state.discarded.length} 张`);
  $('draw-button').querySelector('span').textContent = state.deck.length || state.discarded.length ? '抽一张牌' : '全部在桌面上';
  $('die-draw-button').hidden = state.die === null || !isHost();
  $('die-button').querySelector('.die').dataset.value = state.die || 1;
  $('die-result').textContent = state.die === null ? '好运，从这一掷开始' : `掷出 ${state.die} 点，抽 ${state.die} 张牌！`;
  $('die-draw-button').textContent = `抽 ${Math.min(state.die || 1, state.deck.length + state.discarded.length)} 张牌 →`;
  $('deck-hint').textContent = !isHost() ? '由游戏主持人翻牌' : '抽空后自动洗回移除区的牌';
  $('game-status').textContent = !isHost() ? '共享桌面 · 由游戏主持人操作' : `桌面 ${state.table.length} 张 · 牌堆抽空后自动回收移除牌`;
  $('table-operation-hint').textContent = !isHost() ? '你可以观看牌局或退出房间' : '点选卡牌后可批量移除';
  const { reverse, cards } = readingOrder(state);
  $('direction-ltr').setAttribute('aria-pressed', String(!reverse));
  $('direction-rtl').setAttribute('aria-pressed', String(reverse));
  $('table-caption').textContent = reverse ? '当前从右到左读，阅读方向由主持人手动切换。' : '当前从左到右读，阅读方向由主持人手动切换。';
  $('reading-sequence').classList.toggle('placeholder', empty);
  $('reading-sequence').innerHTML = empty ? 'TO · MA · TO · MA · TO …' : cards.map((card) => `<span class="word-${card.type}">${CARD_TYPES[card.type].word}</span>`).join('<span class="word-separator">·</span>');
  $('reading-hint').textContent = !isHost() ? '阅读方向由游戏主持人设置，并同步给所有玩家。' : '点击方向按钮手动切换。白色反向箭头仅作提示，不自动改变方向。';
  $('selection-bar').hidden = !selected.size || !isHost();
  $('selection-count').textContent = `已选 ${selected.size} 张牌`;
  document.body.classList.toggle('room-viewer', !isHost());
  persist(); renderRoom(); updateActionButtons();
}
function renderRoom() {
  const active = inRoom(); const snapshot = roomClient.snapshot;
  $('room-entry-actions').hidden = active;
  $('room-active-actions').hidden = !active;
  $('room-banner').hidden = !active;
  if (!active) return;
  $('header-room-code').textContent = `房间 ${roomLabel(roomClient.session.code)}`;
  $('room-number').textContent = `房间 ${roomLabel(roomClient.session.code)}`;
  $('room-role').textContent = isHost() ? '游戏主持人' : '玩家';
  $('room-connection').textContent = connectionMessage || '○ 正在连接…';
  $('room-connection').classList.toggle('reconnecting', !connected);
  $('save-status').textContent = connected ? '房间牌局实时同步' : '连接恢复后继续同步';
  $('invite-button').hidden = !isHost();
  const hostOnline = snapshot?.members.some((member) => member.role === 'host' && member.online);
  $('room-permission-hint').textContent = isHost() ? '你是游戏主持人：牌局操作与阅读方向会同步给房间内的所有玩家。' : hostOnline ? '游戏主持人负责操作，你可以观看共享牌局或退出房间。' : '游戏主持人暂时离线，等待重新连接。';
  $('room-members').innerHTML = (snapshot?.members || []).map((member) => `<span class="member-chip${member.online ? '' : ' offline'}"><i></i>${escapeHtml(member.name)}${member.role === 'host' ? ' · 游戏主持人' : ''}${member.id === snapshot.self.id ? '（你）' : ''}</span>`).join('');
}
function updateActionButtons() {
  const locked = busy || !canOperate();
  $('deck-button').disabled = $('draw-button').disabled = locked || !state.deck.length && !state.discarded.length;
  $('shuffle-button').disabled = locked || state.deck.length < 2;
  $('clear-button').disabled = locked || !state.table.length;
  $('die-draw-button').disabled = locked || !state.deck.length && !state.discarded.length;
  for (const id of ['reset-button', 'roll-button', 'die-button', 'direction-ltr', 'direction-rtl', 'remove-selected']) $(id).disabled = locked;
  for (const id of ['reset-button', 'draw-button', 'shuffle-button', 'roll-button', 'clear-button']) $(id).hidden = !isHost();
  for (const button of document.querySelectorAll('.card-remove,.playing-card')) button.disabled = locked;
  $('create-room-button').disabled = $('join-room-button').disabled = busy || restoring;
  $('leave-room-button').disabled = busy || restoring;
  $('hall-link').setAttribute('aria-disabled', String(busy || restoring));
}
async function dispatch(action) {
  if (busy || !canOperate()) return;
  busy = true; updateActionButtons();
  try {
    if (inRoom()) { await roomClient.action(action); }
    else {
      let result;
      if (action.type === 'undo') {
        if (!undoSnapshot) return;
        result = { state: undoSnapshot, drawn: [], message: '已撤销，卡牌回到原来的位置' }; undoSnapshot = undefined;
      } else {
        result = performAction(state, action);
        undoSnapshot = ['remove', 'clear', 'reset'].includes(action.type) ? structuredClone(state) : undefined;
      }
      state = result.state;
      selected.clear(); render(new Set(result.drawn.map((card) => card.id)));
      animateAction(action.type); toast(result.message, !!undoSnapshot);
    }
    if (['remove', 'clear', 'reset', 'undo'].includes(action.type)) { selected.clear(); render(); }
    if (!reducedMotion.matches) await new Promise((resolve) => setTimeout(resolve, 180));
  } catch (error) { toast(error.message); }
  finally { busy = false; updateActionButtons(); }
}
function openModal(content) {
  if ($('modal').open) $('modal').close();
  $('modal-content').innerHTML = content; pendingModalAction = undefined; $('modal').showModal();
}
function confirmAction(title, copy, label, action) {
  openModal(`${icon('tomato', 'modal-art')}<h2 class="modal-title" id="modal-title">${title}</h2><p class="modal-copy">${copy}</p><div class="modal-actions"><button class="secondary-button" data-modal="cancel">再想想</button><button class="primary-button" data-modal="confirm">${label}${icon('arrow')}</button></div>`);
  pendingModalAction = action; $('modal-content').querySelector('[data-modal="cancel"]').focus();
}
function roomForm(mode, code = '') {
  const create = mode === 'create';
  openModal(`<h2 class="modal-title" id="modal-title">${create ? '创建一桌，共享快乐' : '加入朋友的番茄桌'}</h2><p class="modal-copy">${create ? '你将成为游戏主持人，当前桌面会带入房间。其他玩家只能观看牌局和退出房间。' : '粘贴朋友发来的邀请链接或完整房间码，即可观看同一桌牌。请让房主保持游戏页面打开。'}</p><form id="room-form" data-mode="${mode}">${!create ? `<label class="room-field">邀请链接或完整房间码<input id="room-code-input" name="code" autocomplete="off" spellcheck="false" maxlength="2048" required placeholder="粘贴邀请链接或完整房间码" value="${escapeHtml(code)}"></label>` : ''}<label class="room-field">你的昵称<input id="room-name-input" name="name" maxlength="16" autocomplete="nickname" placeholder="${create ? '游戏主持人' : '玩家'}"></label><p class="room-form-error" id="room-form-error" role="alert"></p><div class="modal-actions"><button type="button" class="secondary-button" data-modal="cancel">取消</button><button class="primary-button" type="submit">${create ? '创建房间' : '加入房间'}${icon('arrow')}</button></div></form>`);
  $(create ? 'room-name-input' : 'room-code-input').focus();
}
function inviteLink() { return `${location.origin}${location.pathname}${location.search}${roomInviteHash(roomClient.session.code)}`; }
$('create-room-button').addEventListener('click', () => roomForm('create'));
$('join-room-button').addEventListener('click', () => roomForm('join'));
$('modal').addEventListener('submit', async (event) => {
  if (event.target.id !== 'room-form') return;
  event.preventDefault();
  if (busy || inRoom()) return;
  const form = event.target; const name = form.elements.name.value.trim();
  const errorMessage = form.querySelector('#room-form-error');
  busy = true; updateActionButtons(); form.querySelector('[type="submit"]').disabled = true;
  errorMessage.textContent = form.dataset.mode === 'create' ? '正在准备房间…' : '正在连接房主，请稍候…';
  try {
    if (form.dataset.mode === 'create') await roomClient.create(name, state);
    else await roomClient.join(form.elements.code.value.trim(), name);
    if (form.isConnected) $('modal').close();
    toast(isHost() ? `房间 ${roomLabel(roomClient.session.code)} 已创建，邀请朋友加入吧` : '已加入房间，等待游戏主持人操作');
  } catch (error) { render(); if (form.isConnected) errorMessage.textContent = error.message; else toast(error.message); }
  finally { busy = false; updateActionButtons(); if (form.isConnected) form.querySelector('[type="submit"]').disabled = false; }
});
$('invite-button').addEventListener('click', async () => {
  if (!inRoom() || !isHost()) return;
  try { await navigator.clipboard.writeText(inviteLink()); toast('邀请链接已复制，发给朋友即可加入'); }
  catch { openModal(`<h2 class="modal-title" id="modal-title">邀请朋友加入</h2><p class="modal-copy">完整房间码：${escapeHtml(roomClient.session.code)}</p><label class="room-field">邀请链接<input readonly id="invite-link" value="${escapeHtml(inviteLink())}"></label><div class="modal-actions"><button class="secondary-button" data-modal="cancel">完成</button></div>`); $('invite-link').select(); }
});
$('leave-room-button').addEventListener('click', () => {
  if (!inRoom()) return;
  const leave = async () => {
    busy = true; updateActionButtons();
    try { await roomClient.leave(); } catch (error) { toast(error.message); }
    finally { busy = false; updateActionButtons(); }
  };
  if (isHost()) confirmAction('结束这桌联机游戏？', '你是游戏主持人，退出后会解散房间，所有玩家都将回到各自的本地桌面。', '结束并退出', leave);
  else leave();
});
$('hall-link').addEventListener('click', (event) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (busy || restoring) { event.preventDefault(); return; }
  if (!inRoom()) return;
  event.preventDefault();
  const returnToHall = async () => {
    busy = true; updateActionButtons();
    try {
      await roomClient.leave();
      location.assign($('hall-link').href);
    } catch (error) { toast(error.message); }
    finally { busy = false; updateActionButtons(); }
  };
  if (isHost()) confirmAction('结束房间并返回大厅？', '你是游戏主持人，返回大厅会解散房间，其他玩家将回到各自的本地桌面。本地游戏进度会保留。', '结束并返回', returnToHall);
  else returnToHall();
});
$('draw-button').addEventListener('click', () => dispatch({ type: 'draw', count: 1 }));
$('deck-button').addEventListener('click', () => dispatch({ type: 'draw', count: 1 }));
$('roll-button').addEventListener('click', () => dispatch({ type: 'roll' }));
$('die-button').addEventListener('click', () => dispatch({ type: 'roll' }));
$('die-draw-button').addEventListener('click', () => dispatch({ type: 'draw-die' }));
$('shuffle-button').addEventListener('click', () => dispatch({ type: 'shuffle' }));
$('direction-ltr').addEventListener('click', () => dispatch({ type: 'direction', direction: 'ltr' }));
$('direction-rtl').addEventListener('click', () => dispatch({ type: 'direction', direction: 'rtl' }));
$('cards-grid').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button || busy || !canOperate()) return;
  const id = button.closest('[data-card-id]').dataset.cardId;
  if (button.dataset.action === 'remove') { dispatch({ type: 'remove', ids: [id] }); return; }
  selected.has(id) ? selected.delete(id) : selected.add(id); render();
});
$('cancel-selection').addEventListener('click', () => { selected.clear(); render(); });
$('remove-selected').addEventListener('click', () => dispatch({ type: 'remove', ids: [...selected] }));
$('clear-button').addEventListener('click', () => {
  if (!canOperate() || busy || !state.table.length) return;
  confirmAction('让桌面清爽一下？', `桌面 ${state.table.length} 张牌将进入移除区，牌堆抽空后会自动洗回。`, '清空桌面', () => dispatch({ type: 'clear' }));
});
$('reset-button').addEventListener('click', () => {
  if (!canOperate() || busy) return;
  confirmAction('新鲜番茄，再来一桌？', '收回全部 45 张牌并重新洗牌，清空骰子，阅读方向恢复为从左往右。', '重新开局', () => dispatch({ type: 'reset' }));
});
$('sound-button').addEventListener('click', () => {
  soundEnabled = !soundEnabled;
  try { localStorage.setItem(`${STORAGE_KEY}-sound`, soundEnabled ? 'on' : 'off'); } catch { /* Optional preference. */ }
  updateSoundButton(); if (soundEnabled) playSound('draw'); toast(soundEnabled ? '音效已开启' : '音效已关闭');
});
function updateSoundButton() {
  $('sound-button').innerHTML = icon(soundEnabled ? 'sound' : 'mute', 'icon');
  $('sound-button').setAttribute('aria-label', soundEnabled ? '关闭音效' : '开启音效');
  $('sound-button').setAttribute('aria-pressed', String(soundEnabled));
}
$('help-button').addEventListener('click', () => {
  openModal(`<h2 class="modal-title" id="modal-title">一起玩番茄绕口令</h2><ol class="rules-list"><li><span class="rule-number">01</span><div><strong>创建房间，邀请朋友</strong><p>创建者是游戏主持人，可复制邀请链接发给朋友。也可粘贴完整房间码加入。房间最多 6 人，玩家看到同一桌牌。</p></div></li><li><span class="rule-number">02</span><div><strong>主持人操作，大家一起念</strong><p>只有游戏主持人可以抽牌、投骰子、洗牌、移除卡牌、切换方向与重置。其他玩家只能观看牌局和退出房间。</p></div></li><li><span class="rule-number">03</span><div><strong>方向手动切，卡牌自动回收</strong><p>在「舌头热身区」点击从左往右或从右往左。白色箭头不自动改变方向。牌堆抽空后，移除区的牌自动洗回；抽牌跨过末尾也会继续抽足。</p></div></li></ol><p class="rules-footnote">本地模式可直接玩，不用创建房间。联机时请保持游戏页面打开；同一标签页刷新可恢复身份与牌局。主持人暂时离线时玩家等待重连，主持人主动退出会结束房间。<br>Space 抽牌 · R 投骰子。牌型与骰面配比为模拟配置。</p><div class="modal-actions"><button class="primary-button" data-modal="cancel">知道啦，开玩！</button></div>`);
});
$('discard-button').addEventListener('click', () => {
  openModal(`<h2 class="modal-title" id="modal-title">已移除的番茄 · ${state.discarded.length}</h2><p class="modal-copy">牌堆抽空后，这些牌会自动洗回牌堆。</p>${state.discarded.length ? `<div class="discard-list">${state.discarded.map((card) => `<span class="discard-chip">${icon(CARD_TYPES[card.type].art)}${CARD_TYPES[card.type].word}${card.reverse ? ' ↶' : ''}</span>`).join('')}</div>` : '<p class="modal-empty">这里暂时没有卡牌。</p>'}<div class="modal-actions"><button class="secondary-button" data-modal="cancel">回到桌面</button></div>`);
});
$('modal-close').addEventListener('click', () => $('modal').close());
$('modal').addEventListener('click', (event) => {
  if (event.target === $('modal')) { const box = $('modal').getBoundingClientRect(); if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) $('modal').close(); }
  const action = event.target.closest('[data-modal]'); if (!action) return;
  const callback = action.dataset.modal === 'confirm' ? pendingModalAction : undefined;
  $('modal').close(); pendingModalAction = undefined; callback?.();
});
$('modal').addEventListener('close', () => { pendingModalAction = undefined; });
document.addEventListener('keydown', (event) => {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || $('modal').open || event.target.closest('button,a,input,textarea,select,[contenteditable]')) return;
  if (event.code === 'Space') { event.preventDefault(); dispatch({ type: 'draw', count: 1 }); }
  if (event.code === 'KeyR') { event.preventDefault(); dispatch({ type: 'roll' }); }
});
updateSoundButton(); render();
const invitation = parseRoomInvitation(location.href);
const hasInvitation = new URLSearchParams(location.hash.slice(1)).has('room');
if (!hasInvitation || invitation.code) await roomClient.resume();
restoring = false; render();
if (!inRoom() && invitation.code) roomForm('join', invitation.code);
else if (hasInvitation && invitation.error) toast(invitation.error);
