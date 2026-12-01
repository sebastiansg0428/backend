---
id: FEAT-029
title: Fecha real de entrega
status: completed
kind: baseline
risk: high
repositories:
  - backend
  - ventanilla
---

# Contexto

La migración 029 complementa el seguimiento de entregas activado por las
migraciones 025 y 026. Permite conservar la fecha real de actuación y mantener
la trazabilidad de justificaciones que ya existan en registros históricos.

# Problema

La fecha real de una entrega debe ser coherente con la respuesta institucional:
una entrega nueva no puede aparecer antes de que la dependencia responsable
haya respondido. El sistema debe aplicar la regla en el navegador y en el
servidor sin reescribir historiales anteriores ni confiar en una fecha enviada
sin validación.

# Objetivo

Permitir que los nuevos registros de entrega declaren una fecha real igual o
posterior a la respuesta institucional, mantener la integridad del historial y
conservar visibles las justificaciones antiguas.

# Fuera de alcance

- No reconstruir fechas de registros históricos.
- No modificar respuestas ni radicados existentes.
- No ejecutar automáticamente una reparación de un estado DDL parcial.
- No convertir colaciones de tablas existentes como parte de esta migración.

# Comportamiento esperado

- 029 depende de 026.
- `--verificar` inspecciona tabla, columnas, PK, FK, índice, motor y colación.
- `--aplicar` crea `entregas_fecha_real` y el índice
  `idx_entrega_fecha` cuando la verificación aún no está satisfecha.
- La tabla tiene `registro_id` como PK y FK `RESTRICT` hacia
  `registros_entrega_respuesta(id)`.
- La fecha no puede ser futura.
- Una actuación nueva anterior a la respuesta se rechaza, tenga o no tenga
  `justificacion_fecha_anterior`.
- Una fecha igual o posterior a la respuesta se acepta y no crea una nueva
  justificación. El campo se tolera vacío o con contenido únicamente para
  compatibilidad con clientes antiguos; nunca autoriza una fecha anterior.
- Las filas históricas que ya tienen `justificacion_fecha_anterior` se
  conservan y siguen mostrándose en el historial.
- Un fallo DDL puede dejar cambios confirmados por commit implícito; se debe
  inspeccionar el esquema antes de reintentar.

# Contrato de API

Ruta base: `/api/radicados/:numero_radicado/entregas`.

- `GET` informa `fecha_real_disponible`, historial y
  `fecha_real_declarada`.
- `POST` requiere la versión 3 para nuevos registros e incluye
  `fecha_actuacion`. Puede recibir `justificacion_fecha_anterior` por
  compatibilidad, pero el servidor rechaza cualquier fecha anterior y no
  almacena una justificación nueva.
- El servidor valida fecha, permisos, respuesta elegible, idempotencia,
  evidencias y estado de las migraciones.
- La respuesta exitosa devuelve el registro confirmado; un replay válido no
  duplica la actuación.

# Cambios de base de datos

La migración crea:

```text
entregas_fecha_real(
  registro_id BIGINT UNSIGNED PRIMARY KEY,
  justificacion_fecha_anterior VARCHAR(2000) NULL,
  FK RESTRICT -> registros_entrega_respuesta(id)
)
```

También crea el índice no único:

```text
registros_entrega_respuesta(respuesta_id, fecha_actuacion_utc, id)
```

La implementación actual exige `InnoDB` y `utf8mb4_unicode_ci` para la tabla
029. Cualquier cambio de colación requiere una spec y migración independiente.

# Reglas de seguridad

- Solo los roles autorizados pueden crear o anular registros.
- El backend es la autoridad para permisos y fechas.
- Los archivos PDF se validan por contenido, tamaño, cantidad y autorización.
- La clave de idempotencia y la huella impiden duplicados o replays con datos
  diferentes.
- No deben registrarse tokens, documentos ni datos personales innecesarios.

# Comportamiento del frontend

El componente de seguimiento:

- deshabilita el envío durante la operación;
- captura la fecha y la hora en controles separados para facilitar la edición
  con teclado, pero combina ambos valores en el mismo campo `fecha_actuacion`;
- valida que la fecha no sea anterior a la respuesta ni futura y enfoca de
  nuevo el campo cuando la fecha es inválida;
- informa si 029 no está disponible;
- muestra el resultado confirmado o un error accionable;
- permite reintentar sin duplicar una operación confirmada;
- conserva accesibilidad del diálogo y libera URLs de objetos de archivos.

