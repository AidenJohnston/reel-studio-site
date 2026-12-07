// Serves the static site (see wrangler.jsonc). www and plain http redirect to https://getreelstudio.com, and every
// response gets the security headers GitHub Pages never sent.
const APEX = 'getreelstudio.com'
const SUPPORT_URL = 'https://outshoot.studio/support'
const SUPPORT_PATHS = new Set(['/support', '/support/', '/support.html'])

const SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "frame-ancestors 'none'",
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.hostname === `www.${APEX}` || (url.hostname === APEX && url.protocol === 'http:')) {
      url.hostname = APEX
      url.protocol = 'https:'
      return Response.redirect(url.toString(), 301)
    }
    if (SUPPORT_PATHS.has(url.pathname)) return Response.redirect(SUPPORT_URL, 301)
    const res = await env.ASSETS.fetch(request)
    const out = new Response(res.body, res)
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v)
    return out
  },
}
