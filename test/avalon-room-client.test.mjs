import test from 'node:test';
import assert from 'node:assert/strict';
import { AvalonRoomClient, APP_ID, GAME_ID, parseRoomInvitation, roomInviteHash, isValidRoomState, encodeRoomState, decodeRoomState } from '../public/games/avalon/room-client.mjs';
import { applyLobbyAction, validateLobby, validatePublicLobby } from '../public/games/avalon/lobby.mjs';
import { privateView, projectLobby } from '../public/games/avalon/game.mjs';

const clone = (value) => structuredClone(value);
function storage() {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: (key) => data.delete(key) };
}
const events = () => {
  const handlers = new Set();
  return { on: (handler) => { handlers.add(handler); return () => handlers.delete(handler); }, emit: (...args) => { for (const handler of handlers) handler(...args); } };
};

// Exercise this application's protocol with deterministic authenticated peers.
// Trystero's real discovery and WebRTC are separately checked in the browser.
function network() {
  const rooms = new Map();
  const published = [];
  const requested = [];
  const messages = [];
  let counter = 0;
  let failNext = false;
  let responseGate = null;
  let publishGate = null;
  const transport = {
    createUserIdentity: async () => ({ userId: String(++counter).padStart(22, 'a') }),
    importUserIdentity: async (key) => ({ userId: key }),
    exportUserIdentity: (identity) => identity.userId,
    roles: (options = {}) => options,
    joinRoom(config, requestedCode) {
      assert.equal(config.appId, 'ThirteenLi/Avalon/lobby-v2');
      assert.equal(config.maxUsers, 20);
      const id = config.identity.userId;
      const code = requestedCode.includes('~') ? requestedCode : `${requestedCode}~${id}`;
      const hostId = code.split('~')[1];
      const key = `${config.appId}:${code}`;
      const peers = rooms.get(key) ?? new Set();
      rooms.set(key, peers);
      const endpoint = { id, record: null, state: events(), joined: events(), left: events(), peerJoined: events(), errors: events(), actions: new Map() };
      peers.add(endpoint);
      const room = {
        getSelf: async () => ({ userId: id, roomId: code, isAdmin: id === hostId && !!config.use[0].selfAsAdmin }),
        getUsers: () => Object.fromEntries([...peers].filter((peer) => peer !== endpoint).map((peer) => [peer.id, { peerIds: [peer.id] }])),
        onError: endpoint.errors.on,
        onUserJoin: endpoint.joined.on,
        onUserLeave: endpoint.left.on,
        onPeerJoin: endpoint.peerJoined.on,
        makeState(namespace, _initial, options) {
          assert.equal(namespace, 'lobby-v2');
          assert.deepEqual(options.roles, ['admin']);
          endpoint.record = [...peers].map((peer) => peer.record).filter(Boolean).sort((a, b) => decodeRoomState(b).revision - decodeRoomState(a).revision)[0] ?? null;
          return {
            onChange(handler) {
              endpoint.state.on(handler);
              queueMicrotask(() => {
                if (endpoint.record) handler(clone(endpoint.record), { userId: hostId });
                for (const peer of peers) if (peer !== endpoint) {
                  peer.joined.emit({ userId: id });
                  peer.peerJoined.emit({ userId: id, peerId: id });
                }
              });
            },
            async set(value) {
              assert.equal(id, hostId, 'Only the authenticated admin can write');
              assert.equal(options.validate(value), true);
              assert.equal(Buffer.byteLength(JSON.stringify(value)) <= options.maxBytes, true, 'Public room projection must fit the shared-state size limit');
              if (publishGate && publishGate.predicate(value)) {
                const gate = publishGate;
                publishGate = null;
                gate.started();
                await gate.wait;
                if (gate.fail) throw new Error('延迟发布失败');
              }
              if (failNext === true || typeof failNext === 'function' && failNext(value)) { failNext = false; throw new Error('同步失败'); }
              published.push(clone(value));
              for (const peer of peers) {
                peer.record = clone(value);
                peer.state.emit(clone(value), { userId: id });
              }
            },
          };
        },
        makeAction(namespace, config = {}) {
          assert.equal(config.roles, undefined, 'Player actions must not require a role certificate');
          const handlers = { request: null, receive: null, message: null };
          endpoint.actions.set(namespace, handlers);
          return {
            onReceive(handler) { handlers.receive = handler; },
            onRequest(handler) { handlers.request = handler; },
            onMessage(handler) { handlers.message = handler; },
            async send(value) {
              assert.equal(namespace, 'lobby-eggs-v1');
              messages.push({ actorId: id, value: clone(value) });
              for (const peer of peers) if (peer !== endpoint) {
                const receiver = peer.actions.get(namespace);
                if (!receiver?.message || receiver.receive && !await receiver.receive({ byteLength: Buffer.byteLength(JSON.stringify(value)) })) continue;
                receiver.message(clone(value), { userId: id, peerId: id });
              }
            },
            async request(value, options) {
              assert.equal(config.kind, 'request');
              const target = [...peers].find((peer) => peer.id === options.target);
              const receiver = target?.actions.get(namespace);
              if (!receiver?.request) throw new Error('target unavailable');
              if (receiver.receive && !await receiver.receive({ byteLength: JSON.stringify(value).length })) throw new Error('request rejected');
              const result = clone(await receiver.request(clone(value), { userId: id, peerId: id }));
              requested.push({ actorId: id, value: clone(value), result: clone(result) });
              if (responseGate && responseGate.predicate({ actorId: id, value, result })) {
                const gate = responseGate;
                responseGate = null;
                gate.started();
                await gate.wait;
              }
              return result;
            },
          };
        },
        async leave() {
          if (!peers.delete(endpoint)) return;
          for (const peer of peers) peer.left.emit({ userId: id });
          if (!peers.size) rooms.delete(key);
        },
      };
      endpoint.room = room;
      return room;
    },
  };
  return {
    transport, published, requested, messages, failPublish: (predicate = true) => { failNext = predicate; },
    injectEgg(receiverId, value, context) {
      for (const peers of rooms.values()) for (const peer of peers) if (peer.id === receiverId) peer.actions.get('lobby-eggs-v1')?.message?.(value, context);
    },
    deferResponse(predicate) {
      let started, release;
      const ready = new Promise((resolve) => { started = resolve; });
      const wait = new Promise((resolve) => { release = resolve; });
      responseGate = { predicate, started, wait };
      return { ready, release };
    },
    deferPublish(predicate, fail = false) {
      let started, release;
      const ready = new Promise((resolve) => { started = resolve; });
      const wait = new Promise((resolve) => { release = resolve; });
      publishGate = { predicate, started, wait, fail };
      return { ready, release };
    },
  };
}

