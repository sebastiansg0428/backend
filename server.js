const express = require('express');
const multer = require('multer');
const crearMiddlewareCors = require('./cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { opcionesCargaPdf, validarArchivoPdf, CABECERAS_DESCARGA_PRIVADA } = require('./pdf-adjuntos');
const pool = require('./db');
const { revertirTrasError } = require('./transacciones');
const { registrarEventoRadicado } = require('./audit-log');
const calcularSemaforoBackend = require('./semaforo');
const { agregarDias, obtenerFechaLocal } = require('./semaforo');
const { normalizarTexto, obtenerTiempoRespuesta } = require('./plazos');
const { obtenerEstadoEditable, requiereRespuesta, esEstadoFinal } = require('./estados');
const { clasificarTipoTramite } = require('./comunicaciones');
const {
    opcionesConsulta, consultarPagina, validarAlcanceDependencia
} = require('./consulta-radicados');
const { presentarRadicado } = require('./presentacion-radicado');
const { revalidarCatalogoRadicacion } = require('./catalogo-radicacion');
const { validarClave, huellaSolicitud, buscarIntento, reservarIntento, confirmarIntento } = require('./idempotencia');
const { router: trasladosRouter, cancelarTrasladoPendiente } = require('./traslados');
const { crearRouterEntregas } = require('./entregas-respuesta');
const { crearRouterInternas, registrarRecepcionInterna, internaIndividual } = require('./respuestas-internas');
const { reservarNumeroRadicadoRespuesta } = require('./numeracion-radicados');
const { crearRouterDashboard } = require('./dashboard-indicadores');
const {
    crearAccesoPortal, crearRouterPortalPublico, crearRouterPortalAdministracion,
    crearRouterEntregasWebAdministracion, crearRouterPublicacionPortal
} = require('./portal-externo');
const {
    esGlobal, esGlobalConRespuesta, puedeVerContenidoGlobal, resumirAsignaciones
} = require('./globales');
const {
    router: authRouter, autenticar, permitirRoles, filtroDependencia, filtroLecturaRadicado,
    filtroGestionRadicado, autorizarRadicado, autorizarGestionRadicado, revalidarCuentaParaCommit,
    bloquearCatalogoDependencias
} = require('./auth');

const app = express();
const PORT = Number(process.env.PORT || 3000);

// Middlewares esenciales
app.use(crearMiddlewareCors());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Asegurar carpeta uploads
const uploadDir = process.env.UPLOAD_DIR
    ? path.resolve(process.env.UPLOAD_DIR) : path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}
// Los archivos que salen con una respuesta tienen su propia carpeta.
const uploadRespuestasDir = path.join(uploadDir, 'respuestas');
if (!fs.existsSync(uploadRespuestasDir)) {
    fs.mkdirSync(uploadRespuestasDir, { recursive: true });
}
const sesionesPortal = new Map();

async function registrarAperturaDocumentoOriginal(req, documento) {
    if (req.usuario.rol !== 'funcionario' || !documento) return;

    let connection;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        let radicadoDependenciaId = documento.radicado_dependencia_id ?? null;
        let dependenciaId = documento.dependencia_destino_id ?? req.usuario.dependencia_id;
        let dependenciaNombre = documento.dependencia_destino ?? null;
        if (radicadoDependenciaId) {
            const [asignaciones] = await connection.execute(
                `SELECT rd.id, rd.dependencia_id, d.nombre AS dependencia_nombre
                 FROM radicado_dependencias rd
                 INNER JOIN dependencias d ON d.id = rd.dependencia_id
                 WHERE rd.id = ? AND rd.numero_radicado = ? AND rd.dependencia_id = ?
                 FOR UPDATE`,
                [radicadoDependenciaId, documento.numero_radicado, req.usuario.dependencia_id]
            );
            if (!asignaciones.length) {
                await connection.commit();
                return;
            }
            const asignacion = asignaciones[0];
            dependenciaId = asignacion.dependencia_id;
            dependenciaNombre = asignacion.dependencia_nombre;
        } else if (Number(dependenciaId) !== Number(req.usuario.dependencia_id)) {
            await connection.commit();
            return;
        }
        if (!radicadoDependenciaId) {
            const [radicados] = await connection.execute(
                `SELECT numero_radicado
                 FROM radicados
                 WHERE numero_radicado = ? AND dependencia_destino_id = ?
                 FOR UPDATE`,
                [documento.numero_radicado, req.usuario.dependencia_id]
            );
            if (!radicados.length) {
                await connection.commit();
                return;
            }
        }
        const [eventos] = await connection.execute(
            `SELECT id FROM historial_radicado
             WHERE numero_radicado = ? AND
                   ((radicado_dependencia_id = ?) OR
                    (radicado_dependencia_id IS NULL AND ? IS NULL))
               AND event_type = 'documento_original_abierto'
             LIMIT 1`,
            [documento.numero_radicado, radicadoDependenciaId, radicadoDependenciaId]
        );
        if (!eventos.length) {
            await registrarEventoRadicado(connection, req, {
                numeroRadicado: documento.numero_radicado,
                tipo: 'documento_original_abierto',
                motivo: 'La dependencia abrió correctamente el documento original.',
                dependenciaId,
                dependenciaNombre,
                radicadoDependenciaId
            });
        }
        await connection.commit();
    } catch (error) {
        if (connection) {
            try { await connection.rollback(); } catch { /* conserva el error original */ }
        }
        throw error;
    } finally {
        if (connection) connection.release();
    }
}

// El portal publico tiene autenticacion propia por PIN y token efimero; debe
// resolverse antes de la sesion interna de funcionarios.
app.use('/api/public/portal', crearRouterPortalPublico({ pool, uploadDir, sesiones: sesionesPortal }));
app.use('/api', authRouter);
app.use('/api', autenticar);
app.use('/api', crearRouterDashboard({ pool }));
app.use('/api/public/portal', crearRouterPortalAdministracion({ pool, sesiones: sesionesPortal }));
app.use('/api', crearRouterEntregasWebAdministracion({ pool }));
app.use('/api', crearRouterPublicacionPortal({ pool }));
app.use('/api', trasladosRouter);
app.use('/api', crearRouterEntregas(uploadDir));
app.use('/api', crearRouterInternas(uploadDir));

app.use('/uploads', autenticar, async (req, res, next) => {
    try {
        let nombreArchivo;
        try {
            nombreArchivo = decodeURIComponent(req.path.slice(1));
        } catch (error) {
            if (!(error instanceof URIError)) throw error;
            return responderError(res, 400, 'La ruta del archivo no es valida.');
        }
        // Se admiten subcarpetas controladas (por ejemplo, "respuestas/archivo.pdf"),
        // pero nunca rutas que intenten salir de uploads.
        const rutaNormalizada = path.posix.normalize(nombreArchivo.replace(/\\/g, '/'));
        const rutaFisica = path.resolve(uploadDir, ...rutaNormalizada.split('/'));
        const rutaRelativa = path.relative(uploadDir, rutaFisica);
        if (!nombreArchivo || nombreArchivo.includes('\\') || rutaNormalizada !== nombreArchivo ||
            rutaRelativa.startsWith('..') || path.isAbsolute(rutaRelativa)) {
            return responderError(res, 404, 'Archivo no encontrado.');
        }
        const filtro = filtroLecturaRadicado(req.usuario);
        const filtroRespuestaGlobal = req.usuario.rol === 'funcionario'
            ? `AND (r.destino_todas_dependencias = 0 OR rr.radicado_dependencia_id IN (
                    SELECT rdx.id FROM radicado_dependencias rdx
                    WHERE rdx.numero_radicado = rr.numero_radicado
                      AND rdx.dependencia_id = ?
               ))`
            : '';
        const [rows] = await pool.execute(
            `SELECT r.id FROM radicados r
             WHERE (
                 EXISTS (
                     SELECT 1 FROM documentos_radicado ddoc
                     WHERE ddoc.numero_radicado = r.numero_radicado AND ddoc.ruta_archivo = ?
                 ) OR EXISTS (
                     SELECT 1 FROM respuestas_radicado rr
                     WHERE rr.numero_radicado = r.numero_radicado
                       AND (rr.ruta_archivo = ? OR EXISTS (
                           SELECT 1 FROM documentos_respuesta dr
                           WHERE dr.respuesta_id = rr.id AND dr.ruta_archivo = ?
                       )) ${filtroRespuestaGlobal}
                 )
             ) AND ${filtro.sql} LIMIT 1`,
            [nombreArchivo, nombreArchivo, nombreArchivo,
                ...(req.usuario.rol === 'funcionario' ? [req.usuario.dependencia_id] : []),
                ...filtro.valores]
        );
        if (!rows.length) {
            return responderError(res, 404, 'Archivo no encontrado o fuera de tu dependencia.');
        }
        if (req.usuario.rol === 'funcionario' && !rutaNormalizada.startsWith('respuestas/')) {
            const [documentosOriginales] = await pool.execute(
                `SELECT r.numero_radicado, r.destino_todas_dependencias,
                        r.tipo_comunicacion, r.requiere_respuesta,
                        r.dependencia_responsable_id,
                        r.dependencia_destino_id, r.dependencia_destino,
                        rd.id AS radicado_dependencia_id
                 FROM radicados r
                 INNER JOIN documentos_radicado ddoc
                    ON ddoc.numero_radicado = r.numero_radicado
                   AND ddoc.ruta_archivo = ?
                 LEFT JOIN radicado_dependencias rd
                    ON rd.numero_radicado = r.numero_radicado
                   AND rd.dependencia_id = ?
                 WHERE ddoc.ruta_archivo = ?
                 LIMIT 1`,
                [nombreArchivo, req.usuario.dependencia_id, nombreArchivo]
            );
            const documento = documentosOriginales[0];
            if (documento) {
                try {
                    await fs.promises.access(rutaFisica, fs.constants.R_OK);
                } catch (error) {
                    if (error.code === 'ENOENT') return responderError(res, 404, 'Archivo no encontrado.');
                    throw error;
                }
                await registrarAperturaDocumentoOriginal(req, documento);
            }
        }
        return next();
    } catch (error) {
        return next(error);
    }
}, express.static(uploadDir, {
    cacheControl: false,
    setHeaders: res => res.set(CABECERAS_DESCARGA_PRIVADA)
}));

// Configuración de Multer para almacenar el PDF
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        cb(null, `${crypto.randomUUID()}.pdf`);
    }
});

// Multer define dónde y con qué nombre se guarda cada respuesta adjunta.
const storageRespuesta = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadRespuestasDir),
    filename: (req, file, cb) => {
        cb(null, `respuesta-${crypto.randomUUID()}.pdf`);
    }
});

const upload = multer({ storage, ...opcionesCargaPdf });
const uploadRespuesta = multer({ storage: storageRespuesta, ...opcionesCargaPdf });

// Este intermediario traduce los errores de Multer a mensajes claros y evita
// dejar archivos sueltos si se excede el límite o un archivo no es PDF.
function recibirArchivosRespuesta(req, res, next) {
    uploadRespuesta.array('archivos', 5)(req, res, (error) => {
        if (!error) return next();
        (req.files || []).forEach(eliminarArchivoSubido);
        return responderErrorCarga(res, error);
    });
}

function recibirArchivosRadicacion(req, res, next) {
    upload.fields([
        { name: 'archivos', maxCount: 5 },
        { name: 'archivo', maxCount: 1 }
    ])(req, res, (error) => {
        const archivosPorCampo = req.files && !Array.isArray(req.files) ? req.files : {};
        const archivos = Array.isArray(req.files)
            ? req.files
            : [...(archivosPorCampo.archivos || []), ...(archivosPorCampo.archivo || [])];
        if (error || archivos.length > 5) {
            archivos.forEach(eliminarArchivoSubido);
            return responderErrorCarga(res, error || new multer.MulterError('LIMIT_FILE_COUNT'));
        }
        req.files = archivos;
        return next();
    });
}

function responderErrorCarga(res, error) {
    if (error instanceof multer.MulterError) {
        const mensaje = error.code === 'LIMIT_FILE_COUNT'
            ? 'Puedes adjuntar máximo 5 archivos PDF.'
            : error.code === 'LIMIT_FILE_SIZE'
                ? 'Cada PDF debe pesar máximo 10 MB.'
                : 'No se pudieron procesar los archivos adjuntos. Revisa los campos y límites de la carga.';
        return responderError(res, 400, mensaje);
    }
    if (error.code === 'PDF_TIPO_INVALIDO') {
        return responderError(res, 400, 'Cada documento adjunto debe ser un PDF.');
    }
    const erroresMultipart = new Set([
        'Unexpected end of form', 'Unexpected end of file', 'Malformed part header',
        'Multipart: Boundary not found'
    ]);
    if (erroresMultipart.has(error.message)) {
        return responderError(res, 400, 'La carga de archivos está incompleta o tiene un formato inválido.');
    }
    console.error('Error interno al almacenar los archivos adjuntos:', error);
    return responderError(res, 500, 'No se pudieron almacenar los archivos adjuntos. Intenta nuevamente.');
}

