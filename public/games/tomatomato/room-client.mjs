import { createCards, isValidState, performAction, randomInt, TOTAL_CARDS } from './game.mjs';

const SESSION_KEY = 'tomatomato-p2p-session-v1';
export const GAME_ID = 'tomatomato';
// Each game owns a distinct transport namespace. Keep this value for existing rooms.
const APP_ID = 'ThirteenLi/Tomatomato/p2p-v1';
const ROOM_CODE = /^[1-9]\d{5}~[\w-]{22}$/;
const INVALID_INVITATION = '请粘贴朋友分享的邀请链接或完整房间码';
const OTHER_GAME_INVITATION = '这个邀请属于其他游戏，请返回大厅进入对应游戏';
const loadTrystero = () => import('../../vendor/trystero.mjs');
const clone = (value) => structuredClone(value);

export function parseRoomInvitation(value) {
  const input = String(value || '').trim();
  if (ROOM_CODE.test(input)) return { code: input, error: null };
  if (!input.includes('#')) return { code: null, error: INVALID_INVITATION };
  try {
    const url = new URL(input, 'https://invitation.invalid/');
    if (!['http:', 'https:'].includes(url.protocol)) return { code: null, error: INVALID_INVITATION };
    const params = new URLSearchParams(url.hash.slice(1));
    const declaredGames = [...url.searchParams.getAll('game'), ...params.getAll('game')];
    const pathname = decodeURIComponent(url.pathname);
    const gamePath = [...pathname.matchAll(/(?:^|\/)games\/([^/]+)(?=\/|$)/g)].at(-1);
    // Legacy invites used the site root, including deployments below a subdirectory.
    const legacyPath = pathname.endsWith('/') || pathname.endsWith('/index.html');
    if (declaredGames.some((game) => game !== GAME_ID) || gamePath && gamePath[1] !== GAME_ID || !gamePath && !legacyPath) {
      return { code: null, error: OTHER_GAME_INVITATION };
    }
    const code = params.get('room');
    return params.getAll('room').length === 1 && ROOM_CODE.test(code) ? { code, error: null } : { code: null, error: INVALID_INVITATION };
  } catch { return { code: null, error: INVALID_INVITATION }; }
}

export function parseRoomCode(value) { return parseRoomInvitation(value).code; }
export function roomInviteHash(code) { return `#game=${GAME_ID}&room=${encodeURIComponent(code)}`; }
export function roomLabel(code) { return code.split('~')[0]; }

// Validate the public table without sending the host's hidden deck order.
export function isValidRoomState(value) {
  if (!value || value.version !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0 || typeof value.closed !== 'boolean') return false;
  const game = value.game;
  if (!game || !Number.isInteger(game.deckCount) || game.deckCount < 0 || game.deckCount > TOTAL_CARDS || !Array.isArray(game.table) || !Array.isArray(game.discarded) || 'deck' in game) return false;
  const exposed = new Set([...game.table, ...game.discarded].map((card) => card?.id));
  const deck = createCards().filter((card) => !exposed.has(card.id));
  if (deck.length !== game.deckCount || !isValidState({ ...game, deck })) return false;
  return value.lastAction === null || !!value.lastAction && typeof value.lastAction.type === 'string' && typeof value.lastAction.message === 'string' && value.lastAction.message.length <= 300;
}

export class RoomClient {
  constructor({ onState, onConnection, onClosed, onError = () => {}, loadTransport = loadTrystero, storage, joinTimeout = 25000 }) {
    Object.assign(this, { onState, onConnection, onClosed, onError, loadTransport, joinTimeout });
    try { this.storage = storage ?? globalThis.sessionStorage; } catch { /* Storage may be disabled. */ }
    this.session = null;
    this.snapshot = null;
    this.generation = 0;
  }

  savedSession() {
    try {
      const session = JSON.parse(this.storage?.getItem(SESSION_KEY));
      if (!parseRoomCode(session?.code) || typeof session.key !== 'string' || !['host', 'player'].includes(session.role) || typeof session.name !== 'string') return null;
      if (session.role === 'host' && (!isValidState(session.game) || !Number.isSafeInteger(session.revision) || session.revision < 0 || session.undo !== null && !isValidState(session.undo))) return null;
      return session;
    } catch { return null; }
  }

