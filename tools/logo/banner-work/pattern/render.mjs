// Renders banner.html to exactly 1500x500 PNG via headless Brave over CDP (no deps).
import { spawn } from 'child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import path from 'path'; import os from 'os';
const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] || path.resolve(here, '../../out/x-banner-pattern.png');
const prof = mkdtempSync(path.join(os.tmpdir(), 'poomp-banner-'));
const port = 9300 + Math.floor(Math.random() * 500);
const br = spawn('/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', ['--headless=new', '--hide-scrollbars', '--no-first-run', '--force-device-scale-factor=1', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--window-size=1500,500', 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  let tabs; for (let i = 0; i < 60; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (tabs.find(t => t.type === 'page')) break; } catch {} await sleep(250); }
  const ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pend = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m.result); pend.delete(m.id); } };
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 500, deviceScaleFactor: 1, mobile: false });
  await send('Page.enable');
  await send('Page.navigate', { url: pathToFileURL(path.join(here, 'banner.html')).href });
  for (let i = 0; i < 60; i++) {
    await sleep(300);
    const r = await send('Runtime.evaluate', { expression: `document.readyState==='complete' && document.fonts.status==='loaded' && window.__drawn===true ? [...document.fonts].map(f=>f.family+' '+f.weight+' '+f.status).join(' | ') : ''`, returnByValue: true });
    if (r?.result?.value) { console.log('fonts:', r.result.value); break; }
  }
  await sleep(400);
  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1500, height: 500, scale: 1 } });
  writeFileSync(out, Buffer.from(shot.data, 'base64'));
  console.log('wrote', out);
  ws.close();
} finally { br.kill('SIGKILL'); await sleep(300); try { rmSync(prof, { recursive: true, force: true }); } catch {} }
