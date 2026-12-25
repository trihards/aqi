// The only page a visitor without access can see. It says nothing about what is behind it.
const script = `
const $ = id => document.getElementById(id), say = (t, form) => { $('msg').textContent = t; $('f').hidden = !form; };
const keyIn = s => (s.match(/#k=([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/) || [])[1];
async function open(key) {
  say('Opening…');
  try {
    const r = await fetch('/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) });
    if (r.status === 401) return say('This link no longer works. Ask for a new one.', true);
    if (!r.ok) throw 0;
    if (!(await fetch('/session')).ok) return say('This browser is blocking cookies for this site. Allow them, then open your link again.');
    location.reload();
  } catch { say('Couldn’t connect. Check your connection, then open your link again.', true); }
}
function start() { const k = keyIn(location.hash); k ? open(k) : say('Open your private link to continue.', true); }
$('f').addEventListener('submit', e => {
  e.preventDefault();
  const k = keyIn($('link').value);
  if (!k) return say('That isn’t a complete private link.', true);
  history.replaceState(null, '', '/#k=' + k); open(k);
});
addEventListener('hashchange', start); start();
`;
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Private</title><meta name="apple-mobile-web-app-capable" content="yes"><link rel="apple-touch-icon" href="/icon-180.png">
<style>:root{color-scheme:light dark}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:light-dark(#eeefe9,#14201d);color:light-dark(#1b322f,#e8ece3);font:17px/1.45 Georgia,serif}
main{max-width:22rem;padding:24px;text-align:center}form{display:grid;gap:10px;margin-top:22px;font:15px Arial,sans-serif;text-align:left}
input,button{font:16px Arial,sans-serif;min-height:46px;border-radius:8px;padding:0 12px;border:1px solid #7c9187;background:transparent;color:inherit}button{background:#244b42;color:#fff;border:0}</style></head>
<body><main><p id="msg" role="status">Opening…</p><form id="f" hidden autocomplete="off"><label for="link">Or paste the link here</label>
<input id="link" type="text" autocapitalize="off" autocorrect="off" spellcheck="false"><button>Open</button></form>
<noscript>JavaScript is needed to open your private link.</noscript></main><script>${script}</script></body></html>`;

let policy;
export async function unlockPage(status = 403) {
  if (!policy) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script));
    policy = `default-src 'none'; script-src 'sha256-${btoa(String.fromCharCode(...new Uint8Array(d)))}'; style-src 'unsafe-inline'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
  }
  return new Response(html, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': policy } });
}
