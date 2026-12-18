---
id: 037
title: Entrega final de radicados internos
status: completed
repository: backend
---

# Entrega final de radicados internos

- Alcance: radicados internos individuales con respuesta institucional.

## Objetivo

Cerrar de forma trazable un radicado interno cuando la dependencia de origen
abre correctamente la respuesta que recibió de la dependencia destinataria.
La apertura equivale a la confirmación de entrega interna y cambia el estado
de `Respondido` a `Entregado`.

## Flujo

1. Ventanilla registra el radicado interno con recepción digital o física.
2. La dependencia destinataria registra la respuesta institucional; el radicado
   queda en `Respondido`.
3. La dependencia de origen consulta su bandeja de respuestas internas y puede
   ver el radicado, las dependencias participantes, el canal y los documentos.
4. Después de cargar correctamente la respuesta y sus documentos, la primera
   apertura autorizada registra fecha y actor y cambia el radicado a
   `Entregado`.
5. La trazabilidad conserva el evento de apertura y muestra la transición
   `Respondido → Entregado`.

Digital y física usan la misma transición; el canal se conserva como dato de
trazabilidad. Los radicados internos globales mantienen su flujo actual.

## Reglas de seguridad y consistencia

- Solo un funcionario de la dependencia de origen activa puede registrar la
  apertura final.
- La ruta existente `/api/respuestas-internas/:id/apertura` conserva su método,
  payload vacío, permisos y respuesta compatible.
- La transacción bloquea la recepción y el radicado, verifica que el estado sea
  `Respondido`, registra la apertura, actualiza `radicados.estado` y registra la
  auditoría.
- Reintentos sobre una apertura ya registrada son idempotentes: no cambian la
  fecha ni duplican auditoría.
- Cualquier error revierte apertura, estado y auditoría.
- El estado `Entregado` no se habilita mediante la ruta genérica de estados.

## Interfaz y trazabilidad

La bandeja diferencia `Respondido` como pendiente de apertura y `Entregado`
como respuesta abierta y cierre confirmado. El detalle muestra origen,
destino, canal, disponibilidad, primera apertura, actor y el mensaje
`Respuesta interna entregada` cuando corresponda.
Las banderas numéricas de globalidad se convierten explícitamente a booleanas
antes de renderizar condiciones en la consulta, para que un radicado individual
con valor `0` no muestre ese valor como texto suelto en el resumen.
Los valores persistidos `Fisico`, `fisico` y `fisica` se presentan de forma
consistente como `física`; `Digital` continúa presentándose como `digital`.

## Criterios de aceptación

- Un flujo individual digital y uno físico terminan en `Entregado` después de
  la primera apertura válida.
- La dependencia de origen ve el radicado en su panel de internos/generados.
- Una dependencia ajena o la dependencia destinataria no puede confirmar la
  apertura final.
- La apertura repetida es idempotente.
- Un radicado global no cambia su comportamiento actual.
- La auditoría conserva actor, fecha, dependencia, canal y transición.
- Los fallos transaccionales no dejan cambios parciales.

## Evidencia de cierre

- Pruebas React del flujo interno y consulta: 141 aprobadas.
- Build de frontend aprobado.
- Pruebas visuales de consulta e internas: 40 aprobadas en móvil y escritorio.
- La revisión manual confirmó `RAD-20261201-0055` como recepción digital y
  `RAD-20261201-0056` como recepción física.
- La dependencia destinataria SEDAM pudo responder; Talento Humano, como
  dependencia de origen, abrió la respuesta y produjo la transición
  `Respondido → Entregado`.
- La apertura repetida no duplicó auditoría ni cambió la fecha original.
- Las dependencias no autorizadas no pudieron confirmar la apertura final.
- La trazabilidad conservó documentos, actor, canal físico o digital y fechas.
- Se verificó que el resumen de radicados no mostrara el `0` numérico de la
  bandera de globalidad como texto suelto.
- La limpieza visual aislada quedó limitada por un servidor Vite externo que
  ocupaba el puerto `5173`; no afectó los 40 casos visuales aprobados.