function client(net, saved = storage(), joinTimeout = 1000, options = {}) {
  const states = [], connections = [], errors = [], closed = [], interactions = [];
  const instance = new AvalonRoomClient({
    ...options, storage: saved, joinTimeout, loadTransport: async () => net.transport,
    onState: (snapshot) => states.push(clone(snapshot)),
    onConnection: (online, message) => connections.push({ online, message }),
    onError: (message) => errors.push(message), onClosed: (message) => closed.push(message),
    onInteraction: (event) => interactions.push(clone(event)),
  });
  return { instance, states, connections, errors, closed, interactions, storage: saved };
}
const profile = (name, avatar = 0) => ({ name, avatar });
const settle = () => new Promise((resolve) => setImmediate(resolve));

function channels() {
  const active = new Set();
  return () => {
    const channel = {
      onmessage: null,
      postMessage(data) { for (const other of active) if (other !== channel) queueMicrotask(() => { if (active.has(other)) other.onmessage?.({ data: clone(data) }); }); },
      close() { active.delete(channel); },
    };
    active.add(channel);
    return channel;
  };
}

async function startedRoom(playerCount = 5, specialRoles = ['merlin', 'percival', 'assassin', 'morgana']) {
  const net = network();
  const host = client(net);
  await host.instance.create(profile('房主'));
  await host.instance.action({ type: 'settings', playerCount, specialRoles });
  const players = [host];
  for (let seat = 1; seat < playerCount; seat++) {
    const guest = client(net);
    await guest.instance.join(host.instance.session.code, profile(`玩家${seat + 1}`, seat));
    await guest.instance.action({ type: 'sit', seat });
    players.push(guest);
  }
  for (const player of players) await player.instance.action({ type: 'ready', ready: true });
  await host.instance.action({ type: 'start' });
  await settle();
  return { net, host, players, byId: (id) => players.find((entry) => entry.instance.selfId === id) };
}

test('手动重连保留真人角色、已确认状态和房主进度，不广播退房或结束', async () => {
  const { net, host, players } = await startedRoom();
  const guest = players[1];
  await guest.instance.action({ type: 'confirm-identity' });
  const checkpoint = clone(host.instance.session.state);
  const guestId = guest.instance.selfId, guestRole = guest.instance.snapshot.privateView.roleId;
  assert.equal(await host.instance.reconnect(), true);
  await settle();
  assert.deepEqual(host.instance.session.state, checkpoint);
  assert.equal(await guest.instance.reconnect(), true);
  assert.equal(guest.instance.selfId, guestId);
  assert.equal(guest.instance.snapshot.privateView.roleId, guestRole);
  assert.deepEqual(guest.instance.snapshot.state.match.doneIds, [guestId]);
  assert.equal(net.published.some((value) => value.closed), false);
  assert.equal(net.requested.some(({ value }) => value.action.type === 'leave'), false);
  assert.deepEqual(host.closed, []);
  assert.deepEqual(guest.closed, []);
  await host.instance.leave();
});

test('房主重连等待已提交操作失败回滚，恢复存档不包含未成功发布的修改', async () => {
  const net = network(), host = client(net);
  await host.instance.create(profile('房主'));
  const checkpoint = clone(host.instance.session.state);
  const gate = net.deferPublish((value) => decodeRoomState(value).revision > checkpoint.revision, true);
  const failed = assert.rejects(host.instance.action({ type: 'chat', text: '未成功发出' }), /失败/);
  await gate.ready;
  const reconnect = host.instance.reconnect();
  await settle();
  gate.release();
  await failed;
  assert.equal(await reconnect, true);
  assert.deepEqual(host.instance.session.state, checkpoint);
  assert.equal(net.published.some((value) => value.closed), false);
  await host.instance.leave();
});

test('手动重连失败保留原身份可再次重试；未完成的票随房主进度恢复', async () => {
  const { net, host, players } = await startedRoom();
  const guest = players[1], guestId = guest.instance.selfId;
  const roleId = guest.instance.snapshot.privateView.roleId;
  const gate = net.deferResponse(({ actorId, value }) => actorId === guestId && value.action.type === 'confirm-identity');
  const inFlight = assert.rejects(guest.instance.action({ type: 'confirm-identity' }), /已退出/);
  await gate.ready;
  assert.equal(await guest.instance.reconnect(), true);
  gate.release();
  await inFlight;
  assert.equal(guest.instance.snapshot.state.match.doneIds.includes(guestId), true);
  await host.instance.room.leave();
  guest.instance.joinTimeout = 5;
  assert.equal(await guest.instance.reconnect(), false);
  assert.equal(guest.instance.savedSession().key, guestId);
  assert.deepEqual(guest.closed, []);
  const restored = client(net, host.storage);
  assert.equal(await restored.instance.resume(), true);
  guest.instance.joinTimeout = 1000;
  assert.equal(await guest.instance.reconnect(), true);
  assert.equal(guest.instance.selfId, guestId);
  assert.equal(guest.instance.snapshot.privateView.roleId, roleId);
  assert.equal(guest.instance.snapshot.state.match.doneIds.includes(guestId), true);
  await restored.instance.leave();
});

test('同源重复身份在连接前被阻止，关闭旧连接后可恢复，不同身份可同时加入', async () => {
  const net = network(), createChannel = channels();
  const options = { createChannel, identityCheckMs: 2 };
  const host = client(net, storage(), 1000, options);
  await host.instance.create(profile('房主'));
  const saved = JSON.stringify(host.instance.session);
  const copiedStorage = storage(); copiedStorage.setItem('avalon-room-session-v1', saved);
  const duplicate = client(net, copiedStorage, 1000, options);
  assert.equal(await duplicate.instance.resume(), false);
  assert.equal(duplicate.instance.sessionConflict, true);
  assert.equal(copiedStorage.getItem('avalon-room-session-v1'), saved);
  assert.match(duplicate.errors.at(-1), /标签页/);
  assert.equal(host.instance.snapshot.connected, true);
  const guest = client(net, storage(), 1000, options);
  await guest.instance.join(host.instance.session.code, profile('独立玩家'));
  assert.notEqual(guest.instance.selfId, host.instance.selfId);
  const room = host.instance.room;
  host.instance.forget({ clearStorage: false });
  await room.leave();
  assert.equal(await duplicate.instance.reconnect(), true);
  assert.equal(duplicate.instance.sessionConflict, false);
  assert.equal(duplicate.instance.session.key, JSON.parse(saved).key);
  await duplicate.instance.leave();
});

