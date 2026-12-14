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
    missing
  };
  return config;
}

export function assertProductionConfig(config, env = process.env) {
  if ((env.NODE_ENV || 'development') === 'production' && config.missing.length) {
    throw new Error(`Missing production MCP configuration: ${config.missing.join(', ')}`);
  }
  if (config.delegationPrivateJwk?.kty === 'oct') {
    throw new Error('MCP delegation must use an asymmetric private key, not a shared secret.');
  }
  const configuredAlgorithms = config.delegationAlgorithms || ['RS256'];
  const allowed = new Set(['RS256', 'ES256']);
  if (!configuredAlgorithms.length || configuredAlgorithms.some((algorithm) => !allowed.has(algorithm))) throw new Error('MCP delegation algorithms must be a non-empty subset of RS256/ES256.');
  if (config.delegationPrivateJwk?.alg && !configuredAlgorithms.includes(config.delegationPrivateJwk.alg)) throw new Error('MCP delegation private key algorithm is not allowlisted.');
  if ((env.NODE_ENV || 'development') === 'production' && !config.delegationPublicJwk) throw new Error('MCP delegation public JWK is required in production.');
  if ((env.NODE_ENV || 'development') === 'production' && !config.backendMtlsRequired) throw new Error('Backend mTLS is mandatory in production.');
  if ((env.NODE_ENV || 'development') === 'production' && !config.backendMtlsConfigured) throw new Error('Backend mTLS certificate, key and CA are required in production.');
}
