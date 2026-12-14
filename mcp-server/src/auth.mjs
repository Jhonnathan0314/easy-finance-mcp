import { createRemoteJWKSet, jwtVerify } from 'jose';

function bearer(request) {
  const value = request.headers.authorization || '';
  return value.startsWith('Bearer ') ? value.slice(7).trim() : null;
}

export class OAuthResourceServer {
  constructor(config, { verifier = jwtVerify, jwksFactory = createRemoteJWKSet } = {}) {
    this.config = config;
    this.verifier = verifier;
    this.jwks = jwksFactory(new URL(config.jwksUri));
  }

  challenge() {
    return `Bearer realm="easy-finance-mcp", resource_metadata="${this.config.publicUrl}/.well-known/oauth-protected-resource"`;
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
      const response = await fetch(this.config.introspectionEndpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${basic}` }, body });
      if (!response.ok || !(await response.json()).active) throw new AuthError(401, 'REVOKED_TOKEN', 'The access token is revoked or inactive.');
    }
    return { subject, scopes: [...scopes], issuer: payload.iss, claims: {
      participantId: payload.participant_id ?? payload.participantId ?? payload.ef_participant_id ?? null,
      userId: payload.ef_user_id ?? payload.user_id ?? null
    } };
  }
}

export class AuthError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
