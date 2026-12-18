---
id: FEAT-RADICADO-RESPUESTA-EXTERNA
title: Radicado independiente para respuestas externas
status: completed
risk: high
repositories:
  - backend
  - ventanilla
---

# Objetivo

Asignar a cada respuesta institucional nueva de un radicado externo un número
de radicado propio, distinto del número del comprobante inicial. El radicado
inicial continúa siendo el trámite padre y conserva sus estados, términos,
portal, entregas y trazabilidad.

# Alcance

- Aplica a respuestas nuevas de radicados individuales y globales externos.
- El formato es `RAD-YYYYMMDD-XXXX`.
- `YYYYMMDD` corresponde a la fecha efectiva de creación de la respuesta en
  `America/Bogota`.
- `XXXX` usa el consecutivo anual transaccional existente y se reserva con
  bloqueo de la secuencia.
- El número se persiste en `respuestas_radicado.numero_radicado_respuesta`.
- El número se devuelve en la respuesta HTTP y se muestra en la consulta de la
  respuesta junto a sus documentos adjuntos.
- La interfaz identifica por separado el trámite principal y el radicado de
  respuesta y lo muestra en la confirmación después de guardar.
- El comprobante interno conserva el número del trámite principal y agrega el
  número de respuesta como metadato; los PDF adjuntos no se alteran.
- Las respuestas internas conservan el comportamiento actual y no reciben
  este número.
- Los radicados y respuestas históricos no se modifican ni se rellenan
  automáticamente.

# Exclusiones

- No se crea una segunda fila en `radicados`.
- No se cambia el número del trámite padre.
- No se reescribe ni se modifica el contenido de los PDF adjuntados por el
  funcionario.
- No se cambia el número mostrado en el portal ciudadano ni en los acuses.
- No se cambia la URL de las rutas existentes.

# Contrato

La respuesta de `POST /api/radicados/:numero_radicado/respuesta` incluye:

```json
{
  "success": true,
  "estado": "Respondido",
  "fecha_respuesta": "2026-12-10T15:00:00.000Z",
  "numero_radicado_respuesta": "RAD-20261210-0002"
}
```

La consulta de `GET /api/radicados/:numero_radicado/respuesta` incluye el mismo
campo dentro de `respuesta`. Para respuestas históricas o internas puede ser
`null`.

# Datos, concurrencia y seguridad

- La migración agrega una columna nullable con índice único para no reescribir
  respuestas anteriores.
- La reserva ocurre dentro de la transacción que inserta la respuesta.
- Se revisan `radicados`, `radicado_terminos` y los números de respuesta para
  evitar colisiones.
- Un error durante la respuesta revierte la reserva y la inserción; los PDF
  temporales se limpian con el flujo existente.
- La autorización y la regla de radicado externo se validan en backend.

# Criterios de aceptación

- Dos respuestas externas concurrentes reciben números diferentes.
- El número de respuesta no coincide con el número del comprobante inicial.
- La fecha del número corresponde a la fecha efectiva en Bogotá.
- El consecutivo usa cuatro posiciones como mínimo y conserva unicidad.
- Una respuesta interna no recibe número de respuesta.
- Las respuestas históricas permanecen con el campo `NULL`.
- La consulta muestra el número de respuesta y mantiene disponibles sus PDF.
- La consulta diferencia visualmente el trámite principal del radicado de
  respuesta y confirma el número asignado después del guardado.
- El comprobante interno muestra ambos números sin sustituir el principal; el
  portal ciudadano continúa usando únicamente el número principal.
- El contenido, nombre, ruta y autorización de los PDF no cambian.
- Un fallo no deja respuesta parcial ni archivos huérfanos.

# Verificación

- Backend: pruebas unitarias del generador y pruebas HTTP/MySQL pertinentes.
- Frontend: prueba React de visualización del número y documentos.
- Build frontend y `node --check server.js`.
- Revisión manual de una respuesta externa, una interna y una respuesta
  histórica.

## Evidencia de cierre — 2026-12-17

- Las pruebas unitarias de numeración aprobaron formato Bogotá, consecutivo de
  cuatro dígitos y salto seguro de colisiones.
- `npm run test:mysql` aprobó 59 pruebas en bases temporales, incluyendo
  migración 036, respuestas externas, concurrencia, rollback y preservación de
  respuestas históricas.
- React aprobó 443 pruebas; `Comprobante.test.jsx`, `ConsultaRadicados.test.jsx`
  y `Radicacion.test.jsx` confirmaron la presentación separada del trámite y
  del número de respuesta, sin alterar PDF, portal ni payloads.
- Build, `node --check server.js`, loopback, pruebas visuales y `git diff
  --check` fueron aprobados.
- La revisión funcional confirmó una respuesta externa, una interna y un
  registro histórico sin número nuevo; el contenido y los adjuntos se
  conservaron.