  save() {
    try { this.storage?.setItem(SESSION_KEY, JSON.stringify(this.session)); } catch { /* The current room still works without reload recovery. */ }
  }

  async create(name, game) {
    if (!isValidState(game)) throw new Error('当前牌局无效，请重新开局');
    await this.connect({ name, role: 'host', game: clone(game), undo: null, revision: 0, lastAction: null });
  }

  async join(value, name) {
    const { code, error } = parseRoomInvitation(value);
    if (!code) throw new Error(error);
    await this.connect({ code, name, role: 'player' });
  }

  async resume() {
    const session = this.savedSession();
    if (!session) return false;
    try { await this.connect(session); return true; }
    catch (error) { this.onError(error.message); return false; }
  }

  async connect(saved) {
    if (this.session) throw new Error('请先退出当前房间');
    if (typeof window !== 'undefined' && (!window.isSecureContext || !window.RTCPeerConnection)) throw new Error('联机需要 HTTPS 网址和支持 WebRTC 的浏览器；本机测试请用 localhost');
    const generation = ++this.generation;
    let room;
    try {
      const transport = await this.loadTransport();
      const identity = saved.key ? await transport.importUserIdentity(saved.key) : await transport.createUserIdentity();
      const code = saved.code || String(100000 + randomInt(900000));
      room = transport.joinRoom({
        appId: APP_ID,
        identity,
        maxUsers: 6,
        use: [transport.roles(saved.role === 'host' ? { selfAsAdmin: true } : {})],
      }, code);
      this.room = room;
      this.pendingError = new Promise((_, reject) => { this.rejectPending = reject; });
      this.pendingError.catch(() => {});
      room.onError((error) => this.handleError(error, generation));
      const self = await Promise.race([room.getSelf(), this.pendingError]);
      if (generation !== this.generation) throw new Error('房间连接已取消');
      if ((saved.role === 'host') !== self.isAdmin) throw new Error('房主身份无法恢复，请重新创建房间');
      this.session = {
        ...saved, code: self.roomId, key: transport.exportUserIdentity(identity),
        name: String(saved.name || (self.isAdmin ? '游戏主持人' : '玩家')).trim().slice(0, 16) || '玩家',
      };
      this.selfId = self.userId;
      this.hostId = self.roomId.split('~')[1];
      this.payload = null;
      this.sequence = 0;
      this.snapshot = null;
      this.shared = room.makeState('table-v1', null, { roles: ['admin'], maxBytes: 16384, validate: isValidRoomState });
      this.profiles = room.makeUserState('names', null, {
        roles: '*', maxBytes: 256,
        validate: (value) => !!value && typeof value.name === 'string' && value.name.length > 0 && value.name.length <= 16,
      });
      const firstState = new Promise((resolve) => { this.resolvePending = resolve; });
      this.shared.onChange((value, context) => {
        if (generation !== this.generation || context.userId !== this.hostId || !isValidRoomState(value)) return;
        if (this.payload && value.revision < this.payload.revision) return;
        if (value.closed) {
          if (this.session.role !== 'host') this.close('游戏主持人已结束房间');
          return;
        }
        this.payload = value;
        this.emit();
        this.resolvePending?.();
      });
      this.profiles.onChange(() => this.emit());
      room.onUserJoin(() => this.emit());
      room.onUserLeave(() => this.emit());
      // Re-publish the host checkpoint when peers reconnect after a refresh.
      room.onPeerJoin(() => {
        this.emit();
        if (this.session?.role === 'host') this.publish().catch(() => this.onError('同步暂时失败，连接恢复后会重试'));
      });
      await this.profiles.set({ name: this.session.name });
      if (self.isAdmin) await this.publish();
      else {
        this.onConnection(false, '○ 正在连接游戏主持人…');
        const timedOut = new Promise((_, reject) => {
          this.joinTimer = setTimeout(() => reject(new Error('未能连接房主，请确认房主仍开着页面，并检查网络后重试')), this.joinTimeout);
        });
        await Promise.race([firstState, timedOut, this.pendingError]);
      }
      clearTimeout(this.joinTimer);
      if (generation !== this.generation || !this.session) throw new Error('房间已结束，请重新加入');
      this.rejectPending = null;
      this.resolvePending = null;
      this.save();
      this.networkListener = () => this.emit();
      globalThis.addEventListener?.('online', this.networkListener);
      globalThis.addEventListener?.('offline', this.networkListener);
      this.emit();
    } catch (error) {
      if (generation === this.generation) this.forget();
      await room?.leave().catch(() => {});
      throw new Error(error.message || '联机组件加载失败，请刷新后重试');
    }
  }

