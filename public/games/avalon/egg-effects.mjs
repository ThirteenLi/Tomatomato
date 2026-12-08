const SOUND_KEY = 'avalon-egg-sound';
const LIMIT = 12;

// Anchors use getBoundingClientRect coordinates, so scrolling never adds a page offset.
export function createEggEffects({ anchor }) {
  const canvas = document.createElement('canvas');
  canvas.className = 'egg-effects';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:10000;';
  const context = canvas.getContext('2d');
  if (context) document.body.appendChild(canvas);
  let width = 0, height = 0, frame = 0, destroyed = false;
  let flights = [], splats = [];
  let audio, noise, lastSound = -Infinity;
  let soundEnabled = true;
  try { soundEnabled = window.localStorage.getItem(SOUND_KEY) !== '0'; } catch {}
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');

  function resize() {
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    context?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function unlockSound() {
    if (!soundEnabled || destroyed) return;
    try {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!audio && Audio) audio = new Audio();
      if (audio?.state === 'suspended') audio.resume()?.catch(() => {});
    } catch {}
  }

  function sound(now) {
    if (!soundEnabled || audio?.state !== 'running' || now - lastSound < 80) return;
    lastSound = now;
    try {
      const time = audio.currentTime;
      if (!noise) {
        noise = audio.createBuffer(1, Math.ceil(audio.sampleRate * .12), audio.sampleRate);
        const data = noise.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      }
      const source = audio.createBufferSource();
      const filter = audio.createBiquadFilter();
      const gain = audio.createGain();
      source.buffer = noise;
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(900, time);
      gain.gain.setValueAtTime(.07, time);
      gain.gain.exponentialRampToValueAtTime(.001, time + .12);
      source.connect(filter).connect(gain).connect(audio.destination);
      source.start(time); source.stop(time + .12);
      const pop = audio.createOscillator();
      const popGain = audio.createGain();
      pop.frequency.setValueAtTime(170, time);
      pop.frequency.exponentialRampToValueAtTime(65, time + .08);
      popGain.gain.setValueAtTime(.045, time);
      popGain.gain.exponentialRampToValueAtTime(.001, time + .09);
      pop.connect(popGain).connect(audio.destination);
      pop.start(time); pop.stop(time + .09);
    } catch {}
  }

  function point(playerId) {
    const value = anchor(playerId);
    if (!value || !Number.isFinite(value.x) || !Number.isFinite(value.y)) return null;
    const margin = Math.min(18, width / 2, height / 2);
    return {
      x: Math.max(margin, Math.min(width - margin, value.x)),
      y: Math.max(margin, Math.min(height - margin, value.y)),
    };
  }

  function impact(target, now, reduced) {
    if (splats.length === LIMIT) splats.shift();
    splats.push({ ...target, start: now, duration: reduced ? 240 : 720, reduced,
      drops: Array.from({ length: 9 }, (_, index) => {
        const angle = index / 9 * Math.PI * 2 + Math.random() * .25;
        const distance = 19 + Math.random() * 22;
        return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance, size: 2 + Math.random() * 3, shell: index % 3 === 0 };
      }),
    });
    sound(now);
  }

  function drawEgg(egg, t) {
    const inverse = 1 - t;
    const x = inverse * egg.from.x + t * egg.to.x;
    const middle = Math.max(16, Math.min(egg.from.y, egg.to.y) - egg.arc);
    const y = inverse * inverse * egg.from.y + 2 * inverse * t * middle + t * t * egg.to.y;
    context.save();
    context.translate(x, y); context.rotate(t * Math.PI * 3);
    context.shadowColor = '#2b160d40'; context.shadowBlur = 6;
    context.fillStyle = '#fff8e6';
    context.beginPath(); context.ellipse(0, 0, 9, 12, 0, 0, Math.PI * 2); context.fill();
    context.shadowBlur = 0; context.fillStyle = '#ffffffb0';
    context.beginPath(); context.ellipse(-3, -3, 2.5, 5, -.3, 0, Math.PI * 2); context.fill();
    context.restore();
  }

  function drawSplat(splat, t) {
    const expansion = splat.reduced ? 1 : Math.min(1, t * 7);
    context.save();
    context.translate(splat.x, splat.y);
    context.globalAlpha = Math.min(1, (1 - t) * 2.5);
    context.fillStyle = '#fff4d9';
    context.beginPath(); context.ellipse(0, 2, 24 * expansion, 17 * expansion, -.25, 0, Math.PI * 2); context.fill();
    context.fillStyle = '#ffc13b';
    context.beginPath(); context.ellipse(0, 0, 12 * expansion, 11 * expansion, .2, 0, Math.PI * 2); context.fill();
    for (const drop of splat.drops) {
      const distance = splat.reduced ? 1 : 1 + t * .8;
      const x = drop.x * expansion * distance, y = drop.y * expansion * distance + (splat.reduced ? 0 : t * t * 25);
      context.fillStyle = drop.shell ? '#fff8e6' : '#ffc13b';
      context.beginPath();
      if (drop.shell) {
        context.moveTo(x - drop.size, y + drop.size);
        context.lineTo(x + drop.size, y);
        context.lineTo(x, y - drop.size * 1.5);
        context.closePath();
      } else context.ellipse(x, y, drop.size, drop.size * .7, 0, 0, Math.PI * 2);
      context.fill();
    }
    context.restore();
  }

  function animate(now) {
    frame = 0;
    context.clearRect(0, 0, width, height);
    flights = flights.filter((egg) => {
      const progress = Math.max(0, (now - egg.start) / egg.duration);
      if (progress >= 1) { impact(egg.to, now, false); return false; }
      drawEgg(egg, progress); return true;
    });
    splats = splats.filter((splat) => {
      const progress = Math.max(0, (now - splat.start) / splat.duration);
      if (progress >= 1) return false;
      drawSplat(splat, progress); return true;
    });
    if (flights.length || splats.length) frame = window.requestAnimationFrame(animate);
  }

  function clear() {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0; flights = []; splats = [];
    context?.clearRect(0, 0, width, height);
  }
  function visibility() { if (document.hidden) clear(); }
  resize();
  window.addEventListener('resize', resize, { passive: true });
  document.addEventListener('pointerdown', unlockSound, { passive: true });
  document.addEventListener('visibilitychange', visibility);

  return {
    play({ senderId, targetId }) {
      if (destroyed || !context || document.hidden) return;
      const from = point(senderId), to = point(targetId);
      if (!from || !to) return;
      const now = window.performance.now();
      if (reducedMotion?.matches) impact(to, now, true);
      else {
        if (flights.length === LIMIT) flights.shift();
        flights.push({ from, to, start: now, duration: 480, arc: Math.min(140, Math.hypot(to.x - from.x, to.y - from.y) * .3 + 30) });
      }
      if (!frame) frame = window.requestAnimationFrame(animate);
    },
    toggleSound() {
      soundEnabled = !soundEnabled;
      try { window.localStorage.setItem(SOUND_KEY, soundEnabled ? '1' : '0'); } catch {}
      if (soundEnabled) unlockSound();
      return soundEnabled;
    },
    isSoundEnabled: () => soundEnabled,
    get soundEnabled() { return soundEnabled; },
    destroy() {
      if (destroyed) return;
      destroyed = true; clear(); canvas.remove();
      window.removeEventListener('resize', resize);
      document.removeEventListener('pointerdown', unlockSound);
      document.removeEventListener('visibilitychange', visibility);
      try { audio?.close()?.catch(() => {}); } catch {}
      noise = null;
    },
  };
}
