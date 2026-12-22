// approval-queue.js — what happens between "Approve" and the send worker.
//
// One path for single and bulk approval, so both send what the reviewer saw:
//
//   1. save    unsaved edits (and the attachments shown) are written first; a
//              draft that can't be saved is dropped with its error.
//   2. arm     a countdown with Undo. Nothing is approved until it ends.
//   3. deliver the rows are read again. A draft that is no longer what was
//              approved is held back with an error; the others are committed and
//              their left-out platforms rejected.
//
// The queue lives outside React: it outlives the Inbox tab, so switching to
// Schedule or Sent neither drops a running countdown nor forgets left-out
// platforms and unsaved edits. Closing the page ends it, and then nothing is
// approved. Pure apart from the injected `deps`; unit-tested.

import { toSnakeRow, toEpoch } from './inbox-model.js';

export const CHANGED = 'Someone else changed this draft, so it was not sent. Review it and approve again.';
export const GONE = 'This draft is no longer waiting for approval, so nothing was sent from here.';
export const UNCHECKED = 'Could not check the draft before sending, so it was not sent. Approve it again.';

/** The columns that decide what goes out (the same four a share approval is bound to). */
export function rowSignature(row) {
  const r = row?.payloadJson !== undefined ? toSnakeRow(row) : row;
  return JSON.stringify([r?.channel ?? null, r?.payload_json ?? null, r?.edited_json ?? null, r?.scheduled_at ?? null]);
}

const obj = (json) => {
  try {
    const v = typeof json === 'string' ? JSON.parse(json) : json;
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
};
/** JSON equality that ignores key order (the shell re-serialises what it stores). */
function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && same(a[k], b[k]));
}
const seconds = (t) => { const ms = toEpoch(t); return ms == null ? null : Math.floor(ms / 1000); };
const without = (o, keys) => Object.fromEntries(Object.entries(o ?? {}).filter(([k]) => !keys.includes(k)));

/**
 * After saving `patch`, is the stored row exactly what was shown plus that patch?
 * If not, somebody else changed it since the page last read it, and the save has
 * merged the two into something nobody reviewed.
 *
 * Follows the shell's `pa_actions::update`: the patch is merged into edited_json
 * one top-level key at a time, `scheduledIso` also sets scheduled_at, and channel
 * and payload are left alone. A queue-built post (`sourceBound`) is the
 * exception: its patch is written into payload.item and its `social` block.
 */
export function savedAsShown(shownRow, savedRow, patch, sourceBound = false) {
  const a = toSnake(shownRow);
  const b = toSnake(savedRow);
  if ((a.channel ?? null) !== (b.channel ?? null)) return false;
  const has = (k) => Object.hasOwn(patch, k);
  if (!sourceBound) {
    return a.payload_json === b.payload_json
      && same({ ...obj(a.edited_json), ...patch }, obj(b.edited_json))
      && seconds(has('scheduledIso') ? patch.scheduledIso : a.scheduled_at) === seconds(b.scheduled_at);
  }
  if (!same(obj(a.edited_json), obj(b.edited_json)) || seconds(a.scheduled_at) !== seconds(b.scheduled_at)) return false;
  const [pa, pb] = [obj(a.payload_json), obj(b.payload_json)];
  const [ia, ib] = [pa.item ?? {}, pb.item ?? {}];
  const [sa, sb] = [ia.social ?? {}, ib.social ?? {}];
  // Rewritten by an edit; everything else has to be untouched.
  const derived = ['body', 'firstComment', 'media', 'scheduledIso', 'scheduledLabel', 'threadCount', 'social'];
  if (!same(without(pa, ['item']), without(pb, ['item'])) || !same(without(ia, derived), without(ib, derived))) return false;
  if (!same(without(sa, ['content', 'media_url', 'scheduled_for']), without(sb, ['content', 'media_url', 'scheduled_for']))) return false;
  if ((has('media') ? patch.media?.imageUrls?.[0] ?? null : sa.media_url ?? null) !== (sb.media_url ?? null)) return false;
  if (seconds(has('scheduledIso') ? patch.scheduledIso : sa.scheduled_for) !== seconds(sb.scheduled_for)) return false;
  const content = String(sb.content ?? '');
  if (!has('body') && !has('firstComment')) return content === String(sa.content ?? '');
  // content is the body, then a marker line and the comment when there is one.
  const bodyOk = has('body') ? content.startsWith(patch.body) : (ia.body ?? '') === (ib.body ?? '');
  const commentOk = has('firstComment') ? content.endsWith(patch.firstComment ?? '') : (ia.firstComment ?? null) === (ib.firstComment ?? null);
  return bodyOk && commentOk;
}