  emit() {
    if (!this.session || !this.payload) return;
    const users = this.room.getUsers();
    const names = this.profiles.getAll();
    const ids = new Set([this.hostId, this.selfId, ...Object.keys(users)]);
    const members = [...ids].map((id) => ({
      id, role: id === this.hostId ? 'host' : 'player',
      name: id === this.selfId ? this.session.name : names[id]?.name || (id === this.hostId ? '游戏主持人' : '玩家'),
      online: id === this.selfId || !!users[id],
    }));
    this.snapshot = {
      code: this.session.code, revision: this.payload.revision, sequence: ++this.sequence,
      self: { id: this.selfId, name: this.session.name, role: this.session.role },
      members, game: clone(this.payload.game), lastAction: this.payload.lastAction,
      canUndo: this.session.role === 'host' && !!this.session.undo,
    };
    this.onState(this.snapshot);
    const online = globalThis.navigator?.onLine !== false;
    const host = this.session.role === 'host';
    const connected = online && (host || !!users[this.hostId]);
    this.onConnection(connected, !online ? '○ 网络已断开，等待重连…' : !connected ? '○ 房主离线，等待重连…' : host && !Object.keys(users).length ? '○ 房间就绪，等待朋友加入' : '● 已连接 · 实时同步');
  }

  async publish(closed = false) {
    if (this.session?.role !== 'host') throw new Error('只有游戏主持人可以操作牌局');
    const { deck, ...game } = this.session.game;
    await this.shared.set({
      version: 1, revision: this.session.revision, closed,
      game: { ...clone(game), deckCount: deck.length },
      lastAction: this.session.lastAction,
    });
  }

  async action(action) {
    if (this.session?.role !== 'host') throw new Error('只有游戏主持人可以操作牌局');
    const previous = clone(this.session);
    if (action?.type === 'undo') {
      if (!this.session.undo) throw new Error('没有可撤销的操作');
      this.session.game = this.session.undo;
      this.session.undo = null;
      this.session.lastAction = { type: 'undo', message: '已撤销，卡牌回到原来的位置' };
    } else {
      const result = performAction(this.session.game, action);
      this.session.undo = ['remove', 'clear', 'reset'].includes(action.type) ? clone(this.session.game) : null;
      this.session.game = result.state;
      this.session.lastAction = { type: action.type, message: result.message };
    }
    this.session.revision++;
    this.save();
    try { await this.publish(); }
    catch (error) { this.session = previous; this.save(); throw error; }
  }

  handleError(error, generation) {
    if (generation !== this.generation) return;
    const message = {
      'room-full': '房间已满，最多 6 人',
      'identity-failed': '房间身份验证失败，请重新加入',
      'plugin-failed': '房间权限初始化失败，请刷新后重试',
      'relay-failed': '暂时无法连接联机服务，请检查网络后重试',
      'peer-connect-failed': '未能建立直连，请尝试切换网络后重新加入',
      'banned': '你已离开此房间',
    }[error.code];
    if (!message) return;
    if (['identity-failed', 'plugin-failed', 'banned'].includes(error.code)) this.close(message);
    else if (!this.payload && error.code === 'room-full') this.rejectPending?.(new Error(message));
    else this.onError(message);
  }

  async leave() {
    if (!this.session) return;
    if (this.session.role === 'host') {
      this.session.revision++;
      await this.publish(true);
    }
    this.close('已退出房间');
  }

  close(message) {
    this.rejectPending?.(new Error(message));
    const room = this.room;
    this.forget();
    room?.leave().catch(() => {});
    this.onClosed(message);
  }

  forget() {
    this.generation++;
    clearTimeout(this.joinTimer);
    globalThis.removeEventListener?.('online', this.networkListener);
    globalThis.removeEventListener?.('offline', this.networkListener);
    this.session = null;
    this.snapshot = null;
    this.payload = null;
    this.room = null;
    this.rejectPending = null;
    this.resolvePending = null;
    try { this.storage?.removeItem(SESSION_KEY); } catch { /* Optional storage. */ }
  }
}
