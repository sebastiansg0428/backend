# Guía de trabajo del backend de Ventanilla Única

Esta guía complementa el `AGENTS.md` raíz para Node.js/Express, API,
autenticación, autorizaciones, MySQL/MariaDB, archivos, migraciones y pruebas.

## Antes de modificar

1. Resume el problema y el resultado esperado.
2. Lee la spec pertinente en `specs/` y revisa su índice.
3. Inspecciona ruta, controlador, servicio, tablas/migraciones y tests.
4. Comprueba cambios ajenos y conserva los que no pertenecen a la tarea.
5. Identifica riesgos de permisos, datos personales, archivos, concurrencia,
   contratos, rollback y compatibilidad.
6. Pregunta solo si falta una decisión funcional; propone la solución mínima.

Para procedimientos detallados consulta `README.md`, `TESTING.md` y
`migrations/LEEME.md`. Para portal externo y entregas consulta las specs
relacionadas, no copies sus contratos en esta guía.

## Reglas de implementación

- El backend es la autoridad final para autenticación, permisos, estados, fechas,
  validaciones, idempotencia, transacciones y cambios de datos.
- Usa consultas preparadas, validación server-side y códigos HTTP coherentes.
- No confíes en rol, dependencia, fecha, actor o nombres enviados por el cliente.
- Conserva rutas, payloads, campos, estados, códigos HTTP y respuestas públicas.
- Usa transacciones y bloqueos cuando una operación deba confirmarse completa.
- Registra la auditoría dentro de la misma transacción cuando corresponda.
- Mantén las fechas de negocio en `America/Bogota` y respeta el contrato UTC.
- Valida PDF por contenido real, límites, rutas autorizadas y nombres seguros.
- No registres contraseñas, PIN, tokens, credenciales, documentos completos ni
  datos personales innecesarios.
- Las descargas deben comprobar autenticación, autorización y pertenencia al
  radicado; no expongas rutas físicas.

## Base de datos y migraciones

- Nunca uses `ventanilla_unica` para pruebas automáticas, fixtures o experimentos.
- Las pruebas MySQL rutinarias requieren autorización explícita y una instancia
  local MariaDB separada y dedicada exclusivamente a pruebas; no uses XAMPP,
  producción ni bases persistentes o con datos reales.
- Crea cada esquema como base temporal `ventanilla_*` desde migraciones
  versionadas y fixtures sintéticos. No clones estructura desde
  `ventanilla_unica_test` ni desde otra base existente.
- Las pruebas MySQL deben crear una base temporal `ventanilla_*`, configurar
  `DB_NAME` y `UPLOAD_DIR` antes de cargar el pool, y confirmar `SELECT DATABASE()`
  antes de cada DDL/DML. Controla las variables permitidas según
  `backend/TESTING.md`; no heredes indiscriminadamente el entorno del usuario.
- Elimina únicamente bases y carpetas creadas y registradas por la ejecución,
  solo tras finalizar todas las comprobaciones. Si hay fallo inesperado o
  limpieza incierta, conserva los recursos y reporta sus nombres.
- Las pruebas de auditoría de seguridad requieren el sandbox impuesto por el
  sistema operativo; la excepción local de pruebas rutinarias no las autoriza.
- No modifiques una migración aplicada: crea una nueva, repetible y verificable.
- Antes de DDL inspecciona esquema, FKs, índices, motor, colación y dependencias.
- No uses `DROP`, `TRUNCATE`, limpieza masiva o reparación de datos reales sin
  autorización explícita, respaldo verificado y reversión documentada.
- Las migraciones no deben abrir pools al importarse; conéctate solo al ejecutarlas.

Ejemplo real con datos sintéticos: una entrega final debe bloquear el radicado,
comprobar el estado, guardar evidencia y actualizar el estado en una transacción.
Si falla la confirmación, se inspecciona la base antes de eliminar archivos.

## Verificación solicitada

Desde `backend/`, y con `$env:NODE_ENV="development"` cuando corresponda:

```powershell
node --check server.js
npm test
npm run test:loopback
npm run test:mysql
npm run specs:check
git diff --check
```

- Usa `test:mysql` solo con MariaDB aislada y datos ficticios.
- Solicita permisos ampliados antes de suites que usen `localhost` o `127.0.0.1`.
- `--list` solo descubre pruebas; no demuestra ejecución.
- Reporta comandos, base temporal usada, resultados, omisiones, fallos,
  bloqueos de infraestructura y revisión manual pendiente.

## Specs y conflictos

- Una spec de riesgo medio o alto debe cubrir objetivo, exclusiones, contrato,
  permisos, datos, errores, idempotencia, pruebas y rollback.
- `completed` requiere implementación, pruebas y revisión humana.
- Si código, tests, spec o README difieren, informa sus rutas y detén la parte
  afectada. No cambies una fuente para ocultar la discrepancia.
- Relaciona en el reporte la solicitud, spec, archivos, pruebas y documentación.