const WAITING = new Set(['awaiting', 'edited']);

/**
 * deps: {
 *   readRows(): Promise<{ rows, inShare }>,
 *   update(id, patch), commit(id, seen?), reject(id, reason),
 *   onChange?(): Promise|void     after rows were written
 *   standalone?: boolean          demo mode, nothing is read or written
 *   tickMs?: number               test seam
 * }
 *
 * A draft to approve: { item, patches: { rowId: patch }, sendIds, leaveOutIds }.
 */
export function createApprovalQueue(deps) {
  const listeners = new Set();
  let timer = null;
  let state = { pending: null, preparing: new Set(), excluded: new Set(), errors: {}, unsaved: new Set() };
  const edits = new Map(); // item id → the editor's draft

  const set = (patch) => { state = { ...state, ...patch }; for (const l of listeners) l(); };
  const changed = async () => { try { await deps.onChange?.(); } catch { /* the next poll catches up */ } };

  const setErrors = (ids, e) => {
    const errors = { ...state.errors };
    for (const id of ids) errors[id] = String(e?.message ?? e);
    set({ errors });
  };
  const clearErrors = (ids) => {
    const errors = { ...state.errors };
    for (const id of ids) delete errors[id];
    set({ errors });
  };

  function setEdit(itemId, draft) {
    draft ? edits.set(itemId, draft) : edits.delete(itemId);
    if (state.unsaved.has(itemId) === !!draft) return;
    const unsaved = new Set(state.unsaved);
    draft ? unsaved.add(itemId) : unsaved.delete(itemId);
    set({ unsaved });
  }

  const readById = async () => {
    const { rows, inShare } = await deps.readRows();
    return { inShare, byId: new Map((rows ?? []).map((r) => [String(r.id), r])) };
  };

  // ── deliver ──
  async function deliver(group) {
    if (deps.standalone) return;
    let fresh;
    try {
      fresh = await readById();
    } catch {
      for (const d of group.drafts) setErrors(d.item.ids, UNCHECKED);
      return;
    }
    for (const d of group.drafts) {
      const rows = d.sendIds.map((id) => fresh.byId.get(id));
      if (rows.some((r) => !r || !WAITING.has(r.status))) { setErrors(d.item.ids, GONE); continue; }
      if (d.sendIds.some((id, i) => rowSignature(rows[i]) !== rowSignature(d.shown.get(id)))) { setErrors(d.item.ids, CHANGED); continue; }
      const done = [];
      for (const id of d.leaveOutIds) {
        try { await deps.reject(id, 'Excluded platform'); done.push(id); } catch (e) { setErrors([id], e); }
      }
      for (const id of d.sendIds) {
        try { await deps.commit(id, fresh.inShare ? d.shown.get(id) : undefined); done.push(id); } catch (e) { setErrors([id], e); }
      }
      const excluded = new Set(state.excluded);
      for (const id of done) excluded.delete(id);
      set({ excluded });
    }
    await changed();
  }

  // ── countdown ──
  const stop = () => { clearTimeout(timer); timer = null; };
  const fire = () => { stop(); const g = state.pending; if (!g) return undefined; set({ pending: null }); return deliver(g); };
  const tick = () => {
    timer = setTimeout(() => {
      const left = state.pending.left - 1;
      if (left <= 0) { fire(); return; }
      set({ pending: { ...state.pending, left } });
      tick();
    }, deps.tickMs ?? 1000);
  };

  /** Pair each draft with its rows as reviewed. Saved rows are read back first. */
  async function readBack(drafts, saved) {
    const kept = [];
    let fresh = null;
    if (saved.size) {
      try { fresh = await readById(); } catch { fresh = null; }
    }
    for (const d of drafts) {
      const shown = new Map(d.item.siblings.map((s) => [s.id, s.row]));
      const mine = d.sendIds.filter((id) => saved.has(id));
      if (mine.length && !fresh) { setErrors(d.item.ids, UNCHECKED); continue; }
      let ok = true;
      for (const id of mine) {
        const now = fresh.byId.get(id);
        const bound = d.item.siblings.find((s) => s.id === id)?.sourceBound;
        if (!now || !savedAsShown(shown.get(id), now, d.patches[id], bound)) { ok = false; break; }
        shown.set(id, now);
      }
      if (!ok) { setErrors(d.item.ids, CHANGED); continue; }
      kept.push({ ...d, shown });
    }
    return kept;
  }

  /**
   * Save, then start the countdown. Resolves to the number of drafts armed.
   * A countdown that is already running is finished first: its drafts are sent
   * now, never dropped.
   */
  async function approve(drafts, { label, ms = 10_000, restore = [] } = {}) {
    const busy = (d) => state.preparing.has(d.item.id) || isArmed(d.item.id);
    const todo = drafts.filter((d) => d.sendIds.length && !busy(d));
    if (!todo.length) return 0;
    const ids = todo.map((d) => d.item.id);
    set({ preparing: new Set([...state.preparing, ...ids]) });
    clearErrors(todo.flatMap((d) => d.item.ids));
    let ready = [];
    try {
      if (deps.standalone) {
        ready = todo;
      } else {
        const saved = new Set();
        const savable = [];
        for (const d of todo) {
          try {
            for (const [id, patch] of Object.entries(d.patches ?? {})) { await deps.update(id, patch); saved.add(id); }
            savable.push(d);
            if (Object.keys(d.patches ?? {}).length) setEdit(d.item.id, null);
          } catch (e) { setErrors(d.item.ids, `Not saved, so not sent: ${e?.message ?? e}`); }
        }
        ready = await readBack(savable, saved);
        if (saved.size) await changed();
      }
    } finally {
      const preparing = new Set(state.preparing);
      for (const id of ids) preparing.delete(id);
      set({ preparing });
    }
    if (!ready.length) return 0;
    fire();
    const text = typeof label === 'function' ? label(ready) : label;
    set({ pending: { drafts: ready, label: text, left: Math.max(1, Math.round(ms / 1000)), restore } });
    tick();
    return ready.length;
  }

  function isArmed(itemId) {
    return !!state.pending?.drafts.some((d) => d.item.id === itemId || d.sendIds.includes(itemId));
  }

  return {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    approve,
    isArmed,
    isPreparing: (itemId) => state.preparing.has(itemId),
    /** Stop the countdown; nothing is sent. Returns the selection to restore. */
    undo() { stop(); const restore = state.pending?.restore ?? []; set({ pending: null }); return restore; },
    /** "Send now": skip the rest of the countdown. */
    flush: () => fire(),
    toggleExcluded(rowId) {
      const excluded = new Set(state.excluded);
      excluded.has(rowId) ? excluded.delete(rowId) : excluded.add(rowId);
      set({ excluded });
    },
    setErrors,
    clearErrors,
    /** Keep what the editor holds; `null` when it matches the saved draft. */
    setEdit,
    getEdit: (itemId) => edits.get(itemId) ?? null,
    setDeps(patch) { Object.assign(deps, patch); },
  };
}

function toSnake(row) { return row?.payloadJson !== undefined ? toSnakeRow(row) : (row ?? {}); }
