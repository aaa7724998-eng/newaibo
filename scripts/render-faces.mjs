// Redraws src/pwa/faces/*.webp from CHAT_POSES. Needs Playwright with Chromium on this machine;
// it is not a project dependency because only pose changes need it.
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, 'src/pwa/faces');
const H = 900;
const W = H * 1.4; // Same frame as .cast in comic.css, so a still and the live canvas line up.

const { chromium } = createRequire(import.meta.url)('playwright');
const js = buildSync({ entryPoints: [path.join(ROOT, 'src/pwa/faces.ts')], bundle: true, format: 'esm', write: false }).outputFiles[0].text;
const { CHAT_POSES } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

const server = http.createServer((req, res) => {
  const file = path.join(ROOT, 'public', path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
  if (fs.existsSync(file) && fs.statSync(file).isFile()) res.end(fs.readFileSync(file));
  else { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><body style="margin:0">'); }
}).listen(0);
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(`http://localhost:${server.address().port}/`);
  for (const f of ['live2dcubismcore.min.js', 'pixi.min.js', 'cubism4.min.js']) await page.addScriptTag({ url: `/vendor/${f}` });
  await page.evaluate(async ({ W, H }) => {
    const app = new PIXI.Application({ width: W, height: H, backgroundAlpha: 0, preserveDrawingBuffer: true, antialias: true });
    document.body.appendChild(app.view);
    const m = await PIXI.live2d.Live2DModel.from('/models/ug/ugofficial.model3.json', { autoInteract: false });
    m.anchor.set(0.5, 0.5);
    app.stage.addChild(m);
    m.scale.set((0.98 * H) / Math.max(m.internalModel.originalWidth, m.internalModel.originalHeight));
    m.x = W / 2; m.y = H / 2;
    window.pose = {};
    m.internalModel.on('beforeModelUpdate', () => {
      const all = { ParamEyeLOpen: 1, ParamEyeROpen: 1, ...window.pose };
      for (const k in all) m.internalModel.coreModel.setParameterValueById(k, all[k]);
    });
    window.snap = () => { app.renderer.render(app.stage); return app.view.toDataURL('image/webp', 0.84); };
  }, { W, H });
  fs.mkdirSync(OUT, { recursive: true });
  for (const [name, pose] of Object.entries(CHAT_POSES)) {
    await page.evaluate((p) => { window.pose = p; }, pose);
    await page.waitForTimeout(1400); // let hair physics settle
    const url = await page.evaluate(() => window.snap());
    fs.writeFileSync(path.join(OUT, `${name}.webp`), Buffer.from(url.split(',')[1], 'base64'));
  }
} finally {
  await browser.close();
  server.close();
}
