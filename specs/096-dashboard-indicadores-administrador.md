---
id: FEAT-DASHBOARD-INDICADORES
title: Dashboard global de indicadores para Administrador
status: completed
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
- Exportación administrativa a Excel con resumen, radicados, auditoría y alertas
  en hojas separadas.
- El libro incluye una hoja `Informe ejecutivo` con periodo, filtros, resultados,
  hallazgos y recomendaciones en lenguaje claro.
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
- El informe Excel permite filtrar por estado, dependencia, tipo de comunicación,
  actor y evento de auditoría, además del periodo.
- El filtro `Pendientes` agrupa los estados `Recibido`, `En trámite` y
  `Pendiente`, igual que el indicador principal del dashboard.
- La generación del archivo ocurre en el backend y no expone documentos,
  asuntos, datos personales, IP ni sesiones.

# Exclusiones

- No modifica estados ni datos de radicados.
- No exporta documentos adjuntos ni contenido de asuntos o respuestas.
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

### Exportación

`GET /api/dashboard/exportar.xlsx?desde=YYYY-MM-DD&hasta=YYYY-MM-DD`

Filtros opcionales:

- `estado`
- `dependencia_id`
- `tipo_comunicacion`
- `actor_id`
- `evento`

La respuesta exitosa es un archivo
`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` con las
hojas `Informe ejecutivo`, `Resumen`, `Radicados`, `Auditoría` y `Alertas`. Las
fechas se presentan como `DD-MM-AAAA` y las horas como `DD-MM-AAAA HH:mm:ss` en
la zona horaria de Bogotá. Desde el 2026-12-30, el periodo y la fecha de
generación de `Informe ejecutivo` y `Resumen` llevan el mes con su nombre
(`15-diciembre-2026`), la sección de auditoría incluye ejemplos de eventos y los
valores de `Resumen` se alinean a la izquierda. `Fecha límite`, en `Radicados` y
`Alertas`, es una fecha de Excel que se ve como `30-dic-2026`. El filtro de
dependencia muestra su nombre y aclara que incluye los radicados enviados a todas
las dependencias. La ruta requiere el rol
`administrador`, responde con `Cache-Control: no-store` y rechaza periodos o
filtros inválidos.

Las opciones para los filtros se consultan mediante
`GET /api/dashboard/opciones-exportacion`, que devuelve únicamente nombres,
roles e identificadores de actores y dependencias.

# Verificación

- Prueba de validación de fechas y periodo predeterminado.
- Prueba de autorización exclusiva para Administrador.
- Prueba React de carga, filtros, error, distribuciones, persistencia del
  periodo, atributos de los campos y foco de resultados.
- Prueba de encabezado `Cache-Control: no-store` y enlaces `Ver radicados`.
- Pruebas de filtros de exportación, autorización, estructura del libro Excel y
  descarga desde el dashboard.
- Build frontend, Stylelint, `node --check` y pruebas backend pertinentes.
- Revisión visual en escritorio y móvil, incluida la descarga y lectura del
  archivo Excel actualizado, aprobada por revisión humana.
