// Draws the 3D bluebird and eagle (bird.js, posed by anim.js) into the sheets of pictures in icons/birds/.
// Only needed to change how the birds look. In this folder: npm i --no-save three playwright && npx playwright install chromium
// Then: node render.mjs bluebird, or node render.mjs eagle
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const kind = process.argv[2], here = new URL('./', import.meta.url);
const page = '<script type="importmap">{"imports":{"three":"/node_modules/three/build/three.module.js"}}</script><body></body>';
const server = createServer((q, s) => {
  try {
    const body = q.url === '/' ? page : readFileSync(new URL('.' + q.url, here));
    s.setHeader('content-type', q.url === '/' ? 'text/html' : 'text/javascript'); s.end(body);
  } catch { s.statusCode = 404; s.end(); }
}).listen(0);
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const p = await browser.newPage();
await p.goto('http://localhost:' + server.address().port + '/');
const made = await p.evaluate(async (k) => (await import('/anim.js')).run(k), kind);
if (made.clip.length) console.log('Cut off at the edge in pictures', [...new Set(made.clip)].join(', '));
writeFileSync(new URL('../../icons/birds/' + kind + '.webp', here), Buffer.from(made.url.split(',')[1], 'base64'));
await browser.close(); server.close();
