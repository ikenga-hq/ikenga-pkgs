// Request guard for the local Playwright sidecar HTTP service. The service runs
// on 127.0.0.1 and drives a real browser (open, fill, eval, launch a profile),
// so it must not be reachable by a web page that guessed its port, nor by a
// local program that didn't come from the shell.
//
// Five checks, run before any work on every request (health check included):
//   - no Origin header — a browser sends one on any cross-origin request (and
//     any non-GET), a legitimate shell request never does;
//   - Sec-Fetch-Site is absent or `none` — a browser stamps every scripted
//     request with `same-origin`/`same-site`/`cross-site`, and omits Origin on
//     some no-CORS GET navigations, so this catches the GET endpoints that the
//     Origin check alone would miss; the shell's Node client sends no such
//     header, a top-level address-bar navigation sends `none` (a harmless
//     read-only GET), so both are allowed;
//   - Host is exactly our own loopback socket — refuses a DNS-rebinding name
//     that resolves to 127.0.0.1;
//   - POST bodies are application/json only — a no-CORS web POST can only send
//     a "simple" content type (text/plain, form, multipart);
//   - a per-request shared secret (constant-time), when the shell set one.
// The secret is the strong boundary against local programs; the other four
// hold on their own against web pages even when an older shell set no secret.

import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

/** Cap on a request body: far above the largest real one (an `eval` script),
 *  low enough that a flooded socket can't exhaust memory. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface Guard {
	/** A reason to refuse, or null to proceed. */
	reason(req: IncomingMessage): string | null;
	/** Whether a secret is configured (drives the readiness marker). */
	secured: boolean;
}

export function makeGuard(secret: string): Guard {
	const secretBuf = secret ? Buffer.from(secret) : null;

	const secretOk = (req: IncomingMessage): boolean => {
		if (!secretBuf) return true;
		const got = req.headers['x-ikenga-pw-secret'];
		if (typeof got !== 'string') return false;
		const gotBuf = Buffer.from(got);
		return gotBuf.length === secretBuf.length && timingSafeEqual(gotBuf, secretBuf);
	};

	return {
		secured: secretBuf != null,
		reason(req: IncomingMessage): string | null {
			if (req.headers.origin != null) return 'origin not allowed';
			// `sec-fetch-site` is a single token when present; be defensive about arrays.
			const sfsRaw = req.headers['sec-fetch-site'];
			const sfs = Array.isArray(sfsRaw) ? sfsRaw[0] : sfsRaw;
			if (sfs != null && sfs !== 'none') return 'fetch-site not allowed';
			const expectedHost = `127.0.0.1:${req.socket.localPort}`;
			if (req.headers.host !== expectedHost) return 'host not allowed';
			if (req.method === 'POST') {
				const ct = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
				if (ct !== 'application/json') return 'content-type not allowed';
			}
			if (!secretOk(req)) return 'unauthorized';
			return null;
		},
	};
}
