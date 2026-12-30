---
id: FIX-119
title: Deadlock al radicar en simultáneo con la misma cuenta
status: completed
risk: medium
repositories:
  - backend
---

# Contexto

`POST /api/radicados` con `Idempotency-Key` reserva el intento en
`intentos_radicacion`, valida catálogos, revalida la cuenta y guarda el radicado,
todo en una transacción. La prueba «SEC-115: radicar responde 422…» de
`test/recepcion-rendimiento-mysql.test.js` falla de forma intermitente: una de
cinco radicaciones simultáneas responde `500`.

# Problema

Si una misma cuenta envía varias radicaciones a la vez (dos pestañas, o varias
personas con el mismo usuario), alguna puede responder «Error interno del
servidor al guardar el registro». Ese radicado no se guarda y su transacción se
revierte completa: no quedan datos a medias, pero la persona debe reintentar.

## Causa

Dos transacciones, A y B, de la misma cuenta:

1. A y B insertan su reserva. La clave foránea `fk_024_intento_actor` hace que
   InnoDB tome un bloqueo compartido (`S`) sobre la fila de esa cuenta en
   `usuarios`. Los bloqueos `S` conviven, así que ambas continúan.
2. `revalidarCuentaParaCommit` (`auth.js`) pide el bloqueo exclusivo (`X`) de la
   misma fila con `FOR UPDATE`.
3. A espera a que B suelte su `S` y B espera a que A suelte el suyo. MariaDB
   detecta el ciclo y cancela una con `ER_LOCK_DEADLOCK`.

Es intermitente porque la limpieza de intentos vencidos (`DELETE`), previa a la
reserva, puede poner en fila a las peticiones. Solo chocan cuando varias pasan la
limpieza antes de la primera inserción.

# Objetivo

Que las radicaciones simultáneas de una misma cuenta terminen todas en `200`, cada
una con su número.

# Fuera de alcance

- Cambiar `revalidarCuentaParaCommit`, que comparten respuestas, entregas,
  traslados, catálogos y portal.
- Clave foránea, esquema, limpieza de intentos y numeración.
- Reintentos automáticos en frontend o backend.

# Comportamiento esperado

Opción elegida: en `server.js`, después de `beginTransaction()` y antes de
`reservarIntento`, bloquear la cuenta:

```sql
SELECT id FROM usuarios WHERE id = ? FOR UPDATE
```

- La segunda petición de la misma cuenta espera desde el inicio, sin tener ningún
  bloqueo, y no puede formarse el ciclo.
- La revalidación final se conserva donde está, con las mismas reglas y mensajes.
- El orden de bloqueo pasa a ser cuenta y después catálogo, el mismo que ya usa la
  gestión de dependencias.
- Cuentas distintas no se bloquean entre sí en este paso.

## Alternativas

| Alternativa | Resultado | Por qué no se recomienda |
| --- | --- | --- |
| `LOCK IN SHARE MODE` en `revalidarCuentaParaCommit` | También elimina el fallo | Cambia un control de seguridad que usan muchas otras operaciones |
| Reintentar ante `ER_LOCK_DEADLOCK` | No se probó | Oculta la causa y obliga a repetir la transacción completa |
| Quitar la clave foránea | No se probó | Pierde integridad y exige una migración |

# Contrato de API

Sin cambios en ruta, entrada, salida ni códigos HTTP. Repetir la misma clave sigue
devolviendo la respuesta ya confirmada.

# Cambios de base de datos

Ninguno. Sin migración.

# Reglas de seguridad

- La cuenta desactivada durante la carga sigue recibiendo `403`.
- Desactivar una cuenta espera a que termine la radicación en curso, como hoy,
  pero desde la reserva y no solo desde la revalidación.

# Comportamiento del frontend

Sin cambios.

# Criterios de aceptación

## Escenario 1: misma cuenta

**Dado que** cinco peticiones de una cuenta coinciden antes de reservar su intento

**Cuando** se procesan

**Entonces** las cinco responden `200` con números distintos.

## Escenario 2: cuentas distintas

**Dado que** cinco cuentas radican a la vez

**Cuando** se procesan

**Entonces** las cinco responden `200`.

## Escenario 3: misma clave

**Dado que** dos peticiones simultáneas usan la misma clave y los mismos datos

**Cuando** se procesan

**Entonces** se crea un solo radicado y ambas reciben el mismo número.

# Plan de pruebas

- MariaDB dedicada, `test/recepcion-rendimiento-mysql.test.js`: dos casos FIX-119
  (misma cuenta y misma clave). Vacían los intentos de la base temporal y retienen
  la primera reserva hasta que llega otra, para que el fallo no dependa del azar.
  Deben fallar sin la corrección y aprobar con ella.
- `test:mysql` completo, `npm test` y `npm run specs:check`.

# Reversión

Retirar la consulta agregada. No hay datos que revertir.

# Evidencia del diagnóstico — 2026-12-30

En `127.0.0.1:3307`, con copias temporales del backend y datos ficticios:

- `SHOW ENGINE INNODB STATUS`: ambas transacciones tienen `S` y esperan `X` sobre
  la misma fila de `usuarios`, en la consulta de `revalidarCuentaParaCommit`.
- Dos conexiones con reserva previa: `ER_LOCK_DEADLOCK`. Sin ella: ninguno.
- Peticiones HTTP coincidentes, en tres tandas de cinco:

| Variante | Misma cuenta | Cuentas distintas |
| --- | --- | --- |
| Código actual | 2 fallos de 15 | 0 de 15 |
| Opción recomendada | 0 de 15 | 0 de 15 |
| Bloqueo compartido | 0 de 15 | 0 de 15 |

# Evidencia de la implementación — 2026-12-30

- Aprobada por el responsable y aplicada en `server.js`.
- Casos FIX-119: sin la corrección fallan 4 de 4 ejecuciones; con ella aprueban
  4 de 4.
- Los 12 archivos de `test:mysql`, repartidos en grupos simultáneos: 58 pruebas
  aprobadas y 0 fallidas. Después solo se ajustó la preparación de los casos
  FIX-119, y ese archivo se repitió. Sin bases remanentes.
- `npm test`: 374 aprobadas y 13 omitidas, que requieren MariaDB.
- Revisión humana aprobada por el responsable el 2026-12-30: radicación
  normal guardada con el backend reiniciado. La simultaneidad la cubren las pruebas.

# Trazabilidad

- Código: `server.js`, `idempotencia.js`, `auth.js` y
  `migrations/024_integridad_referencial.js`.
- Detectado al ejecutar `test:mysql` para
  [FEAT-118](118-filtros-indicadores-dashboard.md).
