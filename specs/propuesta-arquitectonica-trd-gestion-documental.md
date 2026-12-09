---
id: ARC-TRD-GESTION-DOCUMENTAL
title: Propuesta arquitectónica futura: integración TRD y gestión documental
status: proposed
risk: high
repositories:
  - backend
  - ventanilla
---

# Propuesta arquitectónica futura: integración TRD y gestión documental

**Estado:** propuesta aprobada para diseño futuro  
**Alcance actual:** documentación y arquitectura conceptual  
**Fuera de alcance:** cambios de código, esquemas, migraciones, datos reales o configuración de la base productiva.

## 1. Objetivo

Separar en la aplicación:

1. el tipo de trámite y su término legal de respuesta; y
2. la clasificación archivística definida por dependencia, serie, subserie y versión de TRD.

Un tipo de trámite no debe quedar ligado permanentemente a una única dependencia, serie o subserie.

## 2. Principios

- Los términos legales controlan plazos administrativos de respuesta.
- Las TRD controlan clasificación, retención y disposición documental.
- La dependencia productora es diferente de la dependencia destinataria.
- Una misma clase de trámite puede tener varias clasificaciones TRD válidas.
- Las versiones de términos y TRD son históricas y no deben sobrescribirse.
- Los radicados históricos conservan una fotografía de la clasificación aplicada.
- La asignación automática por nombre del trámite no está permitida.
- La validación definitiva corresponde a Jurídica y Archivo.

## 3. Modelo conceptual

### 3.1. `trd_versiones`

Representa una versión aprobada de las tablas de retención documental.

Campos mínimos:

- `id`
- `codigo_version`
- `acto_aprobacion`
- `fecha_acto`
- `vigente_desde`
- `vigente_hasta`
- `estado`: `propuesta`, `vigente` o `cerrada`
- `observaciones`

Una versión cerrada no se elimina ni se reutiliza para nuevos registros.

### 3.2. `trd_series`

Catálogo de series documentales por dependencia y versión TRD.

Campos mínimos:

- `id`
- `trd_version_id`
- `dependencia_productora_id`
- `codigo_serie`
- `nombre_serie`
- `retencion_gestion`
- `retencion_central`
- `disposicion_final`: `CT`, `E`, `M` o `S`
- `procedimiento_archivistico`
- `observaciones`

Cuando la serie no tenga subseries, estos campos representan directamente la clasificación aplicable:

- retención en archivo de gestión;
- retención en archivo central;
- disposición final; y
- procedimiento archivístico.

### 3.3. `trd_subseries`

Catálogo opcional de subseries dependientes de una serie.

Campos mínimos:

- `id`
- `trd_serie_id`
- `codigo_subserie`
- `nombre_subserie`
- `retencion_gestion`
- `retencion_central`
- `disposicion_final`: `CT`, `E`, `M` o `S`
- `procedimiento_archivistico`
- `observaciones`

Si una serie tiene subseries, la retención, disposición y procedimiento aplicables deben tomarse de la subserie seleccionada.

Si una serie no tiene subseries, `trd_subseries` no tendrá registros relacionados y se usarán los valores definidos en `trd_series`.

No debe exigirse que toda serie tenga una subserie.

## 4. Matriz de relación con trámites

### `trd_matriz_tramites`

Relaciona un tipo de trámite con una clasificación TRD posible, sin convertir esa relación en única.

Campos mínimos:

- `id`
- `tipo_tramite_id`
- `dependencia_productora_id`
- `trd_version_id`
- `trd_serie_id`
- `trd_subserie_id` **opcional y nullable**
- `vigente_desde`
- `vigente_hasta`
- `criterio_aplicacion`
- `estado_validacion`
- `observaciones`
- `validado_por`
- `validado_en`

`trd_subserie_id` será `NULL` cuando la clasificación corresponda directamente a una serie simple.

No debe existir una restricción que obligue a una relación única entre:

```text
tipo_tramite + dependencia + versión TRD
```

Puede haber varias relaciones cuando existan distintos contextos documentales o subseries aplicables.

## 5. Clasificación aplicada al radicado

