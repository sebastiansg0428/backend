const ExcelJS = require('exceljs');
const { agregarDias, obtenerFechaLocal } = require('./semaforo');
const { EVENTOS_RADICADO } = require('./audit-log');

const MAX_RADICADOS_EXPORTACION = 100000;
const MAX_EVENTOS_EXPORTACION = 300000;
const ESTADOS_PENDIENTES = ['recibido', 'en trámite', 'pendiente'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
    'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
// Con la misma clave que muestra la hoja Auditoría, para poder buscarlos allí.
const EJEMPLOS_EVENTOS = [
    'radicado_creado: se recibió y registró el radicado.',
    'radicado_asignado: se envió a una dependencia.',
    'documentos_radicado_adjuntados: se adjuntaron sus documentos PDF.',
    'traslado_solicitado: la dependencia pidió enviarlo a otra.',
    'respuesta_enviada: la dependencia registró la respuesta.'
];

const CONDICION_ACTIVO = `COALESCE(r.requiere_respuesta, 1) <> 0
    AND LOWER(TRIM(COALESCE(r.estado, ''))) NOT IN ('respondido', 'entregado', 'enterado')`;

function textoOpcional(query, nombre, maximo = 150) {
    const valor = query[nombre];
    if (valor === undefined || valor === '') return null;
    if (typeof valor !== 'string' || !valor.trim() || valor.trim().length > maximo) {
        throw new TypeError(`${nombre} no es valido.`);
    }
    return valor.trim();
}

function enteroOpcional(query, nombre) {
    const valor = query[nombre];
    if (valor === undefined || valor === '') return null;
    if (typeof valor !== 'string' || !/^[1-9]\d*$/.test(valor)) {
        throw new TypeError(`${nombre} debe ser un entero positivo.`);
    }
    const numero = Number(valor);
    if (!Number.isSafeInteger(numero)) throw new TypeError(`${nombre} debe ser un entero positivo.`);
    return numero;
}

function opcionesExportacion(query, ahora = new Date()) {
    const desde = query.desde;
    const hasta = query.hasta;
    if (typeof desde !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(desde) ||
        typeof hasta !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(hasta) ||
        desde > hasta) {
        throw new TypeError('El periodo de exportacion no es valido.');
    }

    const desdeValido = obtenerFechaLocal(desde, 'desde');
    const hastaValido = obtenerFechaLocal(hasta, 'hasta');
    if (desdeValido > hastaValido) {
        throw new TypeError('El periodo de exportacion no es valido.');
    }
    const hoy = obtenerFechaLocal(ahora, 'fecha actual');
    return {
        desde: desdeValido,
        hasta: hastaValido,
        estado: textoOpcional(query, 'estado', 30),
        dependenciaId: enteroOpcional(query, 'dependencia_id'),
        tipoComunicacion: textoOpcional(query, 'tipo_comunicacion', 50),
        actorId: enteroOpcional(query, 'actor_id'),
        evento: textoOpcional(query, 'evento', 80),
        hoy,
        limiteHabiles: agregarDias(hoy, 3, 'habiles'),
        limiteCalendario: agregarDias(hoy, 3, 'calendario')
    };
}

function construirFiltroExportacion(opciones) {
    const condiciones = [
        `r.fecha_hora_recepcion >= CONCAT(?, ' 00:00:00')
         AND r.fecha_hora_recepcion < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)`
    ];
    const valores = [opciones.desde, opciones.hasta];

    if (opciones.estado) {
        if (opciones.estado === 'pendientes') {
            condiciones.push(`LOWER(TRIM(COALESCE(r.estado, ''))) IN (?, ?, ?)`);
            valores.push(...ESTADOS_PENDIENTES);
        } else {
            condiciones.push(`LOWER(TRIM(COALESCE(r.estado, ''))) = LOWER(TRIM(?))`);
            valores.push(opciones.estado);
        }
    }
    if (opciones.tipoComunicacion) {
        condiciones.push(`LOWER(TRIM(COALESCE(r.tipo_comunicacion, ''))) = LOWER(TRIM(?))`);
        valores.push(opciones.tipoComunicacion);
    }
    if (opciones.dependenciaId !== null) {
        condiciones.push(`(
            r.dependencia_destino_id = ?
            OR EXISTS (
                SELECT 1 FROM radicado_dependencias rd_filtro
                WHERE rd_filtro.numero_radicado = r.numero_radicado
                  AND rd_filtro.dependencia_id = ?
            )
        )`);
        valores.push(opciones.dependenciaId, opciones.dependenciaId);
    }
    if (opciones.actorId !== null) {
        condiciones.push(`EXISTS (
            SELECT 1 FROM historial_radicado h_actor
            WHERE h_actor.numero_radicado = r.numero_radicado
              AND h_actor.actor_id = ?
        )`);
        valores.push(opciones.actorId);
    }
    if (opciones.evento) {
        condiciones.push(`EXISTS (
            SELECT 1 FROM historial_radicado h_evento
            WHERE h_evento.numero_radicado = r.numero_radicado
              AND COALESCE(NULLIF(TRIM(h_evento.event_type), ''), h_evento.campo_modificado) = ?
        )`);
        valores.push(opciones.evento);
    }

    return {
        sql: condiciones.join('\n AND '),
        valores
    };
}

function etiquetaEstadoExportacion(estado) {
    return estado === 'pendientes'
        ? 'Pendientes (Recibido, En trámite y Pendiente)'
        : estado || 'Ninguno';
}

function valorExcel(valor) {
    if (valor === null || valor === undefined) return '';
    if (typeof valor !== 'string') return valor;
    return /^[=+\-@]/.test(valor) ? `'${valor}` : valor;
}

function formatearFecha(valor) {
    if (valor === null || valor === undefined || valor === '') return '';
    const texto = String(valor).trim();
    const coincidencia = /^(\d{4})-(\d{2})-(\d{2})/.exec(texto);
    if (!coincidencia) return texto;
    return `${coincidencia[3]}-${coincidencia[2]}-${coincidencia[1]}${texto.length > 10
        ? ` ${texto.slice(11, 19)}`
        : ''}`;
}

function formatearFechaHoraLocal(valor) {
    if (valor === null || valor === undefined || valor === '') return '';
    const texto = String(valor).trim();
    const coincidencia = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?/.exec(texto);
    if (!coincidencia) return texto;
    const [, ano, mes, dia, hora, minuto, segundo] = coincidencia;
    return `${dia}-${mes}-${ano}${hora ? ` ${hora}:${minuto}:${segundo}` : ''}`;
}

function formatearFechaHoraBogota(valor) {
    if (valor === null || valor === undefined || valor === '') return '';
    const texto = String(valor).trim();
    const fecha = valor instanceof Date
        ? valor
        : new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(texto)
            ? texto
            : `${texto.replace(' ', 'T')}Z`);
    if (Number.isNaN(fecha.getTime())) return texto;
    const partes = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(fecha).reduce((resultado, parte) => {
        resultado[parte.type] = parte.value;
        return resultado;
    }, {});
    return `${partes.day}-${partes.month}-${partes.year} ${partes.hour}:${partes.minute}:${partes.second}`;
}

