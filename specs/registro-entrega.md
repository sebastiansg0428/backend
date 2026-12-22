---
id: FEAT-ENTREGA
title: Registro de envío y entrega
status: completed
kind: baseline
risk: high
repositories:
  - backend
  - ventanilla
---

# Contexto

El sistema muestra el historial de actuaciones de entrega asociadas a una
respuesta institucional y permite registrar nuevas actuaciones desde el
seguimiento del radicado.

# Problema

El registro de entrega combina permisos, fechas de Bogotá, evidencias PDF,
idempotencia, migraciones habilitantes y estados de entrega. Una modificación
aislada puede dejar desalineados el modal, el API y el esquema.

# Objetivo

Documentar el contrato completo del flujo para que backend, frontend, base de
datos y tests evolucionen coordinadamente.

# Fuera de alcance

- Envío real de correos o mensajería.
- Notificación legal automática.
- Reconstrucción de fechas históricas.
- Sustitución del servicio centralizado de API.

# Comportamiento esperado

- Se consulta una respuesta elegible del radicado.
- El historial se pagina y se ordena por fecha de actuación e identificador.
- Los roles `ventanilla` y `administrador` pueden registrar actuaciones.
- Los registros nuevos usan fecha real de actuación y versión 3.
- La fecha no puede ser futura.
- Una fecha anterior a la respuesta requiere justificación de 10 a 2000
  caracteres.
- `entrega_acreditada` exige evidencia adicional de recepción.
- Una entrega acreditada vigente debe anularse antes de registrar otra.
- Un replay con la misma clave y huella devuelve la confirmación sin duplicar.
- Un replay con datos diferentes se rechaza con conflicto.

# Contrato de API

Ruta: `/api/radicados/:numero_radicado/entregas`.

Para resolver una confirmación incierta existe una lectura protegida en
`GET /api/radicados/:numero_radicado/entregas/intentos/:clave`. La respuesta no
escribe datos y devuelve `registrado` y `entrega_final_vigente`. Solo Ventanilla
y Administrador pueden consultarla para el radicado autorizado.

Antes de registrar una actuación, la interfaz puede prevalidar los archivos en
`POST /api/radicados/:numero_radicado/entregas/validar-archivos`. Esta ruta usa
el mismo validador estructural de PDF, acepta hasta cinco archivos de 10 MB,
usa memoria temporal y no escribe en la base de datos ni conserva archivos.
La validación del `POST` de entrega continúa siendo obligatoria y autoritativa.

El `POST` usa multipart/form-data y recibe, entre otros campos:

```text
version, clave, canal, resultado, destinatario, destino,
fecha_actuacion, justificacion_fecha_anterior, observaciones,
documentos_respuesta, archivos
```

Respuestas relevantes:

- `201`: registro creado y confirmado.
- `200`: replay válido devuelto sin duplicación.
- `400`: datos, fecha, justificación, archivos o selección inválida.
- `401/403`: sesión o permisos insuficientes.
- `409`: conflicto de idempotencia, documento cambiado o entrega vigente.
- `503`: migración habilitante no disponible.

Un `400` de registro mantiene el modal abierto para corregir los datos. Un
`409` que indique una entrega final acreditada vigente bloquea el formulario y
ofrece volver al historial; no se permite reintentar una actuación que ya fue
confirmada.

Si la conexión se pierde o vence el tiempo de espera durante el `POST` final,
la interfaz muestra una confirmación pendiente, conserva la misma clave,
payload y archivos, y permite consultar el historial antes de reintentar. El
botón `Reintentar registro` usa la misma clave de idempotencia y los mismos
datos. Si la lectura exacta confirma que no existe una entrega final vigente,
`Reabrir intento pendiente` permite corregir el formulario; al enviarlo se
genera una clave nueva y se crea una operación independiente. Una clave ya
registrada no se modifica ni se reutiliza con datos distintos. Los timeouts de
prevalidación o consulta de documentos liberan el estado de carga y no
escriben en la base de datos ni conservan archivos temporales.

# Cambios de base de datos

El flujo utiliza las siguientes tablas, definidas por las migraciones 025, 026
y 029:

- `registros_entrega_respuesta`: tabla principal de cada actuación; el registro
  con `resultado = 'entrega_acreditada'` representa la entrega final vigente.
- `evidencias_entrega`: evidencias PDF asociadas a la actuación, con nombre
  seguro, tamaño y huella.
- `documentos_entrega_origen`: relación con los documentos de la respuesta
  institucional incluidos en la actuación.
- `entregas_confirmacion`: metadatos de confirmación e idempotencia de la
  operación.
- `entregas_fecha_real`: fecha real y justificación de actuaciones anteriores.
- `radicados.estado`: estado global derivado o actualizado por la entrega final.
- `historial_radicado`: auditoría de la actuación y de la transición de estado.

