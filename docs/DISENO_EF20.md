# EF-20 — Integración MCP

Versión: 0.1 — diagnóstico y propuesta inicial
Estado: diagnóstico completado; detenido para aprobación.
Fecha: 2026-12-14

## 1. Objetivo y límites

EF-20 expondrá capacidades seleccionadas de Easy Finance a clientes compatibles con Model Context Protocol (MCP), incluidos ChatGPT y clientes MCP de terceros. Será una fachada de aplicación sobre los casos de uso existentes:

- no tendrá acceso directo a PostgreSQL, JDBC, repositorios ni vistas financieras;
- no creará una segunda contabilidad, cálculo financiero o fuente de verdad;
- no ejecutará movimientos sólo porque el modelo los haya propuesto;
- reutilizará `FinancialReportQueryPort` y `FinancialReportView` de EF-19 para lectura consolidada;
- delegará toda escritura en los casos de uso REST/aplicación existentes, con sus permisos, validaciones, idempotencia y auditoría;
- no sustituirá la interfaz web ni habilitará operaciones administrativas por defecto.

La primera entrega recomendada es lectura MCP. Las escrituras se diseñan como una segunda capacidad condicionada a confirmación explícita y a la cobertura comprobada de cada escritor.

## 2. Diagnóstico del estado existente

| Capacidad | Estado actual | Reutilización | Brecha EF-20 |
|---|---|---|---|
| Informe financiero | `FinancialReportQueryPort` y REST EF-19; snapshot y `UNKNOWN` ya definidos | Puerto de aplicación y DTO de lectura | Adaptador MCP, límites y esquema de herramientas |
| Períodos | `PeriodResolutionService`/EF-07 | Resolución server-side de calendario y ciclos | Traducir lenguaje del cliente a parámetros inequívocos |
| Gastos e ingresos | Casos de uso REST con autorización, idempotencia y auditoría | Commands/ports actuales | Herramientas de preview, confirmación y mapeo de referencias |
| Pagos de deuda | Casos de uso específicos, reconciliación y controles de titularidad | `DebtPaymentManagementUseCase` y escritores relacionados | Confirmación separada; evitar que el asistente elija una cuenta ajena |
| Fondos, metas, proyectos y activos | Módulos EF-10/EF-12/EF-13/EF-14 con reglas propias | Casos de uso y lectores existentes | Catálogo de herramientas y política por operación |
| Auditoría | EF-15 registra actor, recurso, snapshots y replay | `AuditEventPort` y contexto de actor | Identidad del asistente, correlation ID y no duplicar eventos en replay |
| Idempotencia | Escritores existentes usan `Idempotency-Key`/claim y hash de contenido | Mecanismos EF-15 | La clave MCP debe permanecer estable entre reintentos y asociarse al usuario/cuenta |
| Autenticación web | JWT y autorización por cuenta/participante | `AccountAuthorizationService` y contexto de usuario | Token MCP de corta duración y vínculo inequívoco con identidad humana |
| MCP | No existe servidor MCP en la infraestructura | Nuevo adaptador aislado | Transporte, OAuth, despliegue, observabilidad y compatibilidad |

Riesgos principales: una cuenta seleccionada en el prompt no es una autorización; un identificador ambiguo puede apuntar a otro registro; una respuesta de lectura puede mezclar períodos o participantes; y un reintento de confirmación puede duplicar un movimiento si no se usa la misma clave y hash.

## 3. Arquitectura propuesta

```text
Cliente MCP (ChatGPT / IDE / otro cliente)
        │ MCP sobre Streamable HTTP + OAuth 2.1 (remoto)
        │ stdio sólo para desarrollo/local confiable
        ▼
Servidor MCP EF-20 (adaptador sin lógica financiera)
        │ identidad, scopes, cuenta, límites, confirmación, idempotencia de fachada
        ▼
Puertos/casos de uso de Easy Finance
        ├─ FinancialReportQueryPort (lectura EF-19)
        ├─ lectores especializados (deudas, tarjetas, fondos, metas, proyectos, activos)
        └─ escritores existentes (sólo después de preview + confirmación)
        ▼
Persistencia existente / auditoría existente
```

### 3.1 Transporte y compatibilidad

