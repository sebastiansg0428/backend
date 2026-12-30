const express = require('express');
const { agregarDias, obtenerFechaLocal } = require('./semaforo');
const { permitirRoles } = require('./auth');
const {
    construirFiltroExportacion, enteroOpcional, exportarDashboard
} = require('./dashboard-exportacion');

function validarFecha(valor, nombre) {
    if (typeof valor !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
        throw new TypeError(`${nombre} debe tener formato YYYY-MM-DD.`);
    }
    return obtenerFechaLocal(valor, nombre);
}

function opcionesDashboard(query, ahora = new Date()) {
    const hoy = obtenerFechaLocal(ahora, 'fecha actual');
    const primerDiaMes = `${hoy.slice(0, 7)}-01`;
    const desde = query.desde === undefined ? primerDiaMes : validarFecha(query.desde, 'desde');
    const hasta = query.hasta === undefined ? hoy : validarFecha(query.hasta, 'hasta');
    if (desde > hasta) throw new TypeError('desde no puede ser posterior a hasta.');
    return {
        desde,
        hasta,
        hoy,
        limiteHabiles: agregarDias(hoy, 3, 'habiles'),
        limiteCalendario: agregarDias(hoy, 3, 'calendario')
    };
}

// FEAT-118: solo dependencia y tipo filtran la pantalla; los demás son del Excel.
function filtrosDashboard(query) {
    const tipoComunicacion = query.tipo_comunicacion || null;
    if (tipoComunicacion !== null && !['interna', 'externa'].includes(tipoComunicacion)) {
        throw new TypeError('tipo_comunicacion debe ser interna o externa.');
    }
    return { dependenciaId: enteroOpcional(query, 'dependencia_id'), tipoComunicacion };
}

const CONDICION_ACTIVO = `COALESCE(r.requiere_respuesta, 1) <> 0
    AND LOWER(TRIM(COALESCE(r.estado, ''))) NOT IN ('respondido', 'entregado', 'enterado')`;

function establecerNoStore(_req, res, next) {
    res.set('Cache-Control', 'no-store');
    next();
}

