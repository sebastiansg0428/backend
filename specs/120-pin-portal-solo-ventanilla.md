---
id: SEC-120
title: El Funcionario no recibe el PIN del portal y cada consulta queda registrada
status: completed
risk: medium
repositories:
  - backend
  - ventanilla
---

# Contexto

**Ver comprobante** pide el PIN de los radicados externos para dibujar el QR y el PIN. La
spec 092 lo permitía también al Funcionario con acceso al radicado y no dejaba registro.

# Problema

El PIN identifica al ciudadano en el portal. Con él, quien respondió el radicado podía
confirmar el recibo en nombre del ciudadano y dejarlo en `Entregado`, sin que el historial
mostrara que había visto el PIN.

# Objetivo

Que solo reciba el PIN quien entrega el comprobante al ciudadano, y que cada consulta sea
trazable.

# Exclusiones

- Portal ciudadano, acuse, cifrado del PIN, numeración, estados, plazos y esquema.
- Emisión y rotación del PIN: siguen siendo solo del Administrador; únicamente se agrega
  su registro.
- PIN que un funcionario haya visto antes: se reemplazan con **Rotar PIN**.

# Contrato y reglas

`GET /api/public/portal/reimpresion/:numero_radicado`:

- Solo Administrador y Ventanilla. El Funcionario recibe `403`, incluso si su dependencia
  es la responsable. Reemplaza en ese punto la Fase 4b de la spec 092.
- La respuesta correcta no cambia: `success`, `numero_radicado` y `portal_pin`, con
  `Cache-Control: no-store`.
- Se conservan `400`, `404` y `409` para los roles autorizados.
- Cada entrega del PIN registra un evento `comprobante_pin_consultado`. Los rechazos no.

`POST /api/public/portal/pin` conserva su contrato y registra `pin_portal_generado`, con un
texto distinto si es el primer PIN o una rotación. Decisión del responsable, 2026-12-30. El
comprobante que se abre justo después reutiliza ese PIN y no agrega otro evento.

# Datos

Sin migración: `historial_radicado.event_type` es `VARCHAR(80)`. El evento guarda actor,
rol, sesión y hora con el registro habitual.

# Reglas de seguridad

- El rol sale de la cuenta autenticada.
- El evento se escribe en la misma transacción. Si no se puede registrar, no se entrega el
  PIN y, en una rotación, el anterior sigue vigente.
- El PIN nunca se guarda en el historial, en logs ni en el informe Excel.
- Riesgo que permanece: Administrador y Ventanilla ven el PIN porque lo entregan.

# Comportamiento del frontend

Ver `ventanilla/specs/108-comprobante-funcionario-sin-pin.md`.

# Criterios de aceptación

**Dado que** un Funcionario tiene acceso a un radicado externo

**Cuando** solicita la reimpresión

**Entonces** recibe `403`, sin PIN, y no se registra ningún evento.

**Dado que** Ventanilla solicita la reimpresión

**Cuando** el servidor entrega el PIN

**Entonces** el historial tiene un evento más, con su nombre y sin el PIN.

**Dado que** el Administrador rota el PIN de un radicado externo

**Cuando** el servidor confirma el PIN nuevo

**Entonces** el historial muestra quién lo rotó y cuándo, sin ningún PIN.

# Plan de pruebas

- `test/reimpresion-pin.test.js`: roles, evento, fallo del registro y ausencia del PIN.
- `test/portal-externo-mysql.test.js`: roles e historial con SQL real.
- `npm test`, `npm run test:mysql`, `npm run specs:check` y `git diff --check`.

# Despliegue y rollback

Publica primero el frontend: con el anterior, el Funcionario vería un error al abrir el
comprobante de un externo. Para revertir, primero el backend. Los eventos se conservan.

# Evidencia de verificación — 2026-12-30

- `npm test`: 385 aprobadas, 13 omitidas (requieren MariaDB), 0 fallidas.
- Suite MySQL en la instancia exclusiva `127.0.0.1:3307`: 58 aprobadas, 0 fallidas, sin
  bases remanentes. Tras agregar la rotación se repitieron `portal-externo-mysql` y
  `consulta-mysql`: aprobadas.
- Revisión humana aprobada por el responsable el 2026-12-30, con un radicado de prueba:
  comprobante sin PIN para el Funcionario y con PIN para Ventanilla y Administrador, ambos
  eventos en el historial, PIN anterior rechazado por el portal y PIN nuevo aceptado.

# Trazabilidad

- Backend: `portal-externo.js` y `audit-log.js`.
- Frontend: FE-108.
- Migraciones: ninguna.
- Documentación: spec 092.
