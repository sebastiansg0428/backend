---
id: FEAT-DASHBOARD-INDICADORES
title: Dashboard global de indicadores para Administrador
status: implementing
risk: medium
repositories:
  - backend
  - ventanilla
---

# Objetivo

Ofrecer al Administrador una vista global y agregada del comportamiento de los
radicados, sin descargar todos los registros ni exponer el contenido de los
documentos en el navegador.

# Alcance

- Nueva vista `dashboard.html`, visible en la navegación únicamente para
  Administrador.
- Filtro por fecha inicial y fecha final usando `America/Bogota`.
- Indicadores de radicados recibidos, pendientes, respondidos, entregados,
  próximos a vencer, vencidos, traslados pendientes y respuestas externas.
- Distribuciones por estado, tipo de comunicación y dependencia destino.
- El backend calcula los agregados y valida el rol `administrador`.
- La respuesta de indicadores usa `Cache-Control: no-store`; el frontend
  solicita la información sin usar caché del navegador.
- Cada indicador ofrece un enlace `Ver radicados` hacia la consulta autorizada
  de radicados, conservando el último periodo seleccionado y aplicando el
  indicador seleccionado en el servidor. El enlace lleva al bloque de
  resultados y devuelve allí el foco.
- El dashboard guarda el periodo aplicado en los parámetros `desde` y `hasta`
  de su propia URL y los recupera al recargar.
- Los campos de fecha del dashboard tienen identificadores `id` y `name`
  estables.

# Exclusiones

- No modifica estados ni datos de radicados.
- No permite exportación todavía; se implementará en una fase posterior.
- No muestra contenido de asuntos, respuestas, PDF, PIN ni datos personales
  detallados.
- No concede acceso global a Ventanilla ni a Funcionarios.

# Contrato

`GET /api/dashboard/indicadores?desde=YYYY-MM-DD&hasta=YYYY-MM-DD`

Responde:

```json
{
  "success": true,
  "filtros": {
    "desde": "2026-12-01",
    "hasta": "2026-12-10"
  },
  "indicadores": {
    "total": 10,
    "pendientes": 4,
    "respondidos": 3,
    "entregados": 2,
    "por_vencer": 1,
    "vencidos": 0,
    "traslados_pendientes": 0,
    "respuestas_externas": 2
  },
  "distribuciones": {
    "estados": [],
    "comunicaciones": [],
    "dependencias": []
  }
}
```

- Sin fechas usa el primer día del mes actual y la fecha actual en Bogotá.
- Fechas inválidas o invertidas devuelven `400`.
- Un rol distinto de Administrador recibe `403`.
- Los errores de consulta no revelan SQL ni detalles de la base de datos.

# Verificación

- Prueba de validación de fechas y periodo predeterminado.
- Prueba de autorización exclusiva para Administrador.
- Prueba React de carga, filtros, error, distribuciones, persistencia del
  periodo, atributos de los campos y foco de resultados.
- Prueba de encabezado `Cache-Control: no-store` y enlaces `Ver radicados`.
- Build frontend, Stylelint, `node --check` y pruebas backend pertinentes.
- Revisión visual en escritorio y móvil.
