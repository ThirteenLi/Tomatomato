import test from 'node:test';
import assert from 'node:assert/strict';
import { createLobby, applyLobbyAction, validateLobby, validatePublicLobby, roleSummary } from '../public/games/avalon/lobby.mjs';
import { QUEST_SIZES, createMatch, applyMatchAction, projectMatch, projectLobby, privateView, validateMatch, validatePublicMatch } from '../public/games/avalon/game.mjs';

const lobbyAction = (state, actorId, type, extra = {}) => applyLobbyAction(state, actorId, { type, ...extra });
const action = (match, actorId, type, extra = {}) => applyMatchAction(match, actorId, { type, ...extra });
const players = (match) => match.players.map((player) => player.id);
const camp = (match, id) => ['merlin', 'percival', 'servant'].includes(match.roles[id]) ? 'good' : 'evil';
const playerRole = (match, roleId) => players(match).find((id) => match.roles[id] === roleId);
function room(count = 5, specialRoles = ['merlin', 'assassin']) {
  let state = createLobby('host', { name: '房主', avatar: 0 });
  state = lobbyAction(state, 'host', 'settings', { playerCount: count, specialRoles });
  for (let index = 1; index < count; index++) {
    const id = `player${index}`;
    state = lobbyAction(state, id, 'join', { profile: { name: `玩家 ${index}`, avatar: index } });
    state = lobbyAction(state, id, 'sit', { seat: index });
  }
  for (const player of state.members) state = lobbyAction(state, player.id, 'ready', { ready: true });
  return state;
}
function match(count = 5, specialRoles = ['merlin', 'assassin']) {
  const state = room(count, specialRoles);
  const output = createMatch(state);
  const deck = roleSummary(state.settings).roles.flatMap((role) => Array(role.count).fill(role.id));
  output.roles = Object.fromEntries(players(output).map((id, index) => [id, deck[index]]));
  output.leaderId = output.players[0].id;
  return output;
}
function everyone(state, type, extra = {}) {
  for (const id of [...state.requiredIds]) state = action(state, id, type, typeof extra === 'function' ? extra(id) : extra);
  return state;
}
const identities = (state) => everyone(state, 'confirm-identity');
function teamApproval(state, selected = players(state).slice(0, state.teamSize), approve = true) {
  state = action(state, state.leaderId, 'propose', { team: selected });
  state = everyone(state, 'opinion', { approve: true });
  state = action(state, state.leaderId, 'finalize-team', { team: selected });
  return everyone(state, 'approve', { approve });
}
function quest(state, fails = 0) {
  let remaining = fails;
  return everyone(state, 'quest', (id) => {
    const fail = camp(state, id) === 'evil' && remaining > 0;
    if (fail) remaining--;
    return { vote: fail ? 'fail' : 'success' };
  });
}
function teamWithEvil(state, evilCount = 1) {
  const evil = players(state).filter((id) => camp(state, id) === 'evil').slice(0, evilCount);
  return [...evil, ...players(state).filter((id) => !evil.includes(id))].slice(0, state.teamSize);
}
function round(state, fails = 0) {
  state = teamApproval(state, teamWithEvil(state, fails));
  state = quest(state, fails);
  return everyone(state, 'confirm-result');
}

test('开局身份确认是全员屏障，已操作标记只记录本阶段，且禁止旁观与重复操作', () => {
  const before = match();
  let state = action(before, 'host', 'confirm-identity');
  assert.equal(state.stage, 'identity');
  assert.deepEqual(state.doneIds, ['host']);
  assert.deepEqual(before.doneIds, []);
  assert.throws(() => action(state, 'host', 'confirm-identity'), /已经完成/);
  assert.throws(() => action(state, 'observer', 'confirm-identity'), /旁观者/);
  assert.throws(() => action(state, 'player1', 'approve', { approve: true }), /当前阶段/);
  for (const id of players(state).slice(1)) state = action(state, id, 'confirm-identity');
  assert.equal(state.stage, 'proposal');
  assert.deepEqual(state.requiredIds, ['host']);
  assert.deepEqual(state.doneIds, []);
  assert.equal(validateMatch(state), true);
});

