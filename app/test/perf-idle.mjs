import { chromium } from 'playwright';
import { SHELL_EXE } from './lib/chrome-path.mjs';
const BASE = process.argv[2]; const RATE = 4;
const EXE = SHELL_EXE;
const b = await chromium.launch({ executablePath: EXE });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const phone of [true, false]) {
 const ctx = await b.newContext(phone ? { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 800 } });
 const page = await ctx.newPage();
 if (process.env.PUBLIC_DIR) await page.route(/\/app\.(js|css)(\?|$)/, (r) => r.fulfill({ path: process.env.PUBLIC_DIR + '/' + new URL(r.request().url()).pathname.split('/').pop() })); const cdp = await ctx.newCDPSession(page); await cdp.send('Performance.enable');
 await page.goto(BASE + '/#/'); await page.waitForSelector('.srow'); await sleep(2500);
 const id = process.argv[3]; if (id) { await page.goto(BASE + '/#/s/' + id); await sleep(3000); }
 if (phone && !id) { await page.evaluate(() => document.getElementById('app').classList.add('drawer-open')); await sleep(800); }
 await cdp.send('Emulation.setCPUThrottlingRate', { rate: RATE });
 const m = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
 await page.evaluate(() => { window.__mut = {}; new MutationObserver((l) => { for (const r of l) { let e = r.target.nodeType === 1 ? r.target : r.target.parentElement; let k = ''; for (let i = 0; e && i < 6 && !k; i++, e = e.parentElement) if (e.id) k = '#' + e.id; const c = (r.target.nodeType===1?r.target:r.target.parentElement)?.className; k += ' ' + (typeof c === 'string' ? c.split(' ')[0] : ''); window.__mut[k] = (window.__mut[k] || 0) + 1; } }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true }); });
 const a = await m(); await sleep(Number(process.env.SECS || 5) * 1000); const z = await m();
 const anims = await page.evaluate(() => document.getAnimations().filter(a=>a.playState==='running').map(a => (a.animationName||a.constructor.name) + ':' + (a.effect?.target?.className?.baseVal ?? a.effect?.target?.className ?? '') ).reduce((o,k)=>(o[k]=(o[k]||0)+1,o),{}));
 console.log(phone ? 'PHONE' : 'DESKTOP', id || 'home', 'per 5s idle: task', Math.round((z.TaskDuration-a.TaskDuration)*1000), 'ms script', Math.round((z.ScriptDuration-a.ScriptDuration)*1000), 'style', Math.round((z.RecalcStyleDuration-a.RecalcStyleDuration)*1000), 'ms x', z.RecalcStyleCount-a.RecalcStyleCount, 'layout', Math.round((z.LayoutDuration-a.LayoutDuration)*1000), 'ms x', z.LayoutCount-a.LayoutCount, 'nodes', z.Nodes);
 console.log('  muts', JSON.stringify(Object.entries(await page.evaluate(() => window.__mut)).sort((x,y)=>y[1]-x[1]).slice(0,14)));
 console.log('  anims', JSON.stringify(anims));
 await ctx.close();
}
await b.close();