const CATEGORIAS_TRAMITE = new Set([
    'peticion_general',
    'informacion_documentos',
    'consulta',
    'entre_autoridades',
    'especial'
]);

function responderError(res, status, message) {
    return res.status(status).json({ success: false, message });
}

function fechaHoraBogota(fecha) {
    const partes = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(fecha).reduce((resultado, parte) => {
        resultado[parte.type] = parte.value;
        return resultado;
    }, {});
    return `${partes.year}-${partes.month}-${partes.day} ${partes.hour}:${partes.minute}:${partes.second}`;
}

function fechaHoraLegibleBogota(fecha) {
    return new Intl.DateTimeFormat('es-CO', {
        timeZone: 'America/Bogota', dateStyle: 'medium', timeStyle: 'medium'
    }).format(fecha);
}

function eliminarArchivoSubido(archivo) {
    if (!archivo) {
        return;
    }
    try {
        fs.unlinkSync(archivo.path);
    } catch (error) {
        if (error.code !== 'ENOENT') {
            console.error('No se pudo eliminar un archivo de una solicitud fallida:', error);
        }
    }
}

const protegerAdministracion = permitirRoles('administrador');

function protegerHistorialTerminos(req, res, next) {
    return req.usuario?.rol === 'administrador'
        ? protegerAdministracion(req, res, next)
        : next();
}

async function obtenerTerminoVigente({ tipoTramiteId, tipoDocumento, fecha }, connection = pool) {
    const esIdNumerico = tipoTramiteId && Number.isInteger(Number(tipoTramiteId)) && Number(tipoTramiteId) >= 1;
    const [tipos] = await connection.query(
        `SELECT t.id, t.codigo, t.nombre, t.categoria_general, t.requiere_respuesta, l.id AS termino_legal_id,
                l.dias, l.tipo_dias, l.fundamento_legal
         FROM tipos_tramite AS t
         LEFT JOIN terminos_legales AS l ON l.tipo_tramite_id = t.id
           AND l.vigente_desde <= ?
           AND (l.vigente_hasta IS NULL OR l.vigente_hasta >= ?)
         WHERE t.activo = TRUE
           AND (? IS NULL OR t.id = ? OR t.codigo = ? OR t.nombre = ?)
         ORDER BY l.vigente_desde DESC, l.id DESC`,
        [
            fecha,
            fecha,
            tipoTramiteId ? (esIdNumerico ? Number(tipoTramiteId) : null) : null,
            tipoTramiteId ? (esIdNumerico ? Number(tipoTramiteId) : null) : null,
            String(tipoTramiteId || ''),
            String(tipoTramiteId || '')
        ]
    );

    const tipo = tipoTramiteId
        ? (tipos[0] || tipos.find(({ nombre }) => normalizarTexto(nombre) === normalizarTexto(tipoTramiteId)))
        : tipos.find(({ nombre }) => normalizarTexto(nombre) === normalizarTexto(tipoDocumento));
    return tipo || null;
}

function esFechaISO(fecha) {
    if (typeof fecha !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
        return false;
    }
    try {
        return obtenerFechaLocal(fecha, 'vigente_desde') === fecha;
    } catch {
        return false;
    }
}

