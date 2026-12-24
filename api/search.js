import { searchUntappdProfilesByWeb } from '../src/untappdClient.js';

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

  try {
    const payload = await searchUntappdProfilesByWeb(query, { apiCreds: envCreds });
    return res.status(200).json(payload);
  } catch (err) {
    const status = err?.code === 'INVALID_USERNAME' ? 400 : 502;
    return res.status(status).json({
      error: err?.message || 'Search failed.',
      code: err?.code || 'SEARCH_ERROR',
    });
  }
}