test('鸡蛋消息独立广播、本地回显、限频且不改变房间存档；拒绝伪造和未知目标', async (t) => {
  const net = network(), host = client(net), guest = client(net);
  await host.instance.create(profile('房主'));
  await guest.instance.join(host.instance.session.code, profile('玩家'));
  await host.instance.action({ type: 'bot-add', seat: 1 });
  await settle();
  const checkpoint = clone(host.instance.session.state), writes = net.published.length, requests = net.requested.length;
  const hostId = host.instance.selfId, guestId = guest.instance.selfId;
  let now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now);
  assert.equal(await guest.instance.sendEgg(hostId), true);
  assert.deepEqual(host.interactions, [{ senderId: guestId, targetId: hostId }]);
  assert.deepEqual(guest.interactions, host.interactions);
  assert.equal(await guest.instance.sendEgg(hostId), false);
  assert.equal(await host.instance.sendEgg(hostId), false);
  assert.equal(await host.instance.sendEgg('unknown'), false);
  assert.equal(await host.instance.sendEgg(checkpoint.bots[0].id), true);
  assert.equal(net.published.length, writes);
  assert.equal(net.requested.length, requests);
  assert.deepEqual(host.instance.session.state, checkpoint);
  assert.deepEqual(net.messages[0].value, { targetId: hostId });
  now += 79;
  assert.equal(await guest.instance.sendEgg(hostId), false);
  now += 1;
  assert.equal(await guest.instance.sendEgg(hostId), true);
  assert.deepEqual(host.interactions.at(-1), { senderId: guestId, targetId: hostId });
  assert.equal(guest.interactions.length, 3);
  net.injectEgg(hostId, { targetId: hostId, senderId: hostId }, { userId: guestId });
  net.injectEgg(hostId, { targetId: hostId }, { userId: 'unknown' });
  net.injectEgg(hostId, { targetId: 'unknown' }, { userId: guestId });
  for (let i = 0; i < 100; i++) net.injectEgg(hostId, { targetId: hostId }, { userId: guestId });
  assert.equal(host.interactions.length, 3);
  clock.mock.restore();
  await guest.instance.reconnect();
  assert.equal(await guest.instance.sendEgg(hostId), true);
  assert.equal(guest.interactions.length, 4);
  await host.instance.leave();
  assert.equal(await guest.instance.sendEgg(hostId), false);
});

test('阿瓦隆拥有独立邀请和命名空间，拒绝番茄邀请及矛盾游戏标识', () => {
  const code = '123456~abcdefghijklmnopqrstuv';
  assert.equal(APP_ID, 'ThirteenLi/Avalon/lobby-v2');
  assert.equal(GAME_ID, 'avalon');
  assert.equal(roomInviteHash(code), `#game=avalon&room=${code}`);
  for (const value of [
    code,
    `https://example.com/#game=avalon&room=${code}`,
    `https://example.com/games/avalon/index.html#room=${code}`,
    `https://example.com/games/collection/games/avalon/index.html${roomInviteHash(code)}`,
  ]) assert.equal(parseRoomInvitation(value).code, code, value);
  for (const value of [
    `https://example.com/#room=${code}`,
    `https://example.com/games/tomatomato/index.html#room=${code}`,
    `https://example.com/games/avalon/index.html#game=tomatomato&room=${code}`,
    `https://example.com/games/tomatomato/index.html#game=avalon&room=${code}`,
    `#game=avalon&game=tomatomato&room=${code}`,
  ]) {
    assert.equal(parseRoomInvitation(value).code, null, value);
    assert.match(parseRoomInvitation(value).error, /其他游戏/);
  }
  assert.equal(parseRoomInvitation(`javascript:alert(1)#game=avalon&room=${code}`).code, null);
  assert.equal(parseRoomInvitation(`https://example.com/#game=avalon&room=${code}&room=${code}`).code, null);
});

test('单人可真实创建房间与测试开局，主持人重置后恢复准备状态', async () => {
  const host = client(network());
  await host.instance.create(profile('梅林', 3));
  assert.equal(host.instance.snapshot.connected, true);
  assert.equal(validatePublicLobby(host.instance.snapshot.state), true);
  assert.equal(host.instance.snapshot.state.seats[0].playerId, host.instance.selfId);
  await host.instance.action({ type: 'start' });
  await settle();
  assert.equal(host.instance.snapshot.state.phase, 'started');
  assert.equal(host.instance.snapshot.state.solo, true);
  await host.instance.action({ type: 'reset' });
  assert.equal(host.instance.snapshot.state.phase, 'waiting');
  await host.instance.leave();
  assert.equal(host.instance.savedSession(), null);
});

test('玩家入座操作由房主按身份串行裁决，抢同一座位只有一人成功', async () => {
  const net = network();
  const host = client(net), first = client(net), second = client(net);
  await host.instance.create(profile('房主'));
  const code = host.instance.session.code;
  await first.instance.join(code, profile('狐狸', 1));
  await second.instance.join(code, profile('小熊', 2));
  assert.equal(host.instance.snapshot.state.members.length, 3);
  const outcomes = await Promise.allSettled([
    first.instance.action({ type: 'sit', seat: 1, actorId: host.instance.selfId }),
    second.instance.action({ type: 'sit', seat: 1 }),
  ]);
  assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter((result) => result.status === 'rejected').length, 1);
  const occupants = host.instance.snapshot.state.seats.filter((seat) => seat.playerId);
  assert.equal(occupants.length, 2);
  assert.equal(occupants[0].playerId, host.instance.selfId);
  await assert.rejects(first.instance.action({ type: 'settings', playerCount: 10, specialRoles: ['merlin', 'assassin'] }), /房主/);
  await assert.rejects(first.instance.action({ type: 'start' }), /房主/);
  await first.instance.action({ type: 'profile', profile: { name: '新昵称', avatar: 8, id: host.instance.selfId } });
  assert.equal(host.instance.snapshot.state.members.find((member) => member.id === first.instance.selfId).name, '新昵称');
  assert.equal(host.instance.snapshot.state.members.find((member) => member.id === host.instance.selfId).name, '房主');
  await first.instance.action({ type: 'chat', text: '<b>大家好</b>' });
  await settle();
  const message = second.instance.snapshot.state.chat.at(-1);
  assert.equal(message.playerId, first.instance.selfId);
  assert.equal(message.text, '<b>大家好</b>');
  await first.instance.leave();
  assert.equal(host.instance.snapshot.state.members.some((member) => member.id === first.instance.selfId), false);
  await host.instance.leave();
  assert.equal(second.instance.session, null);
  assert.match(second.closed.at(-1), /结束房间/);
});