// Ruta POST principal para registrar el radicado
app.post('/api/radicados', permitirRoles('administrador', 'ventanilla'), validarClave, recibirArchivosRadicacion, async (req, res) => {
    let commitIntentado = false;
    let conexionIntento;
    try {
        const archivos = req.files || [];
        if (!archivos.length) {
            return responderError(res, 400, 'Adjunta al menos un archivo PDF.');
        }
        for (const archivo of archivos) {
            const errorPdf = await validarArchivoPdf(archivo);
            if (errorPdf) {
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 400, errorPdf);
            }
        }
        const huella = req.claveRadicacion ? await huellaSolicitud(req) : null;
        if (req.claveRadicacion) {
            const confirmada = await buscarIntento(pool, req, huella);
            if (confirmada) {
                archivos.forEach(eliminarArchivoSubido);
                return res.status(200).json(confirmada);
            }
            // Serializar antes de validar catalogos: un replay no depende de su vigencia actual.
            conexionIntento = await pool.getConnection();
            // READ COMMITTED: los bloqueos posteriores leen el catálogo vigente en
            // vez de fallar porque cambió desde la primera lectura.
            await conexionIntento.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
            await conexionIntento.beginTransaction();
            // FIX-119: la reserva toma por clave foránea un bloqueo compartido de la cuenta
            // y la revalidación final pide el exclusivo. Tomarlo primero evita el deadlock.
            await conexionIntento.execute(
                'SELECT id FROM usuarios WHERE id = ? FOR UPDATE', [req.usuario.id]);
            const concurrente = await reservarIntento(conexionIntento, req, huella);
            if (concurrente) {
                archivos.forEach(eliminarArchivoSubido);
                return res.status(200).json(concurrente);
            }
        }
        const consultaCatalogos = conexionIntento || pool;

        // Extracción limpia de los campos del formulario
        const {
            tipo_recepcion,
            tipo_comunicacion,
            dependencia_remitente_id,
            dependencia_remitente,
            remitente_tipo_persona,
            tipo_tramite_id,
            tipo_documento,
            remitente_nombre,
            remitente_documento,
            remitente_entidad,
            remitente_nit,
            remitente_telefono,
            remitente_email,
            numero_folios,
            dependencia_destino_id,
            dependencia_destino,
            dependencia_responsable_id,
            asunto_documento,
            usuario_recibe
        } = req.body;

        if (!['Interna', 'Externa'].includes(tipo_comunicacion)) {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(res, 400, 'La clase de comunicación debe ser Interna o Externa.');
        }
        if (req.body.requiere_respuesta !== undefined) {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(res, 400, 'La regla de respuesta se determina desde el catálogo.');
        }

        // Validación obligatoria para evitar errores de base de datos
        if (!asunto_documento || !remitente_nombre || !remitente_documento) {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(res, 400, 'Faltan campos obligatorios (Asunto, Nombre o Documento del remitente).');
        }

        if (String(asunto_documento).length > 5000) {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(res, 400, 'El asunto no puede superar 5000 caracteres.');
        }

        const textoValido = (valor, maximo) =>
            typeof valor === 'string' && valor.trim().length > 0 && valor.length <= maximo;
        const textoOpcional = (valor, maximo) =>
            valor === undefined || valor === '' || textoValido(valor, maximo);
        if (!textoValido(remitente_nombre, 150) ||
            typeof remitente_documento !== 'string' || !/^\d{1,10}$/.test(remitente_documento) ||
            !textoValido(asunto_documento, 5000) ||
            !textoOpcional(remitente_entidad, 150) ||
            !textoOpcional(remitente_telefono, 50) ||
            !textoOpcional(remitente_email, 150) ||
            (remitente_nit !== undefined && remitente_nit !== '' &&
                (typeof remitente_nit !== 'string' || !/^\d{1,12}$/.test(remitente_nit)))) {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(res, 400, 'Los datos del remitente no tienen un formato o longitud válidos.');
        }
        let dependenciaRemitente = null;
        if (tipo_comunicacion === 'Interna') {
            if (typeof dependencia_remitente_id !== 'string' ||
                !/^[1-9]\d*$/.test(dependencia_remitente_id) ||
                !Number.isSafeInteger(Number(dependencia_remitente_id))) {
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 400, 'Selecciona una dependencia remitente con un ID entero positivo.');
            }
            if (remitente_tipo_persona !== undefined && remitente_tipo_persona !== '') {
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 400, 'El tipo de persona solo corresponde a comunicaciones externas.');
            }
            const [origenes] = await consultaCatalogos.execute(
                'SELECT id, nombre FROM dependencias WHERE id = ? AND activo = 1',
                [Number(dependencia_remitente_id)]
            );
            dependenciaRemitente = origenes[0];
            if (!dependenciaRemitente) {
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 422, 'Selecciona una dependencia remitente activa del catálogo.');
            }
        } else {
            if ((dependencia_remitente_id !== undefined && dependencia_remitente_id !== '') ||
                (dependencia_remitente !== undefined && dependencia_remitente !== '')) {
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 400, 'Una comunicación externa no puede tener dependencia remitente institucional.');
            }
            if (!['natural', 'juridica'].includes(remitente_tipo_persona) ||
                !textoValido(remitente_email, 150) ||
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(remitente_email)) {
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 400, 'Para comunicaciones externas selecciona el tipo de persona e indica un correo válido (máximo 150 caracteres).');
            }
            if (remitente_tipo_persona === 'juridica' &&
                (!textoValido(remitente_entidad, 150) ||
                    typeof remitente_nit !== 'string' || !/^\d{1,12}$/.test(remitente_nit))) {
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 400, 'Para una persona jurídica indica razón social (máximo 150 caracteres) y NIT de 1 a 12 dígitos.');
            }
        }

        const validarCantidad = (valor, minimo, maximo, predeterminado) => {
            if (valor === undefined || valor === '') return predeterminado;
            if (!/^\d+$/.test(String(valor))) return null;
            const cantidad = Number(valor);
            return Number.isSafeInteger(cantidad) && cantidad >= minimo && cantidad <= maximo
                ? cantidad
                : null;
        };
        const folios = validarCantidad(numero_folios, 1, 2147483647, 1);
        if (folios === null) {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(res, 400, 'El número de folios debe ser una cantidad entera positiva.');
        }
        const tipoRecepcion = tipo_recepcion === undefined || tipo_recepcion === ''
            ? 'Digital'
            : tipo_recepcion;
        if (!['Digital', 'Fisico'].includes(tipoRecepcion)) {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(res, 400, 'El canal de recepción debe ser físico o digital.');
        }

        let dependencia;
        let destinoTodasDependencias = false;
        if (dependencia_destino_id === 'todas') {
            destinoTodasDependencias = true;
            dependencia = { id: null, nombre: 'Todas las dependencias' };
        } else if (dependencia_destino_id !== undefined) {
            const id = Number(dependencia_destino_id);
            if (!Number.isInteger(id) || id < 1) {
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 400, 'dependencia_destino_id debe ser un entero positivo.');
            }
            const [rows] = await consultaCatalogos.execute('SELECT id, nombre FROM dependencias WHERE id = ? AND activo = 1', [id]);
            dependencia = rows[0];
        } else if (typeof dependencia_destino === 'string' && dependencia_destino.trim()) {
            const [rows] = await consultaCatalogos.execute(
                'SELECT id, nombre FROM dependencias WHERE nombre = ? AND activo = 1',
                [dependencia_destino.trim()]
            );
            dependencia = rows[0];
        }
        if (!dependencia) {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(res, 422, 'Selecciona una dependencia activa del catalogo.');
        }

        if (
            tipo_tramite_id &&
            (!Number.isInteger(Number(tipo_tramite_id)) || Number(tipo_tramite_id) < 1)
        ) {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(res, 400, 'tipo_tramite_id debe ser un entero positivo.');
        }

        const instanteRecepcion = new Date();
        const fechaRecepcion = obtenerFechaLocal(instanteRecepcion, 'fecha_recepcion');
        const fechaHoraRecepcion = fechaHoraBogota(instanteRecepcion);
        const termino = await obtenerTerminoVigente({
            tipoTramiteId: tipo_tramite_id ? Number(tipo_tramite_id) : null,
            tipoDocumento: tipo_documento,
            fecha: fechaRecepcion
        }, consultaCatalogos);
        if (!termino || (requiereRespuesta(termino) && !termino.termino_legal_id)) {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(
                res,
                422,
                'El tipo de trámite no tiene un término vigente configurado. Selecciona un tipo válido o solicita su configuración al administrador.'
            );
        }
        const tipoComunicacion = tipo_comunicacion;
        const exigeRespuesta = requiereRespuesta(termino);
        let dependenciaResponsable = null;
        if (destinoTodasDependencias) {
            if (exigeRespuesta) {
                const idResponsable = Number(dependencia_responsable_id);
                if (!Number.isSafeInteger(idResponsable) || idResponsable < 1) {
                    archivos.forEach(eliminarArchivoSubido);
                    return responderError(res, 400, 'Selecciona una dependencia responsable para el global que requiere respuesta.');
                }
                const [responsables] = await consultaCatalogos.execute(
                    'SELECT id, nombre FROM dependencias WHERE id = ? AND activo = 1', [idResponsable]
                );
                dependenciaResponsable = responsables[0];
                if (!dependenciaResponsable) {
                    archivos.forEach(eliminarArchivoSubido);
                    return responderError(res, 422, 'La dependencia responsable debe estar activa en el catálogo.');
                }
            } else if (dependencia_responsable_id !== undefined && dependencia_responsable_id !== '') {
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 400, 'Los globales informativos no tienen dependencia responsable.');
            }
        } else if (dependencia_responsable_id !== undefined && dependencia_responsable_id !== '') {
            archivos.forEach(eliminarArchivoSubido);
            return responderError(res, 400, 'La dependencia responsable solo aplica a globales externos.');
        }
        const fechaLimite = exigeRespuesta ? agregarDias(fechaRecepcion, termino.dias, termino.tipo_dias) : null;
        const tiempoRespuesta = exigeRespuesta ? obtenerTiempoRespuesta(termino) : 'No requiere respuesta';
        const query = `
            INSERT INTO radicados 
            (numero_radicado, tipo_recepcion, tipo_comunicacion, tipo_documento, tiempo_de_respuesta, remitente_nombre, remitente_documento, remitente_entidad, remitente_nit, remitente_telefono, remitente_email, numero_folios, fecha_hora_recepcion, dependencia_destino, asunto_documento, usuario_recibe, dependencia_destino_id, destino_todas_dependencias, dependencia_responsable_id, dependencia_remitente_id, dependencia_remitente, remitente_tipo_persona, requiere_respuesta)
            VALUES (?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        let connection = conexionIntento || await pool.getConnection();
        const intentoReservado = Boolean(conexionIntento);
        conexionIntento = null;
        let numeroRadicado;
        let respuestaConfirmada;
        let portalAcceso = { disponible: false, pin: null };
        try {
            if (!intentoReservado) {
                await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
                await connection.beginTransaction();
            }
            if (destinoTodasDependencias) {
                await bloquearCatalogoDependencias(connection);
                if (exigeRespuesta) {
                    const [responsablesVigentes] = await connection.execute(
                        'SELECT id, nombre FROM dependencias WHERE id = ? AND activo = 1',
                        [dependenciaResponsable.id]
                    );
                    dependenciaResponsable = responsablesVigentes[0];
                    if (!dependenciaResponsable) {
                        await connection.rollback();
                        archivos.forEach(eliminarArchivoSubido);
                        return responderError(res, 422, 'La dependencia responsable debe estar activa en el catálogo.');
                    }
                }
            }
            const catalogo = await revalidarCatalogoRadicacion(connection, {
                dependenciaIds: [dependencia.id, dependenciaRemitente?.id].filter(Boolean),
                tipoTramiteId: termino.id
            });
            let motivoCatalogo = null;
            if (dependencia.id) {
                dependencia = catalogo.dependencias.get(Number(dependencia.id));
                if (!dependencia) motivoCatalogo = 'Selecciona una dependencia activa del catalogo.';
            }
            if (!motivoCatalogo && dependenciaRemitente) {
                dependenciaRemitente = catalogo.dependencias.get(Number(dependenciaRemitente.id));
                if (!dependenciaRemitente) motivoCatalogo = 'Selecciona una dependencia remitente activa del catálogo.';
            }
            if (!motivoCatalogo && !catalogo.tramiteActivo) {
                motivoCatalogo = 'El tipo de trámite ya no está activo. Selecciona otro.';
            }
            if (motivoCatalogo) {
                await connection.rollback();
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 422, motivoCatalogo);
            }
            // La carga multipart puede tardar: revalida la cuenta dentro de la
            // transaccion para que una revocacion durante la carga no confirme
            // el radicado.
            if (!await revalidarCuentaParaCommit(connection, req.usuario.id)) {
                await connection.rollback();
                archivos.forEach(eliminarArchivoSubido);
                return responderError(res, 403, 'La cuenta fue modificada. Inicia sesion nuevamente.');
            }
            const anoRadicacion = Number(fechaRecepcion.slice(0, 4));
            await connection.execute(
                `INSERT INTO secuencias_radicado (ano, ultimo_numero)
                 VALUES (?, 0) ON DUPLICATE KEY UPDATE ano = VALUES(ano)`,
                [anoRadicacion]
            );
            const [secuencias] = await connection.execute(
                'SELECT ultimo_numero FROM secuencias_radicado WHERE ano = ? FOR UPDATE',
                [anoRadicacion]
            );
            let consecutivo = Number(secuencias[0].ultimo_numero) + 1;
            const fechaNumeroRadicado = fechaRecepcion.replace(/-/g, '');
            while (true) {
                numeroRadicado = `RAD-${fechaNumeroRadicado}-${String(consecutivo).padStart(4, '0')}`;
                const [coincidencias] = await connection.execute(
                    `SELECT numero_radicado FROM radicados WHERE numero_radicado = ?
                     UNION ALL
                     SELECT numero_radicado FROM radicado_terminos WHERE numero_radicado = ?
                     LIMIT 1`,
                    [numeroRadicado, numeroRadicado]
                );
                if (!coincidencias.length) break;
                consecutivo++;
            }
            await connection.execute(
                'UPDATE secuencias_radicado SET ultimo_numero = ? WHERE ano = ?',
                [consecutivo, anoRadicacion]
            );

            const values = [
                numeroRadicado,
                tipoRecepcion,
                tipoComunicacion,
                termino.nombre,
                tiempoRespuesta,
                remitente_nombre,
                remitente_documento,
                remitente_entidad || null,
                remitente_nit || null,
                remitente_telefono || 'No especificado',
                remitente_email || null,
                folios,
                fechaHoraRecepcion,
                dependencia.nombre,
                asunto_documento,
                req.usuario.nombre,
                dependencia.id,
                destinoTodasDependencias ? 1 : 0,
                dependenciaResponsable?.id ?? null,
                dependenciaRemitente?.id ?? null,
                dependenciaRemitente?.nombre ?? null,
                tipoComunicacion === 'Externa' ? remitente_tipo_persona : null,
                exigeRespuesta ? 1 : 0
            ];
            await connection.execute(query, values);
            if (destinoTodasDependencias) {
                await connection.execute(
                    `INSERT INTO radicado_dependencias (numero_radicado, dependencia_id)
                     SELECT ?, id FROM dependencias WHERE activo = 1`,
                    [numeroRadicado]
                );
            }
            const tablaComunicacion = tipoComunicacion === 'Interna'
                ? 'comunicaciones_internas'
                : 'comunicaciones_externas';
            await connection.execute(
                `INSERT INTO ${tablaComunicacion} (numero_radicado) VALUES (?)`,
                [numeroRadicado]
            );
            for (const archivo of archivos) {
                await connection.execute(
                    `INSERT INTO documentos_radicado
                        (numero_radicado, nombre_archivo, ruta_archivo, tipo_mime, tamano_bytes)
                     VALUES (?, ?, ?, ?, ?)`,
                    [numeroRadicado, archivo.originalname, archivo.filename, archivo.mimetype, archivo.size]
                );
            }
            await connection.execute(
                `INSERT INTO radicado_terminos
                    (numero_radicado, tipo_tramite_id, termino_legal_id, fecha_recepcion,
                     termino_dias_aplicado, tipo_dias_aplicado, fundamento_legal_aplicado,
                     fecha_limite_inicial, fecha_limite_actual)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    numeroRadicado,
                    termino.id,
                    exigeRespuesta ? termino.termino_legal_id : null,
                    fechaRecepcion,
                    exigeRespuesta ? termino.dias : null,
                    exigeRespuesta ? termino.tipo_dias : null,
                    exigeRespuesta ? termino.fundamento_legal : null,
                    fechaLimite,
                    fechaLimite
                ]
            );
            if (tipoComunicacion === 'Externa') {
                portalAcceso = await crearAccesoPortal(connection, numeroRadicado, instanteRecepcion);
            }
            await registrarEventoRadicado(connection, req, {
                numeroRadicado,
                tipo: 'regla_respuesta_aplicada',
                valorNuevo: JSON.stringify({
                    tipo_tramite_id: termino.id,
                    requiere_respuesta: exigeRespuesta,
                    termino_legal_id: exigeRespuesta ? termino.termino_legal_id : null,
                    dias: exigeRespuesta ? termino.dias : null,
                    tipo_dias: exigeRespuesta ? termino.tipo_dias : null,
                    fundamento_legal: exigeRespuesta ? termino.fundamento_legal : null,
                    fecha_limite: fechaLimite
                }),
                motivo: 'Regla de respuesta aplicada al crear el radicado.'
            });
            await registrarEventoRadicado(connection, req, {
                numeroRadicado,
                tipo: 'radicado_creado',
                dependenciaId: destinoTodasDependencias ? null : dependencia.id,
                dependenciaNombre: dependencia.nombre,
                valorNuevo: destinoTodasDependencias ? 'Todas las dependencias' : dependencia.nombre,
                motivo: 'Radicado recibido y registrado.'
            });
            if (destinoTodasDependencias) {
                const [asignaciones] = await connection.execute(
                    `SELECT rd.id, rd.dependencia_id, d.nombre
                     FROM radicado_dependencias rd
                     JOIN dependencias d ON d.id = rd.dependencia_id
                     WHERE rd.numero_radicado = ?
                     ORDER BY rd.dependencia_id`,
                    [numeroRadicado]
                );
                for (const asignacion of asignaciones) {
                    await registrarEventoRadicado(connection, req, {
                        numeroRadicado,
                        tipo: 'radicado_asignado',
                        dependenciaId: asignacion.dependencia_id,
                        dependenciaNombre: asignacion.nombre,
                        radicadoDependenciaId: asignacion.id,
                        valorNuevo: asignacion.nombre,
                        motivo: 'Radicado global asignado a dependencia.'
                    });
                }
            } else {
                await registrarEventoRadicado(connection, req, {
                    numeroRadicado,
                    tipo: 'radicado_asignado',
                    dependenciaId: dependencia.id,
                    dependenciaNombre: dependencia.nombre,
                    valorNuevo: dependencia.nombre,
                    motivo: 'Radicado asignado a dependencia de destino.'
                });
            }
            if (archivos.length) {
                await registrarEventoRadicado(connection, req, {
                    numeroRadicado,
                    tipo: 'documentos_radicado_adjuntados',
                    dependenciaId: destinoTodasDependencias ? null : dependencia.id,
                    dependenciaNombre: dependencia.nombre,
                    valorNuevo: String(archivos.length),
                    motivo: `Se adjuntaron ${archivos.length} documento(s) PDF al radicado.`
                });
            }
            respuestaConfirmada = {
                success: true,
                message: 'Radicado generado y guardado exitosamente.',
                radicado: numeroRadicado,
                usuario_recibe: req.usuario.nombre,
                fecha_hora_recepcion: fechaHoraRecepcion,
                fecha_hora_recepcion_legible: fechaHoraLegibleBogota(instanteRecepcion),
                dependencia_destino: dependencia.nombre,
                dependencia_remitente_id: dependenciaRemitente?.id ?? null,
                dependencia_remitente: dependenciaRemitente?.nombre ?? null,
                remitente_tipo_persona: tipoComunicacion === 'Externa' ? remitente_tipo_persona : null,
                destino_todas_dependencias: destinoTodasDependencias,
                dependencia_responsable_id: dependenciaResponsable?.id ?? null,
                dependencia_responsable: dependenciaResponsable?.nombre ?? null,
                requiere_respuesta: exigeRespuesta,
                termino: exigeRespuesta ? {
                    dias: termino.dias, tipo_dias: termino.tipo_dias,
                    fundamento_legal: termino.fundamento_legal, fecha_limite: fechaLimite
                } : null,
                tipo_comunicacion: tipoComunicacion
            };
            if (req.claveRadicacion) {
                // El PIN se entrega solo en la respuesta inicial y nunca se
                // persiste dentro del JSON de idempotencia.
                await confirmarIntento(connection, req, { ...respuestaConfirmada });
            }
            commitIntentado = true;
            await connection.commit();
        } catch (error) {
            ({ connection, error } = await revertirTrasError(connection, error));
            throw error;
        } finally {
            if (connection) connection.release();
        }

        console.log(`✅ Radicado ${numeroRadicado} guardado correctamente.`);

        if (portalAcceso.pin) respuestaConfirmada.portal_pin = portalAcceso.pin;
        respuestaConfirmada.portal_disponible = portalAcceso.disponible;
        return res.status(200).json(respuestaConfirmada);

    } catch (error) {
        if (conexionIntento) {
            ({ connection: conexionIntento, error } = await revertirTrasError(conexionIntento, error));
            if (conexionIntento) conexionIntento.release();
            conexionIntento = null;
        }
        console.error('❌ Error crítico al procesar el radicado:', error);

        if (!commitIntentado) (req.files || []).forEach(eliminarArchivoSubido);
        if (error.status === 409) return responderError(res, 409, error.message);

        return responderError(res, 500, commitIntentado
            ? 'No se pudo confirmar el resultado. Reintenta el mismo intento; no crees otro radicado.'
            : error.code === 'ER_NO_SUCH_TABLE' && req.claveRadicacion
                ? 'Falta aplicar la migracion 022 de idempotencia. Contacta al administrador.'
                : 'Error interno del servidor al guardar el registro.');
    } finally {
        if (conexionIntento) {
            const reversion = await revertirTrasError(conexionIntento, new Error('Intento sin inserciones nuevas.'));
            if (reversion.connection) reversion.connection.release();
            else console.error('No se pudo revertir la reserva del intento:', reversion.error);
        }
    }
});

