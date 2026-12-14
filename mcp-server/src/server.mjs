import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { loadConfig, assertProductionConfig } from './config.mjs';
import { OAuthResourceServer, AuthError } from './auth.mjs';
import { RateLimiter } from './rate-limit.mjs';
import { createAuditSink } from './audit.mjs';
import { DelegatedBackendClient } from './backend-client.mjs';
import { TOOLS, callTool, ToolError } from './tools.mjs';

export function createApp({ config = loadConfig(), auth, backend, limiter, audit } = {}) {
  assertProductionConfig(config);
  const oauth = auth || new OAuthResourceServer(config);
  const backendClient = backend || new DelegatedBackendClient(config);
  const rateLimiter = limiter || new RateLimiter(config.rateLimitPerMinute);
  const auditSink = audit || createAuditSink();

  return async function handler(request, response) {
    const correlationId = request.headers['x-correlation-id'] || randomUUID();
    response.setHeader('X-Correlation-Id', correlationId);
    if (request.method === 'OPTIONS') { response.writeHead(204); return response.end(); }
    if (request.url === '/.well-known/oauth-protected-resource' && request.method === 'GET') return json(response, 200, { resource: `${config.publicUrl}/mcp`, authorization_servers: [config.issuer], scopes_supported: config.requiredScopes, bearer_methods_supported: ['header'] });
    if (request.url === '/.well-known/jwks.json' && request.method === 'GET') return json(response, 200, { keys: config.delegationPublicJwk ? [publicJwk(config.delegationPublicJwk)] : [] });
    if (request.url === '/.well-known/oauth-authorization-server' && request.method === 'GET') return json(response, 200, { issuer: config.issuer, authorization_endpoint: config.authorizationEndpoint, token_endpoint: config.tokenEndpoint, revocation_endpoint: config.revocationEndpoint || undefined, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], code_challenge_methods_supported: ['S256'], scopes_supported: config.requiredScopes });
    if (request.url === '/health' && request.method === 'GET') return json(response, 200, { status: 'UP', mode: 'read-only' });
    if (request.url !== '/mcp' || request.method !== 'POST') return json(response, 404, { error: 'NOT_FOUND', correlationId });
    if (request.headers.origin && config.allowedOrigins?.length && !config.allowedOrigins.includes(request.headers.origin)) return json(response, 403, { error: 'ORIGIN_NOT_ALLOWED', correlationId });
    let body;
    try { body = await readJson(request, config.maxRequestBytes); }
    catch (error) { logRequestDiagnostic(request, correlationId, { parseError: error.code || 'INVALID_JSON' }); return json(response, error.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: error.code || 'INVALID_JSON', correlationId }); }
    if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
      if (!request.headers.authorization && body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0) {
        response.setHeader('WWW-Authenticate', oauth.challenge({ error: 'invalid_token', errorDescription: 'Authentication is required to access the MCP server.' }));
        return json(response, 401, { error: 'UNAUTHENTICATED', message: 'Authentication is required to access the MCP server.', correlationId });
      }
      logRequestDiagnostic(request, correlationId, { invalidJsonRpc: true, bodyType: Array.isArray(body) ? 'array' : typeof body, bodyKeys: body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).slice(0, 20) : [] }); return json(response, 400, rpcError(null, -32600, 'Invalid JSON-RPC request.'));
    }
    response.setHeader('MCP-Protocol-Version', body.params?.protocolVersion || '2025-03-26');
    const anonymousMethods = new Set(['initialize', 'notifications/initialized', 'tools/list']);
    if (anonymousMethods.has(body.method)) {
      try {
        const result = await dispatch(body, null, backendClient, correlationId);
        if (body.id === undefined) return response.writeHead(202).end();
        return json(response, 200, { jsonrpc: '2.0', id: body.id, result });
      } catch (error) {
        return json(response, 200, { jsonrpc: '2.0', id: body.id ?? null, error: { code: -32603, message: 'Internal error.' } });
      }
    }
    if (body.method === 'tools/call' && !request.headers.authorization) {
      return json(response, 200, { jsonrpc: '2.0', id: body.id ?? null, result: {
        isError: true,
        content: [{ type: 'text', text: 'Authentication is required to call financial tools.' }],
        _meta: { 'mcp/www_authenticate': [oauth.challenge({ error: 'invalid_token', errorDescription: 'Authentication is required to call financial tools.' })] }
      } });
    }
    const identity = await authenticate(oauth, request, response);
    if (!identity) return;
    if (!rateLimiter.allow(`${identity.subject}:${request.socket.remoteAddress || 'unknown'}`)) return json(response, 429, { error: 'RATE_LIMITED', correlationId });
    try {
      const result = await dispatch(body, identity, backendClient, correlationId);
      if (body.id === undefined) return response.writeHead(202).end();
      auditSink.record({ subject: identity.subject, accountId: result?.accountId || body.params?.arguments?.accountId || 'unknown', tool: body.params?.name || body.method, outcome: 'SUCCESS', correlationId });
      return json(response, 200, { jsonrpc: '2.0', id: body.id, result });
    } catch (error) {
      const code = error.code || 'INTERNAL_ERROR';
      auditSink.record({ subject: identity.subject, accountId: body.params?.arguments?.accountId || 'unknown', tool: body.params?.name || body.method, outcome: code, correlationId });
      return json(response, error instanceof AuthError ? error.status : 200, { jsonrpc: '2.0', id: body.id ?? null, error: { code: -32000, message: publicMessage(code, error.message), data: { businessCode: code, correlationId }, _meta: error instanceof AuthError ? { 'mcp/www_authenticate': oauthChallenge(oauth) } : undefined } });
    }
  };
}

