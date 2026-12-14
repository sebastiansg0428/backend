---
id: SEC-101
title: Remediación de seguridad del backend, lote 6
status: completed
risk: medium
repositories:
  - backend
---

# Objetivo

Evitar que una sesión emitida antes de un cambio de contraseña siga siendo
válida, uniformar el costo observable del login y revalidar la cuenta antes de
confirmar una radicación multipart ya autenticada.

Cubre los hallazgos `X-dacf82bc09` (sesión recreada tras cambio de contraseña),
`X-1676e86920` (tiempo de login revela correo interno) y `X-3b7deb944c` (cuenta
revocada durante radicación multipart).

# Alcance

- Guardar en cada sesión una huella del hash de contraseña vigente al iniciar
  sesión y revalidarla en cada solicitud autenticada.
- Revocar la sesión con `401` cuando la huella ya no coincida con la base.
- Emitir la sesión del login con la huella del hash que quedó efectivamente
  vigente, incluida la migración `scrypt` a bcrypt.
- Ejecutar una comparación bcrypt ficticia cuando el correo no exista, para
  igualar el costo del login con el de un correo válido.
- Revalidar dentro de la transacción de radicación que la cuenta siga activa,
  con rol y dependencia válidos, antes de insertar el radicado.
- Rechazar con `403` y rollback cuando la revalidación falle.

# Exclusiones

- No modificar migraciones ni el esquema de la base.
- No cambiar URLs, nombres de campos ni respuestas exitosas.
- No modificar el portal público ni su autenticación por PIN.
- No incluir la enumeración por tiempo del portal público (`F-178abbdc3a`).
- No modificar los reportes externos de auditoría.

# Contrato y reglas

- `crearSesion(usuarioId, hashPassword)` exige el hash de contraseña vigente;
  sin él lanza `TypeError`. La huella es un resumen SHA-256 del hash y es lo
  único que se guarda en la sesión. Nunca se guarda el hash en claro en la
  sesión, ni la huella, la contraseña o el token en bitácoras.
- En el login interno siempre se entrega la huella del hash vigente. Si la
  cuenta usaba `scrypt` y se migró a bcrypt, la huella corresponde al nuevo
  hash bcrypt, no al leído antes de la migración.
- `autenticar` lee el hash vigente en la misma consulta que valida la cuenta y
  compara la huella. Si difiere, elimina la sesión y responde `401`. El hash
  nunca se agrega a `req.usuario` ni a la respuesta de `/auth/me`.
- Si la contraseña cambia después de emitida la sesión, la siguiente solicitud
  autenticada responde `401` y la sesión se elimina, aunque la revocación en
  memoria no se hubiera ejecutado.
- El login con correo inexistente y con correo existente responde el mismo
  `401` con el mismo mensaje y realiza una comparación bcrypt de costo
  equivalente. La comparación ficticia usa un hash bcrypt constante de costo 12
  y respeta las mismas guardas de longitud y bytes nulos que
  `verificarPassword`.
- `revalidarCuentaParaCommit(connection, usuarioId)` se exporta desde `auth.js`
  y reutiliza `configuracionUsuarioValida`, sin duplicar reglas de rol y
  dependencia.
- La revalidación de radicación se ejecuta dentro de la transacción ya abierta,
  con bloqueo de la fila del usuario, antes de insertar en `radicados`. Si la
  cuenta está inactiva o su configuración es inválida, se hace rollback, se
  eliminan los archivos temporales y se responde `403`. El mensaje no revela
  datos internos.
- La revalidación no cambia permisos de Administrador, Ventanilla ni
  funcionario mientras la cuenta siga activa y válida.

# Criterios de aceptación

- Un token creado con una huella de contraseña anterior recibe `401` aunque la
  sesión no haya sido revocada explícitamente.
- Un token creado después de un cambio de contraseña válido continúa
  funcionando.
- Una sesión emitida por login justo antes de un cambio de contraseña deja de
  servir en su siguiente solicitud autenticada.
- El login con correo inexistente invoca la comparación bcrypt ficticia una
  vez y responde el mismo mensaje que el login con contraseña incorrecta.
- `/auth/me` y demás respuestas autenticadas no incluyen el hash ni la huella.
- Una radicación autenticada antes de inactivar la cuenta no crea radicado,
  documentos, historial ni reserva de idempotencia.
- Las pruebas usan fixtures o una base temporal aislada; nunca producción.
- Las pruebas y utilidades existentes que crean sesiones entregan el hash del
  usuario correspondiente; ninguna sesión se crea sin huella.

# Verificación

- `node --check auth.js`
- `node --check server.js`
- Pruebas unitarias de huella de sesión y comparación ficticia.
- Prueba HTTP de revalidación durante radicación.
- `npm test`
- `npm run test:loopback`
- `npm run test:mysql`, si el entorno aislado está disponible.
- `npm run specs:check` y `git diff --check`.

# Rollback

Revertir los cambios de autenticación, sus pruebas y esta spec. No requiere
migración ni transformación de datos.

# Evidencia de ejecución

Implementado en la rama `security/lote-6-sesiones` el 14 de diciembre de 2026.

- `node --check auth.js`, `node --check server.js` y
  `node --check scripts/recuperacion-worker.js`: sin errores.
- `npm test`: 317 aprobadas, 12 omitidas, 0 fallidas.
- Pruebas nuevas:
  - `test/sesiones-seguridad.test.js`: rechazo de sesión sin huella, `401` y
    borrado de sesión al cambiar el hash, `401` con comparación bcrypt ficticia
    una vez y mensaje idéntico, y sesión válida tras migrar `scrypt` a bcrypt.
  - `test/adjuntos.test.js`: revocación durante la carga multipart responde
    `403`, hace rollback, no escribe y elimina los temporales.
- `npm run test:mysql` sobre base temporal: 58 aprobadas, 0 fallidas. Incluye
  la revalidación con `FOR UPDATE` dentro de la transacción de radicación.
- `npm run test:loopback`: OK en 127.0.0.1.
- `npm run specs:check`: 0 errores; se conservan las advertencias heredadas.
- `git diff --check`: sin errores.

Revisión manual aprobada el 14 de diciembre de 2026:

- La sesión normal funcionó correctamente.
- Después de cambiar la contraseña, la sesión anterior dejó de permitir el
  acceso y la cuenta pudo iniciar sesión con la contraseña nueva.
- Un correo existente con contraseña incorrecta y un correo inexistente
  mostraron el mismo mensaje público de credenciales incorrectas. La igualdad
  exacta del trabajo bcrypt quedó cubierta por la prueba automatizada.
- Al inactivar la cuenta de Ventanilla durante una carga con DevTools en
  `Slow 3G`, la interfaz expulsó la sesión y no apareció un nuevo radicado en
  la consulta administrativa. La respuesta `403` y el rollback exactos están
  cubiertos por `test/adjuntos.test.js`; la interfaz redirigió al login antes de
  dejar visible el JSON de error.
- La revisión no usó una base productiva. El radicado previo
  `RAD-20261214-0080` se conserva como evidencia y no se elimina.
