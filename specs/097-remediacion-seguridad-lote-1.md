---
id: SEC-097
title: Remediación de seguridad del backend, lote 1
status: completed
risk: high
repositories:
  - backend
---

# Objetivo

Cerrar el cálculo multipart disperso que puede consumir recursos compartidos y
evitar que una dependencia no responsable consulte o descargue contenido de un
global externo con respuesta.

# Alcance

- Limitar el índice numérico máximo aceptado en nombres de campos multipart.
- Aplicar la regla de contenido global a documentos de respuesta, historial de
  entregas, metadatos y evidencias.
- Aplicar la misma regla a la reimpresión del PIN del portal externo.
- Mantener el acceso para Administrador, Ventanilla y la dependencia responsable.

# Exclusiones

- No modificar migraciones ni datos existentes.
- No cambiar las URLs, nombres de campos ni contratos de éxito de las rutas.
- No incluir en este lote el seguimiento global general ni el historial global
  general (`X-fa4d90449b` y `X-1077a27c04`).
- No aplicar límites generales de cantidad de campos multipart que pertenecen
  al hallazgo condicional `F-8fbf08b296`.

# Reglas de autorización

- Para un global externo con respuesta, un funcionario solo puede consultar
  contenido de entrega si su `dependencia_id` coincide con
  `dependencia_responsable_id`.
- Administrador y Ventanilla conservan el acceso administrativo.
- Una dependencia no responsable recibe un error de autorización antes de
  obtener metadatos, bytes de documentos, evidencias o el PIN.
- Los radicados individuales conservan el comportamiento vigente.

# Criterios de aceptación

- Multer rechaza un índice de array multipart superior a 1000 antes de construir
  una estructura dispersa.
- Una dependencia no responsable no puede consultar documentos de respuesta,
  historial/evidencias de entrega ni descargar un PDF de evidencia de un global.
- Una dependencia no responsable no puede reimprimir el PIN de un global
  externo.
- La dependencia responsable, Administrador y Ventanilla conservan el acceso.
- Las pruebas usan únicamente fixtures o una base temporal aislada.

# Rollback

Revertir los cambios de esta spec, los límites y las comprobaciones de
autorización; no requiere migración ni transformación de datos.

# Verificación

- `node --check pdf-adjuntos.js`
- `node --check entregas-respuesta.js`
- `node --check portal-externo.js`
- Pruebas unitarias de límites y autorización.
- Pruebas HTTP/MySQL con base temporal `ventanilla_*`, si el entorno aislado
  está disponible.

# Evidencia de ejecución

- `npm test`: 319 aprobadas, 13 omitidas, 0 fallidas.
- `npm run test:loopback`: aprobado en `127.0.0.1` con servidor temporal.
- `npm run test:mysql`: 59 aprobadas, 0 omitidas y 0 fallidas en bases
  temporales aisladas.
- `node --check auth.js`, `node --check entregas-respuesta.js`,
  `node --check portal-externo.js` y `node --check server.js`: aprobados.
- `npm run specs:check` y `git diff --check`: aprobados. El índice conserva
  advertencias legacy existentes.

## Revisión manual

- Administrador con `RAD-20261209-0070`: conserva el acceso administrativo.
- Funcionario de Talento Humano, dependencia responsable del radicado:
  conserva el acceso permitido al contenido de entrega y al PIN.
- Funcionario de Planeación, dependencia no responsable:
  la interfaz muestra el contenido de respuesta como reservado y no permite
  acceder al PIN. La captura también muestra solicitudes exitosas al
  `/historial` general y al `/documentos` original; esas rutas forman parte del
  seguimiento e historial global general, excluidos expresamente de este lote.
- Ventanilla: conserva el acceso administrativo, igual que Administrador.

La implementación, las pruebas automatizadas y la revisión manual de seguridad
quedan completadas.
