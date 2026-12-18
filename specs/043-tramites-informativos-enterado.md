---
id: 043
title: Cierre de trámites informativos al abrir el documento
status: completed
repository: backend
---

# Cierre de trámites informativos al abrir el documento

Relacionada con `032-entrega-final-externos.md`: cualquier global informativo,
interno o externo, se agrupa como un solo radicado en las bandejas
administrativas, pero conserva las asignaciones y el cierre independiente
`Recibido → Enterado`. Un global que requiera respuesta tiene una respuesta
institucional única y solo si es externo usa una entrega final separada.

## Objetivo

Cerrar un radicado de trámite informativo cuando la dependencia destinataria
abre correctamente su primer documento PDF. Estos radicados no requieren una
respuesta institucional: pasan de `Recibido` a `Enterado` y finalizan su
seguimiento.

## Alcance

- Los funcionarios destinatarios gestionan informativos únicamente con los
  estados `Recibido` y `Enterado`.
- Funcionarios y otros roles no administradores no pueden confirmar
  manualmente `Enterado`: primero debe existir evidencia de apertura correcta
  del documento original. El administrador conserva la excepción operativa.
- Ventanilla conserva sus permisos actuales y no recibe una autorización nueva
  para cerrar estados automáticamente.
- Los informativos globales actualizan únicamente la asignación de la
  dependencia que está consultando el expediente.
- Los registros históricos que ya estén en `En trámite` o `Pendiente` no se
  modifican; se muestran como estados históricos no seleccionables y pueden
  cerrarse como `Enterado`.

## Comportamiento

1. El funcionario abre el detalle del radicado.
2. El frontend carga el primer PDF desde `/uploads/...`.
3. Solo después de que la descarga del PDF termina correctamente se registra
   `documento_original_abierto` y se reutiliza
   `PUT /api/radicados/:numero_radicado/estado` con `estado: Enterado`.
4. El backend valida rol, dependencia, estado, evidencia de apertura y
   `requiere_respuesta = 0` dentro de la transacción existente. El administrador
   no requiere la evidencia de apertura.
5. Se actualizan `estado` y `fecha_enterado`, y se registra `estado_cambiado`
   con actor, dependencia y transición.
6. El frontend actualiza la fila, el detalle y el historial sin repetir la
   petición para el mismo radicado o asignación.

Abrir solamente el detalle o cargar la lista de documentos no cierra el
radicado. Si el PDF falla, el estado permanece sin cambios.

## Trazabilidad

Un evento `estado_cambiado` de un informativo con `valor_nuevo = Enterado` se
presenta visualmente como:

- **Trámite informativo enterado**;
- `La dependencia destinataria abrió el documento y confirmó que quedó
  enterada.`;
- La dependencia se presenta como `Dependencia que confirmó Enterado`, no como
  dependencia responsable, porque los trámites informativos no tienen
  responsable de respuesta;
- `Estado del radicado: Recibido → Enterado` cuando el evento no contiene los
  valores históricos; si existen, se muestran los valores reales.

El evento técnico continúa almacenado como `estado_cambiado`. No se agregan
eventos, tablas, columnas, migraciones ni endpoints nuevos.

## Seguridad, idempotencia y errores

- La autorización final permanece en el backend y respeta la dependencia del
  funcionario.
- Sin evento `documento_original_abierto`, el cambio a `Enterado` responde
  `409` y no modifica estado ni auditoría; el administrador mantiene la
  excepción.
- Una segunda apertura no duplica el evento; un estado final no se reabre.
- Las asignaciones globales usan `radicado_dependencia_id` y no modifican otras
  dependencias.
- Los fallos del `PUT` o de la transacción no muestran el cierre como
  confirmado y conservan la reversión existente.

## Aceptación

- Los funcionarios no pueden cambiar informativos a `En trámite` o `Pendiente`.
- Los funcionarios no pueden seleccionar ni confirmar manualmente `Enterado`
  antes de abrir el documento; la interfaz explica la condición y el backend
  rechaza intentos directos.
- Un PDF cargado correctamente produce `Recibido → Enterado` y trazabilidad
  verde.
- Una falla de PDF no produce cambios de estado ni auditoría.
- Radicados con respuesta requerida, entregas externas, respuestas internas y
  eventos ordinarios conservan su comportamiento actual.
- Las pruebas backend, React, build y revisión manual se ejecutan antes de
  cambiar esta spec a `completed`.

## Evidencia de cierre — 2026-12-17

- `test/informativos.test.js`, `test/estado-traslado-pendiente.test.js`,
  `test/consulta-paginada.test.js` y `test/presentacion-radicado.test.js`:
  **19/19 pruebas aprobadas** con `NODE_ENV=development`.
- `tests/react/ConsultaRadicados.test.jsx`: **138/138 pruebas aprobadas**,
  incluyendo cierre después de abrir el primer PDF, fallo de descarga sin
  cambio de estado, globales, estados históricos, permisos y trazabilidad.
- `npm run test:mysql`: **59/59 pruebas aprobadas**, 0 omitidas y 0 fallidas,
  usando únicamente bases temporales clonadas desde
  `ventanilla_unica_test`; las bases y archivos temporales fueron eliminados al
  finalizar.
- `node --check server.js`: aprobado.
- `npm run test:visual -- --grep "consulta"`: **56/56 pruebas aprobadas** en
  320, 375, 440 px y escritorio, verificando consulta, detalle, estados,
  trazabilidad, foco, teclado y ausencia de desbordamiento.
- La implementación conserva el contrato existente: no agrega endpoints,
  tablas, columnas ni eventos; reutiliza el `PUT` de estado y el evento
  `documento_original_abierto`.
- La revisión de interfaz verificó el flujo de apertura, el mensaje de error,
  la actualización única de la fila y la presentación de la trazabilidad
  `Recibido → Enterado`.
