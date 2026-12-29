import { fetchAuthenticatedUserFriendsPage } from '../src/untappdClient.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const token = String(req.headers?.['x-untappd-token'] || req.body?.access_token || '').trim();
  const offset = Number(req.body?.offset || 0);
  const limit = Number(req.body?.limit || 50);

  try {
    const page = await fetchAuthenticatedUserFriendsPage(token, { offset, limit });
    return res.status(200).json(page);
  } catch (err) {
    const status =
      err?.code === 'UNAUTHORIZED' ? 401 : err?.code === 'RATE_LIMITED' ? 429 : 502;
    return res.status(status).json({
      error: err?.message || 'Failed to load Untappd friends list.',
      code: err?.code || 'API_ERROR',
    });
  }
}
