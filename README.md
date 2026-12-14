# Easy Finance MCP

EF-20A: servidor MCP remoto de consultas financieras y adaptador read-only de usuarios para Keycloak.

Contenido:

- `mcp-server/`: Streamable HTTP, OAuth/OIDC resource server, PKCE discovery, JWKS, introspection, mTLS hacia backend y herramientas financieras read-only.
- `keycloak-user-storage-spi/`: User Storage SPI read-only que consume la interfaz interna mTLS de Easy Finance.
- `docs/DISENO_EF20.md`: arquitectura, límites, seguridad y operación.

No contiene certificados, claves privadas, secretos, tokens ni datos financieros. Las escrituras EF-20B están deliberadamente fuera de este repositorio.

## CI

Los workflows ejecutan instalación reproducible, pruebas, auditoría de dependencias y compilación. Las pruebas usan emisores/credenciales efímeros y no acceden a producción.
