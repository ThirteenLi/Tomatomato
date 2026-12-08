import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatchUI } from '../public/games/avalon/match-ui.mjs';
import { privateView } from '../public/games/avalon/game.mjs';

const roleIds = ['assassin', 'merlin', 'percival', 'morgana', 'mordred', 'oberon', 'servant', 'servant', 'servant', 'servant'];
const players = roleIds.map((_, seat) => ({ id: `p${seat}`, name: `玩家${seat + 1}`, seat, avatar: seat }));

function snapshot(stage = 'assassination') {
  const secret = {
    players, roles: Object.fromEntries(players.map((player, index) => [player.id, roleIds[index]])),
    proposals: {}, opinions: {}, approvals: {}, questVotes: {},
  };
  const match = {
    players, stage, mission: 2, attempt: 1, leaderId: 'p0', teamSize: 4, failThreshold: 1,
    requiredIds: ['p0'], doneIds: [], initialTeams: {}, finalTeam: [], results: [], history: [],
  };
  for (const key of ['roles', 'revealedRoles']) {
    Object.defineProperty(match, key, { get() { throw new Error(`UI must not inspect ${key}`); } });
  }
  return { code: '123456~test-room', selfId: 'p0', state: { startedAt: 1, match }, privateView: privateView({ match: secret }, 'p0') };
}

function mount(value) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) elements.set(id, {
      innerHTML: '', hidden: false, firstElementChild: true,
      addEventListener(type, callback) { this[type] = callback; },
    });
    return elements.get(id);
  };
  const previousDocument = globalThis.document;
  globalThis.document = { getElementById: element, body: { classList: { toggle() {} } } };
  const sent = [];
  let current = value;
  const ui = createMatchUI({ action: (action) => sent.push(action), changed: () => ui.render(current, true) });
  const click = (selector, node) => element('match-panel').click({ target: { closest: (query) => query === selector ? node : null } });
  const pickMarkup = (id) => element('match-panel').innerHTML.match(new RegExp(`<button\\b[^>]*data-pick-player="${id}"[^>]*>[\\s\\S]*?</button>`))?.[0];
  const buttonMarkup = (type) => element('match-panel').innerHTML.match(new RegExp(`<button\\b[^>]*data-game-action="${type}"[^>]*>`))?.[0];
  ui.render(value, true);
  return {
    sent, pickMarkup, buttonMarkup,
    render(next) { current = next; ui.render(next, true); },
    pick(id) { const markup = pickMarkup(id); assert.ok(markup); click('[data-pick-player]', { dataset: { pickPlayer: id }, disabled: /\sdisabled(?:\s|>)/.test(markup) }); },
    forgePick(id) { click('[data-pick-player]', { dataset: { pickPlayer: id }, disabled: false }); },
    submit(type) { click('[data-game-action]', { dataset: { gameAction: type }, disabled: false }); },
    close() { globalThis.document = previousDocument; },
  };
}

test('刺杀只禁选私密线索中已知的邪恶同伴，奥伯伦与未知身份仍可选择', () => {
  const value = snapshot();
  value.privateView.labels.push({ playerId: 'p6', camp: 'unknown', roleId: 'morgana', text: '梅 / 莫' });
  const view = mount(value);
  try {
    assert.equal(view.pickMarkup('p0'), undefined);
    for (const id of ['p3', 'p4']) {
      assert.match(view.pickMarkup(id), /\sdisabled(?:\s|>)/);
      assert.match(view.pickMarkup(id), /known-ally/);
      assert.match(view.pickMarkup(id), /已知同伴/);
      view.forgePick(id);
      view.submit('assassinate');
      assert.deepEqual(view.sent, []);
    }
    for (const id of ['p1', 'p2', 'p5', 'p6']) assert.doesNotMatch(view.pickMarkup(id), /\sdisabled(?:\s|>)/);
    view.pick('p5');
    view.submit('assassinate');
    assert.deepEqual(view.sent, [{ type: 'assassinate', targetId: 'p5' }]);
  } finally { view.close(); }
});

test('同一刺杀阶段同步新增同伴线索后清除原选择，旧确认事件不能提交无效目标', () => {
  const value = snapshot();
  value.privateView.labels = value.privateView.labels.filter((label) => label.playerId !== 'p3');
  const view = mount(value);
  try {
    view.pick('p3');
    assert.doesNotMatch(view.buttonMarkup('assassinate'), /\sdisabled(?:\s|>)/);
    const next = { ...value, privateView: { ...value.privateView, labels: [...value.privateView.labels, { playerId: 'p3', camp: 'evil', text: '莫甘娜' }] } };
    view.render(next);
    assert.match(view.buttonMarkup('assassinate'), /\sdisabled(?:\s|>)/);
    view.submit('assassinate');
    view.forgePick('p0');
    view.submit('assassinate');
    view.forgePick('missing');
    view.submit('assassinate');
    assert.deepEqual(view.sent, []);
    view.pick('p1');
    view.submit('assassinate');
    assert.deepEqual(view.sent, [{ type: 'assassinate', targetId: 'p1' }]);
  } finally { view.close(); }
});

test('组队阶段仍可选择已知邪恶同伴，刺杀防呆不会改变组队规则', () => {
  const value = snapshot('proposal');
  value.state.match.teamSize = 2;
  const view = mount(value);
  try {
    assert.doesNotMatch(view.pickMarkup('p3'), /\sdisabled(?:\s|>)/);
    view.pick('p0');
    view.pick('p3');
    view.submit('propose');
    assert.deepEqual(view.sent, [{ type: 'propose', team: ['p0', 'p3'] }]);
  } finally { view.close(); }
});
