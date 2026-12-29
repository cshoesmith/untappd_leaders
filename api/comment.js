import { commentUntappdCheckin } from '../src/untappdClient.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const token = String(req.headers?.['x-untappd-token'] || req.body?.access_token || '').trim();
  const checkinId = req.body?.checkin_id || req.body?.checkinId || '';
  const comment = req.body?.comment || '';

  try {
    const result = await commentUntappdCheckin(checkinId, comment, token);
    return res.status(200).json(result);
  } catch (err) {
    const status =
      err?.code === 'INVALID_CHECKIN_ID' || err?.code === 'INVALID_COMMENT'
        ? 400
        : err?.code === 'UNAUTHORIZED'
          ? 401
          : err?.code === 'RATE_LIMITED'
            ? 429
            : 502;
    return res.status(status).json({
      error: err?.message || 'Failed to post comment.',
      code: err?.code || 'COMMENT_ERROR',
    });
  }
}