// Cambia el mes de DD-MM-AAAA por su nombre: 15-diciembre-2026.
function conNombreDeMes(fecha) {
    return fecha.replace(/^(\d{2})-(\d{2})-(\d{4})/,
        (_, dia, mes, ano) => `${dia}-${MESES[Number(mes) - 1]}-${ano}`);
}

// Fecha real de Excel, para que el filtro de la hoja ordene bien. Se ve 30-dic-2026.
function fechaExcel(valor) {
    const coincidencia = /^\d{4}-\d{2}-\d{2}/.exec(String(valor ?? '').trim());
    return coincidencia ? new Date(`${coincidencia[0]}T00:00:00Z`) : '';
}

function formatoFechaCorta(hoja, columna) {
    hoja.getColumn(columna).eachCell((celda, fila) => {
        if (fila <= 2) return;
        // Sin código de idioma: con los de español, Excel escribe «dic.» con punto.
        celda.numFmt = 'dd-mmm-yyyy';
        celda.alignment = { horizontal: 'left' };
    });
}

function describirFiltros(opciones) {
    const filtros = [];
    if (opciones.estado) filtros.push(`Estado: ${etiquetaEstadoExportacion(opciones.estado)}`);
    if (opciones.dependenciaId) {
        filtros.push(`Dependencia: ${opciones.dependenciaNombre || `ID ${opciones.dependenciaId}`} ` +
            '(incluye los enviados a todas las dependencias)');
    }
    if (opciones.tipoComunicacion) {
        filtros.push(`Comunicación: ${opciones.tipoComunicacion}`);
    }
    if (opciones.actorId) filtros.push(`Actor ID: ${opciones.actorId}`);
    if (opciones.evento) filtros.push(`Evento: ${opciones.evento}`);
    return filtros.join(' | ') || 'Ninguno';
}

