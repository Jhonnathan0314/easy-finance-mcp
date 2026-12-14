import { SignJWT, importJWK } from 'jose';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Agent } from 'undici';

export class DelegatedBackendClient {
  constructor(config, fetchImpl = fetch, clock = () => Math.floor(Date.now() / 1000)) {
    this.config = config; this.fetch = fetchImpl; this.clock = clock;
  }

  async queryReport(identity, accountId, query = {}, correlationId = randomUUID()) {
    const url = new URL(`/api/v1/accounts/${encodeURIComponent(accountId)}/reports/financial`, this.config.backendUrl);
    for (const [key, value] of Object.entries({ ...query, sections: Array.isArray(query.sections) ? query.sections.join(',') : query.sections })) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    const delegation = await this.delegation(identity, accountId, correlationId);
    const dispatcher = this.config.backendMtlsRequired ? this.mtlsDispatcher() : undefined;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.backendTimeoutMs || 5000);
    try {
      const response = await this.fetch(url, { headers: { Accept: 'application/json', 'X-EF-MCP-Delegation': delegation, 'X-Correlation-Id': correlationId }, signal: controller.signal, ...(dispatcher ? { dispatcher } : {}) });
      if (!response.ok) throw new BackendError(response.status, 'BACKEND_QUERY_FAILED');
      return await readJsonLimited(response, this.config.maxBackendResponseBytes || 8_000_000);
    } catch (error) {
      if (error instanceof BackendError) throw error;
      throw new BackendError(503, error?.name === 'AbortError' ? 'BACKEND_TIMEOUT' : 'BACKEND_UNAVAILABLE');
    } finally {
      clearTimeout(timeout);
      if (dispatcher) await dispatcher.close().catch(() => {});
    }
  }

  mtlsDispatcher() {
    if (!this.config.backendMtlsConfigured) throw new BackendError(503, 'BACKEND_MTLS_NOT_CONFIGURED');
    return new Agent({ connect: { ca: readFileSync(this.config.backendMtlsCaFile), cert: readFileSync(this.config.backendMtlsCertFile), key: readFileSync(this.config.backendMtlsKeyFile), rejectUnauthorized: true } });
  }

  async delegation(identity, accountId, correlationId = randomUUID()) {
    if (!this.config.delegationPrivateJwk) throw new BackendError(503, 'DELEGATION_NOT_CONFIGURED');
    if (!identity.claims?.participantId) throw new BackendError(403, 'PARTICIPANT_ID_REQUIRED');
    const key = await importJWK(this.config.delegationPrivateJwk, this.config.delegationPrivateJwk.alg || 'RS256');
    const now = this.clock();
    const canonicalUserId = identity.claims?.userId ?? identity.subject;
    return new SignJWT({ sub: String(canonicalUserId), participant_id: String(identity.claims.participantId), account_id: String(accountId), scope: identity.scopes.join(' '), actor: 'mcp-read', correlation_id: correlationId })
      .setProtectedHeader({ alg: this.config.delegationPrivateJwk.alg || 'RS256', kid: this.config.delegationKeyId })
      .setIssuer(this.config.publicUrl).setAudience(this.config.delegationAudience).setIssuedAt(now).setNotBefore(now).setExpirationTime(now + 60).setJti(randomUUID()).sign(key);
  }
}

export class BackendError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}

async function readJsonLimited(response, maxBytes) {
  if (!response.body) return response.json();
  let total = 0; const chunks = [];
  for await (const chunk of response.body || []) {
    total += chunk.length;
    if (total > maxBytes) throw new BackendError(502, 'BACKEND_RESPONSE_TOO_LARGE');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new BackendError(502, 'BACKEND_INVALID_RESPONSE'); }
}
