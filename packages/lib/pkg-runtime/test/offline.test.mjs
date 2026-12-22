// Opens every pkg that ships its third-party code in Chromium with all outside
// requests blocked, and checks that it renders and connects to its host.
//
// Each page runs twice: with the shell's current iframe sandbox, and with a
// stricter one in which browser storage is unavailable.
//
// Needs built pkgs and a Chromium: `pnpm exec playwright install chromium`, or
// set CHROMIUM_PATH to an installed headless shell. (Full Chrome makes background
// requests of its own, which this test would report.)
import assert from 'node:assert/strict';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const RUNTIME = join(dirname(fileURLToPath(import.meta.url)), '..');
const APPS = join(RUNTIME, '../../apps');
const TYPES = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css' };
const SANDBOXES = {
  'current sandbox': 'allow-scripts allow-same-origin',
  'without browser storage': 'allow-scripts',
};
const { consumers } = JSON.parse(readFileSync(join(RUNTIME, 'runtime.manifest.json'), 'utf8'));
const PKGS = Object.keys(consumers).filter((name) => consumers[name].thirdParty === 'local');

/** Host calls a view makes to load its data. */
const READS = ['host.dbQuery', 'host.paActions.list'];

let browser;
let contentServer;
let hostServer;
let proxy;
/** Hosts the browser asked the proxy for, i.e. everything that is not this machine. */
let outside = [];
const originOf = (server) => `http://127.0.0.1:${server.address().port}`;
const listen = (handler) =>
  new Promise((resolve) => {
    const server = createServer(handler).listen(0, '127.0.0.1', () => resolve(server));
  });

before(async () => {
  const { outputFiles } = await build({
    entryPoints: [join(RUNTIME, 'test/host.entry.js')],
    bundle: true,
    write: false,
    format: 'esm',
  });
  // Pkg files come from a different origin than the host page, as in the shell.
  contentServer = await listen((req, res) => {
    const file = join(APPS, normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    if (!file.startsWith(APPS) || !existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'access-control-allow-origin': '*',
      'x-content-type-options': 'nosniff',
    });
    createReadStream(file).pipe(res);
  });
  hostServer = await listen((req, res) => {
    const js = req.url === '/host.js';
    res.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html' });
    res.end(
      js
        ? outputFiles[0].text
        : '<!doctype html><html data-mode="light"><body><script type="module" src="/host.js"></script>',
    );
  });
  // Every request that is not to 127.0.0.1 goes to this proxy, which records and
  // refuses it. Request interception (page.route) is not enough: it can miss the
  // first requests of a sandboxed iframe.
  proxy = await listen((req, res) => {
    outside.push(req.url);
    res.writeHead(502).end();
  });
  proxy.on('connect', (req, socket) => {
    outside.push(req.url);
    socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    proxy: { server: originOf(proxy), bypass: '127.0.0.1' },
  });
});

after(async () => {
  await browser?.close();
  contentServer?.close();
  hostServer?.close();
  proxy?.close();
});

/** Mount `html` in a sandboxed srcdoc iframe. */
async function open(html, sandbox) {
  const context = await browser.newContext();
  const page = await context.newPage();
  outside = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(originOf(hostServer));
  await page.waitForFunction(() => window.mountPkg);
  await page.evaluate(([h, s]) => window.mountPkg(h, s), [html, sandbox]);
  return { context, page, errors };
}

for (const name of PKGS) {
  for (const [label, sandbox] of Object.entries(SANDBOXES)) {
    test(`${name} opens offline (${label})`, async () => {
      const html = readFileSync(join(APPS, name, 'dist/index.html'), 'utf8').replace(
        '<head>',
        () => `<head><base href="${originOf(contentServer)}/${name}/dist/">`,
      );
      const { context, page, errors } = await open(html, sandbox);
      try {
        // The view is up once it is past the boot and "Connecting…" screens and
        // has asked the host for data.
        await page
          .waitForFunction(
            (reads) => window.host.initialized && window.host.calls.some((c) => reads.includes(c)),
            READS,
            { timeout: 15_000 },
          )
          .catch(() => {});
        await page.waitForTimeout(500); // let late requests and render errors surface
        const text = await page.frames()[1].evaluate(() => document.getElementById('root').innerText.trim());
        const state = await page.evaluate(() => window.host);
        assert.deepEqual(outside, [], 'requests to other hosts');
        assert.deepEqual(errors, [], 'page errors');
        assert.ok(state.initialized, `no bridge handshake; the page shows: ${text}`);
        assert.ok(state.calls.some((c) => READS.includes(c)), `asked the host for no data; the page shows: ${text}`);
        assert.ok(text.length > 0, 'the page is empty');
        assert.doesNotMatch(text, /^(Failed to load|Bridge error|Connecting)/);
      } finally {
        await context.close();
      }
    });
  }
}

test('control: a page that imports from another host is caught', async () => {
  const { context, page } = await open(
    '<!doctype html><script type="module">import "https://cdn.example/x.js"</script>',
    'allow-scripts',
  );
  try {
    await page.waitForTimeout(500);
    assert.deepEqual([...new Set(outside)], ['cdn.example:443']);
  } finally {
    await context.close();
  }
});