- Transporte remoto recomendado: **Streamable HTTP**, con TLS y endpoint `/mcp`; es el transporte apropiado para despliegue remoto y permite escalar statelessmente si no se introducen sesiones de negocio en memoria.
- Transporte local: **stdio**, únicamente para desarrollo o instalaciones locales controladas. Nunca debe heredar secretos del proceso padre sin una política explícita.
- SSE se considera compatibilidad heredada de clientes que aún no soporten Streamable HTTP; no será el transporte principal ni se añadirá lógica exclusiva de SSE.
- El servidor negociará la versión MCP soportada, anunciará herramientas con esquemas JSON estrictos y devolverá errores MCP sin filtrar stack traces, SQL, tokens ni datos de otra cuenta.
- El contrato de negocio seguirá siendo REST/puertos de Easy Finance; MCP es una presentación adicional. Así, ChatGPT y otros clientes pueden consumir las mismas herramientas sin que el frontend web dependa del servidor MCP.

La recomendación sigue la línea de la documentación actual del protocolo: stdio para servidores locales y Streamable HTTP para servidores remotos; SSE queda como transporte legado.

## 4. Herramientas propuestas

Los nombres son provisionales. Todas reciben `accountId` lógico o un selector de cuenta resuelto por el servidor, período explícito o una referencia inequívoca a EF-07, y devuelven `correlationId`, fuentes, advertencias y base de certeza.

### 4.1 Lectura sin confirmación financiera

| Herramienta | Fuente | Resultado | Reglas |
|---|---|---|---|
| `get_financial_report` | `FinancialReportQueryPort` | `FinancialReportView` | Miembro activo; conserva `null`, `UNKNOWN`, filtros y límites |
| `list_financial_events` | lector de eventos EF-09/EF-19 | Página de eventos | Paginación obligatoria; no devuelve secretos |
| `get_budget_status` | EF-16/EF-13 | Plan, ejecución efectiva, compromisos y pendiente | Respeta período EF-07, EXACT/DESCENDANTS y participante |
| `get_debt_status` | lectores EF-04/EF-05/EF-17 | Capital, interés, saldo y pagos | No confunde pago con cuota ni suma amortización como costo |
| `get_cash_and_position` | EF-09/EF-12 | Caja, posición y advertencias | Liquidez desconocida permanece `null`/`UNKNOWN` |
| `get_funds_goals_projects` | EF-10/EF-13/EF-14 | Reservas, metas y compromisos | No suma reservas como caja adicional |
| `get_forecast` | EF-17 | Forecast stateless | Escenario/horizonte explícitos; no crea movimientos |

No se expone una herramienta SQL, una herramienta de “buscar cualquier tabla” ni una herramienta que acepte filtros sin validar pertenencia a la cuenta.

### 4.2 Escrituras autorizables, siempre en dos fases

La herramienta de escritura no recibe una orden libre para ejecutar. Se separa en:

1. `preview_financial_action`: valida cuenta, actor, permisos, referencias, importe, fecha, categoría, método de pago y reglas de dominio; devuelve un `actionDraft` de vida corta con resumen humano, impacto esperado, advertencias, fuentes y hash canónico.
2. `confirm_financial_action`: recibe `draftId`, `confirmationToken`, `expectedHash` e `Idempotency-Key`; exige confirmación explícita del usuario y ejecuta el caso de uso existente dentro de una transacción.

Operaciones candidatas para una primera fase, sólo tras revisión individual:

- crear gasto simple;
- crear ingreso;
- registrar un pago de deuda, si el caso de uso puede demostrar la composición y autorización requerida;
- confirmar una ocurrencia recurrente ya generada por EF-18.

Fuera de alcance inicial: borrados, anulaciones masivas, transferencias, cierre de tarjetas, cambios de titularidad, capitalizaciones/ventas de activos, cambios de presupuesto, liberación de reservas y operaciones administrativas. Una herramienta no se habilita sólo por existir el endpoint REST.

La confirmación debe mostrar al usuario cuenta, participante, fecha, importe, moneda, categoría, medio, recurso afectado, impacto financiero y posibles duplicados. Un “sí” genérico sin referencia al borrador no es suficiente.

## 5. Autenticación, autorización y privacidad

