# Índice de especificaciones

El estado usa únicamente `proposed`, `implementing` o `completed`. Cuando una
spec documenta una línea base existente, `baseline` aparece como clasificación
separada y no como estado.

| ID | Spec | Estado | Clasificación | Áreas |
| --- | --- | --- | --- | --- |
| FEAT-029 | [Fecha real de entrega](029-fecha-real-entrega.md) | completed | baseline | MySQL, API |
| FEAT-029-REPARACION | [Reparación segura del estado parcial](029-reparacion-estado-parcial.md) | completed | — | MySQL, CLI |
| FEAT-ENTREGA | [Registro de entrega](registro-entrega.md) | completed | baseline | MySQL, API, frontend |
| FEAT-CONSULTA | [Consulta de radicados](contrato-consulta-radicados.md) | completed | baseline | API, frontend |
| FEAT-ENTREGA-FINAL-EXTERNA | [Entrega final de radicados externos](032-entrega-final-externos.md) | completed | — | API, frontend |
| FEAT-FORMULARIO-INTELIGENTE-ENTREGA | [Formulario inteligente de envío y entrega](033-formulario-inteligente-entrega.md) | completed | — | API, frontend |
| BUG-CONSULTA-COLLATIONS-ESTADO | [Compatibilidad de colaciones en consulta](034-consulta-colaciones-estado.md) | completed | — | MySQL, API |
| 036 | [Optimización de alertas en bandeja](036-optimizacion-alertas-bandeja.md) | completed | — | MySQL, API |
| 037 | [Entrega final de radicados internos](037-entrega-final-internos.md) | completed | — | API, frontend |
| 043 | [Cierre de trámites informativos al abrir el documento](043-tramites-informativos-enterado.md) | completed | — | API, frontend |
| 073 | [Política de contraseñas sin espacios](073-politica-contrasenas-sin-espacios.md) | completed | — | API, frontend |
| 079 | [Lectura de documentos para el origen interno](079-lectura-documentos-origen-interno.md) | completed | — | API, frontend |
| 080 | [Notificación de respuesta interna por radicado](080-notificacion-respuesta-por-radicado.md) | completed | — | API, frontend |
| 090 | [Sincronización de entrega interna en bandejas](090-sincronizacion-entrega-interna.md) | completed | — | API, frontend |
| ARC-TRD-GESTION-DOCUMENTAL | [Propuesta arquitectónica futura: integración TRD y gestión documental](propuesta-arquitectonica-trd-gestion-documental.md) | proposed | — | Arquitectura, backend, frontend |
| FEAT-092 | [Portal externo para ciudadano o entidad externa](092-portal-externo-ciudadano.md) | completed | — | MySQL, API, frontend |
| OPS-094 | [Verificación aislada de los esquemas del portal externo](094-migraciones-portal-aislado.md) | completed | — | MySQL, CLI |
| FEAT-RADICADO-RESPUESTA-EXTERNA | [Radicado independiente para respuestas externas](095-radicado-respuesta-externos.md) | completed | — | API, MySQL, frontend |
| FEAT-DASHBOARD-INDICADORES | [Dashboard global de indicadores para Administrador](096-dashboard-indicadores-administrador.md) | completed | — | API, frontend |
| SEC-097 | [Remediación de seguridad del backend, lote 1](097-remediacion-seguridad-lote-1.md) | completed | — | API, seguridad, pruebas |
| SEC-098 | [Remediación de seguridad del backend, lote 3](098-remediacion-seguridad-lote-3.md) | completed | — | API, seguridad, pruebas |
| SEC-099 | [Remediación de seguridad del backend, lote 4](099-remediacion-seguridad-lote-4.md) | completed | — | API, seguridad, pruebas |
| SEC-100 | [Remediación de seguridad del backend, lote 5](100-remediacion-seguridad-lote-5.md) | completed | — | API, seguridad, pruebas |
| SEC-101 | [Remediación de seguridad del backend, lote 6](101-remediacion-seguridad-lote-6.md) | completed | — | API, seguridad, pruebas |
| SEC-103 | [Remediación de seguridad del backend, lote 8](103-remediacion-seguridad-lote-8.md) | completed | — | API, seguridad, pruebas |
| SEC-105 | [Remediación de seguridad del portal, costo uniforme del PIN](105-remediacion-seguridad-tiempo-pin.md) | completed | — | API, seguridad, pruebas |
| SEC-106 | [Remediación de seguridad del backend, lote 9](106-remediacion-seguridad-lote-9.md) | completed | — | API, seguridad, frontend, pruebas |
| SEC-107 | [Remediación de seguridad multipart e idempotencia, lote 10](107-remediacion-seguridad-lote-10.md) | completed | — | API, seguridad, pruebas |
| SEC-108 | [Remediación de seguridad del portal, ciclo de vida y exposición pública, lote 11](108-remediacion-seguridad-lote-11.md) | completed | — | API, seguridad, frontend, pruebas |
| SEC-109 | [Remediación de seguridad de idempotencia, dependencias, migraciones y términos, lote 12](109-remediacion-seguridad-lote-12.md) | completed | — | API, seguridad, migraciones, pruebas |
| SEC-110 | [Autorización por dependencia activa](110-autorizacion-dependencia-activa.md) | completed | — | API, seguridad, pruebas |
| SEC-111 | [Revalidación transaccional de operaciones sensibles](111-revalidacion-transaccional-operaciones-sensibles.md) | completed | — | API, seguridad, pruebas |
| SEC-112 | [Remediación de auditoría, consulta agrupada, cola de conexiones y caché de PDF, lote 13](112-remediacion-seguridad-lote-13.md) | completed | — | API, seguridad, frontend, pruebas |
| FIX-113 | [Indicadores de la bandeja agrupada por radicado](113-indicadores-por-radicado.md) | completed | — | API, pruebas |
| FEAT-114 | [Tarjetas «Por vencer» y «Vencidos» y filtros de la bandeja](114-tarjetas-y-filtros-bandeja.md) | completed | — | API, frontend, pruebas |
| SEC-115 | [Remediación de los hallazgos bajos de auditoría, lote 14](115-remediacion-seguridad-lote-14.md) | completed | — | API, seguridad, frontend, pruebas |
| FEAT-116 | [PDF obligatorio al responder un radicado](116-pdf-obligatorio-en-respuesta.md) | completed | — | API, frontend, pruebas |
| FEAT-117 | [Respuesta excepcional del Administrador con motivo](117-respuesta-excepcional-administrador.md) | completed | — | API, permisos, frontend, pruebas |
| FEAT-118 | [Filtros de dependencia y tipo en los indicadores del dashboard](118-filtros-indicadores-dashboard.md) | completed | — | API, frontend, pruebas |
| FIX-119 | [Deadlock al radicar en simultáneo con la misma cuenta](119-deadlock-radicacion-simultanea.md) | completed | — | API, concurrencia, pruebas |
| SEC-120 | [El Funcionario no recibe el PIN del portal y cada consulta queda registrada](120-pin-portal-solo-ventanilla.md) | completed | — | API, permisos, auditoría, frontend, pruebas |

Las specs heredadas sin front matter uniforme se conservan en su formato actual;
su normalización de metadatos es una tarea documental separada y no cambia el
contrato que describen.
