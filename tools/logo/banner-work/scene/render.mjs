// renders index.html -> ../../out/x-banner-scene.png (1500x500) with playwright-core + Brave
import { createRequire } from 'module';
import path from 'path'; import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(process.env.PW_DIR + '/x.js');
const { chromium } = require('playwright-core');
const b = await chromium.launch({ executablePath:'/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless:true });
const p = await b.newPage({ viewport:{width:1500,height:500}, deviceScaleFactor:1 });
await p.goto('file://'+path.join(here,'index.html'),{waitUntil:'networkidle'});
await p.evaluate(()=>document.fonts.ready);
console.log('fonts', await p.evaluate(()=>[...document.fonts].map(f=>f.family+' '+f.weight+' '+f.status).join(', ')));
await p.waitForTimeout(300);
await p.locator('#b').screenshot({ path: path.join(here,'../../out/x-banner-scene.png') });
await b.close();
