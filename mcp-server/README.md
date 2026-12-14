# EF-20A — MCP de lectura

Servidor MCP separado y read-only para Easy Finance.

## Seguridad

- Streamable HTTP en `/mcp`.
- OAuth/OIDC como resource server: el issuer, JWKS, audience y endpoints de descubrimiento son configuración externa.
- PKCE `S256` se declara en discovery; este proceso no emite tokens ni implementa login.
- El bearer OAuth nunca se reenvía al backend. Se genera una aserción de delegación firmada asimétricamente (`X-EF-MCP-Delegation`) con identidad, cuenta, scopes y expiración de 60 segundos.
- El backend debe verificar esa aserción con la clave pública registrada. Mientras esa integración no exista, el servidor no debe desplegarse ni apuntar a producción.
- La clave pública se publica en `/.well-known/jwks.json`; el backend debe consumirla por HTTPS/mTLS y aplicar allowlist de `kid`/algoritmo.
- La revocación OAuth se valida mediante introspection cuando `MCP_OAUTH_INTROSPECTION_ENDPOINT` está configurado; el proceso rechaza tokens inactivos.
- No existe ninguna ruta de escritura; `tools/list` sólo anuncia consultas.

## Herramientas MVP

`get_financial_report`, `get_budget_status`, `get_debt_status`, `get_cash_and_position`, `get_funds_goals_projects` y `get_forecast`. Todas delegan en el REST EF-19 y no recalculan importes.

## Ejecución local

```sh
npm ci
cp .env.example .env
npm test
npm start
```

En producción son obligatorios todos los valores OAuth, las claves privada/pública de delegación, introspection para revocación, certificados mTLS y una política de rate limit compartida si hay más de una réplica. No se configura PostgreSQL en este contenedor ni se añade a su red.
