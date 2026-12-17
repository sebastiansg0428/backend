---
id: SEC-106
title: Remediación de seguridad del backend, lote 9
status: completed
risk: medium
repositories:
  - backend
  - ventanilla
---

# Contexto

La auditoría `backend-run-1` identificó dos superficies de agotamiento de
recursos por paginación:

- `F-4f21b8aa38`: los listados heredados de radicados y alertas materializan
  resultados sin límite cuando falta `pagina`.
- `F-024ced7f09`: traslados y respuestas internas aceptan páginas extremas que
  generan `OFFSET` costosos.

La revisión del frontend encontró llamadas legacy a `/api/radicados` y
`/api/alertas` sin paginación. Las vistas React actuales ya envían `pagina`.

# Objetivo

Exigir paginación explícita en los listados afectados y rechazar tamaños o
desplazamientos que superen un presupuesto seguro, evitando consultas
ilimitadas o escaneos extremos sin romper el contrato normal de las páginas
válidas.

# Alcance

- Exigir `pagina` en `/api/radicados` y `/api/alertas`.
- Exigir `pagina` en `/api/traslados` y `/api/respuestas-internas`.
- Limitar el tamaño público de página a 100 registros.
- Limitar el `OFFSET` calculado a 10.000 filas.
- Responder `422` cuando falte `pagina`, el tamaño exceda el máximo o el
  `OFFSET` sea extremo.
- Actualizar las llamadas legacy del frontend que consultan radicados y alertas.
- Agregar pruebas backend y verificar las llamadas del frontend.

# Fuera de alcance

- No modificar permisos, filtros, orden, nombres de campos ni la respuesta
  exitosa de una página válida.
- No modificar la paginación interna acotada del Lote 8.
- No migrar ni transformar datos.
- No reemplazar la paginación pública por cursores en este lote.
- No modificar páginas legacy distintas de las dos llamadas que omiten
  `pagina`.

# Contrato

- `pagina` es obligatoria en los cuatro listados.
- `pagina` debe ser un entero positivo.
- `limite` mantiene un máximo de 100 en radicados y alertas.
- El tamaño fijo de traslados y respuestas internas continúa siendo 25.
- Una consulta sin `pagina` responde `422` con:
  `La consulta requiere el parámetro pagina.`
- Una consulta que supera el desplazamiento permitido responde `422` con un
  mensaje seguro que solicita una página menor o filtros más específicos.
- Una consulta con tamaño superior a 100 responde `422`.
- Entradas malformadas, como `pagina=0` o texto no numérico, conservan
  `400`.

# Criterios de aceptación

- Ninguna ruta afectada ejecuta un listado heredado cuando falta `pagina`.
- Ninguna ruta afectada acepta un `OFFSET` superior a 10.000.
- No se materializan todos los radicados o alertas por omisión de paginación.
- Las páginas válidas conservan campos, orden, permisos y resultados.
- Las vistas React y legacy no llaman los listados afectados sin `pagina`.
- Las pruebas usan fixtures o bases temporales aisladas.

# Plan de pruebas

- Pruebas unitarias de la política de paginación.
- Pruebas HTTP de `422` sin `pagina`, tamaño excesivo y `OFFSET` extremo.
- Regresiones de permisos y páginas válidas.
- Búsqueda estática de llamadas frontend.
- `node --check` de archivos modificados.
- `npm test`, `npm run specs:check` y `git diff --check`.
- `npm run test:react` para los componentes frontend afectados.

# Rollback

Revertir el helper, las validaciones, las pruebas, las llamadas legacy y esta
spec. No requiere migración ni transformación de datos.

# Decisiones

Se adopta la opción recomendada: exigir `pagina` y responder `422` para
consultas ausentes o excesivas. El límite elegido es 100 registros por página
y un `OFFSET` máximo de 10.000 filas.

# Evidencia de ejecución

- Backend: `npm test` terminó con 324 pruebas aprobadas, 13 omitidas y 0
  fallidas.
- Frontend React: `npm run test:react` terminó con 442 de 442 pruebas
  aprobadas.
- Frontend legacy: 39 de 39 pruebas aprobadas.
- Pruebas visuales: `npm run test:visual` terminó con 80 de 80 casos
  aprobados.
- Build, lint CSS, `node --check`, `npm run specs:check` y `git diff --check`
  fueron aprobados.
- Las llamadas legacy de radicados y alertas fueron actualizadas para enviar
  `pagina`.

## Revisión manual

El 17 de diciembre de 2026 se verificó en entorno local, sin producción, con
una sesión autenticada de un funcionario de Planeación:

- `GET /api/radicados` respondió `422`.
- `GET /api/alertas` respondió `422`.
- `GET /api/traslados` respondió `422`.
- `GET /api/respuestas-internas` respondió `422`.

En los cuatro casos la respuesta indicó que la consulta requiere el parámetro
`pagina` y no devolvió un listado. Esta comprobación confirma manualmente la
obligatoriedad de la paginación; los límites de tamaño, `OFFSET`, permisos y
compatibilidad de páginas válidas permanecen respaldados por las pruebas
automatizadas indicadas arriba.

Las pruebas MySQL o de integración omitidas por disponibilidad del entorno
permanecen clasificadas como omitidas y no se presentan como aprobadas.
