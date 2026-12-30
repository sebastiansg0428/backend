---
id: FEAT-ENTREGA-FINAL-EXTERNA
title: Entrega final de radicados externos
status: completed
risk: high
repositories:
  - backend
  - ventanilla
---

# Objetivo

Separar la respuesta institucional de la entrega final al ciudadano. La
dependencia registra la respuesta y el radicado queda en `Respondido`.
Ventanilla Única (o un administrador como contingencia auditada) confirma la
entrega acreditada y el radicado pasa a `Entregado`.

# Alcance

- Aplica a comunicaciones externas individuales y a globales externos con una
  única respuesta institucional.
- En radicados globales, la obligación de respuesta depende únicamente del
  término vigente, sin depender de que la comunicación sea interna o externa.
  Todo global que requiera respuesta tiene una dependencia responsable y una
  única respuesta institucional.
- Los globales internos con respuesta pasan a `Respondido` y no usan entrega
  final, portal ciudadano ni acuse.
- Los globales internos y externos informativos no tienen respuesta: cada
  dependencia puede confirmar únicamente su estado `Enterado`.
- Los globales externos informativos conservan el portal para seguimiento,
  pero no muestran respuesta, descarga ni permiten acuse.
- `enviado` e `intento_fallido` no cierran el radicado.
- La entrega acreditada requiere la evidencia adicional ya exigida por el
  seguimiento de entregas.
- Los globales históricos que ya existían antes de esta regla conservan su
  seguimiento por dependencia y no reciben responsable ni respuesta única por
  migración automática.

# Comportamiento y estados

1. La dependencia registra la respuesta institucional y el backend conserva el
   estado `Respondido`.
   En un global con respuesta solo puede responder la dependencia responsable
   seleccionada por Ventanilla o Administrador. La respuesta es única para el
   global y queda vinculada a su asignación responsable. Desde
   [FEAT-117](117-respuesta-excepcional-administrador.md), el Administrador puede
   registrarla en nombre de esa dependencia, con motivo obligatorio.
2. Una respuesta externa no se publica automáticamente en el portal. Solo
   Administrador o Ventanilla puede publicarla; se registra actor, rol y fecha.
   Retirarla solo está permitido si no se ha confirmado ningún acuse web para
   esa respuesta; el acuse confirmado no puede anularse ni alterarse.
3. Ventanilla consulta el historial y puede registrar actuaciones de envío,
   intento fallido o entrega acreditada.
4. Al crear una entrega acreditada, la misma transacción bloquea el radicado,
   verifica que tenga respuesta y actualiza su estado a `Entregado`.
5. El estado `Entregado` es final y no se puede modificar mediante la ruta
   genérica de estados.
6. Al anular la única entrega acreditada vigente, el estado vuelve a
   `Respondido`; el historial y las evidencias se conservan.
7. Una nueva acreditación puede volver a cambiar el estado a `Entregado`.
8. El portal registra una descarga de respuesta publicada y permite confirmar
   el acuse después de que el servidor haya entregado al menos un PDF. El acuse
   web y la entrega física conservan la regla de primera entrega final vigente.

# Globales y visibilidad

- Ventanilla y Administrador pueden seleccionar o corregir la dependencia
  responsable mientras no exista una respuesta.
- La corrección se rechaza después de responder y se audita con actor, fecha y
  valor anterior/nuevo.
- Ventanilla, Administrador y la dependencia responsable pueden consultar el
  contenido y los documentos de la respuesta.
- Las otras dependencias pueden consultar que existe respuesta y su estado,
  pero no reciben el contenido ni los documentos.
- En un global con respuesta, una dependencia no responsable permanece en
  `Recibido` hasta abrir correctamente el documento original; después pasa a
  `Enterado`. No puede usar `En trámite`, `Pendiente` ni registrar la respuesta.
  La dependencia responsable conserva exclusivamente el flujo de respuesta.
- La apertura exitosa del documento original registra una única actuación
  `documento_original_abierto` por asignación de funcionario. Esta actuación
  no cambia el estado de la dependencia responsable ni se registra para
  documentos de respuesta o descargas fallidas.
- La presentación agrupada expone en `resumen_global` los contadores
  `respondidas`, `enteradas`, `recibidas`, `en_tramite` y `pendientes`,
  derivados de las asignaciones actuales sin alterar sus estados.
- Para un global agrupado con respuesta, la existencia de la respuesta única
  hace que el semáforo global sea Completado desde Respondido; solo el global
  externo continúa además con el estado de entrega. Este cálculo no reemplaza
  ni modifica los estados individuales de las asignaciones no responsables.
- Solo Ventanilla y Administrador pueden registrar la entrega final del global.

# Permisos

- `funcionario`: registra respuestas según su dependencia; no registra
  entregas finales.
- `ventanilla`: registra y anula actuaciones de entrega.
- `administrador`: conserva esas capacidades como contingencia auditada.
- La autorización final siempre se valida en backend.
- Solo Administrador y Ventanilla publican o retiran respuestas del portal.

# Compatibilidad y auditoría

