import { randomBytes, randomInt } from 'node:crypto';
import { newGame, isValidState, performAction } from './public/game.mjs';

export class RoomError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export class RoomStore {
  constructor({ now = Date.now, maxRooms = 1000, ttl = 24 * 60 * 60 * 1000 } = {}) {
    this.rooms = new Map();
    this.now = now;
    this.maxRooms = maxRooms;
    this.ttl = ttl;
  }

  member(name, role) {
    return { id: randomBytes(8).toString('hex'), token: randomBytes(32).toString('base64url'), name: String(name || (role === 'host' ? '游戏主持人' : '玩家')).trim().slice(0, 16) || '玩家', role, streams: new Set() };
  }

  create(name, initialGame) {
    this.sweep();
    if (this.rooms.size >= this.maxRooms) throw new RoomError('当前房间较多，请稍后再试', 503);
    if (initialGame !== undefined && !isValidState(initialGame)) throw new RoomError('初始牌局无效');
    let code;
    do { code = String(randomInt(100000, 1000000)); } while (this.rooms.has(code));
    const host = this.member(name, 'host');
    const game = initialGame ? structuredClone(initialGame) : newGame();
    game.direction ??= 'ltr';
    const room = { code, game, members: new Map([[host.token, host]]), revision: 0, sequence: 0, touched: this.now(), undo: null, lastAction: null };
    this.rooms.set(code, room);
    return { code, token: host.token, snapshot: this.view(room, host) };
  }

  get(code) {
    const room = /^\d{6}$/.test(code) && this.rooms.get(code);
    if (!room || this.now() - room.touched >= this.ttl) {
      if (room) this.close(room, '房间已过期');
      throw new RoomError('房间不存在或已结束，请检查房间号', 404);
    }
    return room;
  }

  auth(code, token) {
    const room = this.get(code);
    const member = room.members.get(token);
    if (!member) throw new RoomError('房间身份已失效，请重新加入', 403);
    return { room, member };
  }

  join(code, name) {
    const room = this.get(code);
    if (room.members.size >= 6) throw new RoomError('房间已满，最多 6 人');
    const member = this.member(name, 'player');
    room.members.set(member.token, member);
    room.touched = this.now();
    this.broadcast(room);
    return { code, token: member.token, snapshot: this.view(room, member) };
  }

  view(room, member) {
    const { deck, ...game } = room.game;
    return {
      code: room.code, revision: room.revision, sequence: room.sequence,
      self: { id: member.id, role: member.role, name: member.name },
      members: [...room.members.values()].map((person) => ({ id: person.id, name: person.name, role: person.role, online: person.streams.size > 0 })),
      game: { ...structuredClone(game), deckCount: deck.length },
      canUndo: member.role === 'host' && !!room.undo,
      lastAction: room.lastAction,
    };
  }

  broadcast(room) {
    room.sequence++;
    for (const member of room.members.values()) {
      const event = { type: 'state', snapshot: this.view(room, member) };
      for (const send of member.streams) send(event);
    }
  }

  subscribe(code, token, send) {
    const { room, member } = this.auth(code, token);
    member.streams.add(send);
    room.touched = this.now();
    this.broadcast(room);
    return () => {
      member.streams.delete(send);
      if (this.rooms.has(code) && room.members.has(token)) this.broadcast(room);
    };
  }

  action(code, token, action, revision) {
    const { room, member } = this.auth(code, token);
    if (member.role !== 'host') throw new RoomError('只有游戏主持人可以操作牌局', 403);
    if (!Number.isSafeInteger(revision) || revision !== room.revision) throw new RoomError('牌局已更新，请重试此操作', 409);
    let message;
    let drawn = [];
    if (action?.type === 'undo') {
      if (!room.undo) throw new RoomError('没有可撤销的操作');
      room.game = room.undo;
      room.undo = null;
      message = '已撤销，卡牌回到原来的位置';
    } else {
      let result;
      try { result = performAction(room.game, action); } catch (error) { throw new RoomError(error.message); }
      room.undo = ['remove', 'clear', 'reset'].includes(action.type) ? structuredClone(room.game) : null;
      room.game = result.state;
      message = result.message;
      drawn = result.drawn.map((card) => card.id);
    }
    room.revision++;
    room.touched = this.now();
    room.lastAction = { type: action.type, message, drawn, revision: room.revision };
    this.broadcast(room);
    return this.view(room, member);
  }

  leave(code, token) {
    const { room, member } = this.auth(code, token);
    if (member.role === 'host') { this.close(room, '游戏主持人已结束房间'); return; }
    for (const send of member.streams) send({ type: 'closed', message: '你已退出房间' });
    room.members.delete(token);
    room.touched = this.now();
    this.broadcast(room);
  }

  close(room, message) {
    this.rooms.delete(room.code);
    for (const member of room.members.values()) for (const send of member.streams) send({ type: 'closed', message });
  }

  sweep() {
    for (const room of this.rooms.values()) if (this.now() - room.touched >= this.ttl) this.close(room, '房间已过期');
  }

  closeAll() {
    for (const room of this.rooms.values()) this.close(room, '房间服务已重启，请重新创建房间');
  }
}
