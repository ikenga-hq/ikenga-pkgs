// Unit tests for the approval queue: what is saved, sent, held back and left out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInbox, approvalTargets, bulkSummary } from '../dist/lib/inbox-model.js';
import { createApprovalQueue, savedAsShown, CHANGED, GONE, UNCHECKED } from '../dist/lib/approval-queue.js';

const social = (id, platform, extra = {}) => ({
  id, batchId: 'b1', actionId: 'a', status: 'awaiting', channel: 'buffer', editedJson: null, scheduledAt: null,
  payloadJson: JSON.stringify({ item: { kind: 'social', channel: 'buffer', platform, body: 'Hello' }, meta: {} }), ...extra,
});
const email = (id, extra = {}) => ({
  id, batchId: id, actionId: 'a', status: 'awaiting', channel: 'smtp', editedJson: null, scheduledAt: null,
  payloadJson: JSON.stringify({ item: { kind: 'manual', channel: 'smtp', subject: id, body: 'Hi', recipient: 'Ada' }, meta: {} }), ...extra,
});

/** A small stand-in for the shell: rows plus a log of every write. */
function shell(rows, over = {}) {
  const db = new Map(rows.map((r) => [r.id, r]));
  const log = [];
  const write = (name, fn) => async (id, arg) => { fn(id, arg); log.push(arg === undefined ? [name, id] : [name, id, arg]); };
  const q = createApprovalQueue({
    readRows: async () => ({ rows: [...db.values()].map((r) => ({ ...r })), inShare: false }),
    // Like the shell: a shallow merge, and `scheduledIso` moves scheduled_at too.
    update: write('update', (id, patch) => {
      const r = db.get(id);
      r.editedJson = JSON.stringify({ ...JSON.parse(r.editedJson ?? '{}'), ...patch });
      if ('scheduledIso' in patch) r.scheduledAt = patch.scheduledIso && patch.scheduledIso.slice(0, 19).replace('T', ' ');
      r.status = 'edited';
    }),
    commit: write('commit', (id) => { db.get(id).status = 'committed'; }),
    reject: write('reject', (id) => { db.get(id).status = 'rejected'; }),
    ...over,
  });
  const inbox = () => buildInbox([...db.values()].map((r) => ({ ...r })));
  const ready = (item, patches = {}) => ({ item, patches, ...approvalTargets(item, q.getState().excluded) });
  return { db, log, q, inbox, ready, names: () => log.map(([n, id]) => `${n} ${id}`) };
}

test('nothing is sent before the countdown ends, and Undo sends nothing', async () => {
  const s = shell([email('e1')]);
  await s.q.approve([s.ready(s.inbox()[0])], { label: 'x', restore: ['e1'] });
  assert.equal(s.q.isArmed('e1'), true);
  assert.deepEqual(s.q.undo(), ['e1'], 'returns the selection to restore');
  await s.q.flush();
  assert.deepEqual(s.log, []);
});

test('left-out platforms are rejected, the others sent; the choice survives Undo', async () => {
  const s = shell([social('li', 'linkedin'), social('x', 'x')]);
  s.q.toggleExcluded('x');
  const [post] = s.inbox();
  await s.q.approve([s.ready(post)], { label: 'x' });
  s.q.undo();
  assert.ok(s.q.getState().excluded.has('x'), 'still left out after Undo');
  await s.q.approve([s.ready(post)], { label: 'x' });
  await s.q.flush();
  assert.deepEqual(s.log, [['reject', 'x', 'Excluded platform'], ['commit', 'li']]);
  assert.equal(s.q.getState().excluded.size, 0, 'forgotten once done');
});

test('a draft that cannot be saved is skipped with its error; the others go on', async () => {
  const s = shell([email('bad'), email('good')], { update: async () => { throw new Error('disk full'); } });
  const [bad, good] = s.inbox();
  const n = await s.q.approve([s.ready(bad, { bad: { body: 'new' } }), s.ready(good)], { label: 'x' });
  assert.equal(n, 1);
  assert.match(s.q.getState().errors.bad, /Not saved.*disk full/);
  await s.q.flush();
  assert.deepEqual(s.names(), ['commit good']);
});

test('edits are saved before the countdown and then sent', async () => {
  const s = shell([email('e1')]);
  await s.q.approve([s.ready(s.inbox()[0], { e1: { body: 'new' } })], { label: 'x' });
  assert.deepEqual(s.names(), ['update e1']);
  await s.q.flush();
  assert.deepEqual(s.names(), ['update e1', 'commit e1'], 'our own edit does not count as a change');
});

test('a draft changed during the countdown is held back; the others are sent', async () => {
  for (const change of [
    { payloadJson: '{"item":{"body":"rewritten"}}' }, { editedJson: '{"body":"rewritten"}' }, { scheduledAt: '2030-01-01 00:00:00' }, { channel: 'resend' },
  ]) {
    const s = shell([email('e1'), email('e2')]);
    const [a, b] = s.inbox();
    await s.q.approve([s.ready(a), s.ready(b)], { label: 'x' });
    Object.assign(s.db.get('e1'), change);
    await s.q.flush();
    assert.deepEqual(s.names(), ['commit e2'], JSON.stringify(change));
    assert.equal(s.q.getState().errors.e1, CHANGED);
  }
});

