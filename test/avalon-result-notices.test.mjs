import test from 'node:test';
import assert from 'node:assert/strict';
import { collectResultNotices } from '../public/games/avalon/result-notices.mjs';

const players = Array.from({ length: 5 }, (_, seat) => ({ id: `p${seat}`, name: `玩家${seat + 1}`, seat, avatar: seat }));
const snapshot = (history = [], extra = {}) => ({
  code: '123456~room', state: { startedAt: 1234, match: { players, history, results: [], stage: 'proposal', mission: 0, attempt: 1, ...extra } },
});
const vote = (type, approved, attempt = 1) => ({
  type, mission: 0, attempt, leaderId: 'p0', team: ['p0', 'p1'], approved,
  votes: { p4: false, p2: true, p0: true, p3: false, p1: approved },
});

test('空大厅无结果，组队草案不产生通知，只有公开意见与正式表决被收集', () => {
  assert.deepEqual(collectResultNotices(null), []);
  assert.deepEqual(collectResultNotices({ state: {} }), []);
  const history = [{ type: 'proposals', mission: 0, attempt: 1 }, vote('opinion', true), { type: 'team', mission: 0, attempt: 1 }, vote('approval', false)];
  const notices = collectResultNotices(snapshot(history));
  assert.deepEqual(notices.map(({ type, tone }) => [type, tone]), [['opinion', 'neutral'], ['approval', 'danger']]);
  assert.equal(notices[0].yesCount, 3);
  assert.equal(notices[0].noCount, 2);
  assert.equal(notices[1].title, '表决未通过 · 发车失败');
  assert.deepEqual(notices[0].votes.map(({ playerId }) => playerId), players.map(({ id }) => id));
  assert.deepEqual(notices[0].team, players.slice(0, 2));
});

test('同任务重复发车产生不同稳定 id，票到达顺序不影响身份与展示顺序', () => {
  const history = [vote('approval', false), vote('approval', true, 2)];
  const before = collectResultNotices(snapshot(history));
  const reordered = structuredClone(history);
  for (const entry of reordered) entry.votes = Object.fromEntries(Object.entries(entry.votes).reverse());
  const after = collectResultNotices(snapshot(reordered));
  assert.deepEqual(after, before);
  assert.notEqual(before[0].id, before[1].id);
  const nextGame = snapshot(history); nextGame.state.startedAt++;
  assert.notEqual(collectResultNotices(nextGame)[0].id, before[0].id);
  const otherRoom = snapshot(history); otherRoom.code += '-another';
  assert.notEqual(collectResultNotices(otherRoom)[0].id, before[0].id);
  assert.equal(before[1].tone, 'success');
});

test('任务通知只含匿名合计，7人局第四任务正确展示两张失败门槛', () => {
  const seven = Array.from({ length: 7 }, (_, seat) => ({ id: `p${seat}`, name: `玩家${seat + 1}`, seat, avatar: seat }));
  const event = { type: 'quest', mission: 3, attempt: 2, success: true, fails: 1, team: ['p0', 'p1', 'p2', 'p3'] };
  const source = snapshot([event], {
    players: seven, results: [{ mission: 3, success: true, fails: 1, team: event.team }],
    roles: { p0: 'PRIVATE_ROLE' }, questVotes: { p0: 'PRIVATE_TASK_CARD' },
    opinions: { p0: 'PRIVATE_PENDING_OPINION' }, approvals: { p0: 'PRIVATE_PENDING_APPROVAL' },
  });
  source.privateView = { ownQuest: 'PRIVATE_OWN_CARD', roleId: 'PRIVATE_IDENTITY' };
  const notice = collectResultNotices(source)[0];
  assert.equal(notice.title, '任务成功');
  assert.equal(notice.failThreshold, 2);
  assert.equal(notice.fails, 1);
  assert.equal(notice.votes, undefined);
  assert.equal(JSON.stringify(notice).includes('PRIVATE_'), false);
  assert.equal(notice.team.length, 4);
  const failed = collectResultNotices(snapshot([{ ...event, mission: 0, success: false, fails: 1 }]))[0];
  assert.equal(failed.title, '任务失败');
  assert.equal(failed.tone, 'danger');
  assert.equal(failed.failThreshold, 1);
});

test('最终结算追加在最后且不将公开角色表混入结果通知', () => {
  const history = [vote('approval', false, 5)];
  const source = snapshot(history, { stage: 'finished', winner: 'evil', reason: 'five-rejected-teams', revealedRoles: { p0: 'merlin' } });
  const notices = collectResultNotices(source);
  assert.deepEqual(notices.map(({ type }) => type), ['approval', 'finished']);
  assert.match(notices[0].detail, /连续五次发车失败/);
  assert.equal(notices[1].title, '邪恶阵营获胜');
  assert.match(notices[1].detail, /连续五次/);
  assert.equal(notices[1].revealedRoles, undefined);
  const good = collectResultNotices(snapshot([], { stage: 'finished', winner: 'good', reason: 'assassination-missed' }))[0];
  assert.equal(good.tone, 'success');
  assert.match(good.detail, /刺杀未命中/);
});

test('早期历史缺少表决队伍时，只回溯同次组队，避免展示其他轮次的队伍', () => {
  const opinion = vote('opinion', true); delete opinion.team;
  const approval = vote('approval', true); delete approval.team;
  const otherAttempt = vote('approval', false, 2); delete otherAttempt.team;
  const notices = collectResultNotices(snapshot([
    { type: 'proposals', mission: 0, attempt: 1, leaderId: 'p0', proposals: { p0: ['p0', 'p1'] } },
    opinion,
    { type: 'team', mission: 0, attempt: 1, team: ['p1', 'p2'] },
    approval, otherAttempt,
  ]));
  assert.deepEqual(notices[0].team.map(({ id }) => id), ['p0', 'p1']);
  assert.deepEqual(notices[1].team.map(({ id }) => id), ['p1', 'p2']);
  assert.deepEqual(notices[2].team, []);
});
