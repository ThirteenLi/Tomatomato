import { AVATARS, ROLES, DEFAULT_SETTINGS, roleSummary, settingsForPlayerCount, startEligibility, restartEligibility } from './lobby.mjs';
import { AvalonRoomClient, parseRoomInvitation, roomInviteHash, roomLabel } from './room-client.mjs';
import { createMatchUI, STAGES } from './match-ui.mjs';
import { createResultOverlay } from './result-overlay.mjs';
import { createEggEffects } from './egg-effects.mjs';

const $ = (id) => document.getElementById(id);
const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const art = (role, className = 'role-art') => `<svg class="${className}" aria-hidden="true"><use href="./assets/roles.svg#${role.art}"/></svg>`;
const PROFILE_KEY = 'avalon-profile-v1';
const PRESETS = {
  standard: ['merlin', 'assassin'],
  classic: ['merlin', 'percival', 'morgana', 'assassin'],
  advanced: ['merlin', 'percival', 'morgana', 'assassin', 'mordred'],
};
let profile = { name: '', avatar: 11 };
try {
  const saved = JSON.parse(localStorage.getItem(PROFILE_KEY));
  if (saved && typeof saved.name === 'string' && saved.name.trim().length <= 16 && Number.isInteger(saved.avatar) && AVATARS[saved.avatar]) profile = { name: saved.name.trim(), avatar: saved.avatar };
} catch { /* The profile can still be used when storage is unavailable. */ }
let snapshot = null;
let connected = false;
let connectionMessage = '尚未进入房间';
let busy = false;
let restoring = true;
let modalAvatar = profile.avatar;
let toastTimer;
let lastChatSignature = '';
let shownDealKey = '';
let displayedStageKey = '';

const emptyState = {
  settings: DEFAULT_SETTINGS, phase: 'waiting', members: [], chat: [],
  seats: Array.from({ length: 10 }, () => ({ playerId: null, ready: false })),
};
const state = () => snapshot?.state ?? emptyState;
const isHost = () => !!snapshot && snapshot.selfId === snapshot.hostId;
const self = () => snapshot?.state.members.find((member) => member.id === snapshot.selfId);
const ownSeat = () => snapshot ? snapshot.state.seats.findIndex((seat) => seat.playerId === snapshot.selfId) : -1;
const canAct = () => !!snapshot && connected && !busy && !restoring;
const canConfigure = () => canAct() && isHost() && state().phase === 'waiting';
const matchUI = createMatchUI({ action: act, changed: render });
const resultOverlay = createResultOverlay({ action: act, canPresent: () => !busy && !restoring && !$('modal').open });

const eggEffects = createEggEffects({
  anchor: (playerId) => {
    const seat = [...document.querySelectorAll('[data-player-id]')].find((node) => node.dataset.playerId === playerId);
    const avatar = seat?.querySelector('.seat-avatar, .spectator-avatar') ?? (playerId === snapshot?.selfId ? $('self-avatar') : null);
    if (!avatar) return null;
    const rect = avatar.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  },
});

const client = new AvalonRoomClient({
  onInteraction: (event) => eggEffects.play(event),
  onState: (value) => {
    snapshot = value;
    connected = value.connected;
    const member = self();
    if (member) saveProfile(member);
    history.replaceState(null, '', `${location.pathname}${location.search}${roomInviteHash(value.code)}`);
    render();
  },
  onConnection: (value, message) => { connected = value; connectionMessage = message; render(); },
  onClosed: (message) => {
    snapshot = null; connected = false;
    connectionMessage = '尚未进入房间';
    history.replaceState(null, '', location.pathname + location.search);
    if ($('modal').open) $('modal').close();
    render(); toast(message || '你已离开房间');
  },
  onError: (message) => { if (!connected) connectionMessage = message; toast(message); render(); },
});

function saveProfile(value) {
  profile = { name: value.name, avatar: value.avatar };
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify(profile)); } catch { /* Optional preference. */ }
}
function toast(message) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').classList.add('visible');
  toastTimer = setTimeout(() => $('toast').classList.remove('visible'), 4500);
}
function openModal(content) {
  if ($('modal').open) $('modal').close();
  delete $('modal').dataset.kind;
  $('modal-content').innerHTML = content;
  $('modal').showModal();
}
function confirm(title, copy, label, callback) {
  openModal(`<p class="modal-eyebrow">THE ROUND TABLE</p><h2 class="modal-title" id="modal-title">${title}</h2><p class="modal-copy">${copy}</p><div class="modal-actions"><button class="quiet-button" data-close>再想想</button><button class="primary-button" data-confirm>${label}</button></div>`);
  $('modal-content').querySelector('[data-confirm]').addEventListener('click', () => {
    if (busy) return;
    $('modal').close();
    callback();
  }, { once: true });
  $('modal-content').querySelector('[data-close]').focus();
}

