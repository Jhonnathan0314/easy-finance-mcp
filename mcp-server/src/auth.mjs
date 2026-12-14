import { createRemoteJWKSet, jwtVerify } from 'jose';

function bearer(request) {
  const value = request.headers.authorization || '';
  return value.startsWith('Bearer ') ? value.slice(7).trim() : null;
}

export class OAuthResourceServer {
  constructor(config, { verifier = jwtVerify, jwksFactory = createRemoteJWKSet, fetchImpl = fetch } = {}) {
    this.config = config;
    this.verifier = verifier;
    this.fetch = fetchImpl;
    this.jwks = jwksFactory(new URL(config.jwksUri));
  }

  challenge({ error, errorDescription } = {}) {
    const parts = [`resource_metadata="${this.config.publicUrl}/.well-known/oauth-protected-resource"`];
    if (error) parts.push(`error="${escapeHeaderValue(error)}"`);
    if (errorDescription) parts.push(`error_description="${escapeHeaderValue(errorDescription)}"`);
    return `Bearer ${parts.join(', ')}`;
  }

  async authenticate(request, requiredScopes = this.config.requiredScopes) {
    const token = bearer(request);
    if (!token) throw new AuthError(401, 'UNAUTHENTICATED', 'A bearer token is required.');
    let payload;
    try {
      ({ payload } = await this.verifier(token, this.jwks, {
        issuer: this.config.issuer,
        audience: this.config.audience,
        algorithms: ['RS256', 'ES256']
      }));
    } catch {
      throw new AuthError(401, 'INVALID_TOKEN', 'The access token is invalid or expired.');
    }
    const scopes = new Set(typeof payload.scope === 'string' ? payload.scope.split(' ').filter(Boolean) : Array.isArray(payload.scp) ? payload.scp : []);
    if (requiredScopes.some((scope) => !scopes.has(scope))) {
      throw new AuthError(403, 'INSUFFICIENT_SCOPE', 'The token lacks the required MCP scope.');
    }
    const subject = typeof payload.sub === 'string' && payload.sub ? payload.sub : null;
    if (!subject) throw new AuthError(401, 'INVALID_TOKEN', 'The access token has no subject.');
    if (this.config.introspectionEndpoint) {
      if (!this.config.introspectionClientId || !this.config.introspectionClientSecret) throw new AuthError(503, 'INTROSPECTION_NOT_CONFIGURED', 'Token introspection is not configured.');
      const basic = Buffer.from(`${this.config.introspectionClientId}:${this.config.introspectionClientSecret}`).toString('base64');
      const body = new URLSearchParams({ token });
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), this.config.oauthTimeoutMs || 3000);
      try {
        const response = await this.fetch(this.config.introspectionEndpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${basic}` }, body, signal: controller.signal });
        const introspection = await readJsonLimited(response, 64_000);
        if (!response.ok || !introspection.active) throw new AuthError(401, 'REVOKED_TOKEN', 'The access token is revoked or inactive.');
      } catch (error) {
        if (error instanceof AuthError) throw error;
        throw new AuthError(503, error?.name === 'AbortError' ? 'OAUTH_TIMEOUT' : 'OAUTH_UNAVAILABLE', 'The authorization server is unavailable.');
      } finally { clearTimeout(timeout); }
    }
    return { subject, scopes: [...scopes], issuer: payload.iss, claims: {
      participantId: payload.participant_id ?? payload.participantId ?? payload.ef_participant_id ?? null,
      userId: payload.ef_user_id ?? payload.user_id ?? null
    } };
  }
}

async function readJsonLimited(response, maxBytes) {
  let total = 0; const chunks = [];
  for await (const chunk of response.body || []) {
    total += chunk.length;
    if (total > maxBytes) throw new AuthError(503, 'OAUTH_RESPONSE_TOO_LARGE', 'The authorization response is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new AuthError(503, 'OAUTH_INVALID_RESPONSE', 'The authorization response is invalid.'); }
}

export class AuthError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

function escapeHeaderValue(value) {
  return String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replace(/[\r\n]/g, ' ');
}
