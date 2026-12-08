// Pages that only exist for a moment — sign-in hand-offs and OAuth callbacks. They render
// blank (or close themselves), so restoring one at startup gave a white Browser. Never
// remember them as the page to reopen (main's last URL, a project's lastUrl).
const TRANSIENT_HOSTS = /(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|auth0\.com|okta\.com)$/i;
const TRANSIENT_PATH = /(\/oauth2?\b|\/auth\/callback|\/callback\b|\/sso\b|\/saml\b|\/login\/oauth|verifyNoPopupBlocker|popupredirect|\/signin-oidc)/i;
const HANDOFF_QUERY = /[?&](redirect_?uri|redirectUri|id_token|access_token|SAMLResponse)=/i;

function isTransientUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch (_) { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  if (TRANSIENT_HOSTS.test(u.hostname)) return true;
  if (TRANSIENT_PATH.test(u.pathname)) return true;
  // A redirect URI or token is a hand-off page; a code + state pair is an OAuth return.
  const q = u.searchParams;
  return HANDOFF_QUERY.test(u.search) || (q.has('code') && q.has('state'));
}

module.exports = { isTransientUrl };