function renderSeats() {
  const current = state();
  const online = new Set(snapshot?.onlineIds ?? []);
  const match = current.match;
  const bots = current.bots ?? [];
  const mobileColumns = current.settings.playerCount === 5 ? 5 : Math.ceil(current.settings.playerCount / 2);
  document.querySelector('.table-layout').style.setProperty('--mobile-seat-columns', mobileColumns);
  document.querySelector('.table-layout').style.setProperty('--mobile-center-row', current.settings.playerCount === 5 ? 2 : 3);
  const html = current.seats.map((seat, index) => {
    const mobilePosition = `style="--seat-column:${index % mobileColumns + 1};--seat-row:${Math.floor(index / mobileColumns) + 1}"`;
    const number = String(index + 1).padStart(2, '0');
    const locked = index >= current.settings.playerCount;
    const member = match?.players.find((entry) => entry.seat === index) ?? current.members.find((entry) => entry.id === seat.playerId) ?? (bots.some((entry) => entry.id === seat.playerId) ? { ...bots.find((entry) => entry.id === seat.playerId), bot: true } : null);
    if (!member) {
      const disabled = locked || !canAct() || current.phase !== 'waiting';
      return `<div class="seat-slot" ${mobilePosition}><button class="seat-card ${locked ? 'locked' : 'empty'}" data-seat="${index}" aria-label="${index + 1} 号位，${locked ? '尚未开放' : '空位，点击入座'}" ${disabled ? 'disabled' : ''}><span class="seat-number">${number}</span><span class="seat-avatar" aria-hidden="true">${locked ? '⌑' : '＋'}</span><span class="seat-name">${locked ? '暂未开放' : '虚位以待'}</span><span class="seat-state">${locked ? `${index + 1} 人局开放` : '点击入座'}</span></button>${!locked && isHost() && current.phase === 'waiting' ? `<button class="seat-bot-button" data-add-bot="${index}" aria-label="在 ${index + 1} 号位添加机器人" ${canConfigure() && ownSeat() !== -1 ? '' : 'disabled'}>＋ 机器人</button>` : ''}</div>`;
    }
    const me = member.id === snapshot?.selfId;
    const live = member.bot || online.has(member.id);
    const done = match?.doneIds.includes(member.id);
    const required = match?.requiredIds.includes(member.id);
    const status = !live ? '暂时离线' : match ? match.stage === 'finished' ? '本局结束' : done ? '已操作' : required ? '等待操作' : member.bot ? '自动陪练' : '等待其他人' : member.bot ? '自动准备' : seat.ready ? '已准备' : '未准备';
    const revealed = match?.revealedRoles?.[member.id];
    const role = ROLES.find((entry) => entry.id === revealed);
    const label = role ? { text: role.name, camp: role.camp, roleId: role.id } : snapshot?.privateView?.labels?.find((entry) => entry.playerId === member.id);
    const labelClass = label?.roleId === 'merlin' ? ' merlin' : label?.roleId === 'percival' ? ' percival' : '';
    const labelText = label?.roleId === 'servant' ? '忠臣' : label?.roleId === 'minion' ? '爪牙' : label?.text;
    const labelIcon = label?.roleId === 'merlin' ? '✦' : label?.roleId === 'percival' ? '⚜' : label?.camp === 'unknown' ? '◈' : label?.camp === 'evil' ? '☾' : '◇';
    const avatarContent = `<span aria-hidden="true">${AVATARS[member.avatar]}</span>${done ? '<span class="seat-done">✓</span>' : ''}`;
    const avatarMarkup = me ? `<span class="seat-avatar">${avatarContent}</span>` : `<button class="seat-avatar seat-egg-target" data-egg-player="${escape(member.id)}" title="点击头像，砸个鸡蛋" aria-label="向 ${index + 1} 号位 ${escape(member.name)} 砸鸡蛋" ${canAct() ? '' : 'disabled'}>${avatarContent}</button>`;
    return `<div ${mobilePosition} data-player-id="${escape(member.id)}" class="seat-card ${me ? 'self' : ''} ${seat.ready || done ? 'ready' : ''} ${!live ? 'offline' : ''}" aria-label="${index + 1} 号位，${escape(member.name)}，${member.bot ? '机器人，' : ''}${status}${me ? '，你' : ''}"><span class="seat-number">${number}</span>${member.id === snapshot?.hostId ? '<span class="seat-host">房主</span>' : member.bot ? '<span class="seat-host bot-badge">机器人</span>' : ''}${avatarMarkup}<span class="seat-name" title="${escape(member.name)}">${escape(member.name)}${me ? '<span class="seat-you">你</span>' : ''}</span>${label ? `<span class="seat-role-label ${label.camp}${labelClass}" title="${escape(label.text)}"><i aria-hidden="true">${labelIcon}</i>${escape(labelText)}</span>` : ''}${match ? `<span class="seat-game-badges">${match.leaderId === member.id ? '<span>队长</span>' : ''}${match.finalTeam.includes(member.id) ? '<span class="team">出征</span>' : ''}</span>` : ''}<span class="seat-state"><i></i>${status}</span>${member.bot && isHost() && current.phase === 'waiting' ? `<button class="seat-bot-button remove" data-remove-bot="${index}" aria-label="移除 ${index + 1} 号位机器人" ${canConfigure() ? '' : 'disabled'}>移除</button>` : ''}</div>`;
  });
  $('seats-left').innerHTML = html.filter((_, index) => index % 2 === 0).join('');
  $('seats-right').innerHTML = html.filter((_, index) => index % 2 === 1).join('');
}

