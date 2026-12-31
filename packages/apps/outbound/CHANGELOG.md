# @ikenga/pkg-outbound

## 0.4.2

### Patch Changes

- [#268](https://github.com/ikenga-hq/ikenga-pkgs/pull/268) [`f3687f3`](https://github.com/ikenga-hq/ikenga-pkgs/commit/f3687f3555d42d623257e2b66105ad12bb9b98af) Thanks [@nedjamez](https://github.com/nedjamez)! - Updates the bundled third-party libraries:

  - @modelcontextprotocol/ext-apps 1.7.1 → 1.7.5
  - @modelcontextprotocol/sdk 1.32.0 → 1.32.2
  - react 19.0.9 → 19.3.1
  - react-dom 19.0.9 → 19.3.1
  - scheduler 0.25.0 → 0.28.0

## 0.4.1

### Patch Changes

- [#256](https://github.com/ikenga-hq/ikenga-pkgs/pull/256) [`ef8e6c2`](https://github.com/ikenga-hq/ikenga-pkgs/commit/ef8e6c212b25a6932ac7c0e5e78e0f8055df49d1) Thanks [@nedjamez](https://github.com/nedjamez)! - The package opens without a network connection. React, ReactDOM, htm, TanStack Query and the MCP Apps SDK now ship inside it at exact versions, instead of being downloaded from a CDN each time the page opens. Their licence notices are in `dist/THIRD-PARTY-NOTICES.txt`.

- [#262](https://github.com/ikenga-hq/ikenga-pkgs/pull/262) [`ac0b80f`](https://github.com/ikenga-hq/ikenga-pkgs/commit/ac0b80fc7c94c66366a02f04e44119ec9c45afd4) Thanks [@nedjamez](https://github.com/nedjamez)! - Bulk approve sends what you see.

  - A platform you switched off stays off when you open another draft, shows on the list row, and is left out by bulk approve too.
  - Bulk approve saves unsaved edits and attaches the files shown before it sends. A draft that can't be saved is skipped with its error, and the others go on.
  - The bulk bar says how many drafts will be sent and where.
  - A draft that somebody else changes while you edit it, or during the countdown, is held back instead of being sent in its new form.
  - Switching to Schedule or Sent no longer drops a running countdown, and Undo is available there too.
  - Undo after a bulk approval restores the selection.

- [#257](https://github.com/ikenga-hq/ikenga-pkgs/pull/257) [`cb8a063`](https://github.com/ikenga-hq/ikenga-pkgs/commit/cb8a063c0a6c5962e81c79be9d7fc37ebd11839c) Thanks [@nedjamez](https://github.com/nedjamez)! - Updates the bundled MCP SDK to 1.32.0 and React to 19.0.9.

- [#260](https://github.com/ikenga-hq/ikenga-pkgs/pull/260) [`b0ffb02`](https://github.com/ikenga-hq/ikenga-pkgs/commit/b0ffb023947d114cec611eba824ed501c87aa865) Thanks [@nedjamez](https://github.com/nedjamez)! - Updates the bundled zod to 4.6.7.

## 0.4.0

### Minor Changes

- [#181](https://github.com/ikenga-hq/ikenga-pkgs/pull/181) [`377f7cb`](https://github.com/ikenga-hq/ikenga-pkgs/commit/377f7cb2ae13dbffdb66f59855e74c6df3ed955c) Thanks [@nedjamez](https://github.com/nedjamez)! - Email attachments and source edits for social-queue posts.

  - **Attachments on SMTP and Resend email drafts.**
    - Attach any file by https URL, rename it, or remove it. A saved list wins; otherwise the draft's images are proposed.
    - Whatever is listed when you approve is exactly what gets attached, and the consequence line shows "+ N attachments".
    - The sender fetches the files at send time, with a 10 MB total.
  - **Social-queue posts (`item.social`) are now editable:** the text, one image, the first comment (not on X) and the schedule. The shell writes these edits into the queue entry and re-derives the post, so the sender still accepts it. Threads stay read-only.

- [#178](https://github.com/ikenga-hq/ikenga-pkgs/pull/178) [`cb61354`](https://github.com/ikenga-hq/ikenga-pkgs/commit/cb61354ba7dce494d49bd4d23e7d6c5a4a653b53) Thanks [@nedjamez](https://github.com/nedjamez)! - Redesign the Outbox as one unified triage inbox.

  - **One queue for every channel.** Email, newsletter, social and sequence drafts sit in a single list, ordered by urgency: Needs attention → Overdue → Today → This week → Later → No schedule → Approved. This replaces the four per-channel approval queues and the cross-channel Approvals tab.
  - **Filters.** Search, sort, and facets for type, destination (monochrome brand marks), status, agent, has-images and sequence.
  - **Keyboard.** J/K, X, /, E, ⌘S, ⌘↵, R, U and ? (shortcut sheet).
  - **Bulk approve and reject**, sharing one undo window.
  - **Detail view that adapts to the draft's kind:**
    - recipients, sender and provider, reply-to, reschedule, and draft provenance
    - failed, overdue, approved, ledger and outreach callouts
    - quality checks plus CRM reply intelligence
    - sequence step rail with "View sequence"
  - **Images.**
    - Thumbnail strips on rows.
    - A lightbox that can reorder, remove and open images.
    - An attached-media editor: drag to reorder, attach by URL.
    - Faithful per-platform previews: LinkedIn and Facebook feed grids, X and Bluesky tile grids and threads, the Instagram square carousel, and first comments.
    - Images inline in email and newsletter bodies are surfaced too.
  - **Social fan-out is approved as a whole.** Every platform row commits, not just the first. Each platform can be excluded or edited on its own, and caps, Instagram's image requirement and per-platform image limits block Approve.
  - **The editor only offers what the sender actually sends** (`editCaps`).
    - Hashtags live in the text.
    - SMTP and Resend attach no images.
    - listmonk sends no A/B subject or preheader; those fields are shown read-only with a note.
    - Queue-built social posts (`item.social`) take body edits only.
  - **Reject reasons are saved.** A new Sent → Rejected view lists drafts with their reasons.
  - **Reads go through `host.paActions.list`**, so the inbox works inside a share: commits carry the `seen` row, and broker refusals show on the draft. Shells without the verb fall back to `host.dbQuery`.
  - **Manifest:** `img-src https:` so remote media renders; the separate Approvals view is removed (`/approvals` still deep-links to the inbox); `/schedule` and `/sent` routes added.

### Patch Changes

- [#180](https://github.com/ikenga-hq/ikenga-pkgs/pull/180) [`2918d36`](https://github.com/ikenga-hq/ikenga-pkgs/commit/2918d3615385695b968d525f3cfd46f8fae63b9d) Thanks [@nedjamez](https://github.com/nedjamez)! - The newsletter preheader is now editable on HTML newsletters, now that the sender sends it as the hidden preview line (royalti-co #108). Plain-text newsletters show why the field isn't available. The A/B subject field is removed, because listmonk has no native A/B test.

## 0.3.3

### Patch Changes

- [#174](https://github.com/ikenga-hq/ikenga-pkgs/pull/174) [`749b1dc`](https://github.com/ikenga-hq/ikenga-pkgs/commit/749b1dc3cb83f01011d59e4d4f72a75daed4922c) Thanks [@nedjamez](https://github.com/nedjamez)! - Export outbound view subcomponents for test harness and fix NewsletterScheduleView placeholderData to prevent placeholder data leakage when mounted.

- [#173](https://github.com/ikenga-hq/ikenga-pkgs/pull/173) [`732fb2f`](https://github.com/ikenga-hq/ikenga-pkgs/commit/732fb2f724924382a4544a795405e8a8ee22266b) Thanks [@nedjamez](https://github.com/nedjamez)! - Never show fixture/demo data when mounted in the shell and database read fails (e.g. shared project refusing owner-only DB reads). Fixtures are only used in standalone dev (`isStandalone()` true). When mounted and read fails, surface an error state with "Can't read this project's queue here." and an action navigating host to `/outbox/approvals`.

- [#175](https://github.com/ikenga-hq/ikenga-pkgs/pull/175) [`45421c5`](https://github.com/ikenga-hq/ikenga-pkgs/commit/45421c5c889e371eb33e48f13c67ce68af5c963d) Thanks [@nedjamez](https://github.com/nedjamez)! - Surface permission and DB read errors in secondary views, sequence stubs, sidebar badges, and fast-fail QueryClient retry predicate.

## 0.3.2

### Patch Changes

- [#114](https://github.com/ikenga-hq/ikenga-pkgs/pull/114) [`ebce0bc`](https://github.com/ikenga-hq/ikenga-pkgs/commit/ebce0bc6eb52f9c31118f88685366d7bbe88a382) Thanks [@nedjamez](https://github.com/nedjamez)! - Migrate app manifest navigation from `ui.nav` to `ui.views` with 2 views, views[0] pinned on install (manifest v5).

## 0.3.1

### Patch Changes

- [`70fddec`](https://github.com/Royalti-io/ikenga-pkgs/commit/70fddec5b5ec30324d44d656e0a42b32e120f2d3) Thanks [@nedjamez](https://github.com/nedjamez)! - Outbound: social media/hashtag edits now round-trip (queue + sent mappers read edited_json first, matching the newsletter mapper). Finance/agent-ops: drop the unused engine:invoke grant.

## 0.3.0

### Minor Changes

- [`410c2cd`](https://github.com/Royalti-io/ikenga-pkgs/commit/410c2cd0b7409ef1beebcb16e0901989eca18d23) Thanks [@nedjamez](https://github.com/nedjamez)! - Parity sweep (atelier-parity WP-14..17): every dead affordance surfaced by the
  2026-07-02 review is wired or honestly disabled. Highlights — mail: 5 sidebar
  items live (group-by-person/tag, snoozed view, deal/overdue facets) + thread-
  collapse rail + Cmd-F; sales: dispatch-wired approve/confirm buttons, working
  facets, error Retry, forecast bar fix; strategy: provenance-aware drag (fallback
  rows read-only), real progress_pct, authored is_low/is_mid honored, data-model
  aggregates; content: dispatch-seeded creation + calendar/published drill-downs;
  research: personas off real rows, hand-to-sales never silently no-ops, fit/tags
  rendered; finance: Paystack splits panel (+ manifest table grant), ledger-
  computed P&L; outbound: editable newsletter subject/preheader with flush-before-
  approve, preview toolbar + anti-pattern list, SVG sent charts (3 channels),
  bulk-select + date sections + J/K nav on cross-channel approvals, deliverability
  strip, and an actionable notice steering dead in-pane paActions writes to the
  working /outbox/approvals surface.

### Patch Changes

- [`ce2e360`](https://github.com/Royalti-io/ikenga-pkgs/commit/ce2e3608d89abcb958c8f47ace6dd3b80b5f5778) Thanks [@nedjamez](https://github.com/nedjamez)! - Declare permissions.engine ["invoke"] in every app manifest (host.sendToActiveSession
  was scope-denied for all pkgs — the field was previously undeclarable). Content gains a
  real dispatch wire (handleAction → sendToActiveSession, lib/dispatch.js); research gains
  working sidebar facet filters (lib/facet-filter.js); sales gains dispatch-seeded create
  buttons (lib/create-dispatch.js) and a bridge source-id fix.

- [`888be4c`](https://github.com/Royalti-io/ikenga-pkgs/commit/888be4ccb6ef8abfb96a21e6ec164295d2b9ebc7) Thanks [@nedjamez](https://github.com/nedjamez)! - Body editors auto-grow to their content (social base-body, email edit panel) —
  no more fixed 180px/6-row boxes with inner scrollbars; the detail pane scrolls
  as one document. Ships via a new pkg-runtime useAutoGrow hook.

- [`e4266ca`](https://github.com/Royalti-io/ikenga-pkgs/commit/e4266ca4e311399eb151b26481932a9cf8bc4673) Thanks [@nedjamez](https://github.com/nedjamez)! - Runtime extraction: dist/lib bridge/ui/recipe-helper copies are now vendored at
  build from packages/lib/pkg-runtime (single source, per-pkg id injected via a
  generated pkg-id.js; outbound/agent-ops extras appended as fragments). No runtime
  behavior change intended; kills the hand-maintained 9-copy drift and the
  copy-paste source-id bug class.

- [`d53ebef`](https://github.com/Royalti-io/ikenga-pkgs/commit/d53ebeffa946a15eb4d9b595f2a4ee1e348c4c53) Thanks [@nedjamez](https://github.com/nedjamez)! - Fix Social editor silently discarding body edits on Approve: body now persists to
  edited_json on blur and is flushed (blocking on failure) before the approve undo
  countdown arms, so the committed draft always carries the text the user last saw.

## 0.2.0

### Minor Changes

- [`931707d`](https://github.com/Royalti-io/ikenga-pkgs/commit/931707d2c0835321b4fd0347c1d59894ba6e41e4) Thanks [@nedjamez](https://github.com/nedjamez)! - Add `com.ikenga.outbound` domain pkg (WP-19b) — Channels sidebar (Email / Newsletter / Sequences / Social) with approval queue, schedule, and sent views per channel; cooling-period chip; quality score display; A/B variant selector; by-agent filter facets; four `.atelier-state` variants; `host.dbQuery` reads from seven `ikenga.db` tables; `host.dbExec` approve/reject writes; deterministic CSS vendoring via `scripts/build.mjs`.

### Patch Changes

- [#18](https://github.com/Royalti-io/ikenga-pkgs/pull/18) [`913f78f`](https://github.com/Royalti-io/ikenga-pkgs/commit/913f78f1dbf289868eb3de8c653d291131e99ac4) Thanks [@nedjamez](https://github.com/nedjamez)! - Wire `requires: [{ kind: "skill", name: "skill-<domain>" }]` into the finance / sales / outbound / content / tasks pane manifests so each pane's in-shell action bar surfaces its domain skill's actions via `list_skill_actions` → the Ọba store. Extends WP-25's mail-only proof to all six domain panes.