- Para Streamable HTTP, el cliente se autentica mediante OAuth 2.1/OIDC con PKCE; el servidor MCP valida issuer, audience, expiración, scopes y `sub`. TLS es obligatorio.
- El token MCP no será un token de base de datos ni un secreto de servicio compartido. El contexto debe conservar usuario humano, cliente, scopes y `accountId` permitido.
- Scopes mínimos propuestos: `finance:read`; `finance:write:preview`; `finance:write:confirm`. La escritura requiere además permiso de la cuenta y del participante/recurso.
- `accountId`, `participantId`, categoría, deuda y método se validan contra la cuenta autorizada. El modelo no puede elevar permisos pasando otro ID.
- Las herramientas deben devolver sólo los campos permitidos por el mismo servicio de autorización que usa REST. No incluir tokens, hashes internos innecesarios, snapshots completos de otros usuarios, prompts privados, SQL ni stack traces.
- Las respuestas deben indicar cuando una sección no aplica, es desconocida o está restringida, sin revelar que existe un recurso fuera del alcance del actor.
- La identidad visible en auditoría será el usuario humano más el cliente MCP (`actorType=MCP`, `clientId`, `correlationId`), nunca un usuario técnico ambiguo.

## 6. Idempotencia, confirmación y auditoría

### 6.1 Lecturas

Las lecturas pueden repetirse sin mutación. El servidor aplicará límites de rango, página, tamaño de respuesta y tiempo de ejecución. Las consultas no deben persistir movimientos ni generar auditoría financiera; el acceso administrativo a exportaciones conserva la auditoría EF-19.

### 6.2 Escrituras

- La clave de idempotencia se genera una vez por intención confirmable y se conserva en todos los reintentos. El servidor la vincula a cuenta, actor, herramienta, operación y hash canónico del borrador.
- Misma clave + mismo contenido: replay `200`, mismo resultado, sin nuevo movimiento ni nuevo evento de auditoría.
- Misma clave + contenido diferente: `409`, sin ejecutar.
- Dos confirmaciones concurrentes: una operación efectiva y el resto replay/`409` según hash; nunca dos movimientos.
- La autorización del recurso se ejecuta antes de devolver cualquier resultado de replay, incluso si el registro original está cancelado o cambiado de estado.
- El adaptador no implementará su propia transacción financiera: invocará al escritor existente con `RequestIdempotencyContext`/mecanismo equivalente, para que claim, movimiento y auditoría sigan siendo atómicos.

Cada operación confirmada debe generar el evento histórico del caso de uso existente con snapshots before/after. El evento de replay se considera trazabilidad técnica opcional, no un segundo evento financiero; nunca se duplica el evento de creación.

## 7. Contrato de herramienta y errores

Cada herramienta debe publicar un esquema de entrada cerrado:

```text
ToolResult {
  ok,
  data?,
  warnings: [{code, severity, message}],
  completeness: COMPLETE | PARTIAL,
  correlationId,
  confirmationRequired?: boolean,
  actionDraft?: {draftId, expiresAt, canonicalHash, summary, impact}
}
```

Errores mínimos: `UNAUTHENTICATED`, `FORBIDDEN`, `ACCOUNT_NOT_ALLOWED`, `INVALID_PERIOD`, `INVALID_REFERENCE`, `AMBIGUOUS_REFERENCE`, `CONFIRMATION_REQUIRED`, `DRAFT_EXPIRED`, `IDEMPOTENCY_CONFLICT`, `CONCURRENT_OPERATION`, `FINANCIAL_RULE_VIOLATION` y `INTERNAL_ERROR` sin detalles sensibles.

Un cliente MCP debe poder distinguir rechazo de permiso, ambigüedad que requiere pregunta al usuario, replay correcto y fallo interno. No se debe convertir un `UNKNOWN` financiero en `0` para facilitar una respuesta del modelo.

## 8. Despliegue seguro sobre la infraestructura actual

### Fase A — sólo lectura

- Servidor MCP separado del contenedor backend y sin acceso de red a PostgreSQL.
- Comunicación exclusivamente HTTPS hacia endpoints/puertos de aplicación autenticados, o integración interna mediante un puerto explícito si se despliega dentro del backend; no se recomienda exponer beans ni repositorios.
- Allowlist de herramientas, cuentas y scopes; rate limiting, límites de payload, timeout, circuit breaker y correlation ID.
- Secrets fuera de la imagen; rotación de credenciales; logs estructurados sin contenido financiero sensible.
- Health/readiness sin datos de cuenta; métricas de latencia, errores, `409`, replays y denegaciones.

### Fase B — escrituras controladas

