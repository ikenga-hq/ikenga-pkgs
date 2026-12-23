// The request guard for the local sidecar: a web page or a stray local program
// must not be able to drive the browser. Runs a tiny server with the real guard
// and a stub handler, and checks every refusal and the one acceptance.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { makeGuard } from './guard.ts';

const SECRET = 'a'.repeat(64);

type Opts = {
	method?: string;
	host?: string | null;
	origin?: string;
	secFetchSite?: string;
	ct?: string;
	secret?: string;
	body?: string;
};

async function withServer(fn: (send: (o: Opts) => Promise<{ status: number; body: string }>) => Promise<void>) {
	const guard = makeGuard(SECRET);
	const server = http.createServer((req, res) => {
		const r = guard.reason(req);
		if (r) {
			res.writeHead(r === 'unauthorized' ? 401 : 403);
			res.end(r);
			return;
		}
		res.writeHead(200);
		res.end('ok');
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const port = (server.address() as AddressInfo).port;
	const goodHost = `127.0.0.1:${port}`;
	const send = (o: Opts) =>
		new Promise<{ status: number; body: string }>((resolve) => {
			const headers: Record<string, string> = {};
			if (o.host !== null) headers.host = o.host ?? goodHost;
			if (o.origin) headers.origin = o.origin;
			if (o.secFetchSite) headers['sec-fetch-site'] = o.secFetchSite;
			if (o.ct) headers['content-type'] = o.ct;
			if (o.secret) headers['x-ikenga-pw-secret'] = o.secret;
			const req = http.request(
				{ host: '127.0.0.1', port, path: '/healthz', method: o.method ?? 'GET', headers, setHost: false },
				(res) => {
					let d = '';
					res.on('data', (c) => (d += c));
					res.on('end', () => resolve({ status: res.statusCode ?? 0, body: d }));
				}
			);
			if (o.body) req.write(o.body);
			req.end();
		});
	try {
		await fn(send);
	} finally {
		server.close();
	}
}

test('accepts a well-formed request with the right secret', async () => {
	await withServer(async (send) => {
		assert.equal((await send({ secret: SECRET })).status, 200);
		assert.equal(
			(await send({ method: 'POST', ct: 'application/json', secret: SECRET, body: '{}' })).status,
			200
		);
	});
});

test('refuses a request with no secret or a wrong secret', async () => {
	await withServer(async (send) => {
		assert.equal((await send({})).status, 401);
		assert.equal((await send({ secret: 'wrong' })).status, 401);
	});
});

test('refuses a request that carries an Origin header (a browser)', async () => {
	await withServer(async (send) => {
		assert.equal((await send({ origin: 'https://evil.example', secret: SECRET })).status, 403);
	});
});

test('refuses a Host that is not our loopback socket (DNS rebinding)', async () => {
	await withServer(async (send) => {
		assert.equal((await send({ host: 'evil.example', secret: SECRET })).status, 403);
	});
});

test('refuses a POST that is not application/json', async () => {
	await withServer(async (send) => {
		assert.equal(
			(await send({ method: 'POST', ct: 'text/plain', secret: SECRET, body: '{}' })).status,
			403
		);
	});
});

test('refuses a scripted fetch stamped Sec-Fetch-Site (no Origin needed)', async () => {
	await withServer(async (send) => {
		// A no-CORS GET from a page can omit Origin but still carries Sec-Fetch-Site.
		assert.equal((await send({ secFetchSite: 'cross-site', secret: SECRET })).status, 403);
		assert.equal((await send({ secFetchSite: 'same-origin', secret: SECRET })).status, 403);
		assert.equal((await send({ secFetchSite: 'same-site', secret: SECRET })).status, 403);
	});
});

test('allows Sec-Fetch-Site none (a top-level navigation) and the shell (absent)', async () => {
	await withServer(async (send) => {
		assert.equal((await send({ secFetchSite: 'none', secret: SECRET })).status, 200);
		assert.equal((await send({ secret: SECRET })).status, 200);
	});
});

test('an unset secret still blocks a web page by origin/host', async () => {
	const guard = makeGuard('');
	assert.equal(guard.secured, false);
	// a same-process synthetic request object is enough to exercise the logic
	const req = { headers: { origin: 'https://x', host: '127.0.0.1:1' }, method: 'GET', socket: { localPort: 1 } } as never;
	assert.equal(guard.reason(req), 'origin not allowed');
});
