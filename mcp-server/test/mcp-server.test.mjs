import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/server.mjs';
import { OAuthResourceServer, AuthError } from '../src/auth.mjs';
import { createAuditSink } from '../src/audit.mjs';
import { DelegatedBackendClient } from '../src/backend-client.mjs';
import { RateLimiter } from '../src/rate-limit.mjs';
import { assertProductionConfig } from '../src/config.mjs';
import { toolByName, callTool } from '../src/tools.mjs';
import { createLocalJWKSet, decodeJwt, exportJWK, generateKeyPair, SignJWT } from 'jose';

const config = {
  publicUrl: 'https://mcp.test',
  issuer: 'https://issuer.test/',
  authorizationEndpoint: 'https://issuer.test/authorize',
  tokenEndpoint: 'https://issuer.test/token',
  revocationEndpoint: 'https://issuer.test/revoke',
  jwksUri: 'https://issuer.test/jwks',
  audience: 'https://mcp.test/mcp',
  requiredScopes: ['finance:read'],
  backendUrl: 'http://backend.test',
  delegationAudience: 'easy-finance-backend',
  delegationPrivateJwk: null,
  rateLimitPerMinute: 10,
  missing: []
};

function start(options = {}) {
  const calls = [];
  const backend = options.backend || { async queryReport(identity, accountId, query) { calls.push({ identity, accountId, query }); return { economic: { consumption: 260349016 }, metadata: { accountId } }; } };
  const auth = options.auth || { async authenticate(request) { if (!request.headers.authorization) throw new AuthError(401, 'UNAUTHENTICATED', 'A bearer token is required.'); return { subject: 'user-1', scopes: ['finance:read'], claims: { participantId: 10 } }; }, challenge({ error, errorDescription } = {}) { return `Bearer resource_metadata="https://mcp.test/.well-known/oauth-protected-resource"${error ? `, error="${error}"` : ''}${errorDescription ? `, error_description="${errorDescription}"` : ''}`; } };
  const events = [];
  const audit = createAuditSink((event) => events.push(event));
  const app = createApp({ config: { ...config, ...(options.config || {}) }, auth, backend, limiter: { allow: () => true }, audit });
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}`, calls, audit: { events } }));
  });
}

// Keep the test helper synchronous in its public shape while using the native HTTP module.
async function request(url, body, headers = {}) {
  const response = await fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { response, body: await response.json() };
}

test('publishes OAuth discovery with PKCE and protected resource metadata', async () => {
  const { server, url } = await start();
  try {
    const protectedResource = await fetch(`${url}/.well-known/oauth-protected-resource`).then((r) => r.json());
    assert.deepEqual(protectedResource.authorization_servers, [config.issuer]);
    assert.deepEqual(protectedResource.scopes_supported, ['finance:read']);
    const authorization = await fetch(`${url}/.well-known/oauth-authorization-server`).then((r) => r.json());
    assert.deepEqual(authorization.code_challenge_methods_supported, ['S256']);
    assert.equal(authorization.response_types_supported[0], 'code');
  } finally { server.close(); }
});

test('allows anonymous static MCP negotiation and exposes read-only OAuth tools', async () => {
  const { server, url } = await start();
  try {
    const initialized = await request(url, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    assert.equal(initialized.response.status, 200);
    const notification = await fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    assert.equal(notification.status, 202);
    const listed = await request(url, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(listed.response.status, 200);
    assert.equal(listed.body.result.tools.length, 6);
    assert.ok(listed.body.result.tools.every((tool) => tool.annotations.readOnlyHint === true));
    assert.ok(listed.body.result.tools.every((tool) => tool._meta.securitySchemes[0].type === 'oauth2'));
    assert.ok(listed.body.result.tools.every((tool) => !tool.name.includes('create') && !tool.name.includes('confirm')));
  } finally { server.close(); }
});

test('returns an MCP authentication result for financial calls without a bearer', async () => {
  let backendCalls = 0;
  const { server, url } = await start({ backend: { async queryReport() { backendCalls += 1; return {}; } } });
  try {
    const result = await request(url, { jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'get_financial_report', arguments: { accountId: 1, from: '2026-01-01', to: '2026-01-31' } } });
    assert.equal(result.response.status, 200);
    assert.equal(result.body.result.isError, true);
    assert.ok(Array.isArray(result.body.result._meta['mcp/www_authenticate']));
    assert.match(result.body.result._meta['mcp/www_authenticate'][0], /resource_metadata/);
    assert.match(result.body.result._meta['mcp/www_authenticate'][0], /error_description/);
    assert.equal(backendCalls, 0);
  } finally { server.close(); }
});

test('returns an OAuth challenge for an anonymous empty MCP probe', async () => {
  const { server, url } = await start();
  try {
    const response = await fetch(`${url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' } });
    assert.equal(response.status, 401);
    assert.match(response.headers.get('www-authenticate'), /resource_metadata/);
    assert.match(response.headers.get('www-authenticate'), /error_description/);
  } finally { server.close(); }
});

