---
id: SEC-105
title: Remediación de seguridad del portal, costo uniforme del PIN
status: completed
risk: low
repositories:
  - backend
---

# Objetivo

Evitar que el tiempo de comparación bcrypt revele si un radicado tiene acceso
activo al portal externo.

# Alcance

- Usar un hash ficticio bcrypt con el mismo costo que los PIN reales.
- Mantener la respuesta pública genérica para credenciales inválidas.
- Agregar una prueba de regresión sobre el costo del hash ficticio.

# Exclusiones

- No cambiar PIN existentes ni datos de usuarios.
- No modificar migraciones, sesiones, TTL ni límites de intentos.
- No alterar el contrato de éxito o error del portal.

# Criterios de aceptación

- El hash ficticio usado cuando no existe el radicado tiene costo bcrypt 12,
  igual que `COSTO_BCRYPT_PIN`.
- El acceso con radicado inexistente continúa respondiendo `401` sin revelar
  si el radicado existe.
- Las pruebas usan fixtures y bases temporales cuando requieren MySQL.

# Verificación

- Prueba unitaria del hash ficticio.
- `node --check portal-externo.js`.
- `npm test`.
- `npm run test:mysql`.
- `npm run test:loopback`.
- `npm run specs:check`.
- `git diff --check`.

## Evidencia de ejecución

- `portal-externo.js` usa un hash ficticio bcrypt con costo 12, igual al costo
  de los PIN reales.
- La prueba unitaria confirma que un radicado inexistente mantiene la respuesta
  `401` y utiliza un hash con prefijo `$2b$12$`.
- `npm test`: 321 aprobadas, 13 omitidas y 0 fallidas.
- `npm run test:mysql`: 59 aprobadas, 0 omitidas y 0 fallidas en bases
  temporales aisladas.
- `npm run test:loopback`: aprobado.
- `node --check portal-externo.js`: aprobado.
- `npm run specs:check` y `git diff --check`: aprobados; permanecen únicamente
  advertencias legacy del índice general.
- Revisión manual del cambio: no modifica PIN, usuarios, migraciones, sesiones
  ni contratos HTTP.

La implementación, las pruebas y la revisión de seguridad quedan completadas.

# Rollback

Revertir el hash ficticio, la prueba y esta spec; no requiere migración ni
transformación de datos.