function distribucionTexto(radicados, campo) {
    const conteo = new Map();
    for (const radicado of radicados) {
        const valor = radicado[campo] || 'Sin especificar';
        conteo.set(valor, (conteo.get(valor) || 0) + 1);
    }
    return [...conteo.entries()]
        .sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])))
        .map(([valor, cantidad]) => `${valor}: ${cantidad}`)
        .join(' | ') || 'Sin datos';
}

function crearInformeEjecutivo(libro, { opciones, indicadores, radicados, auditoria, alertas, generadoEn }) {
    const hoja = libro.addWorksheet('Informe ejecutivo', 0);
    hoja.getColumn(1).width = 28;
    hoja.getColumn(2).width = 105;
    hoja.getColumn(3).width = 4;
    hoja.getColumn(4).width = 4;
    hoja.mergeCells('A1:D1');
    hoja.getCell('A1').value = 'Informe ejecutivo de gestión';
    hoja.getCell('A1').font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 16 };
    hoja.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
    hoja.getCell('A1').alignment = { vertical: 'middle' };
    hoja.getRow(1).height = 28;

    const agregarSeccion = (titulo, contenido, altura = 34) => {
        const fila = hoja.addRow([titulo, valorExcel(contenido)]);
        fila.getCell(1).font = { bold: true, color: { argb: 'FF334155' } };
        fila.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
        fila.getCell(1).alignment = { vertical: 'top' };
        fila.getCell(2).alignment = { wrapText: true, vertical: 'top' };
        fila.height = altura;
    };

    agregarSeccion(
        'Periodo analizado',
        `${conNombreDeMes(formatearFecha(opciones.desde))} hasta ` +
        `${conNombreDeMes(formatearFecha(opciones.hasta))} (hora de Bogotá).`
    );
    agregarSeccion('Generado en', conNombreDeMes(formatearFechaHoraBogota(generadoEn)));
    agregarSeccion('Filtros aplicados', describirFiltros(opciones));
    hoja.addRow([]);
    agregarSeccion(
        'Resumen general',
        `Se analizaron ${indicadores.total || 0} radicados. Hay ${indicadores.pendientes || 0} pendientes, ` +
        `${indicadores.respondidos || 0} respondidos y ${indicadores.entregados || 0} entregados.`
    );
    agregarSeccion('Distribución por estado', distribucionTexto(radicados, 'estado'));
    agregarSeccion('Distribución por dependencia', distribucionTexto(radicados, 'dependencia_destino'));
    agregarSeccion('Distribución por comunicación', distribucionTexto(radicados, 'tipo_comunicacion'));
    agregarSeccion(
        'Auditoría',
        `Se exportaron ${auditoria.length} eventos de auditoría. Un evento representa una acción ` +
        'registrada sobre un radicado; un radicado puede tener varios eventos.\n' +
        `Ejemplos:\n${EJEMPLOS_EVENTOS.map(ejemplo => `• ${ejemplo}`).join('\n')}`,
        // Dos líneas de texto, el título y una línea por ejemplo.
        (3 + EJEMPLOS_EVENTOS.length) * 15.5
    );
    const vencidos = alertas.filter(({ tipo_alerta }) => tipo_alerta === 'Vencido').length;
    const porVencer = alertas.filter(({ tipo_alerta }) => tipo_alerta === 'Por vencer').length;
    agregarSeccion(
        'Alertas',
        `Se identificaron ${vencidos} radicados vencidos y ${porVencer} próximos a vencer.`
    );
    const recomendaciones = [];
    if (vencidos) recomendaciones.push('Priorizar la gestión de los radicados vencidos.');
    if (porVencer) recomendaciones.push('Dar seguimiento a los radicados próximos a vencer.');
    if (indicadores.pendientes) recomendaciones.push('Revisar la carga de radicados pendientes.');
    if (!recomendaciones.length) recomendaciones.push('No se identifican alertas operativas en este informe.');
    agregarSeccion('Recomendaciones', recomendaciones.join(' '));
    hoja.views = [{ state: 'frozen', ySplit: 1 }];
}

