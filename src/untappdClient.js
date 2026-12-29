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

const OAUTH_PROXIES = {
  shoeys: 'https://utpd-oauth.craftbeers.app/get-token',
  wardy: 'https://utpd-oauth.wardy.au/get-token',
};

/**
 * Exchanges a one-time token_code from the Shoeys or Wardy OAuth proxy
 * for an Untappd API v4 access_token (server-to-server, no CORS proxy needed).
 */
export async function exchangeProxyTokenCode(tokenCode, provider = 'shoeys', fetchImpl = fetch) {
  const code = String(tokenCode || '').trim();
  if (!code) {
    const err = new Error('Missing token_code.');
    err.code = 'INVALID_TOKEN_CODE';
    throw err;
  }

  const normalizedProvider = provider === 'wardy' ? 'wardy' : 'shoeys';
  const endpoint = OAUTH_PROXIES[normalizedProvider];

  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ token_code: code }),
    signal: AbortSignal.timeout(15000),
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload?.access_token) {
    const detail = payload?.error || payload?.message || `HTTP ${res.status}`;
    const err = new Error(`Token exchange failed (${normalizedProvider}): ${detail}`);
    err.code = 'TOKEN_EXCHANGE_FAILED';
    throw err;
  }

  return {
    accessToken: payload.access_token,
    provider: normalizedProvider,
  };
}

/**
 * Fetches basic identity for the currently authenticated Untappd OAuth user.
 */
