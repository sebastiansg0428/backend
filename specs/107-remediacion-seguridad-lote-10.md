---
id: SEC-107
title: Remediación de seguridad multipart e idempotencia, lote 10
status: completed
risk: high
repositories:
  - backend
---

# Contexto

La auditoría `backend-run-1` identificó dos superficies relacionadas con
estructuras multipart controladas por el solicitante:

- `X-379858b03c`: `documentos_respuesta` puede llegar como una estructura no
  textual y ser convertida implícitamente a texto antes de `JSON.parse` en
  `entregas-respuesta.js`.
- `X-5680ada9c0`: un array multipart disperso podría alcanzar el cálculo de
  huella de idempotencia en `idempotencia.js` y provocar una serialización
  costosa.

El control de índice multipart finito ya existe en `SEC-097` mediante
`fieldArrayIndexLimit: 1000` dentro de `opcionesCargaPdf`. Este lote no debe
duplicar ni reemplazar ese control; debe verificarlo en el flujo de
radicación y cerrar la validación defensiva que aún falta en entregas.

# Objetivo

Rechazar estructuras multipart no textuales antes de analizarlas como JSON y
demostrar que los índices dispersos son rechazados por Multer antes de llegar
al cálculo de idempotencia, sin cambiar los contratos válidos ni crear datos
parciales.

# Hallazgos cubiertos

- `X-379858b03c` — validación de `documentos_respuesta` antes de `JSON.parse`.
- `X-5680ada9c0` — regresión del límite de índices dispersos y del rechazo
  temprano durante radicación con `Idempotency-Key`.

# Alcance

- En `entregas-respuesta.js`, exigir que `documentos_respuesta` sea una cadena
  antes de llamar a `JSON.parse`.
- Mantener la validación existente de máximo cinco documentos, identificadores
  seguros, SHA-256 y claves únicas.
- Conservar `opcionesCargaPdf.limits.fieldArrayIndexLimit` en 1000 y verificar
  que se aplique tanto a radicación como a respuestas y entregas.
- Agregar pruebas que envíen un índice extremo y una estructura no textual.
- Confirmar que el rechazo ocurra antes de `huellaSolicitud`, la reserva de
  idempotencia, la transacción de negocio y la creación del radicado.
- Mantener los mensajes públicos de carga o selección inválida sin exponer
  estructuras internas, rutas ni detalles de implementación.

# Fuera de alcance

- No cambiar URLs, nombres de campos, `Idempotency-Key` ni respuestas exitosas.
- No modificar el límite ya aprobado de cinco archivos, 10 MB, 32 campos y
  40 partes.
- No cambiar el valor de `fieldArrayIndexLimit` sin una nueva decisión de
  seguridad y pruebas de compatibilidad.
- No modificar migraciones, tablas, datos existentes ni reportes externos de
  auditoría.
- No incluir en este lote los permisos de globales, el portal, el seguimiento
  general ni el historial general.

# Contrato y reglas

- `documentos_respuesta` debe ser una cadena antes de analizarse. Si no lo es,
  la solicitud responde `400` con `Seleccion de documentos invalida.` y no se
  ejecuta `JSON.parse`.
- Una cadena JSON válida conserva el contrato actual y solo puede representar
  hasta cinco documentos con `id` entero seguro y `sha256` hexadecimal de 64
  caracteres.
- Un índice multipart superior a 1000 recibe un error 4xx de carga antes de
  ejecutar la lógica de negocio.
- Una radicación rechazada por estructura multipart no crea radicado,
  documentos, historial ni reserva de idempotencia, y elimina los archivos
  temporales que hayan sido escritos.
- Una `Idempotency-Key` válida continúa produciendo replay para los mismos
  datos y `409` para datos distintos después de superar la validación de carga.

# Criterios de aceptación

- `JSON.parse` no recibe arrays, objetos ni otros tipos provenientes de
  `documentos_respuesta`.
- El índice extremo es rechazado de forma acotada y no bloquea el proceso ni
  genera una serialización dispersa en `huellaSolicitud`.
