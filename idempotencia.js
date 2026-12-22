const { createHash } = require('node:crypto');
const { createReadStream } = require('node:fs');

const RETENCION_INTENTO_MS = 24 * 60 * 60 * 1000;
const LIMITE_LIMPIEZA_INTENTOS = 1000;

function fechaMysqlUtcAMilisegundos(valor) {
    if (valor instanceof Date) return valor.getTime();
    const texto = String(valor || '').trim();
    if (!texto) return NaN;
    const normalizado = texto.includes('T') ? texto : texto.replace(' ', 'T');
    const conZona = /Z$/i.test(normalizado) ? normalizado : `${normalizado}Z`;
    return Date.parse(conZona);
}

function fechaMysqlUtc(fecha) {
    return new Date(fecha).toISOString().replace('T', ' ').replace('Z', '');
}

function intentoVencido(creadoEn, ahora = new Date()) {
    const creado = fechaMysqlUtcAMilisegundos(creadoEn);
    return Number.isFinite(creado) &&
        ahora.getTime() - creado > RETENCION_INTENTO_MS;
}

async function limpiarIntentosVencidos(connection, ahora = new Date()) {
    const limite = fechaMysqlUtc(new Date(ahora.getTime() - RETENCION_INTENTO_MS));
    const [resultado] = await connection.execute(
        `DELETE FROM intentos_radicacion
         WHERE respuesta_json IS NOT NULL AND creado_en < ?
         ORDER BY creado_en LIMIT ${LIMITE_LIMPIEZA_INTENTOS}`,
        [limite]
    );
    return resultado.affectedRows;
}

async function eliminarIntentoVencido(connection, req, ahora = new Date()) {
    const limite = fechaMysqlUtc(new Date(ahora.getTime() - RETENCION_INTENTO_MS));
    const [resultado] = await connection.execute(
        `DELETE FROM intentos_radicacion
         WHERE actor_id = ? AND clave = ?
           AND respuesta_json IS NOT NULL AND creado_en < ?`,
        [req.usuario.id, req.claveRadicacion, limite]
    );
    return resultado.affectedRows;
}

function validarClave(req, res, next) {
    const clave = req.get('Idempotency-Key');
    if (clave === undefined) return next();
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(clave)) {
        return res.status(400).json({ success: false, message: 'Idempotency-Key debe ser un UUID v4 valido.' });
    }
    req.claveRadicacion = clave.toLowerCase();
    return next();
}

async function huellaSolicitud(req) {
    const campos = Object.keys(req.body).sort().map(campo => [campo, req.body[campo]]);
    const archivos = [];
    for (const archivo of req.files || []) {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(archivo.path)) hash.update(chunk);
        archivos.push({ nombre: archivo.originalname, tipo: archivo.mimetype,
            tamano: archivo.size, hash: hash.digest('hex') });
    }
    return createHash('sha256').update(JSON.stringify({ campos, archivos })).digest('hex');
}

async function buscarIntento(connection, req, huella, bloquear = false, ahora = new Date()) {
    const [rows] = await connection.execute(
        `SELECT huella, respuesta_json, creado_en FROM intentos_radicacion
         WHERE actor_id = ? AND clave = ?${bloquear ? ' FOR UPDATE' : ''}`,
        [req.usuario.id, req.claveRadicacion]);
    if (!rows.length) return null;
    if (rows[0].respuesta_json !== null && intentoVencido(rows[0].creado_en, ahora)) return null;
    if (rows[0].huella !== huella) {
        const error = new Error('La clave del intento ya corresponde a otros datos o PDFs. Resuelve el intento original antes de crear otro.');
        error.status = 409;
        throw error;
    }
    if (rows[0].respuesta_json === null) return null;
    const respuesta = JSON.parse(rows[0].respuesta_json);
    if (respuesta.success !== true || typeof respuesta.radicado !== 'string') {
        throw new Error('El resultado persistente del intento no tiene un formato valido.');
    }
    return respuesta;
}

async function reservarIntento(connection, req, huella, ahora = new Date()) {
    await limpiarIntentosVencidos(connection, ahora);
    await eliminarIntentoVencido(connection, req, ahora);
    await connection.execute(
        `INSERT INTO intentos_radicacion(actor_id, clave, huella)
         VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE clave = VALUES(clave)`,
        [req.usuario.id, req.claveRadicacion, huella]);
    return buscarIntento(connection, req, huella, true, ahora);
}

async function confirmarIntento(connection, req, respuesta) {
    const [result] = await connection.execute(
        `UPDATE intentos_radicacion SET numero_radicado = ?, respuesta_json = ?
         WHERE actor_id = ? AND clave = ? AND respuesta_json IS NULL`,
        [respuesta.radicado, JSON.stringify(respuesta), req.usuario.id, req.claveRadicacion]);
    if (result.affectedRows !== 1) throw new Error('No se pudo confirmar atomicamente el intento de radicacion.');
}

module.exports = {
    RETENCION_INTENTO_MS,
    validarClave,
    huellaSolicitud,
    buscarIntento,
    reservarIntento,
    confirmarIntento,
    intentoVencido,
    limpiarIntentosVencidos,
};
