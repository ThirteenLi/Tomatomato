import test from 'node:test';
import assert from 'node:assert/strict';
import { AVATARS, ROLES, TEAM_COUNTS, createLobby, validateLobby, applyLobbyAction, roleSummary, startEligibility, restartEligibility, settingsForPlayerCount } from '../public/games/avalon/lobby.mjs';

const profile = (name = '梅林同学', avatar = 0) => ({ name, avatar });
const initial = () => createLobby('host', profile());
const action = (state, actor, type, extra = {}, onlineIds) => applyLobbyAction(state, actor, { type, ...extra }, onlineIds);
const join = (state, id, name = id) => action(state, id, 'join', { profile: profile(name, 1) });

function fullRoom() {
  let state = initial();
  for (let seat = 1; seat < 5; seat++) {
    const id = `player${seat}`;
    state = join(state, id);
    state = action(state, id, 'sit', { seat });
  }
  return state;
}

test('阿瓦隆准备大厅创建后房主入座，16 个头像和 5–10 人阵营人数正确', () => {
  const state = initial();
  assert.equal(validateLobby(state), true);
  assert.equal(state.phase, 'waiting');
  assert.equal(state.seats[0].playerId, 'host');
  assert.equal(state.seats.filter((seat) => seat.playerId).length, 1);
  assert.equal(AVATARS.length, 16);
  assert.equal(new Set(AVATARS).size, 16);
  for (const [count, teams] of Object.entries(TEAM_COUNTS)) {
    const summary = roleSummary({ playerCount: Number(count), specialRoles: ['merlin', 'assassin'] });
    assert.deepEqual([summary.good, summary.evil], teams);
    assert.equal(summary.roles.reduce((sum, role) => sum + role.count, 0), Number(count));
    assert.equal(summary.roles.find((role) => role.id === 'merlin').count, 1);
  }
  assert.equal(ROLES.length, 8);
});

test('入座、换座、起身旁观只影响自己，竞争同一座位时后到请求会被拒绝', () => {
  const before = initial();
  let state = join(before, 'one');
  state = join(state, 'two');
  assert.equal(state.seats.some((seat) => seat.playerId === 'one'), false);
  state = action(state, 'one', 'sit', { seat: 1, playerId: 'host' });
  assert.equal(state.seats[1].playerId, 'one');
  assert.throws(() => action(state, 'two', 'sit', { seat: 1 }), /已经有人/);
  assert.throws(() => action(state, 'two', 'sit', { seat: 8 }), /暂未开放/);
  state = action(state, 'one', 'ready', { ready: true });
  state = action(state, 'one', 'sit', { seat: 2 });
  assert.deepEqual(state.seats[1], { playerId: null, ready: false });
  assert.deepEqual(state.seats[2], { playerId: 'one', ready: false });
  state = action(state, 'one', 'stand');
  assert.equal(state.seats.some((seat) => seat.playerId === 'one'), false);
  assert.throws(() => action(state, 'one', 'ready', { ready: true }), /先入座/);
  assert.equal(before.members.length, 1);
  assert.equal(before.revision, 0);
});

test('只有房主可配置角色，角色占据对应阵营配额，配置变化使全员重新准备', () => {
  let state = fullRoom();
  for (const player of state.members) state = action(state, player.id, 'ready', { ready: true });
  assert.throws(() => action(state, 'player1', 'settings', { playerCount: 6, specialRoles: [] }), /只有房主/);
  assert.throws(() => action(state, 'host', 'settings', { playerCount: 5, specialRoles: ['assassin', 'morgana', 'mordred'] }), /阵营配额/);
  state = action(state, 'host', 'settings', { playerCount: 6, specialRoles: ['merlin', 'percival', 'assassin', 'morgana'] });
  assert.equal(state.seats.every((seat) => !seat.ready), true);
  const roles = roleSummary(state.settings);
  assert.equal(roles.roles.find((role) => role.id === 'servant').count, 2);
  assert.equal(roles.roles.some((role) => role.id === 'minion'), false);
  state = action(state, 'player1', 'sit', { seat: 5 });
  assert.throws(() => action(state, 'host', 'settings', { playerCount: 5, specialRoles: ['merlin', 'assassin'] }), /先让.*起身/);
  assert.throws(() => roleSummary({ playerCount: 5, specialRoles: ['merlin', 'merlin'] }), /配置不合法/);
  assert.throws(() => roleSummary({ playerCount: 4, specialRoles: [] }), /配置不合法/);
});

