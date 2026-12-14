export function loadConfig(env = process.env) {
  const required = ['MCP_OAUTH_ISSUER', 'MCP_OAUTH_AUTHORIZATION_ENDPOINT', 'MCP_OAUTH_TOKEN_ENDPOINT', 'MCP_OAUTH_JWKS_URI', 'MCP_OAUTH_AUDIENCE', 'MCP_BACKEND_URL', 'MCP_DELEGATION_PRIVATE_JWK_JSON', 'MCP_DELEGATION_PUBLIC_JWK_JSON'];
  const missing = required.filter((name) => !env[name]);
  const config = {
    port: Number(env.PORT || 8787),
    publicUrl: env.MCP_PUBLIC_URL || 'http://localhost:8787',
    issuer: env.MCP_OAUTH_ISSUER,
    authorizationEndpoint: env.MCP_OAUTH_AUTHORIZATION_ENDPOINT,
    tokenEndpoint: env.MCP_OAUTH_TOKEN_ENDPOINT,
    revocationEndpoint: env.MCP_OAUTH_REVOCATION_ENDPOINT || null,
    introspectionEndpoint: env.MCP_OAUTH_INTROSPECTION_ENDPOINT || null,
    introspectionClientId: env.MCP_OAUTH_INTROSPECTION_CLIENT_ID || null,
    introspectionClientSecret: env.MCP_OAUTH_INTROSPECTION_CLIENT_SECRET || null,
    jwksUri: env.MCP_OAUTH_JWKS_URI,
    audience: env.MCP_OAUTH_AUDIENCE,
    requiredScopes: (env.MCP_OAUTH_REQUIRED_SCOPES || 'finance:read').split(/[ ,]+/).filter(Boolean),
    backendUrl: env.MCP_BACKEND_URL,
    delegationAudience: env.MCP_BACKEND_DELEGATION_AUDIENCE || 'easy-finance-backend',
    delegationPrivateJwk: env.MCP_DELEGATION_PRIVATE_JWK_JSON ? JSON.parse(env.MCP_DELEGATION_PRIVATE_JWK_JSON) : null,
    delegationPublicJwk: env.MCP_DELEGATION_PUBLIC_JWK_JSON ? JSON.parse(env.MCP_DELEGATION_PUBLIC_JWK_JSON) : null,
    delegationKeyId: env.MCP_DELEGATION_KEY_ID || undefined,
    delegationAlgorithms: (env.MCP_DELEGATION_ALLOWED_ALGORITHMS || 'RS256').split(/[ ,]+/).filter(Boolean),
    rateLimitPerMinute: Math.max(1, Number(env.MCP_RATE_LIMIT_PER_MINUTE || 60)),
    allowedOrigins: (env.MCP_ALLOWED_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean),
    backendMtlsRequired: String(env.MCP_BACKEND_MTLS_REQUIRED || 'true') === 'true',
    backendMtlsConfigured: Boolean(env.MCP_BACKEND_MTLS_CERT_FILE && env.MCP_BACKEND_MTLS_KEY_FILE && env.MCP_BACKEND_MTLS_CA_FILE),
    backendMtlsCertFile: env.MCP_BACKEND_MTLS_CERT_FILE || null,
    backendMtlsKeyFile: env.MCP_BACKEND_MTLS_KEY_FILE || null,
    backendMtlsCaFile: env.MCP_BACKEND_MTLS_CA_FILE || null,
    backendTimeoutMs: Math.min(30_000, Math.max(500, Number(env.MCP_BACKEND_TIMEOUT_MS || 5000))),
    oauthTimeoutMs: Math.min(10_000, Math.max(500, Number(env.MCP_OAUTH_TIMEOUT_MS || 3000))),
    maxBackendResponseBytes: Math.min(16_000_000, Math.max(1024, Number(env.MCP_MAX_BACKEND_RESPONSE_BYTES || 8_000_000))),
    maxRequestBytes: Math.min(2_000_000, Math.max(1024, Number(env.MCP_MAX_REQUEST_BYTES || 1_000_000))),
    missing
  };
  return config;
}

export function assertProductionConfig(config, env = process.env) {
  const production = (env.NODE_ENV || 'development') === 'production';
  if (production && config.missing.length) {
    throw new Error(`Missing production MCP configuration: ${config.missing.join(', ')}`);
  }
  if (config.delegationPrivateJwk?.kty === 'oct') {
    throw new Error('MCP delegation must use an asymmetric private key, not a shared secret.');
  }
  const configuredAlgorithms = config.delegationAlgorithms || ['RS256'];
  const allowed = new Set(['RS256', 'ES256']);
  if (!configuredAlgorithms.length || configuredAlgorithms.some((algorithm) => !allowed.has(algorithm))) throw new Error('MCP delegation algorithms must be a non-empty subset of RS256/ES256.');
  if (config.delegationPrivateJwk?.alg && !configuredAlgorithms.includes(config.delegationPrivateJwk.alg)) throw new Error('MCP delegation private key algorithm is not allowlisted.');
  if (production && !config.delegationPublicJwk) throw new Error('MCP delegation public JWK is required in production.');
  if (production && hasPrivateJwkMaterial(config.delegationPublicJwk)) throw new Error('MCP delegation public JWK must not contain private key material.');
  if (production && !config.backendMtlsRequired) throw new Error('Backend mTLS is mandatory in production.');
  if (production && !config.backendMtlsConfigured) throw new Error('Backend mTLS certificate, key and CA are required in production.');
  if (production && !config.introspectionEndpoint) throw new Error('OAuth introspection is mandatory in production.');
  if (production && (!config.introspectionClientId || !config.introspectionClientSecret)) throw new Error('OAuth introspection credentials are mandatory in production.');
  if (production && !config.allowedOrigins?.length) throw new Error('MCP_ALLOWED_ORIGINS must be configured in production.');
  if (production) {
    for (const name of ['publicUrl', 'issuer', 'authorizationEndpoint', 'tokenEndpoint', 'jwksUri', 'backendUrl', 'introspectionEndpoint']) {
      const value = config[name];
      if (!value || new URL(value).protocol !== 'https:') throw new Error(`${name} must use HTTPS in production.`);
    }
  }
}

export function hasPrivateJwkMaterial(jwk) {
  return Boolean(jwk && ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'].some((field) => Object.prototype.hasOwnProperty.call(jwk, field)));
}