test('a post with one changed platform is held back whole, left-out platforms included', async () => {
  const s = shell([social('li', 'linkedin'), social('x', 'x'), social('bs', 'bluesky')]);
  s.q.toggleExcluded('bs');
  await s.q.approve([s.ready(s.inbox()[0])], { label: 'x' });
  s.db.get('x').editedJson = '{"body":"other"}';
  await s.q.flush();
  assert.deepEqual(s.log, []);
  assert.ok(s.q.getState().excluded.has('bs'));
});

test('a draft changed while its edits were being saved is held back', async () => {
  const s = shell([email('e1')]);
  const [item] = s.inbox();
  s.db.get('e1').payloadJson = '{"item":{"body":"rewritten"}}'; // after it was shown
  assert.equal(await s.q.approve([s.ready(item, { e1: { subject: 'S' } })], { label: 'x' }), 0);
  assert.equal(s.q.getState().errors.e1, CHANGED);
});

test('an agent changing another field while the reviewer edits is held back', async () => {
  for (const [what, change] of Object.entries({
    subject: { editedJson: '{"subject":"Agent subject"}' },
    schedule: { scheduledAt: '2030-01-01 00:00:00' },
    provider: { channel: 'resend' },
  })) {
    const s = shell([email('e1'), email('e2')]);
    const [a, b] = s.inbox(); // what the page last read
    Object.assign(s.db.get('e1'), change);
    assert.equal(await s.q.approve([s.ready(a, { e1: { body: 'Reviewed' } }), s.ready(b, { e2: { body: 'Reviewed' } })], { label: 'x' }), 1, what);
    await s.q.flush();
    assert.equal(s.q.getState().errors.e1, CHANGED, what);
    assert.deepEqual(s.names(), ['update e1', 'update e2', 'commit e2'], what);
  }
});

test('an agent overwriting the reviewer’s own edit right after the save is held back', async () => {
  const s = shell([email('e1')]);
  const [a] = s.inbox();
  s.q.setDeps({ readRows: async () => ({ rows: [...s.db.values()].map((r) => ({ ...r, editedJson: '{"body":"Agent"}' })), inShare: false }) });
  assert.equal(await s.q.approve([s.ready(a, { e1: { body: 'Reviewed' } })], { label: 'x' }), 0);
  assert.equal(s.q.getState().errors.e1, CHANGED);
});

test('an edit on top of an earlier one, and a new schedule, are sent', async () => {
  const s = shell([email('e1', { status: 'edited', editedJson: '{"subject":"Mine","body":"Old"}', scheduledAt: '2026-01-01 08:00:00' })]);
  const patch = { body: 'New', scheduledIso: '2030-05-01T09:30:00.000Z' };
  assert.equal(await s.q.approve([s.ready(s.inbox()[0], { e1: patch })], { label: 'x' }), 1);
  await s.q.flush();
  assert.deepEqual(s.names(), ['update e1', 'commit e1']);
});

test('savedAsShown: a cleared schedule, reordered keys and a damaged earlier edit', () => {
  const at = (editedJson, scheduledAt = null) => ({ channel: 'smtp', payloadJson: '{}', editedJson, scheduledAt });
  assert.equal(savedAsShown(at(null, '2026-01-01 08:00:00'), at('{"scheduledIso":null}'), { scheduledIso: null }), true);
  assert.equal(savedAsShown(at('{"a":1,"m":{"x":1,"y":2}}'), at('{"body":"B","m":{"y":2,"x":1},"a":1}'), { body: 'B' }), true);
  assert.equal(savedAsShown(at('not json'), at('{"body":"B"}'), { body: 'B' }), true);
  assert.equal(savedAsShown(at(null), at('{"body":"B","subject":"S"}'), { body: 'B' }), false);
});

