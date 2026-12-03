import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RoomStore, RoomError } from './rooms.mjs';

const publicRoot = resolve(dirname(fileURLToPath(import.meta.url)), 'public');
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(value));
}
async function readJson(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new RoomError('请求格式无效', 415);
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 32 * 1024) throw new RoomError('请求内容过大', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); } catch { throw new RoomError('请求内容无效'); }
}

export function createApp({ rooms = new RoomStore() } = {}) {
  const streams = new Set();
  const limits = new Map();
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        if (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host) throw new RoomError('请从本站打开房间', 403);
        if (url.pathname === '/api/health' && request.method === 'GET') { json(response, 200, { online: true }); return; }
        const route = url.pathname.match(/^\/api\/rooms(?:\/(\d{6})(?:\/(join|actions|events|leave))?)?$/);
        if (!route) throw new RoomError('接口不存在', 404);
        const [, code, endpoint] = route;
        const token = request.headers.authorization?.replace(/^Bearer /, '') || '';
        if (endpoint === 'events' && request.method === 'GET') {
          const { member } = rooms.auth(code, token);
          if (member.streams.size >= 4) throw new RoomError('此身份打开的连接过多', 429);
          response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
          response.flushHeaders();
          streams.add(response);
          const unsubscribe = rooms.subscribe(code, token, (event) => {
            if (response.destroyed || response.writableEnded) return;
            if (response.writableLength > 256 * 1024) { response.destroy(); return; }
            response.write(`data: ${JSON.stringify(event)}\n\n`);
            if (event.type === 'closed') response.end();
          });
          const heartbeat = setInterval(() => response.write(': heartbeat\n\n'), 15000);
          heartbeat.unref();
          response.on('close', () => { clearInterval(heartbeat); streams.delete(response); unsubscribe(); });
          return;
        }
        if (request.method === 'GET' && code && !endpoint) {
          const { room, member } = rooms.auth(code, token);
          json(response, 200, { snapshot: rooms.view(room, member) });
          return;
        }
        if (request.method !== 'POST') throw new RoomError('请求方法不支持', 405);
        const body = await readJson(request);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RoomError('请求内容无效');
        if (!code || endpoint === 'join') {
          const ip = request.socket.remoteAddress;
          const entry = limits.get(ip) || { count: 0, until: Date.now() + 60000 };
          if (entry.until < Date.now()) { entry.count = 0; entry.until = Date.now() + 60000; }
          if (++entry.count > 40) throw new RoomError('操作过于频繁，请稍后再试', 429);
          limits.set(ip, entry);
        }
        if (!code) { json(response, 201, rooms.create(body.name, body.game)); return; }
        if (endpoint === 'join') { json(response, 200, rooms.join(code, body.name)); return; }
        if (endpoint === 'actions') { json(response, 200, { snapshot: rooms.action(code, token, body.action, body.revision) }); return; }
        if (endpoint === 'leave') { rooms.leave(code, token); json(response, 200, { ok: true }); return; }
        throw new RoomError('接口不存在', 404);
      }
      if (!['GET', 'HEAD'].includes(request.method)) { response.writeHead(405, { Allow: 'GET, HEAD' }); response.end(); return; }
      const pathname = decodeURIComponent(url.pathname);
      const file = resolve(publicRoot, `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!file.startsWith(`${publicRoot}${sep}`)) { response.writeHead(403); response.end('Forbidden'); return; }
      const body = await readFile(file);
      response.writeHead(200, {
        'Content-Type': mime[extname(file)] || 'application/octet-stream', 'Content-Length': body.length,
        'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
      });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch (error) {
      if (response.headersSent) { response.end(); return; }
      const status = error instanceof RoomError ? error.status : error instanceof URIError ? 400 : ['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code) ? 404 : 500;
      json(response, status, { error: error instanceof RoomError ? error.message : status === 404 ? '页面不存在' : '服务暂时不可用' });
    }
  });
  const cleanup = setInterval(() => {
    rooms.sweep();
    for (const [key, value] of limits) if (value.until < Date.now()) limits.delete(key);
  }, 60000);
  cleanup.unref();
  server.on('close', () => clearInterval(cleanup));
  return {
    server, rooms,
    stop: async () => {
      clearInterval(cleanup);
      rooms.closeAll();
      for (const response of streams) response.end();
      await new Promise((resolveClose) => server.close(resolveClose));
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const app = createApp();
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  app.server.on('error', (error) => { console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已被占用，可使用 PORT=3001 npm start。` : error.message); process.exitCode = 1; });
  app.server.listen(port, host, () => {
    console.log(`🍅 Tomatomato 联机版：http://localhost:${port}`);
    console.log('手机与电脑在同一 Wi-Fi 时，通过电脑局域网 IP 访问同一地址即可加入房间。');
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { app.stop().then(() => process.exit(0)); });
}
