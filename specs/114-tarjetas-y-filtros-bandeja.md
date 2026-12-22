---
id: FEAT-114
title: Tarjetas «Por vencer» y «Vencidos» y filtros de la bandeja
status: completed
risk: medium
repositories:
  - backend
  - ventanilla
---

# Contexto

La tarjeta «Críticos» mezcla dos urgencias: lo que está por vencer y lo que ya
venció. El filtro «Tipo de comunicación» ofrece «No especificado», aunque la
radicación exige Interna o Externa. Además, la bandeja de funcionarios aún cuenta
globales que su dependencia responsable ya respondió, a diferencia del panel de
alertas (FIX-113).

# Objetivo

Separar «Críticos» en dos tarjetas, retirar «No especificado» de la pantalla y
aplicar la regla del global respondido a todos los roles.

# Exclusiones

- La API sigue aceptando `criticos=1` y `tipo_comunicacion=sin-tipo`, y
  conserva `resumen.criticos`, por compatibilidad.
- Sin cambios en permisos, dashboard, exportación, `legacy/`, esquema ni datos.
- Los números del dashboard se calculan aparte y pueden diferir de la bandeja.

# Contrato y reglas

- `/api/radicados` agrega `resumen.por_vencer` y `resumen.vencidos`, enteros.
  Su suma es `resumen.criticos`.
- Los campos de `resumen` no cambian con ningún filtro, tampoco con
  `indicador=por_vencer|vencidos`. Sustituye la excepción de FIX-113.
- Un global que requiere respuesta y ya fue respondido por su responsable no
  cuenta como por vencer ni vencido en ninguna presentación ni rol. Decisión del
  responsable, 2026-12-22.
- Las tarjetas usan el filtro `indicador` existente, el mismo de los enlaces del
  dashboard. Son excluyentes entre sí, se quitan al pulsarlas de nuevo y muestran
  su estado con `aria-pressed`.

# Criterios de aceptación

- Cada tarjeta coincide con el total de su lista filtrada sin otros filtros.
- Al llegar desde el dashboard con `indicador=vencidos`, la tarjeta aparece activa.
- Los filtros de tipo ofrecen solo Todos, Interna y Externa en todos los roles.
- Las tarjetas se reacomodan en pantallas pequeñas.

# Plan de pruebas

- `test/consulta-paginada.test.js` y `test/consulta-mysql.test.js`.
- `tests/react/ConsultaRadicados.test.jsx` y `npm run build`.
- `npm test`, `npm run test:mysql`, `npm run specs:check` y `git diff --check`.

# Rollback

Revertir código, pruebas, spec e índice en ambos repositorios, primero el
frontend. No requiere migración.

# Evidencia de verificación — 2026-12-22

- Las pruebas nuevas de `test/consulta-paginada.test.js` y las 4 de
  `ConsultaRadicados` fallan sin el cambio y pasan con él.
- `npm test`: 351 aprobadas, 13 omitidas (requieren MariaDB), 0 fallidas.
- Los 12 archivos de `test:mysql`, en `127.0.0.1:3307` y repartidos en tres grupos
  simultáneos: 53 aprobadas, 0 fallidas. Sin bases remanentes.
- React completo: 448 aprobadas. `npm run build`, `npm run lint:css`,
  `npm run test:loopback`, `npm run specs:check` y `git diff --check`: aprobados.
- Omitido: `npm run test:visual`, no autorizado. Se actualizó su fixture de
  `resumen`.
- Revisión humana — 2026-12-22: aprobada por el responsable. Administrador: Total
  77, «Por vencer» 1 y «Vencidos» 6 (suman los 7 «Críticos» anteriores), números
  fijos al filtrar, tipo con solo Todos, Interna y Externa, y tarjeta «Vencidos»
  activa al llegar desde el dashboard. Funcionario de SEDAM, no responsable: el
  global sin respuesta aparece en «Por vencer» y el ya respondido en ninguna.
- Pantalla pequeña (440 px): capturas revisadas solo con el funcionario; las
  tarjetas se acomodan en dos columnas sin cortarse.
