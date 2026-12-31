---
id: FEAT-092
title: Portal externo para ciudadano o entidad externa
status: completed
risk: high
repositories:
  - backend
  - ventanilla
---

# Contexto

El comprobante de radicación debe ofrecer una consulta externa segura para el
ciudadano o la entidad solicitante. La funcionalidad reutilizará la consulta,
la respuesta institucional y las reglas existentes de entrega, sin exponer
observaciones internas ni reemplazar la entrega física.

# Objetivo

Permitir que el titular consulte los hitos públicos de su radicado mediante un
QR y un PIN de verificación, descargue la respuesta cuando esté disponible y,
en una fase posterior, registre un acuse digital idempotente. La primera
entrega válida —web o física— será la que cambie el radicado a `Entregado`.
Los radicados externos informativos conservan el acceso para seguimiento, pero
no ofrecen respuesta, descarga ni acuse digital.

# Decisiones aprobadas

- Los comprobantes externos usarán únicamente un QR vectorial con la URL
  pública del radicado y el PIN impreso por separado; no conservarán código de
  barras. Los comprobantes internos tampoco tendrán QR, PIN ni código de barras;
  conservarán el número de radicado visible.
- El PIN se guardará como hash bcrypt para validación y, únicamente para
  reimpresión interna autorizada, como un valor cifrado con AES-256-GCM en la
  columna nullable `portal_accesos_radicado.pin_cifrado`. La clave de cifrado
  vive fuera del repositorio en `PORTAL_PIN_ENCRYPTION_KEY`; el PIN en texto
  plano solo se devuelve en la respuesta inicial de creación o en la respuesta
  interna de reimpresión, nunca en listados, logs o respuestas de idempotencia.
- El PIN se generará dentro de la misma transacción que crea el radicado.
  Emitir o rotar un PIN de un radicado existente quedará restringido a
  Administrador, o se permitirá solo cuando todavía no exista PIN, para no
  invalidar comprobantes ya entregados.
- La entrega digital y la física convivirán mientras no exista una entrega
  final vigente. La primera confirmación válida gana; después no se permite
  una segunda entrega oficial vigente. Una vez confirmado por el ciudadano,
  el acuse web no se anula ni altera; conserva su evidencia histórica.
- La validación del estado, autorización e idempotencia será responsabilidad
  del backend en cada llamada. Reutilizar una `Idempotency-Key` con datos
  distintos deberá responder `409` y nunca modificar la operación original.
- La respuesta de una dependencia permanece privada en el portal hasta que
  Administrador o Ventanilla la publique expresamente. La publicación y su
  eventual retiro conservan actor, rol y fecha/hora.
- La trazabilidad interna del portal solo incluye hitos efectivamente
  ocurridos en el portal, como publicación, acceso, descarga y acuse. El
  registro de la respuesta institucional permanece en el historial interno y
  no se presenta como publicación o actividad ciudadana.
- El ciudadano puede confirmar la recepción digital únicamente después de que
  el servidor haya entregado correctamente al menos un PDF de respuesta. Cada
  documento descargado se identifica una sola vez para la trazabilidad; no es
  necesario descargar todos los adjuntos.
- Administrador o Ventanilla pueden retirar una publicación solo si nunca se
  ha confirmado un acuse web para esa respuesta. Después del acuse no se puede
  retirar la publicación ni alterar/anular la entrega registrada.

# Fase 1 implementada: esquema aislado

La migración `032_portal_externo_ciudadano.js` crea de forma aditiva:

- `portal_accesos_radicado`: un registro por radicado, con `pin_hash`, estado
  `activo`, `version` y fechas UTC. Su clave primaria y FK apuntan al radicado.
- `entregas_web_ciudadano`: historial de acuses web, con respuesta, radicado,
  actor público, canal `digital_web`, fecha UTC, clave idempotente y datos de
  anulación administrativa. Sus FKs apuntan a respuesta, radicado y usuario
  anulador.

La tabla de entregas físicas existente no se modifica. La migración exige
InnoDB y `utf8mb4_unicode_ci`, valida columnas, claves, índices y FKs, y solo
se ejecutó en una base temporal aislada durante la verificación. La creación
es idempotente cuando ambas tablas ya están aplicadas; un esquema parcial o
incompatible se informa para inspección y no se repara silenciosamente.

