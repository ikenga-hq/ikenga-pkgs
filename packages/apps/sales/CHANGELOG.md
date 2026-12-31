# @ikenga/pkg-sales

## 0.5.3

### Patch Changes

- [#268](https://github.com/ikenga-hq/ikenga-pkgs/pull/268) [`f3687f3`](https://github.com/ikenga-hq/ikenga-pkgs/commit/f3687f3555d42d623257e2b66105ad12bb9b98af) Thanks [@nedjamez](https://github.com/nedjamez)! - Updates the bundled third-party libraries:

  - @modelcontextprotocol/ext-apps 1.7.1 → 1.7.5
  - @modelcontextprotocol/sdk 1.32.0 → 1.32.2
  - react 19.0.9 → 19.3.1
  - react-dom 19.0.9 → 19.3.1
  - scheduler 0.25.0 → 0.28.0

## 0.5.2

### Patch Changes

- [#256](https://github.com/ikenga-hq/ikenga-pkgs/pull/256) [`ef8e6c2`](https://github.com/ikenga-hq/ikenga-pkgs/commit/ef8e6c212b25a6932ac7c0e5e78e0f8055df49d1) Thanks [@nedjamez](https://github.com/nedjamez)! - The package opens without a network connection. React, ReactDOM, htm, TanStack Query and the MCP Apps SDK now ship inside it at exact versions, instead of being downloaded from a CDN each time the page opens. Their licence notices are in `dist/THIRD-PARTY-NOTICES.txt`.

- [#257](https://github.com/ikenga-hq/ikenga-pkgs/pull/257) [`cb8a063`](https://github.com/ikenga-hq/ikenga-pkgs/commit/cb8a063c0a6c5962e81c79be9d7fc37ebd11839c) Thanks [@nedjamez](https://github.com/nedjamez)! - Updates the bundled MCP SDK to 1.32.0 and React to 19.0.9.

- [#260](https://github.com/ikenga-hq/ikenga-pkgs/pull/260) [`b0ffb02`](https://github.com/ikenga-hq/ikenga-pkgs/commit/b0ffb023947d114cec611eba824ed501c87aa865) Thanks [@nedjamez](https://github.com/nedjamez)! - Updates the bundled zod to 4.6.7.

## 0.5.1

### Patch Changes

- [#176](https://github.com/ikenga-hq/ikenga-pkgs/pull/176) [`f216f70`](https://github.com/ikenga-hq/ikenga-pkgs/commit/f216f704b96d3f783bb3be20b5104f91cc239d36) Thanks [@nedjamez](https://github.com/nedjamez)! - Shared bridge: a refused `host.dbQuery` now throws an error carrying the host's `reason` and `code`, so a pkg can tell a permission refusal from other failures. Also adds a test hook (`setBridgeAppForTesting`). Moves the change made in outbound's vendored copy (#175) into `@ikenga/pkg-runtime`, the source every pkg vendors, which CI's dist drift check requires.

## 0.5.0

### Minor Changes

- [#127](https://github.com/ikenga-hq/ikenga-pkgs/pull/127) [`6ba3bf9`](https://github.com/ikenga-hq/ikenga-pkgs/commit/6ba3bf9c84caa2a1631b42dd95430bcf2f383a8c) Thanks [@nedjamez](https://github.com/nedjamez)! - Sales now starts honestly on a fresh install.

  - No more invented deals. An empty pipeline shows "No deals yet" and a failed
    load shows an error with a Retry, instead of a made-up pipeline. Deals no
    longer pick up invented next actions or win probabilities.
  - A New deal form adds a deal directly to your database. Only the company is
    required; stage, title, value and expected close date are optional. It needs
    no AI engine.
  - "Ask the companion to add it" is still there as a second option. When no chat
    session is open, or no engine is available, the pane now says so instead of
    failing silently. "Approve & run" does the same.
  - The Forecast is worked out from your own deals. Expected close by month comes
    from each deal's expected close date (weighted by win probability where one is
    set), and asks you to add dates when none are set. The fixed quarter target,
    the fixed months and the fixed average cycle and win rate are gone; win rate is
    now won deals out of won plus lost.
  - An opt-in "Load sample pipeline" adds a small, clearly labelled set of made-up
    deals, with "Remove sample data" to take them all out again. Nothing is loaded
    unless you ask.
  - Sales no longer declares a dependency on the unpublished `skill-sales`
    package, so installing it never reports an unmet requirement.
  - The README now describes where deals are stored (a local SQLite database, no
    account), how adding a deal works, how the forecast is calculated, and which
    actions need an AI engine.

## 0.4.1

### Patch Changes

- [#114](https://github.com/ikenga-hq/ikenga-pkgs/pull/114) [`ebce0bc`](https://github.com/ikenga-hq/ikenga-pkgs/commit/ebce0bc6eb52f9c31118f88685366d7bbe88a382) Thanks [@nedjamez](https://github.com/nedjamez)! - Migrate app manifest navigation from `ui.nav` to `ui.views` with `pin_on_install: true` (manifest v5).

## 0.4.0

### Minor Changes

- [`4c6a2b4`](https://github.com/Royalti-io/ikenga-pkgs/commit/4c6a2b4b608b41cd4ebaed5a1426d4f2463c4db6) Thanks [@nedjamez](https://github.com/nedjamez)! - Operator identity now comes from hostContext.operator instead of a hardcoded handle. "Mine" filters, owner fallbacks, and avatar initials derive from the shell-provided operator; when absent, dispatch ux_mode fails safe to 'confirm' (never 'silent' for an unknown operator).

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

- [`e4266ca`](https://github.com/Royalti-io/ikenga-pkgs/commit/e4266ca4e311399eb151b26481932a9cf8bc4673) Thanks [@nedjamez](https://github.com/nedjamez)! - Runtime extraction: dist/lib bridge/ui/recipe-helper copies are now vendored at
  build from packages/lib/pkg-runtime (single source, per-pkg id injected via a
  generated pkg-id.js; outbound/agent-ops extras appended as fragments). No runtime
  behavior change intended; kills the hand-maintained 9-copy drift and the
  copy-paste source-id bug class.

## 0.2.0

### Minor Changes

- [`dea9abb`](https://github.com/Royalti-io/ikenga-pkgs/commit/dea9abbe2fc54c9f9ae190b7ed12208ecbbded5a) Thanks [@nedjamez](https://github.com/nedjamez)! - WP-18b: Add com.ikenga.sales domain pkg — Pipeline (list+kanban) / Forecast / Won views.

  - No-build srcdoc iframe pkg at packages/apps/sales/
  - Views: Pipeline (?view=0; list default + kanban toggle) / Forecast (?view=1) / Won (?view=2)
  - Kit classes from the start: .frame* · .dense-row--pipeline · .ip-split* · .split-row* · .kb-* · .nav-group[data-kind] · .atelier-state.is-_ · .btn_ · .seg\*
  - Domain residue (.sl-\*): Forecast KPI/funnel/month-chart layout; Won KPI/table
  - Deterministic CSS vendoring via scripts/build.mjs (tokens → app-kit → sales-css)
  - Stage enum: lead → qualified → proposal → negotiation → closing → won|lost
  - Fixture data: 8 open deals ($506K) + 6 won deals ($312K) per screen doc §1
  - Mock contract 1: app-layer fallbacks until 0043_sales_domain migration applies
  - Depends on: @ikenga/tokens@^0.3.0, 0043_sales_domain.sql (shell WP-18b-schema)

### Patch Changes

- [#18](https://github.com/Royalti-io/ikenga-pkgs/pull/18) [`913f78f`](https://github.com/Royalti-io/ikenga-pkgs/commit/913f78f1dbf289868eb3de8c653d291131e99ac4) Thanks [@nedjamez](https://github.com/nedjamez)! - Wire `requires: [{ kind: "skill", name: "skill-<domain>" }]` into the finance / sales / outbound / content / tasks pane manifests so each pane's in-shell action bar surfaces its domain skill's actions via `list_skill_actions` → the Ọba store. Extends WP-25's mail-only proof to all six domain panes.