test('多人开始必须满员且全部在线准备，改设置会取消准备', async () => {
  const net = network();
  const host = client(net);
  await host.instance.create(profile('房主'));
  const guests = [];
  for (let i = 0; i < 4; i++) {
    const guest = client(net);
    await guest.instance.join(host.instance.session.code, profile(`玩家${i + 2}`, i + 1));
    await guest.instance.action({ type: 'sit', seat: i + 1 });
    guests.push(guest);
  }
  await assert.rejects(host.instance.action({ type: 'start' }), /准备/);
  await host.instance.action({ type: 'ready', ready: true });
  for (const guest of guests) await guest.instance.action({ type: 'ready', ready: true });
  await host.instance.action({ type: 'settings', playerCount: 5, specialRoles: ['merlin', 'percival', 'assassin', 'morgana'] });
  assert.equal(host.instance.snapshot.state.seats.some((seat) => seat.ready), false);
  await assert.rejects(host.instance.action({ type: 'start' }), /准备/);
  await host.instance.action({ type: 'ready', ready: true });
  for (const guest of guests) await guest.instance.action({ type: 'ready', ready: true });
  await guests[3].instance.room.leave();
  await assert.rejects(host.instance.action({ type: 'start' }), /离线|准备/);
  const returned = client(net, guests[3].storage);
  assert.equal(await returned.instance.resume(), true);
  assert.equal(returned.instance.snapshot.state.seats[4].playerId, returned.instance.selfId);
  await returned.instance.action({ type: 'ready', ready: true });
  await host.instance.action({ type: 'start' });
  await settle();
  assert.equal(host.instance.snapshot.state.phase, 'started');
  assert.equal(returned.instance.snapshot.state.solo, false);
  for (const guest of guests.slice(0, 3)) assert.equal(guest.instance.snapshot.state.phase, 'started');
  await host.instance.leave();
});

test('主持人刷新保留配置、座位、聊天和身份，离线时玩家等待且不能改房间', async () => {
  const net = network();
  const host = client(net), guest = client(net);
  await host.instance.create(profile('主持人', 5));
  await guest.instance.join(host.instance.session.code, profile('玩家', 6));
  await guest.instance.action({ type: 'sit', seat: 2 });
  await host.instance.action({ type: 'chat', text: '请入座' });
  const checkpoint = clone(host.instance.session);
  await host.instance.room.leave();
  assert.equal(guest.instance.snapshot.connected, false);
  await assert.rejects(guest.instance.action({ type: 'chat', text: '等待房主' }), /房主暂时离线/);
  const restored = client(net, host.storage);
  assert.equal(await restored.instance.resume(), true);
  assert.equal(restored.instance.session.key, checkpoint.key);
  assert.deepEqual(restored.instance.snapshot.state, projectLobby(checkpoint.state));
  assert.equal(guest.instance.snapshot.connected, true);
  await guest.instance.action({ type: 'chat', text: '房主回来了' });
  assert.equal(restored.instance.snapshot.state.chat.at(-1).text, '房主回来了');
  await restored.instance.leave();
});

test('错误邀请不加载联机库；初始化与离线房间均有超时，并清理恢复凭证', async () => {
  let loaded = false;
  const bad = new AvalonRoomClient({ loadTransport: async () => { loaded = true; throw new Error('不应加载'); } });
  await assert.rejects(bad.join('https://example.com/#game=tomatomato&room=123456~abcdefghijklmnopqrstuv', profile('玩家')), /其他游戏/);
  assert.equal(loaded, false);
  const stalled = new AvalonRoomClient({ storage: storage(), joinTimeout: 10, loadTransport: () => new Promise(() => {}) });
  await assert.rejects(stalled.create(profile('房主')), /连接超时/);
  assert.equal(stalled.session, null);
  assert.equal(stalled.connecting, false);
  const missing = client(network(), storage(), 10);
  await assert.rejects(missing.instance.join('123456~abcdefghijklmnopqrstuv', profile('玩家')), /连接超时/);
  assert.equal(missing.instance.session, null);
  assert.equal(missing.instance.savedSession(), null);
  assert.equal(isValidRoomState({ version: 2, closed: false, state: { phase: 'waiting' } }), false);
});

test('发布失败的聊天、配置与开局不会写入存档或混入下一次成功操作', async () => {
  const net = network();
  const host = client(net);
  await host.instance.create(profile('房主'));
  const checkpoint = clone(host.instance.session.state);
  for (const action of [
    { type: 'chat', text: '不应保存的消息' },
    { type: 'settings', playerCount: 10, specialRoles: ['merlin', 'assassin'] },
    { type: 'bot-add', seat: 1 },
    { type: 'bot-fill' },
    { type: 'start' },
  ]) {
    net.failPublish();
    await assert.rejects(host.instance.action(action), /同步失败/);
    assert.deepEqual(host.instance.snapshot.state, checkpoint);
    assert.deepEqual(host.instance.session.state, checkpoint);
    assert.deepEqual(host.instance.savedSession().state, checkpoint);
  }
  await host.instance.action({ type: 'chat', text: '成功的消息' });
  assert.equal(host.instance.snapshot.state.chat.at(-1).text, '成功的消息');
  assert.equal(host.instance.snapshot.state.settings.playerCount, 5);
  assert.equal(host.instance.snapshot.state.phase, 'waiting');
  assert.equal(host.instance.snapshot.state.revision, checkpoint.revision + 1);
  assert.equal(host.instance.snapshot.state.chat.some((entry) => entry.text === '不应保存的消息'), false);
  await host.instance.leave();
});

test('收到共享状态后注册失败不会向界面报告已加入房间', async () => {
  const net = network();
  const host = client(net), guest = client(net);
  await host.instance.create(profile('房主'));
  // The guest receives the existing authoritative state first, then its join
  // request fails when the host cannot publish the new member registration.
  net.failPublish((value) => value.state.members.length > 1);
  await assert.rejects(guest.instance.join(host.instance.session.code, profile('尚未加入')), /同步失败/);
  assert.equal(guest.states.length, 0);
  assert.equal(guest.instance.session, null);
  assert.equal(guest.instance.snapshot, null);
  assert.equal(guest.instance.savedSession(), null);
  assert.equal(host.instance.snapshot.state.members.length, 1);
  await host.instance.leave();
});

