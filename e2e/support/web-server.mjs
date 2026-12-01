// Serves the built frontend and proxies /api, keeping the Host header.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const [port, dist, backendPort] = process.argv.slice(2);

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};

function proxy(request, response) {
  const upstream = http.request({
    host: '127.0.0.1', port: backendPort, path: request.url, method: request.method,
    headers: request.headers,
  }, answer => {
    response.writeHead(answer.statusCode, answer.headers);
    answer.pipe(response);
  });
  upstream.on('error', () => {
    response.writeHead(502, { 'Content-Type': 'application/json' });
    response.end('{"code":"BAD_GATEWAY","message":"The server is not reachable"}');
  });
  request.pipe(upstream);
}

function serve(request, response) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  } catch {
    response.writeHead(400).end();
    return;
  }
  const base = path.resolve(dist);
  let file = path.join(base, path.normalize(pathname));
  // SPA routes fall back to index.html.
  if (!file.startsWith(base) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(base, 'index.html');
  }
  response.writeHead(200, {
    'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
  });
  fs.createReadStream(file).pipe(response);
}

http.createServer((request, response) => {
  if (request.url.startsWith('/api/') || request.url.startsWith('/actuator/')) {
    proxy(request, response);
  } else {
    serve(request, response);
  }
}).listen(Number(port), '127.0.0.1', () => console.log(`web server on ${port}`));