Toda inserción debe permanecer transaccional. Los archivos temporales se deben
limpiar si la transacción no se confirma; ante una confirmación incierta se
debe verificar la base antes de eliminar evidencias.

# Reglas de seguridad

- La autorización se realiza en backend por radicado, rol y dependencia.
- Solo se aceptan PDF válidos, hasta cinco archivos de 10 MB.
- Las rutas de archivos no pueden escapar del directorio de uploads.
- No se exponen documentos ni datos sensibles a usuarios no autorizados.
- Las consultas son preparadas y los estados se validan en servidor.

# Comportamiento del frontend

`SeguimientoEntrega` debe:

- cargar historial y documentos antes de habilitar el registro;
- mostrar la disponibilidad de las migraciones 026 y 029;
- validar campos antes de enviar;
- validar inmediatamente los PDF seleccionados y distinguir archivos vacíos,
  inválidos, cifrados, protegidos, excesivos o mayores de 10 MB;
- deshabilitar el botón mientras se procesa la solicitud;
- mostrar estados de error y resultado incierto sin afirmar éxito falso;
- permitir consultar el historial y reabrir el intento congelado después de una
  desconexión, manteniendo el reintento original inmutable;
- permitir, después de la consulta exacta de la clave, editar los datos y PDF
  para generar una nueva clave, sin modificar la operación original;
- mantener bloqueada la edición cuando la consulta o el backend confirman una
  entrega final acreditada vigente;
- conservar foco y cierre correcto del diálogo;
- reiniciar el estado del modal cuando cambia el número de radicado, invalidando
  solicitudes pendientes y evitando mostrar archivos, errores o títulos del
  radicado anterior;
- liberar `ObjectURL` al terminar una descarga o vista previa.

Para las evidencias de entrega, el selector usa el mismo patrón visual de
adjuntos de respuesta institucional (`respuesta-adjuntos-selector`), pero con
la etiqueta funcional `Constancia de recepción adicional`. Debe mostrar el
icono PDF, el botón `Seleccionar archivos PDF`, la indicación de arrastre, el
contador, una tarjeta por archivo con nombre y tamaño y un botón `Quitar`.
La selección por botón y el arrastre deben ejecutar la misma prevalidación; los
errores deben aparecer dentro del panel rojo y la selección válida anterior se
conserva cuando la nueva falla. El documento de respuesta institucional y la
constancia adicional son conceptos distintos: el primero acredita el contenido
de la respuesta y el segundo acredita la recepción para una entrega final.

# Pulido UX conservador

La vista de registro conserva el flujo único dentro del diálogo de respuesta,
sin introducir pasos nuevos ni cambiar el contrato del API. La interfaz debe:

- diferenciar visualmente el estado actual, avisos informativos, errores y
  acciones principales sin depender solo del color;
- presentar las cuatro secciones del formulario con títulos y separadores
  claros, manteniendo dos columnas en escritorio y una en pantallas estrechas;
- conservar el pie de acciones visible mientras se desplaza el contenido del
  modal y mantener objetivos táctiles utilizables en móvil;
- mantener nombres largos de archivos legibles mediante ajuste de línea, sin
  desbordar el diálogo;
- conservar el foco al entrar al formulario, volver al historial y mostrar
  mensajes de éxito o error;
- asociar mensajes y controles a su contexto semántico, manteniendo la
  navegación por teclado y los estados `status`/`alert` existentes.

El selector de constancia debe conservar estos criterios visuales: en
escritorio debe alinearse con el resto de los grupos del modal y no desplazar
el pie de acciones; en móvil debe caber en una columna sin desbordamiento y
permitir leer nombres largos. El botón de selección, las tarjetas, `Quitar`,
los mensajes `status` y los errores `alert` deben ser alcanzables por teclado,
mostrar foco visible y mantener el modal operable mientras se valida, se envía
o existe una confirmación incierta.

# Hallazgos incorporados de la revisión humana

- Las alertas de un radicado global externo se presentan con el estado de la
  asignación/dependencia consultada. Una respuesta registrada por Planeación no
  convierte en `completada` una asignación pendiente de otra dependencia; la
  presentación agrupada del radicado conserva su semáforo global. **Sustituido
  el 2026-12-22 por FIX-113:** respondido el global por su responsable, ya no se
  presenta en alertas para ninguna dependencia.
- Cancelar la ventana nativa de selección de archivos mantiene abierto el
  diálogo de respuesta, conserva los datos y devuelve el foco al botón
  `Seleccionar archivos PDF`.
- La falta de constancia para `entrega_acreditada` se valida en React y muestra
  un error dentro del modal. No se delega esa regla al atributo HTML `required`
  del input oculto, para evitar una pantalla vacía del navegador.
- En el historial, una actuación con canal `presencial` presenta `Lugar de
  entrega`; los demás canales conservan la etiqueta `Destino`. El campo del
  contrato y el dato persistido siguen llamándose `destino`.