La clasificación debe asociarse preferentemente al registro de dependencia del radicado:

```text
radicado_dependencia_id
```

Esto permite que un radicado distribuido a varias dependencias tenga clasificaciones diferentes cuando corresponda.

La clasificación aplicada debe conservar una fotografía histórica:

- `radicado_dependencia_id`
- `trd_matriz_tramite_id`
- `dependencia_productora_id`
- código y nombre de serie aplicados;
- código y nombre de subserie aplicados, si existe;
- versión TRD aplicada;
- retención de gestión aplicada;
- retención central aplicada;
- disposición final aplicada;
- procedimiento archivístico aplicado;
- usuario y fecha de asignación;
- motivo de cambio.

Las correcciones deben generar historial. No se deben alterar silenciosamente los valores aplicados a documentos históricos.

## 6. Términos legales

El catálogo actual de `tipos_tramite` se conserva separado de las TRD.

La configuración administrativa debe incluir:

- código estable;
- nombre;
- categoría;
- requiere respuesta;
- días;
- tipo de días: hábiles o calendario;
- fundamento legal;
- artículo o numeral;
- vigencia desde;
- vigencia hasta;
- observaciones;
- estado activo/inactivo.

Los términos ya aplicados a radicados no se modifican. Una modificación normativa genera una nueva versión de término.

Cuando `requiere_respuesta` sea falso, la interfaz no debe mostrar un plazo como obligatorio.

## 7. Interfaz administrativa futura

### Fase 1: términos legales

El Administrador podrá:

1. consultar tipos de trámite;
2. crear y versionar términos;
3. consultar historial;
4. activar o desactivar tipos;
5. marcar si requieren respuesta;
6. consultar fundamento y vigencia.

### Fase 2: TRD

El Administrador o Archivo podrá:

1. registrar versiones TRD;
2. asociar dependencias productoras;
3. registrar series;
4. registrar subseries opcionales;
5. definir retenciones y disposición final;
6. registrar el procedimiento archivístico;
7. asociar tipos de trámite como relaciones posibles;
8. validar, cerrar o dejar pendiente una relación;
9. consultar el historial de cambios.

## 8. Reglas de validación

- Retenciones: enteros iguales o mayores que cero.
- Disposición final: únicamente `CT`, `E`, `M` o `S`.
- Una subserie debe pertenecer a la serie seleccionada.
- Una matriz debe usar una dependencia y versión TRD existentes.
- La versión TRD debe estar vigente para nuevas asignaciones.
- No se deben eliminar físicamente versiones, series, subseries ni relaciones utilizadas.
- Una clasificación aplicada debe conservar los valores vigentes al momento de su asignación.
- La dependencia productora no se debe inferir automáticamente solo desde el destino del radicado.

## 9. Flujo futuro

1. Se configura el término legal del trámite.
2. Archivo registra la versión TRD y sus estructuras.
3. Se crean relaciones posibles entre trámite, dependencia y serie/subserie.
4. El funcionario o Archivo selecciona la clasificación aplicable.
5. El sistema guarda la fotografía histórica en el radicado.
6. Las nuevas versiones TRD aplican a documentos futuros, salvo decisión formal documentada.

## 10. Criterios de aceptación arquitectónicos

- Un tipo de trámite puede existir sin una relación TRD.
- Un tipo de trámite puede relacionarse con varias dependencias.
- Una relación puede apuntar directamente a una serie con `trd_subserie_id = NULL`.
- Una subserie puede definir valores propios de retención y disposición.
- Los radicados históricos conservan su clasificación aplicada.
- Los términos de respuesta y la retención documental se consultan por separado.
- No se asigna retención automáticamente por el nombre del trámite.
- La solución permite validación posterior por Archivo y Jurídica.

## 11. Pendientes deliberadamente parametrizables

Quedan para configuración y validación institucional:

- cuotas partes;
- notificación y restablecimiento de derechos;
- Solicitud SIMIT-RUT;
- relaciones específicas de quejas, reclamos y denuncias;
- criterios para seleccionar entre varias series o subseries posibles.

