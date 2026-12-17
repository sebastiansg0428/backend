---
id: SEC-108
title: Remediación de seguridad del portal, ciclo de vida y exposición pública, lote 11
status: completed
risk: medium
repositories:
  - backend
  - ventanilla
---

# Contexto

La auditoría `backend-run-1` identificó tres superficies pendientes en el
portal ciudadano:

- `X-e6591cd416`: una solicitud pública iniciada con un token anterior puede
  continuar durante la rotación del PIN.
- `X-8b0e948f82`: una descarga puede continuar después de retirar la
  publicación de la respuesta.
- `F-935a8a1b93`: el hito público `En trámite` expone la dependencia interna
  de destino.

# Objetivo

Hacer que cada operación pública vuelva a comprobar el acceso vigente en el
punto de decisión, serializar la autorización de descarga con el retiro de la
publicación y limitar el estado público a información aprobada para ciudadanos.

# Alcance

- Revalidar `activo` y `version` de `portal_accesos_radicado` en `/estado`,
  `/respuesta/:documento` y `/acuse`.
- Mantener esa revalidación dentro de la transacción de `/acuse` antes de
  insertar o reproducir un acuse.
- Bloquear el radicado y la publicación durante la comprobación, lectura y
  registro de una descarga.
- No enviar `dependencia_destino` ni otra asignación interna en los hitos
  públicos.
- Mantener el contrato válido de acceso, descarga, acuse, idempotencia y
  publicación.

# Fuera de alcance

- No modificar la rotación del PIN ni su formato.
- No modificar el TTL del token público.
- No incluir la retención de idempotencia, la carrera de activación de
  dependencias, las migraciones históricas ni los términos legales.
- No cambiar permisos administrativos ni el acceso de la dependencia
  responsable a sus respuestas.
- No modificar datos existentes ni migraciones.

# Contrato

- Un token cuya versión no coincida con la versión vigente recibe `401` en
  cualquier operación protegida, aunque la solicitud ya haya superado el
  middleware inicial.
- Un token con acceso inactivo recibe `401` y no crea eventos ni acuses.
- La descarga y el retiro se ordenan mediante el bloqueo común del radicado.
  Si la descarga obtiene el bloqueo primero, su evento queda registrado antes
  del retiro; si el retiro obtiene el bloqueo primero, la descarga responde
  `404`.
- El hito `En trámite` contiene únicamente código, título, estado y fecha.
- Las respuestas válidas conservan sus códigos, campos, documentos públicos,
  idempotencia y mensajes actuales.

# Criterios de aceptación

- Rotar el PIN invalida operaciones concurrentes con la versión anterior.
- `/estado`, `/respuesta/:documento` y `/acuse` no aceptan una versión obsoleta.
- Un acuse rechazado por versión obsoleta no inserta filas ni eventos.
- Una descarga no se registra después de un retiro confirmado.
- El estado público no incluye `dependencia`, `dependencia_destino`, usuarios ni
  asignaciones internas.
- Las operaciones válidas de acceso, descarga, acuse, replay y retiro
  continúan funcionando.

# Plan de pruebas

- Regresión unitaria de la presentación pública sin dependencia interna.
- Prueba MySQL aislada de token obsoleto para estado, descarga y acuse.
- Prueba de que el acuse obsoleto no modifica `entregas_web_ciudadano` ni
  `eventos_portal_respuesta`.
- Prueba de concurrencia entre descarga y retiro con una base temporal.
- Regresiones de acceso, publicación, descarga, acuse, replay y conflicto `409`.
- `node --check portal-externo.js`.
- `npm test`, `npm run test:mysql`, `npm run test:loopback`,
  `npm run specs:check` y `git diff --check`.
- `npm run test:react` y `npm run test:visual` si el contrato público obliga a
  modificar componentes o fixtures del frontend.

# Riesgos y decisiones

La descarga mantendrá el bloqueo transaccional hasta leer el PDF y registrar
el evento. Esto evita la carrera de autorización, aunque mantiene una conexión
ocupada durante la lectura acotada del archivo. No se introduce un límite
nuevo de tamaño en este lote; se conservan los límites de documentos vigentes.

# Rollback

Revertir el código, las pruebas, esta spec y la entrada del índice. No requiere
migración ni transformación de datos.

# Evidencia de verificación

- `node --check portal-externo.js` y `node --check test/portal-externo-mysql.test.js`:
  aprobados.
- `npm test` con `NODE_ENV=development`: 325 aprobadas, 13 omitidas y 0 fallidas.
- `npm run test:mysql` con `TEST_SCHEMA_DB=ventanilla_unica_test`: 59 aprobadas,
  0 omitidas y 0 fallidas en bases temporales `ventanilla_*`.
- `node --experimental-test-isolation=none --test
  test/portal-externo-mysql.test.js`, con la misma base fuente autorizada:
  1 aprobada, 0 omitidas y 0 fallidas; incluye rotación de PIN, descarga
  serializada con retiro y acuse obsoleto sin escrituras.
- `npm run test:loopback`: aprobado.
- `npm run specs:check`: aprobado; conserva advertencias legacy preexistentes.
- `git diff --check`: aprobado.