- La radicación normal con hasta cinco PDFs continúa funcionando.
- Las entregas normales con selección válida de documentos continúan
  funcionando.
- Los rechazos no abren una transacción de negocio ni escriben datos.
- Las pruebas no utilizan producción y, cuando requieren MySQL, usan una base
  temporal `ventanilla_*`.

# Plan de pruebas

- Prueba unitaria de rechazo de `documentos_respuesta` no textual antes de
  `JSON.parse`.
- Prueba de configuración y flujo HTTP con un índice multipart extremo.
- Prueba de radicación con `Idempotency-Key` que confirme rechazo temprano,
  ausencia de reserva y ausencia de radicado.
- Regresiones de radicación, respuesta y entrega válidas.
- `node --check entregas-respuesta.js`, `node --check pdf-adjuntos.js` y
  `node --check server.js`.
- `npm test`, `npm run test:loopback`, `npm run test:mysql` sobre base aislada,
  `npm run specs:check` y `git diff --check`.
- Revisión manual de seguridad con una cuenta autorizada y fixtures aislados,
  sin enviar índices extremos contra producción.

# Riesgos y decisión pendiente

La corrección mínima recomendada es la comprobación de tipo antes de
`JSON.parse`, acompañada de regresiones sobre el límite ya existente. Si las
pruebas muestran que el tamaño textual permitido por Multer no es suficiente
para mantener acotado el análisis JSON, se deberá aprobar por separado un
límite explícito de bytes para `documentos_respuesta`; no se inventa ese límite
en este lote.

# Evidencia de ejecución

- `entregas-respuesta.js`, `test/entregas.test.js` y `test/adjuntos.test.js`
  fueron modificados únicamente para aplicar la validación de tipo y cubrir
  el rechazo temprano con `Idempotency-Key`.
- `node --check entregas-respuesta.js`, `node --check pdf-adjuntos.js`,
  `node --check server.js`, `node --check test/entregas.test.js` y
  `node --check test/adjuntos.test.js`: aprobados.
- Pruebas dirigidas ejecutadas con `NODE_ENV=test` y
  `DB_NAME=ventanilla_sec107_test`: 58 aprobadas, 0 fallidas y 0 omitidas.
  La base se indicó explícitamente como temporal y no se ejecutaron pruebas
  MySQL de integración.
- `npm run test:loopback`: aprobado en `127.0.0.1`.
- `npm run specs:check`: 0 errores; permanecen advertencias legacy existentes.
- `git diff --check`: aprobado.
- La suite general `npm test` terminó con 325 aprobadas, 13 omitidas y 0
  fallidas. Su corrida inicial utilizó `NODE_ENV=development` con la
  configuración local predeterminada, por lo que ese resultado se conserva
  como evidencia funcional de regresión, pero no como evidencia de aislamiento
  de base de datos.

## Revisión manual

El 17 de diciembre de 2026 se verificó en entorno local, sin producción, con
sesiones autenticadas de Administrador y Ventanilla:

- La solicitud multipart con el campo `x[4294967294]` respondió `400`.
- La respuesta mostró únicamente el mensaje genérico sobre campos y límites.
- La solicitud incluyó `Idempotency-Key` y no permitió avanzar a la lógica de
  creación del radicado.
- La bandeja no mostró un radicado nuevo derivado de la prueba.
- No se observaron rutas físicas, tokens, consultas SQL ni datos sensibles en
  la respuesta.

Las capturas aportadas muestran explícitamente la sesión de Administrador y la
respuesta genérica. El resultado equivalente de Ventanilla fue reportado
durante la misma revisión.

La carga válida y el rechazo temprano también quedaron cubiertos por las
pruebas automatizadas dirigidas, que terminaron con 58 aprobadas y 0 fallidas.
La implementación, las pruebas y la revisión humana quedan completadas.

# Rollback

Revertir la comprobación, las pruebas y esta spec. No requiere migración,
transformación de datos ni limpieza de una base.
