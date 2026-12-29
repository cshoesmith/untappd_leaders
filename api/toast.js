import { toastUntappdCheckin } from '../src/untappdClient.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const token = String(req.headers?.['x-untappd-token'] || req.body?.access_token || '').trim();
  const checkinId = req.body?.checkin_id || req.body?.checkinId || '';

  try {
    const result = await toastUntappdCheckin(checkinId, token);
    return res.status(200).json(result);
  } catch (err) {
    const status =
      err?.code === 'INVALID_CHECKIN_ID'
        ? 400
        : err?.code === 'UNAUTHORIZED'
          ? 401
          : err?.code === 'RATE_LIMITED'
            ? 429
            : 502;
    return res.status(status).json({
      error: err?.message || 'Failed to Cheers check-in.',
      code: err?.code || 'TOAST_ERROR',
    });
  }
}
