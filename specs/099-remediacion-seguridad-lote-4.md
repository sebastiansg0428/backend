---
id: SEC-099
title: Remediación de seguridad del backend, lote 4
status: completed
risk: medium
repositories:
  - backend
---

# Objetivo

Impedir que un funcionario asignado a un radicado global consulte los estados,
dependencias, actores o actuaciones de otras dependencias.

# Alcance

- Limitar `seguimiento-global` al alcance de la dependencia del funcionario.
- Limitar `historial` a la asignación propia cuando el radicado sea global.
- Mantener el acceso completo para Administrador y Ventanilla.
- Mantener para la dependencia responsable el contenido autorizado por las
  reglas existentes, sin ampliar el acceso a otras asignaciones.
- Conservar el contrato y el acceso vigentes para radicados no globales.

# Política de autorización aprobada

- Administrador y Ventanilla reciben todas las asignaciones, el resumen global
  completo y el historial completo.
- Un funcionario recibe únicamente su fila de `radicado_dependencias`, el
  estado global seguro y la existencia de respuesta.
- Un funcionario responsable conserva `contenido_respuesta_visible` y el acceso
  posterior ya autorizado a la respuesta, pero no recibe asignaciones ajenas.
- Un funcionario no responsable no recibe nombres, estados detallados,
  identificadores de asignación ni eventos de historial de otras dependencias.
- El historial de un global para cualquier funcionario se filtra por su propia
  `radicado_dependencia_id`; los eventos globales sin asignación no se exponen
  por esta ruta.
- Un funcionario sin asignación válida recibe `404` sin consultar datos ajenos.

# Exclusiones

- No se modifican migraciones, datos históricos ni estados de negocio.
- No se cambia la autorización de Administrador, Ventanilla ni de radicados
  individuales.
- No se modifica el seguimiento de alertas ni la presentación agrupada ya
  restringida a roles administrativos.
- No se modifican `FINAL-REPORT.md` ni `FINDINGS-DETAIL.md`.

# Criterios de aceptación

- Un Administrador y Ventanilla conservan el seguimiento e historial completos.
- El funcionario responsable recibe únicamente su asignación y puede consultar
  el contenido autorizado de su respuesta.
- El funcionario no responsable recibe únicamente su asignación y el estado
  global seguro; no recibe estados, nombres ni actores de otras dependencias.
- Las respuestas del historial no incluyen IP ni sesión.
- Radicados individuales mantienen sus respuestas actuales.
- Las pruebas usan únicamente fixtures o bases temporales aisladas.

# Verificación

- Prueba MySQL aislada con un global de dos dependencias y dos funcionarios.
- Pruebas de regresión para `seguimiento-global` e `historial`.
- `node --check server.js`.
- `npm test`, `npm run test:mysql`, `npm run test:loopback` y
  `npm run specs:check`.

# Rollback

Revertir el código, las pruebas y esta spec; no requiere migraciones ni
transformación de datos.

# Revisión manual

El 14 de diciembre de 2026 se verificó en entorno local con el radicado
`RAD-20261214-0078`:

- Administrador y Ventanilla recibieron las 24 asignaciones y el historial
  completo.
- SEDAM recibió únicamente su asignación, con `alcance: propio` y
  `contenido_respuesta_visible: false`.
- Planeación recibió únicamente su asignación y conservó el contenido
  autorizado de la respuesta.
- El historial de SEDAM mostró únicamente sus eventos; el de Planeación mostró
  únicamente sus eventos.
- La dependencia no responsable recibió `403` para el contenido de respuesta y
  el resumen solo indicó que la respuesta estaba disponible.
- Un radicado individual propio conservó `200` y su historial; un radicado
  individual ajeno respondió `404`.
- La paginación del historial no permitió ampliar el alcance.

No se observaron datos de IP ni de sesión en las respuestas del historial.
