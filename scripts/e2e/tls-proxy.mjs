import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { assertDisposableDatabase } from './guard.mjs';

assertDisposableDatabase();
const [certificate, key] = process.argv.slice(2);
if (!certificate || !key) throw new Error('Synthetic local TLS certificate and key required');
const server = https.createServer({ cert: readFileSync(certificate), key: readFileSync(key) }, (req, res) => {
  // Same deployment contract as a TLS-terminating reverse proxy: the actual
  // backend issues/verifies its session and sees HTTPS via forwarded protocol.
  const upstream = http.request({ hostname: '127.0.0.1', port: 3000, method: req.method, path: req.url,
    headers: { ...req.headers, 'x-forwarded-proto': 'https' } }, response => {
    res.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(res);
  });
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  req.pipe(upstream);
});
server.on('upgrade', (req, socket, head) => {
  const upstream = net.connect(3000, '127.0.0.1', () => {
    const headers = { ...req.headers, 'x-forwarded-proto': 'https' };
    upstream.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n` +
      Object.entries(headers).map(([name, value]) => `${name}: ${value}`).join('\r\n') + '\r\n\r\n');
    if (head.length) upstream.write(head);
    socket.pipe(upstream); upstream.pipe(socket);
  });
  upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy());
});
server.listen(3443, '127.0.0.1', () => console.log('Synthetic loopback TLS proxy ready on 3443 (upstream real backend3000)'));
