#!/usr/bin/env node
// Browser smoke test for the gpx-map shortcode.
//
// Builds a throw-away Hugo site from exampleSite, serves it and drives a real
// Chromium through the maps. Covers the regressions that bit us before:
//   * a page-level `const L` shadowing window.L
//   * a Leaflet that shows up late (or never)
//   * GPX paths that have to survive a nested page / sub-path baseURL
//   * the elevation chart being drawn while its container has no size
//
// Requirements: hugo on PATH (or HUGO_BIN), node >= 18, playwright
// (`npm i playwright` or `npx playwright install chromium`).
//
// Run: node tests/browser-smoke.mjs [--keep]

import { execFileSync } from 'node:child_process';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import { cpSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname, resolve } from 'node:path';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const TMP = join(ROOT, 'tests/.tmp');
const SITE = join(TMP, 'site');
const HUGO_BIN = process.env.HUGO_BIN || 'hugo';
const KEEP = process.argv.includes('--keep');

let playwright;
async function loadPlaywright() {
  for (const mod of ['playwright', 'playwright-core']) {
    try { return await import(mod); } catch { /* try next */ }
  }
  if (process.env.PLAYWRIGHT_MODULE) {
    // Point at any node_modules directory that contains playwright.
    const req = createRequire(join(process.env.PLAYWRIGHT_MODULE, 'index.js'));
    for (const mod of ['playwright', 'playwright-core']) {
      try { return req(mod); } catch { /* try next */ }
    }
  }
  return null;
}
playwright = await loadPlaywright();
if (!playwright) {
  console.error('browser-smoke: playwright not found. Install with `npm i playwright` and `npx playwright install chromium`,');
  console.error('or point PLAYWRIGHT_MODULE at a node_modules directory containing playwright and CHROME_PATH at a Chromium binary.');
  process.exit(2);
}

let failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) console.log(`  ok   ${name}`);
  else { failed++; console.log(`  FAIL ${name}${detail ? '\n       ' + detail : ''}`); }
};
const section = t => console.log(`\n${t}`);

// ------------------------------------------------------------------ fixture
async function buildFixture() {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });
  cpSync(join(ROOT, 'exampleSite'), SITE, {
    recursive: true,
    filter: src => !/\/(public|resources|\.hugo_build\.lock)$/.test(src),
  });

  await writeFile(join(SITE, 'go.mod'), `module exampleSite

go 1.22.0

replace github.com/karstenmueller/hugo-gpx-module => ${ROOT}

require github.com/karstenmueller/hugo-gpx-module v1.2.2 // indirect
`);

  await writeFile(join(SITE, 'hugo.toml'), `baseURL = 'http://example.invalid/'
languageCode = 'en-us'
title = 'GPX Module Test Site'

[module]
  [[module.imports]]
    path = "github.com/karstenmueller/hugo-gpx-module"

[params.gpx]
  defaultLayer = "osm"
  showStats = true

[markup.goldmark.renderer]
  unsafe = true
`);

  // Fixture: a page-level lexical `const L` that shadows window.L.
  await writeFile(join(SITE, 'content/global-shadow.md'), `---
title: "Global L shadowing"
---

<script>const L = { version: "not-leaflet" };</script>

{{< gpx-map file="gpx/global.gpx" file2="gpx/global.gpx" height="400px" >}}
`);

  // Fixture: hostile shortcode parameter must not break out of the config script.
  await writeFile(join(SITE, 'content/escaping.md'), `---
title: "Escaping"
---

{{< gpx-map file="gpx/global.gpx" height="300px" elevation-color="x'</script><img src=x onerror=alert(1)>" >}}
`);

  // Fixtures: marine mode with the unit toggle, and marine mode without depth shading.
  await writeFile(join(SITE, 'content/marine-toggle.md'), `---
title: "Marine with unit toggle"
---

{{< gpx-map file="marine.gpx" show-seamarks="true" show-unit-toggle="true" height="400px" >}}
`);
  // Fixture: unit values ("M", its alias "nm", and invalid "m").
  await writeFile(join(SITE, 'content/units.md'), `---
title: "Units"
---

{{< gpx-map file="marine.gpx" units="M" height="300px" >}}
{{< gpx-map file="marine.gpx" units="nm" height="300px" >}}
{{< gpx-map file="marine.gpx" units="m" height="300px" >}}
`);
  await writeFile(join(SITE, 'content/marine-no-depth.md'), `---
title: "Marine without depth shading"
---

{{< gpx-map file="marine.gpx" show-seamarks="true" depth-shading="false" height="400px" >}}
`);

  // Fixture: path resolution variants.
  await writeFile(join(SITE, 'content/paths.md'), `---
title: "Path resolution"
---

Plain relative: {{< gpx-map file="test.gpx" height="200px" >}}

Root relative: {{< gpx-map file="/test.gpx" height="200px" >}}

Parent relative: {{< gpx-map file="../test.gpx" height="200px" >}}

Absolute URL: {{< gpx-map file="https://example.com/track.gpx" height="200px" >}}
`);

  const build = (extra) => execFileSync(HUGO_BIN, ['--source', SITE, '--quiet', ...extra], { stdio: 'pipe' });
  build(['-d', join(SITE, 'public')]);
  // Sub-path baseURL: verifies that relative GPX paths are resolved via relURL.
  build(['-d', join(SITE, 'public/sub'), '--baseURL', 'http://localhost:1/sub/']);

  const resolved = await readFile(join(SITE, 'public/paths/index.html'), 'utf8');
  return resolved;
}

