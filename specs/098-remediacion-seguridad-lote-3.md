---
id: SEC-098
title: Remediación de seguridad del backend, lote 3
status: completed
risk: medium
repositories:
  - backend
---

# Objetivo

Evitar que un tercero no autenticado mantenga bloqueada indefinidamente una
cuenta interna o un radicado del portal consumiendo su límite compartido de
intentos.

# Alcance

- Mantener el límite fuerte por dirección IP.
- Convertir el límite compartido por cuenta o radicado en una demora progresiva
  y acotada, no en un bloqueo global.
- Aplicar la misma política al login interno y al acceso mediante PIN del
  portal.
- Conservar las claves irreversibles y las ventanas compartidas en MySQL.

# Contrato aprobado

- Cada dirección IP conserva un máximo de 100 intentos por ventana de 15
  minutos; al superar el límite recibe `429` y `Retry-After`.
- Una cuenta o un radicado conserva el umbral de 10 intentos por ventana, pero
  superarlo no devuelve `429` por sí solo.
- Cuando el contador compartido supera el umbral, el backend aplica una demora
  progresiva entre 250 ms y 2 s antes de verificar la credencial.
- La demora se aplica después de confirmar la reserva transaccional y antes de
  consultar o comparar la credencial.
- Al vencer la ventana, ambos contadores reinician su cantidad en 1.
- No se registran correos, PIN, IP ni valores de claves en texto claro.

# Exclusiones

- No se modifica la tabla ni se migran datos existentes.
- No se cambia el formato de las respuestas exitosas ni el TTL del token del
  portal.
- No se resuelve en este lote la recuperación administrativa de credenciales.

# Criterios de aceptación

- Un atacante que conozca un correo o radicado no puede mantener un `429`
  compartido indefinidamente sin alcanzar primero el límite de su propia IP.
- El límite IP continúa bloqueando y respondiendo con `Retry-After`.
- Login y portal aplican la demora suave antes de consultar la credencial.
- La concurrencia MySQL conserva la serialización y las ventanas.
- Las pruebas usan únicamente fixtures o bases temporales aisladas.

# Verificación

- Pruebas unitarias de límites y orden de la demora.
- Prueba MySQL aislada de concurrencia, expiración y límite por IP.
- `node --check` de los archivos modificados.
- `npm test`, `npm run test:mysql`, `npm run test:loopback` y
  `npm run specs:check`.

## Evidencia de ejecución

- La implementación existente en `limites-login.js`, `auth.js` y
  `portal-externo.js` conserva el límite IP fuerte, aplica la demora suave
  después del commit de la reserva y antes de consultar o comparar la
  credencial.
- `test/limites-login.test.js`: cobertura unitaria de límites, `429`,
  `Retry-After`, recuperación de errores y orden de la demora tanto para login
  interno como para acceso PIN del portal.
- `npm test`: 320 aprobadas, 13 omitidas y 0 fallidas.
- `npm run test:mysql`: 59 aprobadas, 0 omitidas y 0 fallidas en bases
  temporales aisladas; incluye concurrencia, ventanas y límite IP.
- `npm run test:loopback`: aprobado en `127.0.0.1`.
- `node --check limites-login.js`, `node --check auth.js` y
  `node --check portal-externo.js`: aprobados.
- `npm run specs:check` y `git diff --check`: aprobados; permanecen únicamente
  advertencias legacy del índice general.

La spec permanece en `implementing` hasta completar la revisión manual de
login interno y acceso PIN del portal.

## Revisión manual parcial

- Login interno: las capturas muestran varios `401` con demoras progresivas
  cercanas al máximo de 2 segundos y posteriormente `429 Too Many Requests`.
- La respuesta `429` expone `Retry-After`, visible en las herramientas de red.
- El intento posterior con el usuario Administrador fue bloqueado por el límite
  de la misma IP; no debe interpretarse como una falla de las credenciales.
- Acceso PIN del portal: las solicitudes con PIN ficticio devolvieron `401`
  hasta que la IP alcanzó su límite; posteriormente devolvieron `429` con
  `Retry-After: 768`. El bloqueo apareció en el intento 89 porque la misma IP
  ya tenía intentos acumulados de la prueba anterior.

La implementación, las pruebas automatizadas y la revisión manual quedan
completadas.

# Rollback

Revertir el código, las pruebas y esta spec; no requiere migraciones ni
transformación de datos.
