import test from 'node:test';
import assert from 'node:assert/strict';
import { GAME_ID, RoomClient, isValidRoomState, parseRoomCode, parseRoomInvitation, roomInviteHash } from '../public/games/tomatomato/room-client.mjs';
import { newGame, drawCards, removeCards } from '../public/games/tomatomato/game.mjs';

const clone = (value) => structuredClone(value);
const storage = () => {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) };
};

// Deterministic network double tests our protocol, independently of internet
// availability. Real Trystero discovery/crypto is checked in browser acceptance.
function network() {
  const rooms = new Map();
  let identityNumber = 0;
  const events = () => {
    const listeners = [];
    return { on: (fn) => listeners.push(fn), emit: (...args) => listeners.forEach((fn) => fn(...args)) };
  };
  const transport = {
    createUserIdentity: async () => ({ userId: String(++identityNumber).padStart(22, 'a') }),
    exportUserIdentity: (identity) => identity.userId,
    importUserIdentity: async (key) => ({ userId: key }),
    roles: (options = {}) => options,
    joinRoom(config, baseCode) {
      assert.equal(config.appId, 'ThirteenLi/Tomatomato/p2p-v1');
      const id = config.identity.userId;
      const code = baseCode.includes('~') ? baseCode : `${baseCode}~${id}`;
      const host = code.split('~')[1];
      const peers = rooms.get(code) ?? new Set();
      rooms.set(code, peers);
      const change = events(), presence = events(), joined = events(), left = events(), errors = events();
      const endpoint = { id, record: null, change, presence, joined, left, errors, name: null };
      peers.add(endpoint);
      const room = {
        getSelf: async () => ({ userId: id, roomId: code, isAdmin: id === host }),
        onError: errors.on,
        onUserJoin: joined.on,
        onUserLeave: left.on,
        onPeerJoin: joined.on,
        getUsers: () => Object.fromEntries([...peers].filter((p) => p !== endpoint).map((p) => [p.id, { peerIds: [p.id] }])),
        makeState(namespace, initial, options) {
          assert.deepEqual(options.roles, ['admin']);
          for (const peer of peers) if (peer.record) endpoint.record = peer.record;
          return {
            onChange(fn) {
              change.on(fn);
              queueMicrotask(() => {
                if (endpoint.record) fn(clone(endpoint.record), { userId: host });
                for (const peer of peers) if (peer !== endpoint) peer.joined.emit({ userId: id });
              });
            },
            async set(value) {
              if (id !== host) throw new Error('unauthorized');
              assert.equal(options.validate(value), true);
              for (const peer of peers) {
                peer.record = clone(value);
                peer.change.emit(clone(value), { userId: host });
              }
            },
          };
        },
        makeUserState() {
          return {
            getAll: () => Object.fromEntries([...peers].filter((p) => p.name).map((p) => [p.id, { name: p.name }])),
            onChange: presence.on,
            async set(value) {
              endpoint.name = value.name;
              for (const peer of peers) peer.presence.emit();
            },
          };
        },
        async leave() {
          peers.delete(endpoint);
          for (const peer of peers) peer.left.emit({ userId: id });
          if (!peers.size) rooms.delete(code);
        },
      };
      return room;
    },
  };
  return { transport };
}

function client(net, saved = storage(), joinTimeout = 1000) {
  const states = [], connections = [], closed = [], errors = [];
  const instance = new RoomClient({
    storage: saved, joinTimeout, loadTransport: async () => net.transport,
    onState: (value) => states.push(clone(value)),
    onConnection: (value) => connections.push(value),
    onClosed: (value) => closed.push(value), onError: (value) => errors.push(value),
  });
  return { instance, states, connections, closed, errors, storage: saved };
}

