---
id: FEAT-116
title: PDF obligatorio al responder un radicado
status: completed
risk: medium
repositories:
  - backend
  - ventanilla
---

# Contexto

`POST /api/radicados/:numero_radicado/respuesta` aceptaba respuestas solo con texto.
La radicación ya exigía al menos un PDF.

# Objetivo

Que toda respuesta nueva quede respaldada por al menos un documento PDF.

# Exclusiones

- Respuestas ya registradas sin PDF: se conservan y se consultan igual.
- Permisos, estados, plazos, numeración, entregas, portal, esquema y datos.
- Los límites actuales: 10 a 10.000 caracteres, 5 archivos y 10 MB por archivo.

# Contrato y reglas

- La regla aplica a internas, externas y globales, y a Funcionario y Administrador.
  Decisión del responsable, 2026-12-29.
- Sin archivos en `archivos`, el servidor responde `400` con
  `Adjunta al menos un archivo PDF.`, el mismo mensaje de la radicación.
- Se valida después del contenido y antes de abrir la transacción: no se consulta ni
  modifica el radicado.
- La respuesta exitosa y los demás códigos no cambian.

# Reglas de seguridad

El servidor es la autoridad de la regla; el bloqueo de la interfaz solo orienta. Los
PDF conservan su validación de contenido real.

# Comportamiento del frontend

Ver `ventanilla/specs/104-pdf-obligatorio-en-respuesta.md`.

# Criterios de aceptación

**Dado que** un usuario autorizado envía un contenido válido sin PDF

**Cuando** el servidor recibe la solicitud

**Entonces** responde `400` y el radicado no cambia.

# Plan de pruebas

- `test/errores-http.test.js`: rechazo sin PDF y sin consultar el radicado.
- `test/traslados-mysql.test.js` y `test/consulta-mysql.test.js`: sus respuestas
  ficticias ahora llevan un PDF sintético.
- `npm test`, `npm run specs:check` y `git diff --check`.

# Evidencia de verificación — 2026-12-29

- `npm test`: 360 aprobadas, 13 omitidas (requieren MariaDB), 0 fallidas.
- `npm run test:mysql` en la instancia exclusiva `127.0.0.1:3307`: 55 aprobadas, 0
  fallidas, sin bases remanentes. Incluye el rechazo sin PDF a Funcionario y
  Administrador, sin cambiar el estado ni crear la respuesta.
- Revisión humana: aprobada el 2026-12-29. Confirmados el bloqueo sin PDF y el envío con PDF en un interno con
  Funcionario, y la consulta de una respuesta anterior sin PDF.

# Despliegue y rollback

Sin migración. Publica primero el frontend y luego reinicia el backend: así ninguna
pantalla anterior ofrece un envío que el servidor rechace. Para revertir, primero el
backend y después el frontend.

# Trazabilidad

- Backend: `server.js`.
- Frontend: FE-104.
- Migraciones: ninguna.
- Documentación: `README.md`.