function renderSettings() {
  const current = state();
  const settings = current.settings;
  const summary = roleSummary(settings);
  $('player-count-label').textContent = `${settings.playerCount} 人局`;
  $('owner-note').textContent = !snapshot ? '由房主配置' : state().phase === 'started' ? '本局设置已锁定' : isHost() ? '你是房主 · 修改自动同步' : '仅房主可修改';
  $('player-count-options').innerHTML = [5, 6, 7, 8, 9, 10].map((count) => `<button class="count-option" data-count="${count}" aria-label="${count} 人局" aria-pressed="${count === settings.playerCount}" ${canConfigure() ? '' : 'disabled'}>${count}</button>`).join('');
  document.querySelectorAll('[data-preset]').forEach((button) => {
    const preset = PRESETS[button.dataset.preset];
    button.disabled = !canConfigure();
    button.setAttribute('aria-pressed', String(preset.length === settings.specialRoles.length && preset.every((id) => settings.specialRoles.includes(id))));
  });
  $('good-count').textContent = summary.good;
  $('evil-count').textContent = summary.evil;
  $('good-bar').style.flex = summary.good;
  $('evil-bar').style.flex = summary.evil;
  $('role-cards').innerHTML = summary.roles.map((role) => `<button class="role-card ${role.camp}" data-role="${role.id}" aria-label="查看${role.name}角色说明，${role.count} 名">${art(role)}<span class="role-count">×${role.count}</span><strong>${role.name}</strong><small>${role.enName}</small></button>`).join('');
  $('special-role-options').innerHTML = ROLES.filter((role) => role.special).map((role) => `<button class="special-option ${role.camp}" data-special="${role.id}" aria-pressed="${settings.specialRoles.includes(role.id)}" ${canConfigure() ? '' : 'disabled'}>${settings.specialRoles.includes(role.id) ? '✓ ' : '＋ '}${role.name}</button>`).join('');
  const bots = current.bots ?? [];
  const emptySeats = current.seats.slice(0, settings.playerCount).filter((seat) => !seat.playerId).length;
  $('bot-count').textContent = `${bots.length} 位`;
  $('bot-controls').hidden = !isHost() || current.phase !== 'waiting';
  $('add-bot-button').disabled = $('fill-bots-button').disabled = !canConfigure() || ownSeat() === -1 || emptySeats === 0;
  $('clear-bots-button').disabled = !canConfigure() || bots.length === 0;
  $('bot-start-button').hidden = bots.length === 0;
  $('bot-start-button').disabled = !canConfigure() || !startEligibility(current, snapshot?.onlineIds).canStart;
  $('bot-status').textContent = ownSeat() === -1 && isHost() ? '请先入座，再添加机器人陪你测试。' : bots.length ? '机器人根据身份线索表决、自动完成任务；真人只需完成自己的操作。' : '房主可添加机器人，人数不足也能体验完整对局。';
}

function renderChat() {
  const current = state();
  const signature = `${snapshot?.code}:${current.chat.length}:${current.chat.at(-1)?.id}:${current.chat.at(-1)?.text}:${current.members.map((member) => `${member.id}:${member.avatar}`).join(',')}`;
  if (signature !== lastChatSignature) {
    const log = $('chat-messages');
    const follow = log.scrollHeight - log.scrollTop - log.clientHeight < 45 || !lastChatSignature;
    log.innerHTML = current.chat.length ? current.chat.map((message) => {
      if (message.kind === 'system') return `<p class="chat-system">· ${escape(message.text)} ·</p>`;
      const member = current.members.find((entry) => entry.id === message.playerId);
      const own = snapshot?.selfId === message.playerId;
      return `<div class="chat-message ${own ? 'own' : ''}"><span class="message-avatar" aria-hidden="true">${AVATARS[member?.avatar ?? 0]}</span><div class="message-body"><p class="message-name">${escape(message.name)}${own ? '<span>你</span>' : ''}</p><p class="message-text">${escape(message.text)}</p></div></div>`;
    }).join('') : '<div class="chat-empty"><span aria-hidden="true">✧</span><p>圆桌已经备好，等待第一位冒险者。</p></div>';
    if (follow) log.scrollTop = log.scrollHeight;
    lastChatSignature = signature;
  }
  $('chat-input').disabled = $('send-button').disabled = !canAct();
  const count = snapshot ? current.members.filter((member) => snapshot.onlineIds.includes(member.id)).length : 0;
  $('chat-status').textContent = snapshot ? `${count} 位在线 · 打声招呼吧` : '见面先打声招呼';
}