test('队长初步组队、全员意见、最终组队与正式投票是独立阶段，初步意见不计拒绝次数', () => {
  let state = identities(match());
  const initial = players(state).slice(0, 2), final = players(state).slice(2, 4);
  assert.throws(() => action(state, 'player1', 'propose', { team: initial }), /无需你/);
  assert.throws(() => action(state, state.leaderId, 'propose', { team: [initial[0], initial[0]] }), /不同/);
  state = action(state, state.leaderId, 'propose', { team: initial });
  assert.equal(state.stage, 'opinion');
  state = action(state, 'host', 'opinion', { approve: false });
  assert.equal(state.stage, 'opinion');
  assert.equal(state.history.at(-1).type, 'proposals');
  assert.equal('opinions' in projectMatch(state), false);
  assert.equal(privateView({ match: state }, 'host').ownOpinion, false);
  for (const id of players(state).slice(1)) state = action(state, id, 'opinion', { approve: false });
  assert.equal(state.stage, 'team');
  assert.equal(state.attempt, 1);
  assert.equal(state.leaderId, 'host');
  assert.equal(state.history.at(-1).approved, false);
  state = action(state, 'host', 'finalize-team', { team: final });
  assert.deepEqual(state.initialTeams.host, initial);
  assert.deepEqual(state.finalTeam, final);
  state = action(state, 'host', 'approve', { approve: false });
  assert.equal(state.stage, 'approval');
  assert.equal('approvals' in projectMatch(state), false);
  assert.equal(privateView({ match: state }, 'host').ownApproval, false);
  for (const id of players(state).slice(1)) state = action(state, id, 'approve', { approve: true });
  assert.equal(state.stage, 'quest');
  assert.deepEqual(state.history.map((event) => event.type), ['proposals', 'opinion', 'team', 'approval']);
  assert.deepEqual(state.history.at(-1).votes, { host: false, player1: true, player2: true, player3: true, player4: true });
  assert.equal(camp(state, 'host'), 'good');
});

test('正式审批须过半；平票驳回并顺位换队长，第五次驳回邪恶立即获胜', () => {
  let tie = identities(match(6));
  tie = action(tie, tie.leaderId, 'propose', { team: players(tie).slice(0, 2) });
  tie = everyone(tie, 'opinion', { approve: true });
  tie = action(tie, tie.leaderId, 'finalize-team', { team: players(tie).slice(0, 2) });
  tie = everyone(tie, 'approve', (id) => ({ approve: players(tie).indexOf(id) < 3 }));
  assert.equal(tie.stage, 'proposal');
  assert.equal(tie.attempt, 2);
  assert.equal(tie.leaderId, 'player1');
  assert.equal(tie.history.at(-1).approved, false);
  let state = identities(match());
  for (let attempt = 1; attempt <= 5; attempt++) {
    assert.equal(state.attempt, attempt);
    assert.equal(state.leaderId, players(state)[attempt - 1]);
    state = teamApproval(state, undefined, false);
  }
  assert.equal(state.stage, 'finished');
  assert.equal(state.winner, 'evil');
  assert.equal(state.reason, 'five-rejected-teams');
  assert.equal(state.results.length, 0);
  assert.deepEqual(state.revealedRoles, state.roles);
});

