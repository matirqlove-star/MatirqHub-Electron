import { LiquidGlass } from './vendor/liquidglass.js';

const GLASS_SEL = '#sidebar, #workspace, #rightPanel';
let instance = null;
let retryTimer = null;

function glassConfig() {
  return {
    blurAmount: 0.18,
    refraction: 0.55,
    chromAberration: 0.04,
    edgeHighlight: 0.18,
    specular: 0.22,
    fresnel: 0.85,
    distortion: 0.0,
    cornerRadius: 22,
    zRadius: 28,
    opacity: 0.92,
    saturation: 0.06,
    tintStrength: 0.08,
    brightness: 0.02,
    shadowOpacity: 0.18,
    shadowSpread: 14,
    shadowOffsetY: 4,
  };
}

function applyConfigs() {
  document.querySelectorAll(GLASS_SEL).forEach(el => {
    if (!el.dataset.config) el.dataset.config = JSON.stringify(glassConfig());
  });
}

async function initLiquidGlass() {
  if (instance) return instance;
  const root = document.getElementById('shell');
  if (!root) return null;
  const glassElements = Array.from(document.querySelectorAll(GLASS_SEL)).filter(el => el.offsetParent !== null || getComputedStyle(el).display !== 'none');
  if (!glassElements.length) return null;
  applyConfigs();
  try {
    instance = await LiquidGlass.init({
      root,
      glassElements,
      defaults: glassConfig(),
    });
    // Keep layout sane after library mutates styles
    document.querySelectorAll(GLASS_SEL).forEach(el => {
      el.style.overflow = '';
      el.style.overflow = 'hidden';
      if (el.id === 'workspace') el.style.overflow = 'hidden';
      if (el.id === 'sidebar') el.style.overflow = 'hidden';
      if (el.id === 'rightPanel') el.style.overflow = 'hidden';
    });
    root.style.userSelect = '';
    root.style.webkitUserSelect = '';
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
  retryTimer = setTimeout(() => { initLiquidGlass(); }, 350);
}

window.addEventListener('load', () => {
  scheduleInit();
  // Re-init when layout changes significantly (panel toggles etc.)
  const obs = new MutationObserver(() => {
    if (!instance) scheduleInit();
    else instance.markChanged?.();
  });
  obs.observe(document.getElementById('shell') || document.body, { attributes: true, subtree: true, attributeFilter: ['class', 'style', 'hidden'] });
});

window.matirqLiquidGlass = {
  init: initLiquidGlass,
  destroy() { try { instance?.destroy(); } catch {} instance = null; },
  get instance() { return instance; },
};
