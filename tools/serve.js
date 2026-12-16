// Test server for this PC: node tools/serve.js [port]
// Open http://localhost:8092/play.html?local&sim in two or more tabs (and tv.html?local for the TV).
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', 'web'), port = +process.argv[2] || 8092;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain', '.wasm': 'application/wasm', '.task': 'application/octet-stream' };
http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0].split('#')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.normalize(path.join(root, p));
  if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (e, d) => { if (e) { res.writeHead(404); return res.end('not found'); } res.writeHead(200, { 'Content-Type': (types[path.extname(f)] || 'application/octet-stream') + (/\.(html|js|mjs|css|txt|json)$/.test(f) ? '; charset=utf-8' : ''), 'Cache-Control': 'no-cache' }); res.end(d); });
}).listen(port, () => console.log('Live Fire test server: http://localhost:' + port + '/play.html?local&sim'));