test('任务只有队员操作，好人不能投失败，任务票隐藏且结果经全员确认才继续', () => {
  let state = identities(match());
  const evil = playerRole(state, 'assassin'), good = playerRole(state, 'merlin');
  state = teamApproval(state, [evil, good]);
  assert.throws(() => action(state, good, 'quest', { vote: 'fail' }), /好人只能/);
  assert.throws(() => action(state, 'player1', 'quest', { vote: 'success' }), /无需你/);
  state = action(state, evil, 'quest', { vote: 'fail' });
  assert.equal(state.stage, 'quest');
  assert.equal(state.results.length, 0);
  assert.equal('questVotes' in projectMatch(state), false);
  assert.equal(privateView({ match: state }, evil).ownQuest, 'fail');
  state = action(state, good, 'quest', { vote: 'success' });
  assert.equal(state.stage, 'result');
  assert.equal(state.results[0].success, false);
  assert.equal(state.results[0].fails, 1);
  assert.equal('votes' in state.history.at(-1), false);
  state = action(state, 'host', 'confirm-result');
  assert.equal(state.stage, 'result');
  for (const id of players(state).slice(1)) state = action(state, id, 'confirm-result');
  assert.equal(state.stage, 'proposal');
  assert.equal(state.mission, 1);
  assert.equal(state.attempt, 1);
  assert.equal(state.leaderId, 'player1');
  assert.equal(state.teamSize, 3);
});

test('人数任务表与 7 人以上第四任务两张失败规则正确，三次失败邪恶获胜', () => {
  assert.deepEqual(QUEST_SIZES[5], [2, 3, 2, 3, 3]);
  assert.deepEqual(QUEST_SIZES[6], [2, 3, 4, 3, 4]);
  assert.deepEqual(QUEST_SIZES[7], [2, 3, 3, 4, 4]);
  for (const count of [8, 9, 10]) assert.deepEqual(QUEST_SIZES[count], [3, 4, 4, 5, 5]);
  let state = identities(match(7));
  state = round(state, 1); state = round(state, 0); state = round(state, 1);
  assert.equal(state.mission, 3);
  assert.equal(state.failThreshold, 2);
  state = round(state, 1);
  assert.equal(state.results[3].success, true);
  assert.equal(state.results[3].fails, 1);
  assert.equal(state.mission, 4);
  assert.equal(state.failThreshold, 1);
  state = round(state, 1);
  assert.equal(state.winner, 'evil');
  assert.equal(state.reason, 'three-failed-quests');
});

test('三次成功进入刺杀，命中梅林邪恶胜，未命中好人胜，结束公开身份但不公开任务票', () => {
  let state = identities(match());
  for (let index = 0; index < 3; index++) state = round(state);
  assert.equal(state.stage, 'assassination');
  assert.equal(state.winner, null);
  assert.equal(projectMatch(state).revealedRoles, null);
  const assassin = playerRole(state, 'assassin'), merlin = playerRole(state, 'merlin');
  assert.throws(() => action(state, merlin, 'assassinate', { targetId: assassin }), /无需你/);
  const hit = action(state, assassin, 'assassinate', { targetId: merlin });
  const miss = action(state, assassin, 'assassinate', { targetId: playerRole(state, 'servant') });
  assert.equal(hit.winner, 'evil'); assert.equal(hit.reason, 'assassination-hit');
  assert.equal(miss.winner, 'good'); assert.equal(miss.reason, 'assassination-missed');
  assert.deepEqual(projectMatch(hit).revealedRoles, hit.roles);
  assert.equal(privateView({ match: hit }, merlin).labels.some((label) => label.text === '坏人'), true);
  assert.equal('questVotes' in projectMatch(hit), false);
  assert.equal(hit.history.filter((event) => event.type === 'quest').some((event) => 'votes' in event), false);
  assert.equal(validatePublicMatch(projectMatch(hit)), true);
  let noAssassin = identities(match(5, []));
  for (let index = 0; index < 3; index++) noAssassin = round(noAssassin);
  assert.equal(noAssassin.winner, 'good');
  assert.equal(noAssassin.reason, 'three-successful-quests');
});