# Fuera de alcance de la Fase 1

- No se crean todavía rutas públicas, tokens de sesión externa ni componentes
  del portal.
- No se cambia aún la generación del PDF, el QR, `consultar.html` ni los
  endpoints internos de respuestas o entregas.
- No se modifica la tabla de entrega física, permisos existentes, migraciones
  aplicadas, datos persistentes ni la base `ventanilla_unica`.

# Fases posteriores aprobadas

1. Generar QR y PIN durante la transacción de radicación y mostrar el PIN una
   sola vez al operador autorizado.
2. Implementar `/api/public/portal` con validación de radicado más PIN o
   documento, límites de intentos y CORS compatible con local y Dev Tunnel.
3. Emitir un token en memoria de duración corta, concretamente 15 minutos, y
   proteger cada consulta y descarga del PDF; nunca habrá rutas de archivos
   abiertas sin validación.
4. Mostrar solo hitos públicos: `Radicado recibido`, `En trámite`, `Respuesta
   emitida` y `Entregado`, sin notas internas.
5. Permitir el acuse web con la misma autoridad backend y la idempotencia
   definida, respetando la regla híbrida de primera entrega válida.

# Fase 2: seguridad y API pública

La API pública se montará bajo `/api/public/portal` antes del middleware de
autenticación interna. No reutilizará las rutas autenticadas de funcionarios;
cada solicitud pública tendrá un alcance limitado al radicado validado.

- En la transacción de creación de un radicado externo se genera un PIN
  numérico de ocho dígitos y se guarda únicamente su hash bcrypt en
  `portal_accesos_radicado`. El texto plano solo se devuelve en la respuesta
  inicial al operador autorizado, no se registra en logs ni se persiste en la
  respuesta de idempotencia. Si la migración 032 aún no está instalada, la
  radicación existente conserva compatibilidad y el portal queda pendiente de
  activación; la aplicación productiva de la migración es un prerrequisito del
  portal.
- Un Administrador puede emitir un PIN cuando no existe y rotarlo de forma
  explícita cuando exista. La rotación incrementa `version`, invalida sesiones
  públicas en memoria para ese radicado y no cambia el radicado ni sus
  comprobantes anteriores de forma silenciosa.
- En la bandeja de consulta, solo Administrador puede iniciar la rotación de
  un PIN externo. La interfaz solicita confirmación, muestra el PIN nuevo una
  sola vez y permite generar el comprobante actualizado; no expone esta acción
  a Ventanilla ni a funcionarios.
- `POST /api/public/portal/acceso` recibe número de radicado y PIN. La
  respuesta exitosa entrega un token opaco cuyo TTL es de 15 minutos. El token
  se conserva solo en memoria del proceso como hash y se elimina al expirar.
  Los intentos se limitan usando el mecanismo existente de límites, con claves
  irreversibles por radicado e IP; una excedencia responde 429 con `Retry-After`.
- `GET /api/public/portal/estado` y
  `GET /api/public/portal/respuesta/:documento_id` requieren el token Bearer.
  En cada llamada el backend vuelve a comprobar el token, el PIN activo, que
  el radicado sea externo, que la respuesta corresponda al radicado y que el
  estado permita consultar o descargar. La descarga solo acepta documentos
  PDF registrados para esa respuesta, valida la ruta física y usa cabeceras
  `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` y
  `Cache-Control: no-store`; nunca se expone una ruta de archivos abierta.
- El estado público devuelve solo hitos y fechas: `Radicado recibido`,
  `En trámite`, `Respuesta emitida` y `Entregado` cuando el radicado requiere
  respuesta; un externo informativo solo muestra seguimiento de recepción y
  trámite. No devuelve observaciones, usuarios internos, notas, asignaciones
  privadas ni auditoría interna.
- La API hereda la configuración CORS global existente. En `development` y
  `test` se permiten los orígenes locales y el Dev Tunnel configurado; en
  producción, staging, ausencia de `NODE_ENV` o cualquier otro entorno no
  local se exige `CORS_ALLOWED_ORIGINS` explícito. Una lista explícita sustituye
  los valores locales. La prueba de esta fase se ejecuta con la migración 032
  aplicada dentro de una base temporal aislada y verifica `SELECT DATABASE()`
  antes de escribir.
