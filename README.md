# ikenga-pkgs

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Discussions](https://img.shields.io/badge/community-discussions-5865F2.svg)](https://github.com/ikenga-hq/ikenga-pkgs/discussions)
[![Newsletter](https://img.shields.io/badge/newsletter-nedjamez.com-e8590c.svg)](https://nedjamez.com/subscribe/)

> The canonical home for first-party Ikenga packages — engines, MCP servers, mini-apps, and
> helpers — in one Apache-2.0 monorepo.

## What it is

Every first-party Ikenga package lives here
([ADR-009](https://github.com/ikenga-hq/ikenga/blob/main/docs/adr/009-monorepo-pkgs-all-open.md)),
versioned and published with Changesets. It's a good place to read working examples of
each pkg archetype before authoring your own.

## Layout

```
packages/
  engine/       AI engine adapters (claude-code, noop, …)
  mcp/          MCP servers (iyke, …)
  apps/         User-facing iframe mini-apps (studio, tasks, …)
  connectors/   External-service adapters
  sidecars/     Long-lived headless processes
```

## Workflow

This monorepo uses [Changesets](https://github.com/changesets/changesets) for per-package
versioning and publish.

```bash
pnpm install
pnpm -r build
pnpm changeset            # author a changeset describing your change
git commit -am "feat: ..."
# Open PR; on merge to main, "Version Packages" PR opens.
# Merging that PR publishes all bumped packages to npm and updates the registry index.
```

Each PR that changes a package must include a `.changeset/*.md` (the
[changeset-bot](https://github.com/apps/changeset-bot) will nag you on PRs that don't).

## Publishing

Packages are moving from the `NPM_TOKEN` secret to npm's
[trusted publishing](https://docs.npmjs.com/trusted-publishers): npm trusts this repo's
`release.yml` itself, per package. Until a package has moved, the token is used. npm
[ends](https://docs.npmjs.com/about-access-tokens) publishing with such tokens in January 2027.

Right **before** merging a "Version Packages" PR, on your own computer:

```bash
npm login                              # a person with two-factor sign-in, not a token
node scripts/trust-publishers.mjs      # the packages that PR publishes
```

npm drops an entry whose package isn't published within two days, so don't do it earlier.
`--status` lists how each package was last published.

A new package can't be trusted before it exists: publish its first version by hand.
`@ikenga/pkg-browser` goes through `publish-browser.yml` instead. Name it right before running that:
`node scripts/trust-publishers.mjs @ikenga/pkg-browser`.

## Registry

Published versions appear in the [ikenga-registry](https://github.com/ikenga-hq/ikenga-registry)
within seconds of `pnpm changeset publish` completing, via the
`scripts/update-registry-index.mjs` step in the release workflow. The shell and
`ikenga` CLI both consume that registry for discovery and install.

## Links

- [`ikenga`](https://github.com/ikenga-hq/ikenga) — the desktop shell that loads these
- [`ikenga-contract`](https://github.com/ikenga-hq/ikenga-contract) — the manifest schema each pkg validates against
- [Newsletter at nedjamez.com](https://nedjamez.com/subscribe/) — one post a month on running a real multi-agent Claude Code system

## License

Apache-2.0 — see [`LICENSE`](LICENSE).