test('降低人数自动裁剪超额特职，优先保留梅林、刺客与派西维尔莫甘娜组合', () => {
  const settings = { playerCount: 10, specialRoles: ['merlin', 'percival', 'morgana', 'assassin', 'mordred', 'oberon'] };
  const seven = settingsForPlayerCount(settings, 7);
  assert.deepEqual(seven, { playerCount: 7, specialRoles: ['merlin', 'percival', 'morgana', 'assassin', 'mordred'] });
  const five = settingsForPlayerCount(seven, 5);
  assert.deepEqual(five, { playerCount: 5, specialRoles: ['merlin', 'percival', 'morgana', 'assassin'] });
  assert.equal(roleSummary(five).total, 5);
  assert.deepEqual(settings.specialRoles, ['merlin', 'percival', 'morgana', 'assassin', 'mordred', 'oberon']);
  assert.deepEqual(settingsForPlayerCount(five, 10), { ...five, playerCount: 10 });
  assert.throws(() => settingsForPlayerCount(settings, 4), /人数/);
  assert.throws(() => settingsForPlayerCount({ playerCount: 5, specialRoles: ['assassin', 'morgana', 'mordred'] }, 6), /配置/);
});

test('连续配置通知合并为最新人数和角色，玩家聊天或其他系统消息将通知分开', () => {
  let state = action(initial(), 'host', 'settings', { playerCount: 7, specialRoles: ['merlin', 'assassin', 'mordred'] });
  const noticeId = state.chat.at(-1).id;
  state = action(state, 'host', 'settings', { playerCount: 6, specialRoles: ['merlin', 'percival', 'morgana', 'assassin'] });
  assert.equal(state.chat.length, 2);
  assert.equal(state.chat.at(-1).id, noticeId);
  assert.match(state.chat.at(-1).text, /6 人局/);
  for (const name of ['梅林', '派西维尔', '莫甘娜', '刺客']) assert.ok(state.chat.at(-1).text.includes(name));
  assert.equal(state.chat.at(-1).text.includes('莫德雷德'), false);
  state = action(state, 'host', 'chat', { text: '这局用新角色' });
  state = action(state, 'host', 'settings', { playerCount: 5, specialRoles: ['merlin', 'assassin'] });
  assert.equal(state.chat.length, 4);
  assert.equal(state.chat.at(-2).text, '这局用新角色');
  state = action(state, 'host', 'ready', { ready: true });
  state = action(state, 'host', 'settings', { playerCount: 6, specialRoles: [] });
  assert.equal(state.chat.length, 6);
  assert.match(state.chat.at(-1).text, /无特殊角色/);
  assert.equal(validateLobby(state), true);
});

test('机器人补满后开局提示显示满员而非仅房主一人入座', () => {
  const state = action(initial(), 'host', 'bot-fill');
  const eligibility = startEligibility(state);
  assert.equal(eligibility.canStart, true);
  assert.equal(eligibility.solo, true);
  assert.match(eligibility.reason, /机器人.*满员/);
  assert.equal(eligibility.reason.includes('仅你一人入座'), false);
  assert.equal(startEligibility(state, []).canStart, false);
});