test('身份只发给对应的认证玩家，公共状态与旁观者始终没有隐藏角色表', async () => {
  const { net, host, players } = await startedRoom();
  const authority = host.instance.session.state;
  assert.equal(validateLobby(authority), true);
  for (const player of players) {
    const { snapshot, selfId } = player.instance;
    assert.equal(validatePublicLobby(snapshot.state), true);
    assert.deepEqual(snapshot.privateView, privateView(authority, selfId));
    assert.equal(snapshot.state.match.roles, undefined);
    assert.equal(snapshot.state.match.approvals, undefined);
    assert.equal(snapshot.state.match.questVotes, undefined);
  }
  const observer = client(net);
  await observer.instance.join(host.instance.session.code, profile('旁观者', 15));
  assert.equal(observer.instance.snapshot.privateView.roleId, null);
  assert.deepEqual(observer.instance.snapshot.privateView.labels, []);
  await assert.rejects(observer.instance.action({ type: 'confirm-identity' }), /旁观/);
  for (const envelope of net.published) {
    const match = decodeRoomState(envelope).match;
    if (!match) continue;
    for (const key of ['roles', 'proposals', 'opinions', 'approvals', 'questVotes']) assert.equal(Object.hasOwn(match, key), false);
    assert.equal(match.revealedRoles, null);
  }
  const guest = players[1].instance;
  const revision = host.instance.session.state.revision;
  const spoofed = await guest.requests.request({ id: 'spoofed-view', action: { type: 'private-view', playerId: host.instance.selfId } }, { target: host.instance.selfId, timeoutMs: 100 });
  assert.equal(spoofed.ok, false);
  assert.match(spoofed.error, /自己/);
  const authenticated = await guest.requests.request({ id: 'own-view', actorId: host.instance.selfId, action: { type: 'private-view' } }, { target: host.instance.selfId, timeoutMs: 100 });
  assert.deepEqual(authenticated.privateView, privateView(host.instance.session.state, guest.selfId));
  assert.equal(host.instance.session.state.revision, revision, 'Reading private information does not mutate the lobby');
  await host.instance.leave();
});

test('刷新和重连保留本人的身份，待决票只返回投票者自己', async () => {
  const { net, host, players, byId } = await startedRoom();
  for (const player of players) await player.instance.action({ type: 'confirm-identity' });
  let match = host.instance.snapshot.state.match;
  const team = match.players.slice(0, match.teamSize).map((player) => player.id);
  await byId(match.leaderId).instance.action({ type: 'propose', team });
  for (const player of players) await player.instance.action({ type: 'opinion', approve: true });
  match = host.instance.snapshot.state.match;
  await byId(match.leaderId).instance.action({ type: 'finalize-team', team });
  const voter = players[1];
  const ownRole = voter.instance.snapshot.privateView.roleId;
  await voter.instance.action({ type: 'approve', approve: false });
  await settle();
  assert.equal(voter.instance.snapshot.privateView.ownApproval, false);
  assert.equal(host.instance.snapshot.state.match.doneIds.includes(voter.instance.selfId), true);
  assert.equal(host.instance.snapshot.state.match.history.some((entry) => entry.type === 'approval'), false);
  assert.equal(host.instance.snapshot.privateView.ownApproval, null);
  assert.equal(players[2].instance.snapshot.privateView.ownApproval, null);
  const voterId = voter.instance.selfId;
  await voter.instance.leave();
  assert.equal(voter.instance.session, null);
  assert.equal(voter.instance.savedSession().key, voterId);
  const resumed = client(net, voter.storage);
  assert.equal(await resumed.instance.resume(), true);
  assert.equal(resumed.instance.selfId, voterId);
  assert.equal(resumed.instance.snapshot.privateView.roleId, ownRole);
  assert.equal(resumed.instance.snapshot.privateView.ownApproval, false);
  assert.equal(resumed.instance.snapshot.state.match.doneIds.includes(voterId), true);
  await assert.rejects(resumed.instance.action({ type: 'approve', approve: true }), /已经/);
  for (const player of players.filter((entry) => entry !== voter)) await player.instance.action({ type: 'approve', approve: true });
  await settle();
  assert.equal(resumed.instance.snapshot.state.match.stage, 'quest');
  assert.equal(resumed.instance.snapshot.state.match.history.find((entry) => entry.type === 'approval').votes[voterId], false);
  const questVoter = players.find((entry) => team.includes(entry.instance.selfId) && entry !== voter) ?? resumed;
  await questVoter.instance.action({ type: 'quest', vote: 'success' });
  assert.equal(questVoter.instance.snapshot.privateView.ownQuest, 'success');
  for (const player of players.filter((entry) => entry !== voter && entry !== questVoter)) assert.equal(player.instance.snapshot.privateView.ownQuest, null);
  assert.equal(host.instance.snapshot.state.match.questVotes, undefined);
  assert.equal(host.instance.snapshot.state.match.history.some((entry) => entry.type === 'quest'), false);
  await host.instance.leave();
});

test('旧版无流程的开局存档安全返回准备区，等待区存档直接升级', async () => {
  const net = network();
  const original = client(net);
  await original.instance.create(profile('旧房主'));
  const saved = clone(original.instance.session);
  delete saved.state.match;
  original.storage.setItem('avalon-room-session-v1', JSON.stringify(saved));
  const waiting = original.instance.savedSession();
  assert.equal(waiting.state.match, null);
  saved.state.phase = 'started'; saved.state.solo = true; saved.state.startedAt = Date.now();
  saved.state.seats[0].ready = true;
  original.storage.setItem('avalon-room-session-v1', JSON.stringify(saved));
  await original.instance.room.leave();
  const upgraded = client(net, original.storage);
  assert.equal(await upgraded.instance.resume(), true);
  assert.equal(upgraded.instance.snapshot.state.phase, 'waiting');
  assert.equal(upgraded.instance.snapshot.state.match, null);
  assert.equal(upgraded.instance.snapshot.state.seats.some((seat) => seat.ready), false);
  await upgraded.instance.leave();
});

