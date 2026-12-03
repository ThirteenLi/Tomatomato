import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';

test('静态预览可独立提供联机资源与 WebSocket CSP，旧 API 不再可用', async (t) => {
  const app = createApp();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.stop());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self' wss:/);
  const library = await fetch(`${base}/vendor/trystero.mjs`);
  assert.match(library.headers.get('content-type'), /javascript/);
  assert.match(await library.text(), /Trystero 0.27.0/);
  assert.equal((await fetch(`${base}/api/rooms`)).status, 404);
  assert.equal((await fetch(`${base}/%2e%2e%2fpackage.json`)).status, 403);
});