function render() {
  const current = state();
  const me = self();
  const name = me?.name ?? profile.name;
  const avatar = AVATARS[me?.avatar ?? profile.avatar];
  const seated = current.seats.filter((seat) => seat.playerId).length;
  $('header-avatar').textContent = $('self-avatar').textContent = avatar;
  $('header-name').textContent = name || '选择你的身份';
  $('connection-status').innerHTML = `<i></i>${escape(restoring ? '正在恢复房间…' : connectionMessage)}`;
  $('connection-status').className = `connection-status ${connected ? 'connected' : snapshot ? 'reconnecting' : ''}`;
  const recoverable = !!snapshot || !!client.savedSession();
  $('connection-recovery').hidden = connected || !recoverable;
  $('reconnect-button').disabled = busy || restoring || !!client.connecting;
  $('reconnect-button').textContent = busy || restoring || client.connecting ? '连接中…' : '重新连接';
  $('connection-recovery-copy').textContent = client.sessionConflict ? '这个房间身份已在另一个标签页使用，请在原标签页退出或关闭后重试。' : restoring || client.connecting ? '正在恢复连接，稍候即可继续本局。' : `${connectionMessage.replace(/[…。！？.]+$/u, '')}。可手动重新连接，继续原来的座位与对局。`;
  $('room-code').textContent = snapshot ? roomLabel(snapshot.code) : '— — — — — —';
  const botCount = current.match ? current.match.players.filter((player) => player.bot).length : (current.bots ?? []).length;
  $('room-occupancy').textContent = current.match ? `${current.match.players.length} 人局 · 任务 ${current.match.mission + 1} / 5${botCount ? ` · ${botCount} 位机器人` : ''}` : snapshot ? `${seated} / ${current.settings.playerCount} 已入座${botCount ? ` · ${botCount} 位机器人` : ''} · ${current.seats.filter((seat) => seat.ready).length} 人准备` : restoring ? '正在恢复你的圆桌…' : '创建一张属于你们的圆桌';
  $('phase-badge').textContent = current.match ? STAGES[current.match.stage]?.[0] : snapshot ? '等待玩家准备' : '准备大厅';
  $('phase-badge').classList.toggle('started', current.phase === 'started');
  $('room-entry').hidden = !!snapshot;
  $('egg-sound-button').hidden = !snapshot;
  $('egg-sound-button').textContent = eggEffects.isSoundEnabled() ? '♪ 互动音效开' : '♪ 互动音效关';
  $('egg-sound-button').setAttribute('aria-pressed', String(eggEffects.isSoundEnabled()));
  $('invite-button').hidden = $('leave-button').hidden = !snapshot;
  $('invite-button').disabled = busy || restoring;
  $('leave-button').disabled = busy || restoring;
  $('create-button').disabled = $('join-button').disabled = busy || restoring;
  $('profile-button').disabled = busy || restoring || !!snapshot && !connected;
  renderSeats(); renderSettings(); renderChat(); matchUI.render(snapshot, canAct());

  const seat = ownSeat();
  const waiting = current.phase === 'waiting';
  $('stand-button').hidden = !snapshot || seat === -1 || !waiting;
  $('ready-button').hidden = !snapshot || seat === -1 || !waiting;
  $('stand-button').disabled = $('ready-button').disabled = !canAct();
  const ready = seat !== -1 && current.seats[seat].ready;
  $('ready-button').textContent = ready ? '✓ 已准备 · 取消' : '我准备好了';
  $('ready-button').setAttribute('aria-pressed', String(!!ready));
  $('start-action').hidden = !isHost() || !!current.match;
  document.querySelector('.game-actions').hidden = !!current.match;
  $('match-controls').hidden = !current.match;
  $('host-match-controls').hidden = !isHost();
  $('latest-result-button').disabled = !current.match || !current.match.history.some((entry) => ['opinion', 'approval', 'quest'].includes(entry.type));
  const restart = restartEligibility(current, snapshot?.onlineIds);
  $('restart-match-button').disabled = !canAct() || !restart.canRestart;
  $('restart-match-button').title = restart.reason;
  $('reset-match-button').disabled = !canAct();
  if (snapshot) {
    $('self-status-title').textContent = current.match ? `${name}，${current.match.players.some((p) => p.id === snapshot.selfId) ? '你的操作在圆桌中央' : '你正在旁观'}` : seat === -1 ? `${name}，你正在旁观` : `${name}，你在 ${seat + 1} 号位`;
    $('self-status-copy').textContent = !connected ? '连接暂时中断，正在等待房主…' : current.match ? '身份线索持续显示 · 展开对局历史可回看每轮记录' : seat === -1 ? '选择一个空位，就能加入本局' : ready ? '准备就绪，等待房主开启冒险' : '确认房间配置后，点击「我准备好了」';
    if (isHost()) {
      const eligibility = startEligibility(current, snapshot.onlineIds);
      $('start-button').textContent = waiting ? (botCount ? '开始游戏 · 发身份 →' : eligibility.solo ? '单人测试开局 →' : '开启冒险 →') : '返回准备大厅 ↶';
      $('start-button').disabled = !canAct() || waiting && !eligibility.canStart;
      $('start-hint').textContent = waiting ? eligibility.reason : current.match?.stage === 'finished' ? '保留座位与聊天，开启下一局' : '结束本局，保留座位与聊天';
    }
  } else {
    $('self-status-title').textContent = '圆桌留了你的位置';
    $('self-status-copy').textContent = '创建或加入房间，开始集结';
  }
  const spectators = current.members.filter((member) => !current.seats.some((entry) => entry.playerId === member.id));
  $('spectator-count').textContent = spectators.length;
  $('spectators').innerHTML = spectators.length ? spectators.map((member) => `<span data-player-id="${escape(member.id)}" class="spectator-chip ${snapshot.onlineIds.includes(member.id) ? '' : 'offline'}"><span class="spectator-avatar" aria-hidden="true">${AVATARS[member.avatar]}</span>${escape(member.name)}${member.id === snapshot.selfId ? ' · 你' : ''}</span>`).join('') : '<span class="spectator-placeholder">还没有旁观的朋友</span>';
  presentStage();
  const resultState = resultOverlay.render(snapshot);
  $('latest-result-button').disabled = !resultState.hasLatest;
}