test('returns Streamable HTTP protocol metadata for MCP negotiation', async () => {
  const { server, url } = await start();
  try {
    const initialized = await request(url, { jsonrpc: '2.0', id: 21, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, { accept: 'application/json, text/event-stream' });
    assert.equal(initialized.response.headers.get('mcp-protocol-version'), '2025-03-26');
    assert.equal(initialized.response.headers.get('content-type'), 'application/json; charset=utf-8');
  } finally { server.close(); }
});

test('rejects disallowed Origin before parsing anonymous or authenticated MCP requests', async () => {
  const { server, url } = await start({ config: { allowedOrigins: ['https://chatgpt.com'], maxRequestBytes: 128 } });
  try {
    const response = await fetch(`${url}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 100, method: 'initialize', padding: 'x'.repeat(500) })
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, 'ORIGIN_NOT_ALLOWED');
  } finally { server.close(); }
});

test('delegates a report query and preserves financial parity without exposing the bearer token', async () => {
  const { server, url, calls, audit } = await start();
  try {
    const result = await request(url, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_financial_report', arguments: { accountId: 1, from: '2026-01-01', to: '2026-12-31' } } }, { authorization: 'Bearer oauth-token' });
    assert.equal(result.response.status, 200);
    const text = result.body.result.content[0].text;
    assert.equal(JSON.parse(text).data.economic.consumption, 260349016);
    assert.equal(calls[0].identity.subject, 'user-1');
    assert.equal(calls[0].accountId, 1);
    assert.equal(calls[0].query.from, '2026-01-01');
    assert.equal(audit.events[0].outcome, 'SUCCESS');
    assert.equal(audit.events[0].subjectHash.length, 16);
    assert.equal(JSON.stringify(audit.events[0]).includes('oauth-token'), false);
  } finally { server.close(); }
});

test('propagates one correlation id to backend and strips private JWKS material', async () => {
  const captured = [];
  const backend = { async queryReport(_identity, _accountId, _query, correlationId) { captured.push(correlationId); return { metadata: { accountId: 1 } }; } };
  const { server, url } = await start({ backend, config: { delegationPublicJwk: { kty: 'RSA', kid: 'k1', alg: 'RS256', n: 'public', e: 'AQAB', d: 'private' } } });
  try {
    const jwks = await fetch(`${url}/.well-known/jwks.json`).then((r) => r.json());
    assert.deepEqual(jwks.keys[0], { kty: 'RSA', kid: 'k1', alg: 'RS256', n: 'public', e: 'AQAB' });
    await request(url, { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'get_financial_report', arguments: { accountId: 1, from: '2026-01-01', to: '2026-01-31' } } }, { authorization: 'Bearer oauth-token', 'x-correlation-id': 'corr-single' });
    assert.deepEqual(captured, ['corr-single']);
  } finally { server.close(); }
});

test('rejects unexpected Origin and oversized JSON-RPC payloads', async () => {
  const { server, url } = await start({ config: { allowedOrigins: ['https://allowed.example'], maxRequestBytes: 4096 } });
  try {
    const origin = await request(url, { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'get_financial_report', arguments: { accountId: 1, from: '2026-01-01', to: '2026-01-31' } } }, { authorization: 'Bearer oauth-token', origin: 'https://evil.example' });
    assert.equal(origin.response.status, 403);
  } finally { server.close(); }
  const oversized = await start({ config: { maxRequestBytes: 128 } });
  try {
    const large = await fetch(`${oversized.url}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer oauth-token' }, body: JSON.stringify({ jsonrpc: '2.0', id: 13, method: 'tools/list', padding: 'x'.repeat(500) }) });
    assert.equal(large.status, 413);
  } finally { oversized.server.close(); }
});

test('requires production HTTPS, introspection and Origin allowlist', () => {
  const production = { ...config, missing: [], backendMtlsRequired: true, backendMtlsConfigured: true, delegationPublicJwk: { kty: 'RSA', n: 'n', e: 'AQAB' }, allowedOrigins: ['https://chatgpt.com'] };
  assert.throws(() => assertProductionConfig({ ...production, introspectionEndpoint: null }, { NODE_ENV: 'production' }), /introspection/);
  assert.throws(() => assertProductionConfig({ ...production, introspectionEndpoint: 'http://issuer/introspect', introspectionClientId: 'i', introspectionClientSecret: 's' }, { NODE_ENV: 'production' }), /HTTPS/);
});

test('matches EF-19 category aggregation schema and rejects invalid dates', async () => {
  assert.deepEqual(toolByName('get_financial_report').inputSchema.properties.categoryScope.enum, ['LEAF', 'ROOT', 'TREE']);
  await assert.rejects(() => callTool('get_financial_report', { accountId: 1, from: '2026-02-30', to: '2026-03-01' }, {}, {}), (error) => error.code === 'INVALID_QUERY');
});

test('does not cross account boundaries delegated by the backend', async () => {
  const backend = { async queryReport(identity, accountId) { if (accountId !== 1) throw Object.assign(new Error('ACCOUNT_NOT_FOUND'), { code: 'ACCOUNT_NOT_FOUND' }); return { metadata: { accountId } }; } };
  const { server, url } = await start({ backend });
  try {
    const result = await request(url, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_financial_report', arguments: { accountId: 2, from: '2026-01-01', to: '2026-01-31' } } }, { authorization: 'Bearer oauth-token' });
    assert.equal(result.response.status, 200);
    assert.equal(result.body.error.data.businessCode, 'ACCOUNT_NOT_FOUND');
  } finally { server.close(); }
});

test('validates OAuth issuer, audience and scopes', async () => {
  const oauth = new OAuthResourceServer(config, {
    jwksFactory: () => ({}),
    verifier: async (_token, _jwks, options) => { assert.equal(options.issuer, config.issuer); assert.equal(options.audience, config.audience); return { payload: { sub: 'u1', scope: 'finance:read' } }; }
  });
  const identity = await oauth.authenticate({ headers: { authorization: 'Bearer token' } });
  assert.equal(identity.subject, 'u1');
  const denied = new OAuthResourceServer(config, { jwksFactory: () => ({}), verifier: async () => ({ payload: { sub: 'u1', scope: 'profile' } }) });
  await assert.rejects(() => denied.authenticate({ headers: { authorization: 'Bearer token' } }), (error) => error instanceof AuthError && error.status === 403);
});

test('delegates identity with an asymmetric assertion and never forwards the OAuth bearer', async () => {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const privateJwk = await exportJWK(privateKey);
  privateJwk.alg = 'RS256'; privateJwk.kid = 'test-delegation';
  let captured;
  const client = new DelegatedBackendClient({ ...config, delegationPrivateJwk: privateJwk, delegationKeyId: 'test-delegation' }, async (_url, options) => {
    captured = options;
    return { ok: true, async json() { return { metadata: { accountId: 1 } }; } };
  }, () => 1_700_000_000);
  await client.queryReport({ subject: 'user-1', scopes: ['finance:read'], claims: { participantId: 10 } }, 1, { from: '2026-01-01', to: '2026-01-31' });
  assert.equal(captured.headers.Authorization, undefined);
  assert.ok(captured.headers['X-EF-MCP-Delegation']);
  const delegation = decodeJwt(captured.headers['X-EF-MCP-Delegation']);
  assert.equal(delegation.account_id, '1');
  assert.equal(delegation.sub, 'user-1');
  assert.equal(delegation.correlation_id, captured.headers['X-Correlation-Id']);
  assert.equal(typeof delegation.nbf, 'number');
  assert.equal(typeof delegation.correlation_id, 'string');
});

test('rate limits by caller key without sharing buckets between accounts', () => {
  let now = 0;
  const limiter = new RateLimiter(2, () => now);
  assert.equal(limiter.allow('user-1:account-1'), true);
  assert.equal(limiter.allow('user-1:account-1'), true);
  assert.equal(limiter.allow('user-1:account-1'), false);
  assert.equal(limiter.allow('user-1:account-2'), true);
  now = 60_000;
  assert.equal(limiter.allow('user-1:account-1'), true);
});

test('verifies real asymmetric signatures and rejects tampering and expiry', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const publicJwk = await exportJWK(publicKey);
  publicJwk.alg = 'RS256'; publicJwk.kid = 'oauth-test';
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ scope: 'finance:read', participant_id: '10' }).setProtectedHeader({ alg: 'RS256', kid: 'oauth-test' }).setIssuer(config.issuer).setAudience(config.audience).setSubject('user-1').setIssuedAt(now).setExpirationTime(now + 60).sign(privateKey);
  const oauth = new OAuthResourceServer({ ...config, introspectionEndpoint: null }, { jwksFactory: () => createLocalJWKSet({ keys: [publicJwk] }) });
  assert.equal((await oauth.authenticate({ headers: { authorization: `Bearer ${token}` } })).subject, 'user-1');
  const parts = token.split('.');
  const tamperedSignature = `${parts[2][0] === 'A' ? 'B' : 'A'}${parts[2].slice(1)}`;
  const tampered = [parts[0], parts[1], tamperedSignature].join('.');
  await assert.rejects(() => oauth.authenticate({ headers: { authorization: `Bearer ${tampered}` } }), (error) => error.code === 'INVALID_TOKEN');
  const expired = await new SignJWT({ scope: 'finance:read' }).setProtectedHeader({ alg: 'RS256', kid: 'oauth-test' }).setIssuer(config.issuer).setAudience(config.audience).setSubject('user-1').setIssuedAt(now - 120).setExpirationTime(now - 60).sign(privateKey);
  await assert.rejects(() => oauth.authenticate({ headers: { authorization: `Bearer ${expired}` } }), (error) => error.code === 'INVALID_TOKEN');
});

