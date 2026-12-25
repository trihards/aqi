// Private links and the cookie they turn into.
//
// A link is https://<host>/#k=<key>. Browsers never send the part after # to a server, so the key is not in
// request addresses, Referer headers or link previews. The unlock page posts it once, in a request body, and
// gets a cookie back. The Worker holds only a SHA-256 of each key, as the secrets LINK_1 and LINK_2.
//
// The cookie is an HMAC keyed by that same secret and is checked on every request, so changing or deleting a
// secret ends every session that came from its link, at once, and leaves the other link alone.
const SLOTS = ['LINK_1', 'LINK_2'];
const COOKIE = '__Host-aqi', YEAR = 400 * 86400;   // 400 days is the longest browsers allow; renewed on every visit
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const HASH = /^[0-9a-f]{64}$/;
const secretFor = (env, slot) => { const v = (env[slot] || '').trim().toLowerCase(); return HASH.test(v) ? v : null; };

function same(a, b) {
  const x = enc.encode(a), y = enc.encode(b);
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}
async function mac(secret) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode('aqi-session-1')));
}

export async function slotForKey(env, key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) return null;   // 32 random bytes, base64url
  const h = hex(await crypto.subtle.digest('SHA-256', enc.encode(key)));
  let hit = null;
  for (const s of SLOTS) { const v = secretFor(env, s); if (v && same(v, h)) hit = s; }
  return hit;
}
export async function cookieFor(env, slot) {
  return `${COOKIE}=${slot}.${await mac(secretFor(env, slot))}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`;
}
export async function slotForRequest(env, req) {
  const m = (req.headers.get('cookie') || '').match(/(?:^|;\s*)__Host-aqi=(LINK_[12])\.([0-9a-f]{64})(?:;|$)/);
  const secret = m && secretFor(env, m[1]);
  return secret && same(m[2], await mac(secret)) ? m[1] : null;
}