export async function fetchAuthenticatedUserInfo(accessToken, fetchImpl = fetch) {
  const token = String(accessToken || '').trim();
  if (!token) {
    const err = new Error('Missing Untappd access token.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const endpoint = `https://api.untappd.com/v4/user/info?compact=true&access_token=${encodeURIComponent(token)}`;
  const res = await fetchImpl(endpoint, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  const payload = await res.json().catch(() => null);
  const u = payload?.response?.user;

  if (res.status === 401) {
    const err = new Error('Untappd session expired. Please sign in again.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  if (res.status === 429) {
    const err = new Error('Untappd API rate limit reached (100 calls/hr).');
    err.code = 'RATE_LIMITED';
    throw err;
  }
  if (!res.ok || !u) {
    const detail = payload?.meta?.error_detail || `HTTP ${res.status}`;
    const err = new Error(`Untappd API error: ${detail}`);
    err.code = 'API_ERROR';
    throw err;
  }

  return {
    username: u.user_name,
    displayName: [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || u.user_name,
    avatar: u.user_avatar_hd || u.user_avatar || '',
    location: u.location || '',
    totalFriends: Number(u.stats?.total_friends || 0),
    rateLimitRemaining: Number(res.headers.get('x-ratelimit-remaining') ?? 100),
  };
}

/**
 * Fetches one page of the authenticated user's Untappd friends list.
 */
export async function fetchAuthenticatedUserFriendsPage(
  accessToken,
  { offset = 0, limit = 50 } = {},
  fetchImpl = fetch
) {
  const token = String(accessToken || '').trim();
  if (!token) {
    const err = new Error('Missing Untappd access token.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const safeLimit = Math.min(50, Math.max(1, Number(limit) || 50));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const endpoint = `https://api.untappd.com/v4/user/friends?access_token=${encodeURIComponent(token)}&limit=${safeLimit}&offset=${safeOffset}`;

  const res = await fetchImpl(endpoint, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  const payload = await res.json().catch(() => null);

  if (res.status === 401) {
    const err = new Error('Untappd session expired. Please sign in again.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  if (res.status === 429) {
    const err = new Error('Untappd API rate limit reached (100 calls/hr).');
    err.code = 'RATE_LIMITED';
    throw err;
  }
  if (!res.ok || !payload?.response) {
    const detail = payload?.meta?.error_detail || `HTTP ${res.status}`;
    const err = new Error(`Untappd API error: ${detail}`);
    err.code = 'API_ERROR';
    throw err;
  }

  const items = Array.isArray(payload.response.items) ? payload.response.items : [];
  const friends = items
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

  const rateLimitHeader = res.headers.get('x-ratelimit-remaining');
  const rateLimitRemaining = rateLimitHeader !== null ? Number(rateLimitHeader) : null;

  return {
    friends,
    count: friends.length,
    totalCount: Number(payload.response.total_count || 0),
    nextOffset: safeOffset + items.length,
    hasMore: items.length === safeLimit,
    rateLimitRemaining,
  };
}

/**
 * Fetches a user's full profile + latest check-in via OAuth access_token
 * (unlocks private friends and serves as fallback if web scraping is blocked).
 */
export async function fetchUntappdProfileWithToken(usernameInput, accessToken, fetchImpl = fetch) {
  const username = normalizeUsername(usernameInput);
  if (!username) {
    const err = new Error('Please provide a valid Untappd username.');
    err.code = 'INVALID_USERNAME';
    throw err;
  }
  const token = String(accessToken || '').trim();
  if (!token) {
    const err = new Error('Missing Untappd access token.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const endpoint = `https://api.untappd.com/v4/user/info/${encodeURIComponent(username)}?access_token=${encodeURIComponent(token)}`;
  const res = await fetchImpl(endpoint, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  const payload = await res.json().catch(() => null);
  const u = payload?.response?.user;

  if (res.status === 401) {
    const err = new Error('Untappd session expired. Please sign in again.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  if (res.status === 404) {
    const err = new Error(`No Untappd member found with username "${username}".`);
    err.code = 'NOT_FOUND';
    throw err;
  }
  if (res.status === 429) {
    const err = new Error('Untappd API rate limit reached (100 calls/hr).');
    err.code = 'RATE_LIMITED';
    throw err;
  }
  if (!res.ok || !u) {
    const detail = payload?.meta?.error_detail || `HTTP ${res.status}`;
    const err = new Error(`Untappd API error: ${detail}`);
    err.code = 'API_ERROR';
    throw err;
  }

  const rawItems = Array.isArray(u.checkins?.items) ? u.checkins.items.slice(0, 5) : [];
  const recentCheckins = rawItems
    .filter((item) => item?.beer?.beer_name)
    .map((rawCheckin) => ({
      id: String(rawCheckin.checkin_id || ''),
      url: rawCheckin.checkin_id
        ? `https://untappd.com/user/${encodeURIComponent(u.user_name)}/checkin/${rawCheckin.checkin_id}`
        : buildProfileUrl(u.user_name),
      beerName: rawCheckin.beer.beer_name || '',
      beerUrl: '',
      breweryName: rawCheckin.brewery?.brewery_name || '',
      venueName: rawCheckin.venue?.venue_name || '',
      beerLabel: rawCheckin.beer.beer_label || '',
      rating: rawCheckin.rating_score ? Number(rawCheckin.rating_score) : null,
      servingStyle: rawCheckin.serving_type || '',
      createdAt: rawCheckin.created_at || '',
      toastCount: Number(rawCheckin.toasts?.count || rawCheckin.toasts?.total_count || 0),
      toastedByMe: Boolean(rawCheckin.toasts?.auth_toast),
      summary: `${u.user_name} drank ${rawCheckin.beer.beer_name}`,
    }));
  const latestCheckin = recentCheckins[0] || null;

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
    latestCheckin,
    recentCheckins,
    discoveredFriends: [],
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Toggles a Cheers (Toast) on an Untappd check-in using the user's OAuth access_token.
 */
export async function toastUntappdCheckin(checkinId, accessToken, fetchImpl = fetch) {
  const id = String(checkinId || '').replace(/[^0-9]/g, '');
  if (!id) {
    const err = new Error('Missing or invalid checkin_id.');
    err.code = 'INVALID_CHECKIN_ID';
    throw err;
  }
  const token = String(accessToken || '').trim();
  if (!token) {
    const err = new Error('Sign in with Untappd to Cheers check-ins.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const endpoint = `https://api.untappd.com/v4/checkin/toast/${encodeURIComponent(id)}?access_token=${encodeURIComponent(token)}`;
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  const payload = await res.json().catch(() => null);

  if (res.status === 401) {
    const err = new Error('Untappd session expired. Please sign in again.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  if (res.status === 429) {
    const err = new Error('Untappd API rate limit reached (100 calls/hr).');
    err.code = 'RATE_LIMITED';
    throw err;
  }
  if (!res.ok || payload?.meta?.code !== 200) {
    const detail = payload?.meta?.error_detail || `HTTP ${res.status}`;
    const err = new Error(`Could not Cheers check-in: ${detail}`);
    err.code = 'API_ERROR';
    throw err;
  }

  const resp = payload.response || {};
  const toasted = resp.like_type ? resp.like_type === 'toast' : Boolean(resp.toasts?.auth_toast ?? true);
  const toastCount = Number(resp.toasts?.total_count ?? resp.toasts?.count ?? (toasted ? 1 : 0));

  return {
    ok: true,
    checkinId: id,
    toasted,
    toastCount,
  };
}

/**
 * Posts a comment on an Untappd check-in using the user's OAuth access_token.
 * Tries /v4/checkin/addcomment/{id} and falls back to /v4/checkin/add_comment/{id} on 404.
 */
export async function commentUntappdCheckin(checkinId, commentText, accessToken, fetchImpl = fetch) {
  const id = String(checkinId || '').replace(/[^0-9]/g, '');
  if (!id) {
    const err = new Error('Missing or invalid checkin_id.');
    err.code = 'INVALID_CHECKIN_ID';
    throw err;
  }
  const comment = String(commentText || '').trim();
  if (!comment) {
    const err = new Error('Please enter a comment.');
    err.code = 'INVALID_COMMENT';
    throw err;
  }
  if (comment.length > 140) {
    const err = new Error('Untappd comments must be 140 characters or fewer.');
    err.code = 'INVALID_COMMENT';
    throw err;
  }
  const token = String(accessToken || '').trim();
  if (!token) {
    const err = new Error('Sign in with Untappd to comment on check-ins.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }

  const paths = ['addcomment', 'add_comment'];
  let res = null;
  let payload = null;

  for (let i = 0; i < paths.length; i++) {
    const endpoint = `https://api.untappd.com/v4/checkin/${paths[i]}/${encodeURIComponent(id)}?access_token=${encodeURIComponent(token)}`;
    const body = new URLSearchParams({ comment });
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }

    // Retry alternate path only on 404
    if (res.status === 404 && i + 1 < paths.length) {
      continue;
    }
    break;
  }

  if (res.status === 401) {
    const err = new Error('Untappd session expired. Please sign in again.');
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  if (res.status === 429) {
    const err = new Error('Untappd API rate limit reached (100 calls/hr).');
    err.code = 'RATE_LIMITED';
    throw err;
  }
  if (!res.ok || payload?.meta?.code !== 200) {
    const detail = payload?.meta?.error_detail || `HTTP ${res.status}`;
    const err = new Error(`Could not post comment: ${detail}`);
    err.code = 'API_ERROR';
    throw err;
  }

  const resp = payload.response || {};
  return {
    ok: true,
    checkinId: id,
    comment,
    commentCount: Number(resp.comments?.total_count ?? resp.comments?.count ?? 0),
  };
}

/**
 * Generates candidate Untappd usernames from a free-text query or profile URL.
 * E.g. "Greg Avola" -> ["gregavola", "greg_avola", "greg.avola", "greg-avola", "gavola"]
 */
export function generateUsernameCandidates(input) {
  if (!input || typeof input !== 'string') return [];
  const raw = input.trim();
  if (!raw) return [];

  // Direct profile URL -> only check that exact username
  const directUrlMatch = raw.match(/(?:https?:\/\/)?(?:www\.)?untappd\.com\/user\/([A-Za-z0-9._-]+)/i);
  if (directUrlMatch) {
    return [directUrlMatch[1]];
  }

  const cleaned = raw.replace(/^@+/, '').trim();
  const seen = new Set();
  const out = [];
  const push = (candidate) => {
    const norm = normalizeUsername(candidate);
    if (!norm) return;
    const key = norm.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
  };

  // Exact single-token query
  if (!/\s/.test(cleaned)) {
    push(cleaned);
    // If underscore/dot/hyphen separated, also try joined version
    if (/[._-]/.test(cleaned)) {
      push(cleaned.replace(/[._-]+/g, ''));
    }
    return out.slice(0, 6);
  }

  // Multi-word name -> realistic Untappd handle variants
  const words = cleaned
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);

  if (words.length >= 2) {
    const first = words[0];
    const last = words[words.length - 1];
    push(words.join(''));
    push(words.join('_'));
    push(words.join('.'));
    push(words.join('-'));
    if (first.length > 0 && last.length > 1) {
      push(`${first[0]}${last}`);
      push(`${first}_${last[0]}`);
    }
  } else if (words.length === 1) {
    push(words[0]);
  }

  return out.slice(0, 6);
}

/**
 * Multi-result web-URL search:
 * 1. Probes smart username variants in parallel on https://untappd.com/user/<candidate>.
 * 2. Substring-matches any buddies discovered on the probed profiles' public check-ins.
 */
export async function searchUntappdProfilesByWeb(query, { apiCreds = null, fetchImpl = fetch } = {}) {
  const trimmed = String(query || '').trim();
  if (!trimmed) {
    const err = new Error('Enter a name, username, or Untappd profile URL to search.');
    err.code = 'INVALID_USERNAME';
    throw err;
  }

  const candidates = generateUsernameCandidates(trimmed);
  const needle = trimmed.replace(/^@+/, '').toLowerCase();

  const settled = await Promise.allSettled(
    candidates.map(async (candidate) => {
      try {
        return await fetchUntappdProfileByWeb(candidate, fetchImpl);
      } catch (webErr) {
        if (
          apiCreds?.clientId &&
          apiCreds?.clientSecret &&
          webErr.code !== 'NOT_FOUND' &&
          webErr.code !== 'INVALID_USERNAME'
        ) {
          return fetchUntappdProfileViaApi(candidate, apiCreds, fetchImpl);
        }
        throw webErr;
      }
    })
  );

  const results = [];
  const seen = new Set();

  for (let i = 0; i < settled.length; i++) {
    const item = settled[i];
    if (item.status !== 'fulfilled' || !item.value) continue;
    const profile = item.value;
    const key = profile.username.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const isExact =
      key === needle ||
      key === needle.replace(/\s+/g, '') ||
      (profile.displayName || '').toLowerCase() === needle;

    results.push({
      ...profile,
      matchType: isExact ? 'exact' : 'variant',
      matchSource: 'Live Untappd profile',
    });

    // Also include substring-matching buddies spotted on this matched profile's public check-ins
    for (const buddy of profile.discoveredFriends || []) {
      const bKey = buddy.username.toLowerCase();
      if (seen.has(bKey)) continue;
      const hay = `${buddy.username} ${buddy.displayName || ''}`.toLowerCase();
      if (needle.length >= 2 && hay.includes(needle)) {
        seen.add(bKey);
        results.push({
          username: buddy.username,
          displayName: buddy.displayName || buddy.username,
          profileUrl: buildProfileUrl(buddy.username),
          location: '',
          avatar: buddy.avatar || '',
          flair: '',
          coverPhoto: '',
          isPrivate: false,
          stats: null,
          latestCheckin: null,
          discoveredFriends: [],
          matchType: 'circle',
          matchSource: `Spotted on @${profile.username}'s check-ins`,
        });
      }
    }
  }

  return {
    query: trimmed,
    candidatesChecked: candidates,
    results,
  };
}
