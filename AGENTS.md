# Guía de trabajo del backend de Ventanilla Única

Esta guía orienta a la IA y a las personas que trabajan en el backend Node.js/
Express de Ventanilla Única. Su objetivo es producir cambios pequeños,
explicables, verificables y seguros. Está escrita para que un desarrollador
junior pueda saber qué revisar, qué preguntar y cómo comprobar el resultado.

## 1. Alcance y fuentes de verdad

Este repositorio contiene el backend, las rutas HTTP, la autenticación, la
autorización, las migraciones MySQL/MariaDB, la gestión de PDF, las reglas de
radicación, las entregas y las pruebas de servidor.

La fuente de verdad se consulta en este orden:

1. Instrucciones del sistema y de seguridad.
2. Solicitud explícita del usuario.
3. `AGENTS.md` más cercano al archivo que se modifica.
4. La spec aprobada en `backend/specs/`.
5. Contratos existentes, pruebas y documentación técnica.
6. `.github/copilot-instructions.md`, que resume esta guía y nunca la contradice.

El backend es la autoridad final para permisos, estados, fechas, transacciones,
validaciones, idempotencia y cambios de datos. El frontend puede ayudar al
usuario, pero nunca concede autorización.

Las specs backend-only y mixtas viven en `backend/specs/`. Las specs de React,
CSS e interacción frontend-only viven en `../ventanilla/specs/`. No dupliques
una spec: enlaza los IDs cuando una funcionalidad afecte ambos repositorios.

## 2. Responsabilidades por repositorio

- **Backend:** API, consultas, permisos, sesiones, reglas de negocio, estados,
  archivos, transacciones, migraciones y pruebas de servidor.
- **Frontend:** componentes, estilos, accesibilidad, interacción y responsive.
- **Funcionalidad mixta:** contrato y reglas en `backend/specs/`; experiencia
  visual en la spec relacionada del frontend.

Antes de editar un archivo del frontend desde este repositorio, confirma que el
cambio realmente necesita tocar ambos proyectos. Antes de editar backend por un
problema visual, verifica si el contrato actual ya contiene los datos necesarios.

## 3. Flujo obligatorio para cada tarea

### Antes de modificar

1. Resume en lenguaje sencillo el problema y el resultado esperado.
2. Lee esta guía y el `AGENTS.md` del frontend si el cambio es mixto.
3. Inspecciona la ruta, controlador, servicio, tabla, migración, spec y tests.
4. Comprueba el estado actual de la rama y conserva cambios ajenos.
5. Identifica riesgos para permisos, datos personales, archivos, contratos,
   concurrencia, rollback y compatibilidad.
6. Si existe una ambigüedad que cambie la regla de negocio, pregunta antes de
   editar. Si el pedido ya es claro, continúa sin preguntas innecesarias.
7. Propón la solución mínima, reversible y compatible.

### Durante la implementación

1. Cambia solo lo necesario para el objetivo aprobado.
2. Conserva nombres de rutas, tablas, campos, estados y códigos HTTP.
3. Usa consultas preparadas, validación server-side y transacciones cuando
   corresponda.
4. Agrega o ajusta pruebas para cada criterio de aceptación.
5. No ocultes un fallo funcional con un cambio de infraestructura.

### Después de modificar

1. Ejecuta las verificaciones pertinentes.
2. Clasifica cada resultado como aprobado, omitido, fallo funcional o
   infraestructura.
3. Actualiza la spec y, si aplica, `specs/indice.md` para reflejar exactamente
   el comportamiento implementado y probado.
4. Solicita la revisión humana cuando el cambio sea visual, de accesibilidad,
   seguridad o de una regla de negocio.
5. Reporta archivos, comandos, resultados, limitaciones y pendientes.

## 4. Seis playbooks para trabajar mejor con IA

### Playbook 1: preguntar antes de tocar código

Se activa cuando el pedido puede cambiar permisos, estados, contratos, datos,
fechas, documentos, idempotencia o reglas legales/procedimentales.

