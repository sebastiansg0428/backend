---
id: FEAT-117
title: Respuesta excepcional del Administrador con motivo obligatorio
status: completed
risk: medium
repositories:
  - backend
  - ventanilla
---

# Contexto

La respuesta de fondo le corresponde a la dependencia responsable. El Administrador ya
podía responder externos como excepción, sin indicar por qué. En globales que requieren
respuesta el servidor aceptaba su envío, pero la interfaz ocultaba la acción.

# Objetivo

Conservar la excepción para no dejar vencer un trámite, con una justificación trazable y
la misma regla en la interfaz y el servidor.

# Exclusiones

- Permisos de Funcionario y Ventanilla. Ventanilla sigue sin responder.
- Internos individuales: el Administrador sigue recibiendo `403`.
- PDF obligatorio, estados, plazos, numeración, entregas, portal, esquema y datos.
- Respuestas anteriores del Administrador: no se completan ni se modifican.

# Contrato y reglas

`POST /api/radicados/:numero_radicado/respuesta` agrega el campo `motivo_excepcion`.

- Obligatorio si quien responde es `administrador`, en cualquier momento del plazo. De 10
  a 2.000 caracteres sin espacios en los extremos. Decisión del responsable, 2026-12-29.
- Si falta o no cumple: `400` con `Indica el motivo por el que respondes en nombre de la
  dependencia (10 a 2.000 caracteres).`. No cambia el radicado y se eliminan los PDF.
- Se valida después del acceso, el tipo y el estado: se conservan los `403`, `404` y `409`
  anteriores.
- En globales que requieren respuesta, el Administrador responde por la dependencia
  responsable. Reemplaza en ese punto la regla 1 de FEAT-032.
- Si lo envía un funcionario, se ignora y no se guarda.
- Repetir el envío responde `409`, como antes.

# Datos

Sin migración. El motivo se guarda en `historial_radicado.motivo`, en el evento
`respuesta_enviada` y dentro de la misma transacción:
`Respuesta registrada por el Administrador en nombre de <dependencia>. Motivo: <motivo>`.

# Reglas de seguridad

- El rol sale de la cuenta autenticada, nunca del formulario.
- El motivo solo se expone en el historial, con su control de acceso actual:
  Administrador, Ventanilla y la dependencia responsable. No forma parte de la respuesta
  ni del portal ciudadano.

# Comportamiento del frontend

Ver `ventanilla/specs/105-respuesta-excepcional-administrador.md`.

# Criterios de aceptación

**Dado que** un Administrador responde un externo o un global sin motivo válido

**Cuando** el servidor recibe la solicitud

**Entonces** responde `400`, el radicado no cambia y no quedan PDF huérfanos.

# Plan de pruebas

- `test/respuesta-administrador.test.js` y `test/transacciones-fallos.test.js`.
- `test/traslados-mysql.test.js`: externo, global, interno y funcionario.
- `npm test`, `npm run test:mysql`, `npm run specs:check` y `git diff --check`.

# Evidencia de verificación — 2026-12-29

- `npm test`: 370 aprobadas, 13 omitidas (requieren MariaDB), 0 fallidas.
- `npm run test:mysql` en la instancia exclusiva `127.0.0.1:3307`: 56 aprobadas, 0
  fallidas, sin bases remanentes.
- Revisión humana aprobada por el responsable el 2026-12-30:
  - Administrador en un externo: envío bloqueado sin motivo y sin PDF, respuesta guardada
    y motivo visible en la trazabilidad.
  - Funcionario en un global: el formulario no pide motivo.
  - Administrador en un global: solo se vio la acción **Responder**. El envío en globales y
    el bloqueo en internos individuales quedan cubiertos por las pruebas automáticas.

# Despliegue y rollback

Publica primero el frontend y luego reinicia el backend: la versión anterior del servidor
ignora el campo nuevo. Para revertir, primero el backend. Los motivos se conservan.

# Decisiones abiertas

Jurídica debe confirmar que el Administrador puede firmar en nombre de una dependencia
antes de usarlo en producción.

# Trazabilidad

- Backend: `server.js`.
- Frontend: FE-105.
- Migraciones: ninguna.
- Documentación: `README.md` y spec 032.
