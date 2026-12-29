import {
  fetchUntappdProfileByWeb,
  fetchUntappdProfileViaApi,
  fetchUntappdProfileWithToken,
} from '../src/untappdClient.js';

function statusForError(err) {
  switch (err?.code) {
    case 'INVALID_USERNAME':
    case 'MISSING_CREDENTIALS':
      return 400;
    case 'UNAUTHORIZED':
      return 401;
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

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const query =
    req.method === 'POST'
      ? String(req.body?.query || req.body?.q || '')
      : String(req.query?.q || '');

  const userToken = String(req.headers?.['x-untappd-token'] || '').trim();
  const preferApi =
    String(req.query?.mode || req.body?.mode || '').toLowerCase() === 'api' && Boolean(userToken);

  const apiCreds =
    process.env.UNTAPPD_CLIENT_ID && process.env.UNTAPPD_CLIENT_SECRET
      ? {
          clientId: process.env.UNTAPPD_CLIENT_ID,
          clientSecret: process.env.UNTAPPD_CLIENT_SECRET,
        }
      : null;

  try {
    let profile;
    if (preferApi) {
      try {
        profile = await fetchUntappdProfileWithToken(query, userToken);
      } catch (apiErr) {
        if (apiErr.code === 'RATE_LIMITED' || apiErr.code === 'API_ERROR') {
          profile = await fetchUntappdProfileByWeb(query);
        } else {
          throw apiErr;
        }
      }
    } else {
      try {
        profile = await fetchUntappdProfileByWeb(query);
        // If web profile is private and the user signed in with Untappd, enrich via OAuth token
        if (profile.isPrivate && userToken) {
          try {
            profile = await fetchUntappdProfileWithToken(profile.username, userToken);
          } catch {
            // Keep private web stub if token call fails (e.g. not friends or rate-limited)
          }
        }
      } catch (webErr) {
        if (webErr.code !== 'NOT_FOUND' && webErr.code !== 'INVALID_USERNAME') {
          if (userToken) {
            profile = await fetchUntappdProfileWithToken(query, userToken);
          } else if (apiCreds?.clientId && apiCreds?.clientSecret) {
            profile = await fetchUntappdProfileViaApi(query, apiCreds);
          } else {
            throw webErr;
          }
        } else {
          throw webErr;
        }
      }
    }

    return res.status(200).json({ profile });
  } catch (err) {
    return res.status(statusForError(err)).json({
      error: err?.message || 'Failed to fetch Untappd profile.',
      code: err?.code || 'ERROR',
    });
  }
}
