// Entry point for third-party.js: exactly what ui.js and bridge.js import.
// Bundled by build-third-party.mjs; nothing imports this file at run time.
export * as React from 'react';
export { createRoot } from 'react-dom/client';
export { default as htm } from 'htm';
export {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
// The default entry, not `app-with-deps`: that one is pre-bundled, so the build
// could not tell which packages (and licences) are inside it.
export { App } from '@modelcontextprotocol/ext-apps';
