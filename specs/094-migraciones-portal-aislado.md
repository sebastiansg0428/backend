---
id: OPS-094
title: Verificación aislada de los esquemas del portal externo
status: completed
risk: high
repositories:
  - backend
---

# Objetivo

Verificar la instalación limpia del esquema del portal sin modificar 032, 033
ni 034, y reconocer sin cambios una instalación existente que ya las aplicó.
La migración `035_portal_esquema_compatible.js` constituye el esquema final para
instalaciones limpias; en bases históricas completas debe inspeccionar y no-op.

# Rutas autorizadas por diseño

## Instalación limpia

1. Crear una base temporal aleatoria sin copiar estructura ni datos de otra base.
2. Aplicar la secuencia versionada 000–031.
3. No ejecutar 032, 033 ni 034 en esta ruta.
4. Aplicar 035, que crea las cuatro tablas finales del portal.
5. Verificar el esquema y repetir la aplicación para confirmar idempotencia.
6. Eliminar la base temporal únicamente después de que todos los ensayos de
   ambas rutas hayan terminado y sido verificados correctamente.

Las columnas `numero_radicado` de las tablas nuevas deben heredar el tipo,
charset y colación de `radicados.numero_radicado`. 035 no debe cambiar ni
normalizar esa columna padre ni las columnas de las tablas existentes.

## Instalación existente

1. Crear otra base temporal aleatoria y vacía, sin usar una base fuente.
2. Aplicar la secuencia versionada 000–034.
3. Capturar las definiciones y filas sintéticas de las cuatro tablas del portal.
4. Ejecutar 035 en modo de aplicación y verificación.
5. Si las cuatro tablas y definiciones de 032–034 son compatibles, informar
   `sin_cambios`: cero DDL y cero escrituras.
6. Comparar las definiciones y filas posteriores con la captura previa.
7. Rechazar estados parciales o incompatibles sin repararlos.

El ejecutor administra ambas bases temporales como una sola ejecución. Si falla
cualquier paso de cualquiera de las dos rutas, conserva y reporta todas las
bases que creó. Solo las elimina tras verificar ambas rutas exitosamente. En
ambas rutas se prohíbe consultar o usar una base fuente. No se ejecuta
`npm run test:mysql` para esta verificación.

# Contrato estructural final

Las cuatro tablas usan InnoDB y conservan los siguientes campos e índices. Los
valores por defecto declarados se deben preservar; las demás columnas no
adquieren valores por defecto nuevos.

## `portal_accesos_radicado` (032 + 033)

- `numero_radicado`: NOT NULL, PK; en instalación limpia hereda la definición
  de `radicados.numero_radicado`.
- `pin_hash CHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL`.
- `pin_cifrado VARBINARY(255) NULL`, después de `pin_hash`.
- `activo TINYINT(1) NOT NULL DEFAULT 1`.
- `version INT UNSIGNED NOT NULL DEFAULT 1`.
- `creado_en_utc DATETIME(6) NOT NULL`.
- `actualizado_en_utc DATETIME(6) NOT NULL`.
- PK `numero_radicado`.
- FK `fk_portal_acceso_radicado` a `radicados(numero_radicado)`,
  `ON DELETE RESTRICT ON UPDATE RESTRICT`.

## `entregas_web_ciudadano` (032)

- `id BIGINT UNSIGNED AUTO_INCREMENT NOT NULL`, PK.
- `respuesta_id INT NOT NULL`.
- `numero_radicado` NOT NULL; hereda la definición de la columna padre en la
  ruta limpia.
- `actor_tipo ENUM('ciudadano','entidad_externa') NOT NULL`.
- `canal ENUM('digital_web') NOT NULL DEFAULT 'digital_web'`.
- `fecha_acuse_utc DATETIME(6) NOT NULL`.
- `clave CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL`.
- `creado_en_utc DATETIME(6) NOT NULL`.
- `anulado_en_utc DATETIME(6) NULL`.
- `anulador_id INT NULL`, `anulador_nombre VARCHAR(150) NULL`,
  `motivo_anulacion VARCHAR(2000) NULL`.
- Índices: PK `id`; UNIQUE `uq_entrega_web_clave(clave)`;
  `idx_entrega_web_respuesta(respuesta_id,id)`;
  `idx_entrega_web_radicado(numero_radicado,id)`.
- FKs `fk_entrega_web_respuesta` a `respuestas_radicado(id)`,
  `fk_entrega_web_radicado` a `radicados(numero_radicado)` y
  `fk_entrega_web_anulador` a `usuarios(id)`, todos con RESTRICT para DELETE y
  UPDATE.

## `publicaciones_portal_respuesta` (034)

- `id BIGINT UNSIGNED AUTO_INCREMENT NOT NULL`, PK.
- `respuesta_id INT NOT NULL`.
- `numero_radicado` NOT NULL; hereda la definición de la columna padre en la
  ruta limpia.
- `accion ENUM('publicada','retirada') NOT NULL`.
- `actor_id INT NOT NULL`, `actor_nombre VARCHAR(150) NOT NULL`.
- `actor_rol ENUM('administrador','ventanilla') NOT NULL`.
- `ocurrido_en_utc DATETIME(6) NOT NULL`.
- Índices: PK `id`; `idx_publicacion_portal_respuesta(respuesta_id,id)` y
  `idx_publicacion_portal_radicado(numero_radicado,id)`.
