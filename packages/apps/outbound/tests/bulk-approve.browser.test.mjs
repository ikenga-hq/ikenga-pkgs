// The real Outbox page in a browser, against a stand-in shell that logs every
// write. Covers what a reviewer sees versus what is sent.
//
// Needs a Chromium: `pnpm --filter @ikenga/pkg-runtime exec playwright install
// chromium`, or CHROMIUM_PATH. Skipped without one, except in CI.
import assert from 'node:assert/strict';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const RUNTIME = fileURLToPath(new URL('../../../lib/pkg-runtime/', import.meta.url));
const require = createRequire(join(RUNTIME, 'package.json'));

// Runs in the host page.
const HOST = `
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
window.mount = (html, rows) => {
  const db = new Map(rows.map((r) => [r.id, r]));
  const shell = (window.shell = { db, log: [], failUpdate: null });
  const verbs = {
    list: () => ({ rows: [...db.values()].filter((r) => r.status !== 'rejected'), inShare: false }),
    update: ({ draftId, patch }) => {
      if (shell.failUpdate === draftId) throw new Error('disk full');
      const r = db.get(draftId);
      const scheduledAt = 'scheduledIso' in patch ? patch.scheduledIso && patch.scheduledIso.slice(0, 19).replace('T', ' ') : r.scheduledAt;
      db.set(draftId, { ...r, status: 'edited', scheduledAt, editedJson: JSON.stringify({ ...JSON.parse(r.editedJson ?? '{}'), ...patch }) });
      shell.log.push(['update', draftId, patch]);
    },
    commit: ({ draftId }) => { db.set(draftId, { ...db.get(draftId), status: 'committed' }); shell.log.push(['commit', draftId]); },
    reject: ({ draftId }) => { db.set(draftId, { ...db.get(draftId), status: 'rejected' }); shell.log.push(['reject', draftId]); },
  };
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'width:1280px;height:900px;border:0';
  iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  iframe.addEventListener('load', async () => {
    const bridge = new AppBridge(null, { name: 'test', version: '1.0.0' }, { serverTools: {}, openLinks: {} }, { hostContext: { theme: 'light' } });
    bridge.oncalltool = async ({ name, arguments: args }) => {
      const verb = verbs[name.replace('host.paActions.', '')];
      try {
        return { content: [], structuredContent: { ok: true, rows: [], ...(verb ? verb(args) : {}) } };
      } catch (e) {
        return { content: [], structuredContent: { ok: false, error: e.message } };
      }
    };
    await bridge.connect(new PostMessageTransport(iframe.contentWindow, iframe.contentWindow));
  });
  iframe.srcdoc = html;
  document.body.append(iframe);
};`;

const row = (id, item, extra = {}) => ({
  id, batchId: id, actionId: 'a', status: 'awaiting', channel: item.channel, editedJson: null, scheduledAt: null,
  createdAt: '2026-01-01 00:00:00', attempts: 0, payloadJson: JSON.stringify({ item, meta: { agent: 'pa' } }), ...extra,
});
const post = (platform) => row(`post-${platform}`, { kind: 'social', channel: 'buffer', platform, body: 'Launch day' }, { batchId: 'post' });
const mail = (id, item = {}) => row(id, { kind: 'manual', channel: 'smtp', subject: `Mail ${id}`, body: 'Hello', recipient: 'Ada', ...item });
const POST = [post('linkedin'), post('x')];
const FILES = [{ url: 'https://files.test/keep.pdf' }, { url: 'https://files.test/drop.pdf' }];

let browser;
let server;
let unavailable = false;

