const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const url = require('url');

// --- Configuration ---
const PORT = process.env.PORT || 8080;
const MASTER_TOKEN_HASH = process.env.AUTH_TOKEN_HASH || '';
const COOKIE_NAME = 'warren_auth';
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60; // 30 days
const SHARE_TOKEN_DIR = path.join(__dirname, 'data', 'share-tokens');
const RATE_LIMIT_WINDOW = 60 * 1000; // 1 minute
const RATE_LIMIT_MAX = 100; // 100 requests per minute per IP

// Rate limiter state
const rateLimitMap = new Map();

// --- Utility Functions ---

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(cookieStr) {
  if (!cookieStr) return {};
  const cookies = {};
  cookieStr.split(';').forEach((pair) => {
    const [key, ...vals] = pair.trim().split('=');
    if (key) cookies[key.trim()] = vals.join('=').trim();
  });
  return cookies;
}

function getClientIP(req) {
  return (
    req.headers['fly-client-ip'] ||
    req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
    req.socket.remoteAddress ||
    'unknown'
  );
}

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = rateLimitMap.get(ip);
  if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW) {
    rateLimitMap.set(ip, { windowStart: now, count: 1 });
    return true;
  }
  entry.count++;
  return entry.count <= RATE_LIMIT_MAX;
}

// Clean up stale rate limit entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateLimitMap) {
    if (now - entry.windowStart > RATE_LIMIT_WINDOW * 2) {
      rateLimitMap.delete(ip);
    }
  }
}, 5 * 60 * 1000);

// --- Route Mapping ---

// Map hostnames to content directories
function getAppConfig(host) {
  const hostname = (host || '').split(':')[0].toLowerCase();

  if (hostname.startsWith('briefings')) {
    return { dir: 'public/briefings', access: 'private', name: 'briefings' };
  }
  if (hostname.startsWith('demo')) {
    return { dir: 'public/demo', access: 'semi-public', name: 'demo' };
  }
  if (hostname.startsWith('slides')) {
    return { dir: 'public/slides', access: 'semi-public', name: 'slides' };
  }
  // Default / root domain
  return { dir: 'public/default', access: 'private', name: 'default' };
}

// --- Authentication ---

function loadShareTokens() {
  try {
    if (!fs.existsSync(SHARE_TOKEN_DIR)) return {};
    const tokens = {};
    const files = fs.readdirSync(SHARE_TOKEN_DIR);
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const data = JSON.parse(
        fs.readFileSync(path.join(SHARE_TOKEN_DIR, file), 'utf8')
      );
      if (data.expires && Date.now() < data.expires) {
        tokens[data.tokenHash] = data;
      }
    }
    return tokens;
  } catch {
    return {};
  }
}

function verifyAuth(req, appConfig) {
  // Public apps need no auth
  if (appConfig.access === 'public') return { authenticated: true };

  const parsedUrl = new url.URL(req.url, `http://${req.headers.host}`);

  // 1. Check master cookie
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[COOKIE_NAME] === MASTER_TOKEN_HASH) {
    return { authenticated: true };
  }

  // 2. Check master token in URL
  const token = parsedUrl.searchParams.get('token');
  if (token && hashToken(token) === MASTER_TOKEN_HASH) {
    return { authenticated: true, setCookie: true };
  }

  // 3. Check share token (for semi-public apps)
  const shareToken = parsedUrl.searchParams.get('s');
  if (shareToken && appConfig.access === 'semi-public') {
    const shareTokens = loadShareTokens();
    const hash = hashToken(shareToken);
    if (shareTokens[hash]) {
      return { authenticated: true, setCookie: true, shared: true };
    }
  }

  return { authenticated: false };
}

// --- Share Token Management ---

function createShareToken(appName, expiresInHours) {
  const token = crypto.randomBytes(16).toString('hex');
  const tokenHash = hashToken(token);
  const expires = Date.now() + expiresInHours * 60 * 60 * 1000;

  if (!fs.existsSync(SHARE_TOKEN_DIR)) {
    fs.mkdirSync(SHARE_TOKEN_DIR, { recursive: true });
  }

  const data = {
    tokenHash,
    app: appName,
    expires,
    createdAt: new Date().toISOString(),
  };

  fs.writeFileSync(
    path.join(SHARE_TOKEN_DIR, `${tokenHash.slice(0, 8)}.json`),
    JSON.stringify(data, null, 2)
  );

  return { token, expires: new Date(expires).toISOString() };
}