test('持续身份标签遵守梅林、派西维尔、莫德雷德和奥伯伦可见性，旁观者无秘密', () => {
  const state = match(10, ['merlin', 'percival', 'morgana', 'assassin', 'mordred', 'oberon']);
  const ids = Object.fromEntries(['merlin', 'percival', 'morgana', 'assassin', 'mordred', 'oberon'].map((roleId) => [roleId, playerRole(state, roleId)]));
  const view = (id) => privateView({ match: state }, id);
  const merlin = view(ids.merlin);
  assert.equal(merlin.roleId, 'merlin');
  assert.deepEqual(merlin.labels.filter((label) => label.text === '坏人').map((label) => label.playerId).sort(), [ids.morgana, ids.assassin, ids.oberon].sort());
  assert.equal(merlin.labels.some((label) => label.playerId === ids.mordred), false);
  assert.equal(merlin.labels.filter((label) => label.text === '坏人').every((label) => !('roleId' in label)), true);
  const percival = view(ids.percival).labels.filter((label) => label.text === '梅 / 莫');
  assert.equal(percival.length, 2);
  assert.equal(percival.every((label) => label.camp === 'unknown' && !('roleId' in label)), true);
  const evil = view(ids.assassin);
  assert.deepEqual(evil.labels.find((label) => label.playerId === ids.assassin), { playerId: ids.assassin, text: '刺客', camp: 'evil', roleId: 'assassin' });
  assert.deepEqual(evil.labels.filter((label) => label.playerId !== ids.assassin).sort((left, right) => left.playerId.localeCompare(right.playerId)), [ids.morgana, ids.mordred].sort().map((playerId) => ({ playerId, text: '坏人', camp: 'evil' })));
  for (const evilId of [ids.morgana, ids.mordred]) {
    assert.equal(view(evilId).labels.filter((label) => label.playerId !== evilId).every((label) => label.text === '坏人' && !('roleId' in label)), true);
    assert.equal(view(evilId).labels.some((label) => label.playerId === ids.oberon), false);
  }
  assert.deepEqual(view(ids.oberon).labels.map((label) => label.roleId), ['oberon']);
  assert.deepEqual(view('spectator'), { roleId: null, labels: [], ownProposal: null, ownOpinion: null, ownApproval: null, ownQuest: null });
  for (const key of ['roles', 'proposals', 'opinions', 'approvals', 'questVotes']) {
    const publicState = projectMatch(state);
    publicState[key] = state[key];
    assert.equal(validatePublicMatch(publicState), false);
  }
  assert.equal(validatePublicMatch(projectMatch(state)), true);
  const invalid = structuredClone(state); invalid.roles[ids.oberon] = 'assassin';
  assert.equal(validateMatch(invalid), false);
});

test('单人测试由虚拟骑士自动推进，房主可以连续体验完整流程', () => {
  let lobby = lobbyAction(createLobby('host', { name: '测试房主', avatar: 0 }), 'host', 'start');
  assert.equal(lobby.match.players.filter((player) => player.bot).length, 4);
  assert.equal(lobby.match.roles.host, 'merlin');
  assert.equal(lobby.match.doneIds.length, 4);
  for (let guard = 0; guard < 50 && lobby.match.stage !== 'finished'; guard++) {
    const match = lobby.match;
    const goodTeam = players(match).filter((id) => camp(match, id) === 'good').slice(0, match.teamSize);
    const stageActions = {
      identity: ['confirm-identity'], proposal: ['propose', { team: goodTeam }],
      opinion: ['opinion', { approve: true }], team: ['finalize-team', { team: match.initialTeams.host }],
      approval: ['approve', { approve: true }], quest: ['quest', { vote: 'success' }], result: ['confirm-result'],
    };
    assert.equal(match.requiredIds.includes('host'), true);
    const [type, extra] = stageActions[match.stage];
    lobby = lobbyAction(lobby, 'host', type, extra);
    assert.equal(validateLobby(lobby), true);
    assert.equal(validatePublicLobby(projectLobby(lobby)), true);
  }
  assert.equal(lobby.match.stage, 'finished');
  assert.ok(['good', 'evil'].includes(lobby.match.winner));
  assert.ok(lobby.match.results.length >= 3);
});