function presentStage() {
  const match = state().match;
  if (!match) { displayedStageKey = ''; return; }
  if (busy || restoring) return;
  const key = `${snapshot.code}:${state().startedAt}:${match.mission}:${match.attempt}:${match.stage}`;
  if (displayedStageKey !== key) {
    displayedStageKey = key;
    const banner = $('stage-banner');
    const bounds = banner.getBoundingClientRect();
    if (bounds.top < 0 || bounds.top > innerHeight / 2) banner.scrollIntoView({ block: 'start' });
  }
  if ($('modal').dataset.kind === 'identity-deal') {
    if (match.stage !== 'identity' || match.doneIds.includes(snapshot.selfId)) $('modal').close();
    else { const button = $('modal-content').querySelector('[data-confirm-identity]'); if (button) button.disabled = !canAct(); }
  }
  const dealKey = `${snapshot.code}:${state().startedAt}`;
  const role = ROLES.find((entry) => entry.id === snapshot.privateView?.roleId);
  if (match.stage !== 'identity' || !role || match.doneIds.includes(snapshot.selfId) || shownDealKey === dealKey || $('modal').open) return;
  shownDealKey = dealKey;
  const labels = snapshot.privateView.labels.filter((label) => label.playerId !== snapshot.selfId);
  openModal(`<p class="modal-eyebrow">YOUR SECRET IDENTITY</p><h2 class="modal-title" id="modal-title">身份已发放</h2><div class="dealt-role ${role.camp}">${art(role, 'dealt-role-art')}<strong>${role.name}</strong><span>${role.camp === 'good' ? '亚瑟阵营 · 正义' : '莫德雷德阵营 · 邪恶'}</span></div><p class="modal-copy">${role.description}</p><div class="deal-clues"><strong>你的身份线索</strong>${labels.length ? labels.map((label) => { const player = match.players.find((entry) => entry.id === label.playerId); return `<p>${player.seat + 1}号 ${escape(player.name)} <b>${escape(label.text)}</b></p>`; }).join('') : '<p>你没有其他玩家的身份线索。</p>'}</div><p class="form-tip">确认后开始组队。身份与线索会一直显示在圆桌中央和头像旁。</p><div class="modal-actions"><button class="primary-button" data-confirm-identity>确认身份，进入游戏 →</button></div>`);
  $('modal').dataset.kind = 'identity-deal';
}

