const { filtroDependencia } = require('./auth');
const { agregarDias, obtenerFechaLocal } = require('./semaforo');
const { revertirTrasError } = require('./transacciones');
const { presentarRadicadoEnFecha } = require('./presentacion-radicado');
const { esGlobalConRespuesta, resumirAsignaciones } = require('./globales');
const { paginaSegura, tamanoPagina } = require('./paginacion-segura');

const FROM = `FROM radicados AS r
    LEFT JOIN radicado_dependencias rd
      ON rd.numero_radicado = r.numero_radicado
     AND r.destino_todas_dependencias = 1
     AND (? IS NULL OR rd.dependencia_id = ?)
    LEFT JOIN dependencias d ON d.id = rd.dependencia_id
    LEFT JOIN radicado_terminos rt ON rt.numero_radicado = r.numero_radicado
    LEFT JOIN tipos_tramite t ON t.id = rt.tipo_tramite_id`;
const TERMINO = `rd.id AS radicado_dependencia_id,
    rd.estado AS seguimiento_estado, rd.fecha_respuesta AS seguimiento_fecha_respuesta,
    rd.fecha_enterado AS seguimiento_fecha_enterado,
    rt.fecha_recepcion AS termino_fecha_recepcion, rt.termino_dias_aplicado AS termino_dias,
    rt.tipo_dias_aplicado AS termino_tipo_dias, rt.fundamento_legal_aplicado AS termino_fundamento,
    rt.fecha_limite_inicial AS termino_fecha_limite_inicial,
    rt.fecha_limite_actual AS termino_fecha_limite_actual,
    rt.fecha_respuesta AS termino_fecha_respuesta,
    t.nombre AS termino_nombre_tramite, t.codigo AS termino_codigo_tramite`;
const SELECT = `r.*, ${TERMINO},
    (r.destino_todas_dependencias = 0 AND EXISTS (
        SELECT 1 FROM solicitudes_traslado st
        WHERE st.numero_radicado = r.numero_radicado AND st.estado = 'pendiente'
    )) AS traslado_pendiente,
    rd.dependencia_id AS seguimiento_dependencia_id,
    d.nombre AS seguimiento_dependencia_nombre,
    EXISTS (SELECT 1 FROM respuestas_radicado rr
        WHERE rr.numero_radicado = r.numero_radicado) AS respuesta_disponible,
    (SELECT rr.numero_radicado_respuesta
        FROM respuestas_radicado rr
        WHERE rr.numero_radicado = r.numero_radicado
          AND ((r.destino_todas_dependencias = 1 AND rr.radicado_dependencia_id = rd.id)
            OR (r.destino_todas_dependencias = 0 AND rr.radicado_dependencia_id IS NULL))
        ORDER BY rr.id DESC LIMIT 1) AS numero_radicado_respuesta`;
const ORDEN = `ORDER BY COALESCE(r.fecha_hora_recepcion, r.fecha_creacion) DESC,
    r.numero_radicado DESC, COALESCE(rd.id, 0) DESC`;
const FECHA = 'COALESCE(r.fecha_hora_recepcion, r.fecha_creacion)';
const FECHA_DASHBOARD = 'r.fecha_hora_recepcion';
const CLASE = `CASE
    WHEN LOWER(COALESCE(NULLIF(r.tipo_comunicacion, ''), r.tipo_documento, '')) LIKE '%interna%' THEN 'interna'
    WHEN LOWER(COALESCE(NULLIF(r.tipo_comunicacion, ''), r.tipo_documento, '')) LIKE '%externa%' THEN 'externa'
    ELSE 'sin-tipo' END`;