- FKs a `respuestas_radicado(id)`, `radicados(numero_radicado)` y
  `usuarios(id)`, todas con RESTRICT para DELETE y UPDATE.

## `eventos_portal_respuesta` (034)

- `id BIGINT UNSIGNED AUTO_INCREMENT NOT NULL`, PK.
- `numero_radicado` NOT NULL; hereda la definición de la columna padre en la
  ruta limpia.
- `respuesta_id INT NULL`, `documento_id INT NULL`.
- `tipo ENUM('acceso','descarga') NOT NULL`.
- `ocurrido_en_utc DATETIME(6) NOT NULL`.
- Índices: PK `id`; UNIQUE `uq_evento_portal_documento(documento_id)`;
  `idx_evento_portal_radicado(numero_radicado,id)` y
  `idx_evento_portal_respuesta(respuesta_id,id)`.
- FKs a `radicados(numero_radicado)`, `respuestas_radicado(id)` y
  `documentos_respuesta(id)`, todas con RESTRICT para DELETE y UPDATE.
- La unicidad sobre `documento_id` permite varios NULL y un solo evento no nulo
  por documento.

# Reglas de comportamiento que se conservan

- El PIN se genera como en la aplicación actual: `pin_hash` conserva bcrypt;
  `pin_cifrado` conserva el formato cifrado que requiere AES-256-GCM para la
  reimpresión autorizada. No se crea PIN en la migración ni se rellenan filas.
- `version` y `activo` conservan el uso actual para emisión, rotación y
  desactivación del PIN. La migración no inventa accesos ni rota credenciales.
- Las publicaciones guardan cada acción, actor, rol y fecha. La última acción
  determina si la respuesta está publicada; retirar después de un acuse sigue
  rechazándose en la aplicación.
- Se registra un evento `acceso` tras autenticación correcta. Las descargas
  conservan el registro único por documento mediante `uq_evento_portal_documento`.
- El acuse sigue almacenándose en `entregas_web_ciudadano`, con `clave` única.
  La aplicación conserva bloqueo, replay idempotente y primera entrega final
  vigente; 035 no agrega una restricción distinta que altere esa regla.
- No se agregan triggers ni eventos programados de MySQL; la trazabilidad son
  filas en `eventos_portal_respuesta` y `publicaciones_portal_respuesta`.

# Pruebas requeridas antes de aceptar la implementación

## Unitarias, sin MySQL

- El plan limpio contiene 000–031, luego aplicar/verificar 035; excluye 032–034.
- El plan legado aplica 000–034 y luego 035; 035 debe informar `sin_cambios`.
- Los planes comparten exactamente la secuencia y el orden 000–031.
- El contrato exportado por 035 coincide exactamente con las columnas,
  nulabilidad, valores por defecto, orden de `pin_cifrado`, índices, FKs y reglas
  enumeradas aquí.
- La ruta limpia usa la definición real de `radicados.numero_radicado`; la ruta
  histórica reconoce las definiciones completas de 032–034.
- Un esquema parcial o una FK fuera de la base seleccionada se informa
  incompatible y no inicia reparación.

## Integración aislada, requiere autorización separada

- **Ruta limpia:** base temporal desde 000–031, verificar `SELECT DATABASE()`,
  aplicar 035, comprobar metadata completa de las cuatro tablas y que sus filas
  comienzan vacías; verificar repetición sin cambios.
- **Ruta existente:** base temporal separada desde 000–034, insertar filas
  sintéticas en accesos, acuses, publicaciones y eventos; capturar definiciones
  y filas, aplicar 035, demostrar estado `sin_cambios` y comparar antes/después.
- Comprobar FKs dentro del esquema temporal, reglas RESTRICT, PK, UNIQUE e
  índices compuestos, además del tipo/charset/colación de las cuatro columnas
  `numero_radicado` en la ruta limpia.
- Ejecutar pruebas funcionales sobre ambos esquemas: hash y verificación PIN,
  publicación y retiro, acceso y descarga, un evento por documento, replay de
  idempotencia, concurrencia y conflicto con entrega física.
- Confirmar que los datos sintéticos no se modifican en el no-op histórico.
- Confirmar que cualquier fallo conserva y reporta todas las bases temporales;
  solo una ejecución completa y verificada elimina las bases creadas por ella.

## Evidencia de cierre — 2026-12-17

- `npm run test:migraciones:portal:aislado` ejecutó y verificó la instalación
  limpia `000–031–035` y la instalación histórica con legado `032–034–037–038–
  035`.
- La ruta limpia creó las cuatro tablas finales, verificó metadata, repetición
  idempotente y ausencia inicial de filas.
- La ruta histórica insertó fixtures, verificó el no-op de 035 y preservó datos
  y esquema antes y después.
- El ejecutor confirmó `SELECT DATABASE()` antes y después de cada paso y
  eliminó únicamente las dos bases temporales generadas por la ejecución.
- `npm run test:mysql` aprobó 59 pruebas, sin fallos; `specs:check` no reportó
  errores.

# Restricciones y riesgos

- No modificar 032, 033 ni 034, ni editar una base persistente para hacerla
  coincidir con 035.
- No consultar ni usar `ventanilla_unica`, `ventanilla_unica_test` ni
  `ventanilla_portal_dev` como fuente.
- Ante una falla DDL parcial, detenerse y conservar la temporal para diagnóstico.
- Las pruebas MySQL, el ejecutor temporal y toda migración real permanecen
  pendientes de autorización explícita.