Se conservan las rutas `/respuesta` y `/entregas`, la idempotencia, las fechas
reales, las evidencias PDF y los contratos de consulta. Se registran eventos
para la acreditación y la restauración posterior a una anulación.
La migración `030_estado_entregado.js` amplía de forma idempotente el dominio
de `radicados.estado` cuando es un `ENUM` compatible, conserva sus valores y no
actualiza datos históricos. Si la columna es un `VARCHAR` suficiente, solo se
verifica que pueda almacenar `Entregado`; cualquier definición incompatible
detiene la operación antes del DDL.

# Criterios de aceptación

- Una respuesta de dependencia deja el radicado en `Respondido`.
- Una respuesta externa no publicada no es visible ni descargable desde el
  portal ciudadano.
- Publicar una respuesta no cambia el estado a `Entregado`.
- Descargar al menos un PDF publicado habilita el acuse web; sin adjuntos no se
  puede confirmar el acuse.
- Retirar una respuesta publicada después de cualquier acuse confirmado recibe
  `409`; el acuse confirmado tampoco puede anularse ni alterarse.
- Un envío o intento fallido mantiene `Respondido`.
- Una entrega acreditada cambia atómicamente el estado a `Entregado`.
- Un funcionario recibe `403` al intentar registrar una entrega.
- Los radicados internos y externos pueden requerir respuesta o ser
  informativos según el término vigente.
- Los globales informativos no aceptan dependencia responsable, respuesta,
  entrega final ni acuse.
- Un global externo no admite dos respuestas, incluso si dos dependencias
  intentan responder concurrentemente.
- Una dependencia no responsable de un global con respuesta solo puede pasar de
  `Recibido` a `Enterado`; la dependencia responsable no puede cerrar su
  asignación como `Enterado`.
- Planeación conserva el estado pendiente al abrir el documento, pero el
  historial muestra `Documento original abierto` con actor, dependencia y
  asignación. Repetir la descarga no duplica la actuación.
- No existen dos entregas acreditadas vigentes para una misma respuesta.
- El acuse web no duplica la entrega física ni se registra sin una descarga
  satisfactoria de un PDF publicado.
- Anular la acreditación restaura `Respondido` sin borrar evidencias.
- Los reintentos idempotentes no duplican actuaciones ni transiciones.
- La interfaz muestra el estado y los mensajes de entrega sin habilitar el
  selector genérico ni acciones incompatibles.

# Verificación

- Backend: `npm test`.
- Backend MySQL aislado: `npm run test:mysql`.
- Frontend: `npm run test:react -- tests/react/SeguimientoEntrega.test.jsx tests/react/ConsultaRadicados.test.jsx`.
- Build: `npm run build`.
- CSS y visual: `npm run lint:css` y `npm run test:visual`.
- Revisión manual de respuesta por dependencia, entrega por Ventanilla,
  acreditación, anulación y rechazo de operación por funcionario.

# Evidencia de revisión humana

La revisión se realizó con `RAD-20261130-0052`, un global externo con respuesta
única de Planeación:

- Un funcionario de una dependencia no responsable, revisando el radicado desde
  su panel, no pudo responder ni registrar entrega; únicamente Planeación pudo
  responder.
- Planeación no pudo registrar una segunda respuesta para el mismo global.
- Las dependencias no responsables conservaron su restricción y cambiaron de
  `Recibido` a `Enterado` al abrir correctamente el documento original.
- Ventanilla y Administrador pudieron registrar la entrega final mediante el
  flujo autorizado.
- La entrega final actualizó automáticamente el radicado a `Entregado`.
- La anulación devolvió el radicado a `Respondido` y conservó el historial y
  las evidencias.
- El sistema rechazó una segunda entrega acreditada vigente.
- Los estados individuales de las dependencias se conservaron sin ser
  reemplazados por el estado global.
- Las alertas se mostraron correctamente por dependencia tanto para el
  funcionario como para Administrador/Ventanilla al consultar SEDAM.

La evidencia automatizada asociada incluye las suites backend, MySQL aislada,
React, build, lint CSS y pruebas visuales ya aprobadas para este flujo. No se
modificaron permisos, migraciones aplicadas, datos persistentes ni
`ventanilla_unica` durante la revisión.

## Verificación final — 2026-12-17

- `NODE_ENV=development npm test`: 330 aprobadas, 13 omitidas por depender de
  MySQL y 0 fallidas.
- `NODE_ENV=development npm run test:mysql`: 59 aprobadas, 0 omitidas y
  0 fallidas; las pruebas crearon y eliminaron únicamente bases temporales.
- Frontend React: 443 aprobadas; build y lint CSS aprobados.
- `npm run test:visual`: 80 aprobadas en 320, 375 y 440 px y escritorio.
- `npm run test:loopback`, `node --check` y `git diff --check`: aprobados.
- La revisión funcional y visual documentada confirmó permisos por rol,
  transición `Respondido → Entregado`, anulación con conservación de evidencia,
  rechazo `409` de una segunda entrega vigente y preservación de asignaciones
  globales. No se ejecutó `backend-run-2-delta`.
