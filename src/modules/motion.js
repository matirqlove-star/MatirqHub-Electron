/* MatirqHub Motion Design System — single RAF loop, profiles, measurable FPS */
(function () {
  const TOKENS = {
    dur: { xs: 90, sm: 160, md: 240, lg: 360, xl: 520 },
    ease: {
      spring: 'cubic-bezier(.22,1.35,.36,1)',
      smooth: 'cubic-bezier(.22,.8,.28,1)',
      exit: 'cubic-bezier(.4,0,1,1)',
      enter: 'cubic-bezier(0,0,.2,1)'
    }
  };
  const PROFILES = {
    quality: { blur: 1, glass: true, parallax: true, ambient: true, shimmer: true, frameCap: 0 },
    balanced: { blur: 0.7, glass: true, parallax: false, ambient: true, shimmer: true, frameCap: 0 },
    performance: { blur: 0.25, glass: false, parallax: false, ambient: false, shimmer: false, frameCap: 30 }
  };
  let profile = 'balanced', prevProfile = '', intensity = 1, reduced = false;
  let running = false, queue = new Set(), raf = 0, last = 0, fps = 0, frames = 0, fpsStart = 0, sampled = false;

  function detect() {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return 'performance';
    const cores = navigator.hardwareConcurrency || 4;
    const mem = navigator.deviceMemory || 4;
    if (cores <= 4 || mem <= 4) return 'performance';
    return 'balanced';
  }
  function apply(p, i) {
    profile = PROFILES[p] ? p : 'balanced';
    intensity = Math.max(0.2, Math.min(1.5, Number(i) || 1));
    reduced = profile === 'performance' || !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    document.body.classList.remove('profile-quality', 'profile-balanced', 'profile-performance');
    document.body.classList.add('profile-' + profile);
    document.body.classList.toggle('reduce-motion', reduced);
    document.documentElement.style.setProperty('--motion-intensity', String(intensity));
    window.matirqLiquidGlass?.setProfile?.(profile, reduced);
    if (prevProfile !== profile) { prevProfile = profile; measure(3000); }
    return profile;
  }
  function frame(fn) {
    queue.add(fn);
    if (!running) { running = true; raf = requestAnimationFrame(tick); }
  }
  function tick(now) {
    const min = PROFILES[profile].frameCap ? 1000 / PROFILES[profile].frameCap : 0;
    if (!min || now - last >= min) {
      last = now;
      for (const fn of queue) { try { fn(now); } catch {} }
      queue.clear();
      frames++;
      if (!fpsStart) fpsStart = now;
      if (now - fpsStart >= 3000) {
        fps = Math.round(frames * 1000 / (now - fpsStart));
        frames = 0; fpsStart = now; sampled = true;
      }
    }
    if (queue.size) raf = requestAnimationFrame(tick); else running = false;
  }
  function animateIn(el, variant = 'fade') {
    if (!el || reduced) return;
    const presets = {
      fade: [{ opacity: 0 }, { opacity: 1 }],
      up: [{ opacity: 0, transform: 'translate3d(0,10px,0)' }, { opacity: 1, transform: 'none' }],
      scale: [{ opacity: 0, transform: 'scale(.97)' }, { opacity: 1, transform: 'none' }],
      slide: [{ opacity: 0, transform: 'translate3d(12px,0,0)' }, { opacity: 1, transform: 'none' }]
    };
    try {
      el.animate(presets[variant] || presets.fade, {
        duration: Math.round(TOKENS.dur.md * intensity),
        easing: TOKENS.ease.smooth, fill: 'none'
      });
    } catch {}
  }
  let measureRaf = 0;
  function measure(duration = 3000) {
    if (measureRaf) cancelAnimationFrame(measureRaf);
    let framesN = 0, start = 0;
    const loop = (now) => {
      if (!start) start = now;
      framesN++;
      if (now - start >= duration) {
        fps = Math.round(framesN * 1000 / (now - start)); sampled = true; report(); return;
      }
      measureRaf = requestAnimationFrame(loop);
    };
    measureRaf = requestAnimationFrame(loop);
  }
  function metrics() { return { profile, intensity, reduced, fps, sampled }; }
  let reportedFps = 0;
  function report() {
    if (!sampled || !fps || fps === reportedFps || !window.matirq?.wsPerfRecord) return;
    reportedFps = fps;
    window.matirq.wsPerfRecord({ label: `UI:${profile}`, metrics: { avgFps: fps, frameTimeMs: Math.round(1000 / fps * 10) / 10 } }).catch?.(() => {});
  }
  function stop() { if (raf) cancelAnimationFrame(raf); running = false; queue.clear(); }

  window.Motion = { TOKENS, PROFILES, detect, apply, frame, animateIn, metrics, report, measure, stop, get profile() { return profile; }, get reduced() { return reduced; } };
})();
