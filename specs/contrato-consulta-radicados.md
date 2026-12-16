---
id: FEAT-CONSULTA
title: Consulta de radicados
status: completed
kind: baseline
risk: high
repositories:
  - backend
  - ventanilla
---

# Contexto

La consulta permite buscar radicados con filtros, paginación, permisos por rol
o dependencia, historial y acceso autorizado a documentos.

# Problema

La pantalla depende de contratos de filtros, paginación, estados, fechas,
permisos y archivos. Los nombres o tipos de campos no pueden cambiarse de
forma independiente en frontend y backend.

# Objetivo

Mantener un contrato documentado y verificable entre la consulta React, el API
y las reglas de autorización del backend.

# Fuera de alcance

- Cambiar el modelo de permisos.
- Exponer radicados fuera del alcance del usuario.
- Rediseñar las páginas HTML de entrada.
- Cambiar el formato histórico de radicación.

# Comportamiento esperado

- El backend valida filtros, límites y paginación.
- La consulta devuelve datos presentados para el rol autorizado.
- Las presentaciones detallada y agrupada exponen los campos normalizados de
  plazo (`fecha_limite_inicial`, `fecha_limite_actual`,
  `termino_dias_aplicado`, `tipo_dias_aplicado` y `tiempo_de_respuesta`).
- El frontend muestra carga, vacío, error y resultados sin reemplazar un error
  por resultados filtrados antiguos.
- Las descargas pasan por la autorización del backend.
- El filtro `busqueda` busca de forma literal y sin comodines implícitos en el
  número de radicado, datos del remitente y nombres históricos o asignados de
  dependencias visibles para el radicado.
- `alcance_dependencia` acepta `todos` (predeterminado), `recibidos`,
  `enviados` o `asignados` para limitar los campos de dependencia evaluados.
- `dependencia_busqueda_id`, cuando se envía, filtra por identificadores
  preparados según el alcance y evita interpretar el nombre como comodín.
- La respuesta exitosa incluye `alcance_dependencia` para confirmar el alcance
  aplicado por el servidor. El campo heredado `vista` se conserva y no
  representa este filtro.
- Administrador y Ventanilla pueden enviar `alcance_dependencia` y
  `dependencia_busqueda_id`. Funcionario solo puede consultar por radicado,
  nombre del remitente, documento o NIT; si intenta enviar un alcance distinto
  de `todos` o un identificador de dependencia, recibe `403`.

# Contrato de API

Las rutas, nombres de filtros, campos de respuesta y códigos HTTP deben
extraerse del handler actual antes de modificar la funcionalidad. Toda nueva
spec debe actualizar esta sección si cambia el contrato.

La respuesta debe distinguir éxito, error de validación, sesión expirada,
falta de permisos y error de servidor.

En caso exitoso, `/api/radicados` devuelve `success`, `total`, `pagina`,
`limite`, `paginas`, `has_more`, `vista`, `presentacion`,
`alcance_dependencia`, `resumen` y la lista `radicados`. Cada radicado presenta
los campos de plazo con nombres
normalizados: `fecha_limite_inicial`, `fecha_limite_actual`,
`termino_dias_aplicado`, `tipo_dias_aplicado` y `tiempo_de_respuesta`, tanto en
presentación detallada como agrupada. La presentación agrupada conserva además
`asignaciones`, `resumen_global` y el estado individual de cada dependencia.

Los errores de validación, autenticación, autorización o servidor conservan el
código HTTP correspondiente y un mensaje seguro para el consumidor.

# Cambios de base de datos

Las consultas deben conservar parámetros preparados, índices apropiados y
filtros de alcance por rol/dependencia. Cualquier cambio de consulta debe
incluir una revisión `EXPLAIN` si afecta rendimiento.

# Reglas de seguridad

- No confiar en filtros enviados por el navegador para autorizar datos.
- No construir SQL concatenando valores del usuario.
- No exponer rutas de archivos sin comprobación de pertenencia y autorización.
- No insertar información externa como HTML sin sanitización.

# Comportamiento del frontend

- Mostrar indicador de carga durante la petición.
- Desactivar acciones duplicadas.
- Mostrar claramente errores HTTP y de red.
- Mantener filtros y paginación coherentes con la respuesta recibida.
- Limpiar recursos temporales de documentos.

# Criterios de aceptación

## Escenario 1: consulta autorizada

**Dado que** el usuario tiene acceso al radicado

**Cuando** aplica filtros válidos

**Entonces** recibe resultados paginados y presentados según su rol.

## Escenario 2: consulta inválida

**Dado que** un filtro o página no cumple los límites

**Cuando** se solicita la consulta

**Entonces** el backend devuelve un error de validación sin ejecutar una
consulta peligrosa.

## Escenario 3: sesión expirada

**Dado que** el token ya no es válido

**Cuando** se solicita la consulta

**Entonces** la API devuelve 401 y el frontend limpia la sesión y redirige al
inicio de sesión.

# Plan de pruebas

- Backend: `test/consulta-paginada.test.js`, `test/consulta-mysql.test.js`,
  `test/documentos-acceso.test.js`.
- Frontend: `tests/react/ConsultaRadicados.test.jsx`, `tests/react/Api.test.js`.
- Frontend visual: `tests/visual/consulta.visual.spec.js`.
- Verificación: filtros, paginación, roles, dependencia, errores y archivos.

# Migración, despliegue y rollback

No requiere migración para el comportamiento actual. Si se agregan filtros o
columnas, actualizar primero la spec y crear una migración compatible.

# Decisiones cerradas

- Los campos de respuesta normalizados quedaron documentados para las
  presentaciones detallada y agrupada, con revisión automatizada y revisión
  visual humana de `RAD-20261129-0047`.

# Trazabilidad

- Backend: `consulta-radicados.js`, `server.js`
- Frontend: `src/paginas/ConsultaRadicados.jsx`, `src/servicios/api.js`
- Tests: `test/consulta-paginada.test.js`, `tests/react/ConsultaRadicados.test.jsx`