test('正常开局必须满员、全员在线并准备，旁观者无需准备且不能代替房主开始', () => {
  let state = fullRoom();
  state = join(state, 'observer');
  assert.equal(startEligibility(state).canStart, false);
  for (const player of state.members.filter((entry) => entry.id !== 'observer')) state = action(state, player.id, 'ready', { ready: true });
  const online = state.members.map((entry) => entry.id);
  assert.equal(startEligibility(state, online).canStart, true);
  assert.equal(startEligibility(state, online.filter((id) => id !== 'player1')).canStart, false);
  assert.throws(() => action(state, 'player1', 'start', {}, online), /只有房主/);
  assert.throws(() => action(state, 'host', 'start', {}, online.filter((id) => id !== 'player1')), /离线/);
  state = action(state, 'host', 'start', {}, online);
  assert.equal(state.phase, 'started');
  assert.equal(state.solo, false);
  assert.equal(Number.isSafeInteger(state.startedAt), true);
  assert.throws(() => action(state, 'observer', 'sit', { seat: 1 }), /已开始/);
  assert.throws(() => action(state, 'host', 'settings', { playerCount: 6, specialRoles: [] }), /已开始/);
  state = join(state, 'late-observer');
  assert.equal(state.members.some((entry) => entry.id === 'late-observer'), true);
  state = action(state, 'host', 'reset');
  assert.equal(state.phase, 'waiting');
  assert.equal(state.startedAt, null);
  assert.equal(state.seats.every((seat) => !seat.ready), true);
});

test('单人测试允许未准备的房主直接开始；第二名玩家入座后不能绕过正常准备规则', () => {
  let state = initial();
  assert.deepEqual(startEligibility(state), { canStart: true, reason: '仅你一人入座，可直接开始单人测试', solo: true });
  state = action(state, 'host', 'start');
  assert.equal(state.solo, true);
  state = action(state, 'host', 'reset');
  state = join(state, 'guest');
  state = action(state, 'guest', 'sit', { seat: 1 });
  assert.equal(startEligibility(state).canStart, false);
  assert.throws(() => action(state, 'host', 'start'), /等待玩家入座/);
});

test('昵称头像验证、聊天上限与离开清理阻止无效身份和无界数据', () => {
  let state = initial();
  assert.throws(() => join(state, 'bad', '   '), /昵称/);
  assert.throws(() => createLobby('host', profile('正常', 16)), /头像/);
  state = join(state, 'guest');
  state = action(state, 'guest', 'profile', { profile: { name: '小狐狸', avatar: 11, id: 'host' } });
  assert.equal(state.members.find((entry) => entry.id === 'guest').name, '小狐狸');
  assert.equal(state.members.find((entry) => entry.id === 'host').name, '梅林同学');
  state = action(state, 'guest', 'sit', { seat: 1 });
  const content = '<img src=x onerror=alert(1)>';
  state = action(state, 'guest', 'chat', { text: content });
  assert.equal(state.chat.at(-1).text, content);
  assert.equal(state.chat.at(-1).playerId, 'guest');
  assert.throws(() => action(state, 'guest', 'chat', { text: 'x'.repeat(201) }), /1–200/);
  for (let i = 0; i < 90; i++) state = action(state, 'guest', 'chat', { text: `消息 ${i}` });
  assert.equal(state.chat.length, 80);
  assert.equal(validateLobby(state), true);
  state = action(state, 'guest', 'leave');
  assert.equal(state.members.some((entry) => entry.id === 'guest'), false);
  assert.deepEqual(state.seats[1], { playerId: null, ready: false });
  assert.throws(() => action(state, 'guest', 'chat', { text: '离开后不能发消息' }), /先加入/);
  assert.throws(() => action(state, 'host', 'leave'), /结束房间/);
});