test('最长十人对局与完整中文聊天可无损传输，压缩格式仍严格隔离秘密', async () => {
  const { host, players } = await startedRoom(10, ['merlin', 'percival', 'assassin', 'morgana', 'mordred', 'oberon']);
  let state = clone(host.instance.session.state);
  const onlineIds = players.map((entry) => entry.instance.selfId);
  const act = (actorId, action) => { state = applyLobbyAction(state, actorId, action, onlineIds); };
  for (const id of onlineIds) act(id, { type: 'confirm-identity' });
  for (let mission = 0; mission < 5; mission++) {
    for (let attempt = 1; attempt <= 5; attempt++) {
      const match = state.match;
      const evilIds = onlineIds.filter((id) => ['assassin', 'morgana', 'mordred', 'oberon', 'minion'].includes(match.roles[id]));
      const team = [...evilIds, ...onlineIds.filter((id) => !evilIds.includes(id))].slice(0, match.teamSize);
      act(match.leaderId, { type: 'propose', team });
      for (const id of onlineIds) act(id, { type: 'opinion', approve: false });
      act(match.leaderId, { type: 'finalize-team', team });
      for (const id of onlineIds) act(id, { type: 'approve', approve: attempt === 5 });
      if (attempt < 5) continue;
      // Alternate outcomes to reach all five missions without early victory.
      let fails = mission % 2 === 1 ? state.match.failThreshold : 0;
      for (const id of team) {
        const evil = ['assassin', 'morgana', 'mordred', 'oberon', 'minion'].includes(state.match.roles[id]);
        const vote = evil && fails > 0 ? (fails--, 'fail') : 'success';
        act(id, { type: 'quest', vote });
      }
      assert.equal(state.match.stage, 'result');
      for (const id of onlineIds) act(id, { type: 'confirm-result' });
    }
  }
  if (state.match.stage === 'assassination') {
    const assassin = onlineIds.find((id) => state.match.roles[id] === 'assassin');
    act(assassin, { type: 'assassinate', targetId: onlineIds.find((id) => id !== assassin) });
  }
  assert.equal(state.match.history.length, 106);
  for (const id of onlineIds) act(id, { type: 'profile', profile: profile('最长十六字符昵称最长十六字符名') });
  for (let index = 0; index < 10; index++) act(`spectator-${index}`.padEnd(22, 'x'), { type: 'join', profile: profile('旁观者十六字昵称旁观者十六字名') });
  for (let index = 0; index < 80; index++) act(onlineIds[0], { type: 'chat', text: `${String(index).padStart(2, '0')}${'中文聊天'.repeat(49)}中中` });
  const publicState = projectLobby(state);
  const envelope = encodeRoomState(publicState);
  assert.equal(validatePublicLobby(publicState), true);
  assert.equal(Boolean(envelope.packed), true);
  assert.equal(Buffer.byteLength(JSON.stringify({ version: 2, closed: false, state: publicState })) > 65536, true);
  assert.equal(Buffer.byteLength(JSON.stringify(envelope)) < 65536, true, `wire=${Buffer.byteLength(JSON.stringify(envelope))}`);
  assert.deepEqual(decodeRoomState(envelope), publicState);
  assert.equal(isValidRoomState(envelope), true);
  assert.equal(isValidRoomState(encodeRoomState(state)), false, 'Packing never turns an authoritative secret state into a valid broadcast');
  const corrupt = clone(envelope);
  corrupt.packed.tree = [-3, 999999, null];
  assert.equal(isValidRoomState(corrupt), false);
  await host.instance.leave();
});

test('较慢的身份响应不会覆盖更新的对局，房主刷新可恢复秘密与未完成的屏障', async () => {
  const { net, host, players } = await startedRoom();
  const guest = players[1];
  const gate = net.deferResponse(({ actorId, value }) => actorId === guest.instance.selfId && value.action.type === 'private-view');
  await host.instance.action({ type: 'confirm-identity' });
  await gate.ready;
  await host.instance.action({ type: 'chat', text: '新于慢响应的状态' });
  gate.release();
  await settle();
  assert.equal(guest.instance.snapshot.state.revision, host.instance.snapshot.state.revision);
  assert.equal(guest.instance.snapshot.state.chat.at(-1).text, '新于慢响应的状态');
  assert.deepEqual(guest.instance.snapshot.privateView, privateView(host.instance.session.state, guest.instance.selfId));
  await guest.instance.action({ type: 'confirm-identity' });
  const authoritative = clone(host.instance.session.state);
  await host.instance.room.leave();
  assert.equal(guest.instance.snapshot.connected, false);
  const restored = client(net, host.storage);
  assert.equal(await restored.instance.resume(), true);
  await settle();
  assert.deepEqual(restored.instance.session.state, authoritative);
  assert.deepEqual(restored.instance.snapshot.state, projectLobby(authoritative));
  assert.deepEqual(restored.instance.snapshot.privateView, privateView(authoritative, host.instance.selfId));
  assert.equal(restored.instance.snapshot.state.match.doneIds.includes(guest.instance.selfId), true);
  assert.equal(guest.instance.snapshot.connected, true);
  for (const player of players.slice(2)) await player.instance.action({ type: 'confirm-identity' });
  await settle();
  assert.equal(restored.instance.snapshot.state.match.stage, 'proposal');
  assert.equal(guest.instance.snapshot.state.match.stage, 'proposal');
  await restored.instance.leave();
});

test('已退出房间的延迟发布成功或失败都不会污染后来创建的房间', async () => {
  for (const fail of [false, true]) {
    const net = network();
    const host = client(net);
    await host.instance.create(profile('旧房主'));
    const gate = net.deferPublish((value) => decodeRoomState(value).chat.at(-1).text === '过期聊天', fail);
    const pending = host.instance.action({ type: 'chat', text: '过期聊天' });
    const rejected = assert.rejects(pending, /房间已退出|延迟发布失败/);
    await gate.ready;
    host.instance.close('取消旧房间');
    await host.instance.create(profile('新房主'));
    const checkpoint = clone(host.instance.snapshot);
    gate.release();
    await rejected;
    assert.deepEqual(host.instance.snapshot, checkpoint);
    assert.deepEqual(host.instance.savedSession().state, host.instance.session.state);
    assert.equal(host.instance.snapshot.state.chat.some((entry) => entry.text === '过期聊天'), false);
    await host.instance.leave();
  }
});

test('压缩输入拒绝未知字段、重复键、坏索引与过深树，解码不会污染原型或修改输入', async () => {
  const host = client(network());
  await host.instance.create(profile('房主'));
  const publicState = clone(host.instance.snapshot.state);
  assert.equal(isValidRoomState({ version: 2, closed: false, state: publicState, roles: { secret: 'merlin' } }), false);
  const strings = ['__proto__', 'polluted', 'constructor'];
  const value = { version: 2, closed: false, packed: { strings, shapes: [[0], [1]], tree: [-3, 0, [-3, 1, true]] } };
  const before = clone(value);
  const decoded = decodeRoomState(value);
  assert.equal(Object.getPrototypeOf(decoded), Object.prototype);
  assert.equal(Object.hasOwn(decoded, '__proto__'), true);
  assert.equal(decoded.__proto__.polluted, true);
  assert.equal({}.polluted, undefined);
  assert.deepEqual(value, before);
  assert.equal(isValidRoomState(value), false);
  const duplicate = clone(value); duplicate.packed.shapes = [[0, 0]]; duplicate.packed.tree = [-3, 0, null, null];
  assert.throws(() => decodeRoomState(duplicate), /重复/);
  const unknown = clone(value); unknown.packed.extra = { secrets: true };
  assert.throws(() => decodeRoomState(unknown), /格式/);
  const index = clone(value); index.packed.shapes = [[999999]];
  assert.throws(() => decodeRoomState(index), /索引/);
  const deep = clone(value); deep.packed.tree = true;
  for (let depth = 0; depth < 22; depth++) deep.packed.tree = [-2, deep.packed.tree];
  assert.throws(() => decodeRoomState(deep), /过大/);
  await host.instance.leave();
});

