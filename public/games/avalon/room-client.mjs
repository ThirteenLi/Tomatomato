import { applyLobbyAction, createLobby, ROLES, validateLobby, validatePublicLobby } from './lobby.mjs';
import { privateView, projectLobby } from './game.mjs';

export const GAME_ID = 'avalon';
export const APP_ID = 'ThirteenLi/Avalon/lobby-v2';
const SESSION_KEY = 'avalon-room-session-v1';
const EGG_INTERVAL_MS = 80;
const ROOM_CODE = /^[1-9]\d{5}~[\w-]{22}$/;
const INVALID_INVITATION = '请粘贴阿瓦隆邀请链接或完整房间码';
const OTHER_GAME_INVITATION = '这个邀请属于其他游戏，请返回大厅进入对应游戏';
const SESSION_CONFLICT = '这个房间身份正在另一个标签页使用，请先在原标签页退出或关闭后重试';
const invalidRecovery = (error) => /已结束房间|身份.*失败|身份.*一致|权限初始化失败|已离开此房间|连接已取消|房间已满/.test(error.message);
const loadTrystero = () => import('../../vendor/trystero.mjs');
const clone = (value) => structuredClone(value);
const safeProfile = (profile) => ({ name: String(profile?.name || '').trim().slice(0, 16), avatar: profile?.avatar });
const validProfile = (profile) => !!profile && typeof profile.name === 'string' && profile.name.trim().length > 0 && profile.name.length <= 16 && Number.isInteger(profile.avatar) && profile.avatar >= 0 && profile.avatar < 16;

export function parseRoomInvitation(value) {
  const input = String(value || '').trim();
  if (ROOM_CODE.test(input)) return { code: input, error: null };
  if (!input.includes('#')) return { code: null, error: INVALID_INVITATION };
  try {
    const url = new URL(input, 'https://invitation.invalid/');
    if (!['http:', 'https:'].includes(url.protocol)) return { code: null, error: INVALID_INVITATION };
    const params = new URLSearchParams(url.hash.slice(1));
    const declared = [...url.searchParams.getAll('game'), ...params.getAll('game')];
    const gamePath = [...decodeURIComponent(url.pathname).matchAll(/(?:^|\/)games\/([^/]+)(?=\/|$)/g)].at(-1)?.[1];
    if (declared.some((game) => game !== GAME_ID) || gamePath && gamePath !== GAME_ID || !gamePath && !declared.includes(GAME_ID)) {
      return { code: null, error: OTHER_GAME_INVITATION };
    }
    const code = params.get('room');
    return params.getAll('room').length === 1 && ROOM_CODE.test(code) ? { code, error: null } : { code: null, error: INVALID_INVITATION };
  } catch { return { code: null, error: INVALID_INVITATION }; }
}

