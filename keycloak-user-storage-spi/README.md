# Keycloak User Storage SPI — contrato EF-20A

El proveedor de almacenamiento de usuarios de Keycloak debe usar exclusivamente la interfaz interna:

- `POST /internal/identity/keycloak/lookup` con `{ "email": "..." }`.
- `POST /internal/identity/keycloak/lookup-by-id` con `{ "userId": 7 }`.
- `POST /internal/identity/keycloak/validate-credentials` con `{ "email": "...", "password": "..." }`.

Ambos endpoints requieren mTLS con el certificado del cliente Keycloak. El backend reutiliza `UserRepositoryPort`, `ParticipantRepositoryPort` y `PasswordHasherPort`; nunca devuelve `password_hash`.

El SPI debe:

1. mapear el `users.id` existente a un identificador federado estable;
2. consultar el endpoint de lookup para `getUserByUsername`/`getUserByEmail`;
3. consultar `validate-credentials` para `PasswordCredentialModel`;
4. devolver usuario inactivo/bloqueado como no autenticable;
5. no crear, actualizar ni borrar usuarios desde Keycloak;
6. usar un cliente HTTPS con certificado, clave y CA montados como secretos externos.

La implementación del adaptador Keycloak se versionará junto al servidor MCP cuando se cree el repositorio independiente `easy-finance-mcp`; no tendrá acceso a PostgreSQL financiero.

La configuración del componente exige `backendMtlsRequired=true` (valor predeterminado), `backendMtlsKeyStore`, `backendMtlsTrustStore` y `backendMtlsStorePassword`. Los almacenes PKCS12 se montan externamente; las claves privadas y contraseñas no se versionan ni se incorporan a la imagen. `backendMtlsRequired=false` queda reservado para desarrollo aislado no productivo.