app.get('/api/tipos-tramite', async (req, res) => {
    const incluirInactivos = req.query.incluir_inactivos;
    if (incluirInactivos !== undefined && incluirInactivos !== '0' && incluirInactivos !== '1') {
        return responderError(res, 400, 'incluir_inactivos debe ser 0 o 1.');
    }
    if (incluirInactivos === '1' && req.usuario.rol !== 'administrador') {
        return responderError(res, 403, 'Solo el administrador puede consultar el catalogo completo.');
    }
    try {
        const hoy = obtenerFechaLocal(new Date(), 'fecha actual');
        const [rows] = await pool.query(
            `SELECT t.id, t.codigo, t.nombre, t.categoria_general, t.orden, t.activo, t.requiere_respuesta,
                    l.id AS termino_legal_id, l.dias, l.tipo_dias, l.fundamento_legal
             FROM tipos_tramite AS t
             LEFT JOIN terminos_legales AS l
               ON l.tipo_tramite_id = t.id
              AND l.vigente_desde <= ?
              AND (l.vigente_hasta IS NULL OR l.vigente_hasta >= ?)
             WHERE (t.activo = TRUE OR ? = 1)
             ORDER BY COALESCE(NULLIF(t.orden, 0), 999) ASC, t.id ASC`,
            [hoy, hoy, incluirInactivos === '1' ? 1 : 0]
        );
        return res.json({
            success: true,
            tipos_tramite: rows.map((tipo) => ({
                ...tipo,
                tipo_comunicacion: clasificarTipoTramite(tipo.codigo)
            }))
        });
    } catch (error) {
        console.error('Error al consultar los tipos de trámite:', error);
        return responderError(res, 500, 'Error interno al consultar los tipos de trámite.');
    }
});

app.get('/api/tipos-tramite/:id', protegerAdministracion, async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
        return responderError(res, 400, 'ID de tipo de tramite invalido.');
    }
    try {
        const [rows] = await pool.execute(
            'SELECT id, codigo, nombre, categoria_general, orden, activo, requiere_respuesta FROM tipos_tramite WHERE id = ?',
            [id]
        );
        if (!rows.length) return responderError(res, 404, 'Tipo de tramite no encontrado.');
        return res.json({
            success: true,
            tipo_tramite: {
                ...rows[0],
                tipo_comunicacion: clasificarTipoTramite(rows[0].codigo)
            }
        });
    } catch (error) { next(error); }
});

app.put('/api/tipos-tramite/:id', protegerAdministracion, async (req, res, next) => {
    const id = Number(req.params.id);
    const { codigo, nombre, categoria_general, orden } = req.body || {};
    const reglaRespuesta = req.body?.requiere_respuesta;
    if (!Number.isSafeInteger(id) || id < 1 ||
        typeof codigo !== 'string' || !/^[a-z0-9_]{2,60}$/.test(codigo) ||
        typeof nombre !== 'string' || !nombre.trim() || nombre.trim().length > 150 ||
        !CATEGORIAS_TRAMITE.has(categoria_general) ||
        (reglaRespuesta !== undefined && typeof reglaRespuesta !== 'boolean') ||
        (orden !== undefined && (!Number.isInteger(orden) || orden < 0 || orden > 2147483647)) ||
        ['dias', 'tipo_dias', 'fundamento_legal', 'vigente_desde', 'vigente_hasta', 'activo']
            .some(campo => req.body?.[campo] !== undefined)) {
        return responderError(res, 400, 'Datos de catalogo invalidos. Usa las rutas de terminos legales y estado para modificar vigencia o activacion.');
    }
    try {
        const [result] = await pool.execute(
            `UPDATE tipos_tramite SET codigo = ?, nombre = ?, categoria_general = ?,
                orden = COALESCE(?, orden), requiere_respuesta = COALESCE(?, requiere_respuesta) WHERE id = ?`,
            [codigo, nombre.trim(), categoria_general, orden ?? null,
                reglaRespuesta === undefined ? null : Number(reglaRespuesta), id]
        );
        if (!result.affectedRows) return responderError(res, 404, 'Tipo de tramite no encontrado.');
        return res.json({
            success: true, tipo_tramite: { id, codigo, nombre: nombre.trim(), categoria_general },
            message: 'Tipo de tramite actualizado sin alterar los terminos aplicados.'
        });
    } catch (error) { next(error); }
});

app.patch('/api/tipos-tramite/:id/estado', protegerAdministracion, async (req, res, next) => {
    const id = Number(req.params.id);
    const activo = req.body?.activo;
    if (!Number.isSafeInteger(id) || id < 1 || (activo !== 0 && activo !== 1)) {
        return responderError(res, 400, 'Indica un ID valido y activo como 0 o 1.');
    }
    try {
        const [result] = await pool.execute('UPDATE tipos_tramite SET activo = ? WHERE id = ?', [activo, id]);
        if (!result.affectedRows) return responderError(res, 404, 'Tipo de tramite no encontrado.');
        return res.json({
            success: true, tipo_tramite: { id, activo },
            message: activo === 1 ? 'Tipo de tramite activado.' : 'Tipo de tramite inactivado.'
        });
    } catch (error) { next(error); }
});

app.get('/api/terminos-legales', protegerHistorialTerminos, async (req, res) => {
    try {
        const tipoTramiteId = req.query.tipo_tramite_id
            ? Number(req.query.tipo_tramite_id)
            : null;
        if (tipoTramiteId !== null && (!Number.isInteger(tipoTramiteId) || tipoTramiteId < 1)) {
            return responderError(res, 400, 'tipo_tramite_id debe ser un entero positivo.');
        }

        const esAdministrador = req.usuario?.rol === 'administrador';
        const hoy = obtenerFechaLocal(new Date(), 'hoy');
        const filtroVigencia = esAdministrador
            ? ''
            : `AND l.vigente_desde <= ?
               AND (l.vigente_hasta IS NULL OR l.vigente_hasta >= ?)`;
        const parametros = esAdministrador
            ? [tipoTramiteId, tipoTramiteId]
            : [tipoTramiteId, tipoTramiteId, hoy, hoy];
        const [rows] = await pool.execute(
            `SELECT l.*, t.codigo AS tipo_codigo, t.nombre AS tipo_nombre
             FROM terminos_legales AS l
             JOIN tipos_tramite AS t ON t.id = l.tipo_tramite_id
             WHERE (? IS NULL OR l.tipo_tramite_id = ?)
             ${filtroVigencia}
             ORDER BY l.tipo_tramite_id, l.vigente_desde DESC, l.id DESC`,
            parametros
        );
        return res.json({ success: true, terminos_legales: rows });
    } catch (error) {
        console.error('Error al consultar términos legales:', error);
        return responderError(res, 500, 'Error interno al consultar términos legales.');
    }
});

app.post('/api/tipos-tramite', protegerAdministracion, async (req, res) => {
    const {
        codigo,
        nombre,
        categoria_general,
        dias,
        tipo_dias,
        fundamento_legal,
        vigente_desde
    } = req.body || {};
    const reglaRespuesta = req.body?.requiere_respuesta === undefined ? true : req.body.requiere_respuesta;
    const diasNumero = Number(dias);
    const inicio = vigente_desde || obtenerFechaLocal(new Date(), 'vigente_desde');
    if (
        typeof codigo !== 'string' || !/^[a-z0-9_]{2,60}$/.test(codigo) ||
        typeof nombre !== 'string' || !nombre.trim() || nombre.trim().length > 150 ||
        !CATEGORIAS_TRAMITE.has(categoria_general) ||
        typeof reglaRespuesta !== 'boolean' ||
        (reglaRespuesta && (!Number.isInteger(diasNumero) || diasNumero < 1 || diasNumero > 2147483647 ||
        !['habiles', 'calendario'].includes(tipo_dias) ||
        typeof fundamento_legal !== 'string' || !fundamento_legal.trim() || fundamento_legal.trim().length > 500 ||
        !esFechaISO(inicio)))
    ) {
        return responderError(
            res,
            400,
            'Datos inválidos: revisa código, nombre, categoría, término, tipo de días, fundamento y vigencia.'
        );
    }

    let connection;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        if (!await revalidarCuentaParaCommit(connection, req.usuario.id)) {
            throw Object.assign(new Error('La cuenta o su dependencia ya no esta activa.'), { status: 403 });
        }
        const [result] = await connection.execute(
            `INSERT INTO tipos_tramite (codigo, nombre, categoria_general, requiere_respuesta)
             VALUES (?, ?, ?, ?)`,
            [codigo, nombre.trim(), categoria_general, Number(reglaRespuesta)]
        );
        if (reglaRespuesta) await connection.execute(
            `INSERT INTO terminos_legales
                (tipo_tramite_id, dias, tipo_dias, fundamento_legal, vigente_desde)
             VALUES (?, ?, ?, ?, ?)`,
            [result.insertId, diasNumero, tipo_dias, fundamento_legal.trim(), inicio]
        );
        await connection.commit();
        return res.status(201).json({
            success: true,
            tipo_tramite_id: result.insertId,
            message: reglaRespuesta ? 'Tipo de trámite y término inicial creados.' : 'Tipo de trámite sin respuesta creado.'
        });
    } catch (error) {
        ({ connection, error } = await revertirTrasError(connection, error));
        if (error.status === 403) return responderError(res, 403, error.message);
        if (error.code === 'ER_DUP_ENTRY') {
            return responderError(res, 409, 'Ya existe un tipo de trámite con ese código o nombre.');
        }
        console.error('Error al crear tipo de trámite:', error);
        return responderError(res, 500, 'Error interno al crear el tipo de trámite.');
    } finally {
        if (connection) connection.release();
    }
});

app.post('/api/terminos-legales', protegerAdministracion, async (req, res) => {
    const { tipo_tramite_id, dias, tipo_dias, fundamento_legal, vigente_desde } = req.body || {};
    const tipoId = Number(tipo_tramite_id);
    const diasNumero = Number(dias);
    const inicio = vigente_desde || obtenerFechaLocal(new Date(), 'vigente_desde');
    const hoy = obtenerFechaLocal(new Date(), 'hoy');
    if (
        !Number.isSafeInteger(tipoId) || tipoId < 1 ||
        !Number.isInteger(diasNumero) || diasNumero < 1 || diasNumero > 2147483647 ||
        !['habiles', 'calendario'].includes(tipo_dias) ||
        typeof fundamento_legal !== 'string' || !fundamento_legal.trim() || fundamento_legal.trim().length > 500 ||
        !esFechaISO(inicio) || inicio < hoy
    ) {
        return responderError(
            res,
            400,
            'Datos inválidos. El término debe ser positivo, tener fundamento y una vigencia desde hoy o posterior.'
        );
    }

    let connection;
    let reversionIntentada = false;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        if (!await revalidarCuentaParaCommit(connection, req.usuario.id)) {
            reversionIntentada = true;
            await connection.rollback();
            return responderError(res, 403, 'La cuenta o su dependencia ya no esta activa.');
        }
        const [tipos] = await connection.execute(
            'SELECT id FROM tipos_tramite WHERE id = ? AND activo = TRUE FOR UPDATE',
            [tipoId]
        );
        if (tipos.length === 0) {
            reversionIntentada = true;
            await connection.rollback();
            return responderError(res, 404, 'No existe un tipo de trámite activo con ese identificador.');
        }

        const [conflictos] = await connection.execute(
            `SELECT id FROM terminos_legales
             WHERE tipo_tramite_id = ? AND vigente_desde >= ? LIMIT 1`,
            [tipoId, inicio]
        );
        if (conflictos.length > 0) {
            reversionIntentada = true;
            await connection.rollback();
            return responderError(
                res,
                409,
                'Ya hay un término configurado desde esa fecha o una fecha posterior; revisa el historial de vigencias.'
            );
        }

        await connection.execute(
            `UPDATE terminos_legales
             SET vigente_hasta = DATE_SUB(?, INTERVAL 1 DAY)
             WHERE tipo_tramite_id = ?
               AND vigente_desde < ?
               AND (vigente_hasta IS NULL OR vigente_hasta >= ?)`,
            [inicio, tipoId, inicio, inicio]
        );
        const [result] = await connection.execute(
            `INSERT INTO terminos_legales
                (tipo_tramite_id, dias, tipo_dias, fundamento_legal, vigente_desde)
             VALUES (?, ?, ?, ?, ?)`,
            [tipoId, diasNumero, tipo_dias, fundamento_legal.trim(), inicio]
        );
        await connection.commit();
        return res.status(201).json({
            success: true,
            termino_legal_id: result.insertId,
            message: 'Nuevo término registrado sin alterar los términos ya aplicados a radicados.'
        });
    } catch (error) {
        ({ connection, error } = await revertirTrasError(connection, error, reversionIntentada));
        console.error('Error al crear versión del término legal:', error);
        return responderError(res, 500, 'Error interno al actualizar el término legal.');
    } finally {
        if (connection) connection.release();
    }
});