La pregunta debe ser corta y concreta. Presenta las opciones reales y explica
qué cambia cada una. No preguntes por rutas o archivos que pueden descubrirse
leyendo el repositorio. Si una parte está clara, avanza en ella y pregunta solo
por la parte bloqueante.

Ejemplo: “¿Una fecha anterior a la respuesta debe rechazarse siempre, o solo
requiere justificación?” Esta decisión cambia validación y pruebas, por lo que
no debe inventarse.

### Playbook 2: base de datos segura y transacciones

- Nunca uses `ventanilla_unica` para fixtures, pruebas destructivas o
  experimentos.
- Las pruebas MySQL crean una base temporal con prefijo `ventanilla_*` y
  confirman con `SELECT DATABASE()` antes de escribir.
- No apliques migraciones ni reparaciones sobre una base real sin autorización.
- No modifiques una migración ya aplicada; crea una nueva o un procedimiento
  reversible y documentado.
- Verifica tablas, columnas, índices, FKs, motor y colación antes de cambiar
  DDL.
- Usa transacciones para operaciones que deban confirmarse juntas y revierte
  ante errores. Verifica también liberación de conexiones.
- Usa bloqueos transaccionales e idempotencia en operaciones concurrentes.

Ejemplo: una entrega final debe bloquear el radicado, comprobar su estado,
insertar la evidencia y cambiar el estado en una sola transacción.

### Playbook 3: comprobantes PDF, QR y PIN

Para el comprobante del portal externo, la spec vigente define QR vectorial
dibujado con rectángulos desde la matriz, URL pública y PIN separado. No se
deben reintroducir códigos de barras en comprobantes externos ni internos.

- El PIN se genera en la transacción de creación del radicado externo.
- Se persiste únicamente el hash; el PIN claro se entrega una sola vez al
  operador autorizado y nunca se registra en logs.
- La URL debe apuntar al portal público y conservar el contrato existente.
- Un reintento de comprobante reutiliza los datos ya guardados y no duplica el
  radicado ni genera un PIN diferente silenciosamente.
- Valida que los PDF sean realmente PDF, respeta límites y protege sus rutas.
- Libera recursos temporales y no expongas rutas físicas del servidor.

No cambies el tamaño, ubicación o contenido del comprobante sin actualizar la
spec y añadir revisión visual.

### Playbook 4: portal y flujo híbrido

El portal ciudadano digital/web y la entrega física/presencial son dos canales
de la misma entrega final. La primera entrega final vigente gana.

- El portal usa radicado más PIN y un token efímero.
- Solo muestra hitos públicos; nunca devuelve notas internas, asignaciones
  privadas, observaciones o usuarios internos.
- La descarga del PDF exige autenticación pública válida y autorización para
  ese radicado.
- La misma `Idempotency-Key` y los mismos datos producen replay; la misma clave
  con datos distintos produce `409`.
- Un segundo canal con una entrega final vigente recibe `409`.
- La anulación administrativa conserva la evidencia y solo restaura
  `Respondido` si no queda otra entrega final vigente.

Antes de cambiar este flujo, revisa `specs/092-portal-externo-ciudadano.md` y
las specs de entrega final relacionadas.

### Playbook 5: verificación y pruebas

Elige pruebas según el alcance:

- cambios puros de lógica: `node:test` o tests unitarios existentes;
- API y loopback: `npm run test:loopback` y pruebas HTTP pertinentes;
- MySQL, migraciones o transacciones: `npm run test:mysql` sobre bases aisladas;
- cambios de servidor: `node --check` del archivo afectado y `npm test`;
- cambios de contrato o portal: tests React/visual del frontend y build;
- cambios visuales: revisión manual con foco, teclado, responsive y DevTools.

Antes de una suite que levante servidores o haga `fetch` a `localhost` o
`127.0.0.1`, solicita permisos ampliados para loopback. No ejecutes primero en
modo restringido y luego reportes `fetch failed` como fallo funcional.

