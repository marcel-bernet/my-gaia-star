/**
 * Runs proxy/worker.js on your own machine, for local testing against the
 * real ESA archive:  npm run gateway   (listens on http://localhost:8787)
 * Then, in another terminal:  VITE_API_BASE=http://localhost:8787 npm run dev
 *
 * The edge cache is replaced by an in-memory one, so each star's slow ESA
 * fetch happens once per run of this script.
 */
import http from 'node:http';
import worker from './worker.js';

const PORT = Number(process.env.GATEWAY_PORT) || 8787;
const store = new Map();
globalThis.caches = {
  default: {
    match: async req => store.get(req.url)?.clone(),
    put: async (req, res) => void store.set(req.url, res),
  },
};

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const hasBody = !['GET', 'HEAD'].includes(req.method);
    const r = await worker.fetch(
      new Request(`http://localhost:${PORT}${req.url}`, {
        method: req.method,
        headers: req.headers,
        body: hasBody ? Buffer.concat(chunks) : undefined,
      }),
      {},
      { waitUntil: p => p },
    );
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  })
  .listen(PORT, () => console.log(`gateway on http://localhost:${PORT}`));