- La respuesta pública solo se incluye si existe una publicación vigente. Una
  respuesta registrada pero no publicada no muestra documentos ni fecha de
  disponibilidad como respuesta pública.

Los estados de respuesta y entrega se vuelven a validar en backend en cada
llamada. El acuse digital y su idempotencia quedan para la fase posterior; esta
fase solo habilita autenticación, hitos públicos y descarga protegida.

# Fase 3: idempotencia y cierre híbrido

El acuse ciudadano se registrará con `POST /api/public/portal/acuse`, usando el
token público y un encabezado `Idempotency-Key` UUID v4. El cuerpo solo acepta
`actor_tipo` (`ciudadano` o `entidad_externa`) y `confirmado: true`. El backend
ignora cualquier fecha enviada por el cliente y usa `UTC_TIMESTAMP(6)`.

- La solicitud bloquea el radicado y vuelve a validar que sea externo, tenga
  una respuesta institucional y esté en estado `Respondido`.
- Si no existe una entrega final vigente, inserta una fila en
  `entregas_web_ciudadano`, cambia el radicado a `Entregado` y devuelve el
  acuse digital.
- Dos solicitudes concurrentes para el mismo radicado se serializan con el
  bloqueo del radicado. La primera confirmación válida gana; la segunda recibe
  `409`, tanto si la primera fue web como si fue física/presencial.
- Repetir la misma `Idempotency-Key` con el mismo radicado y actor devuelve el
  mismo resultado sin insertar otra fila. Reutilizarla con otro radicado,
  actor o datos incompatibles responde `409` y no modifica la operación
  original. Una clave distinta tampoco puede crear una segunda entrega final
  mientras exista una vigente.
- La anulación administrativa de una entrega web queda restringida a
  Ventanilla y Administrador. Conserva la fila, fecha, actor y motivo; solo
  restaura `Respondido` cuando no queda una entrega física o web vigente.
  Después de una anulación, una nueva clave puede registrar otra entrega.
- La ruta física existente no cambia: al detectar `Entregado` o una
  acreditación vigente devuelve `409`. Por tanto, el cierre web y el presencial
  comparten la misma regla de primera entrega válida.

# Seguridad y compatibilidad

El backend será la autoridad para credenciales, estado, autorización,
transacciones y entrega. Las descargas usarán rutas protegidas y cabeceras de
descarga seguras. El PIN no aparecerá en logs. El control de intentos reutiliza
el mecanismo de límites existente o una extensión equivalente, siempre sobre
claves no reversibles.

La prueba de migración usa `test-support/mysql-aislado.cjs`, crea una base
temporal `ventanilla_portal_<id>`, confirma `SELECT DATABASE()` y elimina esa
base al finalizar. No se aplica ni se escribe en `ventanilla_unica`.

# Plan de pruebas

- Sintaxis de la migración y pruebas de lectura del esquema.
- MariaDB aislada: esquema ausente, aplicación, repetición idempotente y
  creación de la tabla faltante en un escenario parcial.
- Verificación de motor, colación, columnas, PK, índices y FKs.
- Confirmación de que las tablas nuevas quedan vacías y que la migración no
  contiene `DROP`; la prueba usa `DROP` únicamente para simular una tabla
  faltante dentro de la base temporal.
- Fases posteriores: pruebas de PIN, rate limiting, token de 15 minutos,
  CORS, descarga protegida, hitos públicos, primera entrega válida,
  idempotencia y anulación administrativa.

# Evidencia de Fase 1

- `node --check migrations/032_portal_externo_ciudadano.js`: aprobado.
- Prueba específica de 032 en MariaDB aislada: aprobada, incluyendo CLI,
  aplicación inicial, repetición idempotente y recuperación desde una tabla
  faltante.
- `npm run test:mysql`: 55 pruebas aprobadas, 0 omitidas y 0 fallidas.
- La prueba confirmó `SELECT DATABASE()` sobre una base temporal
  `ventanilla_portal_<id>`, mantuvo ambas tablas nuevas vacías y las eliminó al
  finalizar. No se escribió en `ventanilla_unica`.