async function act(action) {
  if (!canAct()) return false;
  busy = true; render();
  try { await client.action(action); return true; }
  catch (error) { toast(error.message); return false; }
  finally { busy = false; render(); }
}
function identityForm(mode, code = '') {
  if (busy || restoring) return;
  modalAvatar = profile.avatar;
  const title = mode === 'create' ? '为你们，开一张圆桌' : mode === 'join' ? '加入朋友的圆桌' : '让圆桌认识你';
  const label = mode === 'create' ? '创建房间' : mode === 'join' ? '加入房间' : '保存身份';
  openModal(`<p class="modal-eyebrow">WELCOME TO AVALON</p><h2 class="modal-title" id="modal-title">${title}</h2><p class="modal-copy">取个喜欢的昵称，选一张代表你的表情。</p><form id="identity-form" data-mode="${mode}"><div class="identity-preview"><span class="identity-avatar" id="identity-avatar">${AVATARS[modalAvatar]}</span><div><label class="form-label" for="nickname-input">你的昵称</label><input class="text-input" id="nickname-input" name="nickname" placeholder="1–16 个字，让朋友认出你" maxlength="16" autocomplete="nickname" value="${escape(profile.name)}" required></div></div><p class="avatar-label">挑一个表情头像</p><div class="avatar-grid" role="group" aria-label="选择表情头像">${AVATARS.map((avatar, index) => `<button class="avatar-option" type="button" data-avatar="${index}" aria-label="头像 ${avatar}" aria-pressed="${index === modalAvatar}">${avatar}</button>`).join('')}</div>${mode === 'join' ? `<label class="form-label entry-room-label" for="room-input">邀请链接或完整房间码</label><input class="text-input entry-room-input" id="room-input" name="room" placeholder="粘贴阿瓦隆邀请链接或完整房间码" maxlength="2048" value="${escape(code)}" required>` : ''}<p class="form-tip">${mode === 'create' ? '你将成为房主。创建后可设置人数、配置角色，并邀请朋友入座。' : mode === 'join' ? '加入后先进入旁观席，点击空位即可入座。' : '昵称与头像会显示在座位、旁观席和聊天中。'}</p><p class="form-error" id="form-error" role="alert"></p><div class="modal-actions"><button class="quiet-button" type="button" data-close>取消</button><button class="primary-button" type="submit">${label} <span aria-hidden="true">→</span></button></div></form>`);
  $('nickname-input').focus();
}

$('modal').addEventListener('submit', async (event) => {
  if (event.target.id !== 'identity-form') return;
  event.preventDefault();
  if (busy || restoring) return;
  const form = event.target;
  const next = { name: form.elements.nickname.value.trim(), avatar: modalAvatar };
  if (!next.name) { $('form-error').textContent = '请输入昵称，让朋友认出你。'; return; }
  const mode = form.dataset.mode;
  if (mode === 'join') {
    const invitation = parseRoomInvitation(form.elements.room.value.trim());
    if (!invitation.code) { $('form-error').textContent = invitation.error; return; }
  }
  busy = true; render();
  form.querySelector('[type=submit]').disabled = true;
  $('form-error').textContent = mode === 'profile' ? '正在保存…' : mode === 'create' ? '正在为你准备圆桌…' : '正在连接朋友的圆桌…';
  try {
    if (mode === 'create') await client.create(next);
    else if (mode === 'join') await client.join(form.elements.room.value.trim(), next);
    else if (snapshot) await client.action({ type: 'profile', profile: next });
    saveProfile(next);
    if (form.isConnected) $('modal').close();
    toast(mode === 'create' ? '圆桌已备好，邀请朋友来坐吧' : mode === 'join' ? '已进入房间，选择一个空位入座吧' : '昵称与头像已更新');
  } catch (error) {
    if (!client.session) { snapshot = null; connected = false; connectionMessage = '尚未进入房间'; }
    if (form.isConnected) $('form-error').textContent = error.message;
    else toast(error.message);
  } finally {
    busy = false; render();
    if (form.isConnected) form.querySelector('[type=submit]').disabled = false;
  }
});