test('邀请链接解析且拒绝旧短号，状态校验拒绝伪造或泄露牌堆的快照', () => {
  const code = '123456~abcdefghijklmnopqrstuv';
  assert.equal(parseRoomCode(`https://game.example/#room=${code}`), code);
  assert.equal(parseRoomCode('123456'), null);
  assert.equal(parseRoomCode('bad~room'), null);
  const { deck, ...game } = newGame();
  const payload = { version: 1, revision: 0, closed: false, lastAction: null, game: { ...game, deckCount: deck.length } };
  assert.equal(isValidRoomState(payload), true);
  assert.equal(isValidRoomState({ ...payload, game: { ...payload.game, deck } }), false);
  assert.equal(isValidRoomState({ ...payload, game: { ...payload.game, deckCount: 44 } }), false);
  assert.equal(isValidRoomState({ ...payload, game: { ...payload.game, table: [deck[0], deck[0]], deckCount: 43 } }), false);
});

test('本游戏邀请包含游戏标识，兼容完整房间码、旧网址与子目录部署', () => {
  const code = '123456~abcdefghijklmnopqrstuv';
  assert.equal(GAME_ID, 'tomatomato');
  assert.equal(roomInviteHash(code), `#game=tomatomato&room=${code}`);
  for (const value of [
    code,
    `https://game.example/#room=${code}`,
    `https://game.example/index.html#room=${code}`,
    `https://game.example/Tomatomato/#room=${code}`,
    `https://game.example/Tomatomato/index.html#room=${code}`,
    `https://game.example/games/tomatomato/index.html${roomInviteHash(code)}`,
    `https://game.example/collection/games/tomatomato/index.html${roomInviteHash(code)}`,
    `https://game.example/games/collection/games/tomatomato/index.html${roomInviteHash(code)}`,
    `./games/tomatomato/index.html${roomInviteHash(code)}`,
    `#game=tomatomato&room=${code}`,
  ]) assert.equal(parseRoomCode(value), code, value);
});

test('其他游戏的标识与网址均不能作为番茄邀请，校验先于加载联机组件', async () => {
  const code = '123456~abcdefghijklmnopqrstuv';
  let loaded = false;
  const instance = new RoomClient({
    storage: storage(),
    loadTransport: async () => { loaded = true; throw new Error('不应加载'); },
  });
  for (const value of [
    `https://game.example/#game=chess&room=${code}`,
    `https://game.example/games/chess/index.html#room=${code}`,
    `https://game.example/collection/games/chess/#room=${code}`,
    `https://game.example/games/chess/index.html#game=tomatomato&room=${code}`,
    `https://game.example/games/tomatomato/index.html#game=chess&room=${code}`,
    `https://game.example/games/tomatomato/index.html?game=chess#room=${code}`,
    `https://game.example/chess.html#room=${code}`,
    `https://game.example/games/%63hess/index.html#room=${code}`,
    `#game=tomatomato&game=chess&room=${code}`,
  ]) {
    assert.equal(parseRoomCode(value), null, value);
    assert.match(parseRoomInvitation(value).error, /属于其他游戏/);
    await assert.rejects(instance.join(value, '朋友'), /属于其他游戏/);
  }
  assert.equal(loaded, false);
  assert.equal(instance.session, null);
  assert.equal(parseRoomCode(`javascript:alert(1)#room=${code}`), null);
  assert.equal(parseRoomCode(`#game=tomatomato&room=${code}&room=${code}`), null);
});

