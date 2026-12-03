import test from 'node:test';
import assert from 'node:assert/strict';
import { RoomStore } from '../rooms.mjs';
import { createApp } from '../server.mjs';
import { newGame, drawCards, removeCards } from '../public/game.mjs';

test('创建与加入房间返回正确角色，快照不泄露身份令牌和未抽卡牌', () => {
  const store = new RoomStore();
  const host = store.create('主持人');
  const guest = store.join(host.code, '<玩家>');
  assert.match(host.code, /^\d{6}$/);
  assert.equal(host.snapshot.self.role, 'host');
  assert.equal(guest.snapshot.self.role, 'player');
  assert.equal(guest.snapshot.members.length, 2);
  assert.equal(guest.snapshot.game.deckCount, 45);
  assert.equal('deck' in guest.snapshot.game, false);
  assert.equal(JSON.stringify(guest.snapshot).includes(host.token), false);
  assert.equal(JSON.stringify(guest.snapshot).includes(guest.token), false);
  assert.throws(() => store.auth(host.code, 'unknown'), { status: 403 });
  const second = store.create('另一桌');
  assert.throws(() => store.action(second.code, host.token, { type: 'roll' }, 0), { status: 403 });
});

test('玩家对所有牌局操作均无权限，只有主持人可操作且能撤销', () => {
  const store = new RoomStore(); const host = store.create(); const guest = store.join(host.code);
  for (const type of ['draw', 'draw-die', 'remove', 'clear', 'roll', 'shuffle', 'reset', 'direction', 'undo']) {
    assert.throws(() => store.action(host.code, guest.token, { type }, 0), { status: 403 });
  }
  let snapshot = store.action(host.code, host.token, { type: 'draw', count: 3 }, 0);
  assert.equal(snapshot.game.table.length, 3);
  assert.throws(() => store.action(host.code, host.token, { type: 'draw' }, 0), { status: 409 });
  snapshot = store.action(host.code, host.token, { type: 'remove', ids: [snapshot.game.table[0].id] }, 1);
  assert.equal(snapshot.game.discarded.length, 1);
  assert.equal(snapshot.canUndo, true);
  snapshot = store.action(host.code, host.token, { type: 'undo' }, 2);
  assert.equal(snapshot.game.table.length, 3);
  assert.equal(snapshot.game.discarded.length, 0);
});

test('房间广播同步两人牌局及手动方向，移除牌回收同样同步', () => {
  const store = new RoomStore();
  let game = drawCards(newGame(), 44).state;
  game = removeCards(game, game.table.slice(0, 5).map((card) => card.id));
  const host = store.create('主持人', game); const guest = store.join(host.code, '玩家');
  const hostEvents = []; const guestEvents = [];
  const offHost = store.subscribe(host.code, host.token, (event) => hostEvents.push(event));
  const offGuest = store.subscribe(host.code, guest.token, (event) => guestEvents.push(event));
  store.action(host.code, host.token, { type: 'draw', count: 3 }, 0);
  const received = guestEvents.at(-1).snapshot;
  assert.equal(received.game.table.length, 42);
  assert.equal(received.game.deckCount, 3);
  assert.equal(received.game.discarded.length, 0);
  assert.deepEqual(received.game, hostEvents.at(-1).snapshot.game);
  store.action(host.code, host.token, { type: 'direction', direction: 'rtl' }, 1);
  assert.equal(guestEvents.at(-1).snapshot.game.direction, 'rtl');
  offHost();
  assert.equal(guestEvents.at(-1).snapshot.members.find((member) => member.role === 'host').online, false);
  offGuest();
});

test('玩家退出不解散房间，主持人退出通知所有玩家且身份失效', () => {
  const store = new RoomStore(); const host = store.create(); const guest = store.join(host.code);
  store.leave(host.code, guest.token);
  assert.equal(store.get(host.code).members.size, 1);
  assert.throws(() => store.auth(host.code, guest.token), { status: 403 });
  const other = store.join(host.code); const events = [];
  store.subscribe(host.code, other.token, (event) => events.push(event));
  store.leave(host.code, host.token);
  assert.equal(events.at(-1).type, 'closed');
  assert.throws(() => store.get(host.code), { status: 404 });
});

test('房间最多六人，过期清理不会占住名额', () => {
  let now = 0; const store = new RoomStore({ now: () => now, ttl: 100, maxRooms: 1 });
  const host = store.create();
  for (let i = 0; i < 5; i++) store.join(host.code);
  assert.throws(() => store.join(host.code), /已满/);
  assert.throws(() => store.create(), { status: 503 });
  now = 101;
  assert.throws(() => store.get(host.code), { status: 404 });
  assert.equal(store.create().snapshot.game.deckCount, 45);
});

test('HTTP 与实时流：加入后同步、玩家接口被拒绝、刷新恢复、退出失效', { timeout: 15000 }, async (t) => {
  const app = createApp();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.stop());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = (path, body, token) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const host = await (await post('/api/rooms', { name: '主持人' })).json();
  const guest = await (await post(`/api/rooms/${host.code}/join`, { name: '玩家' })).json();
  const controller = new AbortController();
  t.after(() => controller.abort());
  const stream = await fetch(`${base}/api/rooms/${host.code}/events`, { headers: { Authorization: `Bearer ${guest.token}` }, signal: controller.signal });
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  const reader = stream.body.getReader(); const decoder = new TextDecoder(); let buffer = '';
  async function event() {
    while (!buffer.includes('\n\n')) {
      const { value } = await reader.read(); buffer += decoder.decode(value);
    }
    const boundary = buffer.indexOf('\n\n'); const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
    return JSON.parse(frame.slice(6));
  }
  assert.equal((await event()).snapshot.self.role, 'player');
  const denied = await post(`/api/rooms/${host.code}/actions`, { action: { type: 'draw' }, revision: 0 }, guest.token);
  assert.equal(denied.status, 403);
  const draw = await post(`/api/rooms/${host.code}/actions`, { action: { type: 'draw', count: 3 }, revision: 0 }, host.token);
  assert.equal(draw.status, 200);
  assert.equal((await event()).snapshot.game.table.length, 3);
  const restored = await (await fetch(`${base}/api/rooms/${host.code}`, { headers: { Authorization: `Bearer ${host.token}` } })).json();
  assert.equal(restored.snapshot.self.role, 'host');
  assert.equal(restored.snapshot.game.table.length, 3);
  const late = await post(`/api/rooms/${host.code}/actions`, { action: { type: 'draw' }, revision: 0 }, host.token);
  assert.equal(late.status, 409);
  await post(`/api/rooms/${host.code}/leave`, {}, host.token);
  assert.equal((await event()).type, 'closed');
  assert.equal((await post(`/api/rooms/${host.code}/join`, {})).status, 404);
  assert.equal((await fetch(`${base}/%2e%2e%2frooms.mjs`)).status, 403);
});