document.addEventListener('click', (event) => {
  const egg = event.target.closest('[data-egg-player]');
  if (egg && !egg.disabled && canAct()) client.sendEgg(egg.dataset.eggPlayer).catch((error) => toast(error.message));
  const seat = event.target.closest('[data-seat]');
  if (seat && !seat.disabled) act({ type: 'sit', seat: Number(seat.dataset.seat) });
  const addBot = event.target.closest('[data-add-bot]');
  if (addBot && !addBot.disabled) act({ type: 'bot-add', seat: Number(addBot.dataset.addBot) });
  const removeBot = event.target.closest('[data-remove-bot]');
  if (removeBot && !removeBot.disabled) act({ type: 'bot-remove', seat: Number(removeBot.dataset.removeBot) });
  const count = event.target.closest('[data-count]');
  if (count && !count.disabled) {
    const settings = settingsForPlayerCount(state().settings, Number(count.dataset.count));
    const removed = state().settings.specialRoles.filter((id) => !settings.specialRoles.includes(id));
    act({ type: 'settings', ...settings }).then((ok) => {
      if (ok && removed.length) toast(`已按人数调整角色：移除${removed.map((id) => ROLES.find((role) => role.id === id).name).join('、')}`);
    });
  }
  const preset = event.target.closest('[data-preset]');
  if (preset && !preset.disabled) {
    const playerCount = preset.dataset.preset === 'advanced' ? Math.max(7, state().settings.playerCount) : state().settings.playerCount;
    act({ type: 'settings', playerCount, specialRoles: PRESETS[preset.dataset.preset] });
  }
  const special = event.target.closest('[data-special]');
  if (special && !special.disabled) {
    const id = special.dataset.special;
    const roles = state().settings.specialRoles;
    act({ type: 'settings', playerCount: state().settings.playerCount, specialRoles: roles.includes(id) ? roles.filter((role) => role !== id) : [...roles, id] });
  }
  const role = event.target.closest('[data-role]');
  if (role) showRole(ROLES.find((entry) => entry.id === role.dataset.role));
  const avatar = event.target.closest('[data-avatar]');
  if (avatar) {
    modalAvatar = Number(avatar.dataset.avatar);
    $('identity-avatar').textContent = AVATARS[modalAvatar];
    $('modal-content').querySelectorAll('[data-avatar]').forEach((button) => button.setAttribute('aria-pressed', String(Number(button.dataset.avatar) === modalAvatar)));
  }
});

$('chat-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('chat-input');
  const text = input.value.trim();
  if (!text || !canAct()) return;
  if (await act({ type: 'chat', text })) { input.value = ''; input.focus(); }
});
$('create-button').addEventListener('click', () => identityForm('create'));
$('join-button').addEventListener('click', () => identityForm('join'));
$('profile-button').addEventListener('click', () => identityForm('profile'));
$('egg-sound-button').addEventListener('click', () => { eggEffects.toggleSound(); render(); });
$('reconnect-button').addEventListener('click', async () => {
  if (busy || restoring || client.connecting) return;
  busy = true; render();
  try {
    if (await client.reconnect()) toast(connected ? '已重新连接，可以继续游戏' : '本局已恢复，等待网络连接后继续');
  }
  finally { busy = false; render(); }
});
$('stand-button').addEventListener('click', () => act({ type: 'stand' }));
$('add-bot-button').addEventListener('click', () => {
  const seat = state().seats.findIndex((entry, index) => index < state().settings.playerCount && !entry.playerId);
  if (seat !== -1) act({ type: 'bot-add', seat });
});
$('fill-bots-button').addEventListener('click', () => act({ type: 'bot-fill' }));
$('clear-bots-button').addEventListener('click', () => act({ type: 'bot-clear' }));
$('ready-button').addEventListener('click', () => {
  const seat = ownSeat();
  if (seat !== -1) act({ type: 'ready', ready: !state().seats[seat].ready });
});
function restartGame() {
  if (!canAct() || !isHost()) return;
  confirm('重新开始游戏？', '所有玩家将重新抽取身份，本局的任务与投票记录会清空。房间、座位、机器人和角色配置保留。', '重新发牌并开始', () => act({ type: 'restart' }));
}
$('restart-match-button').addEventListener('click', restartGame);
$('reset-match-button').addEventListener('click', () => startOrReset());
$('latest-result-button').addEventListener('click', () => resultOverlay.showLatest());
function startOrReset() {
  if (state().phase === 'waiting') act({ type: 'start' });
  else confirm('返回准备大厅？', '本局身份与对局历史会清空，保留座位、昵称和聊天，大家需要重新准备。', '结束本局并返回', () => act({ type: 'reset' }));
}
$('start-button').addEventListener('click', startOrReset);
$('bot-start-button').addEventListener('click', startOrReset);

$('invite-button').addEventListener('click', async () => {
  if (!snapshot) return;
  const url = `${location.origin}${location.pathname}${location.search}${roomInviteHash(snapshot.code)}`;
  try { await navigator.clipboard.writeText(url); toast('阿瓦隆邀请已复制，发给朋友即可加入'); }
  catch {
    openModal(`<p class="modal-eyebrow">INVITE YOUR FELLOWS</p><h2 class="modal-title" id="modal-title">圆桌，等朋友来坐</h2><p class="modal-copy">复制邀请链接发给朋友，打开后即可加入阿瓦隆房间。${isHost() ? '请保持你的房间页面打开。' : ''}</p><p class="room-code-display">${roomLabel(snapshot.code)}</p><label class="form-label" for="invite-input">完整邀请链接</label><input class="text-input entry-room-input" id="invite-input" readonly value="${escape(url)}"><p class="form-tip">上方六位房间号用于辨认；加入时请使用完整邀请链接或房间码。</p><div class="modal-actions"><button class="primary-button" data-close>知道了</button></div>`);
    $('invite-input').select();
  }
});