- `npm run specs:check` y `git diff --check`: aprobados; las advertencias
  existentes corresponden a specs legacy y conversión normal de finales de
  línea.

# Evidencia de Fase 2

- `portal-externo.js` agrega la API pública, el token Bearer efímero de 15
  minutos, la emisión/rotación administrativa del PIN y la descarga PDF
  protegida.
- La creación de radicados externos intenta crear el acceso PIN dentro de la
  misma transacción. El PIN se devuelve únicamente en la respuesta inicial y
  no se incluye en el JSON persistido para idempotencia.
- La prueba `test/portal-externo-mysql.test.js` aprobó en una base temporal
  `ventanilla_portalapi_<id>` y confirmó `SELECT DATABASE()`: autenticación por
  PIN, token con `expires_in: 900`, hitos sin observaciones internas, CORS
  local, descarga PDF con `attachment`, `nosniff` y `no-store`, rechazo sin
  token/PIN inválido, restricción de emisión sin sesión administrativa y
  rotación explícita.
- `npm run test:mysql`: 56 pruebas aprobadas, 0 omitidas y 0 fallidas.
- `npm test`: 277 pruebas aprobadas, 8 omitidas y 1 fallo preexistente en
  `test/consulta-paginada.test.js`; no pertenece a los archivos ni al flujo de
  esta fase y queda pendiente para una revisión separada.
- `node --check server.js`, `node --check portal-externo.js` y `git diff --check`
  pasaron. `git diff --check` conserva únicamente las advertencias normales de
  conversión LF/CRLF en archivos previamente rastreados.

En ese momento, la spec permanecía en `implementing` hasta implementar y
revisar manualmente las fases del portal externo.

# Evidencia de Fase 3

- `portal-externo.js` registra el acuse digital en una transacción con bloqueo
  del radicado, valida nuevamente que exista respuesta y que el estado sea
  `Respondido`, y cambia a `Entregado` solo después de insertar el acuse.
- `Idempotency-Key` exige UUID v4. La misma clave, radicado, respuesta y actor
  devuelve el resultado original sin insertar otra fila. Una clave reutilizada
  con otro radicado, actor o datos responde `409`. Una clave nueva tampoco
  puede crear una segunda entrega final vigente.
- El cierre web consulta las acreditaciones físicas vigentes. El cierre físico
  existente conserva su bloqueo por estado y acreditación, por lo que los dos
  canales no pueden producir dos entregas finales activas.
- Dos solicitudes web concurrentes para el mismo radicado fueron ejercitadas
  sobre MariaDB aislada: una confirmó con `201`, la otra recibió `409` y quedó
  una sola fila.
- La misma prueba confirmó que, si la conexión pierde la respuesta después de
  un `COMMIT` confirmado, la primera llamada puede recibir `500` pero el
  reintento con la misma `Idempotency-Key` recupera `200` con `replayed: true`;
  el estado queda `Entregado` y permanece una sola fila de acuse.
- La anulación web administrativa está restringida a Ventanilla y
  Administrador, conserva la fila, fecha, actor y motivo, restaura
  `Respondido` cuando no queda otro canal vigente y permite un nuevo acuse con
  una clave diferente.
- Un intento de anular un acuse ya confirmado responde `409` y conserva
  `anulado_en_utc`, `motivo_anulacion` y el estado `Entregado`; un funcionario
  recibe `403`. La ruta de anulación no abre conexiones, transacciones ni
  ejecuta SQL de escritura, comprobado con guardas sobre el pool.
- **B2 — Anulación web: `completed`.** La implementación y sus comprobaciones
  aisladas quedaron aprobadas.
- `consultarEstado` y la descarga protegida reconocen también la respuesta de
  la dependencia responsable en un global externo, sin exponer observaciones o
  asignaciones internas.
- `node --check portal-externo.js`, `node --check server.js` y
  `node --check test/portal-externo-mysql.test.js`: aprobados.
