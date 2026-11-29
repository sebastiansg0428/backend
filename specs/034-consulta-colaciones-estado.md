---
id: BUG-CONSULTA-COLLATIONS-ESTADO
title: Compatibilidad de colaciones en consulta de radicados
status: completed
risk: low
---

# Problema

La consulta paginada compara estados provenientes de `radicados` y
`radicado_dependencias`, cuyas columnas pueden tener colaciones distintas en
instalaciones MariaDB existentes. La expresión directa produce
`ER_CANT_AGGREGATE_2COLLATIONS` y la interfaz muestra error 500.

# Decisión

Normalizar a `utf8mb4_unicode_ci` únicamente la expresión derivada usada para
filtrar estados respondidos. Cada columna se convierte y colaciona antes de
combinarla; después se aplican `COALESCE`, `TRIM`, `LOWER` y la comparación con
`respondido`. No se modifican tablas, datos, migraciones, contratos API ni la
colación física de columnas históricas.

# Aceptación

- La consulta paginada de radicados no falla cuando las columnas tienen
  colaciones distintas.
- Los radicados respondidos siguen fuera del cálculo de pendientes y alertas.
- Las consultas de catálogos, entregas y estados conservan su comportamiento.
- Las pruebas de consulta y el build pasan.

# Verificación aislada

La prueba MySQL crea una base temporal, confirma `SELECT DATABASE()`, asigna
colaciones distintas a `radicados.estado` y `radicado_dependencias.estado`, y
ejecuta la consulta paginada con estados que incluyen espacios y mayúsculas
mixtas. Comprueba que `TRIM`, `LOWER` y la comparación posterior no producen
errores de colación y que los estados `Respondido` siguen fuera de pendientes y
alertas. La base temporal se elimina al finalizar.

La spec queda en `completed` después de la implementación, las verificaciones y
la revisión humana.