const ESTADO_NORMALIZADO = `LOWER(TRIM(COALESCE(
    NULLIF(CONVERT(rd.estado USING utf8mb4) COLLATE utf8mb4_unicode_ci, ''),
    CONVERT(r.estado USING utf8mb4) COLLATE utf8mb4_unicode_ci,
    ''
))) COLLATE utf8mb4_unicode_ci`;
const ESTADO_ASIGNACION = `LOWER(TRIM(COALESCE(
    NULLIF(CONVERT(rd.estado USING utf8mb4) COLLATE utf8mb4_unicode_ci, ''),
    ''
))) COLLATE utf8mb4_unicode_ci`;
const ESTADO_RADICADO = `LOWER(TRIM(COALESCE(r.estado, '')))`;
const EXCLUIR_GLOBAL_ENTERADO_NO_RESPONSABLE = `NOT (
    r.destino_todas_dependencias = 1
    AND COALESCE(r.requiere_respuesta, 1) <> 0
    AND LOWER(COALESCE(NULLIF(r.tipo_comunicacion, ''), r.tipo_documento, '')) LIKE '%externa%'
    AND rd.dependencia_id <> r.dependencia_responsable_id
    AND ${ESTADO_ASIGNACION} = 'enterado'
)`;
const INDICADORES_DASHBOARD = [
    'total',
    'pendientes',
    'respondidos',
    'entregados',
    'por_vencer',
    'vencidos',
    'traslados_pendientes',
    'respuestas_externas'
];
const INDICADORES_SEMAFORO = new Set(['por_vencer', 'vencidos']);
const TAMANO_LOTE_CANDIDATOS = 250;
const MAX_CANDIDATOS_CONSULTA = 10000;
const ALCANCES_DEPENDENCIA = ['todos', 'recibidos', 'enviados', 'asignados'];
const ROLES_BUSQUEDA_DEPENDENCIA = new Set(['administrador', 'ventanilla']);

class ConsultaExcesivaError extends Error {
    constructor() {
        super('La consulta es demasiado amplia. Aplica filtros mas especificos.');
        this.name = 'ConsultaExcesivaError';
        this.code = 'CONSULTA_EXCESIVA';
        this.statusCode = 422;
    }
}

function validarAlcanceDependencia(usuario, opciones) {
    if (ROLES_BUSQUEDA_DEPENDENCIA.has(usuario.rol)) return null;
    if (opciones.alcance_dependencia !== 'todos' ||
        opciones.dependencia_busqueda_id !== undefined) {
        return {
            statusCode: 403,
            message: 'Tu rol solo permite buscar por radicado, nombre y documento.'
        };
    }
    return null;
}

function esAsignacionGlobalEnteradaNoResponsable(row) {
    return Boolean(row.destino_todas_dependencias && row.radicado_dependencia_id) &&
        esGlobalConRespuesta(row) &&
        Number(row.seguimiento_dependencia_id ?? row.dependencia_id) !== Number(row.dependencia_responsable_id) &&
        String(row.seguimiento_estado || '').trim().toLowerCase() === 'enterado';
}

function opcionesConsulta(query) {
    const limite = tamanoPagina(query.limite);
    const pagina = paginaSegura(query.pagina, { tamano: limite });
    const booleano = campo => {
        if (query[campo] === undefined) return false;
        if (!['0', '1'].includes(query[campo])) throw new TypeError(`${campo} debe ser 0 o 1.`);
        return query[campo] === '1';
    };
    const busqueda = query.busqueda ?? '';
    if (typeof busqueda !== 'string' || busqueda.length > 150) {
        throw new TypeError('busqueda debe ser texto de hasta 150 caracteres.');
    }
    const clase = query.tipo_comunicacion ?? '';
    if (!['', 'interna', 'externa', 'sin-tipo'].includes(clase)) {
        throw new TypeError('tipo_comunicacion debe ser interna, externa o sin-tipo.');
    }
    const vista = query.vista ?? 'recibidos';
    if (!['recibidos', 'generados'].includes(vista)) {
        throw new TypeError('vista debe ser recibidos o generados.');
    }
    const presentacion = query.presentacion ?? 'detallada';
    if (!['detallada', 'agrupada'].includes(presentacion)) {
        throw new TypeError('presentacion debe ser detallada o agrupada.');
    }
    const alcanceDependencia = query.alcance_dependencia ?? 'todos';
    if (!ALCANCES_DEPENDENCIA.includes(alcanceDependencia)) {
        throw new TypeError('alcance_dependencia no es válido.');
    }
    const dependenciaBusqueda = query.dependencia_busqueda_id;
    if (dependenciaBusqueda !== undefined &&
        (typeof dependenciaBusqueda !== 'string' ||
            !/^[1-9]\d*$/.test(dependenciaBusqueda) ||
            !Number.isSafeInteger(Number(dependenciaBusqueda)))) {
        throw new TypeError('dependencia_busqueda_id debe ser un entero positivo.');
    }
    const resultado = { pagina, limite, busqueda: busqueda.trim(), clase,
        hoy: booleano('hoy'), criticos: booleano('criticos'), vista,
        ...(query.presentacion !== undefined ? { presentacion } : {}),
        alcance_dependencia: alcanceDependencia,
        ...(dependenciaBusqueda !== undefined
            ? { dependencia_busqueda_id: Number(dependenciaBusqueda) } : {}) };
    if (query.indicador !== undefined) {
        if (typeof query.indicador !== 'string' ||
            !INDICADORES_DASHBOARD.includes(query.indicador)) {
            throw new TypeError('indicador no es válido.');
        }
        resultado.indicador = query.indicador;
    }
    for (const campo of ['desde', 'hasta']) {
        if (query[campo] === undefined) continue;
        if (typeof query[campo] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(query[campo])) {
            throw new TypeError(`${campo} debe tener formato YYYY-MM-DD.`);
        }
        resultado[campo] = obtenerFechaLocal(query[campo], campo);
    }
    if (resultado.desde && resultado.hasta && resultado.desde > resultado.hasta) {
        throw new TypeError('desde no puede ser posterior a hasta.');
    }
    return resultado;
}

