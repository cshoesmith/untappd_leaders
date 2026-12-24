import { fetchUntappdProfileByWeb, fetchUntappdProfileViaApi } from '../src/untappdClient.js';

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

  const envCreds =
    process.env.UNTAPPD_CLIENT_ID && process.env.UNTAPPD_CLIENT_SECRET
      ? {
          clientId: process.env.UNTAPPD_CLIENT_ID,
          clientSecret: process.env.UNTAPPD_CLIENT_SECRET,
        }
      : null;

  const apiCreds = req.body?.apiCreds || envCreds;

  try {
    let profile;
    try {
      profile = await fetchUntappdProfileByWeb(query);
    } catch (webErr) {
      if (
        apiCreds?.clientId &&
        apiCreds?.clientSecret &&
        webErr.code !== 'NOT_FOUND' &&
        webErr.code !== 'INVALID_USERNAME'
      ) {
        profile = await fetchUntappdProfileViaApi(query, apiCreds);
      } else {
        throw webErr;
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
