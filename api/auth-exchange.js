import { exchangeProxyTokenCode, fetchAuthenticatedUserInfo } from '../src/untappdClient.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const tokenCode = String(req.body?.token_code || '').trim();
  const provider = req.body?.provider === 'wardy' ? 'wardy' : 'shoeys';

  try {
    const { accessToken, provider: usedProvider } = await exchangeProxyTokenCode(tokenCode, provider);
    const user = await fetchAuthenticatedUserInfo(accessToken);
    return res.status(200).json({
      access_token: accessToken,
      provider: usedProvider,
      user,
    });
  } catch (err) {
    const status =
      err?.code === 'INVALID_TOKEN_CODE'
        ? 400
        : err?.code === 'UNAUTHORIZED'
          ? 401
          : err?.code === 'RATE_LIMITED'
            ? 429
            : 502;
    return res.status(status).json({
      error: err?.message || 'Failed to complete Untappd sign-in.',
      code: err?.code || 'AUTH_ERROR',
    });
  }
}