function agruparRadicados(rows) {
    const grupos = new Map();
    for (const row of rows) {
        if (!grupos.has(row.numero_radicado)) {
            const grupo = { ...row, global_agrupado: Boolean(row.destino_todas_dependencias), asignaciones: [] };
            delete grupo.radicado_dependencia_id;
            delete grupo.seguimiento_dependencia_id;
            delete grupo.seguimiento_dependencia_nombre;
            grupos.set(row.numero_radicado, grupo);
        }
        const grupo = grupos.get(row.numero_radicado);
        if (!grupo.numero_radicado_respuesta && row.numero_radicado_respuesta) {
            grupo.numero_radicado_respuesta = row.numero_radicado_respuesta;
        }
        if (row.radicado_dependencia_id) grupo.asignaciones.push({
            radicado_dependencia_id: row.radicado_dependencia_id,
            dependencia_id: row.seguimiento_dependencia_id,
            dependencia_nombre: row.seguimiento_dependencia_nombre,
            estado: row.seguimiento_estado || row.estado || 'Recibido',
            fecha_respuesta: row.seguimiento_fecha_respuesta,
            fecha_enterado: row.seguimiento_fecha_enterado
        });
    }
    return [...grupos.values()].map(grupo => ({
        ...grupo,
        resumen_global: grupo.global_agrupado ? resumirAsignaciones(grupo.asignaciones, grupo) : null
    }));
}

function presentarSemaforoAgrupado(row, presentar) {
    if (!esGlobalConRespuesta(row) || Number(row.respuesta_disponible) !== 1) {
        return presentar(row).semaforo;
    }

    const estadoGlobal = String(row.estado || '').trim().toLowerCase() === 'entregado'
        ? 'Entregado' : 'Respondido';
    return presentar({
        ...row,
        estado: estadoGlobal,
        seguimiento_estado: null
    }).semaforo;
}

function presentarAlertaEnFecha(row, fechaActual) {
    const esAsignacionGlobal = Boolean(row.destino_todas_dependencias && row.radicado_dependencia_id);
    if (!esAsignacionGlobal) return presentarRadicadoEnFecha(row, fechaActual);

    return presentarRadicadoEnFecha({
        ...row,
        // En alertas el plazo se consulta por dependencia; una respuesta de otra
        // asignacion no debe convertir esta asignacion pendiente en completada.
        estado: row.seguimiento_estado || row.estado,
        respuesta_disponible: 0
    }, fechaActual);
}

