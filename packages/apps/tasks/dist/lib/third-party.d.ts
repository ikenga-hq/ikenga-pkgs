// Dev-only types for the bundled third-party.js, so `tsc -p tsconfig.dev.json`
// does not have to check the minified bundle. NEVER referenced at run time.

/* eslint-disable @typescript-eslint/no-explicit-any */
export const React: any;
export const createRoot: (el: Element | null) => { render: (node: unknown) => void };
export const htm: { bind: (h: unknown) => (...args: unknown[]) => unknown };
export const QueryClient: any;
export const QueryClientProvider: any;
export const useQuery: any;
export const useMutation: any;
export const useQueryClient: any;
export const App: any;
