import { MATCH_ACTIONS, createMatch, applyMatchAction, validateMatch, validatePublicMatch } from './game.mjs';

export const AVATARS = ['😀', '😎', '🥳', '🤠', '🧐', '🥷', '🧙', '🤖', '👽', '👻', '🐱', '🦊', '🐼', '🐸', '🦁', '🐰'];

export const ROLES = [
  { id: 'merlin', name: '梅林', enName: 'MERLIN', camp: 'good', description: '知晓邪恶阵营，但看不见莫德雷德。隐藏身份，帮助好人完成任务。', special: true, art: 'merlin' },
  { id: 'percival', name: '派西维尔', enName: 'PERCIVAL', camp: 'good', description: '能看见梅林和莫甘娜，却无法分辨谁是真正的梅林。', special: true, art: 'percival' },
  { id: 'servant', name: '亚瑟的忠臣', enName: 'LOYAL SERVANT', camp: 'good', description: '忠于亚瑟，依靠讨论和判断寻找可信赖的同伴。', special: false, art: 'servant' },
  { id: 'morgana', name: '莫甘娜', enName: 'MORGANA', camp: 'evil', description: '在派西维尔眼中与梅林相同，制造混淆，掩护邪恶阵营。', special: true, art: 'morgana' },
  { id: 'assassin', name: '刺客', enName: 'ASSASSIN', camp: 'evil', description: '好人完成三次任务后，尝试刺杀梅林，逆转胜负。', special: true, art: 'assassin' },
  { id: 'mordred', name: '莫德雷德', enName: 'MORDRED', camp: 'evil', description: '身份不被梅林知晓，与其他邪恶同伴互相认识。', special: true, art: 'mordred' },
  { id: 'oberon', name: '奥伯伦', enName: 'OBERON', camp: 'evil', description: '不认识其他邪恶同伴，其他邪恶同伴也不知道他的身份。', special: true, art: 'oberon' },
  { id: 'minion', name: '莫德雷德的爪牙', enName: 'MINION', camp: 'evil', description: '与邪恶同伴配合，潜入任务队伍，让任务失败。', special: false, art: 'minion' },
];

