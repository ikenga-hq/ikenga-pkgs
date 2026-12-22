# @ikenga/pkg-runtime

Single source of truth for the no-build iframe runtime that the app pkgs
(`packages/apps/*`) used to carry as ~2,600 LOC of copy-pasted `dist/lib/`
files. Extracted in **WP-19**.

Not published to npm (private). Each consuming pkg's `scripts/build.mjs` calls
`vendorRuntime(...)` from `./vendor.mjs` to **copy** these modules into its own
`dist/lib/` so the served `dist/` stays self-contained (about:srcdoc iframes
cannot import across packages at runtime).

## Modules

| File | Role | Notes |
|------|------|-------|
| `bridge.js` | MCP Apps SDK iframe⇄host bridge (core) | **Byte-identical across pkgs.** Per-pkg source-id + log tag come from the generated sibling `pkg-id.js` (`PKG_ID`, `LOG_TAG`) — imported, not inlined. This kills the copy-paste-id bug class. |
| `third-party.js` | React, ReactDOM, htm, TanStack Query and the MCP Apps SDK in one local file | **Generated and committed.** Copied only into pkgs marked `"thirdParty": "local"`, together with `dist/THIRD-PARTY-NOTICES.txt`. See below. |
| `bridge.ext.outbound.js` | outbound's `host.fetch` + approve-gate verbs | Concatenation **fragment** appended after the core; relies on the core's module-scoped `app` + `LOG_TAG`. Not a standalone module. |
| `bridge.ext.agentops.js` | agent-ops' `host.agentOps.*` cron verbs | Same fragment contract as above. |
| `ui.js` | React 19 + htm + TanStack Query boot, `cn`, `Button`, `Icon` | **Byte-identical across pkgs.** Carries the **union** of every pkg's icon glyphs (57). |
| `dispatch.js` | recipe: item next-action → `host.sendToActiveSession` | verbatim shared |
| `create-dispatch.js` | recipe: create-brief dispatch | verbatim shared |
| `facet-filter.js` | recipe: facet filter helpers (pure) | verbatim shared |
| `operator.js` | recipe: hostContext.operator identity helpers (pure) | verbatim shared; fails safe (empty/never-mine) when `operatorId` is null |

## Third-party code

`ui.js` and `bridge.js` import their libraries from `./third-party.js`, so a pkg
opens offline and runs the exact versions in `pnpm-lock.yaml`.

- **Switching a pkg:** set `"thirdParty": "local"` on it in `runtime.manifest.json`,
  run its build, commit the new files and add a changeset. Pkgs without the flag
  still get the CDN imports, through `legacy-cdn.mjs`. Both the flag and that file
  go away once every pkg has switched.
- **Updating or adding a library:** change the exact version in `package.json` (and
  `third-party.entry.js` for a new export), then run `pnpm third-party:update`. It
  rebuilds the file and every pkg that ships it, and writes the changeset. Do the
  same on a Dependabot branch: its CI stays red until the result is committed.
- **Known vulnerabilities:** `pnpm third-party:audit` checks only the libraries in
  the file. It also runs every night (`third-party-audit.yml`).
- **Notices** are generated from the packages the bundler put in the file. The build
  fails on a package without a licence file, or with a licence that is not on the
  list in `build-third-party.mjs`.
- **Checks in CI:** the committed files match a fresh build; no switched pkg imports
  code from another host (`pnpm check:outside-imports`); every switched pkg opens in
  a browser with outside requests blocked (`pnpm test:offline`).

## Editing

Edit **here**, then re-run the affected pkg's build (`node scripts/build.mjs`)
to re-vendor. Never hand-edit a pkg's `dist/lib/{bridge,ui,dispatch,...}.js` —
those are generated and will be overwritten. Guard drift in CI with
`pnpm -r build && git diff --exit-code`.

Per-pkg wiring (which modules + identity each pkg vendors) is recorded in
`runtime.manifest.json` under `consumers`.