before(async () => {
  const { build } = require('esbuild');
  const { outputFiles } = await build({ stdin: { contents: HOST, resolveDir: RUNTIME }, bundle: true, write: false, format: 'esm' });
  server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html data-mode="light"><script type="module" src="/host.js"></script>');
    if (path === '/host.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(outputFiles[0].text);
    const file = join(DIST, path);
    if (!file.startsWith(DIST) || !existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    browser = await require('playwright').chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  } catch (e) {
    if (process.env.CI) throw e;
    unavailable = true;
  }
});
after(async () => { await browser?.close(); server?.close(); });

/** Opens the Outbox on `rows` and hands the test a few verbs. */
function outbox(name, rows, body) {
  test(name, async (t) => {
    if (unavailable) return t.skip('no Chromium');
    const page = await browser.newPage({ viewport: { width: 1300, height: 920 } });
    page.setDefaultTimeout(5000);
    try {
      const origin = `http://127.0.0.1:${server.address().port}/`;
      await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
      await page.goto(origin);
      await page.waitForFunction(() => window.mount);
      const html = readFileSync(join(DIST, 'index.html'), 'utf8').replace('<head>', `<head><base href="${origin}">`);
      await page.evaluate(([h, r]) => window.mount(h, r), [html, rows]);
      const ui = page.frameLocator('iframe');
      const item = (id) => ui.locator(`.ibx-row[data-id="${id}"]`);
      await item(rows[0].id).waitFor();
      await body({
        page, ui, item,
        open: (id) => item(id).locator('.ibx-row-subj').click(),
        check: (id) => item(id).locator('.ibx-row-check').check(),
        bulkApprove: () => ui.locator('.ibx-bulk .is-primary').click(),
        sendNow: () => ui.getByRole('button', { name: 'Send now' }).click(),
        /** The log once `n` drafts were committed (or after a moment, for `0`). */
        sent: async (n) => {
          if (n) await page.waitForFunction((k) => window.shell.log.filter(([v]) => v === 'commit').length >= k, n);
          await page.waitForTimeout(300);
          return page.evaluate(() => window.shell.log);
        },
      });
    } finally {
      await page.close();
    }
  });
}
const names = (log) => log.map(([verb, id]) => `${verb} ${id}`).sort();

outbox('bulk approve honours a platform left out before moving to another draft', [...POST, mail('m1')], async (o) => {
  await o.open('post-linkedin');
  await o.ui.locator('.ibx-plat-toggle', { hasText: 'X' }).click();
  await o.open('m1');
  assert.match(await o.item('post-linkedin').innerText(), /not X/);
  await o.check('post-linkedin');
  await o.check('m1');
  assert.match(await o.ui.locator('.ibx-bulk-what').innerText(), /sends 2 drafts: LinkedIn, email\. Leaves out X/);
  await o.bulkApprove();
  await o.sendNow();
  assert.deepEqual(names(await o.sent(2)), ['commit m1', 'commit post-linkedin', 'reject post-x']);
});

outbox('bulk approve saves unsaved edits first, also in a draft that is no longer open', [mail('m1', { attachments: FILES }), mail('m2')], async (o) => {
  await o.open('m1');
  await o.ui.getByRole('button', { name: 'Remove drop.pdf' }).click();
  await o.open('m2');
  await o.check('m1');
  await o.bulkApprove();
  await o.sendNow();
  assert.deepEqual(await o.sent(1), [['update', 'm1', { attachments: [FILES[0]] }], ['commit', 'm1']]);
});

outbox('bulk approve attaches the images shown on the draft, as a single approval does', [mail('m1', { media: { kind: 'single', imageUrls: ['https://files.test/a.png'] } })], async (o) => {
  await o.check('m1');
  await o.bulkApprove();
  await o.sendNow();
  assert.deepEqual(await o.sent(1), [['update', 'm1', { attachments: [{ url: 'https://files.test/a.png' }] }], ['commit', 'm1']]);
});

outbox('a draft whose edits cannot be saved is skipped and says why; the rest is sent', [mail('m1', { attachments: FILES }), mail('m2')], async (o) => {
  await o.page.evaluate(() => { window.shell.failUpdate = 'm1'; });
  await o.open('m1');
  await o.ui.getByRole('button', { name: 'Remove drop.pdf' }).click();
  await o.check('m1');
  await o.check('m2');
  await o.bulkApprove();
  await o.sendNow();
  assert.deepEqual(names(await o.sent(1)), ['commit m2']);
  assert.match(await o.item('m1').innerText(), /action failed/);
});

outbox('Undo after a bulk approval sends nothing and restores the selection and left-out platforms', [...POST, mail('m1')], async (o) => {
  await o.open('post-linkedin');
  await o.ui.locator('.ibx-plat-toggle', { hasText: 'X' }).click();
  await o.check('post-linkedin');
  await o.check('m1');
  await o.bulkApprove();
  await o.ui.locator('.ibx-undo .ibx-btn', { hasText: 'Undo' }).click();
  assert.deepEqual(await o.sent(0), []);
  assert.match(await o.ui.locator('.ibx-bulk').innerText(), /2 selected/);
  assert.match(await o.item('post-linkedin').innerText(), /not X/);
});

outbox('switching to another tab keeps the countdown and its Undo', [mail('m1'), mail('m2')], async (o) => {
  await o.check('m1');
  await o.bulkApprove();
  await o.ui.locator('.ibx-undo').waitFor();
  await o.ui.getByRole('tab', { name: 'Sent' }).click();
  await o.sendNow();
  assert.deepEqual(names(await o.sent(1)), ['commit m1']);
});

outbox('a draft an agent changes during the countdown is held back', [mail('m1'), mail('m2')], async (o) => {
  await o.check('m1');
  await o.check('m2');
  await o.bulkApprove();
  await o.ui.locator('.ibx-undo').waitFor();
  await o.page.evaluate(() => { const r = window.shell.db.get('m1'); window.shell.db.set('m1', { ...r, editedJson: '{"body":"rewritten"}' }); });
  await o.sendNow();
  assert.deepEqual(names(await o.sent(1)), ['commit m2']);
  assert.match(await o.item('m1').innerText(), /action failed/);
});

outbox('an agent changes the subject while the reviewer edits the body: held back', [mail('m1'), mail('m2')], async (o) => {
  // Changed after the page read the drafts, which it does every 15 seconds.
  await o.page.evaluate(() => { const r = window.shell.db.get('m1'); window.shell.db.set('m1', { ...r, editedJson: '{"subject":"Agent subject"}' }); });
  await o.open('m1');
  // Straight into the field and ⌘↵, so nothing re-reads the drafts in between.
  await o.ui.locator('.ibx-detail textarea.ibx-body').fill('Reviewed body');
  await o.ui.locator('.ibx-detail textarea.ibx-body').press('Control+Enter');
  await o.page.waitForTimeout(500);
  assert.equal(await o.ui.locator('.ibx-undo').count(), 0, 'no countdown');
  assert.deepEqual(names(await o.sent(0)), ['update m1']);
  assert.match(await o.ui.locator('.ibx-detail').innerText(), /Someone else changed this draft/);
});

outbox('a new schedule set by the reviewer is saved and approved', [mail('m1')], async (o) => {
  await o.ui.getByRole('button', { name: 'Reschedule' }).click();
  await o.ui.locator('.ibx-when-edit input').fill('2030-05-01T09:30');
  await o.ui.getByRole('button', { name: 'Done' }).click();
  await o.ui.getByRole('button', { name: 'Approve & schedule' }).click();
  await o.sendNow();
  assert.deepEqual(names(await o.sent(1)), ['commit m1', 'update m1']);
});

outbox('a single approval still saves, leaves out and sends', POST, async (o) => {
  await o.ui.locator('.ibx-plat-toggle', { hasText: 'X' }).click();
  await o.ui.locator('.ibx-detail textarea.ibx-body').fill('Launch day, edited');
  await o.ui.getByRole('button', { name: 'Approve & send' }).click();
  await o.sendNow();
  const log = await o.sent(1);
  assert.deepEqual(names(log.filter(([v]) => v !== 'update')), ['commit post-linkedin', 'reject post-x']);
  assert.equal(JSON.parse(await o.page.evaluate(() => window.shell.db.get('post-linkedin').editedJson)).body, 'Launch day, edited');
});

const quick = mail('m1');
quick.payloadJson = JSON.stringify({ ...JSON.parse(quick.payloadJson), meta: { undoMs: 1000 } });
outbox('closing the page during the countdown approves nothing', [quick], async (o) => {
  await o.ui.getByRole('button', { name: 'Approve & send' }).click();
  await o.ui.locator('.ibx-undo').waitFor();
  await o.page.evaluate(() => document.querySelector('iframe').remove());
  await o.page.waitForTimeout(1500);
  assert.deepEqual(await o.sent(0), []);
});
