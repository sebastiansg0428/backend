---
id: SEC-112
title: Remediación de auditoría, consulta agrupada, cola de conexiones y caché de PDF, lote 13
status: completed
risk: medium
repositories:
  - backend
  - frontend
---

# Contexto

La auditoría `backend-run-2-delta` y el inventario de remediación del
2026-12-21 dejaron sin spec tres hallazgos medios y un defecto funcional:

- `X-b3c44d3917`: corregir la dependencia responsable de un global siempre
  responde `500`, porque el evento `dependencia_responsable_corregida` no está
  en `EVENTOS_RADICADO` y la transacción se revierte.
- `X-d2fd8fa3b4`: la presentación agrupada de radicados ejecuta el `SELECT`
  sin límite y agrupa todas las filas en memoria antes de paginar.
- `F-f9c59b9f20` (condicional): `queueLimit: 0` deja ilimitada la cola de
  espera del pool MySQL.
- `X-b2b7d19cd3` y `F-8d1a938c4a` (condicionales): las descargas autenticadas
  de PDF no envían `Cache-Control: private, no-store`; un proxy o CDN
  compartido podría reutilizarlas.

# Objetivo

Hacer que la corrección de dependencia responsable funcione y quede auditada,
paginar la vista agrupada en SQL sin cambiar su resultado, acotar la cola del
pool con un rechazo `503` controlado e impedir el almacenamiento compartido de
los PDF autenticados.

# Alcance

- Agregar `dependencia_responsable_corregida` a `EVENTOS_RADICADO` y su
  etiqueta en el historial de `ConsultaRadicados.jsx`.
- Paginar la presentación agrupada: total con `COUNT(DISTINCT
  r.numero_radicado)`, claves de la página con `GROUP BY`, orden equivalente y
  `LIMIT ? OFFSET ?`, y después las filas de esas claves.
- Configurar `queueLimit: 50` (cinco veces `connectionLimit`) y responder `503`
  cuando el pool rechaza por cola llena.
- Enviar `Cache-Control: private, no-store` y `X-Content-Type-Options: nosniff`
  en `/uploads`, en la descarga de documentos de respuestas internas y en la de
  evidencias de entrega.

# Exclusiones

- No modificar migraciones, esquemas ni datos existentes:
  `historial_radicado.event_type` es `VARCHAR(80)`.
- No cambiar rutas, payloads, permisos, filtros, el orden de la consulta ni la
  forma de su respuesta.
- No resolver los hallazgos bajos del inventario; quedan para otro lote.
- No modificar los informes externos de auditoría.

# Contrato y reglas

- La corrección de dependencia responsable conserva sus validaciones,
  revalidación de cuenta y códigos (`403`, `404`, `409`, `422`); el caso válido
  responde `200` y registra un evento con valor anterior y nuevo.
- La vista agrupada devuelve los mismos grupos, asignaciones, orden, `total`,
  `paginas` y `has_more` que la implementación anterior para los mismos datos.
  Cada grupo incluye solo las filas que cumplen el filtro, como antes.
- El orden de grupos es `COALESCE(r.fecha_hora_recepcion, r.fecha_creacion)
  DESC, r.numero_radicado DESC`, equivalente a la primera aparición de cada
  radicado bajo el `ORDER BY` vigente.
- Un rechazo del pool por cola llena (`Queue limit reached.`) responde `503`
  con un mensaje público genérico, sin detalles internos.
- Las descargas protegidas no envían `Cache-Control: public`; desactivan el
  valor por defecto de `express.static` y `sendFile`.

# Criterios de aceptación

- `EVENTOS_RADICADO` acepta `dependencia_responsable_corregida`.
- Corregir la dependencia responsable de un global sin respuesta devuelve
  `200` y registra el evento.
- La vista agrupada usa `LIMIT`/`OFFSET` y conserva el resultado anterior en la
  primera página, las siguientes y los totales.
- El pool se crea con `queueLimit: 50` y el error de cola llena se traduce a
  `503`.
- `/uploads`, documentos de respuestas internas y evidencias de entrega
  responden con `Cache-Control: private, no-store` y `nosniff`.

# Plan de pruebas

- Unitarias: catálogo de eventos, configuración del pool, traducción a `503`,
  consulta agrupada con SQL simulado y cabeceras de `/uploads`.
- MySQL aisladas: corrección de dependencia responsable, equivalencia de la
  vista agrupada y cabeceras de descargas de respuestas internas y evidencias.
- Frontend: prueba de `ConsultaRadicados` y `npm run build`.
- `node --check`, `npm test`, `npm run test:loopback`, `npm run test:mysql`,
  `npm run specs:check` y `git diff --check`.

# Rollback

Revertir código, pruebas, spec y entrada del índice. No requiere migración ni
transformación de datos.

# Evidencia de verificación — 2026-12-21

- Implementación: `audit-log.js`, `consulta-radicados.js` (rama agrupada),
  `db.js`, `server.js` (manejador global con `503` y `Retry-After: 5`;
  `/uploads`), `pdf-adjuntos.js` (`CABECERAS_DESCARGA_PRIVADA`),
  `respuestas-internas.js`, `entregas-respuesta.js` y
  `ventanilla/src/paginas/ConsultaRadicados.jsx`.
- El orden de grupos se calcula con `MAX(COALESCE(...))` agrupando por
  `numero_radicado`; como la fecha pertenece al radicado, equivale al orden
  del contrato.
- Pruebas nuevas o ampliadas: `test/dependencia-responsable.test.js`,
  `test/cola-conexiones.test.js`, `test/consulta-paginada.test.js`,
  `test/documentos-acceso.test.js`, `test/consulta-mysql.test.js`,
  `test/traslados-mysql.test.js` y `tests/react/ConsultaRadicados.test.jsx`.
- La regresión del evento falla con `500` si se retira el evento del catálogo
  y pasa con la corrección.
- Resultados: `node --check` aprobado; `npm test` 350 aprobadas, 13 omitidas
  (requieren MariaDB), 0 fallidas; `npm run test:loopback` aprobado;
  `npm run specs:check` aprobado; `git diff --check` aprobado en ambos
  repositorios; React `ConsultaRadicados` 139 aprobadas; `npm run build`
  aprobado.
- `npm run test:mysql` en la instancia dedicada `127.0.0.1:3307`: 53
  aprobadas, 0 omitidas, 0 fallidas. Incluye la equivalencia de la vista
  agrupada paginada (7 páginas de 5 contra una página de 100), dos
  correcciones de responsable auditadas y las cabeceras de `/uploads`,
  documentos internos y evidencias. Sin bases ni carpetas temporales
  remanentes.
- Revisión humana del responsable — 2026-12-22: aprobada en la aplicación local.
  Confirmó la corrección de responsable y su evento en el historial, la
  paginación (77 radicados en 4 páginas, sin repetidos observados) y las
  cabeceras `private, no-store` y `nosniff` en un PDF de respuesta. El valor
  `queueLimit: 50` se comprobó leyendo `db.js`.
- Observación fuera de alcance, anterior a esta spec: en la vista agrupada los
  indicadores «Críticos» y «Registrados hoy» cuentan asignaciones por
  dependencia, mientras que «Total» cuenta radicados.