// Ruta para obtener los radicados con el semáforo calculado
app.get('/api/radicados', async (req, res) => {
    if (req.query.pagina !== undefined) {
        let opciones;
        try {
            opciones = opcionesConsulta(req.query);
        } catch (error) {
            if (error instanceof TypeError || error.code === 'PAGINACION_EXCESIVA') {
                return responderError(res, error.status || 400, error.message);
            }
            throw error;
        }
        const errorAlcance = validarAlcanceDependencia(req.usuario, opciones);
        if (errorAlcance) {
            return responderError(res, errorAlcance.statusCode, errorAlcance.message);
        }
        if (opciones.vista === 'generados' && req.usuario.rol !== 'funcionario') {
            return responderError(res, 403, 'Solo los funcionarios pueden consultar los radicados internos de origen de su dependencia.');
        }
        if (opciones.presentacion === 'agrupada' && req.usuario.rol === 'funcionario') {
            return responderError(res, 403, 'La presentación agrupada está disponible para Ventanilla y Administrador.');
        }
        try {
            return res.json(await consultarPagina(pool, req.usuario, opciones));
        } catch (error) {
            if (error.code === 'CONSULTA_EXCESIVA') {
                return responderError(res, error.statusCode, error.message);
            }
            console.error('Error al consultar pagina de radicados:', error);
            return responderError(res, 500, 'Error interno al obtener los radicados.');
        }
    }
    return responderError(res, 422, 'La consulta requiere el parámetro pagina.');
});

app.patch(
    '/api/radicados/:numero_radicado/dependencia-responsable',
    permitirRoles('administrador', 'ventanilla'),
    autorizarGestionRadicado,
    async (req, res) => {
        const idResponsable = Number(req.body?.dependencia_responsable_id);
        if (!Number.isSafeInteger(idResponsable) || idResponsable < 1) {
            return responderError(res, 400, 'dependencia_responsable_id debe ser un entero positivo.');
        }
        let connection;
        try {
            connection = await pool.getConnection();
            await connection.beginTransaction();
            if (!await revalidarCuentaParaCommit(connection, req.usuario.id)) {
                await connection.rollback();
                return responderError(res, 403, 'La cuenta o su dependencia ya no esta activa.');
            }
            const [radicados] = await connection.execute(
                `SELECT r.numero_radicado, r.tipo_comunicacion, r.destino_todas_dependencias,
                        r.requiere_respuesta, r.dependencia_responsable_id,
                        EXISTS (SELECT 1 FROM respuestas_radicado rr WHERE rr.numero_radicado = r.numero_radicado) AS tiene_respuesta
                 FROM radicados r WHERE r.numero_radicado = ? FOR UPDATE`,
                [req.params.numero_radicado]
            );
            if (!radicados.length) {
                await connection.rollback();
                return responderError(res, 404, 'Radicado no encontrado.');
            }
            const radicado = radicados[0];
            if (!esGlobalConRespuesta(radicado)) {
                await connection.rollback();
                return responderError(res, 409, 'Solo los globales con respuesta única tienen responsable corregible.');
            }
            if (radicado.tiene_respuesta) {
                await connection.rollback();
                return responderError(res, 409, 'La dependencia responsable queda bloqueada después de registrar la respuesta.');
            }
            const [dependenciasResponsables] = await connection.execute(
                'SELECT id, nombre FROM dependencias WHERE id = ? AND activo = 1', [idResponsable]
            );
            if (!dependenciasResponsables.length) {
                await connection.rollback();
                return responderError(res, 422, 'La dependencia responsable debe estar activa.');
            }
            await connection.execute(
                'UPDATE radicados SET dependencia_responsable_id = ? WHERE numero_radicado = ?',
                [idResponsable, req.params.numero_radicado]
            );
            await registrarEventoRadicado(connection, req, {
                numeroRadicado: req.params.numero_radicado,
                tipo: 'dependencia_responsable_corregida',
                valorAnterior: radicado.dependencia_responsable_id == null ? null : String(radicado.dependencia_responsable_id),
                valorNuevo: String(idResponsable),
                dependenciaId: idResponsable,
                dependenciaNombre: dependenciasResponsables[0].nombre,
                 motivo: 'Se corrigió la dependencia responsable del global antes de su respuesta.'
            });
            await connection.commit();
            return res.json({ success: true, dependencia_responsable_id: idResponsable, dependencia_responsable: dependenciasResponsables[0].nombre });
        } catch (error) {
            if (connection) await connection.rollback().catch(() => {});
            console.error('Error al corregir dependencia responsable:', error);
            return responderError(res, 500, 'No se pudo corregir la dependencia responsable.');
        } finally {
            if (connection) connection.release();
        }
    }
);

app.get('/api/radicados/:numero_radicado/seguimiento-global', autorizarRadicado, async (req, res) => {
    try {
        const [radicados] = await pool.execute(
            `SELECT r.numero_radicado, r.tipo_comunicacion, r.requiere_respuesta,
                    r.destino_todas_dependencias, r.estado, r.dependencia_responsable_id,
                    dresp.nombre AS dependencia_responsable,
                    EXISTS (SELECT 1 FROM respuestas_radicado rr WHERE rr.numero_radicado = r.numero_radicado) AS respuesta_disponible
             FROM radicados r
             LEFT JOIN dependencias dresp ON dresp.id = r.dependencia_responsable_id
             WHERE r.numero_radicado = ?`, [req.params.numero_radicado]
        );
        if (!radicados.length || !radicados[0].destino_todas_dependencias) return responderError(res, 404, 'El radicado no tiene seguimiento global.');
        const esFuncionario = req.usuario.rol === 'funcionario';
        const [asignaciones] = await pool.execute(
            `SELECT rd.id AS radicado_dependencia_id, rd.dependencia_id,
                    d.nombre AS dependencia_nombre, rd.estado,
                    rd.fecha_respuesta, rd.fecha_enterado
              FROM radicado_dependencias rd JOIN dependencias d ON d.id = rd.dependencia_id
              WHERE rd.numero_radicado = ?
                AND (? IS NULL OR rd.dependencia_id = ?)
              ORDER BY d.nombre`,
            [req.params.numero_radicado, esFuncionario ? req.usuario.dependencia_id : null,
                esFuncionario ? req.usuario.dependencia_id : null]
        );
        if (esFuncionario && !asignaciones.length) {
            return responderError(res, 404, 'Radicado no encontrado o fuera de tu dependencia.');
        }
        const resumen = esFuncionario
            ? {
                alcance: 'propio',
                estado_global: radicados[0].estado,
                respuesta_disponible: Boolean(Number(radicados[0].respuesta_disponible))
            }
            : { ...resumirAsignaciones(asignaciones, radicados[0]), alcance: 'global' };
        const radicado = esFuncionario
            ? (({ dependencia_responsable_id, dependencia_responsable, ...visible }) => visible)(radicados[0])
            : radicados[0];
        return res.json({ success: true, radicado, asignaciones, resumen,
            contenido_respuesta_visible: puedeVerContenidoGlobal({
                rol: req.usuario.rol, dependenciaId: req.usuario.dependencia_id,
                responsableId: radicados[0].dependencia_responsable_id
            }) });
    } catch (error) {
        console.error('Error al consultar seguimiento global:', error);
        return responderError(res, 500, 'No se pudo consultar el seguimiento global.');
    }
});

app.get('/api/alertas', async (req, res) => {
    if (req.query.pagina !== undefined) {
        let opciones;
        let dependenciaId = null;
        const dependenciaNombre = req.query.dependencia;
        try {
            opciones = opcionesConsulta(req.query);
            if (dependenciaNombre !== undefined &&
                (typeof dependenciaNombre !== 'string' || !dependenciaNombre.trim())) {
                throw new TypeError('dependencia debe ser un texto no vacío.');
            }
            if (req.query.dependencia_id !== undefined &&
                (typeof req.query.dependencia_id !== 'string' ||
                    !/^[1-9]\d*$/.test(req.query.dependencia_id) ||
                    !Number.isSafeInteger(Number(req.query.dependencia_id)))) {
                throw new TypeError('dependencia_id debe ser un entero positivo.');
            }
            if (req.query.dependencia_id !== undefined) dependenciaId = Number(req.query.dependencia_id);
            if (req.usuario.rol === 'funcionario') {
                if (dependenciaNombre !== undefined &&
                    dependenciaNombre.trim() !== req.usuario.dependencia_nombre) {
                    return responderError(res, 403, 'Solo puedes consultar alertas de tu dependencia.');
                }
                if (dependenciaId === null && dependenciaNombre !== undefined) {
                    dependenciaId = req.usuario.dependencia_id;
                }
                if (dependenciaId === null) {
                    throw new TypeError('dependencia_id debe ser un entero positivo.');
                }
            } else if (dependenciaId === null && dependenciaNombre !== undefined) {
                const [dependencias] = await pool.execute(
                    'SELECT id FROM dependencias WHERE nombre = ? AND activo = 1',
                    [dependenciaNombre.trim()]
                );
                if (!dependencias.length) {
                    return responderError(res, 400, 'La dependencia no existe o está inactiva.');
                }
                dependenciaId = Number(dependencias[0].id);
            }
        } catch (error) {
            if (error instanceof TypeError || error.code === 'PAGINACION_EXCESIVA') {
                return responderError(res, error.status || 400, error.message);
            }
            throw error;
        }
        const errorAlcance = validarAlcanceDependencia(req.usuario, opciones);
        if (errorAlcance) {
            return responderError(res, errorAlcance.statusCode, errorAlcance.message);
        }
        if (req.usuario.rol === 'funcionario' && dependenciaId !== req.usuario.dependencia_id) {
            return responderError(res, 403, 'Solo puedes consultar alertas de tu dependencia.');
        }
        try {
            return res.json(await consultarPagina(pool, req.usuario, opciones, dependenciaId, true));
        } catch (error) {
            if (error.code === 'CONSULTA_EXCESIVA') {
                return responderError(res, error.statusCode, error.message);
            }
            console.error('Error al consultar pagina de alertas:', error);
            return responderError(res, 500, 'Error interno al consultar alertas.');
        }
    }
    return responderError(res, 422, 'La consulta requiere el parámetro pagina.');
});

app.get('/api/radicados/:numero_radicado/historial', autorizarRadicado, async (req, res) => {
    const limite = req.query.limite === undefined ? 25 : Number(req.query.limite);
    const cursor = req.query.cursor === undefined ? null : Number(req.query.cursor);
    if (!Number.isSafeInteger(limite) || limite < 1 || limite > 100 ||
        (cursor !== null && (!Number.isSafeInteger(cursor) || cursor < 1))) {
        return responderError(res, 400, 'limite debe ser de 1 a 100 y cursor debe ser un entero positivo.');
    }
    try {
        let radicadoDependenciaVisible = null;
        if (req.usuario.rol === 'funcionario') {
            const [alcance] = await pool.execute(
                `SELECT r.destino_todas_dependencias, rd.id AS radicado_dependencia_id
                 FROM radicados r
                 LEFT JOIN radicado_dependencias rd
                   ON rd.numero_radicado = r.numero_radicado
                  AND rd.dependencia_id = ?
                 WHERE r.numero_radicado = ?`,
                [req.usuario.dependencia_id, req.params.numero_radicado]
            );
            if (!alcance.length) return responderError(res, 404, 'Radicado no encontrado o fuera de tu dependencia.');
            if (Number(alcance[0].destino_todas_dependencias) === 1) {
                radicadoDependenciaVisible = alcance[0].radicado_dependencia_id;
                if (!radicadoDependenciaVisible) {
                    return responderError(res, 404, 'Radicado no encontrado o fuera de tu dependencia.');
                }
            }
        }
        const filtroAsignacion = radicadoDependenciaVisible
            ? ' AND h.radicado_dependencia_id = ?'
            : '';
        const [rows] = await pool.execute(
            `SELECT id, campo_modificado, valor_anterior, valor_nuevo, usuario, motivo,
                    creado_en, event_type, actor_id, actor_name, actor_role, dependencia_id,
                    dependencia_nombre, radicado_dependencia_id, ocurrido_en_utc
             FROM historial_radicado h
             WHERE numero_radicado = ? AND (? IS NULL OR id < ?)
               ${filtroAsignacion}
             ORDER BY id DESC
             LIMIT ?`,
            [req.params.numero_radicado, cursor, cursor,
                ...(radicadoDependenciaVisible ? [radicadoDependenciaVisible] : []), limite + 1]
        );
        const hasMore = rows.length > limite;
        const historial = hasMore ? rows.slice(0, limite) : rows;
        return res.json({
            success: true,
            historial,
            next_cursor: hasMore ? historial.at(-1).id : null,
            has_more: hasMore
        });
    } catch (error) {
        console.error('Error al consultar el historial del radicado:', error);
        return responderError(res, 500, 'Error interno al consultar el historial.');
    }
});

