---
"@ikenga/pkg-mail": patch
"@ikenga/pkg-sales": patch
"@ikenga/pkg-research": patch
"@ikenga/pkg-content": patch
"@ikenga/pkg-outbound": patch
"@ikenga/pkg-strategy": patch
"@ikenga/pkg-agent-ops": patch
---

The package opens without a network connection. React, ReactDOM, htm, TanStack Query and the MCP Apps SDK now ship inside it at exact versions, instead of being downloaded from a CDN each time the page opens. Their licence notices are in `dist/THIRD-PARTY-NOTICES.txt`.