function estilizarHoja(hoja, titulo, columnas) {
    hoja.addRow([titulo]);
    hoja.mergeCells(1, 1, 1, columnas.length);
    const tituloCelda = hoja.getCell(1, 1);
    tituloCelda.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 14 };
    tituloCelda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
    tituloCelda.alignment = { vertical: 'middle' };
    hoja.getRow(1).height = 24;

    hoja.addRow(columnas);
    const encabezado = hoja.getRow(2);
    encabezado.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    encabezado.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF334155' } };
    encabezado.alignment = { vertical: 'middle', wrapText: true };
    encabezado.height = 30;
    hoja.views = [{ state: 'frozen', ySplit: 2 }];
    hoja.autoFilter = {
        from: { row: 2, column: 1 },
        to: { row: 2, column: columnas.length }
    };
}

function agregarFilas(hoja, filas) {
    for (const fila of filas) hoja.addRow(fila.map(valorExcel));
}

function ajustarAnchos(hoja, anchos) {
    anchos.forEach((ancho, indice) => {
        hoja.getColumn(indice + 1).width = ancho;
    });
}

function crearLibroExcel({ opciones, indicadores, radicados, auditoria, alertas }) {
    const libro = new ExcelJS.Workbook();
    const generadoEn = new Date();
    libro.creator = 'Sistema de Gestión de Ventanilla';
    libro.created = new Date();
    libro.modified = new Date();
    libro.properties.date1904 = false;

    crearInformeEjecutivo(libro, {
        opciones,
        indicadores,
        radicados,
        auditoria,
        alertas,
        generadoEn
    });

    const resumen = libro.addWorksheet('Resumen');
    estilizarHoja(resumen, 'Informe de gestión de radicados', ['Indicador', 'Valor']);
    agregarFilas(resumen, [
        ['Periodo desde', conNombreDeMes(formatearFecha(opciones.desde))],
        ['Periodo hasta', conNombreDeMes(formatearFecha(opciones.hasta))],
        ['Generado en', conNombreDeMes(formatearFechaHoraBogota(generadoEn))],
        ['Filtros aplicados', describirFiltros(opciones)],
        [],
        ['Radicados recibidos', indicadores.total],
        ['Pendientes', indicadores.pendientes],
        ['Respondidos', indicadores.respondidos],
        ['Entregados', indicadores.entregados],
        ['Por vencer', indicadores.por_vencer],
        ['Vencidos', indicadores.vencidos],
        ['Traslados pendientes', indicadores.traslados_pendientes],
        ['Respuestas externas', indicadores.respuestas_externas],
        [],
        ['Filas de radicados exportadas', radicados.length],
        ['Eventos de auditoría exportados', auditoria.length]
    ]);
    ajustarAnchos(resumen, [36, 95]);
    // Excel lleva los números al borde derecho: en una columna tan ancha no se veían.
    resumen.getColumn(2).eachCell((celda, fila) => {
        if (fila > 2) celda.alignment = { horizontal: 'left' };
    });

    const hojaRadicados = libro.addWorksheet('Radicados');
    const columnasRadicados = [
        'Número de radicado', 'Fecha de recepción', 'Tipo de comunicación',
        'Tipo de trámite', 'Estado', 'Dependencia destino', 'Término aplicado',
        'Días aplicados', 'Tipo de días', 'Fecha límite', 'Fecha de respuesta',
        'Traslado pendiente'
    ];
    estilizarHoja(hojaRadicados, 'Radicados del periodo', columnasRadicados);
    agregarFilas(hojaRadicados, radicados.map(radicado => [
        radicado.numero_radicado,
        formatearFechaHoraLocal(radicado.fecha_recepcion),
        radicado.tipo_comunicacion,
        radicado.tipo_tramite,
        radicado.estado,
        radicado.dependencia_destino,
        radicado.fundamento_legal,
        radicado.dias_aplicados,
        radicado.tipo_dias,
        fechaExcel(radicado.fecha_limite),
        formatearFechaHoraLocal(radicado.fecha_respuesta),
        Number(radicado.traslado_pendiente) ? 'Sí' : 'No'
    ]));
    ajustarAnchos(hojaRadicados, [22, 22, 20, 28, 18, 30, 55, 14, 16, 16, 22, 18]);
    formatoFechaCorta(hojaRadicados, 10);

    const hojaAuditoria = libro.addWorksheet('Auditoría');
    const columnasAuditoria = [
        'Número de radicado', 'Evento', 'Campo modificado', 'Valor anterior',
        'Valor nuevo', 'Usuario', 'Rol', 'Dependencia', 'Motivo', 'Fecha y hora (Bogotá)'
    ];
    estilizarHoja(hojaAuditoria, 'Trazabilidad de auditoría', columnasAuditoria);
    agregarFilas(hojaAuditoria, auditoria.map(evento => [
        evento.numero_radicado,
        evento.evento,
        evento.campo_modificado,
        evento.valor_anterior,
        evento.valor_nuevo,
        evento.actor_name || evento.usuario,
        evento.actor_role,
        evento.dependencia_nombre,
        evento.motivo,
        formatearFechaHoraBogota(evento.fecha_evento)
    ]));
    ajustarAnchos(hojaAuditoria, [22, 32, 24, 32, 32, 28, 18, 30, 45, 24]);

    const hojaAlertas = libro.addWorksheet('Alertas');
    const columnasAlertas = [
        'Número de radicado', 'Tipo de alerta', 'Estado', 'Fecha límite',
        'Fecha de recepción', 'Dependencia destino', 'Días aplicados'
    ];
    estilizarHoja(hojaAlertas, 'Alertas de atención', columnasAlertas);
    agregarFilas(hojaAlertas, alertas.map(alerta => [
        alerta.numero_radicado,
        alerta.tipo_alerta,
        alerta.estado,
        fechaExcel(alerta.fecha_limite),
        formatearFechaHoraLocal(alerta.fecha_recepcion),
        alerta.dependencia_destino,
        alerta.dias_aplicados
    ]));
    ajustarAnchos(hojaAlertas, [22, 22, 18, 16, 22, 30, 14]);
    formatoFechaCorta(hojaAlertas, 4);

    return libro;
}