test('房主暂时离线导致恢复超时也保留本局身份，稍后仍可原身份恢复', async () => {
  const { net, host, players } = await startedRoom();
  const guest = players[1];
  const guestId = guest.instance.selfId;
  const roleId = guest.instance.snapshot.privateView.roleId;
  await guest.instance.leave();
  await host.instance.room.leave();
  const retrying = client(net, guest.storage, 10);
  assert.equal(await retrying.instance.resume(), false);
  assert.equal(retrying.instance.session, null);
  assert.equal(retrying.instance.savedSession().key, guestId);
  const restored = client(net, host.storage);
  assert.equal(await restored.instance.resume(), true);
  assert.equal(await retrying.instance.resume(), true);
  assert.equal(retrying.instance.selfId, guestId);
  assert.equal(retrying.instance.snapshot.privateView.roleId, roleId);
  await restored.instance.leave();
});

test('已有流程的旧存档缺少机器人列表时补空列表，恢复后仍能开始并发放身份', async () => {
  const net = network();
  const original = client(net);
  await original.instance.create(profile('旧房主'));
  const saved = clone(original.instance.session);
  delete saved.state.bots;
  original.storage.setItem('avalon-room-session-v1', JSON.stringify(saved));
  assert.deepEqual(original.instance.savedSession().state.bots, []);
  await original.instance.room.leave();
  const restored = client(net, original.storage);
  assert.equal(await restored.instance.resume(), true);
  await restored.instance.action({ type: 'start' });
  assert.equal(restored.instance.snapshot.state.match.stage, 'identity');
  assert.ok(restored.instance.snapshot.privateView.roleId);
  const matchCheckpoint = clone(restored.instance.session);
  delete matchCheckpoint.state.bots;
  restored.storage.setItem('avalon-room-session-v1', JSON.stringify(matchCheckpoint));
  await restored.instance.room.leave();
  const active = client(net, restored.storage);
  assert.equal(await active.instance.resume(), true);
  assert.equal(active.instance.snapshot.state.match.stage, 'identity');
  assert.deepEqual(active.instance.session.state.match.roles, matchCheckpoint.state.match.roles);
  assert.deepEqual(active.instance.snapshot.state.bots, []);
  await active.instance.leave();
});

test('房主补齐机器人与真人混合开局，私有身份不外泄且机器人自动推进到完整结算', async () => {
  const net = network();
  const host = client(net), guest = client(net), observer = client(net);
  await host.instance.create(profile('房主'));
  await guest.instance.join(host.instance.session.code, profile('真人玩家', 1));
  await guest.instance.action({ type: 'sit', seat: 1 });
  await host.instance.action({ type: 'bot-add', seat: 2 });
  await settle();
  assert.equal(guest.instance.snapshot.state.bots.length, 1);
  assert.equal(guest.instance.snapshot.state.seats[2].playerId, host.instance.snapshot.state.bots[0].id);
  await assert.rejects(guest.instance.action({ type: 'bot-remove', seat: 2 }), /房主/);
  await assert.rejects(guest.instance.action({ type: 'bot-fill' }), /房主/);
  await host.instance.action({ type: 'bot-remove', seat: 2 });
  await host.instance.action({ type: 'bot-fill' });
  await settle();
  assert.equal(host.instance.snapshot.state.bots.length, 3);
  assert.deepEqual(guest.instance.snapshot.state.bots, host.instance.snapshot.state.bots);
  assert.equal(host.instance.onlineIds().some((id) => host.instance.snapshot.state.bots.some((bot) => bot.id === id)), false);
  await assert.rejects(host.instance.action({ type: 'start' }), /准备/);
  await host.instance.action({ type: 'ready', ready: true });
  await guest.instance.action({ type: 'ready', ready: true });
  await host.instance.action({ type: 'start' });
  await settle();
  assert.equal(host.instance.snapshot.state.solo, false);
  assert.equal(guest.instance.snapshot.state.match.stage, 'identity');
  assert.equal(guest.instance.snapshot.state.match.players.filter((player) => player.bot).length, 3);
  assert.equal(guest.instance.snapshot.state.match.doneIds.length, 3);
  const botId = host.instance.snapshot.state.bots[0].id;
  const impersonated = await host.instance.handleRequest({ id: 'bot-impersonation', action: { type: 'confirm-identity' } }, botId);
  assert.equal(impersonated.ok, false);
  const spoofedView = await guest.instance.requests.request({ id: 'spoof-robot-view', actorId: botId, action: { type: 'private-view' } }, { target: host.instance.selfId, timeoutMs: 100 });
  assert.deepEqual(spoofedView.privateView, guest.instance.snapshot.privateView);
  await assert.rejects(host.instance.action({ type: 'bot-clear' }), /开始|锁定/);
  await observer.instance.join(host.instance.session.code, profile('旁观', 2));
  assert.equal(observer.instance.snapshot.privateView.roleId, null);
  assert.equal(observer.instance.snapshot.state.match.roles, undefined);
  const humans = [host, guest];
  for (let step = 0; step < 100 && host.instance.snapshot.state.match.stage !== 'finished'; step++) {
    const match = host.instance.snapshot.state.match;
    const human = humans.find((entry) => match.requiredIds.includes(entry.instance.selfId) && !match.doneIds.includes(entry.instance.selfId));
    assert.ok(human, `bots should leave a human action or finish, stage=${match.stage}`);
    const type = match.stage;
    const team = match.players.slice(0, match.teamSize).map((player) => player.id);
    const actions = {
      identity: { type: 'confirm-identity' },
      proposal: { type: 'propose', team },
      opinion: { type: 'opinion', approve: true },
      team: { type: 'finalize-team', team },
      approval: { type: 'approve', approve: true },
      quest: { type: 'quest', vote: 'success' },
      result: { type: 'confirm-result' },
      assassination: { type: 'assassinate', targetId: match.players.find((player) => player.id !== human.instance.selfId).id },
    };
    await human.instance.action(actions[type]);
    await settle();
    for (const viewer of [...humans, observer]) {
      assert.equal(validatePublicLobby(viewer.instance.snapshot.state), true);
      assert.equal(viewer.instance.snapshot.state.match.questVotes, undefined);
      assert.equal(viewer.instance.snapshot.state.match.roles, undefined);
    }
  }
  assert.equal(host.instance.snapshot.state.match.stage, 'finished');
  assert.equal(guest.instance.snapshot.state.match.stage, 'finished');
  assert.ok(host.instance.snapshot.state.match.history.some((entry) => entry.type === 'proposals'));
  assert.ok(host.instance.snapshot.state.match.history.some((entry) => entry.type === 'approval'));
  assert.ok(host.instance.snapshot.state.match.history.some((entry) => entry.type === 'quest'));
  for (const envelope of net.published) {
    const match = decodeRoomState(envelope).match;
    if (match && match.stage !== 'finished') assert.equal(match.revealedRoles, null);
  }
  await host.instance.action({ type: 'reset' });
  await host.instance.action({ type: 'bot-clear' });
  assert.equal(host.instance.snapshot.state.bots.length, 0);
  assert.equal(host.instance.snapshot.state.seats.filter((seat) => seat.playerId).length, 2);
  await host.instance.leave();
});

