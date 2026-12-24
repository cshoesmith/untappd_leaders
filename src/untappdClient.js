import { buildProfileUrl, normalizeUsername, parseUntappdProfileHtml } from './parser.js';

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Cache-Control': 'no-cache',
};

/**
 * Fetches an Untappd public profile page by username or profile URL
 * and returns parsed member info and stats (no API key required).
 */
export async function fetchUntappdProfileByWeb(input, fetchImpl = fetch) {
  const username = normalizeUsername(input);
  if (!username) {
    const err = new Error('Enter a valid Untappd username or profile URL (e.g. untappd.com/user/gregavola).');
    err.code = 'INVALID_USERNAME';
    throw err;
  }

  const url = buildProfileUrl(username);
  let res;
  try {
    res = await fetchImpl(url, {
      headers: BROWSER_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
  } catch (networkErr) {
    const err = new Error(`Could not reach untappd.com (${networkErr.message}). Check your internet connection.`);
    err.code = 'NETWORK_ERROR';
    throw err;
  }

  if (res.status === 404) {
    const err = new Error(`No Untappd member found with username "${username}".`);
    err.code = 'NOT_FOUND';
    throw err;
  }

  if (res.status === 429) {
    const err = new Error('Untappd is temporarily rate-limiting requests. Please wait a moment and try again.');
    err.code = 'RATE_LIMITED';
    throw err;
  }

  if (res.status === 403) {
    const err = new Error(
      'Untappd temporarily blocked the web request (HTTP 403). You can retry shortly or use your optional API key in Settings.'
    );
    err.code = 'BLOCKED';
    throw err;
  }

  if (!res.ok) {
    const err = new Error(`Untappd returned HTTP ${res.status} for "${username}".`);
    err.code = 'UPSTREAM_ERROR';
    throw err;
  }

  const html = await res.text();
  return parseUntappdProfileHtml(html, username);
}

/**
 * Optional: Fetches a user's friends list via the official Untappd API v4
 * if the user chooses to supply their client_id and client_secret.
 */
export async function fetchUntappdFriendsViaApi(usernameInput, { clientId, clientSecret }, fetchImpl = fetch) {
  const username = normalizeUsername(usernameInput);
  if (!username) {
    const err = new Error('Please provide a valid Untappd username.');
    err.code = 'INVALID_USERNAME';
    throw err;
  }
  if (!clientId || !clientSecret) {
    const err = new Error('Both Untappd Client ID and Client Secret are required for API friend list import.');
    err.code = 'MISSING_CREDENTIALS';
    throw err;
  }

  const endpoint = `https://api.untappd.com/v4/user/friends/${encodeURIComponent(username)}?limit=50&client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}`;
  const res = await fetchImpl(endpoint, {
    headers: {
      'User-Agent': `UntappdFriendsTracker (${clientId})`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(15000),
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.response) {
    const detail = payload?.meta?.error_detail || `HTTP ${res.status}`;
    const err = new Error(`Untappd API error: ${detail}`);
    err.code = 'API_ERROR';
    throw err;
  }

  const items = payload.response.items || [];
  return items
    .map((entry) => {
      const u = entry.user || entry;
      if (!u?.user_name) return null;
      return {
        username: u.user_name,
        displayName: [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.user_name,
        avatar: u.user_avatar || '',
        location: u.location || '',
        profileUrl: buildProfileUrl(u.user_name),
      };
    })
    .filter(Boolean);
}

/**
 * Optional: Fetches a single user's profile via official Untappd API v4.
 */
export async function fetchUntappdProfileViaApi(usernameInput, { clientId, clientSecret }, fetchImpl = fetch) {
  const username = normalizeUsername(usernameInput);
  if (!username) {
    const err = new Error('Please provide a valid Untappd username.');
    err.code = 'INVALID_USERNAME';
    throw err;
  }
  const endpoint = `https://api.untappd.com/v4/user/info/${encodeURIComponent(username)}?compact=true&client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}`;
  const res = await fetchImpl(endpoint, {
    headers: {
      'User-Agent': `UntappdFriendsTracker (${clientId})`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(15000),
  });
  const payload = await res.json().catch(() => null);
  const u = payload?.response?.user;
  if (!res.ok || !u) {
    const detail = payload?.meta?.error_detail || `HTTP ${res.status}`;
    const err = new Error(`Untappd API error: ${detail}`);
    err.code = 'API_ERROR';
    throw err;
  }

  return {
    username: u.user_name,
    displayName: [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.user_name,
    profileUrl: buildProfileUrl(u.user_name),
    location: u.location || '',
    avatar: u.user_avatar_hd || u.user_avatar || '',
    flair: '',
    coverPhoto: u.user_cover_photo || '',
    isPrivate: Boolean(u.is_private),
    stats: {
      total: Number(u.stats?.total_checkins || 0),
      unique: Number(u.stats?.total_beers || 0),
      badges: Number(u.stats?.total_badges || 0),
      friends: Number(u.stats?.total_friends || 0),
    },
    latestCheckin: null,
    discoveredFriends: [],
    fetchedAt: new Date().toISOString(),
  };
}