# Criterios de aceptación

## Escenario 1: migración completa

**Dado que** 025 y 026 están verificadas y 029 no existe

**Cuando** se ejecuta `--aplicar`

**Entonces** la tabla, FK, PK e índice quedan creados y `--verificar` informa
que la migración está aplicada.

## Escenario 2: migración ya aplicada

**Dado que** la estructura 029 es compatible

**Cuando** se ejecuta `--verificar`

**Entonces** no se realizan cambios y se informa estado aplicada.

## Escenario 3: fecha anterior sin justificación

**Dado que** la actuación es anterior a la respuesta

**Cuando** se intenta registrar sin justificación o con una justificación de
menos de 10 caracteres

**Entonces** el formulario y la API rechazan la solicitud con HTTP 400.

## Escenario 4: fecha anterior con justificación

**Dado que** la actuación es anterior a la respuesta

**Cuando** se intenta registrar con una justificación de 10 o más caracteres

**Entonces** el formulario y la API rechazan la solicitud con HTTP 400, no se
crean filas ni archivos y la justificación no habilita la fecha.

## Escenario 5: fecha igual o posterior

**Dado que** la actuación coincide con la respuesta o ocurre después

**Cuando** se registra la entrega

**Entonces** la API acepta la fecha, conserva `version: "3"` y no crea una
nueva justificación de fecha anterior.

## Escenario 6: captura manual accesible

**Dado que** Ventanilla o Administración registra una nueva actuación

**Cuando** digita la fecha y la hora en sus controles separados o usa `Usar
ahora`

**Entonces** el frontend combina ambos valores en `YYYY-MM-DDTHH:mm:ss`,
conserva `fecha_actuacion` y permite corregir cada parte con teclado sin
modificar el contrato del backend.

## Escenario 7: actuación futura

**Dado que** la fecha enviada está en el futuro

**Cuando** se registra la entrega

**Entonces** la API rechaza la solicitud y no crea filas ni archivos.

## Escenario 8: estado parcial

**Dado que** solo una parte del DDL quedó confirmada

**Cuando** se ejecuta `--verificar`

**Entonces** se informa incompatibilidad y no se repite `--aplicar` sin
inspección o reparación explícita.

# Plan de pruebas

- `test/entregas-fecha-real.test.js`
- `test/entregas.test.js`
- `test/integridad-migracion.test.js`
- Verificación manual de `--verificar` sobre una base aislada.

# Evidencia de cierre

- Backend: 275 pruebas aprobadas.
- MySQL aislado: 53 pruebas aprobadas en bases temporales, con comprobación de
  `SELECT DATABASE()` y sin escribir en `ventanilla_unica`.
- React: 172 pruebas aprobadas.
- Pruebas visuales: 40 pruebas aprobadas en móvil y escritorio.
- Build, lint CSS, limpieza visual y `git diff --check` aprobados.
- `node migrations/029_fecha_real_entrega.js --verificar` informó
  `{ estado: 'aplicada', cambios: 0 }`, sin ejecutar `--aplicar` ni `--reparar`.
- La revisión humana confirmó hora y formato de Bogotá, `Usar ahora`, bloqueo
  de fechas futuras, error para fecha vacía, rechazo de fechas anteriores con
  o sin justificación suficiente, conservación de datos después de errores,
  navegación por teclado mediante flechas y anulación con conservación del
  historial y las evidencias.

# Migración, despliegue y rollback

Ejecutar primero `--verificar` sobre la base objetivo. Si informa estado
parcial, revisar metadatos de tabla, columnas, índices, PK, FK, motor y
colación antes de cualquier DDL. El rollback no debe eliminar datos sin un
respaldo y autorización explícita.

# Temas relacionados fuera del alcance

- La herramienta versionada de reparación para estados parciales pertenece a
  `FEAT-029-REPARACION`.
- La política global de colaciones se definirá en una spec y migración
  independientes, sin afectar esta migración.

# Trazabilidad

- Backend: `migrations/029_fecha_real_entrega.js`, `entregas-respuesta.js`
- Frontend: `src/componentes/SeguimientoEntrega.jsx`
- Tests: `test/entregas-fecha-real.test.js`, `tests/react/SeguimientoEntrega.test.jsx`
- Migraciones: 025, 026, 029
