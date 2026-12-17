---
id: SEC-103
title: Remediación de seguridad del backend, lote 8
status: completed
risk: medium
repositories:
  - backend
---

# Objetivo

Evitar que una consulta paginada de radicados o alertas cargue y recorra un
conjunto ilimitado de candidatos en memoria.

Cubre el hallazgo `F-324417f50a`: las consultas paginadas de radicados hacen un
escaneo de candidatos sin límite.

# Diagnóstico

`consultarPagina` obtiene todos los candidatos que podrían ser críticos y
calcula el semáforo en JavaScript para conservar las reglas de días hábiles,
calendario y festivos. La consulta actual no tiene `LIMIT`, aunque la respuesta
solo necesita una página pequeña.

# Alcance

- Procesar candidatos en lotes acotados mediante un cursor interno estable.
- Mantener el orden actual por fecha, número de radicado y asignación.
- Mantener los resultados, totales y campos exitosos cuando el conjunto está
  dentro del presupuesto.
- Establecer un máximo de candidatos examinados por solicitud.
- Responder con `422` y un mensaje seguro cuando una consulta exceda el
  presupuesto, solicitando filtros más específicos.
- Conservar el cálculo de semáforo en JavaScript y las reglas de autorización
  existentes.
- Agregar pruebas unitarias y una verificación MySQL temporal con un dataset
  grande.

# Exclusiones

- No cambiar permisos, rutas ni nombres de campos exitosos.
- No reemplazar el cálculo de días hábiles, festivos o calendario por una
  aproximación SQL.
- No cambiar la presentación del semáforo ni el orden de resultados.
- No modificar la ruta legacy sin paginación, salvo que el diagnóstico
  demuestre que reutiliza esta consulta.
- No modificar migraciones ni datos productivos.
- No modificar el portal público.

# Contrato y reglas

- Cada lectura de candidatos usa `LIMIT` y un cursor basado en la última fila
  leída; no usa `OFFSET` para avanzar el escaneo interno.
- El lote interno será de 250 candidatos.
- El presupuesto máximo será de 10.000 candidatos por solicitud.
- Si se alcanza el presupuesto y existen más candidatos, la operación se revierte
  y responde `422` con:
  `La consulta es demasiado amplia. Aplica filtros mas especificos.`
- No se devuelve una página parcial ni un total incompleto.
- Las consultas que terminan dentro del presupuesto conservan sus totales,
  páginas, contadores, alertas y orden actuales.
- El límite de candidatos es independiente del límite público de resultados.
- Los valores del cursor se envían como parámetros preparados.

# Criterios de aceptación

- El SQL de candidatos siempre contiene un `LIMIT` acotado.
- No se examinan más de 10.000 candidatos en una solicitud.
- Una consulta que supera el presupuesto responde `422` sin resultados
  parciales y libera o revierte la conexión.
- Una consulta dentro del presupuesto conserva resultados y contadores.
- Se mantienen los permisos por rol y dependencia.
- La consulta normal, agrupada, crítica y de alertas conserva su comportamiento
  dentro del presupuesto.
- El benchmark aislado conserva resultados y registra latencia, filas y bytes.
- Las pruebas usan únicamente fixtures o bases temporales `ventanilla_*`.

# Verificación

- Pruebas unitarias de cursor, lotes, presupuesto y respuesta `422`.
- `test/consulta-paginada.test.js`.
- Benchmark de consultas sobre base temporal con 10.000 radicados.
- `node --check consulta-radicados.js`.
- `node --check server.js`.
- `npm test`.
- `npm run test:mysql`.
- `npm run test:loopback`.
- `npm run specs:check`.
- `git diff --check`.

# Rollback

Revertir el código, pruebas y esta spec. No requiere migración ni
transformación de datos.

# Evidencia de ejecución

Implementado en la rama `security/lote-8-paginacion` el 14 de diciembre de
2026. La revisión manual y el cierre documental se completaron el 16 de
diciembre de 2026.

- `node --check consulta-radicados.js`, `node --check server.js`,
  `node --check scripts/run-tests.cjs` y `node --check
  test/consulta-presupuesto-mysql.test.js`: sin errores.
- `npm test`: 319 aprobadas, 13 omitidas y 0 fallidas.
- `npm run test:mysql`: 59 aprobadas, 0 omitidas y 0 fallidas.
- `npm run test:loopback`: OK en `127.0.0.1`.
- `npm run specs:check`: 0 errores; permanecen advertencias heredadas.
- `git diff --check`: sin errores.
- Prueba MySQL aislada con 10.000 radicados: aprobada; los candidatos se
  procesaron en lotes de 250 y el límite observado fue 251 por la fila de
  comprobación. La base temporal fue eliminada al finalizar.
- Benchmark aislado sobre base temporal: 39 escenarios ejecutados con
  resultados y respuestas exitosas; la fuente fue `ventanilla_unica_test` y no
  se modificó.
- Revisión manual de radicados: las páginas 1, 2 y 3 conservaron el orden, no
  presentaron duplicados y la página 3 informó `has_more: false`.
- Revisión manual de alertas: la respuesta HTTP fue `200`; se verificaron 6
  alertas en 2 páginas de 5 elementos, con la alerta por vencer ubicada en la
  segunda página. Los contadores globales y los contadores de la página se
  interpretaron separadamente.
- Revisión manual de permisos: Administrador y Ventanilla conservaron la
  búsqueda por dependencia con respuesta exitosa. Funcionario conservó las
  búsquedas por radicado, nombre, cédula y NIT, sin filtro de dependencia en la
  interfaz.
- Verificación directa server-side con una sesión de Funcionario:
  `GET /api/radicados?pagina=1&limite=25&alcance_dependencia=todos&dependencia_busqueda_id=1`
  respondió `403` con el mensaje seguro de restricción por rol. No se devolvió
  información de radicados en esa solicitud.
- La auditoría incremental contra el baseline se ejecutará posteriormente, una
  vez corregida o ajustada la mayor parte de los hallazgos de la auditoría de
  seguridad realizada previamente. Esta actividad queda fuera del alcance del
  Lote 8 y no afecta su estado completado.
