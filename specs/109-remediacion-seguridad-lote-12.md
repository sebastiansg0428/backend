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

SEC-109/Lote 12 queda cerrado: sus cuatro remediaciones, pruebas automáticas y
verificación manual fueron completadas. Las specs que permanecen en estado
`implementing` en el índice corresponden a funcionalidades anteriores o
paralelas y no forman parte de este lote. Deben priorizarse como tareas
separadas antes de iniciar una nueva auditoría de seguridad incremental.