test('共享大厅状态拒绝重复身份、重复座位、超额角色和损坏数据', () => {
  const state = initial();
  const variants = [];
  let next = structuredClone(state); next.members.push({ ...next.members[0] }); variants.push(next);
  next = structuredClone(state); next.seats[1].playerId = 'host'; variants.push(next);
  next = structuredClone(state); next.seats[6].playerId = 'missing'; variants.push(next);
  next = structuredClone(state); next.seats[1].ready = true; variants.push(next);
  next = structuredClone(state); next.settings.specialRoles = ['assassin', 'morgana', 'mordred']; variants.push(next);
  next = structuredClone(state); next.members[0].avatar = -1; variants.push(next);
  next = structuredClone(state); next.hostId = 'missing'; variants.push(next);
  next = structuredClone(state); next.chat[0].text = 'x'.repeat(241); variants.push(next);
  next = structuredClone(state); next.phase = 'started'; variants.push(next);
  for (const bad of variants) {
    assert.equal(validateLobby(bad), false);
    assert.throws(() => action(bad, 'host', 'start'), /状态无效/);
  }
});

test('房主可显式添加、补齐和移除机器人；机器人恒准备且不能覆盖真人或被玩家冒充', () => {
  let state = join(initial(), 'guest');
  assert.throws(() => action(state, 'guest', 'bot-add', { seat: 1 }), /只有房主/);
  assert.throws(() => action(state, 'host', 'bot-add', { seat: 0 }), /已经有人/);
  assert.throws(() => action(state, 'host', 'bot-add', { seat: 5 }), /暂未开放/);
  state = action(state, 'host', 'bot-add', { seat: 1 });
  assert.equal(state.bots.length, 1);
  const bot = state.bots[0];
  assert.deepEqual(state.seats[1], { playerId: bot.id, ready: true });
  assert.equal(startEligibility(state, ['host', 'guest']).canStart, false);
  assert.throws(() => action(state, 'guest', 'sit', { seat: 1 }), /已经有人/);
  assert.throws(() => join(state, bot.id), /机器人/);
  assert.throws(() => action(state, bot.id, 'ready', { ready: false }), /先加入/);
  assert.equal(state.members.some((player) => player.id === bot.id), false);
  state = action(state, 'host', 'bot-fill');
  assert.equal(state.bots.length, 4);
  assert.equal(startEligibility(state, ['host', 'guest']).canStart, true);
  state = action(state, 'host', 'bot-remove', { seat: 1 });
  assert.equal(state.bots.length, 3);
  assert.equal(state.seats[1].playerId, null);
  assert.throws(() => action(state, 'host', 'bot-remove', { seat: 0 }), /机器人/);
  state = action(state, 'host', 'bot-clear');
  assert.deepEqual(state.bots, []);
  assert.equal(state.seats.filter((seat) => seat.playerId).length, 1);
  state = action(state, 'host', 'stand');
  assert.throws(() => action(state, 'host', 'bot-fill'), /真人.*入座/);
});

test('混合机器人开局仍要求真人在线准备，人数缩小时自动移除越界机器人，重置后机器人仍准备', () => {
  let state = join(initial(), 'guest');
  state = action(state, 'guest', 'sit', { seat: 1 });
  state = action(state, 'host', 'settings', { playerCount: 7, specialRoles: ['merlin', 'assassin'] });
  state = action(state, 'host', 'bot-fill');
  assert.equal(state.bots.length, 5);
  assert.equal(startEligibility(state, ['host', 'guest']).canStart, false);
  state = action(state, 'host', 'ready', { ready: true });
  state = action(state, 'guest', 'ready', { ready: true });
  assert.equal(startEligibility(state, ['host']).canStart, false);
  assert.equal(startEligibility(state, ['host', 'guest']).canStart, true);
  state = action(state, 'host', 'settings', { playerCount: 5, specialRoles: ['merlin', 'assassin'] });
  assert.equal(state.bots.length, 3);
  assert.equal(state.seats.slice(5).every((seat) => seat.playerId === null), true);
  assert.equal(state.seats.filter((seat) => state.bots.some((bot) => bot.id === seat.playerId)).every((seat) => seat.ready), true);
  state = action(state, 'host', 'ready', { ready: true });
  state = action(state, 'guest', 'ready', { ready: true });
  state = action(state, 'host', 'start', {}, ['host', 'guest']);
  assert.equal(state.solo, false);
  assert.equal(state.match.players.filter((player) => player.bot).length, 3);
  assert.throws(() => action(state, 'host', 'bot-clear'), /已开始/);
  state = action(state, 'host', 'reset');
  assert.equal(state.bots.length, 3);
  assert.equal(state.seats.filter((seat) => state.bots.some((bot) => bot.id === seat.playerId)).every((seat) => seat.ready), true);
  assert.equal(state.seats[0].ready, false);
  assert.equal(state.seats[1].ready, false);
});

