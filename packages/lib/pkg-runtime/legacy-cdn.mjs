// TEMPORARY: keeps pkgs that have not switched to third-party.js on the CDN.
//
// ui.js and bridge.js import './third-party.js'. For a consumer without
// `"thirdParty": "local"` in runtime.manifest.json, vendor.mjs applies these
// replacements, which give that pkg the same bytes it shipped before. Delete
// this file and the flag once every consumer has switched.
const REPLACEMENTS = {
  'ui.js': [
    [
      '// React + htm from the vendored third-party.js, so no JSX transpile is needed.\n// Forkers edit JS, reload.\n',
      '// React + htm via esm.sh — no JSX transpile needed. Forkers edit JS, reload.\n',
    ],
    [
      `import {
  React,
  createRoot,
  htm,
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
  useQueryClient,
} from './third-party.js';
`,
      `import * as React from 'https://esm.sh/react@19.0.0';
import * as ReactDOMClient from 'https://esm.sh/react-dom@19.0.0/client';
import htm from 'https://esm.sh/htm@3.1.1';
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
  useQueryClient,
} from 'https://esm.sh/@tanstack/react-query@5?deps=react@19.0.0';
`,
    ],
    ['export { createRoot };\n', 'export const createRoot = ReactDOMClient.createRoot;\n'],
    [
      `// counts query + list/detail caches). The exact version is pinned in
// @ikenga/pkg-runtime; one bundle means a single React.
`,
      `// counts query + list/detail caches). Pinned to the source's installed major
// (@tanstack/react-query ^5.100.6 → 5). \`?deps=react@19\` keeps a single React.
`,
    ],
  ],
  'bridge.js': [
    [
      `// The SDK comes from the vendored third-party.js (see build-third-party.mjs).
`,
      `// Use the bundled \`app-with-deps\` build — the default entry pulls
// \`zod/v4\` as a peer-via-esm.sh and dependency resolution sometimes
// produces a Zod build missing \`.custom()\`. The bundled variant
// inlines its deps so it works regardless of esm.sh's resolver state.
`,
    ],
    [
      "import { App } from './third-party.js';\n",
      "import { App } from 'https://esm.sh/@modelcontextprotocol/ext-apps@1.7.1/app-with-deps';\n",
    ],
  ],
};

export function toLegacyCdn(file, source) {
  let out = source;
  for (const [local, cdn] of REPLACEMENTS[file] ?? []) {
    if (out.split(local).length !== 2) {
      throw new Error(`[pkg-runtime] legacy-cdn.mjs no longer matches ${file}: ${local.slice(0, 60)}`);
    }
    out = out.replace(local, () => cdn);
  }
  return out;
}