- La revisión visual de `RAD-20261130-0050` confirmó el rechazo inmediato de
  más de cinco archivos, archivos mayores de 10 MB y PDF protegidos, así como
  la conservación de la selección válida anterior. La entrega y su anulación
  se verificaron manualmente sin cambiar permisos ni migraciones.

# Criterios de aceptación

## Escenario 1: registro válido

**Dado que** la sesión tiene permisos, las migraciones están disponibles y la
respuesta es elegible

**Cuando** se envía un formulario válido

**Entonces** la API crea una actuación, sus evidencias y auditoría dentro de
una transacción.

## Escenario 2: doble envío

**Dado que** el usuario pulsa dos veces o reintenta la misma operación

**Cuando** la clave y huella son iguales

**Entonces** se devuelve el mismo registro sin duplicarlo.

## Escenario 3: error incierto

**Dado que** la conexión se interrumpe después del commit

**Cuando** el frontend reintenta

**Entonces** el sistema consulta la confirmación y no crea una actuación
duplicada.

## Escenario 4: corrección después de confirmación incierta

**Dado que** la consulta exacta de la clave no encuentra una entrega final
vigente

**Cuando** Ventanilla corrige datos o PDF y confirma el formulario editable

**Entonces** se genera una clave nueva, la operación original permanece
inmutable y el backend vuelve a validar la nueva actuación.

## Escenario 5: evidencia inválida

**Dado que** un archivo no es un PDF válido o supera los límites

**Cuando** se envía el formulario

**Entonces** se rechaza la operación y se limpian los temporales.

# Plan de pruebas

- Backend: `test/entregas.test.js`, `test/entregas-fecha-real.test.js`,
  `test/documentos-acceso.test.js`.
- Frontend: `tests/react/SeguimientoEntrega.test.jsx` y pruebas del modal en
  `ConsultaRadicados.test.jsx`.
- Integración: verificar permisos, transacción, idempotencia y archivos en una
  base aislada.

# Migración, despliegue y rollback

Verificar 025, 026 y 029 antes de iniciar el backend. No desplegar cambios de
API que requieran columnas aún no verificadas. Para rollback, detener el
despliegue, conservar evidencias de una confirmación incierta y resolver el
estado mediante inspección de base, no borrando archivos a ciegas.

# Decisiones cerradas

- Una migración DDL parcialmente aplicada no se completa automáticamente al
  iniciar el backend. La reparación requiere inspeccionar primero el esquema y
  ejecutar después un procedimiento explícito, idempotente y verificable.
- El despliegue soportado actualmente usa un solo proceso. Las sesiones
  compartidas para despliegues multiproceso quedan fuera de esta spec y se
  tratarán en una spec independiente.

# Verificación de cierre

Pruebas automatizadas aprobadas:

- `npm test`: 275 exitosas, 5 omitidas y 0 fallidas.
- `npm run test:loopback`: aprobado.
- `npm run test:mysql`: 53 exitosas y 0 fallidas en bases temporales aisladas.
- Pruebas React de entrega y consulta: 163 exitosas.
- Build y lint CSS del frontend: aprobados.
- Pruebas visuales: 36 casos aprobados en móvil y escritorio; limpieza visual
  aprobada.
- `git diff --check`: aprobado.

Revisión humana aprobada para `RAD-20261130-0052`, radicado global externo con
respuesta de Planeación:

- La desconexión durante el `POST` mostró confirmación incierta, conservó los
  datos y permitió consultar la clave; al no existir un registro original se
  habilitó la edición y la generación segura de una nueva actuación.
- La entrega final posterior quedó acreditada y el radicado pasó a `Entregado`.
- La constancia presencial mostró `Lugar de entrega`.
- Se validaron los límites de archivos, selección inválida, PDF protegido,
  PDF corrupto, archivo no PDF, conservación de la selección válida y mensaje
  visible al confirmar sin PDF.
- En el panel de funcionario de SEDAM y en el panel de Administrador/Ventanilla
  consultando SEDAM se mostraron las alertas por dependencia. La evidencia
  observada incluyó 5 alertas próximas a vencer, `RAD-20261130-0052` con
  resultado `Por vencer (2 días)` y fecha límite `2026-12-02`, sin vencidos.

No se modificaron permisos, migraciones aplicadas, datos persistentes ni
`ventanilla_unica`. La ruta de resolución de intentos es de solo lectura y la
spec queda cerrada con la limitación documentada de despliegue de un solo
proceso.

# Trazabilidad

- Backend: `entregas-respuesta.js`
- Frontend: `src/componentes/SeguimientoEntrega.jsx`, `src/paginas/ConsultaRadicados.jsx`
- Tests: `test/entregas.test.js`, `tests/react/SeguimientoEntrega.test.jsx`
- Migraciones: 025, 026, 029