export function roomInviteHash(code) { return `#game=${GAME_ID}&room=${encodeURIComponent(code)}`; }
export function roomLabel(code) { return String(code || '').split('~')[0]; }
const byteLength = (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

// Repeated player identifiers and history field names make a long match much
// larger than its information content. Intern strings only when approaching
// Trystero's 64 KiB slot limit; the UI still receives the ordinary public model.
export function encodeRoomState(state, closed = false) {
  const value = { version: 2, closed, state };
  if (byteLength(value) <= 56000) return value;
  const strings = [], indexes = new Map(), shapes = [], shapeIndexes = new Map();
  const intern = (text) => {
    if (!indexes.has(text)) { indexes.set(text, strings.length); strings.push(text); }
    return indexes.get(text);
  };
  const pack = (entry) => {
    if (typeof entry === 'string') return intern(entry);
    if (typeof entry === 'number') return [-1, entry];
    if (Array.isArray(entry)) return [-2, ...entry.map(pack)];
    if (entry !== null && typeof entry === 'object') {
      const keys = Object.keys(entry).map(intern);
      const signature = keys.join(',');
      if (!shapeIndexes.has(signature)) { shapeIndexes.set(signature, shapes.length); shapes.push(keys); }
      return [-3, shapeIndexes.get(signature), ...Object.values(entry).map(pack)];
    }
    return entry;
  };
  return { version: 2, closed, packed: { tree: pack(state), strings, shapes } };
}

export function decodeRoomState(value) {
  if (value?.state !== undefined && value.packed === undefined) {
    if (Object.keys(value).sort().join() !== 'closed,state,version') throw new Error('房间状态字段无效');
    return value.state;
  }
  const packed = value?.packed;
  if (value?.state !== undefined || !packed || Object.keys(value).sort().join() !== 'closed,packed,version' || Object.keys(packed).sort().join() !== 'shapes,strings,tree' || !Array.isArray(packed.strings) || packed.strings.length > 4096 || packed.strings.some((entry) => typeof entry !== 'string' || entry.length > 1000) || !Array.isArray(packed.shapes) || packed.shapes.length > 512 || packed.shapes.some((shape) => !Array.isArray(shape) || shape.length > 128)) throw new Error('房间状态格式无效');
  let nodes = 0;
  const stringAt = (index) => {
    if (!Number.isInteger(index) || index < 0 || index >= packed.strings.length) throw new Error('房间状态索引无效');
    return packed.strings[index];
  };
  for (const shape of packed.shapes) {
    const keys = shape.map(stringAt);
    if (new Set(keys).size !== keys.length) throw new Error('房间状态字段重复');
  }
  const unpack = (entry, depth = 0) => {
    if (++nodes > 40000 || depth > 20) throw new Error('房间状态过大');
    if (entry === null || typeof entry === 'boolean') return entry;
    if (typeof entry === 'number') return stringAt(entry);
    if (!Array.isArray(entry)) throw new Error('房间状态格式无效');
    if (entry[0] === -1 && entry.length === 2 && Number.isFinite(entry[1])) return entry[1];
    if (entry[0] === -2) return entry.slice(1).map((item) => unpack(item, depth + 1));
    if (entry[0] !== -3 || !Number.isInteger(entry[1]) || entry[1] < 0 || entry[1] >= packed.shapes.length) throw new Error('房间状态格式无效');
    const shape = packed.shapes[entry[1]];
    if (entry.length !== shape.length + 2) throw new Error('房间状态格式无效');
    const output = {};
    for (let index = 0; index < shape.length; index++) {
      const key = stringAt(shape[index]);
      if (Object.prototype.hasOwnProperty.call(output, key)) throw new Error('房间状态字段重复');
      Object.defineProperty(output, key, { value: unpack(entry[index + 2], depth + 1), enumerable: true, configurable: true, writable: true });
    }
    return output;
  };
  return unpack(packed.tree);
}

export function isValidRoomState(value) {
  try { return !!value && value.version === 2 && typeof value.closed === 'boolean' && validatePublicLobby(decodeRoomState(value)); }
  catch { return false; }
}

const validPlayerId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 100;
const validRoleId = (id) => ROLES.some((role) => role.id === id);
function validPrivateView(view) {
  if (!view || Object.keys(view).sort().join() !== 'labels,ownApproval,ownOpinion,ownProposal,ownQuest,roleId' || view.roleId !== null && !validRoleId(view.roleId)) return false;
  if (!Array.isArray(view.labels) || view.labels.length > 10 || new Set(view.labels.map((label) => label?.playerId)).size !== view.labels.length) return false;
  if (!view.labels.every((label) => label && Object.keys(label).every((key) => ['playerId', 'text', 'camp', 'roleId'].includes(key)) && validPlayerId(label.playerId) && typeof label.text === 'string' && label.text.length > 0 && label.text.length <= 64 && ['good', 'evil', 'unknown'].includes(label.camp) && (label.roleId === undefined || validRoleId(label.roleId)))) return false;
  if (view.ownProposal !== null && (!Array.isArray(view.ownProposal) || view.ownProposal.length > 10 || new Set(view.ownProposal).size !== view.ownProposal.length || !view.ownProposal.every(validPlayerId))) return false;
  return (view.ownOpinion === null || typeof view.ownOpinion === 'boolean') && (view.ownApproval === null || typeof view.ownApproval === 'boolean') && [null, 'success', 'fail'].includes(view.ownQuest);
}

function migrateCheckpoint(state) {
  if (!state || typeof state !== 'object') return state;
  // Robot seats were added after the gameplay protocol. Existing waiting and
  // active checkpoints keep their original match and authenticated identities.
  const migrated = { ...state, bots: state.bots === undefined ? [] : state.bots };
  if (state.match !== undefined) return migrated;
  migrated.match = null;
  if (state.phase === 'started') {
    migrated.phase = 'waiting';
    migrated.solo = false;
    migrated.startedAt = null;
    migrated.seats = state.seats?.map((seat) => ({ ...seat, ready: false }));
  }
  return migrated;
}

export class AvalonRoomClient {
  constructor({ onState = () => {}, onConnection = () => {}, onClosed = () => {}, onError = () => {}, onInteraction = () => {}, loadTransport = loadTrystero, storage, joinTimeout = 25000, createChannel, identityCheckMs = 180 } = {}) {
    Object.assign(this, { onState, onConnection, onClosed, onError, onInteraction, loadTransport, joinTimeout, identityCheckMs });
    this.createChannel = createChannel ?? (typeof window !== 'undefined' && typeof BroadcastChannel === 'function' ? () => new BroadcastChannel('avalon-active-identity-v1') : null);
    try { this.storage = storage ?? globalThis.sessionStorage; } catch { /* Room works without browser storage. */ }
    this.session = null;
    this.snapshot = null;
    this.generation = 0;
    this.requestNumber = 0;
    this.queue = Promise.resolve();
    this.revisionWaiters = new Set();
    this.seenRequests = new Map();
    this.privatePayload = null;
    this.privateRequest = null;
    this.sessionConflict = false;
    this.eggTimes = new Map();
  }

  // Duplicating a browser tab may copy sessionStorage, including its identity.
  // Query live tabs before importing that identity into a second transport.
  async claimIdentity(userId) {
    if (!this.createChannel || this.identityUserId === userId && this.identityClaimed) return;
    this.releaseIdentity();
    let channel;
    try { channel = this.createChannel(); } catch { return; }
    this.identityChannel = channel;
    this.identityUserId = userId;
    const nonce = globalThis.crypto.randomUUID();
    let conflict = false;
    channel.onmessage = ({ data }) => {
      if (!data || data.userId !== userId) return;
      if (data.type === 'query' && this.identityClaimed && typeof data.nonce === 'string') channel.postMessage({ type: 'busy', userId, nonce: data.nonce });
      if (data.type === 'busy' && data.nonce === nonce) conflict = true;
    };
    channel.postMessage({ type: 'query', userId, nonce });
    await new Promise((resolve) => { this.identityCheckTimer = setTimeout(resolve, this.identityCheckMs); this.resolveIdentityCheck = resolve; });
    this.identityCheckTimer = null;
    this.resolveIdentityCheck = null;
    if (this.identityChannel !== channel) throw new Error('房间连接已取消');
    if (conflict) {
      this.releaseIdentity();
      const error = new Error(SESSION_CONFLICT);
      error.code = 'session-conflict';
      throw error;
    }
    this.identityClaimed = true;
  }

  releaseIdentity() {
    clearTimeout(this.identityCheckTimer);
    this.resolveIdentityCheck?.();
    this.resolveIdentityCheck = null;
    this.identityChannel?.close();
    this.identityChannel = null;
    this.identityUserId = null;
    this.identityClaimed = false;
  }

  savedSession() {
    try {
      const session = JSON.parse(this.storage?.getItem(SESSION_KEY));
      if (!ROOM_CODE.test(session?.code) || typeof session.key !== 'string' || !validProfile(session.profile) || !['host', 'player'].includes(session.role)) return null;
      if (session.role === 'host') {
        session.state = migrateCheckpoint(session.state);
        if (!validateLobby(session.state) || session.state.hostId !== session.code.split('~')[1]) return null;
      }
      return session;
    } catch { return null; }
  }

  save() {
    try { this.storage?.setItem(SESSION_KEY, JSON.stringify(this.session)); } catch { /* Refresh recovery is optional. */ }
  }

  async create(profile) {
    const normalized = safeProfile(profile);
    if (!validProfile(normalized)) throw new Error('请填写昵称并选择头像');
    await this.connect({ role: 'host', profile: normalized });
  }

  async join(value, profile) {
    const { code, error } = parseRoomInvitation(value);
    if (!code) throw new Error(error);
    const normalized = safeProfile(profile);
    if (!validProfile(normalized)) throw new Error('请填写昵称并选择头像');
    await this.connect({ code, role: 'player', profile: normalized });
  }

  async resume() {
    const saved = this.savedSession();
    if (!saved) return false;
    try { await this.connect(saved); return true; }
    catch (error) {
      // A temporarily unavailable host must not turn a returning participant
      // into a new spectator by deleting their authenticated identity.
      if (!this.session && !this.connecting && !invalidRecovery(error)) {
        try { this.storage?.setItem(SESSION_KEY, JSON.stringify(saved)); } catch { /* Recovery is optional. */ }
      }
      this.onError(error.message); return false;
    }
  }

  async reconnect() {
    if (this.connecting || this.reconnecting) return false;
    let saved = this.session ? clone(this.session) : this.savedSession();
    if (!saved) { this.onError('没有可恢复的房间，请创建或加入房间'); return false; }
    this.reconnecting = true;
    try {
      // A host write may still be publishing or rolling back. Wait for its
      // final checkpoint before replacing only the underlying connection.
      const session = this.session;
      if (session?.role === 'host') await this.queue;
      if (session && this.session !== session) return false;
      if (this.session) saved = clone(this.session);
      const room = this.room;
      this.forget({ clearStorage: false, keepIdentity: true });
      await room?.leave().catch(() => {});
      await this.connect(saved);
      return true;
    } catch (error) {
      if (!this.session && !this.connecting && !invalidRecovery(error)) {
        try { this.storage?.setItem(SESSION_KEY, JSON.stringify(saved)); } catch { /* Recovery is optional. */ }
      }
      this.onError(error.message);
      return false;
    } finally { this.reconnecting = false; }
  }

  async connect(saved) {
    if (this.session || this.connecting) throw new Error('请先退出当前房间');
    if (typeof window !== 'undefined' && (!window.isSecureContext || !window.RTCPeerConnection)) throw new Error('联机需要 HTTPS 网址；本机测试请使用 localhost');
    const generation = ++this.generation;
    this.sessionConflict = false;
    this.connecting = true;
    this.onConnection(false, saved.role === 'host' ? '正在创建阿瓦隆房间…' : '正在寻找房主…');
    const deadline = Date.now() + this.joinTimeout;
    const failure = new Promise((_, reject) => { this.rejectConnection = reject; });
    failure.catch(() => {});
    const wait = async (promise) => {
      let timer;
      try {
        const value = await Promise.race([promise, failure, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('连接超时，请确认房主仍在线，并检查网络后重试')), Math.max(1, deadline - Date.now()));
        })]);
        if (generation !== this.generation) throw new Error('房间连接已取消');
        return value;
      } finally { clearTimeout(timer); }
    };
    let room;
    try {
      const transport = await wait(this.loadTransport());
      const identity = await wait(saved.key ? transport.importUserIdentity(saved.key) : transport.createUserIdentity());
      await wait(this.claimIdentity(identity.userId));
      const random = new Uint32Array(1);
      globalThis.crypto.getRandomValues(random);
      room = transport.joinRoom({ appId: APP_ID, identity, maxUsers: 20, use: [transport.roles(saved.role === 'host' ? { selfAsAdmin: true } : {})] }, saved.code || String(100000 + random[0] % 900000));
      this.room = room;
      room.onError((error) => this.handleError(error, generation));
      const self = await wait(room.getSelf());
      if (!ROOM_CODE.test(self.roomId) || (saved.role === 'host') !== self.isAdmin) throw new Error('房间身份无法恢复，请重新创建或加入');
      this.selfId = self.userId;
      this.hostId = self.roomId.split('~')[1];
      this.session = { ...saved, code: self.roomId, key: transport.exportUserIdentity(identity) };
      if (self.isAdmin) {
        this.session.state = saved.state ? clone(saved.state) : createLobby(this.selfId, saved.profile);
        if (this.session.state.hostId !== this.selfId) throw new Error('房主身份与保存的房间不一致');
      } else delete this.session.state;
      this.payload = null;
      this.privatePayload = null;
      this.privateRequest = null;
      this.queue = Promise.resolve();
      this.seenRequests.clear();
      this.shared = room.makeState('lobby-v2', null, { roles: ['admin'], maxBytes: 65536, validate: isValidRoomState });
      const firstState = new Promise((resolve) => { this.resolveFirstState = resolve; });
      this.shared.onChange((value, context) => {
        if (generation !== this.generation || context.userId !== this.hostId || !isValidRoomState(value)) return;
        const state = decodeRoomState(value);
        if (state.hostId !== this.hostId || this.payload && state.revision < this.payload.state.revision) return;
        if (value.closed && this.session.role !== 'host') { this.close('房主已结束房间'); return; }
        this.payload = { version: 2, closed: value.closed, state: clone(state) };
        this.resolveFirstState?.();
        this.emit();
        for (const waiter of this.revisionWaiters) if (state.revision >= waiter.revision) waiter.resolve();
      });
      // Actions are open by default. Unlike state slots, action roles do not
      // interpret '*' as a wildcard; authorization is enforced by the reducer.
      this.requests = room.makeAction('lobby-request-v2', { kind: 'request' });
      this.requests.onReceive?.(({ byteLength }) => byteLength <= 4096);
      this.requests.onRequest((request, context) => {
        if (this.session?.role !== 'host' || generation !== this.generation) return { ok: false, error: '只有房主可以处理房间操作' };
        return this.enqueue(() => this.handleRequest(request, context.userId));
      });
      this.eggs = room.makeAction('lobby-eggs-v1');
      this.eggs.onReceive(({ byteLength }) => byteLength <= 512);
      this.eggs.onMessage((event, context) => {
        if (generation === this.generation) this.receiveEgg(event, context?.userId);
      });
      room.onUserJoin(() => { if (generation === this.generation) this.emit(); });
      room.onUserLeave(({ userId }) => {
        if (generation !== this.generation) return;
        this.emit();
        const state = this.session?.state;
        if (this.session?.role === 'host' && state?.phase === 'waiting' && state.seats.some((seat) => seat.playerId === userId && seat.ready)) {
          this.enqueue(() => this.commit(userId, { type: 'ready', ready: false })).catch((error) => this.onError(error.message));
        }
      });
      room.onPeerJoin(() => {
        if (generation !== this.generation) return;
        this.emit();
        if (this.session?.role === 'host') this.enqueue(() => this.publish()).catch(() => this.onError('同步暂时失败，连接恢复后会重试'));
      });
      if (self.isAdmin) {
        await wait(this.enqueue(() => this.publish()));
      } else {
        await wait(firstState);
        await wait(this.sendRequest({ type: 'join', profile: saved.profile }, Math.max(1, deadline - Date.now())));
        await wait(this.refreshPrivateView(Math.max(1, deadline - Date.now())));
      }
      this.resolveFirstState = null;
      this.rejectConnection = null;
      this.connecting = false;
      this.save();
      this.networkListener = () => this.emit();
      globalThis.addEventListener?.('online', this.networkListener);
      globalThis.addEventListener?.('offline', this.networkListener);
      this.emit();
    } catch (error) {
      if (generation === this.generation) {
        this.forget({ clearStorage: error.code !== 'session-conflict' });
        this.sessionConflict = error.code === 'session-conflict';
      }
      await room?.leave().catch(() => {});
      throw new Error(error.message || '房间连接失败，请重试');
    }
  }

  onlineIds() {
    if (!this.session || globalThis.navigator?.onLine === false) return [];
    return [...new Set([this.selfId, ...Object.keys(this.room.getUsers())])];
  }

  emit() {
    // Do not present a joined room until initialization and (for guests)
    // registration have both succeeded. State/ack waiters still resolve above.
    if (!this.session || !this.payload || this.connecting) return;
    const onlineIds = this.onlineIds();
    const connected = onlineIds.includes(this.hostId);
    if (this.session.role !== 'host' && this.privatePayload?.revision !== this.payload.state.revision) {
      // Keep the previous coherent public/private pair visible until the host
      // supplies this player's view of the new revision. Never reuse a vote or
      // role from an earlier round/match with a newer public operation area.
      if (this.snapshot) {
        this.snapshot = { ...this.snapshot, onlineIds, connected };
        this.onState(this.snapshot);
      }
      if (connected) {
        const generation = this.generation;
        this.refreshPrivateView().catch((error) => { if (generation === this.generation) this.onError(error.message); });
      }
    } else {
      const view = this.session.role === 'host' ? privateView(this.session.state, this.selfId) : this.privatePayload.view;
      this.snapshot = { code: this.session.code, selfId: this.selfId, hostId: this.hostId, state: clone(this.payload.state), privateView: clone(view), onlineIds, connected };
      this.onState(this.snapshot);
    }
    this.onConnection(connected, !onlineIds.length ? '网络已断开，等待重连…' : !connected ? '房主暂时离线，等待重连…' : onlineIds.length === 1 ? '房间已就绪，等朋友加入' : '已连接 · 房间实时同步');
  }

  enqueue(operation) {
    const generation = this.generation;
    const queued = this.queue.then(() => {
      if (!this.session || generation !== this.generation) throw new Error('房间已退出');
      return operation();
    });
    this.queue = queued.catch(() => {});
    return queued;
  }

  async handleRequest(request, actorId) {
    if (!request || typeof request.id !== 'string' || request.id.length > 96 || !request.action || typeof request.action.type !== 'string') return { ok: false, error: '房间操作格式无效' };
    if (!this.onlineIds().includes(actorId)) return { ok: false, error: '玩家已离线，请重新加入' };
    if (request.action.type === 'private-view') {
      if (Object.keys(request.action).some((key) => key !== 'type')) return { ok: false, error: '只能查看自己的身份信息' };
      return this.privateResponse(actorId);
    }
    const key = `${actorId}:${request.id}`;
    if (this.seenRequests.has(key)) return this.seenRequests.get(key);
    let result;
    try {
      await this.commit(actorId, request.action);
      result = this.privateResponse(actorId);
    } catch (error) { result = { ok: false, error: error.message || '操作未完成' }; }
    this.seenRequests.set(key, result);
    if (this.seenRequests.size > 512) this.seenRequests.delete(this.seenRequests.keys().next().value);
    return result;
  }

  async commit(actorId, action) {
    if (this.session?.role !== 'host') throw new Error('只有房主可以更新房间');
    const session = this.session, generation = this.generation;
    const next = applyLobbyAction(this.session.state, actorId, action, this.onlineIds());
    const previous = this.session.state;
    const previousPayload = this.payload;
    this.session.state = next;
    try {
      await this.publish();
      this.save();
    } catch (error) {
      // Failed writes must not become the next authoritative checkpoint. State
      // slots may emit an optimistic local update before their promise rejects.
      if (this.session === session && generation === this.generation) {
        this.session.state = previous;
        this.payload = previousPayload;
        this.save();
        this.emit();
      }
      throw error;
    }
  }

  async publish(closed = false) {
    if (this.session?.role !== 'host') throw new Error('只有房主可以更新房间');
    const session = this.session, generation = this.generation;
    const value = { version: 2, closed, state: projectLobby(this.session.state) };
    await this.shared.set(encodeRoomState(value.state, closed));
    if (this.session !== session || generation !== this.generation) throw new Error('房间已退出');
    this.payload = value;
    this.emit();
  }

  async sendRequest(action, timeoutMs = 8000) {
    if (!this.session || !this.requests) throw new Error('请先加入房间');
    if (!this.onlineIds().includes(this.hostId)) throw new Error('房主暂时离线，请等待重连');
    const id = `${this.selfId}-${++this.requestNumber}-${Date.now().toString(36)}`;
    const generation = this.generation;
    const result = await this.requests.request({ id, action }, { target: this.hostId, timeoutMs });
    if (generation !== this.generation || !this.session) throw new Error('房间已退出');
    if (!result?.ok) throw new Error(result?.error || '操作未完成，请重试');
    if ((this.payload?.state.revision ?? -1) < result.revision) await this.waitForRevision(result.revision, timeoutMs);
    if (generation !== this.generation || !this.session) throw new Error('房间已退出');
    this.acceptPrivateResponse(result);
    if (this.privatePayload?.revision !== this.payload?.state.revision) await this.refreshPrivateView(timeoutMs);
    this.emit();
  }

  privateResponse(actorId) {
    return { ok: true, revision: this.session.state.revision, privateView: privateView(this.session.state, actorId) };
  }

  acceptPrivateResponse(result) {
    if (!Number.isInteger(result?.revision) || !validPrivateView(result.privateView)) throw new Error('身份信息同步失败，请重试');
    if (result.revision === this.payload?.state.revision) this.privatePayload = { revision: result.revision, view: clone(result.privateView) };
  }

  refreshPrivateView(timeoutMs = 8000) {
    if (this.session?.role === 'host' || this.privatePayload?.revision === this.payload?.state.revision) return Promise.resolve();
    if (this.privateRequest) return this.privateRequest;
    const generation = this.generation;
    const deadline = Date.now() + timeoutMs;
    const refresh = async () => {
      while (this.session && generation === this.generation && this.privatePayload?.revision !== this.payload?.state.revision) {
        if (!this.onlineIds().includes(this.hostId)) throw new Error('房主暂时离线，请等待重连');
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('身份信息同步超时，请重试');
        const id = `${this.selfId}-${++this.requestNumber}-${Date.now().toString(36)}`;
        const result = await this.requests.request({ id, action: { type: 'private-view' } }, { target: this.hostId, timeoutMs: remaining });
        if (!this.session || generation !== this.generation) throw new Error('房间已退出');
        if (!result?.ok) throw new Error(result?.error || '身份信息同步失败，请重试');
        if ((this.payload?.state.revision ?? -1) < result.revision) await this.waitForRevision(result.revision, remaining);
        if (!this.session || generation !== this.generation) throw new Error('房间已退出');
        this.acceptPrivateResponse(result);
      }
      this.emit();
    };
    const request = refresh().finally(() => { if (this.privateRequest === request) this.privateRequest = null; });
    this.privateRequest = request;
    return request;
  }

  waitForRevision(revision, timeoutMs) {
    return new Promise((resolve, reject) => {
      let timer;
      const waiter = { revision, resolve: () => { clearTimeout(timer); this.revisionWaiters.delete(waiter); resolve(); }, reject: (error) => { clearTimeout(timer); this.revisionWaiters.delete(waiter); reject(error); } };
      this.revisionWaiters.add(waiter);
      timer = setTimeout(() => waiter.reject(new Error('状态同步超时，请重试')), timeoutMs);
    });
  }

  async action(action) {
    if (!this.session || this.connecting || this.reconnecting) throw new Error('请等待房间连接完成');
    const session = this.session, generation = this.generation;
    if (this.session.role === 'host') await this.enqueue(() => this.commit(this.selfId, action));
    else await this.sendRequest(action);
    if (this.session !== session || generation !== this.generation) throw new Error('房间已退出');
    if (action?.type === 'profile') { this.session.profile = safeProfile(action.profile); this.save(); }
  }

  interactionTarget(id) {
    const state = this.payload?.state;
    return validPlayerId(id) && !!state && [...state.members, ...(state.bots ?? []), ...(state.match?.players ?? [])].some((player) => player.id === id);
  }

  receiveEgg(event, senderId) {
    if (!this.session || this.connecting || !this.snapshot?.connected || !event || typeof event !== 'object' || Array.isArray(event) || Object.keys(event).join() !== 'targetId') return false;
    if (!this.interactionTarget(senderId) || senderId !== this.selfId && !Object.hasOwn(this.room.getUsers(), senderId) || event.targetId === senderId || !this.interactionTarget(event.targetId)) return false;
    const now = Date.now();
    if (now - (this.eggTimes.get(senderId) ?? -Infinity) < EGG_INTERVAL_MS) return false;
    this.eggTimes.delete(senderId);
    this.eggTimes.set(senderId, now);
    if (this.eggTimes.size > 64) this.eggTimes.delete(this.eggTimes.keys().next().value);
    this.onInteraction({ senderId, targetId: event.targetId });
    return true;
  }

  async sendEgg(targetId) {
    if (!this.session || this.connecting || this.reconnecting || this.eggPending || !this.snapshot?.connected || !this.eggs || targetId === this.selfId || !this.interactionTarget(targetId)) return false;
    const now = Date.now();
    if (now - (this.eggTimes.get(this.selfId) ?? -Infinity) < EGG_INTERVAL_MS) return false;
    const generation = this.generation;
    // Reserve the cooldown before awaiting transport so fast repeated clicks
    // never queue a burst. Interactions stay outside the authoritative state.
    this.eggTimes.set(this.selfId, now);
    if (this.eggTimes.size > 64) this.eggTimes.delete(this.eggTimes.keys().next().value);
    const pending = {};
    this.eggPending = pending;
    try {
      this.onInteraction({ senderId: this.selfId, targetId });
      await this.eggs.send({ targetId });
      if (generation !== this.generation || !this.session) return false;
      return true;
    } catch { return false; }
    finally { if (this.eggPending === pending) this.eggPending = null; }
  }

  async leave() {
    if (!this.session) { this.close('已退出房间'); return; }
    const session = this.session, generation = this.generation;
    const preserveIdentity = this.session.role !== 'host' && this.payload?.state.phase === 'started' && this.payload.state.match?.stage !== 'finished' && this.payload.state.match?.players.some((player) => player.id === this.selfId);
    const checkpoint = preserveIdentity ? clone(this.session) : null;
    try {
      if (this.session.role === 'host') await this.enqueue(() => this.publish(true));
      else if (this.onlineIds().includes(this.hostId)) await this.sendRequest({ type: 'leave' }, 2500);
    } finally {
      if (this.session === session && generation === this.generation) {
        this.close(preserveIdentity ? '已暂时离开，刷新页面可恢复本局身份' : '已退出房间');
        if (checkpoint) {
          try { this.storage?.setItem(SESSION_KEY, JSON.stringify(checkpoint)); } catch { /* Recovery is optional. */ }
        }
      }
    }
  }

  handleError(error, generation) {
    if (generation !== this.generation) return;
    const message = {
      'room-full': '房间已满，最多 20 人（含旁观者）',
      'identity-failed': '房间身份验证失败，请重新加入',
      'plugin-failed': '房间权限初始化失败，请刷新后重试',
      'relay-failed': '暂时无法连接联机服务，请检查网络后重试',
      'peer-connect-failed': '未能建立直连，请尝试切换网络',
      banned: '你已离开此房间',
    }[error.code];
    if (!message) return;
    if (this.connecting && ['room-full', 'identity-failed', 'plugin-failed', 'banned'].includes(error.code)) this.rejectConnection?.(new Error(message));
    else if (['identity-failed', 'plugin-failed', 'banned'].includes(error.code)) this.close(message);
    else this.onError(message);
  }

  close(message) {
    this.rejectConnection?.(new Error(message));
    const room = this.room;
    this.forget();
    room?.leave().catch(() => {});
    this.onClosed(message);
  }

  forget({ clearStorage = true, keepIdentity = false } = {}) {
    this.generation++;
    this.connecting = false;
    globalThis.removeEventListener?.('online', this.networkListener);
    globalThis.removeEventListener?.('offline', this.networkListener);
    for (const waiter of this.revisionWaiters) waiter.reject(new Error('房间已退出'));
    this.session = null;
    this.snapshot = null;
    this.payload = null;
    this.privatePayload = null;
    this.privateRequest = null;
    this.room = null;
    this.requests = null;
    this.eggs = null;
    this.eggPending = null;
    this.eggTimes.clear();
    this.resolveFirstState = null;
    this.rejectConnection = null;
    this.seenRequests.clear();
    this.sessionConflict = false;
    if (!keepIdentity) this.releaseIdentity();
    if (clearStorage) try { this.storage?.removeItem(SESSION_KEY); } catch { /* Optional storage. */ }
  }
}