app.get('/api/radicados/:numero_radicado/documentos', autorizarRadicado, async (req, res) => {
    try {
        const [documentos] = await pool.execute(
            `SELECT id, nombre_archivo, ruta_archivo, tipo_mime, tamano_bytes
             FROM documentos_radicado WHERE numero_radicado = ? ORDER BY id`,
            [req.params.numero_radicado]
        );
        return res.json({ success: true, documentos });
    } catch (error) {
        console.error('Error al consultar documentos del radicado:', error);
        return responderError(res, 500, 'Error interno al consultar los documentos.');
    }
});

async function resolverConsultaRespuesta(req, res, next) {
    try {
        const [radicados] = await pool.execute(
            `SELECT destino_todas_dependencias, dependencia_destino, tipo_comunicacion,
                    requiere_respuesta, dependencia_responsable_id
             FROM radicados WHERE numero_radicado = ?`,
            [req.params.numero_radicado]
        );
        if (!radicados.length) return responderError(res, 404, 'Radicado no encontrado.');
        const solicitado = req.query.radicado_dependencia_id;
        if (solicitado !== undefined &&
            (typeof solicitado !== 'string' || !/^[1-9]\d*$/.test(solicitado) ||
                !Number.isSafeInteger(Number(solicitado)))) {
            return responderError(res, 400, 'La asignación debe ser un entero positivo.');
        }
        let idAsignacion = null;
        let dependenciaResponsable = radicados[0].dependencia_destino;
        const globalConRespuesta = esGlobalConRespuesta(radicados[0]);
        let contenidoVisible = true;
        if (radicados[0].destino_todas_dependencias) {
            let asignaciones;
            if (globalConRespuesta) {
                [asignaciones] = await pool.execute(
                    `SELECT rd.id, rd.dependencia_id, d.nombre
                     FROM radicado_dependencias rd
                     LEFT JOIN dependencias d ON d.id = rd.dependencia_id
                     WHERE rd.numero_radicado = ? AND rd.dependencia_id = ?`,
                    [req.params.numero_radicado, radicados[0].dependencia_responsable_id]
                );
                contenidoVisible = puedeVerContenidoGlobal({
                    rol: req.usuario.rol, dependenciaId: req.usuario.dependencia_id,
                    responsableId: radicados[0].dependencia_responsable_id
                });
                if (solicitado !== undefined && (!asignaciones.length || String(asignaciones[0].id) !== solicitado)) {
                    return responderError(res, 403, 'La respuesta global solo puede consultarse en la dependencia responsable.');
                }
            } else if (req.usuario.rol === 'funcionario') {
                [asignaciones] = await pool.execute(
                    `SELECT rd.id, d.nombre FROM radicado_dependencias rd
                     LEFT JOIN dependencias d ON d.id = rd.dependencia_id
                     WHERE rd.numero_radicado = ? AND rd.dependencia_id = ?`,
                    [req.params.numero_radicado, req.usuario.dependencia_id]
                );
            } else {
                if (solicitado === undefined) {
                    return responderError(res, 400, 'Selecciona la dependencia de seguimiento para consultar la respuesta.');
                }
                [asignaciones] = await pool.execute(
                    `SELECT rd.id, d.nombre FROM radicado_dependencias rd
                     LEFT JOIN dependencias d ON d.id = rd.dependencia_id
                     WHERE rd.numero_radicado = ? AND rd.id = ?`,
                    [req.params.numero_radicado, Number(solicitado)]
                );
            }
            if (!asignaciones.length ||
                (solicitado !== undefined && String(asignaciones[0].id) !== solicitado)) {
                return responderError(res, 404, 'Asignación no encontrada o fuera de tu dependencia.');
            }
            idAsignacion = asignaciones[0].id;
            dependenciaResponsable = asignaciones[0].nombre;
        } else if (solicitado !== undefined) {
            return responderError(res, 400, 'Este radicado no tiene seguimiento global.');
        }
        res.locals.consultaRespuesta = { idAsignacion, dependenciaResponsable, contenidoVisible };
        return next();
    } catch (error) {
        console.error('Error al resolver la dependencia de respuesta:', error);
        return responderError(res, 500, 'No se pudo consultar la dependencia de respuesta.');
    }
}

app.get('/api/radicados/:numero_radicado/respuesta/resumen', autorizarRadicado, resolverConsultaRespuesta, async (req, res) => {
    try {
        const { idAsignacion, dependenciaResponsable, contenidoVisible } = res.locals.consultaRespuesta;
        const [respuestas] = await pool.execute(
            `SELECT rr.id, rr.fecha_envio, u.nombre AS funcionario_nombre
             FROM respuestas_radicado rr
             LEFT JOIN usuarios u ON u.id = rr.usuario_id
             WHERE rr.numero_radicado = ?
               AND ((? IS NOT NULL AND rr.radicado_dependencia_id = ?) OR
                    (? IS NULL AND rr.radicado_dependencia_id IS NULL))
             ORDER BY rr.id DESC LIMIT 1`,
             [req.params.numero_radicado, idAsignacion, idAsignacion, idAsignacion]
        );
        const respuesta = respuestas[0];
        if (!contenidoVisible) {
            return res.json({
                success: true,
                respuesta: respuesta ? { disponible: true } : null
            });
        }
        return res.json({ success: true, respuesta: respuesta ? {
            funcionario_nombre: respuesta.funcionario_nombre,
            dependencia_responsable: dependenciaResponsable,
            fecha_envio: respuesta.fecha_envio
        } : null });
    } catch (error) {
        console.error('Error al consultar resumen de respuesta:', error);
        return responderError(res, 500, 'No se pudo consultar el resumen de respuesta.');
    }
});

// Ventanilla puede consultar la respuesta para orientar al ciudadano;
// autorizarRadicado mantiene a los funcionarios limitados a su dependencia.
app.get('/api/radicados/:numero_radicado/respuesta', autorizarRadicado, resolverConsultaRespuesta, async (req, res) => {
    try {
        const { idAsignacion, dependenciaResponsable, contenidoVisible } = res.locals.consultaRespuesta;
        if (!contenidoVisible) return responderError(res, 403, 'La respuesta existe, pero su contenido solo está disponible para Ventanilla, Administrador y la dependencia responsable.');
        const [respuestas] = await pool.execute(
            `SELECT rr.id, rr.numero_radicado, rr.numero_radicado_respuesta,
                    rr.contenido, rr.plantilla,
                    rr.fecha_envio, u.nombre AS funcionario_nombre,
                    rd.dependencia_id AS seguimiento_dependencia_id,
                    pp.accion AS publicacion_portal_estado,
                    pp.actor_id AS publicacion_portal_actor_id,
                    pp.actor_nombre AS publicacion_portal_actor_nombre,
                    pp.actor_rol AS publicacion_portal_actor_rol,
                    pp.ocurrido_en_utc AS publicacion_portal_fecha_utc,
                    (SELECT MIN(ew.fecha_acuse_utc) FROM entregas_web_ciudadano ew
                     WHERE ew.respuesta_id=rr.id) AS portal_acuse_confirmado_en
              FROM respuestas_radicado rr
              LEFT JOIN usuarios u ON u.id = rr.usuario_id
              LEFT JOIN radicado_dependencias rd ON rd.id = rr.radicado_dependencia_id
              LEFT JOIN publicaciones_portal_respuesta pp ON pp.id=(
                SELECT pp2.id FROM publicaciones_portal_respuesta pp2
                WHERE pp2.respuesta_id=rr.id ORDER BY pp2.id DESC LIMIT 1
              )
              WHERE rr.numero_radicado = ?
               AND ((? IS NOT NULL AND rr.radicado_dependencia_id = ?) OR
                    (? IS NULL AND rr.radicado_dependencia_id IS NULL))
             LIMIT 1`,
            [req.params.numero_radicado, idAsignacion, idAsignacion, idAsignacion]
        );
        if (!respuestas.length) {
            return responderError(res, 404, 'Este radicado todavía no tiene una respuesta institucional.');
        }
        const respuesta = respuestas[0];
        const [documentos] = await pool.execute(
            `SELECT id, nombre_archivo, ruta_archivo, tamano_bytes
             FROM documentos_respuesta WHERE respuesta_id = ? ORDER BY id`,
            [respuesta.id]
        );
        return res.json({ success: true, respuesta: {
            ...respuesta, dependencia_responsable: dependenciaResponsable, documentos
        } });
    } catch (error) {
        console.error('Error al consultar respuesta institucional:', error);
        return responderError(res, 500, 'No se pudo consultar la respuesta institucional.');
    }
});

app.post(
    '/api/radicados/:numero_radicado/ampliaciones',
    protegerAdministracion,
    async (req, res) => {
        const { motivo, fundamento_legal, fecha_limite_nueva } = req.body;
        if (
            typeof motivo !== 'string' || !motivo.trim() ||
            typeof fundamento_legal !== 'string' || !fundamento_legal.trim() ||
            !esFechaISO(fecha_limite_nueva)
        ) {
            return responderError(
                res,
                400,
                'Indica un motivo, el fundamento legal y una fecha límite nueva válida.'
            );
        }

        let connection;
        let reversionIntentada = false;
        try {
            connection = await pool.getConnection();
            await connection.beginTransaction();
            if (!await revalidarCuentaParaCommit(connection, req.usuario.id)) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 403, 'La cuenta o su dependencia ya no esta activa.');
            }
            const [radicados] = await connection.execute(
                `SELECT r.estado, rt.fecha_limite_actual, r.requiere_respuesta
                 FROM radicados AS r
                 JOIN radicado_terminos AS rt ON rt.numero_radicado = r.numero_radicado
                 WHERE r.numero_radicado = ? FOR UPDATE`,
                [req.params.numero_radicado]
            );
            if (radicados.length === 0) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 404, 'No se encontró el radicado o no tiene término aplicado.');
            }

            const radicado = radicados[0];
            if (!requiereRespuesta(radicado)) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 409, 'Este radicado no requiere respuesta ni ampliación de plazo.');
            }
            const fechaLimiteAnterior = obtenerFechaLocal(
                radicado.fecha_limite_actual,
                'fecha_limite_actual'
            );
            const hoy = obtenerFechaLocal(new Date(), 'fecha actual');
            if (String(radicado.estado || '').trim().toLowerCase() === 'respondido') {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 409, 'No se puede ampliar un radicado que ya fue respondido.');
            }
            if (hoy > fechaLimiteAnterior) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 409, 'La ampliación debe registrarse antes del vencimiento.');
            }
            if (fecha_limite_nueva <= fechaLimiteAnterior) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 400, 'La nueva fecha límite debe ser posterior a la vigente.');
            }

            await connection.execute(
                `INSERT INTO ampliaciones_termino
                    (numero_radicado, fecha_limite_anterior, fecha_limite_nueva, motivo, fundamento_legal)
                 VALUES (?, ?, ?, ?, ?)`,
                [
                    req.params.numero_radicado,
                    fechaLimiteAnterior,
                    fecha_limite_nueva,
                    motivo.trim(),
                    fundamento_legal.trim()
                ]
            );
            await connection.execute(
                `UPDATE radicado_terminos
                 SET fecha_limite_actual = ?
                 WHERE numero_radicado = ?`,
                [fecha_limite_nueva, req.params.numero_radicado]
            );
            await registrarEventoRadicado(connection, req, {
                numeroRadicado: req.params.numero_radicado,
                tipo: 'termino_ampliado',
                valorAnterior: fechaLimiteAnterior,
                valorNuevo: fecha_limite_nueva,
                motivo: `${motivo.trim()} | ${fundamento_legal.trim()}`
            });
            await connection.commit();
            return res.json({
                success: true,
                fecha_limite_anterior: fechaLimiteAnterior,
                fecha_limite_actual: fecha_limite_nueva,
                message: 'Ampliación registrada. Verifica que se cumplan los requisitos legales aplicables.'
            });
        } catch (error) {
            let errorRegistro = error;
            if (connection) {
                if (reversionIntentada) {
                    connection.destroy();
                    connection = undefined;
                } else {
                    try {
                        await connection.rollback();
                    } catch (rollbackError) {
                        errorRegistro = new AggregateError(
                            [error, rollbackError],
                            'Error al registrar la ampliacion y revertir la transaccion.'
                        );
                        connection.destroy();
                        connection = undefined;
                    }
                }
            }
            console.error('Error al registrar ampliación de término:', errorRegistro);
            return responderError(res, 500, 'Error interno al registrar la ampliación.');
        } finally {
            if (connection) connection.release();
        }
    }
);