test('旧房间缺省机器人列表保持兼容，机器人档案、座位与标记不能被伪造', () => {
  const legacy = initial(); delete legacy.bots;
  assert.equal(validateLobby(legacy), true);
  let state = action(initial(), 'host', 'bot-fill');
  const variants = [];
  let bad = structuredClone(state); bad.bots.push({ ...bad.bots[0] }); variants.push(bad);
  bad = structuredClone(state); bad.bots[0].id = 'host'; variants.push(bad);
  bad = structuredClone(state); bad.bots[0].roleId = 'merlin'; variants.push(bad);
  bad = structuredClone(state); bad.bots = null; variants.push(bad);
  bad = structuredClone(state); bad.seats[1].ready = false; variants.push(bad);
  bad = structuredClone(state); bad.seats[1] = { playerId: null, ready: false }; variants.push(bad);
  for (const invalid of variants) assert.equal(validateLobby(invalid), false);
});

test('房主可保留房间与座位重新发牌；新局清空对局记录并要求所有真人确认新身份', () => {
  let state = fullRoom();
  state = join(state, 'observer');
  for (const player of state.members.filter((entry) => entry.id !== 'observer')) state = action(state, player.id, 'ready', { ready: true });
  state = action(state, 'host', 'start');
  for (const player of state.match.players) state = action(state, player.id, 'confirm-identity');
  const leader = state.match.leaderId;
  const team = state.match.players.slice(0, state.match.teamSize).map((player) => player.id);
  state = action(state, leader, 'propose', { team });
  for (const player of state.match.players) state = action(state, player.id, 'opinion', { approve: false });
  state = action(state, leader, 'finalize-team', { team });
  for (const player of state.match.players) state = action(state, player.id, 'approve', { approve: true });
  for (const id of state.match.requiredIds) state = action(state, id, 'quest', { vote: 'success' });
  assert.equal(state.match.results.length, 1);
  assert.ok(state.match.history.length > 0);
  const previous = structuredClone(state);
  state.startedAt = Date.now() + 1000;
  const priorStartedAt = state.startedAt;
  state = action(state, 'host', 'restart');
  assert.equal(validateLobby(state), true);
  assert.ok(state.startedAt > priorStartedAt);
  assert.equal(state.phase, 'started');
  assert.equal(state.match.stage, 'identity');
  assert.equal(state.match.mission, 0);
  assert.equal(state.match.attempt, 1);
  assert.deepEqual(state.match.results, []);
  assert.deepEqual(state.match.history, []);
  assert.deepEqual(state.match.doneIds, []);
  assert.deepEqual(state.match.requiredIds.sort(), previous.match.players.map((player) => player.id).sort());
  assert.deepEqual(state.match.players, previous.match.players);
  assert.deepEqual(state.settings, previous.settings);
  assert.deepEqual(state.seats, previous.seats);
  assert.deepEqual(state.members, previous.members);
  assert.deepEqual(state.bots, previous.bots);
  assert.deepEqual(state.chat.slice(0, -1), previous.chat);
  assert.match(state.chat.at(-1).text, /重新开始/);
  assert.equal(previous.match.stage, 'result');
});

