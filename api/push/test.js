import { keylessAccessToken } from './_lib/googleToken.js';
import { sendTestAlert } from './_lib/testAlert.js';

// POST /api/push/test: sends one test alert to the signed-in member's own phone. See _lib/testAlert.js.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  // The store app calls this from its own origin with a sign-in header, so the browser asks permission first.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ sent: false, result: 'bad_request' }); return; }
  const env = process.env;
  try {
    const oidc = req.headers['x-vercel-oidc-token'] || env.VERCEL_OIDC_TOKEN;
    const accessToken = () => keylessAccessToken(oidc, env, { fetch });
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
    const { status, body: out } = await sendTestAlert({ authorization: req.headers.authorization, body }, { env, fetch, accessToken });
    res.status(status).json(out);
  } catch {
    res.status(500).json({ sent: false, result: 'send_failed' });
  }
}
