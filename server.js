import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FriendsStore } from './src/store.js';
import { normalizeUsername } from './src/parser.js';
import {
  commentUntappdCheckin,
  exchangeProxyTokenCode,
  fetchAuthenticatedUserFriendsPage,
  fetchAuthenticatedUserInfo,
  fetchUntappdProfileByWeb,
  fetchUntappdProfileViaApi,
  fetchUntappdProfileWithToken,
  searchUntappdProfilesByWeb,
  toastUntappdCheckin,
} from './src/untappdClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_DATA_FILE = path.join(__dirname, 'data', 'friends.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error('Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

function statusForError(err) {
  switch (err?.code) {
    case 'INVALID_USERNAME':
    case 'MISSING_CREDENTIALS':
      return 400;
    case 'NOT_FOUND':
      return 404;
    case 'RATE_LIMITED':
      return 429;
    case 'BLOCKED':
    case 'API_ERROR':
    case 'UPSTREAM_ERROR':
    case 'NETWORK_ERROR':
      return 502;
    default:
      return 500;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function createApp({ dataFile = DEFAULT_DATA_FILE, fetchImpl = fetch } = {}) {
  const store = new FriendsStore(dataFile);

  async function resolveProfile(input, userToken = '', { preferApi = false } = {}) {
    const creds =
      process.env.UNTAPPD_CLIENT_ID && process.env.UNTAPPD_CLIENT_SECRET
        ? {
            clientId: process.env.UNTAPPD_CLIENT_ID,
            clientSecret: process.env.UNTAPPD_CLIENT_SECRET,
          }
        : null;

    if (preferApi && userToken) {
      try {
        return await fetchUntappdProfileWithToken(input, userToken, fetchImpl);
      } catch (apiErr) {
        if (apiErr.code !== 'RATE_LIMITED' && apiErr.code !== 'API_ERROR') {
          throw apiErr;
        }
      }
    }

    try {
      let profile = await fetchUntappdProfileByWeb(input, fetchImpl);
      if (profile.isPrivate && userToken) {
        try {
          profile = await fetchUntappdProfileWithToken(profile.username, userToken, fetchImpl);
        } catch {
          // Keep private web stub if token call fails
        }
      }
      return profile;
    } catch (webErr) {
      if (webErr.code !== 'NOT_FOUND' && webErr.code !== 'INVALID_USERNAME') {
        if (userToken) {
          return fetchUntappdProfileWithToken(input, userToken, fetchImpl);
        }
        if (creds?.clientId && creds?.clientSecret) {
          return fetchUntappdProfileViaApi(input, creds, fetchImpl);
        }
      }
      throw webErr;
    }
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;
      const method = (req.method || 'GET').toUpperCase();
      const userToken = String(req.headers['x-untappd-token'] || '').trim();

      // Health check
      if (method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, mode: 'local', friendsCount: store.readAll().length });
      }

      // Optional Untappd OAuth proxy token exchange (Shoeys / Wardy)
      if (method === 'POST' && pathname === '/api/auth-exchange') {
        const body = await readJsonBody(req);
        const { accessToken, provider } = await exchangeProxyTokenCode(body.token_code, body.provider, fetchImpl);
        const user = await fetchAuthenticatedUserInfo(accessToken, fetchImpl);
        return sendJson(res, 200, { access_token: accessToken, provider, user });
      }

      // Fetch a page of the signed-in user's Untappd friends list
      if (method === 'POST' && pathname === '/api/my-friends') {
        const body = await readJsonBody(req);
        const token = userToken || String(body.access_token || '').trim();
        const page = await fetchAuthenticatedUserFriendsPage(
          token,
          { offset: body.offset, limit: body.limit },
          fetchImpl
        );
        return sendJson(res, 200, page);
      }

      // Toggle Cheers (Toast) on an Untappd check-in
      if (method === 'POST' && pathname === '/api/toast') {
        const body = await readJsonBody(req);
        const token = userToken || String(body.access_token || '').trim();
        const result = await toastUntappdCheckin(body.checkin_id || body.checkinId, token, fetchImpl);
        return sendJson(res, 200, result);
      }

      // Post a comment on an Untappd check-in
      if (method === 'POST' && pathname === '/api/comment') {
        const body = await readJsonBody(req);
        const token = userToken || String(body.access_token || '').trim();
        const result = await commentUntappdCheckin(
          body.checkin_id || body.checkinId,
          body.comment,
          token,
          fetchImpl
        );
        return sendJson(res, 200, result);
      }

      // List all tracked friends
      if (method === 'GET' && pathname === '/api/friends') {
        return sendJson(res, 200, { friends: store.readAll() });
      }

      // Multi-result web search (username variants + circle substring matches)
      if (method === 'GET' && pathname === '/api/search') {
        const q = url.searchParams.get('q') || '';
        const envCreds =
          process.env.UNTAPPD_CLIENT_ID && process.env.UNTAPPD_CLIENT_SECRET
            ? {
                clientId: process.env.UNTAPPD_CLIENT_ID,
                clientSecret: process.env.UNTAPPD_CLIENT_SECRET,
              }
            : null;
        const payload = await searchUntappdProfilesByWeb(q, { apiCreds: envCreds, fetchImpl });
        const trackedSet = new Set(store.readAll().map((f) => f.username.toLowerCase()));
        payload.results = payload.results.map((r) => ({
          ...r,
          alreadyTracked: trackedSet.has(r.username.toLowerCase()),
        }));
        return sendJson(res, 200, payload);
      }

      // Live lookup preview via web URL (does not add until user confirms)
      if (method === 'GET' && pathname === '/api/lookup') {
        const q = url.searchParams.get('q') || '';
        const preferApi = url.searchParams.get('mode') === 'api';
        const profile = await resolveProfile(q, userToken, { preferApi });
        const alreadyTracked = Boolean(store.findByUsername(profile.username));
        return sendJson(res, 200, { profile, alreadyTracked });
      }

      // Add one or more friends by username or Untappd URL
      if (method === 'POST' && pathname === '/api/friends') {
        const body = await readJsonBody(req);
        const inputs = Array.isArray(body.queries)
          ? body.queries
          : typeof body.query === 'string'
            ? body.query
                .split(/[\n,;]+/)
                .map((s) => s.trim())
                .filter(Boolean)
            : [];

        if (inputs.length === 0) {
          return sendJson(res, 400, {
            error: 'Please enter an Untappd username or profile URL.',
            code: 'INVALID_USERNAME',
          });
        }

        const added = [];
        const errors = [];

        for (let i = 0; i < inputs.length; i++) {
          if (i > 0) await sleep(250);
          try {
            const profile = await resolveProfile(inputs[i], userToken);
            const saved = store.upsert(profile);
            added.push(saved);
          } catch (err) {
            errors.push({
              input: inputs[i],
              error: err.message,
              code: err.code || 'ERROR',
            });
          }
        }

        if (added.length === 0 && errors.length > 0) {
          return sendJson(res, statusForError(errors[0]), {
            error: errors[0].error,
            code: errors[0].code,
            errors,
          });
        }

        return sendJson(res, 201, {
          added,
          errors,
          friends: store.readAll(),
        });
      }

      // Refresh all tracked friends
      if (method === 'POST' && pathname === '/api/friends/refresh-all') {
        const existing = store.readAll();
        const refreshed = [];
        const errors = [];

        for (let i = 0; i < existing.length; i++) {
          if (i > 0) await sleep(350);
          const f = existing[i];
          try {
            const profile = await resolveProfile(f.username, userToken);
            refreshed.push(store.upsert(profile));
          } catch (err) {
            errors.push({ username: f.username, error: err.message });
          }
        }

        return sendJson(res, 200, {
          refreshedCount: refreshed.length,
          errors,
          friends: store.readAll(),
        });
      }

      // Refresh a single friend
      const refreshMatch = pathname.match(/^\/api\/friends\/([^/]+)\/refresh$/);
      if (method === 'POST' && refreshMatch) {
        const username = normalizeUsername(decodeURIComponent(refreshMatch[1]));
        const profile = await resolveProfile(username, userToken, { preferApi: Boolean(userToken) });
        const saved = store.upsert(profile);
        return sendJson(res, 200, { friend: saved, friends: store.readAll() });
      }

      // Delete a friend
      const deleteMatch = pathname.match(/^\/api\/friends\/([^/]+)$/);
      if (method === 'DELETE' && deleteMatch) {
        const username = normalizeUsername(decodeURIComponent(deleteMatch[1]));
        const removed = store.remove(username);
        if (!removed) {
          return sendJson(res, 404, { error: `Friend "${username}" is not in your list.` });
        }
        return sendJson(res, 200, { removed: username, friends: store.readAll() });
      }

      // Static file serving from public/
      if (method === 'GET' || method === 'HEAD') {
        const requested = pathname === '/' ? '/index.html' : pathname;
        const safePath = path.normalize(path.join(PUBLIC_DIR, requested));
        if (!safePath.startsWith(PUBLIC_DIR)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        if (fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
          const ext = path.extname(safePath).toLowerCase();
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-cache',
          });
          if (method === 'HEAD') {
            res.end();
          } else {
            fs.createReadStream(safePath).pipe(res);
          }
          return;
        }
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, statusForError(err), {
        error: err?.message || 'Internal server error',
        code: err?.code || 'INTERNAL_ERROR',
      });
    }
  });
}

// Start directly when executed as main entry point
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  const port = Number(process.env.PORT || 3456);
  const host = process.env.HOST || '127.0.0.1';
  const server = createApp();
  server.listen(port, host, () => {
    console.log(`Untappd Friends Tracker running at http://${host}:${port}`);
  });
}
