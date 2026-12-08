import { ROLES, TEAM_COUNTS, roleSummary } from './lobby.mjs';

export const QUEST_SIZES = {
  5: [2, 3, 2, 3, 3], 6: [2, 3, 4, 3, 4], 7: [2, 3, 3, 4, 4],
  8: [3, 4, 4, 5, 5], 9: [3, 4, 4, 5, 5], 10: [3, 4, 4, 5, 5],
};
export const MATCH_ACTIONS = ['confirm-identity', 'propose', 'finalize-team', 'opinion', 'approve', 'quest', 'confirm-result', 'assassinate'];
const STAGES = ['identity', 'proposal', 'opinion', 'team', 'approval', 'quest', 'result', 'assassination', 'finished'];
const REASONS = ['three-failed-quests', 'five-rejected-teams', 'assassination-hit', 'assassination-missed', 'three-successful-quests'];
const PUBLIC_KEYS = ['version', 'stage', 'players', 'mission', 'attempt', 'leaderId', 'teamSize', 'failThreshold', 'doneIds', 'requiredIds', 'initialTeams', 'finalTeam', 'results', 'history', 'winner', 'reason', 'assassinationTarget', 'revealedRoles'];
const LOBBY_KEYS = ['version', 'hostId', 'revision', 'phase', 'settings', 'members', 'bots', 'seats', 'chat', 'startedAt', 'solo', 'match'];
const SECRET_KEYS = ['roles', 'proposals', 'opinions', 'approvals', 'questVotes'];
const copy = (value) => structuredClone(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const role = (id) => ROLES.find((entry) => entry.id === id);
const setEntry = (object, key, value) => Object.defineProperty(object, key, { value, writable: true, enumerable: true, configurable: true });
const same = (left, right) => left.length === right.length && left.every((item, index) => item === right[index]);
const idsOf = (match) => match.players.map((player) => player.id);
const teamValid = (team, ids, size) => Array.isArray(team) && team.length === size && new Set(team).size === team.length && team.every((id) => ids.includes(id));
const mapValid = (value, ids, test) => record(value) && Object.keys(value).every((id) => ids.includes(id) && test(value[id]));

function randomInt(limit) {
  const buffer = new Uint32Array(1);
  const ceiling = Math.floor(0x100000000 / limit) * limit;
  do { globalThis.crypto.getRandomValues(buffer); } while (buffer[0] >= ceiling);
  return buffer[0] % limit;
}
function shuffle(values) {
  const output = [...values];
  for (let index = output.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [output[index], output[other]] = [output[other], output[index]];
  }
  return output;
}
function requiredPlayers(match) {
  if (['identity', 'opinion', 'approval', 'result'].includes(match.stage)) return idsOf(match);
  if (['proposal', 'team'].includes(match.stage)) return [match.leaderId];
  if (match.stage === 'quest') return [...match.finalTeam];
  if (match.stage === 'assassination') return idsOf(match).filter((id) => match.roles?.[id] === 'assassin' || match.revealedRoles?.[id] === 'assassin');
  return [];
}
function enterStage(match, stage) {
  match.stage = stage;
  match.doneIds = [];
  match.requiredIds = requiredPlayers(match);
}
function log(match, type, detail) {
  match.history.push({ id: `h${match.history.length + 1}`, mission: match.mission, attempt: match.attempt, leaderId: match.leaderId, type, ...copy(detail) });
}
function rotateLeader(match) {
  const ids = idsOf(match);
  match.leaderId = ids[(ids.indexOf(match.leaderId) + 1) % ids.length];
}
function beginProposal(match) {
  match.teamSize = QUEST_SIZES[match.players.length][match.mission];
  match.failThreshold = match.players.length >= 7 && match.mission === 3 ? 2 : 1;
  match.proposals = {}; match.opinions = {}; match.approvals = {}; match.questVotes = {};
  match.initialTeams = {}; match.finalTeam = [];
  enterStage(match, 'proposal');
}
function finish(match, winner, reason) {
  match.winner = winner; match.reason = reason;
  match.revealedRoles = copy(match.roles);
  enterStage(match, 'finished');
}
function afterResult(match) {
  if (match.results.filter((result) => !result.success).length >= 3) return finish(match, 'evil', 'three-failed-quests');
  if (match.results.filter((result) => result.success).length >= 3) {
    if (Object.values(match.roles).includes('merlin') && Object.values(match.roles).includes('assassin')) return enterStage(match, 'assassination');
    return finish(match, 'good', 'three-successful-quests');
  }
  match.mission++; match.attempt = 1;
  rotateLeader(match); beginProposal(match);
}
function selectedTeam(match, team) {
  if (!teamValid(team, idsOf(match), match.teamSize)) throw new Error(`请选择 ${match.teamSize} 位不同的任务队员`);
  return idsOf(match).filter((id) => team.includes(id));
}

/** Create the host's authoritative state. Never broadcast this object directly. */
export function createMatch(lobby) {
  const configuredBots = lobby.bots ?? [];
  const members = new Map([...lobby.members, ...configuredBots].map((player) => [player.id, player]));
  const occupiedIds = new Set(members.keys());
  const players = lobby.seats.slice(0, lobby.settings.playerCount).map((seat, index) => {
    const member = members.get(seat.playerId);
    if (member) return { ...member, seat: index, bot: configuredBots.some((bot) => bot.id === member.id) };
    if (!lobby.solo) throw new Error('玩家尚未全部入座');
    let botId = `avalon-bot-${index + 1}`;
    while (occupiedIds.has(botId)) botId += '-bot';
    occupiedIds.add(botId);
    return { id: botId, name: `测试骑士 ${index + 1}`, avatar: (index + 3) % 16, seat: index, bot: true };
  });
  let deck = shuffle(roleSummary(lobby.settings).roles.flatMap((entry) => Array(entry.count).fill(entry.id)));
  // A solo room keeps the human's Merlin view useful while virtual players fill the table.
  if (lobby.solo && !configuredBots.length && deck.includes('merlin')) {
    const hostIndex = players.findIndex((player) => player.id === lobby.hostId);
    const merlinIndex = deck.indexOf('merlin');
    [deck[hostIndex], deck[merlinIndex]] = [deck[merlinIndex], deck[hostIndex]];
  }
  const match = {
    version: 1, stage: 'identity', players, mission: 0, attempt: 1,
    leaderId: lobby.solo ? lobby.hostId : players[randomInt(players.length)].id,
    teamSize: QUEST_SIZES[players.length][0], failThreshold: 1,
    doneIds: [], requiredIds: players.map((player) => player.id), initialTeams: {}, finalTeam: [], results: [], history: [],
    winner: null, reason: null, assassinationTarget: null, revealedRoles: null,
    roles: Object.fromEntries(players.map((player, index) => [player.id, deck[index]])), proposals: {}, opinions: {}, approvals: {}, questVotes: {},
  };
  advanceBots(match);
  return match;
}

function act(match, actorId, action) {
  if (!match.requiredIds.includes(actorId)) throw new Error('当前阶段无需你操作');
  if (match.doneIds.includes(actorId)) throw new Error('你已经完成本阶段操作，请等待其他玩家');
  const expect = (stage) => { if (match.stage !== stage) throw new Error('当前阶段不能进行这个操作'); };
  switch (action.type) {
    case 'confirm-identity':
      expect('identity'); match.doneIds.push(actorId);
      if (match.doneIds.length === match.requiredIds.length) beginProposal(match);
      break;
    case 'propose':
      expect('proposal'); setEntry(match.proposals, actorId, selectedTeam(match, action.team)); match.doneIds.push(actorId);
      if (match.doneIds.length === match.requiredIds.length) {
        match.initialTeams = copy(match.proposals);
        log(match, 'proposals', { proposals: match.initialTeams });
        enterStage(match, 'opinion');
      }
      break;
    case 'opinion':
      expect('opinion');
      if (typeof action.approve !== 'boolean') throw new Error('请选择赞成或反对');
      setEntry(match.opinions, actorId, action.approve); match.doneIds.push(actorId);
      if (match.doneIds.length === match.requiredIds.length) {
        log(match, 'opinion', { votes: match.opinions, approved: Object.values(match.opinions).filter(Boolean).length > match.players.length / 2, team: match.initialTeams[match.leaderId] });
        enterStage(match, 'team');
      }
      break;
    case 'finalize-team':
      expect('team'); match.finalTeam = selectedTeam(match, action.team);
      log(match, 'team', { team: match.finalTeam }); enterStage(match, 'approval');
      break;
    case 'approve': {
      expect('approval');
      if (typeof action.approve !== 'boolean') throw new Error('请选择赞成或反对');
      setEntry(match.approvals, actorId, action.approve); match.doneIds.push(actorId);
      if (match.doneIds.length === match.requiredIds.length) {
        const approved = Object.values(match.approvals).filter(Boolean).length > match.players.length / 2;
        log(match, 'approval', { votes: match.approvals, approved, team: match.finalTeam });
        if (approved) enterStage(match, 'quest');
        else if (match.attempt === 5) finish(match, 'evil', 'five-rejected-teams');
        else { match.attempt++; rotateLeader(match); beginProposal(match); }
      }
      break;
    }
    case 'quest': {
      expect('quest');
      if (!['success', 'fail'].includes(action.vote)) throw new Error('请选择任务成功或失败');
      if (action.vote === 'fail' && role(match.roles[actorId]).camp === 'good') throw new Error('好人只能提交任务成功票');
      setEntry(match.questVotes, actorId, action.vote); match.doneIds.push(actorId);
      if (match.doneIds.length === match.requiredIds.length) {
        const fails = Object.values(match.questVotes).filter((vote) => vote === 'fail').length;
        const result = { mission: match.mission, team: [...match.finalTeam], success: fails < match.failThreshold, fails };
        match.results.push(result); log(match, 'quest', result); enterStage(match, 'result');
      }
      break;
    }
    case 'confirm-result':
      expect('result'); match.doneIds.push(actorId);
      if (match.doneIds.length === match.requiredIds.length) afterResult(match);
      break;
    case 'assassinate':
      expect('assassination');
      if (actorId !== idsOf(match).find((id) => match.roles[id] === 'assassin')) throw new Error('只有刺客可以选择刺杀目标');
      if (!idsOf(match).includes(action.targetId) || action.targetId === actorId) throw new Error('请选择一位其他玩家作为刺杀目标');
      match.assassinationTarget = action.targetId;
      log(match, 'assassination', { targetId: action.targetId, hit: match.roles[action.targetId] === 'merlin' });
      finish(match, match.roles[action.targetId] === 'merlin' ? 'evil' : 'good', match.roles[action.targetId] === 'merlin' ? 'assassination-hit' : 'assassination-missed');
      break;
    default: throw new Error('暂不支持这个游戏操作');
  }
}
function advanceBots(match) {
  for (let guard = 0; guard < 100; guard++) {
    const bot = match.players.find((player) => player.bot && match.requiredIds.includes(player.id) && !match.doneIds.includes(player.id));
    if (!bot) return;
    const view = privateView({ match }, bot.id);
    const knownEvil = new Set(view.labels.filter((label) => label.camp === 'evil').map((label) => label.playerId));
    const ownRole = role(view.roleId);
    const explicitBots = bot.id.startsWith('avalon-robot-');
    const humans = match.players.filter((player) => !player.bot).map((player) => player.id);
    const ordered = [...new Set([bot.id, ...humans, ...idsOf(match)])];
    const safe = ownRole.camp === 'good' ? ordered.filter((id) => !knownEvil.has(id)) : ordered;
    const defaultTeam = explicitBots ? [...safe, ...ordered.filter((id) => !safe.includes(id))].slice(0, match.teamSize) : [...humans, ...idsOf(match).filter((id) => !humans.includes(id))].slice(0, match.teamSize);
    // All decisions use this robot's own role and visible labels. In particular,
    // the assassin chooses among unknown players, never the secret Merlin map.
    const assassinationCandidates = idsOf(match).filter((id) => id !== bot.id && !knownEvil.has(id));
    const legacyCandidates = assassinationCandidates.filter((id) => !humans.includes(id));
    const assassinationTarget = explicitBots ? assassinationCandidates[(match.players.indexOf(bot) + match.mission) % assassinationCandidates.length] : (legacyCandidates[0] ?? assassinationCandidates[0]);
    const votingTeam = match.stage === 'opinion' ? (match.initialTeams[match.leaderId] ?? []) : match.finalTeam;
    const includesKnownEvil = votingTeam.some((id) => knownEvil.has(id));
    const approve = ownRole.camp === 'good' ? match.attempt === 5 || !includesKnownEvil : includesKnownEvil;
    const actions = {
      identity: { type: 'confirm-identity' }, proposal: { type: 'propose', team: defaultTeam }, team: { type: 'finalize-team', team: defaultTeam },
      opinion: { type: 'opinion', approve }, approval: { type: 'approve', approve }, quest: { type: 'quest', vote: ownRole.camp === 'evil' ? 'fail' : 'success' }, result: { type: 'confirm-result' },
      assassination: { type: 'assassinate', targetId: assassinationTarget },
    };
    act(match, bot.id, actions[match.stage]);
  }
  throw new Error('测试玩家状态转换异常');
}
export function applyMatchAction(match, actorId, action) {
  if (!validateMatch(match)) throw new Error('游戏状态无效');
  if (!match.players.some((player) => player.id === actorId && !player.bot)) throw new Error('旁观者不能参与本局操作');
  if (!action || !MATCH_ACTIONS.includes(action.type)) throw new Error('游戏操作无效');
  const next = copy(match);
  act(next, actorId, action); advanceBots(next);
  if (!validateMatch(next)) throw new Error('操作后的游戏状态无效');
  return next;
}

/** Whitelist public fields; secret ballots and roles stay on the authoritative host. */
export function projectMatch(match) {
  return Object.fromEntries(PUBLIC_KEYS.map((key) => [key, copy(match[key])]));
}
export function projectLobby(lobby) {
  const output = Object.fromEntries(LOBBY_KEYS.map((key) => [key, copy(lobby[key])]));
  output.bots = copy(lobby.bots ?? []);
  output.match = lobby.match ? projectMatch(lobby.match) : null;
  return output;
}
export function privateView(lobby, playerId) {
  const match = lobby.match;
  const empty = { roleId: null, labels: [], ownProposal: null, ownOpinion: null, ownApproval: null, ownQuest: null };
  if (!match || !own(match.roles, playerId)) return empty;
  const ownRole = role(match.roles[playerId]);
  const labels = [{ playerId, text: ownRole.name, camp: ownRole.camp, roleId: ownRole.id }];
  for (const player of match.players) {
    if (player.id === playerId) continue;
    const other = role(match.roles[player.id]);
    if (ownRole.id === 'merlin' && other.camp === 'evil' && other.id !== 'mordred') labels.push({ playerId: player.id, text: '坏人', camp: 'evil' });
    else if (ownRole.id === 'percival' && ['merlin', 'morgana'].includes(other.id)) labels.push({ playerId: player.id, text: '梅 / 莫', camp: 'unknown' });
    else if (ownRole.camp === 'evil' && ownRole.id !== 'oberon' && other.camp === 'evil' && other.id !== 'oberon') labels.push({ playerId: player.id, text: '坏人', camp: 'evil' });
  }
  return { roleId: ownRole.id, labels, ownProposal: own(match.proposals, playerId) ? copy(match.proposals[playerId]) : null, ownOpinion: own(match.opinions, playerId) ? match.opinions[playerId] : null, ownApproval: own(match.approvals, playerId) ? match.approvals[playerId] : null, ownQuest: own(match.questVotes, playerId) ? match.questVotes[playerId] : null };
}

function validRoleMap(value, ids) {
  return mapValid(value, ids, (id) => Boolean(role(id))) && Object.keys(value).length === ids.length;
}
function validHistory(history, ids, playerCount) {
  if (!Array.isArray(history) || history.length > 110) return false;
  return history.every((entry, index) => {
    if (!record(entry) || entry.id !== `h${index + 1}` || !Number.isInteger(entry.mission) || entry.mission < 0 || entry.mission > 4 || !Number.isInteger(entry.attempt) || entry.attempt < 1 || entry.attempt > 5 || !ids.includes(entry.leaderId)) return false;
    const base = ['id', 'mission', 'attempt', 'leaderId', 'type'];
    const size = QUEST_SIZES[playerCount][entry.mission];
    let extra;
    if (entry.type === 'proposals') { extra = ['proposals']; if (!mapValid(entry.proposals, ids, (team) => teamValid(team, ids, size)) || Object.keys(entry.proposals).length !== 1 || !own(entry.proposals, entry.leaderId)) return false; }
    else if (entry.type === 'team') { extra = ['team']; if (!teamValid(entry.team, ids, size)) return false; }
    else if (['opinion', 'approval'].includes(entry.type)) { extra = ['votes', 'approved', 'team']; if (!teamValid(entry.team, ids, size) || !mapValid(entry.votes, ids, (vote) => typeof vote === 'boolean') || Object.keys(entry.votes).length !== ids.length || entry.approved !== (Object.values(entry.votes).filter(Boolean).length > playerCount / 2)) return false; }
    else if (entry.type === 'quest') { extra = ['team', 'success', 'fails']; if (!teamValid(entry.team, ids, size) || !Number.isInteger(entry.fails) || entry.fails < 0 || entry.fails > size || entry.success !== (entry.fails < (playerCount >= 7 && entry.mission === 3 ? 2 : 1))) return false; }
    else if (entry.type === 'assassination') { extra = ['targetId', 'hit']; if (!ids.includes(entry.targetId) || typeof entry.hit !== 'boolean') return false; }
    else return false;
    return Object.keys(entry).every((key) => base.includes(key) || extra.includes(key));
  });
}
export function validatePublicMatch(match) {
  try {
    if (!record(match) || Object.keys(match).length !== PUBLIC_KEYS.length || Object.keys(match).some((key) => !PUBLIC_KEYS.includes(key)) || match.version !== 1 || !STAGES.includes(match.stage)) return false;
    if (!Array.isArray(match.players) || !own(QUEST_SIZES, match.players.length)) return false;
    const ids = idsOf(match);
    if (new Set(ids).size !== ids.length || match.players.some((player, index) => !record(player) || Object.keys(player).sort().join() !== 'avatar,bot,id,name,seat' || typeof player.id !== 'string' || !player.id.length || player.id.length > 100 || typeof player.name !== 'string' || !player.name.length || player.name.length > 16 || player.name !== player.name.trim() || /[\u0000-\u001f\u007f]/.test(player.name) || typeof player.bot !== 'boolean' || !Number.isInteger(player.avatar) || player.avatar < 0 || player.avatar >= 16 || player.seat !== index)) return false;
    if (!Number.isInteger(match.mission) || match.mission < 0 || match.mission > 4 || !Number.isInteger(match.attempt) || match.attempt < 1 || match.attempt > 5 || !ids.includes(match.leaderId) || match.teamSize !== QUEST_SIZES[ids.length][match.mission] || match.failThreshold !== (ids.length >= 7 && match.mission === 3 ? 2 : 1)) return false;
    if (!Array.isArray(match.requiredIds) || new Set(match.requiredIds).size !== match.requiredIds.length || match.requiredIds.some((id) => !ids.includes(id)) || !Array.isArray(match.doneIds) || new Set(match.doneIds).size !== match.doneIds.length || match.doneIds.some((id) => !match.requiredIds.includes(id))) return false;
    if (match.requiredIds.length && match.doneIds.length === match.requiredIds.length) return false;
    if (match.stage === 'assassination') { if (match.requiredIds.length !== 1) return false; }
    else if (!same(match.requiredIds, requiredPlayers(match))) return false;
    if (!mapValid(match.initialTeams, ids, (team) => teamValid(team, ids, match.teamSize)) || !Array.isArray(match.finalTeam) || match.finalTeam.length !== 0 && !teamValid(match.finalTeam, ids, match.teamSize)) return false;
    if (['approval', 'quest', 'result', 'assassination'].includes(match.stage) && !teamValid(match.finalTeam, ids, match.teamSize)) return false;
    if (match.stage === 'proposal' && Object.keys(match.initialTeams).length || ['opinion', 'team', 'approval', 'quest', 'result', 'assassination'].includes(match.stage) && (Object.keys(match.initialTeams).length !== 1 || !own(match.initialTeams, match.leaderId))) return false;
    if (!Array.isArray(match.results) || match.results.length > 5 || !match.results.every((entry, index) => record(entry) && Object.keys(entry).sort().join() === 'fails,mission,success,team' && entry.mission === index && teamValid(entry.team, ids, QUEST_SIZES[ids.length][index]) && Number.isInteger(entry.fails) && entry.fails >= 0 && entry.fails <= entry.team.length && entry.success === (entry.fails < (ids.length >= 7 && index === 3 ? 2 : 1)))) return false;
    if (!validHistory(match.history, ids, ids.length)) return false;
    const currentResult = ['result', 'assassination'].includes(match.stage) || match.stage === 'finished' && match.reason !== 'five-rejected-teams';
    if (match.results.length !== match.mission + Number(currentResult)) return false;
    if (match.stage === 'identity' && (match.mission !== 0 || match.attempt !== 1 || match.history.length || Object.keys(match.initialTeams).length || match.finalTeam.length)) return false;
    if (['proposal', 'opinion', 'team'].includes(match.stage) && match.finalTeam.length) return false;
    if (match.stage === 'proposal' && match.doneIds.length || ['team', 'assassination', 'finished'].includes(match.stage) && match.doneIds.length) return false;
    if (match.assassinationTarget !== null && !ids.includes(match.assassinationTarget)) return false;
    if (match.stage === 'finished') {
      if (!['good', 'evil'].includes(match.winner) || !REASONS.includes(match.reason) || !validRoleMap(match.revealedRoles, ids)) return false;
    } else if (match.winner !== null || match.reason !== null || match.revealedRoles !== null || match.assassinationTarget !== null) return false;
    return true;
  } catch { return false; }
}
export function validateMatch(match) {
  try {
    if (!record(match) || Object.keys(match).length !== PUBLIC_KEYS.length + SECRET_KEYS.length || Object.keys(match).some((key) => !PUBLIC_KEYS.includes(key) && !SECRET_KEYS.includes(key)) || !validatePublicMatch(projectMatch(match))) return false;
    const ids = idsOf(match);
    if (!validRoleMap(match.roles, ids)) return false;
    const deck = Object.values(match.roles);
    const [good, evil] = TEAM_COUNTS[ids.length];
    if (deck.filter((id) => role(id).camp === 'good').length !== good || deck.filter((id) => role(id).camp === 'evil').length !== evil || ROLES.some((entry) => entry.special && deck.filter((id) => id === entry.id).length > 1)) return false;
    if (!mapValid(match.proposals, ids, (team) => teamValid(team, ids, match.teamSize)) || !mapValid(match.opinions, ids, (vote) => typeof vote === 'boolean') || !mapValid(match.approvals, ids, (vote) => typeof vote === 'boolean') || !mapValid(match.questVotes, match.finalTeam, (vote) => ['success', 'fail'].includes(vote))) return false;
    if (Object.entries(match.questVotes).some(([id, vote]) => vote === 'fail' && role(match.roles[id]).camp === 'good')) return false;
    const proposalIds = Object.keys(match.proposals);
    if (['identity', 'proposal'].includes(match.stage)) {
      if (proposalIds.length || Object.keys(match.opinions).length || Object.keys(match.approvals).length || Object.keys(match.questVotes).length) return false;
    } else {
      if (proposalIds.length !== 1 || proposalIds[0] !== match.leaderId || JSON.stringify(match.proposals) !== JSON.stringify(match.initialTeams)) return false;
      if (match.stage === 'opinion') { if (Object.keys(match.approvals).length || Object.keys(match.questVotes).length) return false; }
      else if (Object.keys(match.opinions).length !== ids.length) return false;
      if (match.stage === 'team' && (Object.keys(match.approvals).length || Object.keys(match.questVotes).length)) return false;
      if (match.stage === 'approval' && Object.keys(match.questVotes).length) return false;
      if (['quest', 'result', 'assassination', 'finished'].includes(match.stage) && Object.keys(match.approvals).length !== ids.length) return false;
      if (['result', 'assassination', 'finished'].includes(match.stage) && match.reason !== 'five-rejected-teams' && Object.keys(match.questVotes).length !== match.finalTeam.length) return false;
    }
    if (match.stage === 'assassination' && (!deck.includes('merlin') || !deck.includes('assassin') || !same(match.requiredIds, requiredPlayers(match)))) return false;
    if (match.stage === 'finished' && !ids.every((id) => match.revealedRoles[id] === match.roles[id])) return false;
    if (match.stage === 'proposal' && !same([...match.doneIds].sort(), Object.keys(match.proposals).sort()) || match.stage === 'opinion' && !same([...match.doneIds].sort(), Object.keys(match.opinions).sort()) || match.stage === 'approval' && !same([...match.doneIds].sort(), Object.keys(match.approvals).sort()) || match.stage === 'quest' && !same([...match.doneIds].sort(), Object.keys(match.questVotes).sort())) return false;
    return true;
  } catch { return false; }
}