function crearRouterDashboard({ pool }) {
    const router = express.Router();

    router.get('/dashboard/opciones-exportacion', establecerNoStore, permitirRoles('administrador'), async (_req, res) => {
        try {
            const [dependencias] = await pool.execute(
                'SELECT id, nombre, activo FROM dependencias ORDER BY nombre'
            );
            const [usuarios] = await pool.execute(
                'SELECT id, nombre, rol FROM usuarios ORDER BY nombre'
            );
            return res.json({ success: true, dependencias, usuarios });
        } catch (error) {
            console.error('Error al consultar opciones de exportacion:', error);
            return res.status(500).json({ success: false, message: 'No se pudieron consultar los filtros del informe.' });
        }
    });

    router.get('/dashboard/exportar.xlsx', establecerNoStore, permitirRoles('administrador'), async (req, res) => {
        try {
            const archivo = await exportarDashboard({ pool, query: req.query });
            const ahora = new Date().toISOString().slice(0, 10);
            res.set({
                'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                'Content-Disposition': `attachment; filename="informe_dashboard_${ahora}.xlsx"`,
                'Content-Length': archivo.length,
                'X-Content-Type-Options': 'nosniff'
            });
            return res.send(archivo);
        } catch (error) {
            if (error.status === 413 || error instanceof TypeError) {
                return res.status(error.status || 400).json({ success: false, message: error.message });
            }
            console.error('Error al exportar el dashboard:', error);
            return res.status(500).json({ success: false, message: 'No se pudo generar el informe Excel.' });
        }
    });

    router.get('/dashboard/indicadores', establecerNoStore, permitirRoles('administrador'), async (req, res) => {
        let opciones;
        let filtro;
        try {
            opciones = { ...opcionesDashboard(req.query), ...filtrosDashboard(req.query) };
            // El mismo filtro del Excel, para que ambos cuenten los mismos radicados.
            filtro = construirFiltroExportacion({ ...opciones, actorId: null });
        } catch (error) {
            return res.status(400).json({ success: false, message: error.message });
        }

        let connection;
        try {
            connection = await pool.getConnection();
            await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
            await connection.query('START TRANSACTION READ ONLY');

            const [indicadoresRows] = await connection.execute(
                `SELECT
                    COUNT(*) AS total,
                    COALESCE(SUM(LOWER(TRIM(COALESCE(r.estado, ''))) IN
                        ('recibido', 'en trámite', 'pendiente')), 0) AS pendientes,
                    COALESCE(SUM(LOWER(TRIM(COALESCE(r.estado, ''))) = 'respondido'), 0) AS respondidos,
                    COALESCE(SUM(LOWER(TRIM(COALESCE(r.estado, ''))) = 'entregado'), 0) AS entregados,
                    COALESCE(SUM(${CONDICION_ACTIVO}
                        AND rt.fecha_limite_actual < ?), 0) AS vencidos,
                    COALESCE(SUM(${CONDICION_ACTIVO}
                        AND ((rt.tipo_dias_aplicado = 'habiles'
                            AND rt.fecha_limite_actual BETWEEN ? AND ?)
                         OR (rt.tipo_dias_aplicado = 'calendario'
                            AND rt.fecha_limite_actual BETWEEN ? AND ?))), 0) AS por_vencer,
                    COALESCE(SUM(EXISTS (
                        SELECT 1 FROM solicitudes_traslado st
                        WHERE st.numero_radicado = r.numero_radicado
                          AND st.estado = 'pendiente'
                    )), 0) AS traslados_pendientes,
                    COALESCE(SUM(LOWER(TRIM(COALESCE(r.tipo_comunicacion, ''))) = 'externa'
                        AND EXISTS (
                            SELECT 1 FROM respuestas_radicado rr
                            WHERE rr.numero_radicado = r.numero_radicado
                              AND rr.numero_radicado_respuesta IS NOT NULL
                        )), 0) AS respuestas_externas,
                    COALESCE(SUM(LOWER(TRIM(COALESCE(r.tipo_comunicacion, ''))) = 'interna'
                        AND EXISTS (
                            SELECT 1 FROM respuestas_radicado rr
                            WHERE rr.numero_radicado = r.numero_radicado
                              AND rr.numero_radicado_respuesta IS NULL
                        )), 0) AS respuestas_internas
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

            const [estados] = await connection.execute(
                `SELECT COALESCE(NULLIF(TRIM(r.estado), ''), 'Sin estado') AS etiqueta,
                        COUNT(*) AS valor
                 FROM radicados r
                 WHERE ${filtro.sql}
                 GROUP BY COALESCE(NULLIF(TRIM(r.estado), ''), 'Sin estado')
                 ORDER BY valor DESC, etiqueta`,
                filtro.valores
            );
            const [comunicaciones] = await connection.execute(
                `SELECT CASE
                            WHEN LOWER(TRIM(COALESCE(r.tipo_comunicacion, ''))) = 'interna' THEN 'Interna'
                            WHEN LOWER(TRIM(COALESCE(r.tipo_comunicacion, ''))) = 'externa' THEN 'Externa'
                            ELSE 'Sin especificar'
                        END AS etiqueta,
                        COUNT(*) AS valor
                 FROM radicados r
                 WHERE ${filtro.sql}
                 GROUP BY etiqueta
                 ORDER BY valor DESC, etiqueta`,
                filtro.valores
            );
            const [dependencias] = await connection.execute(
                `SELECT COALESCE(NULLIF(TRIM(d.nombre), ''),
                            NULLIF(TRIM(r.dependencia_destino), ''),
                            'Sin dependencia') AS etiqueta,
                        COUNT(*) AS valor
                 FROM radicados r
                 LEFT JOIN dependencias d ON d.id = r.dependencia_destino_id
                 WHERE ${filtro.sql}
                 GROUP BY etiqueta
                 ORDER BY valor DESC, etiqueta`,
                filtro.valores
            );

            await connection.commit();
            return res.json({
                success: true,
                filtros: {
                    desde: opciones.desde,
                    hasta: opciones.hasta,
                    dependencia_id: opciones.dependenciaId,
                    tipo_comunicacion: opciones.tipoComunicacion
                },
                indicadores: Object.fromEntries(
                    Object.entries(indicadoresRows[0] || {}).map(([clave, valor]) => [clave, Number(valor)])
                ),
                distribuciones: {
                    estados: estados.map(({ etiqueta, valor }) => ({ etiqueta, valor: Number(valor) })),
                    comunicaciones: comunicaciones.map(({ etiqueta, valor }) => ({ etiqueta, valor: Number(valor) })),
                    dependencias: dependencias.map(({ etiqueta, valor }) => ({ etiqueta, valor: Number(valor) }))
                }
            });
        } catch (error) {
            if (connection) await connection.rollback().catch(() => {});
            console.error('Error al consultar indicadores del dashboard:', error);
            return res.status(500).json({ success: false, message: 'No se pudieron consultar los indicadores.' });
        } finally {
            if (connection) connection.release();
        }
    });

    return router;
}

module.exports = { crearRouterDashboard, opcionesDashboard, filtrosDashboard, establecerNoStore };