- `test/portal-externo-mysql.test.js`: aprobada en la base temporal
  `ventanilla_portalapi_<id>`, confirmando `SELECT DATABASE()`, acuse web,
  replay idempotente, rechazo de segundo canal físico, clave incompatible,
  concurrencia y anulación administrativa. No se escribió en
  `ventanilla_unica`.

En esa fase, la spec continuaba en `implementing` porque aún faltaba la
revisión humana de las fases del portal externo y la validación del frontend
ciudadano.

# Fase 4: frontend y comprobante PDF

- `ventanilla/src/servicios/comprobante.js` dibuja directamente como rectángulos
  vectoriales la matriz QR local, sin dependencia externa ni soporte SVG de
  jsPDF, cuando el radicado externo tiene `portal_url` y `portal_pin`. El QR
  usa aproximadamente 18 mm y conserva margen blanco para escaneo; el PIN se
  imprime separado como `PIN de consulta`. Los comprobantes internos no dibujan
  código de barras, QR ni PIN y conservan el número de radicado visible.
- `ventanilla/src/paginas/Radicacion.jsx` construye la URL directa
  `consultar.html?radicado=...` a partir de la respuesta inicial del backend.
  Los datos ya recibidos por el frontend se reutilizan al reintentar el
  comprobante; el reintento no vuelve a registrar ni duplica el radicado.
- `ventanilla/src/paginas/PortalCiudadano.jsx` agrega la consulta manual por
  radicado y PIN, muestra únicamente los cuatro hitos públicos, descarga los
  PDF mediante la ruta protegida con el token Bearer y registra el acuse con
  `Idempotency-Key` UUID v4. El token se conserva solo en memoria del
  componente; el servidor mantiene el TTL de 15 minutos.
- `consultar.html?radicado=...` selecciona el portal público sin exigir sesión
  interna. La vista interna conserva el estado `Entregado` y remite a la
  trazabilidad para distinguir el canal y su evidencia, sin atribuir por
  defecto todo cierre a Ventanilla.
- El modal de detalle del radicado consume los eventos `descarga` y `acuse`
  disponibles en `GET /api/radicados/:numero_radicado/entregas?pagina=1` y los
  presenta separados del historial de actuaciones internas. El contrato y los
  permisos del endpoint existente no cambian.

## Evidencia de Fase 4

- React: `PortalCiudadano.test.jsx` y `Comprobante.test.jsx` aprobaron 13
  pruebas; `RespuestasInternas.test.jsx` aprobó 18 y
  `ConsultaRadicados.test.jsx` aprobó 123.
- Build frontend y lint CSS: aprobados.
- Visuales Playwright: 44/44 aprobadas en móvil de 320, 375 y 440 píxeles y
  escritorio; el caso del portal comprobó hitos, descarga visible, acuse,
  foco funcional y ausencia de desborde horizontal.
- Limpieza visual: aprobada; no quedaron procesos propios ni sockets activos
  en `127.0.0.1:5173`.
- Prueba MySQL específica del portal: aprobada en una base temporal con
  `SELECT DATABASE()` confirmado; no se escribió en `ventanilla_unica`.
- El intento de instalar una librería QR se descartó por un error de
  certificado del registro; `package.json` y `package-lock.json` quedaron sin
  esa dependencia. El QR se implementó localmente para mantener el alcance y
  no desactivar la validación TLS.
- La revisión posterior corrigió la incompatibilidad de `jsPDF` con SVG:
  la matriz QR ahora se dibuja con rectángulos vectoriales. Se eliminó Code128
  de comprobantes externos e internos; el comprobante interno conserva el
  número de radicado visible y el externo conserva únicamente QR más PIN.
- El QR externo se mantiene en aproximadamente 18 mm, conserva un margen
  blanco de cuatro módulos y se dibuja mediante tramos horizontales de
  rectángulos vectoriales para evitar cortes visuales entre módulos contiguos.
  La codificación usa la tabla estándar de la versión 5-L: un bloque de 108
  codewords de datos y 26 codewords de corrección de errores.
  La matriz conserva la fila y la dirección entre parejas de columnas e invierte
  el recorrido solo al llegar al borde, conforme al recorrido estándar de datos
  QR. En la tarjeta superior, el número y
  la fecha quedan a la izquierda; el QR queda a la derecha con `Consulta
  ciudadana` y el PIN debajo. `DETALLES DEL TRÁMITE` comienza después de esa
  tarjeta, aproximadamente en 64 mm. La paginación se conserva cuando el
  contenido realmente supera el espacio disponible.

