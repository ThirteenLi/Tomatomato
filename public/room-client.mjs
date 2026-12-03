const SESSION_KEY = 'tomatomato-room-session-v1';

export class RoomClient {
  constructor({ onState, onConnection, onClosed }) {
    Object.assign(this, { onState, onConnection, onClosed });
    this.snapshot = null;
    this.session = null;
    this.generation = 0;
  }

  savedSession() {
    try {
      const session = JSON.parse(sessionStorage.getItem(SESSION_KEY));
      return /^\d{6}$/.test(session?.code) && /^[\w-]{43}$/.test(session?.token) ? session : null;
    } catch { return null; }
  }

  async request(path, body, session = this.session) {
    let response;
    try {
      response = await fetch(`/api/rooms${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(session ? { Authorization: `Bearer ${session.token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
    } catch { throw new Error('暂时无法连接房间，请检查网络后重试'); }
    let data;
    try { data = await response.json(); } catch { throw new Error('当前站点暂不支持联机，请使用已开启房间服务的网址'); }
    if (!response.ok) {
      const error = new Error(data.error || '房间操作失败，请稍后重试');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  accept(snapshot) {
    if (!this.session || snapshot.code !== this.session.code) return;
    if (this.snapshot && snapshot.sequence < this.snapshot.sequence) return;
    this.snapshot = snapshot;
    this.onState(snapshot);
  }

  activate(data) {
    this.disconnect();
    this.session = { code: data.code, token: data.token };
    this.snapshot = null;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(this.session)); } catch { /* Reload recovery is optional when storage is disabled. */ }
    this.accept(data.snapshot);
    this.stream(this.generation);
  }

  async create(name, game) { this.activate(await this.request('', { name, game }, null)); }
  async join(code, name) { this.activate(await this.request(`/${code}/join`, { name }, null)); }
  async resume() {
    const session = this.savedSession();
    if (!session) return false;
    try {
      const data = await this.request(`/${session.code}`, undefined, session);
      this.activate({ ...session, snapshot: data.snapshot });
      return true;
    } catch (error) {
      if ([403, 404].includes(error.status)) { this.forget(); this.onClosed(error.message); return false; }
      this.session = session;
      this.onConnection(false);
      this.stream(this.generation);
      return true;
    }
  }

  async action(action) {
    if (!this.session || !this.snapshot) throw new Error('房间仍在连接中，请稍候');
    try {
      const data = await this.request(`/${this.session.code}/actions`, { action, revision: this.snapshot.revision });
      this.accept(data.snapshot);
    } catch (error) {
      if (error.status === 409) {
        const data = await this.request(`/${this.session.code}`);
        this.accept(data.snapshot);
      }
      throw error;
    }
  }

  async leave() {
    if (!this.session) return;
    try { await this.request(`/${this.session.code}/leave`, {}); }
    catch (error) { if (![403, 404].includes(error.status)) throw error; }
    if (!this.session) return;
    this.forget();
    this.onClosed('已退出房间');
  }

  disconnect() { this.generation++; this.controller?.abort(); }
  forget() {
    this.disconnect(); this.session = null; this.snapshot = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch { /* Optional storage. */ }
  }

  async stream(generation) {
    let retry = 800;
    while (this.session && generation === this.generation) {
      this.controller = new AbortController();
      try {
        const response = await fetch(`/api/rooms/${this.session.code}/events`, { headers: { Authorization: `Bearer ${this.session.token}` }, signal: this.controller.signal });
        if ([403, 404].includes(response.status)) {
          const data = await response.json(); this.forget(); this.onClosed(data.error); return;
        }
        if (!response.ok || !response.body) throw new Error('Disconnected');
        this.onConnection(true);
        retry = 800;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (generation === this.generation) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary;
          while ((boundary = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            const line = frame.split('\n').find((part) => part.startsWith('data: '));
            if (!line) continue;
            const event = JSON.parse(line.slice(6));
            if (event.type === 'closed') { this.forget(); this.onClosed(event.message); return; }
            if (event.type === 'state') this.accept(event.snapshot);
          }
        }
      } catch { /* Retry temporary failures without changing room identity. */ }
      if (generation !== this.generation || !this.session) return;
      this.onConnection(false);
      await new Promise((resolve) => setTimeout(resolve, retry));
      retry = Math.min(retry * 2, 10000);
    }
  }
}