- Feature flag apagada por defecto y habilitación por cuenta/cliente.
- Preview obligatorio, confirmación explícita, expiración corta del draft y allowlist de operaciones.
- Pruebas de concurrencia, permisos cruzados, replay, rollback transaccional y ausencia de doble auditoría antes de cualquier habilitación.
- Backup y rollback aplicativo conforme DEP-01; no requiere migración si se reutilizan claims/auditoría existentes. Cualquier tabla nueva de drafts requeriría diseño y migración separados.
- Despliegue backend primero sólo si se incorpora soporte de aplicación; el despliegue MCP no debe reiniciar PostgreSQL ni modificar datos por arranque.

No se autoriza registrar movimientos de prueba en producción. El ensayo debe usar una base aislada y validar especialmente el consumo 2026 de referencia `260.349.016`, posición, permisos y ausencia de escrituras de lectura.

## 9. Decisiones pendientes de aprobación

| # | Decisión | Alternativas | Recomendación | Consecuencia |
|---:|---|---|---|---|
| 1 | Alcance inicial | Lectura + escritura / sólo lectura | Sólo lectura en la primera entrega | Reduce riesgo y permite validar compatibilidad |
| 2 | Transporte remoto | Streamable HTTP / SSE / WebSocket | Streamable HTTP | Estándar remoto actual; SSE sólo legado |
| 3 | Transporte local | stdio / HTTP local | stdio sólo desarrollo | Menor superficie remota; exige aislar secretos |
| 4 | Ubicación | Proceso MCP separado / dentro del backend | Proceso separado | Aísla protocolo y facilita rollback; añade autenticación entre servicios |
| 5 | Integración de lectura | REST / in-process port | `FinancialReportQueryPort` + REST especializado | Evita duplicar cálculos; REST permite despliegue separado |
| 6 | Identidad | Token técnico único / OAuth por usuario | OAuth 2.1 por usuario | Permisos y auditoría atribuibles; requiere proveedor OAuth |
| 7 | Selección de cuenta | `accountId` libre / cuenta autorizada en contexto | Contexto autorizado + ID validado | Evita fuga entre cuentas |
| 8 | Escrituras | Orden directa / preview-confirm | Preview-confirm | Hace visible impacto y evita acciones implícitas |
| 9 | Operaciones iniciales | Todas / allowlist pequeña | Gasto, ingreso, pago de deuda y ocurrencia sólo tras pruebas | Reduce superficie financiera |
| 10 | Idempotencia | Sólo MCP / mecanismo escritor | Claim del escritor + clave MCP estable | Evita duplicar registros y auditoría |
| 11 | Auditoría | Log MCP / evento financiero existente | Caso de uso existente + metadata MCP | Mantiene snapshots y paridad histórica |
| 12 | Duplicados semánticos | Confiar en clave / detectar coincidencias | Validación del dominio + pregunta ante ambigüedad | Evita duplicados con claves distintas |
| 13 | Sesiones/drafts | Estado en memoria / persistencia nueva / token firmado | Draft de vida corta, sin persistencia financiera; confirmar con hash | Menor esquema; requiere resolver expiración y replay |
| 14 | Compatibilidad de clientes | Sólo versión nueva / fallback SSE | Streamable HTTP y negociación; SSE sólo si un cliente requerido lo demuestra | No bloquear ChatGPT/IDE compatibles; mantiene legado acotado |
| 15 | Datos sensibles | Respuesta completa / minimización | DTOs MCP mínimos, sin prompts ni secretos | Menor riesgo de exposición |
| 16 | Observabilidad | Logs completos / métricas y eventos minimizados | Correlation ID, métricas y auditoría sin payload sensible | Diagnóstico sin copiar información financiera |
| 17 | Límite de uso | Sin límite / rate-limit por usuario/cuenta | Límites por cliente, usuario y cuenta | Previene abuso y cargas costosas |
| 18 | Escritura de operaciones ambiguas | Inferir / rechazar y preguntar | Rechazar con `AMBIGUOUS_REFERENCE` | Evita asignaciones erróneas |

## 10. Alcance excluido y fronteras

- EF-19 conserva el cálculo, snapshot, REST y XLSX; EF-20 sólo los adapta a MCP.
- EF-17 conserva proyecciones y sus incertidumbres; MCP no inventa escenarios ni modifica forecast.
- EF-15 conserva claims, auditoría, hash y permisos; EF-20 no crea una tabla paralela de auditoría.
- COR-05 sigue siendo prerrequisito para afirmar liquidez inicial real; antes de disponer de ella, MCP debe responder `null`/`UNKNOWN`.
- No se incluye automatización por scheduler, ejecución de prompts sin usuario, acceso directo a PostgreSQL, acciones de administrador, borrados masivos ni despliegue productivo en esta fase.