// -------------------------------------------------------------- static files
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.gpx': 'application/gpx+xml', '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.xml': 'application/xml',
  '.woff2': 'font/woff2', '.map': 'application/json',
};

function serve(dir) {
  const server = createServer(async (req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    let file = resolve(dir, '.' + url);
    if (!file.startsWith(dir)) { res.writeHead(403).end(); return; }
    try {
      if (statSync(file).isDirectory()) file = join(file, 'index.html');
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

// ------------------------------------------------------------------- helpers
const wait = ms => new Promise(r => setTimeout(r, ms));

// Solid-colour 256x256 RGBA PNG, for faking tile servers.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = buf => { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function solidPng([r, g, b, a = 255], size = 256) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8 bit RGBA
  const row = Buffer.alloc(1 + size * 4);
  for (let x = 0; x < size; x++) row.set([r, g, b, a], 1 + x * 4);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function loadPage(ctx, url, opts = {}) {
  const page = await ctx.newPage();
  const errors = [];
  const notFound = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().split('\n')[0].slice(0, 160)); });
  page.on('pageerror', e => errors.push('pageerror: ' + String(e.message).split('\n')[0].slice(0, 160)));
  page.on('response', r => { if (r.status() >= 400 && r.url().startsWith(opts.origin || '')) notFound.push(r.status() + ' ' + r.url()); });
  if (opts.route) await opts.route(page);
  await page.goto(url, { waitUntil: 'load' });
  return { page, errors, notFound };
}

async function mapState(page) {
  return page.evaluate(() => [...document.querySelectorAll('.gpx-map')].map(m => {
    const sec = m.closest('.gpx-map-container');
    const loader = m.querySelector('.gpx-loading');
    const svg = sec.querySelector('.elevation-chart-wrapper svg');
    const rect = svg && svg.querySelector('rect');
    return {
      init: m.classList.contains('leaflet-container'),
      loaderHidden: loader ? getComputedStyle(loader).display === 'none' : true,
      markers: m.querySelectorAll('.leaflet-marker-icon').length,
      routes: sec.querySelectorAll('.gpx-route-checkbox').length,
      selectorVisible: (() => { const s = sec.querySelector('.gpx-route-selector'); return s ? getComputedStyle(s).display !== 'none' : false; })(),
      elevation: svg ? svg.querySelectorAll('path').length : 0,
      chartWidth: rect ? Number(rect.getAttribute('width')) : null,
      chartHeight: rect ? Number(rect.getAttribute('height')) : null,
    };
  }));
}

async function initAllMaps(page) {
  const maps = page.locator('.gpx-map');
  for (let i = 0; i < await maps.count(); i++) {
    await maps.nth(i).scrollIntoViewIfNeeded();
    await wait(1500);
  }
  await wait(500);
}

// ---------------------------------------------------------------------- main
const resolvedHtml = await buildFixture();
const server = await serve(join(SITE, 'public'));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await playwright.chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--no-sandbox'],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
// Keep the test hermetic: map tiles, WMS images and other external requests get an
// empty transparent PNG, so results do not depend on the network or third-party servers.
const EMPTY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
await ctx.route(url => !url.href.startsWith(base), r => r.fulfill({
  status: 200, contentType: 'image/png', body: EMPTY_PNG,
  headers: { 'access-control-allow-origin': '*' },
}));

try {
  // ---------------------------------------------------------------- expected
  // pages: [path, expected routes per map (null = don't care), expect selector?]
  const EXPECT = [
    { path: '/', maps: 5, routes: [1, 1, 2, 2, 0] },
    // second marine map starts with speed-profile="false": no chart until the 📈 button
    { path: '/marine/', maps: 2, routes: [1, 1], charts: [true, false] },
    { path: '/bundle-test/', maps: 2, routes: [1, 1] },
    { path: '/global-shadow/', maps: 1, routes: [2] },
  ];

  section('Rendering (all demo pages, lazy loading triggered)');
  for (const exp of EXPECT) {
    const { page, errors, notFound } = await loadPage(ctx, base + exp.path, { origin: base });
    await initAllMaps(page);
    const state = await mapState(page);
    const detail = JSON.stringify(state);
    check(`${exp.path}: no console errors`, errors.length === 0, errors.join('\n       '));
    check(`${exp.path}: no failed requests`, notFound.length === 0, notFound.join('\n       '));
    check(`${exp.path}: ${exp.maps} maps initialised`, state.length === exp.maps && state.every(m => m.init), detail);
    check(`${exp.path}: loaders hidden`, state.every(m => m.loaderHidden), detail);
    check(`${exp.path}: route counts ${exp.routes.join('/')}`, JSON.stringify(state.map(m => m.routes)) === JSON.stringify(exp.routes), detail);
    check(`${exp.path}: route selection rendered`, state.filter(m => m.selectorVisible).length === exp.routes.filter(r => r > 0).length, detail);
    check(`${exp.path}: profile charts drawn`, state.every((m, i) => (exp.charts?.[i] ?? true) ? m.elevation >= 1 : m.elevation === 0), detail);
    check(`${exp.path}: no negative chart dimensions`, state.every(m => (m.chartWidth ?? 1) > 0 && (m.chartHeight ?? 1) > 0), detail);
    await page.close();
  }

  section('Stylesheet delivery');
  {
    const { page, errors } = await loadPage(ctx, base + '/', { origin: base });
    await page.locator('.gpx-map').first().scrollIntoViewIfNeeded();
    await wait(1500);
    const css = await page.evaluate(() => {
      const link = [...document.querySelectorAll('link[rel=stylesheet]')].map(l => l.href).find(h => h.includes('gpx-module'));
      const cs = getComputedStyle(document.querySelector('.gpx-map-container'));
      const chart = getComputedStyle(document.querySelector('.elevation-chart-wrapper'));
      return {
        link: !!link,
        isolation: cs.isolation,
        zIndex: cs.zIndex,
        position: cs.position,
        chartRadius: chart.borderRadius,
      };
    });
    check('module stylesheet linked', css.link);
    check('styles reach the browser (container isolated)', css.isolation === 'isolate' && css.zIndex === '1' && css.position === 'relative', JSON.stringify(css));
    check('chart styling applied', css.chartRadius === '8px', JSON.stringify(css));
    check('no console errors', errors.length === 0, errors.join('\n       '));
    await page.close();
  }

  section('Lazy loading stays lazy');
  {
    const { page, errors } = await loadPage(ctx, base + '/');
    await wait(2000);
    const before = await mapState(page);
    check('maps below the fold are not initialised yet', before.some(m => !m.init), JSON.stringify(before.map(m => m.init)));
    await page.locator('.gpx-map').last().scrollIntoViewIfNeeded();
    await wait(2500);
    const after = await mapState(page);
    check('map initialises once scrolled into view', after[after.length - 1].init, JSON.stringify(after.map(m => m.init)));
    check('already visible maps stay initialised', after.slice(0, 2).every(m => m.init), JSON.stringify(after.map(m => m.init)));
    check('no console errors while scrolling', errors.filter(e => !e.includes('404')).length === 0, errors.join('\n       '));
    await page.close();
  }

  section('GPX path resolution');
  {
    const paths = [...resolvedHtml.matchAll(/gpxFiles\.push\("([^"]*)"\)/g)]
      .map(m => m[1].replace(/\\\//g, '/'));
    check('resolved in document order', JSON.stringify(paths) === JSON.stringify([
      '/test.gpx',                    // plain relative -> baseURL
      '/test.gpx',                    // root relative -> verbatim
      '../test.gpx',                  // parent relative -> verbatim
      'https://example.com/track.gpx',// absolute URL -> verbatim
    ]), JSON.stringify(paths));
    check('page bundle resource still wins',
      (await readFile(join(SITE, 'public/bundle-test/index.html'), 'utf8')).includes('bundle-test\\/track.gpx'));
    check('global asset still resolves',
      (await readFile(join(SITE, 'public/bundle-test/index.html'), 'utf8')).includes('\\/gpx\\/global.gpx'));
  }

  section('Script loading (inline loader, keeps order)');
  {
    // The shortcode injects Leaflet, d3 and the module once per page from an inline
    // loader guarded by window.__hugoGpxModuleAssets (Page.Store/Scratch do not survive
    // `hugo server` rebuilds). Scripts are added with async=false to keep their order.
    const { page, errors } = await loadPage(ctx, base + '/', { origin: base });
    await wait(1500);
    const dom = await page.evaluate(() => [...document.querySelectorAll('script[src]')]
      .map(s => ({ src: s.src.split('/').pop(), async: s.async })));
    const names = dom.map(d => d.src);
    const idx = re => names.findIndex(n => re.test(n));
    check('loader injects leaflet, d3, module in that order',
      idx(/^leaflet\.min/) >= 0 && idx(/^leaflet\.min/) < idx(/^d3\.min/) && idx(/^d3\.min/) < idx(/^gpx-map\.min/), names.join(', '));
    check('injected scripts keep their order (async=false)', dom.filter(d => /leaflet|d3|gpx-map/.test(d.src)).every(d => d.async === false), JSON.stringify(dom));
    check('no console errors', errors.length === 0, errors.join('\n       '));
    await page.close();
  }
  {
    // the inline init script polls for GPXMapHandler; a deferred module script
    // must still be picked up
    const { page, errors } = await loadPage(ctx, base + '/', {
      origin: base,
      route: p => p.route('**/js/gpx-map.min.*.js', async r => { await wait(1500); await r.continue(); }),
    });
    await page.locator('.gpx-map').first().scrollIntoViewIfNeeded();
    await wait(4000);
    const state = await mapState(page);
    check('map initialises when the module script arrives late', state[0].init, JSON.stringify(state[0]));
    check('no console errors', errors.length === 0, errors.join('\n       '));
    await page.close();
  }

  section('Escaping of shortcode parameters');
  {
    const html = await readFile(join(SITE, 'public/escaping/index.html'), 'utf8');
    check('payload does not break out of the script tag', !html.includes('<img src=x'), 'raw payload found in HTML');
    check('payload is escaped in the config', /\\u003c|\\x3c/.test(html), 'no escaped < found');
    const { page, errors } = await loadPage(ctx, base + '/escaping/', { origin: base });
    await page.locator('.gpx-map').first().scrollIntoViewIfNeeded();
    await wait(2500);
    const state = await mapState(page);
    check('page still renders a map', state.length === 1 && state[0].init, JSON.stringify(state));
    check('no uncaught exceptions', errors.filter(e => e.startsWith('pageerror')).length === 0, errors.join('\n       '));
    await page.close();
  }

  section('Assets loaded once per page');
  {
    const { page } = await loadPage(ctx, base + '/', { origin: base });
    await wait(1500);
    const a = await page.evaluate(() => ({
      scripts: [...document.querySelectorAll('script[src]')].map(s => s.src.split('/').pop()),
      styles: [...document.querySelectorAll('link[rel=stylesheet]')].map(l => l.href.split('/').pop()),
      loaders: [...document.querySelectorAll('script:not([src])')].filter(s => s.textContent.includes('__hugoGpxModuleAssets')).length,
    }));
    check('every map carries the guarded loader', a.loaders === 5, `${a.loaders} loaders`);
    check('5 maps load the module script once', a.scripts.filter(s => /gpx-map\.min/.test(s)).length === 1, a.scripts.join(', '));
    check('vendor scripts once each', a.scripts.filter(s => /leaflet\.min/.test(s)).length === 1 && a.scripts.filter(s => /d3\.min/.test(s)).length === 1, a.scripts.join(', '));
    check('module stylesheet once', a.styles.filter(s => /gpx-module\.min|style\.min/.test(s)).length === 1, a.styles.join(', '));
    check('leaflet stylesheet once', a.styles.filter(s => /leaflet\.min/.test(s)).length === 1, a.styles.join(', '));
    await page.close();
  }

  section('No IntersectionObserver (fallback path)');
  {
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e.message).split('\n')[0]));
    await page.addInitScript(() => { delete window.IntersectionObserver; });
    await page.goto(base + '/bundle-test/', { waitUntil: 'load' });
    await wait(2500);
    const state = await mapState(page);
    check('maps initialise without IntersectionObserver', state.length === 2 && state.every(m => m.init), JSON.stringify(state.map(m => m.init)));
    check('no uncaught exceptions', errors.length === 0, errors.join('\n       '));
    await page.close();
  }

  section('Unit toggle (nautical)');
  {
    const { page, errors } = await loadPage(ctx, base + '/marine-toggle/', { origin: base });
    await page.locator('.gpx-map').first().scrollIntoViewIfNeeded();
    await wait(2500);
    const read = () => page.evaluate(() => {
      const sec = document.querySelector('.gpx-map-container');
      const svg = sec.querySelector('.elevation-chart-wrapper svg');
      const ticks = svg ? [...svg.querySelectorAll('text')].map(t => t.textContent.trim()).filter(Boolean) : [];
      return {
        summaryValue: sec.querySelector('[data-stat="distance"]')?.textContent.trim(),
        summaryUnit: /\((\w+)\)/.exec(sec.querySelector('[data-stat="distance"]')?.nextElementSibling?.textContent.trim() || '')?.[1] || null,
        axisUnit: (ticks.find(t => /\bkm\b|\bM\b/.test(t)) || '').split(' ').pop() || null,
        speedAxis: ticks.filter(t => /\bkn\b/.test(t)).length,
      };
    });
    const before = await read();
    check('marine map defaults to nautical miles', before.summaryUnit === 'M' && before.axisUnit === 'M', JSON.stringify(before));
    check('summary distance is a bare number (unit only in the label)', /^[\d.]+$/.test(before.summaryValue), JSON.stringify(before));
    check('marine chart is the speed profile (kn axis)', before.speedAxis > 0, JSON.stringify(before));
    await page.locator('[data-action="unit-toggle"]').first().click();
    await wait(1200);
    const after = await read();
    check('toggle switches summary and chart to km', after.summaryUnit === 'km' && after.axisUnit === 'km', JSON.stringify(after));
    await page.locator('[data-action="unit-toggle"]').first().click();
    await wait(1200);
    const back = await read();
    check('toggle switches back to M', back.summaryUnit === 'M' && back.axisUnit === 'M', JSON.stringify(back));
    check('no console errors', errors.length === 0, errors.join('\n       '));
    await page.close();
  }

  section('Unit option values');
  {
    const { page, errors } = await loadPage(ctx, base + '/units/', { origin: base });
    // Labels as rendered by Hugo, before any script runs.
    const html = await (await fetch(base + '/units/')).text();
    const rendered = [...html.matchAll(/\((km|M|nm|m)\)<\/div>/g)].map(m => m[1]);
    check('units="M" and alias "nm" render M, invalid "m" falls back to km',
      rendered.join() === 'M,M,km', rendered.join());
    check('no console errors', errors.length === 0, errors.join('\n       '));
    await page.close();
  }

  section('Marine mode layers');
  {
    const layerState = async (path) => {
      const { page, errors } = await loadPage(ctx, base + path, { origin: base });
      await page.locator('.gpx-map').first().scrollIntoViewIfNeeded();
      await wait(3000);
      const st = await page.evaluate(() => {
        const sec = document.querySelector('.gpx-map-container');
        const labels = [...sec.querySelectorAll('.leaflet-control-layers-overlays label')]
          .map(l => ({ name: l.textContent.trim(), on: l.querySelector('input').checked }));
        return {
          labels,
          depthTiles: sec.querySelectorAll('.leaflet-gpxDepth-pane canvas, .leaflet-gpxDepth-pane img').length,
          gainLoss: [...sec.querySelectorAll('[data-stat]')].map(e => e.dataset.stat).filter(s => /gain|loss|elevation/i.test(s)),
        };
      });
      return { page, errors, st };
    };
    const on = await layerState('/marine-toggle/');
    const depth = on.st.labels.find(l => /depth|Meeresprofil/i.test(l.name));
    const marks = on.st.labels.find(l => /seamark|Seezeichen/i.test(l.name));
    check('seamarks overlay on by default', marks && marks.on, JSON.stringify(on.st.labels));
    check('sea depth profile overlay on by default', depth && depth.on, JSON.stringify(on.st.labels));
    check('depth tiles drawn', on.st.depthTiles > 0, `${on.st.depthTiles} tiles`);
    check('no console errors', on.errors.length === 0, on.errors.join('\n       '));
    await on.page.close();

    const off = await layerState('/marine-no-depth/');
    const depthOff = off.st.labels.find(l => /depth|Meeresprofil/i.test(l.name));
    check('depth-shading="false" starts without the depth profile', depthOff && !depthOff.on && off.st.depthTiles === 0,
      JSON.stringify({ labels: off.st.labels, tiles: off.st.depthTiles }));
    await off.page.close();
  }

  section('Depth bands (EMODnet colours, land mask)');
  {
    // EMODnet delivers the depth packed into red/green (see gpx-map.js, DEPTH_CODE);
    // fake the server with solid tiles of one depth and read the band colour drawn.
    const code = d => d > -30 ? [255, Math.round((d + 30) / 38.5 * 255), 0]
      : d > -100 ? [Math.round(170 + (d + 100) / 70 * 85), 0, 0] : [Math.round(120 + (d + 250) / 150 * 50), 0, 0];
    const WATER = [208, 207, 212], LAND = [239, 239, 239]; // Esri Light Gray Canvas
    const probe = async (depth, mask) => {
      const page = await ctx.newPage();
      const depthPng = solidPng(depth > 8.5 ? [255, 255, 0, 0] : code(depth)); // above +8.5 m the server sends transparent
      await page.route(/ows\.emodnet-bathymetry\.eu/, r => r.fulfill({ status: 200, contentType: 'image/png', body: depthPng, headers: { 'access-control-allow-origin': '*' } }));
      await page.route(/World_Light_Gray_Base/, r => r.fulfill({ status: 200, contentType: 'image/png', body: solidPng(mask), headers: { 'access-control-allow-origin': '*' } }));
      await page.goto(base + '/marine-toggle/', { waitUntil: 'load' });
      await page.locator('.gpx-map').first().scrollIntoViewIfNeeded();
      await wait(3000);
      const px = await page.evaluate(() => {
        const c = document.querySelector('.leaflet-gpxDepth-pane canvas');
        return c ? [...c.getContext('2d').getImageData(128, 128, 1, 1).data] : null;
      });
      await page.close();
      return px;
    };
    const hex = h => [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16));
    const near = (a, b) => a && b.every((v, i) => Math.abs(a[i] - v) <= 2);
    const BANDS = [
      [-1, '#6FABC9', '0-2 m'], [-3, '#97C3D8', '2-4 m'], [-5, '#C0DBE7', '4-6 m'],
      [-8, '#EAF2F6', '6-10 m'], [-15, '#FFFFFF', '10-25 m'], [-40, '#DBFFFF', '25-50 m (GEBCO)'],
      [2, '#B8C29A', 'drying flats'],
    ];
    for (const [d, colour, name] of BANDS) {
      const px = await probe(d, WATER);
      check(`${name}: ${d} m drawn as ${colour}`, near(px, [...hex(colour), 255]), JSON.stringify(px));
    }
    const high = await probe(20, WATER);
    check('higher ground (+20 m) stays transparent', high && high[3] === 0, JSON.stringify(high));
    const land = await probe(-3, LAND);
    check('land mask: -3 m on Esri land stays transparent', land && land[3] === 0, JSON.stringify(land));
  }

  section('Leaflet arrives late (retry path)');
  {
    const { page, errors } = await loadPage(ctx, base + '/bundle-test/', {
      route: p => p.route('**/lib/leaflet/leaflet.min.*.js', async r => { await wait(1200); await r.continue(); }),
    });
    await initAllMaps(page);
    const state = await mapState(page);
    check('maps initialise after a delayed Leaflet', state.every(m => m.init), JSON.stringify(state.map(m => m.init)));
    check('no console errors', errors.length === 0, errors.join('\n       '));
    await page.close();
  }

  section('Leaflet never arrives (bounded retry, no crash)');
  {
    const { page, errors } = await loadPage(ctx, base + '/bundle-test/', {
      route: p => p.route('**/lib/leaflet/leaflet.min.*.js', r => r.abort()),
    });
    await page.locator('.gpx-map').first().scrollIntoViewIfNeeded();
    await wait(7000);
    const state = await mapState(page);
    check('maps stay uninitialised', state.every(m => !m.init), JSON.stringify(state.map(m => m.init)));
    check('one clear message per map', errors.filter(e => e.includes('Leaflet (window.L) is not available')).length === state.length, errors.join('\n       '));
    check('no uncaught exceptions', errors.filter(e => e.startsWith('pageerror')).length === 0, errors.join('\n       '));
    await page.close();
  }

  section('Fullscreen and elevation chart');
  {
    const { page, errors } = await loadPage(ctx, base + '/');
    const box = page.locator('.gpx-map-container').first();
    await box.locator('.gpx-map').scrollIntoViewIfNeeded();
    await wait(2000);
    await box.locator('.leaflet-control-custom').click();
    await wait(1500);
    const fs = await box.evaluate(s => s.classList.contains('gpx-fullscreen-mode'));
    check('fullscreen opens', fs);
    const inFs = (await mapState(page))[0];
    check('chart keeps a positive size in fullscreen', inFs.chartWidth > 0 && inFs.chartHeight > 0, JSON.stringify(inFs));
    await page.keyboard.press('Escape');
    await wait(1000);
    check('Escape closes fullscreen', !(await box.evaluate(s => s.classList.contains('gpx-fullscreen-mode'))));
    check('no SVG dimension errors', errors.filter(e => /negative value/.test(e)).length === 0, errors.join('\n       '));
    await page.close();
  }

  section('Sub-path baseURL');
  {
    const { page, errors, notFound } = await loadPage(ctx, base + '/sub/marine/', { origin: base });
    await initAllMaps(page);
    const state = await mapState(page);
    check('maps initialise', state.length === 2 && state.every(m => m.init), JSON.stringify(state));
    check('routes loaded', state.every(m => m.routes === 1), JSON.stringify(state));
    check('no failed requests', notFound.length === 0, notFound.join('\n       '));
    check('no console errors', errors.length === 0, errors.join('\n       '));
    await page.close();
  }
} finally {
  await ctx.close();
  await browser.close();
  server.close();
  if (!KEEP) await rm(TMP, { recursive: true, force: true });
  else console.log(`\nfixture kept at ${SITE}`);
}

console.log(failed === 0 ? '\nbrowser smoke: PASS' : `\nbrowser smoke: ${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
