---
id: SEC-109
title: Remediación de seguridad de idempotencia, dependencias, migraciones y términos, lote 12
status: completed
risk: high
repositories:
  - backend
  - frontend
---

# Contexto

La revisión de los pendientes de `backend-run-1` dejó cuatro superficies:

- `F-855b5ff1fe`: los intentos de idempotencia confirmados no tienen retención.
- `X-9a72e18901`: la activación de una dependencia puede competir con la
  creación de un radicado global.
- `F-1356a735b9`: las migraciones históricas 032 y 034 definen columnas de
  radicado incompatibles con el tipo vigente de `radicados.numero_radicado`.
- `X-27b86dc432`: la consulta de términos legales expone historial y futuras
  vigencias al público.

# Objetivo

Conservar el replay seguro durante 24 horas, serializar el catálogo de
dependencias frente a radicaciones globales, hacer compatibles los esquemas
históricos del portal y limitar los términos públicos a la vigencia actual.

# Decisiones confirmadas

## Idempotencia

- La retención es de 24 horas desde `creado_en`.
- Una clave confirmada con más de 24 horas se trata como una operación nueva.
- Exactamente a las 24 horas el resultado confirmado todavía se puede repetir;
  replay y limpieza usan el mismo límite estricto.
- La limpieza solo borra filas vencidas con `respuesta_json IS NOT NULL`.
- Nunca se eliminan ni modifican intentos en curso (`respuesta_json IS NULL`).
- Dentro de la ventana se conserva el replay del mismo radicado.
- El frontend no debe reciclar claves entre sesiones ni radicaciones.

## Términos legales

- El público recibe solo términos con:
  `vigente_desde <= hoy` y
  (`vigente_hasta IS NULL` o `vigente_hasta >= hoy`).
- El administrador, autenticado mediante `protegerAdministracion`, puede
  consultar el historial completo, incluidas futuras vigencias.
- No se agrega migración de términos.
- La ruta y la forma general de la respuesta permanecen compatibles.

# Alcance técnico

- Añadir limpieza acotada y comparación de antigüedad a idempotencia.
- Agregar el índice necesario para la retención sin modificar datos reales.
- Bloquear todo el catálogo de dependencias antes de mutar dependencias o
  insertar asignaciones de un radicado global.
- Revalidar las dependencias activas dentro de la transacción de radicación.
- Añadir una migración de compatibilidad para que las columnas portal que
  referencian `radicados.numero_radicado` adopten su tipo, charset y colación.
- Filtrar términos públicos por fecha de Bogotá y proteger el historial
  administrativo.

# Fuera de alcance

- No ejecutar la auditoría incremental `backend-run-2-delta`.
- No modificar ni recalcular fotografías históricas de `radicado_terminos`.
- No modificar migraciones históricas ya aplicadas; la compatibilidad se
  resolverá con migraciones nuevas y repetibles.
- No cambiar rutas ni la forma base de las respuestas HTTP.
- No reciclar claves desde el backend ni cambiar permisos de radicación.
- No persistir claves de idempotencia en `localStorage`, cookies ni URL.

# Criterios de aceptación

- El mismo intento confirmado dentro de 24 horas devuelve el mismo radicado.
- Un intento confirmado vencido puede reservarse nuevamente.
- Exactamente a las 24 horas el intento confirmado conserva replay.
- Una reserva en curso nunca es eliminada por la limpieza.
- La creación global y la activación de una dependencia no dejan un global sin
  asignación a una dependencia que quedó activa después de la carrera.
- Las operaciones concurrentes de catálogo y radicación terminan sin duplicados
  ni asignaciones parciales.
- Las migraciones históricas y limpias terminan con columnas portal compatibles
  con `radicados.numero_radicado`.
- El público no recibe términos históricos ni futuros.
- El administrador recibe vigentes, históricos y futuros con autorización.
- El frontend conserva la consulta del término vigente.

# Plan de pruebas

- Unitarias de antigüedad, replay, limpieza y reservas concurrentes.
- MySQL aisladas de retención, índice y carrera global.
- Pruebas de términos para público, roles autenticados y administrador.
- Pruebas de migración limpia e histórica, incluyendo repetición y verificación
  posterior.
- `node --check` de archivos modificados.
- `npm test`, `npm run test:mysql`, `npm run test:loopback`,
  `npm run specs:check` y `git diff --check`.
- `ventanilla`: `npm run test:react -- tests/react/idempotencia.test.js
  tests/react/Radicacion.test.jsx tests/react/PortalCiudadano.test.jsx` y
  `npm run build`.

# Rollback

Revertir código, pruebas, spec, índice y migraciones nuevas. No requiere
transformar ni eliminar datos productivos. La migración de compatibilidad solo
modifica definición de columnas y conserva sus valores.

# Evidencia de verificación

## Verificación de cierre — 2026-12-21

Ejecutada sobre el commit `06eb323` más los cambios locales del lote (límite
exacto de 24 horas, limpieza, migraciones 037/038 e instancia MariaDB local
exclusiva para pruebas). Las pruebas MySQL usaron una instancia MariaDB 11.8
dedicada, ligada solo a `127.0.0.1:3307`, con carpeta de datos propia y usuario
`ventanilla_test_runner`. No se usaron `ventanilla_unica`, XAMPP ni el servicio
MariaDB general.