async function leaveRoom(destination) {
  if (busy || restoring) return;
  const perform = async () => {
    busy = true; render();
    try { await client.leave(); if (destination) location.assign(destination); }
    catch (error) { toast(error.message); }
    finally { busy = false; render(); }
  };
  if (isHost()) confirm('结束这张圆桌？', '你是房主，退出会结束房间，其他朋友也会离开。再次开桌时可以重新配置。', destination ? '结束并返回大厅' : '结束房间', perform);
  else await perform();
}
$('leave-button').addEventListener('click', () => leaveRoom());
$('hall-link').addEventListener('click', (event) => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  if (busy || restoring) { event.preventDefault(); return; }
  if (snapshot) { event.preventDefault(); leaveRoom($('hall-link').href); }
});

function showRole(role) {
  openModal(`${art(role, 'role-detail-art')}<p class="modal-eyebrow">${role.enName}</p><h2 class="modal-title" id="modal-title">${role.name}</h2><span class="role-detail-camp ${role.camp}">${role.camp === 'good' ? '亚瑟阵营 · 正义' : '莫德雷德阵营 · 邪恶'}</span><p class="modal-copy">${role.description}</p><p class="role-explainer">这里展示的是本局的角色配置与规则介绍。每位玩家的具体身份不会在准备大厅公开。</p><div class="modal-actions"><button class="primary-button" data-close>回到圆桌</button></div>`);
}
$('rules-button').addEventListener('click', () => {
  openModal(`<p class="modal-eyebrow">SECRETS OF THE ROUND TABLE</p><h2 class="modal-title" id="modal-title">圆桌上的冒险</h2><p class="modal-copy">5–10 人。队长先提初步队伍，全员表达意见后，队长决定最终队伍；正式表决严格过半赞成才出发。发车失败则换下一位队长，连续五次发车失败，邪恶获胜。</p><p class="role-explainer">任务中好人只能出成功，坏人可以出成功或失败。一张失败牌即可破坏任务；7–10 人局的第四次任务需要两张失败牌。三次任务失败则邪恶获胜；三次成功后，刺客还有一次寻找梅林的机会。任务牌始终匿名，组队表决在全员提交后公开。<br><br>本房间加入了「初步队伍 → 意见 → 最终队伍」环节。房主可在准备区添加机器人或一键补满，机器人自动准备与操作。它们使用简单投票策略：好人避开已知坏人，坏人倾向让己方上车；第五次表决时好人避免否决直接判负。任务中好人成功、坏人失败。坏人互认只显示阵营，不显示同伴具体角色，奥伯伦与其他坏人互不相认。只坐一人时也可直接单人测试。语音讨论可使用微信。</p><div class="role-rules-list">${ROLES.map((role) => `<div class="role-rules-item">${art(role)}<div><strong>${role.name} · ${role.camp === 'good' ? '正义' : '邪恶'}</strong><p>${role.description}</p></div></div>`).join('')}</div><div class="modal-actions"><button class="primary-button" data-close>知道了，回圆桌</button></div>`);
});
$('modal-close').addEventListener('click', () => { if (!busy) $('modal').close(); });
$('modal').addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
$('modal').addEventListener('click', async (event) => {
  if (busy) return;
  if (event.target === $('modal')) {
    const rect = $('modal').getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) $('modal').close();
  }
  if (event.target.closest('[data-close]')) $('modal').close();
  if (event.target.closest('[data-confirm-identity]')) {
    const button = event.target.closest('[data-confirm-identity]');
    button.disabled = true;
    if (await act({ type: 'confirm-identity' })) $('modal').close();
    else if (button.isConnected) button.disabled = !canAct();
  }
});
// A second invite to this same page may only change the hash, without loading
// the module again. Re-enter startup so the saved-room switch is confirmed.
window.addEventListener('hashchange', () => location.reload());

render();
const invitationUrl = location.href;
const params = new URLSearchParams(location.hash.slice(1));
const invitation = params.has('room') ? parseRoomInvitation(location.href) : null;
const savedSession = client.savedSession();
const switchingRooms = invitation?.code && savedSession && savedSession.code !== invitation.code;
if (!invitation || invitation.code) await client.resume();
restoring = false; render();
if (switchingRooms && snapshot) {
  confirm('加入另一张圆桌？', `你仍在房间 ${roomLabel(snapshot.code)}。${isHost() ? '切换会结束你主持的旧房间。' : '切换会退出旧房间。'}确认后填写昵称，加入邀请中的新房间。`, '切换到新房间', async () => {
    busy = true; render();
    try {
      await client.leave();
      busy = false; render();
      identityForm('join', invitationUrl);
    } catch (error) { toast(error.message); }
    finally { busy = false; render(); }
  });
} else if (!snapshot && invitation?.code && (!savedSession || savedSession.code !== invitation.code)) identityForm('join', invitationUrl);
else if (invitation?.error) toast(invitation.error);