// Ruta para actualizar el estado de un radicado
app.post(
    '/api/radicados/:numero_radicado/respuesta',
    permitirRoles('administrador', 'funcionario'),
    recibirArchivosRespuesta,
    async (req, res) => {
        const numeroRadicado = req.params.numero_radicado;
        const contenido = typeof req.body.contenido === 'string' ? req.body.contenido.trim() : '';
        const plantilla = typeof req.body.plantilla === 'string' ? req.body.plantilla.trim() : '';
        if (contenido.length < 10 || contenido.length > 10000) {
            (req.files || []).forEach(eliminarArchivoSubido);
            return responderError(res, 400, 'La respuesta debe tener entre 10 y 10.000 caracteres.');
        }
        if (!req.files?.length) {
            return responderError(res, 400, 'Adjunta al menos un archivo PDF.');
        }
        // El Administrador responde solo como excepción y debe justificarla (FEAT-117).
        const esExcepcion = req.usuario.rol === 'administrador';
        const motivoExcepcion = esExcepcion && typeof req.body.motivo_excepcion === 'string'
            ? req.body.motivo_excepcion.replace(/\r\n/g, '\n').trim() : '';
        let connection;
        let reversionIntentada = false;
        try {
            for (const archivo of req.files || []) {
                const errorPdf = await validarArchivoPdf(archivo);
                if (errorPdf) {
                    (req.files || []).forEach(eliminarArchivoSubido);
                    return responderError(res, 400, errorPdf);
                }
            }
            connection = await pool.getConnection();
            // Guardamos respuesta, PDFs, cambio de estado y fecha en una sola
            // transacción: si una parte falla, no queda una respuesta incompleta.
            await connection.beginTransaction();
            if (!await revalidarCuentaParaCommit(connection, req.usuario.id)) {
                reversionIntentada = true;
                await connection.rollback();
                (req.files || []).forEach(eliminarArchivoSubido);
                return responderError(res, 403, 'La cuenta o su dependencia ya no esta activa.');
            }
            const filtro = filtroDependencia(req.usuario, 'r');
            const [radicados] = await connection.execute(
                `SELECT r.estado, r.destino_todas_dependencias, r.requiere_respuesta,
                        r.dependencia_destino_id, r.dependencia_destino, r.tipo_comunicacion,
                        r.dependencia_remitente_id, r.dependencia_responsable_id FROM radicados r
                 WHERE r.numero_radicado = ? AND ${filtro.sql} FOR UPDATE`,
                [numeroRadicado, ...filtro.valores]
            );
            if (!radicados.length) {
                reversionIntentada = true;
                await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                return responderError(res, 404, 'Radicado no encontrado o fuera de tu dependencia.');
            }
            if (internaIndividual(radicados[0]) && (req.usuario.rol !== 'funcionario' ||
                req.usuario.dependencia_id !== radicados[0].dependencia_destino_id)) {
                reversionIntentada = true;
                await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                return responderError(res, 403, 'Solo la dependencia responsable puede responder este radicado interno.');
            }
            if (!requiereRespuesta(radicados[0])) {
                reversionIntentada = true;
                await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                return responderError(res, 409, 'Este radicado no requiere respuesta. Confirma su revisión como Enterado.');
            }
            let idAsignacion = null;
            let estadoActual = radicados[0].estado;
            let dependenciaEventoId = radicados[0].dependencia_destino_id ?? null;
            let dependenciaEventoNombre = radicados[0].dependencia_destino ?? null;
            if (radicados[0].destino_todas_dependencias) {
                let dependenciaObjetivo = req.usuario.dependencia_id;
                const globalConRespuesta = esGlobalConRespuesta(radicados[0]);
                if (globalConRespuesta) {
                    if (req.usuario.rol === 'funcionario' && Number(req.usuario.dependencia_id) !== Number(radicados[0].dependencia_responsable_id)) {
                        reversionIntentada = true;
                        await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                        return responderError(res, 403, 'Solo la dependencia responsable puede responder este global.');
                    }
                    dependenciaObjetivo = Number(radicados[0].dependencia_responsable_id);
                    if (!Number.isSafeInteger(dependenciaObjetivo) || dependenciaObjetivo < 1) {
                        reversionIntentada = true;
                        await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                        return responderError(res, 409, 'Este global externo no tiene una dependencia responsable configurada.');
                    }
                    const idSolicitado = req.body.radicado_dependencia_id === undefined
                        ? null : Number(req.body.radicado_dependencia_id);
                    const [objetivos] = await connection.execute(
                        `SELECT rd.id, rd.estado, rd.dependencia_id, d.nombre AS dependencia_nombre
                         FROM radicado_dependencias rd JOIN dependencias d ON d.id = rd.dependencia_id
                         WHERE rd.numero_radicado = ? AND rd.dependencia_id = ? FOR UPDATE`,
                        [numeroRadicado, dependenciaObjetivo]
                    );
                    if (!objetivos.length || (idSolicitado !== null && objetivos[0].id !== idSolicitado)) {
                        reversionIntentada = true;
                        await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                        return responderError(res, 404, 'La asignación responsable no existe.');
                    }
                    idAsignacion = objetivos[0].id;
                    estadoActual = objetivos[0].estado;
                    dependenciaEventoId = objetivos[0].dependencia_id;
                    dependenciaEventoNombre = objetivos[0].dependencia_nombre;
                } else if (req.usuario.rol !== 'funcionario') {
                    const idSolicitado = Number(req.body.radicado_dependencia_id);
                    if (!Number.isSafeInteger(idSolicitado) || idSolicitado < 1) {
                        reversionIntentada = true;
                        await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                        return responderError(res, 400, 'Selecciona la dependencia de seguimiento para responder.');
                    }
                    const [objetivos] = await connection.execute(
                        `SELECT rd.id, rd.dependencia_id, rd.estado, d.nombre AS dependencia_nombre
                         FROM radicado_dependencias rd
                         JOIN dependencias d ON d.id = rd.dependencia_id
                         WHERE rd.id = ? AND rd.numero_radicado = ? FOR UPDATE`,
                        [idSolicitado, numeroRadicado]
                    );
                    if (!objetivos.length) {
                        reversionIntentada = true;
                        await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                        return responderError(res, 404, 'La asignación de dependencia no existe.');
                    }
                    idAsignacion = objetivos[0].id;
                    dependenciaObjetivo = objetivos[0].dependencia_id;
                    estadoActual = objetivos[0].estado;
                    dependenciaEventoId = dependenciaObjetivo;
                    dependenciaEventoNombre = objetivos[0].dependencia_nombre;
                } else {
                    const [objetivos] = await connection.execute(
                        `SELECT rd.id, rd.estado, rd.dependencia_id, d.nombre AS dependencia_nombre
                         FROM radicado_dependencias rd
                         JOIN dependencias d ON d.id = rd.dependencia_id
                         WHERE rd.numero_radicado = ? AND rd.dependencia_id = ? FOR UPDATE`,
                        [numeroRadicado, dependenciaObjetivo]
                    );
                    if (!objetivos.length) {
                        reversionIntentada = true;
                        await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                        return responderError(res, 404, 'El radicado no está asignado a tu dependencia.');
                    }
                    idAsignacion = objetivos[0].id;
                    estadoActual = objetivos[0].estado;
                    dependenciaEventoId = objetivos[0].dependencia_id;
                    dependenciaEventoNombre = objetivos[0].dependencia_nombre;
                }
            }
            if (esEstadoFinal(estadoActual)) {
                reversionIntentada = true;
                await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                return responderError(res, 409, 'Este radicado ya fue respondido.');
            }
            if (esExcepcion && (motivoExcepcion.length < 10 || motivoExcepcion.length > 2000)) {
                reversionIntentada = true;
                await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                return responderError(res, 400, 'Indica el motivo por el que respondes en nombre de la dependencia (10 a 2.000 caracteres).');
            }
            if (!idAsignacion) await cancelarTrasladoPendiente(connection, req, numeroRadicado);
            const [existente] = await connection.execute(
                radicados[0].destino_todas_dependencias && esGlobalConRespuesta(radicados[0])
                    ? 'SELECT id FROM respuestas_radicado WHERE numero_radicado = ? LIMIT 1'
                    : idAsignacion
                    ? 'SELECT id FROM respuestas_radicado WHERE radicado_dependencia_id = ? LIMIT 1'
                    : 'SELECT id FROM respuestas_radicado WHERE numero_radicado = ? AND radicado_dependencia_id IS NULL LIMIT 1',
                [radicados[0].destino_todas_dependencias && esGlobalConRespuesta(radicados[0]) ? numeroRadicado : (idAsignacion || numeroRadicado)]
            );
            if (existente.length) {
                reversionIntentada = true;
                await connection.rollback(); (req.files || []).forEach(eliminarArchivoSubido);
                return responderError(res, 409, 'Ya existe una respuesta registrada para este radicado.');
            }
            const esRespuestaExterna = String(radicados[0].tipo_comunicacion || '').trim().toLowerCase() === 'externa';
            const numeroRadicadoRespuesta = esRespuestaExterna
                ? await reservarNumeroRadicadoRespuesta(connection, new Date())
                : null;
            const [resultadoRespuesta] = await connection.execute(
                `INSERT INTO respuestas_radicado
                    (numero_radicado, numero_radicado_respuesta, radicado_dependencia_id,
                     contenido, plantilla, nombre_archivo, ruta_archivo, usuario_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                [numeroRadicado, numeroRadicadoRespuesta, idAsignacion, contenido, plantilla || null,
                    req.files?.[0]?.originalname || null,
                    req.files?.[0] ? `respuestas/${req.files[0].filename}` : null, req.usuario.id]
            );
            const idRespuesta = resultadoRespuesta.insertId;
            await registrarRecepcionInterna(connection, idRespuesta, radicados[0]);
            // Cada PDF queda en su propia fila y relacionado con la respuesta creada.
            for (const archivo of req.files || []) {
                await connection.execute(
                    `INSERT INTO documentos_respuesta (respuesta_id, nombre_archivo, ruta_archivo, tipo_mime, tamano_bytes)
                     VALUES (?, ?, ?, ?, ?)`,
                    [idRespuesta, archivo.originalname, `respuestas/${archivo.filename}`, archivo.mimetype, archivo.size]
                );
            }
            if (idAsignacion) {
                await connection.execute(
                    `UPDATE radicado_dependencias SET estado = 'Respondido',
                     fecha_respuesta = COALESCE(fecha_respuesta, CURRENT_TIMESTAMP) WHERE id = ?`,
                    [idAsignacion]
                );
                if (radicados[0].destino_todas_dependencias && esGlobalConRespuesta(radicados[0])) {
                    // El estado de cada asignación sigue siendo independiente,
                    // pero el radicado padre debe reflejar el flujo global para
                    // que Ventanilla/Administrador puedan consultar y entregar
                    // la respuesta única.
                    await connection.execute(
                        `UPDATE radicados SET estado = 'Respondido'
                         WHERE numero_radicado = ? AND estado NOT IN ('Entregado')`,
                        [numeroRadicado]
                    );
                }
            } else {
                await connection.execute("UPDATE radicados SET estado = 'Respondido' WHERE numero_radicado = ?", [numeroRadicado]);
                await connection.execute(
                    `UPDATE radicado_terminos SET fecha_respuesta = COALESCE(fecha_respuesta, CURRENT_TIMESTAMP) WHERE numero_radicado = ?`,
                    [numeroRadicado]
                );
            }
            await registrarEventoRadicado(connection, req, {
                numeroRadicado,
                tipo: 'respuesta_enviada',
                valorAnterior: estadoActual || 'Recibido',
                valorNuevo: 'Respondido',
                dependenciaId: dependenciaEventoId,
                dependenciaNombre: dependenciaEventoNombre,
                radicadoDependenciaId: idAsignacion,
                motivo: esExcepcion
                    ? `Respuesta registrada por el Administrador en nombre de ${dependenciaEventoNombre || 'la dependencia responsable'}. Motivo: ${motivoExcepcion}`
                    : 'Respuesta institucional enviada.'
            });
            if (req.files?.length) {
                await registrarEventoRadicado(connection, req, {
                    numeroRadicado,
                    tipo: 'documentos_respuesta_adjuntados',
                    dependenciaId: dependenciaEventoId,
                    dependenciaNombre: dependenciaEventoNombre,
                    radicadoDependenciaId: idAsignacion,
                    valorNuevo: String(req.files.length),
                    motivo: `Se adjuntaron ${req.files.length} documento(s) PDF a la respuesta institucional.`
                });
            }
            await connection.commit();
            const fechaRespuesta = new Date().toISOString();
            // La respuesta termina el trámite; devolvemos el semáforo ya recalculado
            // para que la tabla no conserve el valor anterior de React.
            const semaforo = calcularSemaforoBackend({ estado: 'Respondido', fecha_respuesta: fechaRespuesta });
            return res.status(201).json({
                success: true,
                estado: 'Respondido',
                fecha_respuesta: fechaRespuesta,
                numero_radicado_respuesta: numeroRadicadoRespuesta,
                semaforo
            });
        } catch (error) {
            ({ connection, error } = await revertirTrasError(connection, error, reversionIntentada));
            // MySQL no administra los archivos del disco; por eso los borramos
            // manualmente cuando la transacción no se pudo completar.
            (req.files || []).forEach(eliminarArchivoSubido);
            if (error instanceof multer.MulterError) return responderError(res, 400, 'El archivo supera el límite de 10 MB o no se pudo procesar.');
            console.error('Error al registrar respuesta institucional:', error);
            return responderError(res, error.status || 500, error.status ? error.message : 'Error interno al guardar la respuesta.');
        } finally {
            if (connection) connection.release();
        }
    }
);

app.put(
    '/api/radicados/:numero_radicado/estado',
    permitirRoles('administrador', 'funcionario'),
    async (req, res) => {
        const { numero_radicado } = req.params;
        const { estado } = req.body;

        const estadoNuevo = obtenerEstadoEditable(estado);
        if (!estadoNuevo) {
            return responderError(
                res,
                400,
                'Estado inválido. Usa Recibido, En trámite, Pendiente o Enterado. Respondido requiere una respuesta institucional.'
            );
        }

        let connection;
        let reversionIntentada = false;
        try {
            connection = await pool.getConnection();
            await connection.beginTransaction();
            if (!await revalidarCuentaParaCommit(connection, req.usuario.id)) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 403, 'La cuenta o su dependencia ya no esta activa.');
            }
            const filtro = filtroGestionRadicado(req.usuario, 'radicados');
            const [actuales] = await connection.execute(
                `SELECT estado, destino_todas_dependencias, requiere_respuesta,
                        tipo_comunicacion, dependencia_responsable_id,
                        dependencia_destino_id, dependencia_destino
                 FROM radicados
                 WHERE numero_radicado = ? AND ${filtro.sql} FOR UPDATE`,
                [numero_radicado, ...filtro.valores]
            );
            if (actuales.length === 0) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 404, 'Radicado no encontrado o fuera de tu dependencia.');
            }

            let idAsignacion = null;
            let dependenciaAsignacionId = actuales[0].dependencia_destino_id ?? null;
            let estadoAnterior = actuales[0].estado;
            let dependenciaEventoId = actuales[0].dependencia_destino_id ?? null;
            let dependenciaEventoNombre = actuales[0].dependencia_destino ?? null;
            if (actuales[0].destino_todas_dependencias) {
                if (req.usuario.rol === 'funcionario') {
                    const [asignaciones] = await connection.execute(
                        `SELECT rd.id, rd.estado, rd.dependencia_id, d.nombre AS dependencia_nombre
                         FROM radicado_dependencias rd
                         JOIN dependencias d ON d.id = rd.dependencia_id
                         WHERE rd.numero_radicado = ? AND rd.dependencia_id = ? FOR UPDATE`,
                        [numero_radicado, req.usuario.dependencia_id]
                    );
                    if (!asignaciones.length) {
                        reversionIntentada = true;
                        await connection.rollback();
                        return responderError(res, 404, 'El radicado no está asignado a tu dependencia.');
                    }
                    idAsignacion = asignaciones[0].id;
                    dependenciaAsignacionId = asignaciones[0].dependencia_id;
                    estadoAnterior = asignaciones[0].estado;
                    dependenciaEventoId = asignaciones[0].dependencia_id;
                    dependenciaEventoNombre = asignaciones[0].dependencia_nombre;
                } else {
                    const idSolicitado = Number(req.body.radicado_dependencia_id);
                    if (!Number.isSafeInteger(idSolicitado) || idSolicitado < 1) {
                        reversionIntentada = true;
                        await connection.rollback();
                        return responderError(res, 400, 'Selecciona la dependencia de seguimiento para cambiar el estado.');
                    }
                    const [asignaciones] = await connection.execute(
                        `SELECT rd.id, rd.estado, rd.dependencia_id, d.nombre AS dependencia_nombre
                         FROM radicado_dependencias rd
                         JOIN dependencias d ON d.id = rd.dependencia_id
                         WHERE rd.id = ? AND rd.numero_radicado = ? FOR UPDATE`,
                        [idSolicitado, numero_radicado]
                    );
                    if (!asignaciones.length) {
                        reversionIntentada = true;
                        await connection.rollback();
                        return responderError(res, 404, 'La asignación de dependencia no existe.');
                    }
                    idAsignacion = asignaciones[0].id;
                    dependenciaAsignacionId = asignaciones[0].dependencia_id;
                    estadoAnterior = asignaciones[0].estado;
                    dependenciaEventoId = asignaciones[0].dependencia_id;
                    dependenciaEventoNombre = asignaciones[0].dependencia_nombre;
                }
            }
            if (esEstadoFinal(estadoAnterior)) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 409, 'El radicado ya tiene un estado final y no puede reabrirse.');
            }
            if (estadoNuevo === 'Recibido' && obtenerEstadoEditable(estadoAnterior) !== 'Recibido') {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 409, 'No se puede volver a Recibido después de avanzar el estado del radicado.');
            }
            const globalConRespuestaNoResponsable = req.usuario.rol === 'funcionario' &&
                esGlobalConRespuesta(actuales[0]) &&
                Number(dependenciaAsignacionId) !== Number(actuales[0].dependencia_responsable_id);
            if (estadoNuevo === 'Enterado' && requiereRespuesta(actuales[0]) && !globalConRespuestaNoResponsable) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 409, 'Este radicado requiere una respuesta institucional, no puede cerrarse como Enterado.');
            }
            if (globalConRespuestaNoResponsable && !['Recibido', 'Enterado'].includes(estadoNuevo)) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 409, 'Las dependencias no responsables de un global con respuesta solo pueden permanecer en Recibido o pasar a Enterado al abrir el documento.');
            }
            if (req.usuario.rol === 'funcionario' && !requiereRespuesta(actuales[0]) &&
                !['Recibido', 'Enterado'].includes(estadoNuevo)) {
                reversionIntentada = true;
                await connection.rollback();
                return responderError(res, 409, 'Los trámites informativos solo pueden permanecer en Recibido o cerrarse como Enterado.');
            }
            if (estadoNuevo === 'Enterado' && req.usuario.rol !== 'administrador') {
                const [aperturas] = await connection.execute(
                    `SELECT id FROM historial_radicado
                     WHERE numero_radicado = ? AND
                           ((radicado_dependencia_id = ?) OR
                            (radicado_dependencia_id IS NULL AND ? IS NULL))
                       AND event_type = 'documento_original_abierto'
                     LIMIT 1`,
                    [numero_radicado, idAsignacion, idAsignacion]
                );
                if (!aperturas.length) {
                    reversionIntentada = true;
                    await connection.rollback();
                    return responderError(res, 409, 'Debes abrir correctamente el documento adjunto antes de confirmar Enterado.');
                }
            }
            if (!idAsignacion && estadoNuevo === 'Enterado') {
                await cancelarTrasladoPendiente(connection, req, numero_radicado);
            }
            if (!idAsignacion && req.usuario.rol === 'funcionario' && estadoNuevo !== 'Enterado') {
                const [pendientes] = await connection.execute(
                    "SELECT id FROM solicitudes_traslado WHERE numero_radicado = ? AND estado = 'pendiente' FOR UPDATE",
                    [numero_radicado]
                );
                if (pendientes.length) {
                    reversionIntentada = true;
                    await connection.rollback();
                    return responderError(res, 409, 'Traslado pendiente de decisión. No puedes cambiar el estado mientras se resuelve la solicitud.');
                }
            }
            if (idAsignacion) {
                await connection.execute(
                    `UPDATE radicado_dependencias SET estado = ?,
                     fecha_enterado = CASE WHEN ? = 'Enterado' THEN CURRENT_TIMESTAMP ELSE NULL END
                     WHERE id = ?`,
                    [estadoNuevo, estadoNuevo, idAsignacion]
                );
            } else {
                await connection.execute(
                    `UPDATE radicados SET estado = ?,
                     fecha_enterado = CASE WHEN ? = 'Enterado' THEN CURRENT_TIMESTAMP ELSE NULL END
                     WHERE numero_radicado = ?`,
                    [estadoNuevo, estadoNuevo, numero_radicado]
                );
            }
            await registrarEventoRadicado(connection, req, {
                numeroRadicado: numero_radicado,
                tipo: 'estado_cambiado',
                valorAnterior: estadoAnterior || null,
                valorNuevo: estadoNuevo,
                dependenciaId: dependenciaEventoId,
                dependenciaNombre: dependenciaEventoNombre,
                radicadoDependenciaId: idAsignacion,
                motivo: `Estado cambiado a ${estadoNuevo}.`
            });
            const [rows] = await connection.execute(
                `SELECT r.*,
                    rt.fecha_recepcion AS termino_fecha_recepcion,
                    rt.termino_dias_aplicado AS termino_dias,
                    rt.tipo_dias_aplicado AS termino_tipo_dias,
                    rt.fundamento_legal_aplicado AS termino_fundamento,
                    rt.fecha_limite_inicial AS termino_fecha_limite_inicial,
                    rt.fecha_limite_actual AS termino_fecha_limite_actual,
                    COALESCE(rd.fecha_respuesta, rt.fecha_respuesta) AS termino_fecha_respuesta,
                    rd.id AS radicado_dependencia_id,
                    rd.dependencia_id AS seguimiento_dependencia_id,
                    d.nombre AS seguimiento_dependencia_nombre,
                    rd.estado AS seguimiento_estado,
                    rd.fecha_respuesta AS seguimiento_fecha_respuesta,
                    rd.fecha_enterado AS seguimiento_fecha_enterado,
                    t.nombre AS termino_nombre_tramite,
                    t.codigo AS termino_codigo_tramite
             FROM radicados AS r
             LEFT JOIN radicado_dependencias rd ON rd.id = ? AND rd.numero_radicado = r.numero_radicado
             LEFT JOIN dependencias d ON d.id = rd.dependencia_id
             LEFT JOIN radicado_terminos AS rt ON rt.numero_radicado = r.numero_radicado
             LEFT JOIN tipos_tramite AS t ON t.id = rt.tipo_tramite_id
             WHERE r.numero_radicado = ? LIMIT 1`,
                [idAsignacion, numero_radicado]
            );
            const radicadoActualizado = presentarRadicado(rows[0]);
            await connection.commit();
            return res.json({
                success: true,
                message: 'Estado actualizado correctamente',
                estado: radicadoActualizado.estado,
                fecha_respuesta: radicadoActualizado.fecha_respuesta || null,
                fecha_enterado: radicadoActualizado.fecha_enterado || null,
                tiempo_de_respuesta: radicadoActualizado.tiempo_de_respuesta || null,
                fecha_limite_actual: radicadoActualizado.fecha_limite_actual || null,
                semaforo: radicadoActualizado.semaforo
            });
        } catch (error) {
            ({ connection, error } = await revertirTrasError(connection, error, reversionIntentada));
            console.error('Error al actualizar el estado:', error);
            return responderError(res, 500, 'Error en el servidor al actualizar.');
        } finally {
            if (connection) {
                connection.release();
            }
        }
    });

app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const erroresCuerpo = {
        'entity.parse.failed': [400, 'El cuerpo JSON de la solicitud no es válido.'],
        'entity.too.large': [413, 'El cuerpo de la solicitud supera el tamaño permitido.'],
        'request.aborted': [400, 'La solicitud se interrumpió antes de completarse.'],
        'request.size.invalid': [400, 'El tamaño de la solicitud no es válido.'],
        'encoding.unsupported': [415, 'La codificación de la solicitud no es compatible.'],
        'charset.unsupported': [415, 'El juego de caracteres de la solicitud no es compatible.']
    };
    if (Object.hasOwn(erroresCuerpo, error.type)) {
        const [status, mensaje] = erroresCuerpo[error.type];
        console.warn('Solicitud rechazada al procesar el cuerpo:', error.type);
        return responderError(res, status, mensaje);
    }
    if (error?.message === 'Queue limit reached.') {
        // SEC-112: la cola del pool está llena; rechazo controlado sin detalles internos.
        console.warn('Solicitud rechazada: la cola de conexiones MySQL está llena.');
        res.set('Retry-After', '5');
        return responderError(res, 503, 'El servicio está temporalmente saturado. Intenta de nuevo en unos segundos.');
    }
    console.error('Error procesando la solicitud:', error);
    if (error.code === 'ER_DUP_ENTRY') {
        return responderError(res, 409, 'El email o nombre ya esta registrado.');
    }
    if (error.code === 'ER_NO_REFERENCED_ROW_2') {
        return responderError(res, 422, 'La dependencia indicada no existe.');
    }
    return responderError(res, 500, 'Error interno del servidor.');
});

// Iniciar servidor
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`🚀 Servidor backend corriendo en http://localhost:${PORT}`);
    });
}

module.exports = app;
