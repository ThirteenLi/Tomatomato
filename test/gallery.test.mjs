import test from 'node:test';
import assert from 'node:assert/strict';
import { invitationTarget } from '../public/games.mjs';

test('大厅兼容旧番茄邀请，并保留子目录、查询参数与完整房间信息', () => {
  const hash = '#room=123456~abcdefghijklmnopqrstuv';
  assert.equal(invitationTarget(`https://example.com/${hash}`), `https://example.com/games/tomatomato/index.html${hash}`);
  assert.equal(invitationTarget(`https://example.com/collection/index.html?from=friend${hash}`), `https://example.com/collection/games/tomatomato/index.html?from=friend${hash}`);
  assert.equal(invitationTarget(`https://example.com/collection/${hash}`), `https://example.com/collection/games/tomatomato/index.html${hash}`);
  assert.equal(invitationTarget(`https://example.com/games/collection/index.html${hash}`), `https://example.com/games/collection/games/tomatomato/index.html${hash}`);
});

test('大厅按邀请中的游戏分发，不把其他游戏的邀请带入番茄房间', () => {
  const hash = '#game=tomatomato&room=123456~abcdefghijklmnopqrstuv';
  assert.equal(invitationTarget(`https://example.com/${hash}`), `https://example.com/games/tomatomato/index.html${hash}`);
  assert.equal(invitationTarget('https://example.com/#game=other&room=123456~abcdefghijklmnopqrstuv'), null);
  assert.equal(invitationTarget('https://example.com/#games'), null);
  assert.equal(invitationTarget('https://example.com/#game=tomatomato'), null);
  const avalonHash = '#game=avalon&room=123456~abcdefghijklmnopqrstuv';
  assert.equal(invitationTarget(`https://example.com/${avalonHash}`), `https://example.com/games/avalon/index.html${avalonHash}`);
  assert.equal(invitationTarget(`https://example.com/collection/index.html${avalonHash}`), `https://example.com/collection/games/avalon/index.html${avalonHash}`);
});