test('单人演示的邪恶测试骑士与显式机器人一致投任务失败', () => {
  let state = lobbyAction(createLobby('host', { name: '测试房主', avatar: 0 }), 'host', 'start');
  const evilBot = state.match.players.find((player) => player.bot && camp(state.match, player.id) === 'evil');
  const team = ['host', evilBot.id];
  state = lobbyAction(state, 'host', 'confirm-identity');
  state = lobbyAction(state, 'host', 'propose', { team });
  state = lobbyAction(state, 'host', 'opinion', { approve: true });
  state = lobbyAction(state, 'host', 'finalize-team', { team });
  state = lobbyAction(state, 'host', 'approve', { approve: true });
  state = lobbyAction(state, 'host', 'quest', { vote: 'success' });
  assert.equal(state.match.stage, 'result');
  assert.equal(state.match.questVotes[evilBot.id], 'fail');
  assert.equal(state.match.results[0].success, false);
  assert.equal(state.match.results[0].fails, 1);
  assert.equal('questVotes' in projectLobby(state).match, false);
});

test('机器人按自己的身份线索判断队伍，未知底牌不影响表态，末次否决时好人避免直接送败', () => {
  const opinion = (botRole, teamRoles, attempt = 1) => {
    let state = identities(match());
    const botId = playerRole(state, botRole);
    state.leaderId = players(state).find((id) => id !== botId);
    state.requiredIds = [state.leaderId];
    state.attempt = attempt;
    state.players.find((player) => player.id === botId).bot = true;
    const team = teamRoles.map((roleId) => playerRole(state, roleId));
    state = action(state, state.leaderId, 'propose', { team });
    return { state, botId, vote: state.opinions[botId] };
  };
  assert.equal(opinion('merlin', ['assassin', 'servant']).vote, false);
  assert.equal(opinion('merlin', ['merlin', 'servant']).vote, true);
  assert.equal(opinion('servant', ['assassin', 'merlin']).vote, true, '忠臣不能用底牌识别未知坏人');
  assert.equal(opinion('assassin', ['assassin', 'servant']).vote, true);
  assert.equal(opinion('assassin', ['minion', 'servant']).vote, true);
  assert.equal(opinion('assassin', ['merlin', 'servant']).vote, false);
  assert.equal(opinion('merlin', ['assassin', 'servant'], 5).vote, true);

  let { state, botId } = opinion('merlin', ['assassin', 'servant']);
  for (const id of state.requiredIds.filter((id) => id !== botId)) state = action(state, id, 'opinion', { approve: true });
  state = action(state, state.leaderId, 'finalize-team', { team: [playerRole(state, 'assassin'), playerRole(state, 'servant')] });
  assert.equal(state.approvals[botId], false, '正式队伍表决也使用相同线索');
});

test('进行中离开保留参与者身份以便重连，后来者仅旁观，房主可清空本局返回大厅', () => {
  let state = lobbyAction(room(), 'host', 'start');
  assert.equal(validatePublicLobby(projectLobby(state)), true);
  assert.equal(validatePublicLobby(state), false);
  state = lobbyAction(state, 'player1', 'leave');
  assert.equal(state.members.some((player) => player.id === 'player1'), true);
  assert.equal(state.seats[1].playerId, 'player1');
  state = lobbyAction(state, 'observer', 'join', { profile: { name: '旁观者', avatar: 2 } });
  assert.throws(() => lobbyAction(state, 'observer', 'confirm-identity'), /旁观者/);
  state = lobbyAction(state, 'observer', 'leave');
  assert.equal(state.members.some((player) => player.id === 'observer'), false);
  assert.throws(() => lobbyAction(state, 'player1', 'reset'), /只有房主/);
  state = lobbyAction(state, 'host', 'reset');
  assert.equal(state.match, null);
  assert.equal(state.phase, 'waiting');
  assert.equal(validateLobby(state), true);
});