test('只有房主可操作：同步回收、骰子、方向、移除与撤销；后加入获得当前桌面', async () => {
  const net = network(), host = client(net), guest = client(net);
  let game = drawCards(newGame(), 44).state;
  game = removeCards(game, game.table.slice(0, 5).map((card) => card.id));
  await host.instance.create('房主', game);
  await guest.instance.join(host.instance.session.code, '<朋友>');
  for (const type of ['draw', 'draw-die', 'roll', 'shuffle', 'clear', 'remove', 'reset', 'direction', 'undo']) {
    await assert.rejects(guest.instance.action({ type }), /只有游戏主持人/);
  }
  await assert.rejects(guest.instance.shared.set(host.instance.payload), /unauthorized/);
  await host.instance.action({ type: 'draw', count: 3 });
  assert.equal(guest.instance.snapshot.game.table.length, 42);
  assert.equal(guest.instance.snapshot.game.deckCount, 3);
  assert.equal(guest.instance.snapshot.game.discarded.length, 0);
  assert.equal('deck' in guest.instance.snapshot.game, false);
  await host.instance.action({ type: 'roll' });
  assert.equal(guest.instance.snapshot.game.die, host.instance.session.game.die);
  await host.instance.action({ type: 'direction', direction: 'rtl' });
  await host.instance.action({ type: 'clear' });
  await host.instance.action({ type: 'undo' });
  assert.equal(guest.instance.snapshot.game.table.length, 42);
  assert.equal(guest.instance.snapshot.game.direction, 'rtl');
  const late = client(net);
  await late.instance.join(host.instance.session.code, '后来者');
  assert.deepEqual(late.instance.snapshot.game, guest.instance.snapshot.game);
  await late.instance.leave();
  await guest.instance.leave();
  await host.instance.leave();
});

test('房主刷新恢复私有牌堆和撤销，玩家刷新仍然只读，房主离线后重连继续同步', async () => {
  const net = network(), host = client(net), guest = client(net);
  await host.instance.create('房主', newGame());
  await guest.instance.join(host.instance.session.code, '朋友');
  await host.instance.action({ type: 'draw', count: 3 });
  await host.instance.action({ type: 'clear' });
  const checkpoint = clone(host.instance.session);
  await host.instance.room.leave();
  assert.equal(guest.connections.at(-1), false);
  const resumed = client(net, host.storage);
  assert.equal(await resumed.instance.resume(), true);
  assert.equal(resumed.instance.session.key, checkpoint.key);
  assert.deepEqual(resumed.instance.session.game, checkpoint.game);
  assert.equal(guest.connections.at(-1), true);
  await resumed.instance.action({ type: 'undo' });
  assert.equal(guest.instance.snapshot.game.table.length, 3);
  await guest.instance.room.leave();
  const refreshedGuest = client(net, guest.storage);
  assert.equal(await refreshedGuest.instance.resume(), true);
  assert.equal(refreshedGuest.instance.snapshot.self.role, 'player');
  assert.equal(refreshedGuest.instance.snapshot.game.table.length, 3);
  await resumed.instance.action({ type: 'draw', count: 1 });
  assert.equal(refreshedGuest.instance.snapshot.game.table.at(-1).id, checkpoint.game.deck[0].id);
  await refreshedGuest.instance.leave();
  await resumed.instance.leave();
});

test('玩家退出不影响牌局，主持人解散房间后在线玩家退出并清理恢复凭证', async () => {
  const net = network(), host = client(net), guest = client(net), other = client(net);
  await host.instance.create('房主', newGame());
  await guest.instance.join(host.instance.session.code, '朋友');
  await other.instance.join(host.instance.session.code, '另一位');
  await guest.instance.leave();
  assert.ok(host.instance.session);
  assert.ok(other.instance.session);
  await host.instance.leave();
  assert.equal(other.instance.session, null);
  assert.equal(other.instance.savedSession(), null);
  assert.match(other.closed.at(-1), /已结束/);
});

test('不存在或离线的房间超时后不保留错误身份，仍可重新开房', async () => {
  const net = network(), guest = client(net, storage(), 10);
  await assert.rejects(guest.instance.join('123456~abcdefghijklmnopqrstuv', '朋友'), /未能连接房主/);
  assert.equal(guest.instance.session, null);
  assert.equal(guest.instance.savedSession(), null);
  await guest.instance.create('自己开桌', newGame());
  assert.equal(guest.instance.snapshot.self.role, 'host');
  await guest.instance.leave();
});