test('显式机器人房间由房主刷新恢复机器人座位、秘密角色和已操作标记', async () => {
  const net = network();
  const host = client(net), guest = client(net);
  await host.instance.create(profile('房主'));
  await guest.instance.join(host.instance.session.code, profile('玩家', 1));
  await guest.instance.action({ type: 'sit', seat: 1 });
  await host.instance.action({ type: 'bot-fill' });
  await host.instance.action({ type: 'ready', ready: true });
  await guest.instance.action({ type: 'ready', ready: true });
  await host.instance.action({ type: 'start' });
  await guest.instance.action({ type: 'confirm-identity' });
  const checkpoint = clone(host.instance.session.state);
  const roleId = guest.instance.snapshot.privateView.roleId;
  await host.instance.room.leave();
  const restored = client(net, host.storage);
  assert.equal(await restored.instance.resume(), true);
  await settle();
  assert.deepEqual(restored.instance.session.state, checkpoint);
  assert.deepEqual(restored.instance.snapshot.state.bots, checkpoint.bots);
  assert.equal(guest.instance.snapshot.privateView.roleId, roleId);
  assert.equal(guest.instance.snapshot.state.match.doneIds.length, 4);
  await restored.instance.action({ type: 'confirm-identity' });
  await settle();
  assert.ok(['proposal', 'opinion'].includes(restored.instance.snapshot.state.match.stage));
  assert.equal(guest.instance.snapshot.state.match.stage, restored.instance.snapshot.state.match.stage);
  await restored.instance.leave();
});

test('混合机器人对局重开重新同步私有身份、清空已投票值，并在房主刷新后继续身份确认', async () => {
  const net = network();
  const host = client(net), guest = client(net);
  await host.instance.create(profile('房主'));
  await guest.instance.join(host.instance.session.code, profile('玩家', 1));
  await guest.instance.action({ type: 'sit', seat: 1 });
  await host.instance.action({ type: 'bot-fill' });
  await host.instance.action({ type: 'ready', ready: true });
  await guest.instance.action({ type: 'ready', ready: true });
  await host.instance.action({ type: 'start' });
  const humans = [host, guest];
  for (let step = 0; step < 10 && host.instance.snapshot.state.match.stage !== 'approval'; step++) {
    const match = host.instance.snapshot.state.match;
    const human = humans.find((entry) => match.requiredIds.includes(entry.instance.selfId) && !match.doneIds.includes(entry.instance.selfId));
    assert.ok(human, `robots should leave an outstanding human action, stage=${match.stage}`);
    const team = match.players.slice(0, match.teamSize).map((player) => player.id);
    const actions = {
      identity: { type: 'confirm-identity' },
      proposal: { type: 'propose', team },
      opinion: { type: 'opinion', approve: true },
      team: { type: 'finalize-team', team },
    };
    await human.instance.action(actions[match.stage]);
    await settle();
  }
  assert.equal(host.instance.snapshot.state.match.stage, 'approval');
  await host.instance.action({ type: 'approve', approve: false });
  await settle();
  assert.equal(host.instance.snapshot.privateView.ownApproval, false);
  assert.ok(host.instance.snapshot.state.match.history.length > 0);
  const old = clone(host.instance.session.state);
  await assert.rejects(guest.instance.action({ type: 'restart' }), /只有房主/);
  assert.equal(host.instance.snapshot.state.revision, old.revision);
  await host.instance.action({ type: 'restart' });
  await settle();
  const redealt = clone(host.instance.session.state);
  assert.ok(redealt.startedAt > old.startedAt);
  assert.equal(redealt.match.stage, 'identity');
  assert.deepEqual(redealt.match.history, []);
  assert.deepEqual(redealt.match.results, []);
  assert.deepEqual(redealt.seats, old.seats);
  assert.deepEqual(redealt.bots, old.bots);
  assert.deepEqual(redealt.settings, old.settings);
  assert.equal(redealt.match.doneIds.length, 3);
  for (const human of humans) {
    assert.equal(human.instance.snapshot.state.startedAt, redealt.startedAt);
    assert.deepEqual(human.instance.snapshot.privateView, privateView(redealt, human.instance.selfId));
    assert.equal(human.instance.snapshot.privateView.ownApproval, null);
    assert.equal(human.instance.snapshot.state.match.doneIds.includes(human.instance.selfId), false);
    assert.equal(human.instance.snapshot.state.match.roles, undefined);
  }
  await host.instance.room.leave();
  const restored = client(net, host.storage);
  assert.equal(await restored.instance.resume(), true);
  await settle();
  assert.deepEqual(restored.instance.session.state, redealt);
  assert.deepEqual(restored.instance.snapshot.privateView, privateView(redealt, restored.instance.selfId));
  assert.deepEqual(guest.instance.snapshot.privateView, privateView(redealt, guest.instance.selfId));
  await guest.instance.action({ type: 'confirm-identity' });
  await settle();
  assert.equal(restored.instance.snapshot.state.match.stage, 'identity');
  assert.equal(restored.instance.snapshot.state.match.doneIds.includes(guest.instance.selfId), true);
  await restored.instance.action({ type: 'confirm-identity' });
  await settle();
  assert.ok(['proposal', 'opinion'].includes(restored.instance.snapshot.state.match.stage));
  assert.deepEqual(guest.instance.snapshot.state, restored.instance.snapshot.state);
  for (const envelope of net.published) {
    const state = decodeRoomState(envelope);
    assert.equal(validatePublicLobby(state), true);
    if (!state.match) continue;
    assert.equal(state.match.roles, undefined);
    assert.equal(state.match.opinions, undefined);
    assert.equal(state.match.approvals, undefined);
    assert.equal(state.match.questVotes, undefined);
    assert.equal(state.match.revealedRoles, null);
  }
  await restored.instance.leave();
});