export const TEAM_COUNTS = { 5: [3, 2], 6: [4, 2], 7: [4, 3], 8: [5, 3], 9: [6, 3], 10: [6, 4] };
export const DEFAULT_SETTINGS = { playerCount: 5, specialRoles: ['merlin', 'assassin'] };
const LOBBY_KEYS = ['version', 'hostId', 'revision', 'phase', 'settings', 'members', 'bots', 'seats', 'chat', 'startedAt', 'solo', 'match'];
const BOT_ACTIONS = ['bot-add', 'bot-remove', 'bot-fill', 'bot-clear'];
const MAX_MEMBERS = 20;
const MAX_CHAT = 80;
const copy = (value) => structuredClone(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 100;
const validName = (name) => typeof name === 'string' && name.length > 0 && name.length <= 16 && name === name.trim() && !/[\u0000-\u001f\u007f]/.test(name);
const validAvatar = (avatar) => Number.isInteger(avatar) && avatar >= 0 && avatar < AVATARS.length;
const member = (state, id) => state.members.find((entry) => entry.id === id);
const seatOf = (state, id) => state.seats.findIndex((seat) => seat.playerId === id);
const botsOf = (state) => state.bots === undefined ? [] : state.bots;
const isBot = (state, id) => botsOf(state).some((bot) => bot.id === id);

function cleanProfile(profile) {
  const name = typeof profile?.name === 'string' ? profile.name.trim() : '';
  if (!validName(name)) throw new Error('请输入 1–16 个字的昵称');
  if (!validAvatar(profile.avatar)) throw new Error('请选择一个表情头像');
  return { name, avatar: profile.avatar };
}

function validSettings(settings) {
  if (!settings || Object.keys(settings).some((key) => !['playerCount', 'specialRoles'].includes(key)) || !own(TEAM_COUNTS, settings.playerCount) || !Number.isInteger(settings.playerCount) || !Array.isArray(settings.specialRoles)) return false;
  if (settings.specialRoles.length > 6 || new Set(settings.specialRoles).size !== settings.specialRoles.length) return false;
  const roles = settings.specialRoles.map((id) => ROLES.find((role) => role.id === id && role.special));
  if (roles.some((role) => !role)) return false;
  const [good, evil] = TEAM_COUNTS[settings.playerCount];
  return roles.filter((role) => role.camp === 'good').length <= good && roles.filter((role) => role.camp === 'evil').length <= evil;
}

export function settingsForPlayerCount(settings, playerCount) {
  if (!validSettings(settings)) throw new Error('角色配置不合法，请检查人数与阵营配额');
  if (!Number.isInteger(playerCount) || !own(TEAM_COUNTS, playerCount)) throw new Error('请选择 5–10 人局人数');
  const priority = ['merlin', 'percival', 'assassin', 'morgana', 'mordred', 'oberon'];
  const kept = new Set();
  for (const [index, camp] of ['good', 'evil'].entries()) {
    const available = ROLES.filter((role) => role.camp === camp && settings.specialRoles.includes(role.id));
    available.sort((left, right) => priority.indexOf(left.id) - priority.indexOf(right.id));
    for (const role of available.slice(0, TEAM_COUNTS[playerCount][index])) kept.add(role.id);
  }
  return { playerCount, specialRoles: settings.specialRoles.filter((id) => kept.has(id)) };
}

export function roleSummary(settings) {
  if (!validSettings(settings)) throw new Error('角色配置不合法，请检查人数与阵营配额');
  const [good, evil] = TEAM_COUNTS[settings.playerCount];
  const selected = ROLES.filter((role) => settings.specialRoles.includes(role.id));
  const counts = { good: good - selected.filter((role) => role.camp === 'good').length, evil: evil - selected.filter((role) => role.camp === 'evil').length };
  const roles = ROLES.map((role) => ({ ...role, count: role.special ? Number(settings.specialRoles.includes(role.id)) : counts[role.camp] })).filter((role) => role.count > 0);
  return { good, evil, roles, total: settings.playerCount };
}

function addMessage(state, actorId, text, kind = 'system') {
  const actor = member(state, actorId);
  state.chat.push({ id: `m${state.revision}`, kind, playerId: actorId, name: actor?.name || '系统', text });
  state.chat = state.chat.slice(-MAX_CHAT);
}

export function createLobby(hostId, profile) {
  if (!validId(hostId)) throw new Error('房主身份无效');
  const host = { id: hostId, ...cleanProfile(profile) };
  const state = {
    version: 1, hostId, revision: 0, phase: 'waiting', settings: copy(DEFAULT_SETTINGS), members: [host], bots: [],
    seats: Array.from({ length: 10 }, (_, index) => ({ playerId: index === 0 ? hostId : null, ready: false })),
    chat: [], startedAt: null, solo: false, match: null,
  };
  addMessage(state, hostId, `${host.name} 创建了房间，等待伙伴入座。`);
  return state;
}

function validateBaseLobby(state) {
  try {
    if (!state || Object.keys(state).some((key) => !LOBBY_KEYS.includes(key)) || state.version !== 1 || !validId(state.hostId) || !Number.isSafeInteger(state.revision) || state.revision < 0 || !['waiting', 'started'].includes(state.phase) || !validSettings(state.settings)) return false;
    if (!Array.isArray(state.members) || !state.members.length || state.members.length > MAX_MEMBERS) return false;
    const ids = new Set();
    for (const profile of state.members) {
      if (!profile || Object.keys(profile).sort().join() !== 'avatar,id,name' || !validId(profile.id) || ids.has(profile.id) || !validName(profile.name) || !validAvatar(profile.avatar)) return false;
      ids.add(profile.id);
    }
    if (!ids.has(state.hostId)) return false;
    if (!Array.isArray(botsOf(state)) || botsOf(state).length > 9) return false;
    for (const bot of botsOf(state)) {
      if (!bot || Object.keys(bot).sort().join() !== 'avatar,id,name' || !validId(bot.id) || !bot.id.startsWith('avalon-robot-') || ids.has(bot.id) || !validName(bot.name) || !validAvatar(bot.avatar)) return false;
      ids.add(bot.id);
    }
    if (!Array.isArray(state.seats) || state.seats.length !== 10) return false;
    const seated = new Set();
    for (let index = 0; index < state.seats.length; index++) {
      const seat = state.seats[index];
      if (!seat || Object.keys(seat).sort().join() !== 'playerId,ready' || typeof seat.ready !== 'boolean' || seat.playerId !== null && (!ids.has(seat.playerId) || seated.has(seat.playerId))) return false;
      if (seat.playerId === null && seat.ready || index >= state.settings.playerCount && seat.playerId !== null) return false;
      if (isBot(state, seat.playerId) && !seat.ready) return false;
      if (seat.playerId !== null) seated.add(seat.playerId);
    }
    if (botsOf(state).some((bot) => !seated.has(bot.id))) return false;
    if (!Array.isArray(state.chat) || state.chat.length > MAX_CHAT) return false;
    const messageIds = new Set();
    for (const message of state.chat) {
      if (!message || Object.keys(message).sort().join() !== 'id,kind,name,playerId,text' || !['system', 'chat'].includes(message.kind) || typeof message.id !== 'string' || message.id.length > 32 || messageIds.has(message.id)) return false;
      if (message.playerId !== null && !validId(message.playerId) || !validName(message.name) || typeof message.text !== 'string' || !message.text.length || message.text.length > 240) return false;
      messageIds.add(message.id);
    }
    if (typeof state.solo !== 'boolean' || state.phase === 'waiting' && (state.startedAt !== null || state.solo) || state.phase === 'started' && (!Number.isSafeInteger(state.startedAt) || state.startedAt <= 0)) return false;
    return true;
  } catch { return false; }
}

function validParticipants(state) {
  return state.match.players.every((player) => {
    if (player.bot) {
      const configured = botsOf(state).find((bot) => bot.id === player.id);
      return configured ? state.seats[player.seat].playerId === player.id && configured.name === player.name && configured.avatar === player.avatar : state.solo && !botsOf(state).length && state.seats[player.seat].playerId === null && !member(state, player.id);
    }
    return !isBot(state, player.id) && (state.match.stage === 'finished' || state.seats[player.seat].playerId === player.id && !!member(state, player.id));
  }) && botsOf(state).every((bot) => state.match.players.some((player) => player.id === bot.id && player.bot));
}

export function validateLobby(state) {
  if (!validateBaseLobby(state)) return false;
  if (state.phase === 'waiting') return state.match === null || state.match === undefined;
  if (!validateMatch(state.match) || state.match.players.length !== state.settings.playerCount) return false;
  const deck = roleSummary(state.settings).roles.flatMap((entry) => Array(entry.count).fill(entry.id)).sort();
  if (JSON.stringify(Object.values(state.match.roles).sort()) !== JSON.stringify(deck)) return false;
  return validParticipants(state);
}

export function validatePublicLobby(state) {
  if (!validateBaseLobby(state)) return false;
  if (state.phase === 'waiting') return state.match === null || state.match === undefined;
  return validatePublicMatch(state.match) && state.match.players.length === state.settings.playerCount && validParticipants(state);
}

export function startEligibility(state, onlineIds = state.members.map((profile) => profile.id)) {
  if (state.phase !== 'waiting') return { canStart: false, reason: '游戏已开始', solo: false };
  const online = new Set(onlineIds);
  const seated = state.seats.filter((seat) => seat.playerId !== null);
  const humans = seated.filter((seat) => !isBot(state, seat.playerId));
  if (!humans.length) return { canStart: false, reason: '请至少让一位真人玩家入座', solo: false };
  const solo = humans.length === 1 && humans[0].playerId === state.hostId;
  if (botsOf(state).length && seated.length !== state.settings.playerCount) return { canStart: false, reason: `等待玩家入座或补齐机器人（${seated.length}/${state.settings.playerCount}）`, solo: false };
  if (solo) return { canStart: online.has(state.hostId), reason: online.has(state.hostId) ? (botsOf(state).length ? '机器人已补齐，房间满员，可以开始游戏' : '仅你一人入座，可直接开始单人测试') : '等待房主连接', solo: true };
  if (seated.length !== state.settings.playerCount) return { canStart: false, reason: `等待玩家入座（${seated.length}/${state.settings.playerCount}）`, solo: false };
  if (humans.some((seat) => !online.has(seat.playerId))) return { canStart: false, reason: '等待离线玩家重新连接或起身', solo: false };
  const ready = seated.filter((seat) => seat.ready).length;
  if (ready !== seated.length) return { canStart: false, reason: `等待所有玩家准备（${ready}/${seated.length}）`, solo: false };
  return { canStart: true, reason: '所有玩家已准备，可以开始游戏', solo: false };
}

export function restartEligibility(state, onlineIds = state.members.map((profile) => profile.id)) {
  if (state.phase !== 'started' || !state.match) return { canRestart: false, reason: '游戏尚未开始' };
  const humans = state.match.players.filter((player) => !player.bot);
  if (humans.some((player) => !member(state, player.id) || state.seats[player.seat].playerId !== player.id)) return { canRestart: false, reason: '有玩家已离开本局，请返回准备大厅重新配置' };
  const online = new Set(onlineIds);
  if (humans.some((player) => !online.has(player.id))) return { canRestart: false, reason: '等待本局离线玩家重新连接后再重新开始' };
  return { canRestart: true, reason: '保留房间与座位，重新发放身份' };
}

export function applyLobbyAction(state, actorId, action, onlineIds) {
  if (!validateLobby(state)) throw new Error('房间状态无效');
  if (!validId(actorId) || !action || typeof action.type !== 'string') throw new Error('操作无效');
  const next = copy(state);
  next.bots ??= [];
  next.revision++;
  const actor = member(next, actorId);
  if (action.type !== 'join' && !actor) throw new Error('请先加入房间');
  if (['settings', 'start', 'restart', 'reset', ...BOT_ACTIONS].includes(action.type) && actorId !== next.hostId) throw new Error('只有房主可以进行此操作');
  if (['sit', 'stand', 'ready', 'settings', ...BOT_ACTIONS].includes(action.type) && next.phase !== 'waiting') throw new Error('游戏已开始，座位和设置已锁定');

  if (MATCH_ACTIONS.includes(action.type)) {
    if (next.phase !== 'started') throw new Error('游戏尚未开始');
    next.match = applyMatchAction(next.match, actorId, action);
    if (!validateLobby(next)) throw new Error('操作后的房间状态无效');
    return next;
  }

  switch (action.type) {
    case 'join': {
      if (isBot(next, actorId)) throw new Error('机器人身份不能用来加入房间');
      const profile = cleanProfile(action.profile);
      if (actor) {
        Object.assign(actor, profile);
        const participant = next.match?.players.find((player) => player.id === actorId);
        if (participant) Object.assign(participant, profile);
        break;
      }
      if (next.members.length >= MAX_MEMBERS) throw new Error('房间人数已满，最多 20 人');
      next.members.push({ id: actorId, ...profile });
      addMessage(next, actorId, `${profile.name} 来到了房间。`);
      break;
    }
    case 'profile': {
      const profile = cleanProfile(action.profile);
      Object.assign(actor, profile);
      const participant = next.match?.players.find((player) => player.id === actorId);
      if (participant) Object.assign(participant, profile);
      break;
    }
    case 'sit': {
      if (!Number.isInteger(action.seat) || action.seat < 0 || action.seat >= next.settings.playerCount) throw new Error('这个座位暂未开放');
      const target = next.seats[action.seat];
      if (target.playerId !== null && target.playerId !== actorId) throw new Error('这个座位已经有人了');
      const previous = seatOf(next, actorId);
      if (previous === action.seat) break;
      if (previous !== -1) next.seats[previous] = { playerId: null, ready: false };
      next.seats[action.seat] = { playerId: actorId, ready: false };
      addMessage(next, actorId, `${actor.name} 入座 ${action.seat + 1} 号位。`);
      break;
    }
    case 'stand': {
      const index = seatOf(next, actorId);
      if (index === -1) throw new Error('你已经在旁观区了');
      next.seats[index] = { playerId: null, ready: false };
      addMessage(next, actorId, `${actor.name} 起身旁观。`);
      break;
    }
    case 'ready': {
      const index = seatOf(next, actorId);
      if (index === -1) throw new Error('请先入座再准备');
      if (typeof action.ready !== 'boolean') throw new Error('准备状态无效');
      next.seats[index].ready = action.ready;
      addMessage(next, actorId, `${actor.name} ${action.ready ? '已准备' : '取消了准备'}。`);
      break;
    }
    case 'chat': {
      const text = typeof action.text === 'string' ? action.text.trim() : '';
      if (!text || text.length > 200 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw new Error('消息需为 1–200 个字');
      addMessage(next, actorId, text, 'chat');
      break;
    }
    case 'settings': {
      const settings = { playerCount: action.playerCount, specialRoles: action.specialRoles };
      if (!validSettings(settings)) throw new Error('角色配置超出阵营配额，请减少特殊角色');
      if (next.seats.some((seat, index) => index >= settings.playerCount && seat.playerId !== null && !isBot(next, seat.playerId))) throw new Error('请先让超出人数的座位玩家起身');
      if (next.settings.playerCount === settings.playerCount && next.settings.specialRoles.length === settings.specialRoles.length && next.settings.specialRoles.every((id) => settings.specialRoles.includes(id))) break;
      next.settings = copy(settings);
      const removed = next.seats.slice(settings.playerCount).map((seat) => seat.playerId);
      next.bots = next.bots.filter((bot) => !removed.includes(bot.id));
      next.seats.forEach((seat, index) => {
        if (index >= settings.playerCount) { seat.playerId = null; seat.ready = false; }
        else seat.ready = isBot(next, seat.playerId);
      });
      const names = ROLES.filter((role) => settings.specialRoles.includes(role.id)).map((role) => role.name);
      const text = `房主更新了 ${settings.playerCount} 人局配置：${names.join('、') || '无特殊角色'}。请重新准备。`;
      const latest = next.chat.at(-1);
      if (latest?.kind === 'system' && latest.playerId === actorId && latest.text.startsWith('房主更新了 ')) latest.text = text;
      else addMessage(next, actorId, text);
      break;
    }
    case 'bot-add':
    case 'bot-fill': {
      if (!next.seats.some((seat) => seat.playerId !== null && !isBot(next, seat.playerId))) throw new Error('请至少让一位真人玩家入座，再添加机器人');
      const slots = action.type === 'bot-fill' ? next.seats.map((seat, index) => index < next.settings.playerCount && seat.playerId === null ? index : -1).filter((index) => index !== -1) : [action.seat];
      for (const index of slots) {
        if (!Number.isInteger(index) || index < 0 || index >= next.settings.playerCount) throw new Error('这个座位暂未开放');
        if (next.seats[index].playerId !== null) throw new Error('这个座位已经有人了');
        let id = `avalon-robot-${index + 1}-${next.revision}`;
        while (member(next, id) || isBot(next, id)) id += '-bot';
        next.bots.push({ id, name: `机器人 ${index + 1}`, avatar: 7 });
        next.seats[index] = { playerId: id, ready: true };
      }
      if (slots.length) addMessage(next, actorId, `房主添加了 ${slots.length} 位机器人，自动准备并参与游戏。`);
      break;
    }
    case 'bot-remove':
    case 'bot-clear': {
      if (action.type === 'bot-remove' && (!Number.isInteger(action.seat) || action.seat < 0 || action.seat >= next.settings.playerCount || !isBot(next, next.seats[action.seat].playerId))) throw new Error('请选择机器人所在的座位');
      const removed = action.type === 'bot-clear' ? next.bots.map((bot) => bot.id) : [next.seats[action.seat].playerId];
      next.bots = next.bots.filter((bot) => !removed.includes(bot.id));
      next.seats.forEach((seat, index) => { if (removed.includes(seat.playerId)) next.seats[index] = { playerId: null, ready: false }; });
      if (removed.length) addMessage(next, actorId, `房主移除了 ${removed.length} 位机器人。`);
      break;
    }
    case 'start': {
      const result = startEligibility(next, onlineIds);
      if (!result.canStart) throw new Error(result.reason);
      next.phase = 'started'; next.solo = result.solo; next.startedAt = Date.now();
      next.match = createMatch(next);
      addMessage(next, actorId, result.solo ? '房主开启了单人测试。' : '所有玩家已准备，房主开启了冒险。');
      break;
    }
    case 'restart': {
      const result = restartEligibility(next, onlineIds);
      if (!result.canRestart) throw new Error(result.reason);
      next.startedAt = Math.max(Date.now(), next.startedAt + 1);
      next.match = createMatch(next);
      addMessage(next, actorId, '房主重新开始了游戏，身份已重新发放，请确认新身份。');
      break;
    }
    case 'reset': {
      if (next.phase !== 'started') throw new Error('房间正在等待玩家准备');
      next.phase = 'waiting'; next.solo = false; next.startedAt = null; next.match = null;
      next.seats.forEach((seat) => { seat.ready = isBot(next, seat.playerId); });
      addMessage(next, actorId, '房主返回了准备大厅，请重新准备。');
      break;
    }
    case 'leave': {
      if (actorId === next.hostId) throw new Error('房主请结束房间');
      if (next.phase === 'started' && next.match.stage !== 'finished' && next.match.players.some((player) => player.id === actorId)) {
        addMessage(next, actorId, `${actor.name} 暂时离开，座位与本局身份已保留。`);
        break;
      }
      const index = seatOf(next, actorId);
      if (index !== -1) next.seats[index] = { playerId: null, ready: false };
      addMessage(next, actorId, `${actor.name} 离开了房间。`);
      next.members = next.members.filter((profile) => profile.id !== actorId);
      break;
    }
    default: throw new Error('暂不支持这个操作');
  }
  if (!validateLobby(next)) throw new Error('操作后的房间状态无效');
  return next;
}