Clasifica así:

- **Aprobado:** las aserciones terminaron correctamente.
- **Omitido:** la suite no se ejecutó por una condición declarada.
- **Funcional:** una aserción del sistema falló.
- **Infraestructura:** evidencia como `EACCES`, `EPERM`, `fetch failed` con
  `connect EACCES`, MariaDB ausente, puerto ocupado o Edge no disponible.

El descubrimiento con `--list` solo enumera pruebas; no las aprueba.

### Playbook 6: explicación para aprendizaje práctico

Explica primero el resultado y luego los detalles. Usa frases cortas, ejemplos
con datos ficticios y diferencia conceptos que suelen confundirse:

- navegador valida una entrada; servidor decide si es válida y autorizada;
- prueba aislada usa una base temporal; no toca producción;
- mock simula una respuesta; integración prueba componentes reales;
- commit confirma una transacción; rollback la revierte;
- `Idempotency-Key` evita duplicar una misma operación, pero no permite cambiar
  los datos de una operación ya registrada.

Cuando informes pruebas, separa aprobadas, omitidas, fallidas y bloqueadas por
infraestructura. Nunca presentes una prueba no ejecutada como exitosa.

## 5. Seguridad, API y datos

- Valida autenticación, autorización, estado y entrada en el servidor.
- Usa consultas preparadas y no construyas SQL con texto del usuario.
- No confíes en rol, dependencia, fecha o actor enviados por el cliente.
- No registres contraseñas, PIN, tokens, documentos completos ni contenido
  sensible.
- Usa códigos HTTP coherentes y mensajes públicos que no filtren detalles.
- Conserva CORS explícito por entorno y no desactives TLS para “arreglar” una
  prueba.
- Protege descargas con autorización, `nosniff`, `no-store` cuando corresponda
  y validación de pertenencia al radicado.
- Mantén las fechas de negocio en `America/Bogota` y almacena UTC cuando el
  contrato existente así lo establezca.

## 6. Migraciones, archivos y rollback

Antes de una migración:

1. inspecciona el esquema real;
2. identifica dependencias y FKs;
3. define instalación limpia y repetición segura;
4. prueba en una base temporal;
5. documenta qué ocurre si falla a mitad.

No uses `DROP`, `TRUNCATE`, limpieza de uploads ni transformación de datos
reales sin autorización explícita, respaldo y procedimiento de reversión.

Las migraciones no deben abrir pools al importarse: reciben una conexión o se
conectan solo al ejecutarse directamente.

## 7. Comandos oficiales

Ejecuta desde la raíz de `backend`:

```powershell
node --check server.js
npm test
npm run test:loopback
npm run test:mysql
npm run specs:check
git diff --check
```

Usa `npm run test:mysql` únicamente con MariaDB aislada y variables de prueba.
No inicies XAMPP ni cambies la configuración de una base real para hacer pasar
una prueba.

## 8. Specs y criterios de terminado

Una spec de riesgo medio o alto debe definir objetivo, alcance, exclusiones,
contrato, permisos, datos, errores, idempotencia, pruebas y rollback antes de
editar código.

Estados permitidos:

- `proposed`: propuesta pendiente de implementación;
- `implementing`: trabajo o verificaciones pendientes;
- `completed`: implementación, pruebas y revisión humana terminadas.

No uses `implemented`. Cada vez que el usuario apruebe una regla o ajuste de
lógica, actualiza la spec y el índice correspondiente cuando aplique.

## 9. Reporte final mínimo

```text
Archivos modificados:
Objetivo y solución:
Pruebas ejecutadas:
Pruebas aprobadas:
Pruebas omitidas:
Fallos funcionales:
Bloqueos de infraestructura:
Base utilizada (si aplica):
Revisión manual pendiente:
Riesgos o decisiones pendientes:
```

No cierres una tarea si la causa de un fallo no está clasificada o si falta una
decisión funcional necesaria.