test('savedAsShown: queue-built posts are compared field by field', () => {
  const at = (social = {}, item = {}, row = {}) => {
    const soc = { platform: 'linkedin', account: 'royalti', content: 'Hello\n---firstcomment---\nLink', media_url: null, scheduled_for: null, ...social };
    const [body, comment] = soc.content.split('\n---firstcomment---\n');
    return { channel: 'buffer', editedJson: null, scheduledAt: null, payloadJson: JSON.stringify({ item: { kind: 'social', body, firstComment: comment, recipient: 'R', social: soc, ...item }, meta: {} }), ...row };
  };
  const ok = (saved, patch) => savedAsShown(at(), saved, patch, true);
  assert.equal(ok(at({ content: 'New\n---firstcomment---\nLink' }), { body: 'New' }), true);
  assert.equal(ok(at({ content: 'Hello' }), { firstComment: null }), true);
  assert.equal(ok(at({ media_url: 'https://a/b.png' }, { media: { kind: 'single' } }), { media: { kind: 'single', imageUrls: ['https://a/b.png'] } }), true);
  assert.equal(ok(at({ scheduled_for: '2030-05-01T09:30:00Z' }, { scheduledLabel: 'May' }), { scheduledIso: '2030-05-01T09:30:00.000Z' }), true);
  // Somebody else's change next to the reviewer's:
  assert.equal(ok(at({ content: 'New\n---firstcomment---\nOther link' }), { body: 'New' }), false, 'comment');
  assert.equal(ok(at({ content: 'Other\n---firstcomment---\nMine' }), { firstComment: 'Mine' }), false, 'body');
  assert.equal(ok(at({ content: 'New\n---firstcomment---\nLink', media_url: 'https://a/b.png' }), { body: 'New' }), false, 'image');
  assert.equal(ok(at({ content: 'New\n---firstcomment---\nLink', scheduled_for: '2030-01-01T00:00:00Z' }), { body: 'New' }), false, 'schedule');
  assert.equal(ok(at({ content: 'New\n---firstcomment---\nLink', account: 'other' }), { body: 'New' }), false, 'account');
  assert.equal(ok(at({ content: 'New\n---firstcomment---\nLink' }, { recipient: 'S' }), { body: 'New' }), false, 'recipient');
});

test('a draft rejected or sent elsewhere during the countdown is not committed', async () => {
  const s = shell([email('e1')]);
  await s.q.approve([s.ready(s.inbox()[0])], { label: 'x' });
  s.db.get('e1').status = 'rejected';
  await s.q.flush();
  assert.deepEqual(s.log, []);
  assert.equal(s.q.getState().errors.e1, GONE);
});

test('nothing is sent when the drafts cannot be checked', async () => {
  const s = shell([email('e1')]);
  await s.q.approve([s.ready(s.inbox()[0])], { label: 'x' });
  s.q.setDeps({ readRows: async () => { throw new Error('offline'); } });
  await s.q.flush();
  assert.deepEqual(s.log, []);
  assert.equal(s.q.getState().errors.e1, UNCHECKED);
});

test('approving a second draft sends the first at once; approving twice arms once', async () => {
  const s = shell([email('e1'), email('e2')], { tickMs: 60_000 });
  const [a, b] = s.inbox();
  assert.deepEqual(await Promise.all([s.q.approve([s.ready(a, { e1: { body: 'n' } })], { label: 'a' }), s.q.approve([s.ready(a, { e1: { body: 'n' } })], { label: 'a' })]), [1, 0]);
  assert.deepEqual(s.names(), ['update e1'], 'the double click neither sends nor saves again');
  await s.q.approve([s.ready(b)], { label: 'b' });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(s.names(), ['update e1', 'commit e1']);
  s.q.undo();
  assert.deepEqual(s.names(), ['update e1', 'commit e1'], 'Undo only reaches the second');
});

test('a second draft that cannot be saved leaves the first countdown running', async () => {
  const s = shell([email('e1'), email('e2')], { tickMs: 60_000, update: async () => { throw new Error('no'); } });
  const [a, b] = s.inbox();
  await s.q.approve([s.ready(a)], { label: 'a' });
  await s.q.approve([s.ready(b, { e2: { body: 'n' } })], { label: 'b' });
  assert.equal(s.q.isArmed('e1'), true);
  s.q.undo();
  assert.deepEqual(s.log, []);
});

test('the countdown runs out by itself', async () => {
  const s = shell([email('e1')], { tickMs: 1 });
  await s.q.approve([s.ready(s.inbox()[0])], { label: 'x', ms: 3000 });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(s.names(), ['commit e1']);
});

test('in a share the row that was reviewed is what gets approved', async () => {
  const rows = [email('e1')];
  const seen = [];
  const s = shell(rows, { readRows: async () => ({ rows: rows.map((r) => ({ ...r })), inShare: true }), commit: async (id, row) => { seen.push(row); } });
  await s.q.approve([s.ready(s.inbox()[0])], { label: 'x' });
  await s.q.flush();
  assert.equal(seen[0].payloadJson, rows[0].payloadJson);
});

test('approvalTargets leaves out switched-off and already-handled platforms', () => {
  const [post] = buildInbox([social('li', 'linkedin'), social('x', 'x', { status: 'committed' }), social('bs', 'bluesky')]);
  assert.deepEqual(approvalTargets(post, new Set(['bs'])), { sendIds: ['li'], leaveOutIds: ['bs'], platforms: ['linkedin'], leftOut: ['bluesky'] });
});

test('bulkSummary says how much goes where', () => {
  const items = buildInbox([social('li', 'linkedin'), social('x', 'x'), social('li2', 'linkedin', { batchId: 'b2' }), email('e1'), email('e2')]);
  assert.deepEqual(bulkSummary(items, new Set(['x'])), { sends: 'LinkedIn ×2, email ×2', leavesOut: 'X' });
  assert.equal(bulkSummary(items).leavesOut, null);
});
