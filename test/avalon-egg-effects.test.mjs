import test from 'node:test';
import assert from 'node:assert/strict';
import { createEggEffects } from '../public/games/avalon/egg-effects.mjs';

function environment({ reduced = false, audioAvailable = true, stored = null } = {}) {
  const previous = { document: globalThis.document, window: globalThis.window };
  const documentEvents = new Map(), windowEvents = new Map(), frames = new Map();
  const context = { eggCount: 0, centers: [], points: [], transforms: [],
    setTransform(...args) { this.transforms.push(args); }, clearRect() {}, save() {}, restore() {},
    translate(...point) { this.centers.push(point); }, rotate() {}, beginPath() {}, fill() {}, closePath() {},
    ellipse() { this.eggCount++; }, moveTo(...point) { this.points.push(point); }, lineTo(...point) { this.points.push(point); },
  };
  const canvas = { style: {}, setAttribute() {}, getContext: () => context, remove() { this.removed = true; } };
  const audio = { count: 0, starts: 0, closes: 0, resumes: 0 };
  let time = 0, nextFrame = 1;
  const parameter = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  const node = () => ({ connect() { return this; }, start() { audio.starts++; }, stop() {}, frequency: parameter, gain: parameter });
  class AudioContext {
    constructor() { this.state = 'suspended'; this.currentTime = 0; this.sampleRate = 1000; audio.count++; }
    resume() { this.state = 'running'; audio.resumes++; return Promise.resolve(); }
    close() { this.state = 'closed'; audio.closes++; return Promise.resolve(); }
    createBuffer(_, length) { return { getChannelData: () => new Float32Array(length) }; }
    createBufferSource() { return node(); }
    createBiquadFilter() { return node(); }
    createGain() { return node(); }
    createOscillator() { return node(); }
  }
  globalThis.document = {
    hidden: false, createElement: () => canvas,
    body: { appendChild(value) { assert.equal(value, canvas); } },
    addEventListener(type, callback) { documentEvents.set(type, callback); },
    removeEventListener(type) { documentEvents.delete(type); },
  };
  globalThis.window = {
    innerWidth: 320, innerHeight: 480, devicePixelRatio: 3,
    localStorage: { getItem: () => stored, setItem(_, value) { stored = value; } },
    matchMedia: () => ({ matches: reduced }), performance: { now: () => time },
    requestAnimationFrame(callback) { const id = nextFrame++; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    addEventListener(type, callback) { windowEvents.set(type, callback); },
    removeEventListener(type) { windowEvents.delete(type); },
    ...(audioAvailable ? { AudioContext } : {}),
  };
  return {
    canvas, context, audio, frames, documentEvents, windowEvents,
    tick(now) { time = now; const pending = [...frames.values()]; frames.clear(); for (const callback of pending) callback(now); },
    setTime(now) { time = now; },
    restore() { globalThis.document = previous.document; globalThis.window = previous.window; },
    get stored() { return stored; },
  };
}

test('鸡蛋刷屏时飞行与碎裂有上限，帧循环闲时停止，视口坐标与DPR受限', () => {
  const env = environment();
  const effects = createEggEffects({ anchor: (id) => id === 'from' ? { x: -100, y: -100 } : id === 'to' ? { x: 1000, y: 1000 } : null });
  try {
    assert.equal(env.canvas.width, 640);
    assert.equal(env.canvas.height, 960);
    assert.match(env.canvas.style.cssText, /pointer-events:none/);
    effects.play({ senderId: 'missing', targetId: 'to' });
    assert.equal(env.frames.size, 0);
    for (let i = 0; i < 1000; i++) effects.play({ senderId: 'from', targetId: 'to' });
    assert.equal(env.frames.size, 1);
    env.tick(240);
    assert.equal(env.context.eggCount, 24); // One egg plus its highlight, for 12 active flights.
    for (const [x, y] of env.context.centers) { assert.ok(x >= 0 && x <= 320); assert.ok(y >= 0 && y <= 480); }
    env.context.eggCount = 0;
    env.tick(500);
    assert.ok(env.context.eggCount <= 12 * 12);
    env.tick(1300);
    assert.equal(env.frames.size, 0);
    effects.play({ senderId: 'from', targetId: 'to' });
    document.hidden = true;
    env.documentEvents.get('visibilitychange')();
    assert.equal(env.frames.size, 0);
    effects.play({ senderId: 'from', targetId: 'to' });
    assert.equal(env.frames.size, 0);
    effects.destroy();
    effects.destroy();
    assert.equal(env.canvas.removed, true);
    assert.equal(env.documentEvents.size, 0);
    assert.equal(env.windowEvents.size, 0);
    effects.play({ senderId: 'from', targetId: 'to' });
    assert.equal(env.frames.size, 0);
  } finally { effects.destroy(); env.restore(); }
});

test('音效首个手势解锁，连击限频，开关持久保存，销毁关闭音频', () => {
  const env = environment({ reduced: true });
  const effects = createEggEffects({ anchor: () => ({ x: 50, y: 50 }) });
  try {
    effects.play({ senderId: 'a', targetId: 'b' });
    assert.equal(env.audio.count, 0);
    assert.equal(effects.soundEnabled, true);
    env.documentEvents.get('pointerdown')();
    assert.equal(env.audio.count, 1);
    assert.equal(env.audio.resumes, 1);
    for (let i = 0; i < 50; i++) effects.play({ senderId: 'a', targetId: 'b' });
    assert.equal(env.audio.starts, 2);
    env.setTime(130);
    effects.play({ senderId: 'a', targetId: 'b' });
    assert.equal(env.audio.starts, 4);
    assert.equal(effects.toggleSound(), false);
    assert.equal(effects.isSoundEnabled(), false);
    assert.equal(env.stored, '0');
    env.setTime(260);
    effects.play({ senderId: 'a', targetId: 'b' });
    assert.equal(env.audio.starts, 4);
    assert.equal(effects.toggleSound(), true);
    assert.equal(env.stored, '1');
    effects.destroy();
    assert.equal(env.audio.closes, 1);
  } finally { effects.destroy(); env.restore(); }
});

test('系统要求减少动态效果时直接显示短暂碎裂，无AudioContext时静默运行', () => {
  const env = environment({ reduced: true, audioAvailable: false, stored: '0' });
  const effects = createEggEffects({ anchor: () => ({ x: 50, y: 50 }) });
  try {
    assert.equal(effects.soundEnabled, false);
    effects.toggleSound();
    env.documentEvents.get('pointerdown')();
    effects.play({ senderId: 'a', targetId: 'b' });
    env.tick(0);
    assert.equal(env.context.centers.length, 1);
    env.tick(241);
    assert.equal(env.frames.size, 0);
    assert.equal(env.audio.starts, 0);
  } finally { effects.destroy(); env.restore(); }
});
