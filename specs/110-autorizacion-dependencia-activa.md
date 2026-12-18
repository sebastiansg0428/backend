---
id: SEC-110
title: Autorización por dependencia activa
status: completed
risk: high
repositories:
  - backend
---

# Contexto y objetivo

La auditoría `backend-run-2-delta` reportó `X-6bfab9baa6`,
`X-9a09974838`, `X-c1c9a0414d` y `X-1aadfb9a8b`: la desactivación de una
dependencia no impide iniciar sesión, conservar sesiones ya emitidas, consultar
radicados y respuestas ni reimprimir el PIN de acceso al portal.

Exigir que la dependencia asignada al funcionario permanezca activa al iniciar
sesión, autenticar cada petición y autorizar operaciones; una operación sensible
iniciada antes de la inactivación no debe confirmar cambios después de ella.

# Relación con specs existentes

- SEC-101 continúa siendo la regla para validar cuenta, rol y asignación dentro
  de transacciones de radicación. SEC-110 agrega la condición
  `dependencias.activo = 1`; no altera ni reescribe SEC-101.
- SEC-109 conserva las reglas de catálogo y carreras de radicación global.
  SEC-110 se limita a la vigencia de la dependencia del actor y no cambia sus
  reglas de creación de radicados ni activación de dependencias.
- SEC-108 mantiene sin cambios el ciclo de vida del PIN y la autorización del
  portal público. SEC-110 solo impide que un funcionario de dependencia inactiva
  use la reimpresión administrativa protegida.

# Alcance

- Login y autenticación de sesiones deben exigir dependencia asignada y activa
  a los funcionarios. Administrador y Ventanilla no dependen de una dependencia
  y conservan sus permisos.
- La autorización de lectura, escritura, archivos y reimpresión de PIN debe
  comprobar el estado activo actual, sin cambiar rutas, payloads, respuestas
  exitosas, estados ni el alcance por radicado.
- Las transacciones sensibles deben volver a validar y bloquear la vigencia de
  la dependencia del actor antes de su primera mutación/confirmación. El rechazo
  revierte la transacción y sigue el código HTTP de autorización ya definido
  para la operación.
- Inactivar una dependencia invalida de inmediato las sesiones en memoria de
  sus funcionarios. Las sesiones restantes también deben rechazarse por la
  comprobación en base de datos en cada solicitud.
- No cambiar datos históricos, usuarios asignados, membresías, rutas ni
  contratos públicos. No se requiere migración.

# Contratos y permisos

- Login de funcionario con dependencia inactiva devuelve `403` con mensaje de
  cuenta/configuración no autorizada y no crea sesión.
- Una sesión previa a la inactivación deja de autorizar peticiones. La
  autenticación responde `403` y elimina la sesión; restaurar la dependencia
  no rehabilita un token ya invalidado, se requiere iniciar sesión de nuevo.
- Las verificaciones de radicado mantienen la ocultación de recursos fuera de
  alcance (`404`) y no amplían la lectura de origen, destino o globales.
- Administrador y Ventanilla mantienen acceso actual, incluso cuando existan
  dependencias inactivas.
- La inactivación no elimina ni reasigna usuarios, radicados, respuestas,
  documentos, auditoría ni snapshots históricos.
- No registrar PIN, token, contraseña ni datos personales innecesarios.

# Pruebas y aceptación

- Unitarias y HTTP: login y sesión con dependencia activa/inactiva; roles
  Administrador/Ventanilla; invalidación de token emitido antes de inactivar.
- Autorización de lectura, escritura, descargas y reimpresión PIN para
  dependencia activa e inactiva, conservando contratos existentes.
- Operaciones sensibles: inactivación concurrente antes de confirmar provoca
  rollback, sin cambios parciales ni archivos temporales persistentes.
- MySQL usa exclusivamente base temporal aislada `ventanilla_*`, fixtures
  sintéticos y `SELECT DATABASE()` antes de escribir.
- `node --check` de archivos modificados, `npm test`,
  `npm run test:loopback`, `npm run test:mysql`, `npm run specs:check` y
  `git diff --check`.
- Revisión manual de acceso de Administrador/Ventanilla y de sesión invalidada.
  Esta spec no se marca `completed` hasta completar pruebas y revisión humana.

# Rollback

Revertir los cambios de código, pruebas, esta spec y su entrada del índice. No
requiere migración ni transformación de datos; la dependencia puede reactivarse
por el flujo administrativo existente y los funcionarios deberán iniciar sesión
de nuevo si sus sesiones fueron invalidadas.