function oauthChallenge(oauth) { return oauth.challenge(); }

async function dispatch(body, identity, backend, correlationId) {
  if (body.method === 'initialize') return { protocolVersion: body.params?.protocolVersion || '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'easy-finance-ef20-read', version: '0.1.0' }, instructions: 'Read-only financial tools. No tool performs financial writes.' };
  if (body.method === 'notifications/initialized') return {};
  if (body.method === 'tools/list') return { tools: TOOLS.map(({ sections, ...tool }) => tool) };
  if (body.method === 'tools/call') {
    const name = body.params?.name; const args = body.params?.arguments || {};
    const data = await callTool(name, args, identity, backend, correlationId);
    return { content: [{ type: 'text', text: JSON.stringify({ data, correlationId }) }], isError: false };
  }
  throw Object.assign(new Error('Method not found.'), { code: 'METHOD_NOT_FOUND' });
}

async function authenticate(oauth, request, response) { try { return await oauth.authenticate(request); } catch (error) { if (error instanceof AuthError) { response.setHeader('WWW-Authenticate', oauth.challenge()); json(response, error.status, { error: error.code, message: error.message }); return null; } throw error; } }
function json(response, status, body) { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(body)); }
function rpcError(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } }; }
function publicMessage(code, fallback) { return ['BACKEND_QUERY_FAILED', 'BACKEND_TIMEOUT', 'BACKEND_UNAVAILABLE', 'BACKEND_RESPONSE_TOO_LARGE', 'BACKEND_INVALID_RESPONSE', 'DELEGATION_NOT_CONFIGURED', 'INTERNAL_ERROR'].includes(code) ? 'The financial query could not be completed.' : fallback; }
function readJson(request, maxBytes = 1_000_000) { return new Promise((resolve, reject) => { let raw = ''; let settled = false; request.on('data', (chunk) => { if (settled) return; raw += chunk; if (Buffer.byteLength(raw) > maxBytes) { settled = true; const error = new Error('payload too large'); error.code = 'PAYLOAD_TOO_LARGE'; reject(error); request.resume(); } }); request.on('end', () => { if (settled) return; try { settled = true; resolve(JSON.parse(raw || '{}')); } catch { settled = true; const error = new Error('invalid json'); error.code = 'INVALID_JSON'; reject(error); } }); request.on('error', (error) => { if (!settled) { settled = true; reject(error); } }); }); }

function publicJwk(jwk) {
  const allowed = ['kty', 'use', 'key_ops', 'alg', 'kid', 'x5c', 'x5t', 'x5t#S256', 'n', 'e', 'crv', 'x', 'y'];
  return Object.fromEntries(Object.entries(jwk).filter(([key]) => allowed.includes(key)));
}

function logRequestDiagnostic(request, correlationId, extra) {
  console.warn(JSON.stringify({ event: 'mcp_request_rejected', correlationId, method: request.method, url: request.url, contentType: request.headers['content-type'] || null, contentEncoding: request.headers['content-encoding'] || null, contentLength: request.headers['content-length'] || null, transferEncoding: request.headers['transfer-encoding'] || null, accept: request.headers.accept || null, protocolVersion: request.headers['mcp-protocol-version'] || null, userAgent: request.headers['user-agent'] || null, ...extra }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const config = loadConfig();
  const server = http.createServer(createApp({ config }));
  server.listen(config.port, '0.0.0.0', () => console.log(`EF-20A MCP read server listening on ${config.port}`));
}