test('最长五任务对局完整保留每轮四次驳回、建议与正式投票，拒绝计数每个任务重置', () => {
  let state = identities(match(10, ['merlin', 'percival', 'morgana', 'assassin', 'mordred', 'oberon']));
  const failures = [1, 0, 1, 0, 0];
  for (let mission = 0; mission < 5; mission++) {
    assert.equal(state.mission, mission);
    assert.equal(state.attempt, 1);
    for (let reject = 0; reject < 4; reject++) {
      state = teamApproval(state, undefined, false);
      assert.equal(state.attempt, reject + 2);
      assert.equal(state.stage, 'proposal');
    }
    state = round(state, failures[mission]);
    assert.equal(validateMatch(state), true);
    assert.equal(validatePublicMatch(projectMatch(state)), true);
  }
  assert.equal(state.stage, 'assassination');
  const assassin = playerRole(state, 'assassin');
  state = action(state, assassin, 'assassinate', { targetId: playerRole(state, 'servant') });
  assert.equal(state.history.length, 106);
  assert.equal(state.history.filter((event) => event.type === 'proposals').length, 25);
  assert.equal(state.history.filter((event) => event.type === 'opinion').length, 25);
  assert.equal(state.history.filter((event) => event.type === 'team').length, 25);
  assert.equal(state.history.filter((event) => event.type === 'approval').length, 25);
  assert.equal(state.history.filter((event) => event.type === 'quest').length, 5);
  assert.equal(state.winner, 'good');
  const copy = structuredClone(state);
  assert.equal(validateMatch(copy), true);
  assert.equal(validatePublicMatch(projectMatch(copy)), true);
});

test('5–10 人正常局均使用完整真人队伍与配置牌组，所有合法特殊角色组合均可开局', () => {
  const special = ['merlin', 'percival', 'morgana', 'assassin', 'mordred', 'oberon'];
  let combinations = 0;
  for (let count = 5; count <= 10; count++) {
    const lobby = room(count);
    for (let mask = 0; mask < 2 ** special.length; mask++) {
      const selected = special.filter((_, bit) => mask & (1 << bit));
      let summary;
      try { summary = roleSummary({ playerCount: count, specialRoles: selected }); } catch { continue; }
      const state = createMatch({ ...lobby, settings: { playerCount: count, specialRoles: selected } });
      assert.equal(validateMatch(state), true, `${count} / ${selected}`);
      assert.equal(state.players.every((player) => !player.bot), true);
      assert.deepEqual(Object.values(state.roles).sort(), summary.roles.flatMap((entry) => Array(entry.count).fill(entry.id)).sort());
      combinations++;
    }
    let state = identities(createMatch(lobby));
    for (let questIndex = 0; questIndex < 3; questIndex++) state = round(state);
    assert.equal(state.stage, 'assassination');
    state = action(state, playerRole(state, 'assassin'), 'assassinate', { targetId: playerRole(state, 'merlin') });
    assert.equal(state.reason, 'assassination-hit');
    assert.equal(validateMatch(state), true);
  }
  assert.ok(combinations > 250);
});

test('第四任务两张失败票才失败；普通邪恶可以投成功且无梅林时不产生刺杀', () => {
  let state = identities(match(7, ['assassin', 'morgana', 'oberon']));
  state = round(state, 1); state = round(state, 0); state = round(state, 1);
  state = round(state, 2);
  assert.equal(state.results[3].fails, 2);
  assert.equal(state.results[3].success, false);
  assert.equal(state.reason, 'three-failed-quests');
  let good = identities(match(5, ['assassin']));
  for (let mission = 0; mission < 3; mission++) good = round(good, 0);
  assert.equal(good.stage, 'finished');
  assert.equal(good.reason, 'three-successful-quests');
});

test('公开投影排除根字段秘密，拒绝深层未知字段，损坏 checkpoint 不能跳阶段揭示角色', () => {
  const lobby = lobbyAction(room(), 'host', 'start');
  const maliciousRoot = { ...lobby, roles: lobby.match.roles };
  assert.equal('roles' in projectLobby(maliciousRoot), false);
  assert.equal(validateLobby(maliciousRoot), false);
  assert.equal(validatePublicLobby(maliciousRoot), false);
  const variants = [];
  let next = projectLobby(lobby); next.members[0].roles = lobby.match.roles; variants.push(next);
  next = projectLobby(lobby); next.settings.roles = lobby.match.roles; variants.push(next);
  next = projectLobby(lobby); next.chat[0].roles = lobby.match.roles; variants.push(next);
  next = projectLobby(lobby); next.match.players[0].roleId = lobby.match.roles.host; variants.push(next);
  next = projectLobby(lobby); next.match.doneIds = [...next.match.requiredIds]; variants.push(next);
  next = projectLobby(lobby); next.match.mission = 2; next.match.teamSize = QUEST_SIZES[5][2]; variants.push(next);
  for (const variant of variants) assert.equal(validatePublicLobby(variant), false);
  const changed = structuredClone(lobby.match); changed.stage = 'approval'; changed.requiredIds = players(changed); changed.doneIds = [];
  assert.equal(validateMatch(changed), false);
});

