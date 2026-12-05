/**
 * The local media host (M7 step 4): forwards http://localhost:4323 to the
 * public Worker on :4321, keeping the Host header, so the Worker sees a
 * second host (`localhost:4323`, the local MEDIA_ORIGIN) exactly as
 * production's `media.` host will be: the same site as the pages, a
 * different origin. The e2e tests (playwright.config.ts) and the leak suite
 * start it; it is never deployed and listens on loopback only.
 *
 * One change on the way: the browser's `Origin` header is dropped. Vite's
 * local preview server answers any localhost Origin with its own CORS
 * headers, which would hide whether the Worker's own CORS is right; the
 * Worker sends a fixed answer and doesn't read Origin, so without it only
 * the Worker's headers reach the browser and the e2e tests check those.
 *
 * Usage: node scripts/media-host.ts
 */
import http from 'node:http';

const LISTEN = 4323;
const TARGET = 4321;

function forward(req: http.IncomingMessage, res: http.ServerResponse): void {
  const headers = { ...req.headers };
  delete headers.origin;
  const upstream = http.request(
    // 'localhost': the preview server may listen on IPv4 or IPv6; Node tries both.
    { host: 'localhost', port: TARGET, method: req.method, path: req.url, headers },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.statusMessage, answer.rawHeaders);
      answer.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  req.pipe(upstream);
}

// Loopback only, on both address families, since browsers may try either.
let failed = 0;
for (const host of ['127.0.0.1', '::1']) {
  const server = http.createServer(forward);
  server.on('error', (err) => {
    console.error(`media host: can't listen on ${host}: ${err.message}`);
    if (++failed === 2) process.exitCode = 1;
  });
  server.listen(LISTEN, host, () => {
    console.log(`media host: http://localhost:${LISTEN} (${host}) -> :${TARGET}`);
  });
}
