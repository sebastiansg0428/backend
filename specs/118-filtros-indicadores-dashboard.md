---
id: FEAT-118
title: Filtros de dependencia y tipo en los indicadores del dashboard
status: completed
risk: medium
repositories:
  - backend
  - ventanilla
---

# Contexto

El dashboard (FEAT-DASHBOARD-INDICADORES, spec 096) ofrecía filtros de estado,
dependencia, tipo, usuario y evento que solo afectaban al informe Excel. En la
pantalla parecían filtrar los indicadores, pero los números no cambiaban.

# Objetivo

Que dependencia y tipo de comunicación filtren los indicadores, el Excel y el
listado de «Ver radicados» con el mismo criterio.

# Fuera de alcance

- Estado, usuario y evento siguen siendo filtros exclusivos del Excel. Decisión
  del responsable, 2026-12-30.
- Sin cambios en `/api/radicados`, permisos, exportación, esquema ni datos.
- El cálculo de «Por vencer» y «Vencidos» no cambia: cuentan radicados recibidos
  dentro del periodo elegido.

# Contrato de API

`GET /api/dashboard/indicadores?desde=&hasta=&dependencia_id=&tipo_comunicacion=`

- `dependencia_id`: entero positivo, opcional. Incluye los radicados dirigidos a
  la dependencia y los globales que la tienen asignada, igual que el Excel.
- `tipo_comunicacion`: `interna` o `externa`, opcional.
- Vacíos o ausentes, no filtran y los números son los de la spec 096.
- Un valor inválido devuelve `400` antes de abrir una conexión.
- `filtros` agrega `dependencia_id` y `tipo_comunicacion`, con `null` si no se
  usan. Los demás campos no cambian.
- Se conservan el rol exclusivo de Administrador y `Cache-Control: no-store`.

# Integración

- El frontend envía los dos filtros en el enlace a `consultar.html`, que los
  aplica con `tipo_comunicacion`, `dependencia_busqueda_id` y
  `alcance_dependencia=recibidos`, ya existentes en `/api/radicados`.
- La interfaz se describe en FE-107 (`ventanilla/specs/107-redisenio-dashboard.md`).

# Diferencias conocidas

Existían antes y no se corrigen aquí:

- «Por vencer» y «Vencidos» pueden diferir del listado en radicados globales
  (FIX-113 y FEAT-114).
- Un radicado antiguo sin tipo de comunicación no entra en el filtro del
  dashboard ni del Excel, pero el listado puede deducirlo del tipo de documento.

# Criterios de aceptación

- Con dependencia y tipo, `indicadores.total` coincide con el total del listado
  agrupado para los mismos filtros.
- Los cuatro resultados (indicadores y tres distribuciones) usan el mismo filtro.
- Un radicado global asignado a la dependencia cuenta una sola vez.
- Sin los filtros nuevos, la consulta usa los mismos valores que antes.

# Plan de pruebas

- `test/dashboard-indicadores.test.js`: filtros válidos, vacíos e inválidos, y
  SQL parametrizado con conexión simulada.
- `test/consulta-mysql.test.js`: coincidencia con el listado en MariaDB aislada.
- `npm test`, `npm run test:mysql`, `npm run specs:check` y `git diff --check`.

# Rollback

Revertir código, pruebas, spec e índice, primero el frontend. No requiere
migración.

# Evidencia de verificación — 2026-12-30

- `npm test`: 374 aprobadas, 13 omitidas (requieren MariaDB), 0 fallidas. Incluye
  4 pruebas nuevas en `test/dashboard-indicadores.test.js`.
- `npm run specs:check` y `git diff --check`: aprobados.
- Los 12 archivos de `test:mysql`, en `127.0.0.1:3307` y repartidos en grupos
  simultáneos: 11 aprobados y 1 con un caso fallido. El caso nuevo del dashboard,
  en `test/consulta-mysql.test.js`, aprobó. Sin bases remanentes.
- Fallo funcional ajeno a esta spec: «SEC-115: radicar responde 422…», en
  `test/recepcion-rendimiento-mysql.test.js`, es intermitente. Al enviar cinco
  radicaciones simultáneas del mismo usuario, una puede responder `500` por
  `ER_LOCK_DEADLOCK` en `revalidarCuentaParaCommit`. Repetido sobre el commit
  `ce23ca4`, sin estos cambios, falló 3 de 6 veces; con ellos, 0 de 4 en otra tanda
  con menos carga. Corregido
  en [FIX-119](119-deadlock-radicacion-simultanea.md).
- `test/consulta-mysql.test.js` también comprueba que el total del dashboard para
  una dependencia es igual al que ve su funcionario en la bandeja: aprobado.
- Revisión humana aprobada por el responsable el 2026-12-30: totales
  comparados con la bandeja del funcionario, «Ver radicados» y Excel.