function presentarRadicadoAgrupado(row, fechaActual, presentar) {
    const presentado = presentarRadicadoEnFecha({
        ...row,
        // La primera fila de un grupo puede pertenecer a cualquier dependencia;
        // el estado global y sus asignaciones deben conservarse por separado.
        seguimiento_estado: null,
        seguimiento_fecha_respuesta: null,
        seguimiento_fecha_enterado: null
    }, fechaActual);
    return {
        ...row,
        fecha_recepcion: presentado.fecha_recepcion,
        termino_dias_aplicado: presentado.termino_dias_aplicado,
        tipo_dias_aplicado: presentado.tipo_dias_aplicado,
        fundamento_legal_aplicado: presentado.fundamento_legal_aplicado,
        fecha_limite_inicial: presentado.fecha_limite_inicial,
        fecha_limite_actual: presentado.fecha_limite_actual,
        tipo_tramite: presentado.tipo_tramite,
        tipo_tramite_codigo: presentado.tipo_tramite_codigo,
        tiempo_de_respuesta: presentado.tiempo_de_respuesta,
        semaforo: presentarSemaforoAgrupado(row, presentar)
    };
}

function construirFiltros(usuario, opciones, fecha, dependenciaId = null) {
    const permiso = filtroDependencia(usuario);
    const seguimiento = usuario.rol === 'funcionario' ? usuario.dependencia_id : null;
    const puedeBuscarDependencia = ROLES_BUSQUEDA_DEPENDENCIA.has(usuario.rol);
    let base = opciones.vista === 'generados' && usuario.rol === 'funcionario'
        ? `(LOWER(TRIM(COALESCE(r.tipo_comunicacion, ''))) = 'interna'
            AND r.dependencia_remitente_id = ?)`
        : permiso.sql;
    const valoresBase = opciones.vista === 'generados' && usuario.rol === 'funcionario'
        ? [seguimiento, seguimiento, usuario.dependencia_id]
        : [seguimiento, seguimiento, ...permiso.valores];
    if (dependenciaId !== null) {
        base += ` AND ((r.destino_todas_dependencias = 1 AND rd.dependencia_id = ?)
            OR (r.destino_todas_dependencias = 0 AND r.dependencia_destino_id = ?))`;
        valoresBase.push(dependenciaId, dependenciaId);
    }
    const condiciones = ['1 = 1'];
    const valoresFiltro = [];
    const camposDependencia = puedeBuscarDependencia ? {
        todos: ['r.dependencia_destino', 'r.dependencia_remitente', 'd.nombre'],
        recibidos: ['r.dependencia_destino', 'd.nombre'],
        enviados: ['r.dependencia_remitente'],
        asignados: ['d.nombre']
    }[opciones.alcance_dependencia || 'todos'] : [];
    const camposBusqueda = [
        'r.numero_radicado',
        'r.remitente_nombre',
        'r.remitente_documento',
        'r.remitente_nit',
        ...camposDependencia
    ];
    if (puedeBuscarDependencia && opciones.dependencia_busqueda_id) {
        const camposId = {
            todos: ['r.dependencia_destino_id', 'r.dependencia_remitente_id', 'rd.dependencia_id'],
            recibidos: ['r.dependencia_destino_id', 'rd.dependencia_id'],
            enviados: ['r.dependencia_remitente_id'],
            asignados: ['rd.dependencia_id']
        }[opciones.alcance_dependencia || 'todos'];
        condiciones.push(`(${camposId.map(campo => `${campo} = ?`).join(' OR ')})`);
        valoresFiltro.push(...Array(camposId.length).fill(opciones.dependencia_busqueda_id));
    } else if (opciones.busqueda) {
        // LOCATE interpreta % y _ como texto, no como comodines de SQL.
        condiciones.push(`(${camposBusqueda
            .map(campo => `LOCATE(? COLLATE utf8mb4_unicode_ci,
                CONVERT(COALESCE(${campo}, '') USING utf8mb4) COLLATE utf8mb4_unicode_ci) > 0`).join(' OR ')})`);
        valoresFiltro.push(...Array(camposBusqueda.length).fill(opciones.busqueda));
    }
    if (opciones.hoy) {
        condiciones.push(`DATE(${FECHA}) = ?`);
        valoresFiltro.push(fecha);
    }
    if (opciones.clase) {
        condiciones.push(`${CLASE} = ?`);
        valoresFiltro.push(opciones.clase);
    }
    if (opciones.desde) {
        condiciones.push(`${FECHA_DASHBOARD} >= CONCAT(?, ' 00:00:00')`);
        valoresFiltro.push(opciones.desde);
    }
    if (opciones.hasta) {
        condiciones.push(`${FECHA_DASHBOARD} < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)`);
        valoresFiltro.push(opciones.hasta);
    }
    const indicador = opciones.indicador || 'total';
    const filtrosIndicador = {
        pendientes: `(${ESTADO_RADICADO}) IN ('recibido', 'en trámite', 'pendiente')`,
        respondidos: `(${ESTADO_RADICADO}) = 'respondido'`,
        entregados: `(${ESTADO_RADICADO}) = 'entregado'`,
        traslados_pendientes: `EXISTS (
            SELECT 1 FROM solicitudes_traslado st
            WHERE st.numero_radicado = r.numero_radicado
              AND st.estado = 'pendiente'
        )`,
        respuestas_externas: `LOWER(TRIM(COALESCE(r.tipo_comunicacion, ''))) = 'externa'
            AND EXISTS (
                SELECT 1 FROM respuestas_radicado rr
                WHERE rr.numero_radicado = r.numero_radicado
                  AND rr.numero_radicado_respuesta IS NOT NULL
            )`
    };
    if (filtrosIndicador[indicador]) condiciones.push(filtrosIndicador[indicador]);
    return { base, valoresBase, filtro: condiciones.join(' AND '), valoresFiltro };
}

