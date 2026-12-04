# Instrucciones de Copilot para el backend

Usa `backend/AGENTS.md` como fuente completa. Estas reglas son un resumen
operativo y no pueden contradecirlo.

## Antes de editar

- Lee `AGENTS.md`, la spec, la ruta, la tabla/migración y las pruebas afectadas.
- Pregunta si falta una decisión que cambie estados, permisos, datos,
  contratos, documentos, fechas o idempotencia.
- Conserva cambios ajenos y propone el cambio mínimo antes de implementarlo.

## Reglas obligatorias

- El backend es la autoridad para permisos, estados, fechas y validaciones.
- Usa consultas preparadas, transacciones, idempotencia y autorización server-side.
- Nunca uses `ventanilla_unica` para fixtures o pruebas destructivas.
- Las pruebas MySQL deben usar una base temporal `ventanilla_*` y confirmar
  `SELECT DATABASE()` antes de escribir.
- No modifiques migraciones aplicadas ni datos reales sin autorización.
- Para el portal externo conserva QR vectorial + PIN, sin códigos de barras,
  y reintentos que no dupliquen radicados.
- Para entregas híbridas conserva el bloqueo de una entrega final vigente,
  `409` en conflictos, replay de `Idempotency-Key` y anulación con evidencia.
- No registres secretos, PIN, tokens, credenciales ni datos personales
  innecesarios.

## Verificación y reporte

Solicita permisos ampliados antes de suites que usen `localhost` o
`127.0.0.1`. Distingue aprobadas, omitidas, fallos funcionales y bloqueos de
infraestructura (`EACCES`, `EPERM`, `fetch failed`, MariaDB o puerto ausente).
No reportes `--list` como ejecución.

Ejecuta según el alcance:

```powershell
node --check server.js
npm test
npm run test:loopback
npm run test:mysql
npm run specs:check
git diff --check
```

Después de una modificación actualiza la spec y el índice cuando corresponda.
El reporte final debe incluir archivos, pruebas, resultados, limitaciones y
revisión manual pendiente. No marques una spec como `completed` sin revisión
humana.

## Forma de explicar

Explica primero el resultado y luego el detalle. Usa ejemplos sencillos para
distinguir validación del navegador y del servidor, prueba aislada y producción,
transacción y rollback, mock e integración, y replay idempotente y duplicado.
