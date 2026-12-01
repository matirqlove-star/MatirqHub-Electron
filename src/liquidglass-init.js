import { LiquidGlass } from './vendor/liquidglass.js';

const GLASS_SEL = '#sidebar, #workspace, #rightPanel';
let instance = null;
let retryTimer = null;
let rafMark = 0;
let lastMark = 0;

function glassConfig() {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  return {
    blurAmount: reduced ? 0.08 : 0.10,
    refraction: 0.34,
    chromAberration: 0.02,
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
  const now = performance.now();
  if (now - lastMark < 250) {
    cancelAnimationFrame(rafMark);
    rafMark = requestAnimationFrame(() => { lastMark = performance.now(); try { instance.markChanged(); } catch {} });
    return;
  }
  lastMark = now;
  try { instance.markChanged(); } catch {}
}

async function initLiquidGlass() {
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
  markChanged: markChangedThrottled,
  get instance() { return instance; },
};