test('进行中昵称头像更新同步公开玩家列表，断线不自动跳过阶段，测试骑士身份不会冲突', () => {
  let lobby = lobbyAction(room(), 'host', 'start');
  lobby = lobbyAction(lobby, 'player1', 'leave');
  for (const id of ['host', 'player2', 'player3', 'player4']) lobby = lobbyAction(lobby, id, 'confirm-identity');
  assert.equal(lobby.match.stage, 'identity');
  assert.equal(lobby.match.doneIds.includes('player1'), false);
  lobby = lobbyAction(lobby, 'player1', 'join', { profile: { name: '重连骑士', avatar: 15 } });
  assert.equal(lobby.match.players[1].name, '重连骑士');
  assert.equal(lobby.match.players[1].avatar, 15);
  lobby = lobbyAction(lobby, 'player1', 'confirm-identity');
  assert.equal(lobby.match.stage, 'proposal');
  let solo = createLobby('avalon-bot-2', { name: '房主', avatar: 0 });
  solo = lobbyAction(solo, solo.hostId, 'start');
  assert.equal(validateLobby(solo), true);
  assert.equal(new Set(players(solo.match)).size, 5);
});


test('已结束的玩家退出释放成员与座位，结果历史仍保留，房主重置后新玩家可入座', () => {
  let lobby = lobbyAction(room(), 'host', 'start');
  lobby.match = identities(lobby.match);
  for (let rejected = 0; rejected < 5; rejected++) lobby.match = teamApproval(lobby.match, undefined, false);
  assert.equal(lobby.match.stage, 'finished');
  const history = structuredClone(lobby.match.history);
  lobby = lobbyAction(lobby, 'player1', 'leave');
  assert.equal(lobby.members.some((player) => player.id === 'player1'), false);
  assert.equal(lobby.seats[1].playerId, null);
  assert.equal(lobby.match.players.some((player) => player.id === 'player1'), true);
  assert.deepEqual(lobby.match.history, history);
  assert.equal(validateLobby(lobby), true);
  assert.equal(validatePublicLobby(projectLobby(lobby)), true);
  lobby = lobbyAction(lobby, 'host', 'reset');
  lobby = lobbyAction(lobby, 'replacement', 'join', { profile: { name: '新骑士', avatar: 12 } });
  lobby = lobbyAction(lobby, 'replacement', 'sit', { seat: 1 });
  assert.equal(lobby.seats[1].playerId, 'replacement');
});

