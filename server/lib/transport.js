const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function configuredOrigins(value = process.env.CODE_ATLAS_ALLOWED_ORIGINS) {
  return new Set(String(value || '').split(',').map((item) => item.trim()).filter(Boolean));
}

export function isTrustedOrigin(origin, { allowedOrigins } = {}) {
  // Native clients and command-line tools do not send Origin. They are allowed;
  // browser requests must identify either a loopback origin or an exact opt-in.
  if (!origin) return true;
  if (configuredOrigins(allowedOrigins).has(origin)) return true;
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && LOOPBACK_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

export function isTrustedRequestContext({ origin, fetchSite } = {}, options = {}) {
  if (!isTrustedOrigin(origin, options)) return false;
  // Command-line/native clients have neither header. Browsers attach
  // Sec-Fetch-Site; without an Origin, only a direct/user navigation or a true
  // same-origin request may reach an expensive local API. This blocks cross-site
  // <img>, navigation, and no-cors requests from spending GitHub credentials.
  if (!origin && fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  return true;
}

export function requireTrustedOrigin({ message = '不允许来自该页面来源的 API 请求' } = {}) {
  return (request, response, next) => {
    if (!isTrustedRequestContext({
      origin: request.get('Origin'),
      fetchSite: request.get('Sec-Fetch-Site'),
    })) {
      return response.status(403).json({ error: message });
    }
    return next();
  };
}

export const trustedCorsOptions = Object.freeze({
  origin(origin, callback) {
    callback(null, origin && isTrustedOrigin(origin) ? origin : false);
  },
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
});
