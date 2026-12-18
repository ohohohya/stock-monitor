/**
 * Local Node.js mirror for worker/worker.js so Playwright and browser tests run
 * against the exact same Cloudflare Worker logic on http://127.0.0.1:8787.
 */
import http from 'node:http';
import worker from './worker.js';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';

const server = http.createServer(async (req, res) => {
  try {
    const fullUrl = `http://${HOST}:${PORT}${req.url || '/'}`;
    const webReq = new Request(fullUrl, { method: req.method, headers: req.headers });
    const webRes = await worker.fetch(webReq, {}, { waitUntil() {} });
    res.writeHead(webRes.status, Object.fromEntries(webRes.headers.entries()));
    const buf = Buffer.from(await webRes.arrayBuffer());
    res.end(buf);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({ error: err?.message || 'Local relay error' }));
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Worker dev server listening at http://${HOST}:${PORT}`);
});
