# Instrucciones de Copilot para el backend

Usa `backend/AGENTS.md` como fuente completa y el `AGENTS.md` raíz como guía
compartida. Este resumen nunca inventa ni contradice contratos.

## Antes de editar

- Lee la spec, ruta, servicio, tabla/migración y pruebas afectadas.
- Conserva cambios ajenos y propone el cambio mínimo.
- Pregunta si falta una decisión de permisos, estados, datos, contratos,
  documentos, fechas, idempotencia o rollback.

## Reglas esenciales

- El backend decide autorización, estados, fechas y validaciones.
- Usa consultas preparadas, transacciones y validación server-side.
- No uses `ventanilla_unica` para pruebas automáticas; usa bases temporales.
- Conserva contratos, snapshots históricos, archivos protegidos y secretos fuera
  de logs.
- Consulta las specs de portal, entregas y migraciones antes de cambiar esos flujos.

## Verificación y explicación

- Ejecuta pruebas o migraciones solo con solicitud/autorización explícita.
- Clasifica aprobadas, omitidas, fallos funcionales e infraestructura.
- Explica primero el resultado con ejemplos del proyecto y datos sintéticos.
- Si código, spec, tests o README difieren, informa la discrepancia y pregunta.