// --- MIME Types ---

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.pdf': 'application/pdf',
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

// --- Request Handler ---

const server = http.createServer((req, res) => {
  const clientIP = getClientIP(req);

  // Rate limiting
  if (!checkRateLimit(clientIP)) {
    res.writeHead(429, { 'Content-Type': 'text/plain' });
    res.end('Too Many Requests');
    return;
  }

  const parsedUrl = new url.URL(req.url, `http://${req.headers.host}`);
  const pathname = parsedUrl.pathname;
  const appConfig = getAppConfig(req.headers.host);

  // --- API Routes ---

  // Health check
  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', app: appConfig.name }));
    return;
  }

  // Create share link (master auth required)
  if (pathname === '/api/share' && req.method === 'POST') {
    const masterAuth = verifyAuth(req, { access: 'private' });
    if (!masterAuth.authenticated) {
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end('Unauthorized');
      return;
    }

    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      try {
        const { app, hours } = JSON.parse(body);
        const result = createShareToken(app || appConfig.name, hours || 24);
        const shareUrl = `https://${req.headers.host}/?s=${result.token}`;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ url: shareUrl, expires: result.expires }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Bad Request');
      }
    });
    return;
  }

  // --- Auth Check ---

  const auth = verifyAuth(req, appConfig);

  if (!auth.authenticated) {
    res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!DOCTYPE html>
<html><head><title>401 Unauthorized</title>
<style>body{font-family:monospace;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#1c1c1c;color:#a89984;}
.box{text-align:center;} h1{font-size:3em;color:#d79921;} p{color:#ebdbb2;}</style></head>
<body><div class="box"><h1>401</h1><p>Access requires authentication.</p></div></body></html>`);
    return;
  }

  // --- Set Cookie if needed ---

  const headers = {};
  if (auth.setCookie) {
    headers['Set-Cookie'] =
      `${COOKIE_NAME}=${MASTER_TOKEN_HASH}; ` +
      `Max-Age=${COOKIE_MAX_AGE}; Path=/; HttpOnly; Secure; SameSite=Strict`;
  }

  // --- Serve Static Files ---

  let filePath = pathname === '/' ? '/index.html' : pathname;
  // Remove query params and decode
  filePath = decodeURIComponent(filePath.split('?')[0]);
  // Prevent directory traversal
  filePath = path.normalize(filePath).replace(/^(\.\.(\/|\\|$))+/, '');

  const fullPath = path.join(__dirname, appConfig.dir, filePath);

  // Ensure we're still within the app directory
  const resolvedBase = path.resolve(__dirname, appConfig.dir);
  const resolvedPath = path.resolve(fullPath);
  if (!resolvedPath.startsWith(resolvedBase)) {
    res.writeHead(403, { 'Content-Type': 'text/plain', ...headers });
    res.end('Forbidden');
    return;
  }

  // Try to serve the file
  fs.stat(resolvedPath, (err, stats) => {
    if (err || !stats.isFile()) {
      // Try index.html for directory paths
      const indexPath = path.join(resolvedPath, 'index.html');
      fs.stat(indexPath, (err2, stats2) => {
        if (err2 || !stats2.isFile()) {
          headers['Content-Type'] = 'text/plain';
          res.writeHead(404, headers);
          res.end('Not Found');
          return;
        }
        headers['Content-Type'] = 'text/html; charset=utf-8';
        res.writeHead(200, headers);
        fs.createReadStream(indexPath).pipe(res);
      });
      return;
    }

    headers['Content-Type'] = getMimeType(resolvedPath);

    // Cache headers for static assets
    if (
      /\.(css|js|png|jpg|jpeg|gif|svg|woff|woff2|ttf|ico)$/.test(resolvedPath)
    ) {
      headers['Cache-Control'] = 'public, max-age=86400';
    }
    // No caching for MP3 (prevent stale audio)
    if (/\.mp3$/.test(resolvedPath)) {
      headers['Cache-Control'] = 'private, no-cache';
    }

    res.writeHead(200, headers);
    fs.createReadStream(resolvedPath).pipe(res);
  });
});

server.listen(PORT, () => {
  console.log(`Auth Gateway listening on :${PORT}`);
  console.log(`Master token configured: ${MASTER_TOKEN_HASH ? 'yes' : 'NO (set AUTH_TOKEN_HASH)'}`);
});