function cursorCandidatos(row) {
    return {
        fecha: row.fecha_ordenamiento,
        numero: row.numero_radicado,
        asignacion: Number(row.radicado_dependencia_id || 0)
    };
}

function filtroDesdeCursor(cursor) {
    if (!cursor) return { sql: '', valores: [] };
    return {
        sql: `AND (
            ${FECHA} < ?
            OR (${FECHA} = ? AND r.numero_radicado < ?)
            OR (${FECHA} = ? AND r.numero_radicado = ?
                AND COALESCE(rd.id, 0) < ?)
        )`,
        valores: [
            cursor.fecha, cursor.fecha, cursor.numero,
            cursor.fecha, cursor.numero, cursor.asignacion
        ]
    };
}

async function consultarPagina(pool, usuario, opciones, dependenciaId = null, soloAlertas = false) {
    const ahora = new Date();
    const presentar = row => presentarRadicadoEnFecha(row, ahora);
    const presentarAlerta = row => presentarAlertaEnFecha(row, ahora);
    const hoy = obtenerFechaLocal(ahora, 'fecha actual');
    const filtros = construirFiltros(usuario, opciones, hoy, dependenciaId);
    const { base, valoresBase, filtro, valoresFiltro } = filtros;
    let connection = await pool.getConnection();
    let enTransaccion = false;
    try {
        await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await connection.query('START TRANSACTION READ ONLY');
        enTransaccion = true;
        let resumen = { total: 0, hoy: 0, criticos: 0, por_vencer: 0, vencidos: 0 };
        // FIX-113: la bandeja agrupada cuenta radicados; la detallada y las alertas, asignaciones.
        const agrupada = !soloAlertas && opciones.presentacion === 'agrupada';
        if (!soloAlertas) {
            const conteos = agrupada
                ? `COUNT(DISTINCT r.numero_radicado) AS total,
                    COUNT(DISTINCT CASE WHEN DATE(${FECHA}) = ? THEN r.numero_radicado END) AS hoy`
                : `COUNT(*) AS total,
                    COALESCE(SUM(DATE(${FECHA}) = ?), 0) AS hoy`;
            const [totales] = await connection.execute(
                `SELECT ${conteos}
                 ${FROM} WHERE ${base}`, [hoy, ...valoresBase]);
            resumen = { ...resumen, total: Number(totales[0].total), hoy: Number(totales[0].hoy) };
        }
        // El cuarto dia habil delimita tambien fines de semana/festivos tras el tercero.
        const cuartoHabil = agregarDias(hoy, 4, 'habiles');
        const cuartoCalendario = agregarDias(hoy, 4, 'calendario');
        // FIX-113 y FEAT-114: un global ya respondido por su responsable deja de estar
        // pendiente en la bandeja de todos los roles y en las alertas.
        const candidatos = `NOT (
                r.destino_todas_dependencias = 1 AND r.requiere_respuesta = 1
                AND COALESCE(r.dependencia_responsable_id, 0) > 0
                AND EXISTS (SELECT 1 FROM respuestas_radicado rr
                    WHERE rr.numero_radicado = r.numero_radicado))
            AND COALESCE(r.requiere_respuesta, 1) <> 0
            AND (${ESTADO_NORMALIZADO}) <> 'respondido'
            AND ${EXCLUIR_GLOBAL_ENTERADO_NO_RESPONSABLE}
            AND (CASE WHEN r.destino_todas_dependencias = 1
                 THEN rd.fecha_respuesta ELSE rt.fecha_respuesta END) IS NULL
            AND (COALESCE(rt.fecha_limite_actual, rt.fecha_limite_inicial) IS NULL
                 OR rt.termino_dias_aplicado IS NULL OR rt.termino_dias_aplicado < 1
                 OR rt.tipo_dias_aplicado IS NULL OR rt.tipo_dias_aplicado NOT IN ('habiles', 'calendario')
                 OR (rt.tipo_dias_aplicado = 'habiles'
                     AND COALESCE(rt.fecha_limite_actual, rt.fecha_limite_inicial) < ?)
                 OR (rt.tipo_dias_aplicado = 'calendario'
                     AND COALESCE(rt.fecha_limite_actual, rt.fecha_limite_inicial) < ?))`;
        let total = 0;
        let porVencer = 0;
        let vencidos = 0;
        const claves = [];
        const inicio = (opciones.pagina - 1) * opciones.limite;
        const nivelIndicador = opciones.indicador === 'por_vencer'
            ? 'alerta' : opciones.indicador === 'vencidos' ? 'vencido' : null;
        let cursor = null;
        let candidatosExaminados = 0;
        // ORDEN mantiene contiguas las asignaciones de un radicado, incluso entre lotes.
        let ultimoCritico = null;
        let ultimoCoincidente = null;
        while (true) {
            const limiteLote = Math.min(
                TAMANO_LOTE_CANDIDATOS,
                MAX_CANDIDATOS_CONSULTA - candidatosExaminados + 1
            );
            const desdeCursor = filtroDesdeCursor(cursor);
            const [candidatosRows] = await connection.execute(
                `SELECT r.numero_radicado, r.estado, r.requiere_respuesta,
                    r.destino_todas_dependencias, r.fecha_creacion,
                    ${FECHA} AS fecha_ordenamiento, r.tiempo_de_respuesta,
                    ${TERMINO}, (${filtro}) AS coincide_filtros
                 ${FROM} WHERE ${base} AND ${candidatos}
                 ${desdeCursor.sql}
                 ${ORDEN} LIMIT ?`,
                [
                    ...valoresFiltro, ...valoresBase, cuartoHabil, cuartoCalendario,
                    ...desdeCursor.valores, limiteLote
                ]);
            if (candidatosRows.length > MAX_CANDIDATOS_CONSULTA - candidatosExaminados) {
                throw new ConsultaExcesivaError();
            }
            candidatosExaminados += candidatosRows.length;
            for (const row of candidatosRows) {
                if (esAsignacionGlobalEnteradaNoResponsable(row)) continue;
                const nivel = presentarAlerta(row).semaforo.nivel;
                if (!['alerta', 'vencido'].includes(nivel)) continue;
                if (!agrupada || row.numero_radicado !== ultimoCritico) {
                    resumen.criticos++;
                    resumen[nivel === 'alerta' ? 'por_vencer' : 'vencidos']++;
                }
                ultimoCritico = row.numero_radicado;
                // FEAT-114: el resumen se cuenta antes de filtrar, para que no cambie.
                if (nivelIndicador && nivel !== nivelIndicador) continue;
                if (!Number(row.coincide_filtros)) continue;
                if (agrupada && row.numero_radicado === ultimoCoincidente) continue;
                ultimoCoincidente = row.numero_radicado;
                if (total >= inicio && claves.length < opciones.limite) {
                    claves.push([row.numero_radicado, row.radicado_dependencia_id || 0]);
                }
                total++;
                if (nivel === 'alerta') porVencer++;
                else vencidos++;
            }
            if (candidatosRows.length < limiteLote) break;
            cursor = cursorCandidatos(candidatosRows.at(-1));
        }
        let rows = [];
        const indicadorSemaforo = INDICADORES_SEMAFORO.has(opciones.indicador);
        if (opciones.criticos || indicadorSemaforo || soloAlertas) {
            if (claves.length && agrupada) {
                const numeros = claves.map(([numero]) => numero);
                const [filas] = await connection.execute(
                    `SELECT ${SELECT} ${FROM} WHERE ${base} AND ${filtro}
                     AND r.numero_radicado IN (${numeros.map(() => '?').join(', ')}) ${ORDEN}`,
                    [...valoresBase, ...valoresFiltro, ...numeros]);
                rows = agruparRadicados(filas);
            } else if (claves.length) {
                [rows] = await connection.execute(
                    `SELECT ${SELECT} ${FROM} WHERE ${base} AND (${claves.map(() =>
                        '(r.numero_radicado = ? AND COALESCE(rd.id, 0) = ?)').join(' OR ')}) ${ORDEN}`,
                    [...valoresBase, ...claves.flat()]);
            }
        } else if (opciones.presentacion === 'agrupada') {
            // SEC-112: paginar los radicados en SQL y cargar solo las filas de la página.
            // El orden equivale a la primera aparición de cada radicado bajo ORDEN.
            const [totales] = await connection.execute(
                `SELECT COUNT(DISTINCT r.numero_radicado) AS total ${FROM} WHERE ${base} AND ${filtro}`,
                [...valoresBase, ...valoresFiltro]);
            total = Number(totales[0].total);
            const [paginaRadicados] = await connection.execute(
                `SELECT r.numero_radicado ${FROM} WHERE ${base} AND ${filtro}
                 GROUP BY r.numero_radicado
                 ORDER BY MAX(${FECHA}) DESC, r.numero_radicado DESC
                 LIMIT ? OFFSET ?`,
                [...valoresBase, ...valoresFiltro, opciones.limite, inicio]);
            const numeros = paginaRadicados.map(fila => fila.numero_radicado);
            if (numeros.length) {
                const [filas] = await connection.execute(
                    `SELECT ${SELECT} ${FROM} WHERE ${base} AND ${filtro}
                     AND r.numero_radicado IN (${numeros.map(() => '?').join(', ')}) ${ORDEN}`,
                    [...valoresBase, ...valoresFiltro, ...numeros]);
                rows = agruparRadicados(filas);
            }
        } else {
            const [totales] = await connection.execute(
                `SELECT COUNT(*) AS total ${FROM} WHERE ${base} AND ${filtro}`,
                [...valoresBase, ...valoresFiltro]);
            total = Number(totales[0].total);
            [rows] = await connection.execute(
                `SELECT ${SELECT} ${FROM} WHERE ${base} AND ${filtro} ${ORDEN} LIMIT ? OFFSET ?`,
                [...valoresBase, ...valoresFiltro, opciones.limite, inicio]);
        }
        const datos = opciones.presentacion === 'agrupada'
            ? rows.map(row => row.global_agrupado
                ? presentarRadicadoAgrupado(row, ahora, presentar)
                : presentar(row))
            : rows.map(soloAlertas ? presentarAlerta : presentar);
        await connection.commit();
        enTransaccion = false;
        return { success: true, total, ...(!soloAlertas ? { resumen } : {}),
            pagina: opciones.pagina, limite: opciones.limite,
            paginas: Math.ceil(total / opciones.limite),
            has_more: inicio + rows.length < total,
            ...(soloAlertas ? { alertas: datos, por_vencer: porVencer, vencidos }
                : {
                    radicados: datos,
                    vista: opciones.vista,
                    presentacion: opciones.presentacion,
                    alcance_dependencia: opciones.alcance_dependencia
                }) };
    } catch (error) {
        if (enTransaccion) {
            const reversion = await revertirTrasError(connection, error);
            connection = reversion.connection;
            throw reversion.error;
        }
        throw error;
    } finally {
        if (connection) connection.release();
    }
}

module.exports = {
    opcionesConsulta, construirFiltros, consultarPagina, agruparRadicados,
    presentarAlertaEnFecha, esAsignacionGlobalEnteradaNoResponsable, FROM, SELECT, ORDEN,
    INDICADORES_DASHBOARD, ConsultaExcesivaError, validarAlcanceDependencia,
    TAMANO_LOTE_CANDIDATOS, MAX_CANDIDATOS_CONSULTA
};
