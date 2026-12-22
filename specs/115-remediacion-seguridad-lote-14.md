---
id: SEC-115
title: Remediación de los hallazgos bajos de auditoría, lote 14
status: completed
risk: medium
repositories:
  - backend
  - ventanilla
---

# Contexto

El inventario de remediación deja seis hallazgos bajos sin corregir:

- `F-4dfe1a1285`: el portal revela que existe una respuesta no publicada, contra
  FEAT-092. Lo hacen `respuesta_pendiente_publicacion`, el estado `Respondido` y
  un mensaje distinto al intentar el acuse.
- `X-49ec88749a`: el acceso al portal se registra antes de revalidar el PIN.
- `X-2228232e70` y `X-c5814a36d5`: la radicación puede confirmar una dependencia
  o un trámite desactivados mientras se procesaba.
- `F-d8a63efe2e`: los hashes bcrypt de costo menor que 12 no se actualizan.
- `X-9d5974d2fc`: el límite de login por cuenta usa el correo escrito, no el de
  la cuenta que MySQL considera equivalente.

# Objetivo

Corregir los seis hallazgos sin migraciones ni cambios de permisos.

# Exclusiones

- La publicación sigue siendo manual, con el botón actual, también después de una
  entrega física. Decisión del responsable, 2026-12-22.
- Sin cambios en esquema, datos históricos, `legacy/` ni informes de auditoría.

# Contrato y reglas

- El estado público ya no incluye `respuesta_pendiente_publicacion`. Mientras la
  respuesta no esté publicada, `Respondido` se presenta con el estado anterior a
  la respuesta (`Recibido`, `En trámite` o `Pendiente`); si no se conoce,
  `Recibido`.
- `Entregado` se conserva aunque la respuesta no esté publicada. En ese caso los
  hitos `En trámite` y `Respuesta emitida` figuran completados, pero sin la fecha
  de la respuesta ni sus documentos hasta publicarla. Decisión del responsable,
  2026-12-22.
- El acuse responde el mismo `409` si no hay respuesta o si no está publicada.
- Una respuesta entregada en físico y publicada se puede descargar varias veces;
  la descarga no crea otra entrega y el acuse web responde `409`.
- El evento `acceso` se inserta en la misma transacción que bloquea y revalida la
  versión del PIN. Un acceso rechazado no deja evento.
- La radicación bloquea y revalida, dentro de su transacción, las dependencias
  destino y remitente y el tipo de trámite. Si alguno está inactivo responde
  `422`, revierte y elimina los adjuntos.
- Un login correcto con bcrypt de costo menor que 12 actualiza el hash con la
  misma regla que scrypt. Las otras sesiones de esa cuenta deben iniciar de nuevo.
- El contador de login por cuenta usa el correo guardado cuando la cuenta existe
  y el correo escrito cuando no existe. La respuesta no revela la diferencia.

- La transacción de radicación usa `READ COMMITTED`. Con `REPEATABLE READ`,
  MariaDB 11.8 (`innodb_snapshot_isolation`) rechaza el bloqueo de una fila que
  cambió después de la primera lectura y la API respondería `500`, no `422`.

# Criterios de aceptación

- Cada regla del contrato tiene una prueba que falla sin el cambio, salvo la de
  copia tras entrega física, que protege un comportamiento existente.

# Plan de pruebas

- `test/remediacion-lote-14.test.js`, `test/adjuntos.test.js`,
  `test/passwords.test.js`, `test/portal-externo-mysql.test.js` y
  `test/limites-login-mysql.test.js`.
- `tests/react/PortalCiudadano.test.jsx` y `npm run build`.
- `npm test`, `npm run test:loopback`, `npm run test:mysql`,
  `npm run specs:check` y `git diff --check`.

# Rollback

Revertir código, pruebas, spec e índice en ambos repositorios. No requiere
migración. Los hashes ya actualizados siguen siendo válidos.

# Evidencia de verificación — 2026-12-22

- Las pruebas nuevas unitarias, de radicación, de bcrypt y de React fallaron
  antes del cambio y pasan con él.
- La primera ejecución en MariaDB encontró dos defectos de la implementación que
  las simulaciones no mostraban, ambos `ER_CHECKREAD`: el correo se consultaba
  dentro de la transacción del limitador y la radicación respondía `500` en vez de
  `422`. Se corrigieron en el código.
- `npm test`: 358 aprobadas, 13 omitidas (requieren MariaDB), 0 fallidas.
- Los archivos de `test:mysql`, en `127.0.0.1:3307` y en cuatro grupos simultáneos:
  56 aprobadas, 0 fallidas. Incluyen entrega física, publicación posterior, dos
  descargas y una sola entrega; desactivación durante la radicación; cinco
  radicaciones simultáneas con números distintos; y correos equivalentes.
- React completo: 449 aprobadas. `npm run build`, `npm run test:loopback`,
  `npm run specs:check` y `git diff --check`: aprobados.
- Los restos del fallo inicial (dos bases `ventanilla_login_*` y sus carpetas) se
  eliminaron con autorización. No quedan restos.
- Revisión humana del responsable — 2026-12-22: aprobada con un radicado externo.
  El portal no cambió al responder sin publicar; tras la entrega en persona mostró
  `Entregado` sin PDF; tras publicar permitió dos descargas y siguió existiendo un
  solo registro de entrega. Una sesión vencida respondió `401`.
- Hitos completados tras la entrega, aprobados después de esa revisión: la prueba
  falla sin el cambio y pasa con él. Se repitió todo: `npm test` 359 aprobadas, 13
  omitidas, 0 fallidas; MariaDB 56 aprobadas, 0 fallidas; React 449 aprobadas;
  `npm run build` y `npm run test:loopback` aprobados. El responsable autorizó el
  cierre con estas pruebas, sin otra revisión visual.