## 11. Criterios de aceptación para implementación posterior

- Cliente MCP remoto completa `initialize`, descubre herramientas y ejecuta una consulta `get_financial_report` con OAuth y cuenta autorizada.
- La respuesta MCP y REST usan las mismas cifras, períodos, filtros, `UNKNOWN` y advertencias; no se crean movimientos.
- Usuario de cuenta A no puede consultar ni confirmar recursos de cuenta B; participantes y scopes se respetan.
- Preview no escribe. Confirmación sin token/hash o con draft expirado no escribe. Confirmación válida escribe mediante el caso de uso existente.
- Replay concurrente devuelve un único resultado efectivo, `200` para mismo hash o `409` para hash distinto, sin eventos financieros duplicados.
- Errores no exponen SQL, tokens, prompts, stack traces ni datos de otras cuentas.
- Suite aislada cubre transporte, autenticación, permisos, privacidad, límites, idempotencia, auditoría, rollback transaccional y ausencia de escrituras en consultas.

## 12. Referencias

- `EF-19/DISENO_EF19.md`, contrato `FinancialReportQueryPort`/`FinancialReportView`.
- `EF-15/DISENO_EF15.md`, auditoría e idempotencia.
- `INFORME_EASY_FINANCE_2026-12-09.md`, sección 19, propuesta inicial ChatGPT/MCP.
- Especificación/guías de transporte MCP: [transportes MCP](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports) y [autorización MCP](https://modelcontextprotocol.io/specification/2025-03-26/basic/authorization).

## 13. EF-20A — Implementación de lectura

La implementación inicial queda limitada a un servidor separado en `EF-20/mcp-server`:

- Streamable HTTP en `/mcp`, JSON-RPC MCP con `initialize`, `tools/list` y `tools/call`.
- Discovery OAuth protegido y de servidor de autorización con `response_types_supported=code` y PKCE `S256`.
- Resource server OAuth configurable por issuer/JWKS/audience/scopes; no emite tokens ni implementa un proveedor nuevo.
- Allowlist read-only: `get_financial_report`, `get_budget_status`, `get_debt_status`, `get_cash_and_position`, `get_funds_goals_projects` y `get_forecast`.
- Todas las herramientas delegan la consulta al REST EF-19; no consultan PostgreSQL ni reproducen cálculos financieros.
- El bearer del cliente no se reenvía. Se construye una aserción asimétrica de delegación con sujeto, cuenta, scopes, audiencia, expiración corta y `jti`; el backend deberá verificarla con la clave pública registrada.
- Rate limiting por sujeto/origen y auditoría minimizada con hash del sujeto, cuenta, herramienta, resultado y correlation ID; no se registran tokens, prompts ni importes.
- Dockerfile separado sin PostgreSQL en la imagen ni en su red declarada. No se modificó el `docker-compose` de producción.

### Evaluación del proveedor OAuth

La autenticación existente de Easy Finance emite JWT HS256 propios y no proporciona OAuth/OIDC, PKCE, JWKS público, revocación OAuth ni token exchange. Por seguridad, no se reutiliza ese JWT como si fuera OAuth y no se incorpora Keycloak, Auth0 u otro servicio sin aprobación de coste/infraestructura. El servidor queda preparado para un issuer OIDC compatible configurado externamente; el flujo end-to-end con ChatGPT requiere registrar ese cliente y validar discovery, scopes y redirect URI.

### Evidencia focalizada

`npm test` en `EF-20/mcp-server`: 7 pruebas verdes, cubriendo discovery OAuth/PKCE, bearer obligatorio, scopes, protocolo MCP read-only, paridad de consumo `260349016`, aislamiento entre cuentas, auditoría sin bearer, delegación asimétrica sin token passthrough y rate limiting.

Limitaciones bloqueantes para despliegue: no existe todavía un issuer OAuth aprobado ni un verificador de la aserción `X-EF-MCP-Delegation` en el backend. No se habilitan escrituras, no se despliega y no se modifica producción.

Estado: **implementación EF-20A detenida para revisión**.

### Corrección de estado tras la implementación integral

La implementación de revisión resuelve el verificador y el contrato interno, pero no activa ningún entorno productivo:

- Backend: `McpDelegationFilter` sólo admite `GET /api/v1/accounts/{accountId}/reports/financial`; exige `X-EF-MCP-Delegation`, rechaza `Authorization` simultáneo, valida mTLS, JWS `RS256/ES256`, `issuer`, `audience`, `scope=finance:read`, `sub`, `participant_id`, cuenta, TTL máximo de 60 segundos, estado vigente y autorización de cuenta.
- Backend: el endpoint interno `/internal/identity/keycloak/lookup` y `/validate-credentials` exige certificado cliente, reutiliza `UserRepositoryPort`, `ParticipantRepositoryPort` y `PasswordHasherPort`, y nunca devuelve hashes ni permite escrituras de identidad.
- MCP: publica JWKS de delegación, usa introspection OAuth opcional obligatoria cuando está configurada, genera `scope`/`participant_id`, usa mTLS hacia backend cuando `MCP_BACKEND_MTLS_REQUIRED=true` y no reenvía el bearer OAuth.
- Aislamiento y CI: Dockerfile independiente, sin PostgreSQL; workflow futuro con `npm ci`, pruebas, auditoría de dependencias y build de imagen.
- Pruebas Node: 9 verdes; incluyen firma real, manipulación, expiración, revocación por introspection, scopes, paridad `260349016`, aislamiento y rate limiting. Backend: `McpDelegationValidatorTest`, `InternalIdentityControllerTest` y `McpDelegationFilterTest` verdes.

La limitación restante es operativa: todavía no se ha provisionado Keycloak ni un entorno público HTTPS/mTLS. El adaptador empaquetado queda en `EF-20/keycloak-user-storage-spi` y su traslado a `easy-finance-mcp` requiere aprobación. No se habilitan escrituras, no se despliega y no se modificó producción.

## 14. Diseño de autenticación integral EF-20A

### 14.1 Restricción actual

Easy Finance mantiene usuarios en `users` con email único y hash BCrypt, participantes vinculados por `user_id`, sesiones de refresh revocables y JWT HS256 propio para la aplicación web. Ese JWT no es un proveedor OAuth/OIDC: no publica discovery ni JWKS, no usa PKCE y su secreto simétrico no debe compartirse con MCP.

Por tanto, no se reutilizará el JWT web como access token MCP ni se expondrá la contraseña de Easy Finance a un servidor MCP. La aplicación web seguirá usando su flujo actual durante la transición.

### 14.2 Alternativas de proveedor OAuth/OIDC

| Alternativa | ChatGPT/MCP | Usuarios existentes | Coste y operación | Impacto actual | Revocación y seguridad |
|---|---|---|---|---|---|
| Keycloak autogestionado + User Storage SPI | Compatible con OIDC Authorization Code + PKCE, JWKS, discovery y DCR; requiere configurar el cliente MCP según el modo admitido por ChatGPT | Mejor opción: el SPI consulta email/hash BCrypt y devuelve el `user.id` existente como identidad estable; no duplica usuarios | Sin licencia; añade contenedor, base propia, backups, actualizaciones, monitorización y un SPI Java | Web HS256 queda intacta; MCP usa issuer separado; se debe mapear `sub` a `users.id` | JWKS rotables, introspection/revocation, sesiones y políticas de not-before; el SPI debe leer sólo y no alterar cuentas |
| Keycloak con importación de usuarios | Igual que arriba | Duplica temporalmente el perfil en Keycloak y exige sincronización o vinculación; no recomendado para evitar dos fuentes de identidad | Menor complejidad del SPI, mayor riesgo operativo de sincronización | Requiere migración y reglas de reconciliación | Revocación centralizada, pero riesgo de usuario desincronizado |
| Auth0 administrado | OIDC/PKCE/JWKS/revocación y flujo MCP compatibles; ChatGPT soporta CIMD/DCR/pre-registro según el modo configurado | Migración con Custom Database/Automatic Migration puede validar el login existente y migrar BCrypt progresivamente; requiere dependencia del proveedor y `sub` estable vinculado a `user.id` | Menor operación propia, coste según uso/plan y dependencia externa; no se contrata sin aprobación | Web puede seguir HS256, pero aparece un segundo proveedor y una integración de migración | Revocación, rotación y detección administradas; datos de identidad fuera de la infraestructura |
| ZITADEL autogestionado | OIDC, PKCE, JWKS, revocation y DCR documentados; buena compatibilidad MCP | No ofrece una reutilización directa tan simple del repositorio BCrypt actual; exigiría importación, migración o un conector | Sin licencia; operación adicional similar a Keycloak, menor experiencia local disponible | Web permanece igual, pero la identidad se duplica durante la migración | Buen soporte OIDC y revocación; la seguridad depende de operar otra plataforma |
| ZITADEL/Auth0 Cloud | Buena compatibilidad y menor operación | Importación o migración; riesgo de identidad duplicada si no se conserva un vínculo inmutable | Coste recurrente y dependencia de proveedor; no aprobado actualmente | Añade dependencia y configuración externa | Revocación administrada y menor carga de parches |
| OAuth/OIDC propio dentro de MCP | Se puede adaptar al cliente, pero debe implementar correctamente AS metadata, PKCE, DCR/CIMD, consentimiento, JWKS y revocación | Puede consultar Easy Finance, pero convierte MCP en un proveedor de identidad crítico | Sin licencia, pero máxima complejidad y superficie criptográfica | Alto acoplamiento y riesgo de alterar login | No recomendado: más código sensible y más posibilidades de error |

### 14.3 Recomendación

La alternativa recomendada para esta infraestructura es **Keycloak autogestionado, separado de Easy Finance, con un User Storage SPI read-only contra el modelo de identidad existente**.

Motivos:

1. Evita contratar un servicio o enviar credenciales a un tercero.
2. Reutiliza el email y el hash BCrypt existentes; el vínculo canónico es `Keycloak user federation identity -> Easy Finance users.id`, no el email mutable.
3. Publica discovery OIDC, authorization code + PKCE `S256`, JWKS y endpoints de revocación/introspection.
4. Mantiene intacto el login web HS256 y permite una migración gradual; EF-20 es el primer cliente OIDC.
5. Permite scopes separados (`finance:read` para EF-20A y scopes de escritura futuros) y políticas de sesión/revocación propias.

El SPI no debe escribir en `users`, cambiar contraseñas ni resolver permisos de cuenta. Para cada login debe devolver la identidad `user.id`; el backend seguirá consultando estado de usuario, participante y membresía en la base canónica. Debe existir una cuenta administrativa local de Keycloak para recuperación operativa y un procedimiento documentado de backup/rollback.

Compatibilidad real con ChatGPT: OpenAI documenta que ChatGPT usa Authorization Code + PKCE `S256`, valida issuer/audience/scopes y puede usar Client ID Metadata Documents (CIMD), DCR o cliente pre-registrado. [Autenticación de MCP para ChatGPT](https://developers.openai.com/plugins/build/auth). Keycloak debe probarse en un entorno público HTTPS con el modo de registro que ChatGPT acepte para la conexión concreta; no se declarará compatibilidad productiva sólo por tener endpoints OIDC.

### 14.4 OAuth, identidad y revocación

Configuración propuesta:

- Realm separado `easy-finance`; issuer HTTPS estable y audience canónica `https://mcp-easyfinance.justeasyproject.com/mcp`. La audiencia de la delegación interna MCP→backend permanece `easy-finance-backend`.
- Cliente MCP público con Authorization Code + PKCE `S256`; no client secret en ChatGPT.
- Scopes iniciales: `openid`, `profile` mínimo y `finance:read`. No incluir scopes de escritura en EF-20A.
- Claims mínimos: `sub` federado estable, `email` sólo si la herramienta lo necesita y `scope`; no confiar en roles de cuenta dentro del token.
- El MCP valida issuer exacto, audience exacta, `iss`, `sub`, `exp`, `nbf`, `iat`, `scope`, algoritmo permitido y `kid` contra JWKS. Algoritmos HMAC y tokens sin `sub` se rechazan.
- Revocación: MCP puede usar introspection para consultas de alta sensibilidad y respetar revocación del proveedor; para JWT locales, TTL corto y rotación/not-before del issuer. Logout/revocación no se sustituye por borrar una sesión local de MCP.
- Al revocar el usuario en Keycloak o en Easy Finance, una capa de resolución debe impedir nuevas consultas aunque el JWT todavía no haya expirado. El cache de autorización por sujeto debe ser corto y nunca mantener permisos de cuenta indefinidamente.

### 14.5 Validación de `X-EF-MCP-Delegation` en backend

El header será una aserción JWS de servicio a servicio, no un bearer OAuth y no un JWT web reutilizado.

```text
Protected header:
  typ: JWT
  alg: RS256 o ES256 (allowlist explícita)
  kid: clave MCP activa

Claims:
  iss: https://mcp.easy-finance.example
  aud: easy-finance-backend
  sub: <users.id canónico>
  participant_id: <participant.id vigente>
  account_id: <cuenta solicitada>
  scope: finance:read
  iat, nbf, exp: TTL máximo 60 segundos
  jti: UUID único
  correlation_id: correlación no sensible
```

El backend debe:

1. Validar TLS/mTLS del canal interno y obtener JWKS desde una URL configurada o una clave pública versionada; nunca aceptar una clave enviada por el cliente.
2. Verificar firma, `kid`, algoritmo, issuer, audience, `exp`, `nbf`, `iat`, TTL máximo, `sub`, `participant_id`, `account_id` y scope.
3. Resolver `sub` contra `users.id` y comprobar usuario ACTIVO/BLOCKED, participante vigente y correspondencia `participant.user_id`; no confiar en roles o email del token.
4. Reejecutar `AccountAuthorizationService.requireActiveMemberForActiveAccount(accountId, participantId)` para cada consulta. El `account_id` del path y del claim deben coincidir.
5. Rechazar headers duplicados, tokens con `alg=none`, HS256, `kid` desconocido, claims ausentes, TTL excesivo, issuer incorrecto o participante de otra cuenta.
6. Crear el `CurrentUser` delegado sólo después de todas las comprobaciones; nunca convertir la delegación en un usuario administrador.

Para EF-20A, que sólo lee, `jti` se registra en el `correlationId` y la protección contra replay se basa en TLS/mTLS, TTL máximo de 60 segundos, no reutilización del token OAuth y validación de estado actual. No se marcará cada lectura como one-shot, porque los reintentos legítimos y varias consultas del mismo usuario romperían el cliente. Para EF-20B, toda operación de escritura exigirá además un nonce de un solo uso respaldado por el mecanismo de idempotencia transaccional existente; una repetición devolverá replay controlado o `409`, nunca otro movimiento.

La clave privada de MCP vive únicamente en el servidor MCP, fuera de la imagen y con rotación (`kid` nuevo, solapamiento de claves y retirada posterior). El backend sólo recibe/descubre claves públicas. No habrá secreto HS256 compartido entre MCP y backend ni credencial administrativa común.

### 14.6 Versionado y CI del servidor MCP

El servidor debe versionarse en un repositorio independiente `easy-finance-mcp`, no dentro de backend ni frontend, porque tiene ciclo de despliegue, dependencias y rollback propios. Durante esta revisión permanece en `EF-20/mcp-server` como fuente de trabajo; su traslado a repositorio requiere aprobación.

CI obligatorio para cada PR:

- `npm ci --ignore-scripts` y `npm test`.
- Pruebas de discovery, CIMD/DCR o cliente pre-registrado, PKCE, issuer/audience/scopes, revocación, rate limiting, aislamiento entre cuentas y ausencia de token passthrough.
- Pruebas del verificador backend con firmas válidas, `kid` rotado, algoritmo rechazado, issuer/audience incorrectos, expiración, participante/cuenta incompatibles y replay.
- Paridad REST/MCP con PostgreSQL/Testcontainers o backend aislado; nunca con PostgreSQL de producción.
- `npm audit` según política, análisis de secretos, SBOM y escaneo de imagen Docker.
- Build reproducible de imagen sin despliegue; DEP-01 y publicación requieren aprobación posterior.

CI no debe contener credenciales OAuth reales, claves privadas de delegación ni tokens de usuarios. Los proveedores OAuth se simulan con un issuer efímero o un entorno aislado.

### 14.7 Decisión pendiente final

La recomendación requiere aprobar explícitamente:

- operación de Keycloak autogestionado y su base/backup;
- desarrollo del User Storage SPI read-only;
- hostname HTTPS y modo de registro MCP (CIMD, DCR o cliente pre-registrado);
- formato de JWKS y canal mTLS entre MCP y backend;
- política de revocación/introspection y TTL;
- creación del repositorio independiente `easy-finance-mcp`.

No se implementó esta arquitectura, no se contrató ningún proveedor, no se realizaron commits ni se modificó producción. Estado: **diseño de autenticación detenido para aprobación**.