En esa etapa, la spec permanecía en `implementing` hasta completar la revisión
humana del comprobante QR+PIN, acceso manual, hitos públicos, descarga y acuse
híbrido en escritorio y móvil.

# Fase 4b: reimpresión segura del comprobante

La migración nueva `033_pin_cifrado_portal.js` agrega de forma aditiva la
columna nullable `pin_cifrado VARBINARY(255)` a
`portal_accesos_radicado`; no modifica la migración 032 ni reescribe PIN
existentes. Durante la creación de un radicado externo nuevo, el mismo PIN se
hashea y se cifra dentro de la misma transacción. El texto plano continúa
disponible solo para generar el comprobante inicial.

El cifrado usa AES-256-GCM, formato versionado `v1`, y la clave de 32 bytes se
lee desde `PORTAL_PIN_ENCRYPTION_KEY`, que debe configurarse fuera del
repositorio. La ruta interna
`GET /api/public/portal/reimpresion/:numero_radicado` (desde SEC-120, solo para
Administrador y Ventanilla, con evento en el historial) exigía sesión y los roles
Administrador, Ventanilla o Funcionario, además de la autorización existente
sobre el radicado. Los funcionarios solo pueden reimprimir comprobantes de
radicados dentro de su ámbito autorizado por dependencia. Devuelve solo el mismo
PIN necesario para reconstruir el comprobante, con `Cache-Control: no-store`;
no crea radicados, no rota el PIN y no cambia estados. La autorización recibe
explícitamente el mismo `pool` que usa la ruta de reimpresión, para evitar
consultar permisos y datos del PIN en bases distintas cuando se usan pools
aislados.

`ConsultaRadicados.jsx` usa esa ruta solo para radicados externos que no traen
el PIN en la fila. El generador actual reconstruye la URL pública determinística
y conserva QR vectorial más PIN separado. Los radicados internos no llaman la
ruta y siguen sin QR, PIN ni código de barras. Si un radicado externo anterior
no tiene `pin_cifrado`, la ruta responde `409` y la consulta muestra el
comprobante interno sin QR/PIN, explicando que debe conservarse el comprobante
inicial; no se intenta recuperar un PIN desde `pin_hash` ni se hace migración
retroactiva.

## Evidencia de reimpresión segura

- `node --check server.js`, `node --check portal-externo.js` y
  `node --check migrations/033_pin_cifrado_portal.js`: aprobados.
- La prueba unitaria de cifrado confirma formato `v1`, cifrado no reversible a
  simple lectura y recuperación correcta del mismo PIN sin exponerlo en el
  valor almacenado.
- `npm run test:mysql`: 58 pruebas aprobadas, 0 omitidas y 0 fallidas. Incluye
  migración 033, creación con hash y PIN cifrado, reimpresión autorizada,
  respuesta `409` para registros sin cifrado, ausencia de duplicación y
  `SELECT DATABASE()` en bases temporales. No se escribió en
  `ventanilla_unica`.
- React: `Comprobante.test.jsx`, `ConsultaRadicados.test.jsx` y
  `Radicacion.test.jsx`: 178 pruebas aprobadas. Se verifican la ruta de
  reimpresión, el mismo PIN, el fallback de radicados antiguos y que no se cree
  otro radicado.
- La integración de `portal-externo-mysql.test.js` verifica que un funcionario
  autorizado por su dependencia puede reimprimir y que otro fuera de ese ámbito
  recibe `404`.

# Fase 4c: hora pública de Bogotá y presentación móvil

El portal conserva la duración de sesión pública de 15 minutos y no cambia
ningún contrato backend. `expira_en` continúa llegando como fecha ISO con zona
UTC, mientras los hitos de `fecha_hora_recepcion` y fechas equivalentes de
MariaDB se interpretan como hora civil de `America/Bogota` cuando no incluyen
zona horaria. El frontend reutiliza el formateador común de fechas para ambos
formatos, evitando mostrar la recepción cinco horas antes.

