---
id: SEC-111
title: Revalidación transaccional de operaciones sensibles
status: completed
risk: high
repositories:
  - backend
---

# Contexto

La auditoría `backend-run-2-delta` reportó `X-d8981c4d71`,
`X-1a827f1c43`, `X-c9ba44df44` y `X-7819c836db`: una solicitud autenticada
antes de revocar, inactivar o cambiar la configuración de una cuenta podría
confirmar escritas sensibles después de esa revocación. El riesgo aumenta en
cargas multipart, donde transcurre tiempo entre la autenticación y la primera
escritura.

SEC-101 ya establece `revalidarCuentaParaCommit` y su uso en radicación.
SEC-110 ya exige dependencia activa en login, autenticación, autorización y
operaciones protegidas. Esta spec reutiliza esas reglas; no las duplica ni las
redefine.

# Objetivo

Hacer que cada operación sensible no GET vuelva a comprobar, dentro de su
transacción y antes de la primera mutación, que el actor sigue activo y que su
rol y dependencia vigentes continúan siendo válidos. Si la comprobación falla,
la operación se revierte, no produce auditorías ni estados parciales, elimina
temporales y responde `403` con un mensaje público que no revela configuración
interna.

# Alcance

- Registro de respuestas institucionales, incluida la carga multipart.
- Creación y anulación de registros de entrega, incluida la carga multipart.
- Apertura interna que cambia estado y auditoría.
- Creación y decisión de solicitudes de traslado.
- Otras operaciones no GET autenticadas que persistan cambios y usen
  `req.usuario`, inventariadas en la implementación: ampliación de términos,
  corrección de dependencia responsable, catálogos de tipos/terminos y
  administración de dependencias/usuarios.
- Las rutas ya protegidas por SEC-101 o SEC-110 conservan su control; se
  verifica su comportamiento, no se agrega una segunda validación.
- No se agrega una comprobación redundante a una ruta protegida.

# Exclusiones

- No modificar migraciones, esquemas, datos existentes ni reportes externos de
  auditoría.
- No cambiar rutas, payloads, campos, estados, códigos HTTP, mensajes públicos
  vigentes ni contratos de reintento.
- No alterar el portal público ni su autenticación por PIN; la reimpresión
  administrativa ya cubierta por SEC-110 se conserva.
- No cambiar permisos por rol, dependencias asignadas ni reglas históricas de
  radiales, términos o TRD.
- No usar bases productivas ni `ventanilla_unica` para pruebas.

# Contrato y reglas

- `revalidarCuentaParaCommit(connection, req.usuario.id)` es el único control
  transaccional para cuenta, rol y dependencia; ejecuta `FOR UPDATE` sobre la
  fila del usuario y reutiliza `configuracionUsuarioValida`.
- En rutas multipart, la revalidación se ejecuta después de terminar y validar
  la carga, dentro de la transacción y antes del primer `INSERT`, `UPDATE` o
  `DELETE` de negocio. La reserva de idempotencia y la mutación quedan dentro
  del mismo orden de bloqueos.
- En escrituras JSON, la revalidación se ejecuta después de abrir la
  transacción y antes de la primera mutación.
- El orden de bloqueos es usuario, radicado, dependencias, salvo en las
  decisiones de traslado, donde el bloqueo de dependencias ya existente se
  ejecuta antes que el del usuario y el del radicado; se conserva ese orden
  historico para evitar interbloqueos.
- Un rechazo por cuenta inactiva, rol configurado de forma inválida,
  dependencia ausente o dependencia inactiva hace rollback y devuelve `403`
  con el mensaje público ya definido para la operación.
- Los archivos temporales creados durante la carga se eliminan en el rechazo
  de respuesta y entrega. Un `COMMIT` incierto conserva archivos y sigue la
  regla existente de consulta/reintento; no se convierte en un rechazo `403`.
- No se registran respuestas, documentos, entregas, recepciones, aperturas,
  traslados, eventos ni cambios de estado cuando falla la revalidación.
- Los reintentos exactos ya confirmados conservan su contrato y no se convierten
  en una nueva escritura.

# Riesgos y decisiones

- Bloquear la fila del usuario serializa las operaciones sensibles del mismo
  actor y puede aumentar la espera o revelar interbloqueos si otro flujo invierte
  el orden de bloqueos. Mitigación: un solo orden central y pruebas de las rutas
  concurrentes más relevantes.
- La garantía depende del momento del bloqueo y del `COMMIT`: una operación que
  adquiere primero la fila puede confirmarse antes de que se confirme una
  revocación iniciada después. No se promete orden por hora de inicio HTTP.
- La revocación en memoria sigue siendo inmediata para nuevas solicitudes; la
  comprobación en base cubre solicitudes ya autenticadas.
- No se introducen columnas ni consultas que expongan correos, contraseñas,
  tokens, PIN, rutas físicas ni datos personales adicionales.

# Plan de pruebas

- Unitarias/HTTP con base simulada: revocación durante carga lenta y cambio de
  rol o dependencia antes del bloqueo, para respuesta, entrega, anulación,
  apertura interna y solicitud/decisión de traslado.
- Se ejecutan las pruebas antes de elevar el estado a `completed`.
- Comprobar `403`, rollback, ausencia de inserciones/actualizaciones y eventos,
  y limpieza de PDF temporales.
- Regresiones de operaciones válidas, reintentos confirmados y conflictos
  funcionales existentes.
- `node --check` de archivos modificados, `npm test`,
  `npm run test:loopback`, `npm run test:mysql` con base temporal `ventanilla_*`,
  `npm run specs:check` y `git diff --check`.
- Revisión manual aislada con datos sintéticos antes de marcar `completed`.

# Rollback

Revertir código, pruebas, spec y entrada del índice. No requiere migración,
transformación de datos ni limpieza de una base productiva.