test('honors OAuth introspection revocation before exposing tools', async () => {
  const { server, url } = await start({ auth: {
    async authenticate() { return { subject: 'user-1', scopes: ['finance:read'], claims: { participantId: 10 } }; },
    challenge() { return 'Bearer realm="easy-finance-mcp"'; }
  } });
  try {
    const authorization = await fetch(`${url}/.well-known/oauth-authorization-server`).then((response) => response.json());
    assert.deepEqual(authorization.code_challenge_methods_supported, ['S256']);
  } finally { server.close(); }
  const introspection = await import('node:http');
  const issuer = await new Promise((resolve) => {
    const instance = introspection.createServer((_request, response) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ active: false })); });
    instance.listen(0, '127.0.0.1', () => resolve(instance));
  });
  try {
    const oauth = new OAuthResourceServer({ ...config, introspectionEndpoint: `http://127.0.0.1:${issuer.address().port}`, introspectionClientId: 'reader', introspectionClientSecret: 'secret' }, { jwksFactory: () => ({}), verifier: async () => ({ payload: { sub: 'user-1', scope: 'finance:read' } }) });
    await assert.rejects(() => oauth.authenticate({ headers: { authorization: 'Bearer active-looking-token' } }), (error) => error.code === 'REVOKED_TOKEN');
  } finally { issuer.close(); }
});

test('bounds OAuth introspection failures and timeouts without leaking upstream details', async () => {
  const base = { ...config, introspectionEndpoint: 'https://issuer.test/introspect', introspectionClientId: 'reader', introspectionClientSecret: 'secret', oauthTimeoutMs: 500 };
  const unavailable = new OAuthResourceServer(base, {
    jwksFactory: () => ({}),
    verifier: async () => ({ payload: { sub: 'user-1', scope: 'finance:read' } }),
    fetchImpl: async () => { throw new Error('private upstream address'); }
  });
  await assert.rejects(() => unavailable.authenticate({ headers: { authorization: 'Bearer token' } }), (error) => error.code === 'OAUTH_UNAVAILABLE' && error.message === 'The authorization server is unavailable.');
  const oversized = new OAuthResourceServer(base, {
    jwksFactory: () => ({}),
    verifier: async () => ({ payload: { sub: 'user-1', scope: 'finance:read' } }),
    fetchImpl: async () => ({ ok: true, body: (async function* () { yield Buffer.alloc(64_001, 65); })() })
  });
  await assert.rejects(() => oversized.authenticate({ headers: { authorization: 'Bearer token' } }), (error) => error.code === 'OAUTH_RESPONSE_TOO_LARGE');
});