test('显式机器人局随机发放身份，单人或两名真人均能完成全部阶段且秘密票不公开', () => {
  const seenHostRoles = new Set();
  for (let iteration = 0; iteration < 40; iteration++) {
    let lobby = createLobby('host', { name: '测试房主', avatar: 0 });
    if (iteration % 2) {
      lobby = lobbyAction(lobby, 'guest', 'join', { profile: { name: '朋友', avatar: 1 } });
      lobby = lobbyAction(lobby, 'guest', 'sit', { seat: 1 });
      lobby = lobbyAction(lobby, 'host', 'ready', { ready: true });
      lobby = lobbyAction(lobby, 'guest', 'ready', { ready: true });
    }
    lobby = lobbyAction(lobby, 'host', 'bot-fill');
    lobby = lobbyAction(lobby, 'host', 'start');
    seenHostRoles.add(lobby.match.roles.host);
    assert.equal(lobby.match.players.filter((player) => player.bot).length, iteration % 2 ? 3 : 4);
    assert.equal(lobby.match.doneIds.filter((id) => lobby.bots.some((bot) => bot.id === id)).length, lobby.bots.length);
    for (let guard = 0; guard < 120 && lobby.match.stage !== 'finished'; guard++) {
      const current = lobby.match;
      const waiting = current.players.find((player) => !player.bot && current.requiredIds.includes(player.id) && !current.doneIds.includes(player.id));
      assert.ok(waiting, `机器人不能阻塞 ${current.stage}`);
      const actions = {
        identity: { type: 'confirm-identity' },
        proposal: { type: 'propose', team: players(current).slice(0, current.teamSize) },
        opinion: { type: 'opinion', approve: true },
        team: { type: 'finalize-team', team: current.initialTeams[current.leaderId] },
        approval: { type: 'approve', approve: true },
        quest: { type: 'quest', vote: 'success' },
        result: { type: 'confirm-result' },
        assassination: { type: 'assassinate', targetId: players(current).find((id) => id !== waiting.id) },
      };
      lobby = applyLobbyAction(lobby, waiting.id, actions[current.stage]);
      const publicState = projectLobby(lobby);
      assert.equal(validateLobby(lobby), true);
      assert.equal(validatePublicLobby(publicState), true);
      assert.equal('roles' in publicState.match, false);
      assert.equal('questVotes' in publicState.match, false);
      assert.equal(publicState.match.history.filter((event) => event.type === 'quest').some((event) => 'votes' in event), false);
    }
    assert.equal(lobby.match.stage, 'finished');
    assert.ok(lobby.match.results.length >= 3);
  }
  assert.ok(seenHostRoles.size >= 2, '显式机器人局不再强制房主梅林');
});

test('显式邪恶机器人能出失败票，刺客机器人不会借未知角色表精准寻找梅林', () => {
  const base = match();
  let state = identities(base);
  state = teamApproval(state, teamWithEvil(state));
  const assassin = playerRole(state, 'assassin');
  const assassinPlayer = state.players.find((player) => player.id === assassin);
  assassinPlayer.bot = true;
  // Explicit bot IDs are the production marker for non-legacy robot policy.
  const newId = 'avalon-robot-test';
  const replaceId = (value) => {
    if (typeof value === 'string') return value === assassin ? newId : value;
    if (Array.isArray(value)) return value.map(replaceId);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key === assassin ? newId : key, replaceId(entry)]));
    return value;
  };
  state = replaceId(state);
  const good = state.finalTeam.find((id) => id !== newId);
  state = action(state, good, 'quest', { vote: 'success' });
  assert.equal(state.stage, 'result');
  assert.equal(state.results.at(-1).fails, 1);
  assert.equal(state.questVotes[newId], 'fail');

  let finalResult = identities(match());
  finalResult = round(finalResult); finalResult = round(finalResult);
  finalResult = quest(teamApproval(finalResult));
  const assassinId = playerRole(finalResult, 'assassin');
  finalResult.players.find((player) => player.id === assassinId).bot = true;
  const swap = (value) => {
    if (typeof value === 'string') return value === assassinId ? newId : value;
    if (Array.isArray(value)) return value.map(swap);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key === assassinId ? newId : key, swap(entry)]));
    return value;
  };
  finalResult = swap(finalResult);
  finalResult.doneIds = players(finalResult).filter((id) => id !== 'host');
  const alternate = structuredClone(finalResult);
  const merlin = playerRole(alternate, 'merlin'), servant = playerRole(alternate, 'servant');
  [alternate.roles[merlin], alternate.roles[servant]] = [alternate.roles[servant], alternate.roles[merlin]];
  const first = action(finalResult, 'host', 'confirm-result');
  const second = action(alternate, 'host', 'confirm-result');
  assert.equal(first.stage, 'finished');
  assert.equal(second.stage, 'finished');
  assert.equal(first.assassinationTarget, second.assassinationTarget);
});