test('重新开始仅限房主与已开始的对局，不能绕过真人在线或移除已离开的参与者', () => {
  let state = initial();
  assert.equal(restartEligibility(state).canRestart, false);
  assert.throws(() => action(state, 'host', 'restart'), /尚未开始/);
  state = join(state, 'guest');
  state = action(state, 'guest', 'sit', { seat: 1 });
  state = action(state, 'host', 'bot-fill');
  state = action(state, 'host', 'ready', { ready: true });
  state = action(state, 'guest', 'ready', { ready: true });
  state = action(state, 'host', 'start');
  assert.throws(() => action(state, 'guest', 'restart'), /只有房主/);
  assert.throws(() => action(state, 'host', 'restart', {}, ['host']), /离线/);
  assert.throws(() => action(state, 'host', 'restart', {}, ['guest']), /离线/);
  assert.equal(restartEligibility(state, ['host', 'guest']).canRestart, true);
  const restarted = action(state, 'host', 'restart', {}, ['host', 'guest']);
  assert.equal(restarted.match.stage, 'identity');
  assert.deepEqual(restarted.match.doneIds.sort(), restarted.bots.map((bot) => bot.id).sort());
  assert.equal(restarted.match.doneIds.includes('host'), false);
  assert.equal(restarted.match.doneIds.includes('guest'), false);
  assert.deepEqual(restarted.bots, state.bots);
  // Leaving an active match preserves participation; after a finished match it
  // removes the player's seat, which must never silently become a bot on restart.
  state = fullRoom();
  for (const player of state.members) state = action(state, player.id, 'ready', { ready: true });
  state = action(state, 'host', 'start');
  for (const player of state.match.players) state = action(state, player.id, 'confirm-identity');
  for (let attempt = 0; attempt < 5; attempt++) {
    const leaderId = state.match.leaderId;
    const team = state.match.players.slice(0, state.match.teamSize).map((player) => player.id);
    state = action(state, leaderId, 'propose', { team });
    for (const player of state.match.players) state = action(state, player.id, 'opinion', { approve: false });
    state = action(state, leaderId, 'finalize-team', { team });
    for (const player of state.match.players) state = action(state, player.id, 'approve', { approve: false });
  }
  assert.equal(state.match.stage, 'finished');
  state = action(state, 'player1', 'leave');
  assert.equal(validateLobby(state), true);
  assert.equal(restartEligibility(state).canRestart, false);
  assert.throws(() => action(state, 'host', 'restart'), /返回准备大厅/);
});

test('单人快捷测试与显式机器人对局均可重新开始，保留各自机器人与身份分配规则', () => {
  let shortcut = action(initial(), 'host', 'start');
  shortcut = action(shortcut, 'host', 'confirm-identity');
  const shortcutIds = shortcut.match.players.map((player) => player.id);
  shortcut = action(shortcut, 'host', 'restart');
  assert.equal(shortcut.solo, true);
  assert.equal(shortcut.match.roles.host, 'merlin');
  assert.deepEqual(shortcut.match.players.map((player) => player.id), shortcutIds);
  assert.equal(shortcut.match.stage, 'identity');
  assert.equal(shortcut.match.doneIds.length, 4);
  let explicit = action(initial(), 'host', 'bot-fill');
  explicit = action(explicit, 'host', 'start');
  const bots = structuredClone(explicit.bots);
  const dealt = new Set();
  for (let index = 0; index < 30; index++) {
    explicit = action(explicit, 'host', 'restart');
    assert.equal(validateLobby(explicit), true);
    assert.deepEqual(explicit.bots, bots);
    assert.equal(explicit.match.stage, 'identity');
    assert.equal(explicit.match.doneIds.length, 4);
    dealt.add(explicit.match.roles.host);
  }
  assert.ok(dealt.size > 1, '显式机器人重开仍重新洗牌，真人不会固定为梅林');
});
