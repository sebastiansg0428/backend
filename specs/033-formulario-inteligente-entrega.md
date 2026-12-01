---
id: FEAT-FORMULARIO-INTELIGENTE-ENTREGA
title: Formulario inteligente de envío y entrega
status: completed
risk: medium
repositories:
  - backend
  - ventanilla
---

# Objetivo

Mejorar la asistencia al operador de Ventanilla durante el registro manual de
envíos, intentos fallidos y entregas acreditadas, sin convertir el formulario
en un servicio de notificación automática.

# Alcance

- Prellenar los datos disponibles del radicado.
- Conservar los destinos editados por el operador al cambiar de canal.
- Adaptar ayudas, campos destacados y validaciones visuales según el resultado.
- Mostrar un resumen de preparación antes de confirmar.
- Permitir elegir la actuación mediante opciones visuales: envío registrado,
  intento fallido o entrega acreditada.
- Cambiar los requisitos y la acción principal según la opción seleccionada,
  sin cambiar los valores internos ni el contrato del endpoint.
- Exigir una confirmación explícita para 'entrega_acreditada'.
- Mantener las rutas, payloads, permisos, evidencias, auditoría e idempotencia.

# Comportamiento esperado

1. El destinatario se prellena con el remitente del radicado.
2. El correo se prellena únicamente para el canal electrónico.
3. Los valores de destino se conservan por canal y no se sobrescriben cuando
   el operador cambia de canal.
4. 'enviado' destaca el destino y los documentos que serán incluidos.
5. 'intento_fallido' destaca las observaciones, que siguen siendo obligatorias
   con mínimo diez caracteres.
6. 'entrega_acreditada' destaca la evidencia adicional, exige un PDF distinto
   de los documentos de respuesta y requiere confirmación explícita del
   operador.
7. El resumen indica datos pendientes, fecha inválida, documentos no cargados,
   evidencia faltante u observaciones incompletas.
8. El botón 'Usar ahora' genera la fecha en la zona 'America/Bogota'.
9. El backend continúa siendo la autoridad final y puede rechazar cualquier
   solicitud inválida.
10. El formulario presenta tres opciones seleccionables con lenguaje claro:
    'Envío registrado', 'Intento fallido' y 'Entrega acreditada'.
11. El botón principal cambia a 'Registrar envío', 'Registrar intento fallido'
    o 'Acreditar entrega' según la actuación elegida.
12. 'intento_fallido' muestra el contador de observaciones, exige diez
    caracteres y enfoca el campo cuando se intenta continuar sin explicación.
13. El resumen usa 'Requisitos para continuar' cuando faltan datos y
    'Todo listo para registrar' cuando la actuación está preparada.
14. Cuando el canal es 'presencial', la etiqueta del destino es 'Lugar de
    entrega' y las opciones usan lenguaje contextual: 'Entrega registrada',
    'Intento fallido' y 'Entrega acreditada'. El valor interno de la primera
    opción continúa siendo 'enviado'.
15. En 'presencial', 'Entrega registrada' deja claro que se registró la
    gestión pero no acredita recepción; 'Intento fallido' pide el motivo de la
    actuación; y 'Entrega acreditada' indica que el ciudadano recibió la
    respuesta en el lugar indicado.
16. El cambio de canal actualiza los textos visibles sin perder el destino
    guardado para cada canal ni cambiar los valores internos del FormData.
17. Si el radicado ya tiene un envío registrado y el operador abre un nuevo
    registro, se limpia el mensaje de confirmación anterior, se inicia la
    opción 'enviado' y se explica que debe seleccionar 'Entrega acreditada'
    con una constancia adicional para acreditar la recepción. La reapertura
    de un intento pendiente conserva su mensaje, datos, archivos y clave para
    mantener la idempotencia.

# Compatibilidad y límites

- No se agregan endpoints, tablas, proveedores ni envíos automáticos.
- No se cambia el FormData ni la ruta
  /api/radicados/:numero_radicado/entregas.
- No se cambia la validación real de PDFs, límites, permisos o idempotencia.
- La acreditación continúa siendo una decisión humana de Ventanilla.
- No se cambian rutas, métodos, nombres de campos ni valores del FormData.
- La constancia PDF adicional continúa siendo obligatoria únicamente para
  'entrega_acreditada', también cuando el canal es 'presencial'.

# Accesibilidad y responsive

- El resumen usa aria-live='polite' y conserva mensajes status/alert.
- La confirmación de entrega se expone como un checkbox etiquetado.
- Se mantiene el foco visible y la navegación por teclado del diálogo.
- El resumen se convierte en una sola columna en pantallas estrechas.
- No se permite desbordamiento horizontal de nombres ni controles.

# Criterios de aceptación

- El formulario se abre con destinatario y correo disponibles prellenados.
- Cambiar de canal conserva el último destino escrito en cada canal.
- Cada resultado muestra su ayuda contextual correspondiente.
- El resumen comunica claramente qué elementos faltan.
- No se puede acreditar una entrega sin evidencia adicional y confirmación
  explícita.
- Se conserva el payload actual, incluida la idempotencia y los documentos
  seleccionados.
- Los errores de archivo, carga, backend y confirmación incierta conservan su
  manejo actual.
- El formulario mantiene accesibilidad básica y no desborda en móvil.
- Al abrir un registro posterior a un envío confirmado, el encabezado y el
  botón corresponden a la acción actual y no muestran mensajes obsoletos de la
  actuación anterior.

# Verificación

- npm run test:react -- tests/react/SeguimientoEntrega.test.jsx
- npm run test:react -- tests/react/SeguimientoEntrega.test.jsx tests/react/ConsultaRadicados.test.jsx
- npm run build
- npm run lint:css
- npm run test:visual -- --grep "entrega|consulta"
- npm run test:visual:cleanup
- Revisión manual de envío, intento fallido, entrega acreditada, cambio de
  canal, archivo inválido y navegación con teclado.

## Cierre

La revisión visual humana fue completada y aprobada. Se confirmó que, después
de registrar un envío, al abrir nuevamente el formulario no aparece el mensaje
verde de la actuación anterior y se muestra la explicación correcta para
acreditar posteriormente la recepción.

Verificaciones automatizadas completadas:

- React: 169 pruebas aprobadas.
- Build y lint CSS aprobados.
- Pruebas visuales: 36 pruebas aprobadas en móvil y escritorio.
- Limpieza de Playwright/Vite aprobada.
- `git diff --check` aprobado.