- `node --check` de `idempotencia.js`, `db.js`, `server.js`,
  `scripts/run-tests.cjs`, `scripts/probar-migraciones-portal-aislado.js` y
  `test-support/*.cjs`: aprobado.
- `npm test` con `NODE_ENV=development`: 345 aprobadas, 13 omitidas (requieren
  MariaDB) y 0 fallidas. Incluye las regresiones de límite exacto de 24 horas,
  limpieza por lote, reserva tras vencimiento y conservación de reservas en
  curso (`test/idempotencia.test.js`), y el índice de la migración 037.
- `npm run test:mysql`: 53 aprobadas, 0 omitidas y 0 fallidas en 12 archivos.
- `npm run test:migraciones:portal:aislado`: rutas limpia (000–031–035) y
  legada (000–031–032–034–037–038–035) aplicadas y verificadas; se eliminaron
  únicamente las dos bases temporales de la ejecución.
- Tras la ejecución no quedaron bases `ventanilla_*` ni carpetas temporales.
- `npm run test:loopback`: aprobado.
- `ventanilla`: pruebas React de idempotencia, radicación y portal: 61
  aprobadas; `npm run build`: aprobado.
- `npm run specs:check`: 0 errores y 0 advertencias.
- `git diff --check`: aprobado.
- Documentación conciliada (`AGENTS.md`, `README.md`, `TESTING.md` y
  `migrations/LEEME.md`): revisada y aprobada por el responsable.

**Reducción de cobertura conocida (fuera de los criterios de esta spec).** Al
pasar `test/integridad-mysql.test.js` a un esquema creado desde migraciones, la
prueba MySQL de la migración 024 dejó de ejecutar sobre el motor real cinco
subpruebas: aborto antes del primer DDL por incompatibilidad, fallo DDL
parcial, verificación de solo lectura con conservación de filas, rechazo de
todos los casos incompatibles por el motor e inserciones concurrentes. La
concurrencia y parte de los rechazos siguen cubiertos en la prueba MySQL actual;
los demás casos lo están en `test/integridad-migracion.test.js` con SQL
simulado. Por eso el total MySQL baja de 59 a 53. Restaurar esos casos sobre
MariaDB real queda como tarea separada, aceptada por el responsable.

## Evidencia histórica — 2026-12-17

Corresponde a la aceptación anterior a la regresión del límite exacto de 24
horas y de la cobertura directa de limpieza. La auditoría incremental
`backend-run-2-delta` observó 022 antes de esas adiciones, mientras el checkout
actual contiene 037/038. La ruta limpia omite 032–034; la ruta histórica
requiere 038. 032/034 mantienen sus definiciones históricas incompatibles si se
ejecutan directamente sobre el esquema limpio; la ruta soportada las omite o
repara el esquema histórico con 038. La retención implementada es oportunista y
acotada por lote, no un proceso programado de borrado.

- `node --check` de los archivos backend y scripts modificados: aprobado.
- `npm test` con `NODE_ENV=development`: 330 aprobadas, 13 omitidas y 0
  fallidas.
- `npm run test:mysql` con bases temporales aisladas: 59 aprobadas, 0 omitidas
  y 0 fallidas.
- `npm run test:migraciones:portal:aislado`: rutas limpia y legada aplicadas y
  verificadas; se eliminaron únicamente las bases temporales de la ejecución.
- `npm run test:loopback`: aprobado.
- Pruebas React dirigidas de idempotencia, radicación y portal: 61 aprobadas.
- `npm run build`: aprobado.
- `npm run specs:check`: 0 errores; conserva advertencias legacy preexistentes.
- `git diff --check`: aprobado.
- Verificación manual del contrato de términos:
  - `funcionario`: sesión confirmada con rol real `funcionario`, respuesta HTTP
    `200`, 12 términos recibidos y 0 términos fuera de vigencia; los términos
    vencidos con IDs `18` y `3` quedaron excluidos después de reiniciar el
    backend para cargar la implementación vigente.
  - `administrador`: respuesta HTTP `200` desde `catalogos.html`, con acceso a
    los términos legales del historial administrativo.
- No se ejecutó `backend-run-2-delta`, conforme al fuera de alcance.

# Cierre y siguiente paso

SEC-109/Lote 12 queda cerrado el 2026-12-21: las regresiones del límite exacto
de 24 horas y de la limpieza, la verificación aislada de las rutas MySQL y la
revisión humana de la documentación conciliada fueron aprobadas.

Pendientes fuera de este lote:

- Restaurar sobre MariaDB real las subpruebas de incompatibilidad de la
  migración 024 descritas en la evidencia de cierre.
- Adaptar `scripts/medir-consulta.js`, que conserva un contrato ligado a
  `ventanilla_unica_test`, antes de volver a autorizarlo.
- No usar la auditoría incremental anterior como evidencia del estado actual
  de 037/038; una auditoría nueva debe observar el código vigente.
