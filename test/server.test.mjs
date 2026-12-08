import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';
import { games } from '../public/games.mjs';

test('静态预览可独立提供联机资源与 WebSocket CSP，旧 API 不再可用', async (t) => {
  const app = createApp();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(() => app.stop());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const page = await fetch(base);
  assert.equal(page.status, 200);
  const gallery = await page.text();
  assert.match(gallery, /游戏小馆/);
  assert.match(gallery, /gallery\.mjs/);
  assert.doesNotMatch(gallery, /src="\.\/app\.mjs"/);
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self' wss:/);
  for (const game of games) {
    const entry = new URL(game.href, `${base}/`);
    const gamePage = await fetch(entry);
    assert.equal(gamePage.status, 200, entry.href);
    const html = await gamePage.text();
    assert.match(html, /返回大厅/);
    const references = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
    const resources = new Set([new URL(game.cover, `${base}/`).href, ...references.map((path) => new URL(path, entry).href)]);
    for (const url of resources) {
      const resource = new URL(url);
      if (resource.origin !== base) continue;
      assert.equal((await fetch(resource)).status, 200, resource.href);
    }
  }
  for (const path of ['game.mjs', 'room-client.mjs']) {
    assert.equal((await fetch(`${base}/games/tomatomato/${path}`)).status, 200);
  }
  const library = await fetch(`${base}/vendor/trystero.mjs`);
  assert.match(library.headers.get('content-type'), /javascript/);
  assert.match(await library.text(), /Trystero 0.27.0/);
  assert.equal((await fetch(`${base}/api/rooms`)).status, 404);
  assert.equal((await fetch(`${base}/%2e%2e%2fpackage.json`)).status, 403);
});
