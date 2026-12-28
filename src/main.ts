import { loadAllAssets } from './assets';
import { NeonRailGame } from './game';

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
  if (!canvas) {
    throw new Error('Missing #game-canvas element');
  }

  // Wait for bundled OFL fonts (non-blocking fallback if fonts take long)
  await Promise.race([
    document.fonts.ready,
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);

  const assets = await loadAllAssets();
  const game = new NeonRailGame(canvas, assets);
  await game.init();
}

bootstrap().catch((err) => {
  console.error('Neon Rail Runner bootstrap failed:', err);
  const gate = document.getElementById('loading-gate');
  if (gate) {
    gate.textContent = 'FAILED TO INITIALIZE — PLEASE RELOAD';
  }
});
