# @ikenga/pkg-agent-ops

## 0.2.7

### Patch Changes

- [#268](https://github.com/ikenga-hq/ikenga-pkgs/pull/268) [`f3687f3`](https://github.com/ikenga-hq/ikenga-pkgs/commit/f3687f3555d42d623257e2b66105ad12bb9b98af) Thanks [@nedjamez](https://github.com/nedjamez)! - Updates the bundled third-party libraries:

  - @modelcontextprotocol/ext-apps 1.7.1 → 1.7.5
  - @modelcontextprotocol/sdk 1.32.0 → 1.32.2
  - react 19.0.9 → 19.3.1
  - react-dom 19.0.9 → 19.3.1
  - scheduler 0.25.0 → 0.28.0

## 0.2.6

### Patch Changes

- [#265](https://github.com/ikenga-hq/ikenga-pkgs/pull/265) [`ce40496`](https://github.com/ikenga-hq/ikenga-pkgs/commit/ce40496e894f88647824d22580bd69f8b27a1623) Thanks [@nedjamez](https://github.com/nedjamez)! - Opening a link to one of its views works again in versions of Ikenga that give a package its own separate page.

## 0.2.5

### Patch Changes

- [#256](https://github.com/ikenga-hq/ikenga-pkgs/pull/256) [`ef8e6c2`](https://github.com/ikenga-hq/ikenga-pkgs/commit/ef8e6c212b25a6932ac7c0e5e78e0f8055df49d1) Thanks [@nedjamez](https://github.com/nedjamez)! - The package opens without a network connection. React, ReactDOM, htm, TanStack Query and the MCP Apps SDK now ship inside it at exact versions, instead of being downloaded from a CDN each time the page opens. Their licence notices are in `dist/THIRD-PARTY-NOTICES.txt`.

- [#257](https://github.com/ikenga-hq/ikenga-pkgs/pull/257) [`cb8a063`](https://github.com/ikenga-hq/ikenga-pkgs/commit/cb8a063c0a6c5962e81c79be9d7fc37ebd11839c) Thanks [@nedjamez](https://github.com/nedjamez)! - Updates the bundled MCP SDK to 1.32.0 and React to 19.0.9.

- [#260](https://github.com/ikenga-hq/ikenga-pkgs/pull/260) [`b0ffb02`](https://github.com/ikenga-hq/ikenga-pkgs/commit/b0ffb023947d114cec611eba824ed501c87aa865) Thanks [@nedjamez](https://github.com/nedjamez)! - Updates the bundled zod to 4.6.7.

## 0.2.4

### Patch Changes

- [#176](https://github.com/ikenga-hq/ikenga-pkgs/pull/176) [`f216f70`](https://github.com/ikenga-hq/ikenga-pkgs/commit/f216f704b96d3f783bb3be20b5104f91cc239d36) Thanks [@nedjamez](https://github.com/nedjamez)! - Shared bridge: a refused `host.dbQuery` now throws an error carrying the host's `reason` and `code`, so a pkg can tell a permission refusal from other failures. Also adds a test hook (`setBridgeAppForTesting`). Moves the change made in outbound's vendored copy (#175) into `@ikenga/pkg-runtime`, the source every pkg vendors, which CI's dist drift check requires.

## 0.2.3

### Patch Changes

- [#114](https://github.com/ikenga-hq/ikenga-pkgs/pull/114) [`ebce0bc`](https://github.com/ikenga-hq/ikenga-pkgs/commit/ebce0bc6eb52f9c31118f88685366d7bbe88a382) Thanks [@nedjamez](https://github.com/nedjamez)! - Migrate app manifest navigation from `ui.nav` to `ui.views` with `pin_on_install: true` (manifest v5).

## 0.2.2

### Patch Changes

- [`3dc1a19`](https://github.com/Royalti-io/ikenga-pkgs/commit/3dc1a197b3f295f4b392170f1d5e352ab2e34064) Thanks [@nedjamez](https://github.com/nedjamez)! - Remove the stray `private: true` that contradicted the package's own
  publishConfig.access:public and kept changesets from ever publishing it —
  the pkg is now on npm like its 8 domain siblings.

- [`70fddec`](https://github.com/Royalti-io/ikenga-pkgs/commit/70fddec5b5ec30324d44d656e0a42b32e120f2d3) Thanks [@nedjamez](https://github.com/nedjamez)! - Outbound: social media/hashtag edits now round-trip (queue + sent mappers read edited_json first, matching the newsletter mapper). Finance/agent-ops: drop the unused engine:invoke grant.

## 0.2.1

### Patch Changes

- [`401232e`](https://github.com/Royalti-io/ikenga-pkgs/commit/401232ec7a7edde928381003ae5ee5b511f385b9) Thanks [@nedjamez](https://github.com/nedjamez)! - CSS moved from 1,424 LOC of hand-escaped strings to a real dist/agent-ops.css
  source with build-time codegen (parity with sibling pkgs); vendored tokens
  refreshed. No behavior change.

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
