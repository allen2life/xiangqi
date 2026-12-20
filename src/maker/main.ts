import { Application, Sprite } from 'pixi.js';
import { CONFIG } from '../config';
import { createGradientTexture } from '../utils/gradient';
import { initRenderLoop, renderNow } from '../utils/renderLoop';
import { loadEngine } from '../wasm/EngineBridge';
import { preloadPieceIcons } from '../renderers/PieceRenderer';
import { AudioManager } from '../audio/AudioManager';
import { MakerApp } from './MakerApp';
import './maker.css';

async function bootstrap(): Promise<void> {
  // Proactively clear any legacy formal-game Service Worker on the same origin
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations()
      .then((regs) => regs.forEach((r) => { void r.unregister(); }))
      .catch(() => {});
  }
  // Load official WASM engine & piece icons in parallel
  await Promise.all([loadEngine(), preloadPieceIcons()]);
  void AudioManager.getInstance().initialize().catch(() => {});

  const app = new Application();
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const dpr = window.devicePixelRatio || 1;

  await app.init({
    backgroundAlpha: 0,
    antialias: true,
    autoStart: false,
    resolution: Math.min(dpr, isMobile ? 1.5 : 2),
    width: window.innerWidth,
    height: window.innerHeight,
  });

  app.canvas.id = 'pixi-canvas';
  app.canvas.style.width = `${window.innerWidth}px`;
  app.canvas.style.height = `${window.innerHeight}px`;
  document.body.appendChild(app.canvas);

  let bgSprite = createBackground(window.innerWidth, window.innerHeight);
  app.stage.addChildAt(bgSprite, 0);

  const maker = new MakerApp(app);
  initRenderLoop(app);
  renderNow();

  window.addEventListener('resize', () => {
    const cw = window.innerWidth;
    const ch = window.innerHeight;
    app.renderer.resize(cw, ch);
    app.canvas.style.width = `${cw}px`;
    app.canvas.style.height = `${ch}px`;

    bgSprite.removeFromParent();
    bgSprite.destroy();
    bgSprite = createBackground(cw, ch);
    app.stage.addChildAt(bgSprite, 0);
    maker.resize();
    renderNow();
  });
}

function createBackground(w: number, h: number): Sprite {
  const tex = createGradientTexture(w, h, [
    { offset: 0, color: CONFIG.GRADIENT.BG_TOP },
    { offset: 0.5, color: CONFIG.GRADIENT.BG_MID },
    { offset: 1, color: CONFIG.GRADIENT.BG_BOTTOM },
  ], 135);
  const sprite = Sprite.from(tex);
  sprite.width = w;
  sprite.height = h;
  return sprite;
}

void bootstrap();
