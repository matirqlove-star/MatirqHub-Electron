import { LiquidGlass } from './vendor/liquidglass.js';

const GLASS_SEL = '#sidebar, #workspace, #rightPanel';
let instance = null;
let retryTimer = null;
let rafMark = 0;
let lastMark = 0;
let initAttempts = 0;
let disabled = false;

function glassConfig() {
  const reduced = window.Motion?.reduced || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const quality = window.Motion?.profile === 'quality';
  return {
    blurAmount: reduced ? 0.06 : quality ? 0.13 : 0.09,
    refraction: reduced ? 0.12 : quality ? 0.42 : 0.28,
    chromAberration: reduced ? 0 : quality ? 0.035 : 0.015,
    edgeHighlight: 0.12,
    specular: 0.12,
    fresnel: 0.70,
    distortion: 0.0,
    cornerRadius: 20,
    zRadius: 22,
    opacity: 0.88,
    saturation: 0.03,
    tintStrength: 0.05,
    brightness: 0.01,
    shadowOpacity: 0.10,
    shadowSpread: 8,
    shadowOffsetY: 2,
  };
}

function applyConfigs() {
  document.querySelectorAll(GLASS_SEL).forEach(el => {
    el.dataset.config = JSON.stringify(glassConfig());
  });
}

function markChangedThrottled() {
  if (!instance) return;
  if (window.Motion?.reduced || document.hidden) return;
  const min = window.Motion?.profile === 'performance' ? 1200 : 400;
  const now = performance.now();
  if (now - lastMark < min) {
    cancelAnimationFrame(rafMark);
    rafMark = requestAnimationFrame(() => { lastMark = performance.now(); try { instance.markChanged(); } catch {} });
    return;
  }
  lastMark = now;
  try { instance.markChanged(); } catch {}
}

async function initLiquidGlass() {
  if (disabled || initAttempts >= 2 || window.Motion?.profile === 'performance') { document.body.classList.add('no-webgl'); return null; }
  initAttempts++;
  if (instance) return instance;
  const root = document.getElementById('shell');
  if (!root) return null;
  const glassElements = Array.from(document.querySelectorAll(GLASS_SEL)).filter(el => getComputedStyle(el).display !== 'none');
  if (!glassElements.length) return null;
  applyConfigs();
  try {
    instance = await LiquidGlass.init({ root, glassElements, defaults: glassConfig() });
    root.style.userSelect = '';
    root.style.webkitUserSelect = '';
    document.querySelectorAll(GLASS_SEL).forEach(el => { el.style.overflow = 'hidden'; });
    window.__matirqLiquidGlass = instance;
    console.info('[LiquidGlass] initialized', glassElements.map(e => e.id));
    return instance;
  } catch (err) {
    console.warn('[LiquidGlass] init failed', err);
    instance = null;
    return null;
  }
}

function scheduleInit() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => { initLiquidGlass(); }, 450);
}

window.addEventListener('load', () => {
  scheduleInit();
  // Light observer: only react to layout/panel visibility changes, throttled.
  const shell = document.getElementById('shell');
  if (shell) {
    const obs = new MutationObserver((mutations) => {
      if (!instance) { scheduleInit(); return; }
      const layoutChange = mutations.some(m => m.type === 'attributes' && (m.attributeName === 'class' || m.attributeName === 'hidden' || m.attributeName === 'style'));
      if (layoutChange) markChangedThrottled();
    });
    obs.observe(shell, { attributes: true, subtree: false, attributeFilter: ['class', 'style', 'hidden'] });
  }
  window.addEventListener('resize', markChangedThrottled, { passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) markChangedThrottled(); });
});

window.matirqLiquidGlass = {
  init: initLiquidGlass,
  destroy() { try { instance?.destroy(); } catch {} instance = null; },
  disable() { disabled = true; document.body.classList.add('no-webgl'); this.destroy(); },
  setProfile(p, reduced) { if (reduced || p === 'performance') { this.disable(); return; } if (instance) { applyConfigs(); markChangedThrottled(); } },
  markChanged: markChangedThrottled,
  get instance() { return instance; },
};