function obtenerTipoAlerta(radicado, opciones) {
    if (!radicado.fecha_limite || Number(radicado.requiere_respuesta) === 0 ||
        ['respondido', 'entregado', 'enterado'].includes(String(radicado.estado).trim().toLowerCase())) {
        return null;
    }
    if (radicado.fecha_limite < opciones.hoy) return 'Vencido';
    const limite = radicado.tipo_dias === 'habiles' ? opciones.limiteHabiles : opciones.limiteCalendario;
    if (radicado.fecha_limite <= limite) return 'Por vencer';
    return null;
}

async function exportarDashboard({ pool, query, ahora = new Date() }) {
    const opciones = opcionesExportacion(query, ahora);
    const filtro = construirFiltroExportacion(opciones);
    let connection;
    try {
        connection = await pool.getConnection();
        await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await connection.query('START TRANSACTION READ ONLY');

        if (opciones.dependenciaId !== null) {
            const [dependencias] = await connection.execute(
                'SELECT nombre FROM dependencias WHERE id = ?', [opciones.dependenciaId]);
            opciones.dependenciaNombre = dependencias[0]?.nombre;
        }

        const [indicadoresRows] = await connection.execute(
            `SELECT
                COUNT(*) AS total,
                COALESCE(SUM(LOWER(TRIM(COALESCE(r.estado, ''))) IN
                    ('recibido', 'en trámite', 'pendiente')), 0) AS pendientes,
                COALESCE(SUM(LOWER(TRIM(COALESCE(r.estado, ''))) = 'respondido'), 0) AS respondidos,
                COALESCE(SUM(LOWER(TRIM(COALESCE(r.estado, ''))) = 'entregado'), 0) AS entregados,
                COALESCE(SUM(${CONDICION_ACTIVO} AND rt.fecha_limite_actual < ?), 0) AS vencidos,
                COALESCE(SUM(${CONDICION_ACTIVO}
                    AND ((rt.tipo_dias_aplicado = 'habiles'
                        AND rt.fecha_limite_actual BETWEEN ? AND ?)
                     OR (rt.tipo_dias_aplicado = 'calendario'
                        AND rt.fecha_limite_actual BETWEEN ? AND ?))), 0) AS por_vencer,
                COALESCE(SUM(EXISTS (
                    SELECT 1 FROM solicitudes_traslado st
                    WHERE st.numero_radicado = r.numero_radicado AND st.estado = 'pendiente'
                )), 0) AS traslados_pendientes,
                COALESCE(SUM(LOWER(TRIM(COALESCE(r.tipo_comunicacion, ''))) = 'externa'
                    AND EXISTS (
                        SELECT 1 FROM respuestas_radicado rr
                        WHERE rr.numero_radicado = r.numero_radicado
                          AND rr.numero_radicado_respuesta IS NOT NULL
                    )), 0) AS respuestas_externas
             FROM radicados r
             LEFT JOIN radicado_terminos rt ON rt.numero_radicado = r.numero_radicado
             WHERE ${filtro.sql}`,
            [
                opciones.hoy,
                opciones.hoy,
                opciones.limiteHabiles,
                opciones.hoy,
                opciones.limiteCalendario,
                ...filtro.valores
            ]
        );

        const [radicados] = await connection.execute(
            `SELECT r.numero_radicado,
                    r.fecha_hora_recepcion AS fecha_recepcion,
                    r.tipo_comunicacion,
                    t.nombre AS tipo_tramite,
                    r.estado,
                    COALESCE(d.nombre, r.dependencia_destino, 'Sin dependencia') AS dependencia_destino,
                    rt.fundamento_legal_aplicado AS fundamento_legal,
                    rt.termino_dias_aplicado AS dias_aplicados,
                    rt.tipo_dias_aplicado AS tipo_dias,
                    rt.fecha_limite_actual AS fecha_limite,
                    rt.fecha_respuesta,
                    r.requiere_respuesta,
                    EXISTS (
                        SELECT 1 FROM solicitudes_traslado st
                        WHERE st.numero_radicado = r.numero_radicado AND st.estado = 'pendiente'
                    ) AS traslado_pendiente
             FROM radicados r
             LEFT JOIN dependencias d ON d.id = r.dependencia_destino_id
             LEFT JOIN radicado_terminos rt ON rt.numero_radicado = r.numero_radicado
             LEFT JOIN tipos_tramite t ON t.id = rt.tipo_tramite_id
             WHERE ${filtro.sql}
             ORDER BY COALESCE(r.fecha_hora_recepcion, r.fecha_creacion) DESC, r.numero_radicado DESC
             LIMIT ?`,
            [...filtro.valores, MAX_RADICADOS_EXPORTACION + 1]
        );
        if (radicados.length > MAX_RADICADOS_EXPORTACION) {
            const error = new Error('El periodo y los filtros seleccionados contienen demasiados radicados. Reduce el rango para exportar.');
            error.status = 413;
            throw error;
        }

        const [auditoria] = await connection.execute(
            `SELECT h.numero_radicado,
                    COALESCE(NULLIF(TRIM(h.event_type), ''), h.campo_modificado) AS evento,
                    h.campo_modificado, h.valor_anterior, h.valor_nuevo, h.usuario,
                    h.actor_name, h.actor_role, h.dependencia_nombre, h.motivo,
                    COALESCE(h.ocurrido_en_utc, h.creado_en) AS fecha_evento
             FROM historial_radicado h
             INNER JOIN radicados r ON r.numero_radicado = h.numero_radicado
             WHERE ${filtro.sql}
             ORDER BY COALESCE(h.ocurrido_en_utc, h.creado_en) ASC, h.id ASC
             LIMIT ?`,
            [...filtro.valores, MAX_EVENTOS_EXPORTACION + 1]
        );
        if (auditoria.length > MAX_EVENTOS_EXPORTACION) {
            const error = new Error('La auditoría resultante es demasiado extensa. Reduce el rango o agrega filtros.');
            error.status = 413;
            throw error;
        }

        const indicadores = Object.fromEntries(
            Object.entries(indicadoresRows[0] || {}).map(([clave, valor]) => [clave, Number(valor)])
        );
        const alertas = radicados
            .map(radicado => ({ ...radicado, tipo_alerta: obtenerTipoAlerta(radicado, opciones) }))
            .filter(radicado => radicado.tipo_alerta);
        await connection.commit();

        const libro = crearLibroExcel({ opciones, indicadores, radicados, auditoria, alertas });
        return libro.xlsx.writeBuffer();
    } catch (error) {
        if (connection) await connection.rollback().catch(() => {});
        throw error;
    } finally {
        if (connection) connection.release();
    }
}

module.exports = {
    MAX_RADICADOS_EXPORTACION,
    MAX_EVENTOS_EXPORTACION,
    enteroOpcional,
    opcionesExportacion,
    construirFiltroExportacion,
    formatearFecha,
    formatearFechaHoraBogota,
    crearLibroExcel,
    exportarDashboard,
    etiquetaEstadoExportacion,
    EVENTOS_EXPORTACION: [...EVENTOS_RADICADO]
};
