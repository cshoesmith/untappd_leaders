import { fetchUntappdFriendsViaApi } from '../src/untappdClient.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const body = req.body || {};
    const candidates = await fetchUntappdFriendsViaApi(body.username, {
      clientId: body.clientId || process.env.UNTAPPD_CLIENT_ID,
      clientSecret: body.clientSecret || process.env.UNTAPPD_CLIENT_SECRET,
    });
    return res.status(200).json({ candidates });
  } catch (err) {
    const status = err?.code === 'INVALID_USERNAME' || err?.code === 'MISSING_CREDENTIALS' ? 400 : 502;
    return res.status(status).json({
      error: err?.message || 'Failed to fetch friends from Untappd API.',
      code: err?.code || 'API_ERROR',
    });
  }
}
