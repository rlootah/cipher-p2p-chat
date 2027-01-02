/*
 * Passes encrypted alerts on to Apple's push service.
 *
 * The browser that writes a message encrypts the alert for the receiving
 * iPhone (RFC 8291) and already knows its push address from the room. This
 * only signs the request (VAPID, RFC 8292) and forwards it, because browsers
 * may not call the push service directly. Nothing is stored or readable here.
 */
const crypto = require('crypto');

const MAX_LIST = 32;          // one alert per person in a full room
const MAX_BODY = 4096;        // Apple's payload limit
const MAX_TTL = 3 * 24 * 3600;
const SUBJECT = process.env.PUSH_SUBJECT || 'https://cipher-p2p-chat-production.up.railway.app';

const b64u = (x) => Buffer.from(x).toString('base64url');

function loadKey(raw) {
  if (!raw) return null;
  try {
    const d = Buffer.from(raw.trim(), 'base64url');
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(d);
    const pub = ecdh.getPublicKey();
    return {
      publicKey: b64u(pub),
      signKey: crypto.createPrivateKey({
        format: 'jwk',
        key: { kty: 'EC', crv: 'P-256', d: b64u(d), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33)) },
      }),
    };
  } catch (e) {
    console.error('VAPID_PRIVATE_KEY is not usable, alerts are off:', e.message);
    return null;
  }
}
const key = loadKey(process.env.VAPID_PRIVATE_KEY);

// Only Apple's push service. Without this, a client could make the server
// send requests anywhere.
function pushUrl(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return null;
  let u;
  try { u = new URL(endpoint); } catch { return null; }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  return /^([a-z0-9-]+\.)+push\.apple\.com$/.test(u.hostname) ? u : null;
}

const tokens = new Map(); // origin -> { jwt, until }
function authorization(origin) {
  let t = tokens.get(origin);
  if (!t || t.until < Date.now()) {
    const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
    const head = `${b64u('{"typ":"JWT","alg":"ES256"}')}.${b64u(JSON.stringify({ aud: origin, exp, sub: SUBJECT }))}`;
    const sig = crypto.sign('sha256', Buffer.from(head), { key: key.signKey, dsaEncoding: 'ieee-p1363' });
    t = { jwt: `${head}.${b64u(sig)}`, until: Date.now() + 6 * 3600 * 1000 };
    tokens.set(origin, t);
  }
  return `vapid t=${t.jwt}, k=${key.publicKey}`;
}

// Resolves to the addresses that no longer exist.
async function sendAlerts(list, ttl, fetchFn = fetch) {
  if (!key || !Array.isArray(list)) return [];
  const seconds = Math.min(MAX_TTL, Math.max(30, Number(ttl) || 0));
  const gone = await Promise.all(list.slice(0, MAX_LIST).map(async (item) => {
    const url = pushUrl(item?.endpoint);
    if (!url || typeof item.body !== 'string' || item.body.length > MAX_BODY * 2) return null;
    const body = Buffer.from(item.body, 'base64');
    if (!body.length || body.length > MAX_BODY) return null;
    try {
      const res = await fetchFn(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: authorization(url.origin),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: String(seconds),
          Urgency: 'high',
        },
        body,
      });
      if (res.ok) return null;
      console.warn('push refused:', res.status, (await res.text()).slice(0, 200));
      return res.status === 404 || res.status === 410 ? item.endpoint : null;
    } catch (e) {
      console.warn('push failed:', e.message);
      return null;
    }
  }));
  return gone.filter(Boolean);
}

module.exports = { publicKey: key?.publicKey || null, sendAlerts };