Cuando `En trámite` no tiene una fecha propia distinta de `Radicado recibido`,
la interfaz conserva el hito como estado activo o completado, pero no repite la
hora de recepción como si fuera un segundo evento. Los hitos pendientes sin
fecha permanecen sin una fecha ficticia.

La vista móvil muestra el estado, el radicado y un aviso explícito de expiración
de sesión; aclara que volver a ingresar el PIN no vence el trámite. Dentro del
resultado, `Actualizar estado` es la acción principal y `Consultar otro
radicado` la secundaria. La línea de tiempo usa conectores, estados de color,
foco visible y controles táctiles de al menos 44 px; la descarga y el acuse se
mantienen condicionales según el estado público real.

En esa etapa, la spec permanecía en `implementing` hasta completar la revisión
humana de la hora de Bogotá, la expiración de sesión y la vista móvil.

# Fase 4d (anterior): confirmación digital antes de descargar

Esta secuencia fue reemplazada por la regla de descarga previa descrita en la
Fase 5. Se conserva como antecedente y no representa el comportamiento vigente.
La implementación previa registraba el acuse antes de iniciar la descarga.

## Fase 5: publicación manual, descarga trazable y acuse posterior

- Registrar una respuesta no la publica automáticamente en el portal. El
  ciudadano solo ve la respuesta después de su publicación oficial.
- Solo Administrador y Ventanilla pueden publicar o retirar una respuesta.
  Cada acción registra usuario, rol y fecha/hora UTC. La autorización se valida
  en backend.
- Publicar o retirar no cambia el estado del radicado a `Entregado`.
- El retiro se permite solo mientras no se haya confirmado ningún acuse web. Si
  ya existe, incluso si fue anulada administrativamente en una versión anterior, se
  responde `409` y se conserva intacta la publicación y la entrega. Un acuse
  confirmado no se puede anular ni alterar por la ruta administrativa.
- El canal `Portal web` se muestra en el historial unificado junto con correo
  electrónico, entrega presencial y correo físico/mensajería. Los eventos
  incluyen respuesta registrada, publicación/retiro, acceso, descargas y acuse.
- Cuando hay uno o más PDF, basta con que el servidor entregue correctamente
  al menos uno para habilitar el acuse. Cada documento descargado se identifica
  en la interfaz y los demás siguen disponibles; descargar más documentos no
  duplica los eventos de descarga.
- Al recibir correctamente un PDF, el portal registra la descarga y envía el
  acuse idempotente. El acuse solo se registra si el backend confirma que el
  PDF pertenece a una respuesta publicada para ese radicado. Un fallo de acuse
  conserva la descarga y permite reintentar sin duplicar el acuse.
- Sin PDF adjuntos, el portal no permite acuse digital; la entrega se gestiona
  mediante entrega presencial u otro canal formal.
- La primera entrega final vigente, web o física, gana. El acuse web cambia
  `Respondido` a `Entregado`; publicar, acceder o descargar por sí solos no
  cambian ese estado.
- Un radicado ya `Entregado` por canal físico puede consultar y descargar una
  respuesta publicada, pero no crear otro acuse.

### Criterios de aceptación de Fase 5

- Una respuesta no publicada no revela disponibilidad ni documentos al portal.
- Solo Administrador/Ventanilla pueden publicar y retirar; Funcionario recibe
  `403`.
- La publicación conserva actor y hora y no acredita la entrega final.
- El retiro previo al acuse se audita; el retiro posterior devuelve `409`.
  El acuse confirmado no se anula ni altera mediante la ruta administrativa.
- La descarga de al menos un PDF queda registrada antes de permitir el acuse.
- Reintentar descargas o acuses no crea eventos ni entregas duplicadas.
- Un intento web concurrente con una entrega física respeta el `409` existente.
- Una respuesta sin documentos no muestra acción de acuse digital.
- El portal y el seguimiento interno muestran estados e hitos coherentes.

### Pruebas de Fase 5

- Backend unitario y HTTP: roles, publicación, retiro, visibilidad, descarga,
  acuse condicionado a descarga, idempotencia y conflictos `409`.
