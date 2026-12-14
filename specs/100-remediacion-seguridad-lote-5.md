---
id: SEC-100
title: Remediación de seguridad del backend, lote 5
status: completed
risk: medium
repositories:
  - backend
---

# Objetivo

Acotar la cantidad de partes multipart no archivo que puede procesar una
solicitud autenticada antes de llegar a la lógica de negocio.

# Alcance

- Aplicar límites compartidos de Multer a los endpoints que reciben PDFs:
  `fields: 32` y `parts: 40`.
- Conservar los límites vigentes de 5 archivos y 10 MB por archivo.
- Rechazar una carga que supere los límites con HTTP 400, sin abrir
  transacciones ni ejecutar la operación de negocio.
- Limpiar los archivos temporales recibidos si Multer alcanzó a almacenarlos
  antes de detectar el exceso.

# Exclusiones

- No modificar URLs, nombres de campos, respuestas exitosas ni contratos de
  idempotencia.
- No modificar la base de datos, migraciones, sesiones ni datos existentes.
- No cambiar `fieldArrayIndexLimit`, que pertenece a SEC-097.
- No limitar formularios JSON o `application/x-www-form-urlencoded`.
- No modificar los reportes externos de auditoría.

# Contrato y límites

- `fields` cuenta cada parte multipart no archivo; 33 o más partes de ese tipo
  se rechazan.
- `parts` cuenta el total de partes multipart; el máximo es 40.
- Los formularios actuales de radicación, respuesta y entrega permanecen por
  debajo de ambos límites con hasta cinco PDFs.
- Los errores de límite conservan el HTTP 400 y el mensaje público genérico de
  carga inválida o de campos y límites; no exponen rutas ni contenido.
- Una solicitud con `Idempotency-Key` no reserva ni confirma un intento cuando
  Multer la rechaza antes del controlador.

# Criterios de aceptación

- `opcionesCargaPdf.limits.fields` es 32 y `parts` es 40.
- Una radicación multipart con más de 32 campos no archivo recibe HTTP 400.
- El rechazo ocurre antes de obtener una conexión de negocio y no crea un
  radicado ni una reserva de idempotencia.
- Los límites vigentes de cantidad, tamaño y tipo real de PDF continúan
  aplicándose.
- Las pruebas usan fixtures o una base temporal aislada; nunca producción.

# Verificación

- `node --check pdf-adjuntos.js`
- `node --check server.js`
- Prueba unitaria de la configuración de límites.
- Prueba HTTP de rechazo temprano y limpieza de archivos temporales.
- `npm test`
- `npm run test:loopback`
- `npm run test:mysql`, si el entorno aislado está disponible.
- `npm run specs:check` y `git diff --check`.

# Rollback

Revertir la configuración de límites, sus pruebas y esta spec. No requiere
migración, transformación de datos ni limpieza de una base.

# Evidencia de ejecución

- Prueba dirigida de `test/adjuntos.test.js`: 51 aprobadas, incluidos el
  rechazo del índice disperso y el rechazo de 33 campos sin abrir conexión de
  negocio.
- `npm test`: 312 aprobadas, 12 omitidas y 0 fallidas.
- `npm run test:loopback`: aprobado en `127.0.0.1` con servidor temporal.
- `npm run test:mysql`: 58 aprobadas y 0 fallidas, usando bases temporales
  aisladas.
- `npm run specs:check`: 0 errores; conserva advertencias legacy existentes.
- `node --check pdf-adjuntos.js`, `node --check server.js` y
  `git diff --check`: aprobados.

# Revisión manual

El 14 de diciembre de 2026 se verificó en el entorno local, sin producción:

- Una radicación nueva con PDF válido se creó correctamente.
- Una carga con más de cinco PDF fue rechazada con el mensaje esperado.
- Un PDF protegido con contraseña fue rechazado correctamente.
- Los formularios normales de radicación conservaron su comportamiento.

La revisión manual no modificó URLs, nombres de campos ni contratos de éxito.
Los reportes externos de auditoría permanecieron sin cambios.
