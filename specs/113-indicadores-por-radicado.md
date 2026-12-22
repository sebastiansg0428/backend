---
id: FIX-113
title: Indicadores de la bandeja agrupada por radicado
status: completed
risk: medium
repositories:
  - backend
---

# Contexto

En la presentación agrupada (administrador y ventanilla), «Total» cuenta
radicados, pero «Críticos» y «Registrados hoy» cuentan asignaciones por
dependencia. Al filtrar por críticos, por vencer o vencidos, la lista repite el
radicado una vez por dependencia. Además, «Total» cambia con los filtros,
mientras las otras tarjetas no dependen de la búsqueda.

# Objetivo

Que en la presentación agrupada los tres indicadores y las listas filtradas
cuenten y muestren cada radicado una sola vez.

# Exclusiones

- La presentación detallada (funcionarios) conserva su conteo. `/api/alertas`
  conserva el conteo por asignación, salvo la regla del global respondido.
- El dashboard y su exportación no se modifican.
- Sin cambios de rutas, campos, permisos, frontend, esquema ni datos.
- El efecto de `indicador=por_vencer|vencidos` sobre `resumen.criticos` se
  conserva: cuenta solo los críticos de ese nivel. **Sustituido por FEAT-114.**

# Contrato y reglas

Para `presentacion=agrupada`:

- `resumen.total` cuenta los radicados visibles para el usuario y no cambia con
  los filtros. El campo `total` sigue contando los resultados filtrados.
- `resumen.hoy` cuenta radicados distintos recibidos hoy.
- `resumen.criticos` cuenta un radicado si al menos una de sus asignaciones
  está en alerta o vencida. Decisión del responsable, 2026-12-22.
- Con `criticos=1` o `indicador=por_vencer|vencidos`, cada radicado aparece una
  vez, con `asignaciones` y `resumen_global`; `total`, `paginas` y `has_more`
  cuentan radicados.
- Un global que requiere respuesta y ya fue respondido por su dependencia
  responsable no es crítico, aunque otras dependencias sigan en `Recibido`. Su
  seguimiento por dependencia se conserva. Decisión del responsable,
  2026-12-22; sustituye la regla anterior, que sí lo incluía.
- La misma exclusión del global respondido aplica a `/api/alertas` para todos
  los roles. Sustituye la regla de la spec 036. Decisión del responsable,
  2026-12-22.
- Se conserva el límite de candidatos y su respuesta `422`.

# Criterios de aceptación

- Un radicado enviado a varias dependencias suma 1 en cada indicador, también
  si sus asignaciones quedan en lotes de candidatos distintos.
- La lista filtrada no repite radicados dentro de una página ni entre páginas.
- `resumen.total` es igual con y sin filtros.
- Los conteos de la bandeja de funcionarios no cambian; las alertas solo pierden
  los globales ya respondidos por su responsable.

# Plan de pruebas

- `test/consulta-paginada.test.js`: SQL simulado y asignaciones entre lotes.
- `test/consulta-mysql.test.js`: tarjetas, listas y páginas en MariaDB aislada.
- React `ConsultaRadicados`, `npm test`, `npm run test:mysql`,
  `npm run specs:check` y `git diff --check`.

# Rollback

Revertir código, pruebas, spec e índice. No requiere migración.

# Evidencia de verificación — 2026-12-22

- Implementación: `consulta-radicados.js`. Sin cambios en el frontend.
- La prueba unitaria nueva falla con el código anterior y pasa con el actual.
- `npm test`: 351 aprobadas, 13 omitidas (requieren MariaDB), 0 fallidas.
  `npm run test:loopback`, `npm run specs:check` y `git diff --check`:
  aprobados. React `ConsultaRadicados`: 139 aprobadas.
- `npm run test:mysql` en `127.0.0.1:3307`: 52 aprobadas y 1 fallida. El fallo
  era una expectativa errónea de la prueba nueva: el radicado heredado de los
  fixtures también está vencido (3 vencidos, no 2). Se corrigió la prueba, sin
  cambiar el código, y se repitió solo `test/consulta-mysql.test.js`: aprobada.
  No se repitió la suite completa.
- Recursos conservados del intento fallido, con datos ficticios: base
  `ventanilla_consulta_3b7db46cd94b` y carpeta `ventanilla-consulta-20JUpY`.
- Diferencia con el dashboard, por lectura del código: «Por vencer» y
  «Vencidos» del dashboard usan el estado general del radicado y excluyen los
  respondidos, entregados y enterados; la bandeja evalúa cada dependencia. Los
  números pueden diferir. Queda fuera de alcance.
- Regla del global respondido: la prueba en `test/consulta-mysql.test.js` falla
  sin el cambio y pasa con él. Después se repitieron los 12 archivos MariaDB (53
  aprobadas, 0 fallidas) y `npm test` (351 aprobadas, 13 omitidas, 0 fallidas).
- La base y la carpeta del primer intento fallido se eliminaron con autorización.
  También los del fallo previsto antes del cambio. No quedan restos.
- Regla en `/api/alertas`: la prueba unitaria falla sin el cambio y pasa con él.
  En MariaDB, administrador, ventanilla y la dependencia pendiente ven la alerta
  antes de la respuesta y dejan de verla después. Se repitieron los 12 archivos
  MariaDB (53 aprobadas, 0 fallidas) y `npm test` (351 aprobadas, 13 omitidas,
  0 fallidas).
- Revisión humana — 2026-12-22: tarjetas, filtro de hoy y filtro de críticos
  aprobados; con la regla del global respondido, «Críticos» pasó de 15 a 7 sin
  globales respondidos.
- Revisión humana del panel de alertas — 2026-12-22: aprobada con la dependencia
  SEDAM, no responsable. Un global interno ya respondido no aparece y uno sin
  respuesta sigue «Por vencer».
- Continúa en la spec 114: aplicar la regla del global respondido a la bandeja de
  funcionarios y separar «Críticos» en «Por vencer» y «Vencidos».