- MySQL aislado: migración aditiva, historial de publicación/descargas,
  primera entrega final y concurrencia web/física; confirmar `SELECT DATABASE()`.
- React: publicación/retiro por rol, estados vacíos/error, descargas múltiples,
  descarga seguida de acuse y reintentos.
- Build, lint CSS, pruebas visuales y revisión manual en móvil y escritorio.

La revisión manual del comprobante reimpreso con un radicado nuevo, la
configuración de `PORTAL_PIN_ENCRYPTION_KEY` en el entorno de ejecución y la
comprobación visual final quedaron verificadas antes del cierre documental.

# Fase 4e: conversión de fecha UTC del hito Entregado

Las fechas de `fecha_acuse_utc` y `fecha_actuacion_utc` llegan al portal como
cadenas sin zona debido a la configuración `dateStrings` de MySQL, aunque su
semántica es UTC. El frontend agrega la zona `Z` únicamente al hito
`Entregado` antes de usar el formateador común de `America/Bogota`.

Así, una fecha como `2026-12-04 20:35:00.000000` se presenta como `4 dic 2026,
3:35 p. m.` en Bogotá. Las fechas civiles de recepción y respuesta no cambian
de tratamiento, y tampoco se modifican backend, migraciones ni datos
persistentes.

La revisión manual mediante Dev Tunnel confirmó que `20:35 UTC` se muestra
como `3:35 p. m.` en Bogotá, mientras recepción y respuesta conservan sus
horas correctas. La integración MySQL aislada quedó verificada con 58 pruebas
aprobadas; solo permanece pendiente la confirmación manual final del portal.

# AUD-006: sesiones en memoria y despliegue distribuido

La configuración actual conserva las sesiones internas en un `Map` durante 8
horas y los tokens públicos en otro `Map` durante 15 minutos. Reiniciar Node
invalida las sesiones del proceso y varias réplicas no reconocen los tokens
creados por otra réplica. Por eso el comportamiento actual es válido para
desarrollo o una única instancia, pero no ofrece almacenamiento compartido
para un balanceador distribuido.

AUD-006 queda documentado y aplazado. No se agregan Redis ni otra dependencia,
no se crean migraciones y no se modifican `auth.js`, `portal-externo.js`, los
endpoints ni las duraciones actuales. Mientras no exista un almacén compartido,
un despliegue de varias réplicas requeriría afinidad de sesión y seguiría
teniendo invalidaciones al perder una instancia.

La fase futura recomendada usará Redis con TTL para sesiones internas y tokens
públicos, revocación compartida por usuario, invalidación por radicado, logout
efectivo entre réplicas, fallo seguro ante indisponibilidad y prohibición de
registrar tokens completos en logs. Esa fase deberá probar tokens creados en
una réplica y validados en otra, expiración, revocación e indisponibilidad del
almacén.

## Cierre de verificación — 2026-12-17

- Backend completo: `npm test` aprobó 330 pruebas, con 13 omitidas por requerir
  MySQL y 0 fallidas.
- MySQL aislado: `npm run test:mysql` aprobó 59 pruebas y confirmó bases
  temporales, `SELECT DATABASE()`, PIN, token de 15 minutos, publicación,
  descarga, acuse, idempotencia, concurrencia y conflicto con entrega física.
- Migraciones del portal: `npm run test:migraciones:portal:aislado` aprobó las
  rutas limpia `000–031–035` e histórica con legado `032–034`; solo eliminó las
  dos bases temporales verificadas.
- React aprobó 443 pruebas; build y lint CSS aprobados.
- Playwright aprobó 80 casos en 320, 375 y 440 px y escritorio, incluyendo
  radicado legible, PIN enmascarado, hitos públicos, descarga, acuse y ausencia
  de desbordamiento. `test:visual:cleanup` confirmó que no quedaron procesos ni
  sockets propios.
- La revisión funcional del portal confirmó que no expone observaciones,
  dependencias internas ni credenciales, que el acuse requiere una descarga
  válida y que la primera entrega web o física conserva la prioridad.
- `FEAT-031` queda fuera de este cierre por su decisión independiente sobre
  códigos de barras; el portal vigente conserva QR vectorial y PIN.
