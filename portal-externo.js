const express = require('express');
const { obtenerEstadoEditable } = require('./estados');
const bcrypt = require('bcrypt');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const poolPredeterminado = require('./db');
const limitesLogin = require('./limites-login');
const {
    permitirRoles, crearMiddlewareAutorizarGestionRadicado, revalidarCuentaParaCommit
} = require('./auth');
const { registrarEventoRadicado } = require('./audit-log');

const DURACION_TOKEN_MS = 15 * 60 * 1000;
const COSTO_BCRYPT_PIN = 12;
const PIN_REGEX = /^\d{8}$/;
const RADICADO_REGEX = /^RAD-\d{8}-\d{4}$/i;
const PDF_REGEX = /^respuestas\/[a-zA-Z0-9._-]+\.pdf$/i;
const UUID_V4_REGEX = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const PIN_CIFRADO_VERSION = 'v1';
const PIN_CIFRADO_ENV = 'PORTAL_PIN_ENCRYPTION_KEY';
// Hash ficticio de costo 12: iguala el trabajo del PIN cuando el radicado no existe.
const HASH_PIN_INEXISTENTE = '$2b$12$N4M9z53uHSPz.YqZAp5MSesbl2JTAPotlILwAJNzQkvFdstJEXMbK';

const fallo = (status, message) => Object.assign(new Error(message), { status });

function normalizarRadicado(valor) {
    if (typeof valor !== 'string') return null;
    const numero = valor.trim().toUpperCase();
    return RADICADO_REGEX.test(numero) ? numero : null;
}

function validarAcuse(body, clave) {
    if (!UUID_V4_REGEX.test(String(clave || ''))) {
        throw fallo(400, 'Idempotency-Key debe ser un UUID v4 valido.');
    }
    if (!body || Object.keys(body).some(campo => !['actor_tipo', 'confirmado'].includes(campo)) ||
        !['ciudadano', 'entidad_externa'].includes(body.actor_tipo) || body.confirmado !== true) {
        throw fallo(400, 'Confirma el acuse y selecciona un actor publico valido.');
    }
    return { clave: String(clave).toLowerCase(), actorTipo: body.actor_tipo };
}

function generarPin() {
    return String(crypto.randomInt(10_000_000, 100_000_000));
}

function obtenerClaveCifradoPin() {
    const valor = String(process.env[PIN_CIFRADO_ENV] || '').trim();
    if (!valor) throw fallo(503, 'La clave de cifrado del PIN no esta configurada.');
    let clave;
    if (/^[a-f0-9]{64}$/i.test(valor)) clave = Buffer.from(valor, 'hex');
    else {
        try { clave = Buffer.from(valor, 'base64'); } catch { clave = null; }
    }
    if (!clave || clave.length !== 32) {
        throw fallo(500, 'La clave de cifrado del PIN debe tener 32 bytes.');
    }
    return clave;
}

function cifrarPin(pin) {
    const iv = crypto.randomBytes(12);
    const cifrador = crypto.createCipheriv('aes-256-gcm', obtenerClaveCifradoPin(), iv);
    const contenido = Buffer.concat([cifrador.update(String(pin), 'utf8'), cifrador.final()]);
    const etiqueta = cifrador.getAuthTag();
    return [PIN_CIFRADO_VERSION, iv.toString('base64url'), etiqueta.toString('base64url'), contenido.toString('base64url')].join('.');
}

function descifrarPin(valor) {
    const partes = Buffer.isBuffer(valor) ? valor.toString('utf8').split('.') : String(valor || '').split('.');
    if (partes.length !== 4 || partes[0] !== PIN_CIFRADO_VERSION) {
        throw fallo(500, 'El PIN cifrado no tiene un formato valido.');
    }
    try {
        const iv = Buffer.from(partes[1], 'base64url');
        const etiqueta = Buffer.from(partes[2], 'base64url');
        const contenido = Buffer.from(partes[3], 'base64url');
        const descifrador = crypto.createDecipheriv('aes-256-gcm', obtenerClaveCifradoPin(), iv);
        descifrador.setAuthTag(etiqueta);
        const pin = Buffer.concat([descifrador.update(contenido), descifrador.final()]).toString('utf8');
        if (!PIN_REGEX.test(pin)) throw new Error('PIN invalido');
        return pin;
    } catch (error) {
        if (error.status) throw error;
        throw fallo(500, 'No se pudo recuperar el PIN protegido.');
    }
}

async function tieneColumnaPinCifrado(connection) {
    const [columnas] = await connection.execute(
        `SELECT COLUMN_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='portal_accesos_radicado'
           AND COLUMN_NAME='pin_cifrado' LIMIT 1`
    );
    return columnas.length === 1;
}

function fechaUtc(valor = new Date()) {
    return new Date(valor).toISOString().replace('T', ' ').replace('Z', '');
}

async function crearAccesoPortal(connection, numeroRadicado, ahora = new Date()) {
    const pin = generarPin();
    try {
        const hash = await bcrypt.hash(pin, COSTO_BCRYPT_PIN);
        const ahoraUtc = fechaUtc(ahora);
        if (await tieneColumnaPinCifrado(connection)) {
            await connection.execute(
                `INSERT INTO portal_accesos_radicado
                    (numero_radicado,pin_hash,pin_cifrado,activo,version,creado_en_utc,actualizado_en_utc)
                 VALUES (?,?,?,1,1,?,?)`,
                [numeroRadicado, hash, cifrarPin(pin), ahoraUtc, ahoraUtc]
            );
        } else {
            await connection.execute(
                `INSERT INTO portal_accesos_radicado
                    (numero_radicado,pin_hash,activo,version,creado_en_utc,actualizado_en_utc)
                 VALUES (?,?,1,1,?,?)`,
                [numeroRadicado, hash, ahoraUtc, ahoraUtc]
            );
        }
        return { disponible: true, pin };
    } catch (error) {
        // La migracion 032 es un prerrequisito del portal, pero su ausencia no
        // debe romper la radicacion existente durante el despliegue gradual.
        if (error.code === 'ER_NO_SUCH_TABLE') return { disponible: false, pin: null };
        throw error;
    }
}

async function emitirPinPortal(connection, numeroRadicado, { rotar = false, ahora = new Date() } = {}) {
    const numero = normalizarRadicado(numeroRadicado);
    if (!numero) throw fallo(400, 'Numero de radicado invalido.');
    const [radicados] = await connection.execute(
        `SELECT numero_radicado,tipo_comunicacion FROM radicados
         WHERE numero_radicado=? FOR UPDATE`, [numero]);
    if (!radicados.length) throw fallo(404, 'Radicado no encontrado.');
    if (String(radicados[0].tipo_comunicacion).trim().toLowerCase() !== 'externa') {
        throw fallo(409, 'El portal ciudadano solo aplica a radicados externos.');
    }
    const [accesos] = await connection.execute(
        `SELECT numero_radicado,version FROM portal_accesos_radicado
         WHERE numero_radicado=? FOR UPDATE`, [numero]);
    if (accesos.length && !rotar) {
        throw fallo(409, 'El radicado ya tiene un PIN activo; solicita una rotacion explicita.');
    }
    const pin = generarPin();
    const hash = await bcrypt.hash(pin, COSTO_BCRYPT_PIN);
    const ahoraUtc = fechaUtc(ahora);
    const tieneCifrado = await tieneColumnaPinCifrado(connection);
    const pinCifrado = tieneCifrado ? cifrarPin(pin) : null;
    if (accesos.length) {
        await connection.execute(tieneCifrado
            ? `UPDATE portal_accesos_radicado
               SET pin_hash=?,pin_cifrado=?,activo=1,version=version+1,actualizado_en_utc=?
               WHERE numero_radicado=?`
            : `UPDATE portal_accesos_radicado
               SET pin_hash=?,activo=1,version=version+1,actualizado_en_utc=?
               WHERE numero_radicado=?`,
        tieneCifrado ? [hash, pinCifrado, ahoraUtc, numero] : [hash, ahoraUtc, numero]);
    } else {
        await connection.execute(tieneCifrado
            ? `INSERT INTO portal_accesos_radicado
                (numero_radicado,pin_hash,pin_cifrado,activo,version,creado_en_utc,actualizado_en_utc)
             VALUES (?,?,?,1,1,?,?)`
            : `INSERT INTO portal_accesos_radicado
                (numero_radicado,pin_hash,activo,version,creado_en_utc,actualizado_en_utc)
             VALUES (?,?,1,1,?,?)`,
        tieneCifrado ? [numero, hash, pinCifrado, ahoraUtc, ahoraUtc] : [numero, hash, ahoraUtc, ahoraUtc]);
    }
    return { numero_radicado: numero, pin, version: Number(accesos[0]?.version || 0) + 1 };
}

function limpiarSesiones(sesiones, ahora) {
    for (const [hash, sesion] of sesiones) {
        if (sesion.expira <= ahora) sesiones.delete(hash);
    }
}

function invalidarSesiones(sesiones, numeroRadicado) {
    for (const [hash, sesion] of sesiones) {
        if (sesion.numeroRadicado === numeroRadicado) sesiones.delete(hash);
    }
}

function presentarEstadoPublico(datos) {
    const respuestaEmitida = Boolean(datos.respuesta_id);
    const entregado = String(datos.estado) === 'Entregado';
    const requiereRespuesta = datos.requiere_respuesta !== 0 &&
        datos.requiere_respuesta !== false;
    const hitos = [
        {
            codigo: 'radicado_recibido',
            titulo: 'Radicado recibido',
            estado: 'completado',
            fecha: datos.fecha_hora_recepcion,
        },
        {
            codigo: 'en_tramite',
            titulo: 'En trámite',
            estado: respuestaEmitida || entregado ? 'completado' : 'actual',
            fecha: datos.fecha_hora_recepcion,
        },
        ...(requiereRespuesta ? [{
            codigo: 'respuesta_emitida',
            titulo: 'Respuesta emitida',
            // Entregado implica respondido; la fecha se muestra solo al publicar.
            estado: respuestaEmitida || entregado ? 'completado' : 'pendiente',
            fecha: respuestaEmitida ? datos.fecha_envio || null : null,
        }, {
            codigo: 'entregado',
            titulo: 'Entregado',
            estado: entregado ? 'completado' : 'pendiente',
            fecha: entregado ? (datos.fecha_entrega || datos.fecha_envio || null) : null,
        }] : []),
    ];
    // Una respuesta sin publicar no se revela: se conserva el estado que el
    // ciudadano ya veía antes de que la dependencia respondiera.
    const respondidoSinPublicar = requiereRespuesta && !respuestaEmitida &&
        String(datos.estado) === 'Respondido';
    return {
        numero_radicado: datos.numero_radicado,
        estado: respondidoSinPublicar
            ? obtenerEstadoEditable(datos.estado_previo) || 'Recibido'
            : String(datos.estado),
        requiere_respuesta: requiereRespuesta,
        respuesta_disponible: requiereRespuesta && respuestaEmitida,
        documentos_disponibles: requiereRespuesta && respuestaEmitida
            ? Number(datos.documentos_disponibles || 0) : 0,
        documentos: requiereRespuesta && respuestaEmitida
            ? (Array.isArray(datos.documentos) ? datos.documentos.map(documento => ({
                id: Number(documento.id),
                nombre_archivo: documento.nombre_archivo,
                descargado: Boolean(documento.descargado),
            })) : [])
            : [],
        hitos,
    };
}

const COLUMNAS_ACUSE = `id,respuesta_id,numero_radicado,actor_tipo,canal,
    DATE_FORMAT(fecha_acuse_utc, '%Y-%m-%d %H:%i:%s.%f') AS fecha_acuse_utc,
    DATE_FORMAT(creado_en_utc, '%Y-%m-%d %H:%i:%s.%f') AS creado_en_utc,
    DATE_FORMAT(anulado_en_utc, '%Y-%m-%d %H:%i:%s.%f') AS anulado_en_utc,
    anulador_id,anulador_nombre,motivo_anulacion`;

function presentarAcusePublico(datos) {
    return {
        id: Number(datos.id),
        numero_radicado: datos.numero_radicado,
        respuesta_id: Number(datos.respuesta_id),
        actor_tipo: datos.actor_tipo,
        canal: datos.canal,
        fecha_acuse_utc: datos.fecha_acuse_utc,
    };
}

async function bloquearAccesoPortal(connection, numeroRadicado, version) {
    const numero = normalizarRadicado(numeroRadicado);
    if (!numero) throw fallo(400, 'Numero de radicado invalido.');
    const [radicados] = await connection.execute(
        `SELECT numero_radicado
         FROM radicados WHERE numero_radicado=? FOR UPDATE`, [numero]);
    if (!radicados.length) throw fallo(404, 'Radicado no encontrado.');
    const [accesos] = await connection.execute(
        `SELECT activo,version FROM portal_accesos_radicado
         WHERE numero_radicado=? FOR UPDATE`, [numero]);
    const acceso = accesos[0];
    if (!acceso || Number(acceso.activo) !== 1 ||
        (version !== undefined && Number(acceso.version) !== Number(version))) {
        throw fallo(401, 'La sesion publica ya no esta activa.');
    }
    return numero;
}

async function obtenerRespuestaExternaBloqueada(connection, numeroRadicado, version) {
    const numero = await bloquearAccesoPortal(connection, numeroRadicado, version);
    const [radicados] = await connection.execute(
        `SELECT numero_radicado,tipo_comunicacion,estado,destino_todas_dependencias,
                requiere_respuesta,
                dependencia_responsable_id
         FROM radicados WHERE numero_radicado=? FOR UPDATE`, [numero]);
    if (!radicados.length) throw fallo(404, 'Radicado no encontrado.');
    const radicado = radicados[0];
    if (String(radicado.tipo_comunicacion).trim().toLowerCase() !== 'externa') {
        throw fallo(409, 'El portal ciudadano solo aplica a radicados externos.');
    }
    if (Number(radicado.requiere_respuesta) !== 1) {
        throw fallo(409, 'Este radicado es informativo y no tiene respuesta ni acuse digital.');
    }
    let respuesta;
    if (Number(radicado.destino_todas_dependencias) === 1) {
        const [globales] = await connection.execute(
            `SELECT rr.id,rr.fecha_envio
             FROM respuestas_radicado rr
             JOIN radicado_dependencias rd ON rd.id=rr.radicado_dependencia_id
             WHERE rr.numero_radicado=? AND rd.dependencia_id=?
             LIMIT 1`, [numero, radicado.dependencia_responsable_id]
        );
        respuesta = globales[0];
    } else {
        const [individuales] = await connection.execute(
            `SELECT id,fecha_envio FROM respuestas_radicado
             WHERE numero_radicado=? AND radicado_dependencia_id IS NULL
             LIMIT 1`, [numero]
        );
        respuesta = individuales[0];
    }
    // El mismo mensaje en ambos casos: no revela una respuesta sin publicar.
    const noDisponible = 'El radicado todavía no tiene una respuesta institucional disponible.';
    if (!respuesta) throw fallo(409, noDisponible);
    const [publicaciones] = await connection.execute(
        `SELECT accion FROM publicaciones_portal_respuesta
         WHERE respuesta_id=? ORDER BY id DESC LIMIT 1 FOR UPDATE`, [respuesta.id]);
    if (publicaciones[0]?.accion !== 'publicada') {
        throw fallo(409, noDisponible);
    }
    return { numero, radicado, respuesta };
}

async function consultarAcusePorClave(connection, clave) {
    const [rows] = await connection.execute(
        `SELECT ${COLUMNAS_ACUSE} FROM entregas_web_ciudadano
         WHERE clave=? FOR UPDATE`, [clave]);
    return rows[0] || null;
}

async function existeEntregaFisicaVigente(connection, respuestaId) {
    const [rows] = await connection.execute(
        `SELECT id FROM registros_entrega_respuesta
         WHERE respuesta_id=? AND resultado='entrega_acreditada'
           AND anulado_en_utc IS NULL LIMIT 1`, [respuestaId]);
    return rows.length > 0;
}

async function existeEntregaWebVigente(connection, respuestaId) {
    const [rows] = await connection.execute(
        `SELECT id FROM entregas_web_ciudadano
         WHERE respuesta_id=? AND anulado_en_utc IS NULL LIMIT 1`, [respuestaId]);
    return rows.length > 0;
}

async function registrarAcuseWeb(connection, numeroRadicado, { clave, actorTipo }, version) {
    const contexto = await obtenerRespuestaExternaBloqueada(connection, numeroRadicado, version);
    const existente = await consultarAcusePorClave(connection, clave);
    if (existente) {
        if (existente.numero_radicado !== contexto.numero ||
            Number(existente.respuesta_id) !== Number(contexto.respuesta.id) ||
            existente.actor_tipo !== actorTipo) {
            throw fallo(409, 'Idempotency-Key ya fue usada con otros datos.');
        }
        return {
            replayed: true,
            acuse: presentarAcusePublico(existente),
            estado: await consultarEstado(connection, contexto.numero),
        };
    }
    const [descargas] = await connection.execute(
        `SELECT id FROM eventos_portal_respuesta
         WHERE respuesta_id=? AND tipo='descarga' LIMIT 1 FOR UPDATE`, [contexto.respuesta.id]);
    if (!descargas.length) throw fallo(409, 'Descarga al menos un PDF de la respuesta publicada antes de confirmar la recepción.');
    if (String(contexto.radicado.estado).trim() !== 'Respondido') {
        throw fallo(409, 'El radicado ya tiene una entrega final vigente o no permite acuse web.');
    }
    if (await existeEntregaFisicaVigente(connection, contexto.respuesta.id) ||
        await existeEntregaWebVigente(connection, contexto.respuesta.id)) {
        throw fallo(409, 'Ya existe una entrega final vigente por otro canal.');
    }
    let insertado;
    try {
        [insertado] = await connection.execute(
            `INSERT INTO entregas_web_ciudadano
                (respuesta_id,numero_radicado,actor_tipo,canal,fecha_acuse_utc,clave,creado_en_utc)
             VALUES (?,?,?,'digital_web',UTC_TIMESTAMP(6),?,UTC_TIMESTAMP(6))`,
            [contexto.respuesta.id, contexto.numero, actorTipo, clave]
        );
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') throw fallo(409, 'Idempotency-Key ya fue usada con otros datos.');
        throw error;
    }
    const [actualizado] = await connection.execute(
        `UPDATE radicados SET estado='Entregado'
         WHERE numero_radicado=? AND estado='Respondido'`, [contexto.numero]
    );
    if (actualizado.affectedRows !== 1) throw fallo(409, 'El radicado cambio de estado antes de confirmar el acuse.');
    const [filas] = await connection.execute(
        `SELECT ${COLUMNAS_ACUSE} FROM entregas_web_ciudadano WHERE id=?`, [insertado.insertId]
    );
    return {
        replayed: false,
        acuse: presentarAcusePublico(filas[0]),
        estado: await consultarEstado(connection, contexto.numero),
    };
}

async function anularAcuseWeb() {
    throw fallo(409, 'Un acuse confirmado por el ciudadano no se puede alterar ni anular.');
}

async function consultarEstado(pool, numeroRadicado) {
    const [rows] = await pool.execute(
        `SELECT r.numero_radicado,r.tipo_comunicacion,r.estado,r.fecha_hora_recepcion,
                 r.dependencia_destino,r.requiere_respuesta,
                CASE WHEN ultima_publicacion.accion='publicada' THEN rr.id ELSE NULL END AS respuesta_id,
                CASE WHEN ultima_publicacion.accion='publicada' THEN rr.fecha_envio ELSE NULL END AS fecha_envio,
                (SELECT h.valor_anterior FROM historial_radicado h
                 WHERE h.numero_radicado=r.numero_radicado AND h.event_type='respuesta_enviada'
                 ORDER BY h.id DESC LIMIT 1) AS estado_previo,
                (SELECT COUNT(*) FROM documentos_respuesta dr WHERE dr.respuesta_id=rr.id) AS documentos_disponibles,
                (SELECT MAX(er.fecha_actuacion_utc)
                 FROM registros_entrega_respuesta er
                 WHERE er.respuesta_id=rr.id AND er.resultado='entrega_acreditada'
                   AND er.anulado_en_utc IS NULL) AS fecha_entrega_fisica,
                (SELECT MAX(ew.fecha_acuse_utc)
                 FROM entregas_web_ciudadano ew
                 WHERE ew.respuesta_id=rr.id AND ew.anulado_en_utc IS NULL) AS fecha_entrega_web
         FROM radicados r
          LEFT JOIN respuestas_radicado rr
           ON rr.numero_radicado=r.numero_radicado
          AND (rr.radicado_dependencia_id IS NULL OR
               (r.destino_todas_dependencias=1 AND EXISTS (
                    SELECT 1 FROM radicado_dependencias rd
                     WHERE rd.id=rr.radicado_dependencia_id
                       AND rd.dependencia_id=r.dependencia_responsable_id
                )))
          LEFT JOIN publicaciones_portal_respuesta ultima_publicacion
            ON ultima_publicacion.id=(
                SELECT pp.id FROM publicaciones_portal_respuesta pp
                WHERE pp.respuesta_id=rr.id ORDER BY pp.id DESC LIMIT 1
            )
          WHERE r.numero_radicado=?
           AND LOWER(TRIM(r.tipo_comunicacion))='externa'
         LIMIT 1`, [numeroRadicado]
    );
    if (!rows.length) throw fallo(404, 'Radicado no encontrado o no disponible para consulta externa.');
    const fila = rows[0];
    const documentos = fila.respuesta_id
        ? (await pool.execute(
            `SELECT dr.id,dr.nombre_archivo,
                    EXISTS(SELECT 1 FROM eventos_portal_respuesta ep
                           WHERE ep.documento_id=dr.id AND ep.tipo='descarga') AS descargado
             FROM documentos_respuesta dr
             JOIN respuestas_radicado rr ON rr.id=dr.respuesta_id
             JOIN radicados r ON r.numero_radicado=rr.numero_radicado
             WHERE rr.id=? AND (rr.radicado_dependencia_id IS NULL OR
                    (r.destino_todas_dependencias=1 AND EXISTS (
                        SELECT 1 FROM radicado_dependencias rd
                        WHERE rd.id=rr.radicado_dependencia_id
                          AND rd.dependencia_id=r.dependencia_responsable_id
                    )))
             ORDER BY dr.id`, [fila.respuesta_id]))[0]
        : [];
    fila.fecha_entrega = fila.fecha_entrega_fisica || fila.fecha_entrega_web || null;
    fila.documentos = documentos;
    return presentarEstadoPublico(fila);
}

async function obtenerAcceso(pool, numeroRadicado) {
    const [rows] = await pool.execute(
        `SELECT p.numero_radicado,p.pin_hash,p.activo,p.version,
                r.tipo_comunicacion
         FROM portal_accesos_radicado p
         JOIN radicados r ON r.numero_radicado=p.numero_radicado
         WHERE p.numero_radicado=?
           AND LOWER(TRIM(r.tipo_comunicacion))='externa'
         LIMIT 1`, [numeroRadicado]
    );
    return rows[0] || null;
}

function tokenPortal(sesiones, numeroRadicado, version, ahora) {
    limpiarSesiones(sesiones, ahora);
    const token = crypto.randomBytes(32).toString('hex');
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    sesiones.set(hash, {
        numeroRadicado,
        version: Number(version),
        expira: ahora + DURACION_TOKEN_MS,
    });
    return { token, expira: ahora + DURACION_TOKEN_MS };
}

function exigirToken(sesiones, clock, obtenerAccesoActual) {
    return async (req, res, next) => {
        const coincidencia = /^Bearer ([a-f0-9]{64})$/i.exec(req.get('authorization') || '');
        const ahora = clock();
        limpiarSesiones(sesiones, ahora);
        const hash = coincidencia
            ? crypto.createHash('sha256').update(coincidencia[1].toLowerCase()).digest('hex')
            : null;
        const sesion = hash ? sesiones.get(hash) : null;
        if (!sesion || sesion.expira <= ahora) {
            if (hash) sesiones.delete(hash);
            return res.status(401).json({ success: false, message: 'La sesion publica falta, es invalida o expiro.' });
        }
        try {
            const acceso = await obtenerAccesoActual(sesion.numeroRadicado);
            if (!acceso || Number(acceso.activo) !== 1 ||
                Number(acceso.version) !== Number(sesion.version)) {
                sesiones.delete(hash);
                return res.status(401).json({ success: false, message: 'La sesion publica ya no esta activa.' });
            }
        } catch (error) {
            return next(error);
        }
        req.portal = { ...sesion, hash };
        return next();
    };
}

function crearRouterPortalPublico({
    pool = poolPredeterminado,
    uploadDir,
    sesiones = new Map(),
    clock = () => Date.now(),
    limitarIntento = limitesLogin.reservarIntento,
} = {}) {
    if (!uploadDir) throw new TypeError('uploadDir es obligatorio.');
    const router = express.Router();
    const autenticarPortal = exigirToken(sesiones, clock, numeroRadicado =>
        obtenerAcceso(pool, numeroRadicado));

    router.post('/acceso', async (req, res, next) => {
        let connection;
        try {
            const numero = normalizarRadicado(req.body?.numero_radicado);
            const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
            if (!numero || !PIN_REGEX.test(pin)) throw fallo(400, 'Indica un radicado valido y un PIN de ocho digitos.');
            let limite;
            try {
                limite = await limitarIntento(`portal:${numero}`, req.ip);
            } catch (error) {
                if (error.code === 'ER_NO_SUCH_TABLE') throw fallo(503, 'El control de acceso del portal no esta disponible.');
                throw error;
            }
            if (!limite.permitido) {
                res.set('Retry-After', String(limite.reintentarEn));
                throw fallo(429, 'Demasiados intentos. Espera antes de volver a intentar.');
            }
            await limitesLogin.esperarDemora(limite.demoraMs);
            const acceso = await obtenerAcceso(pool, numero);
            const coincide = await bcrypt.compare(pin, acceso?.pin_hash || HASH_PIN_INEXISTENTE);
            if (!acceso || Number(acceso.activo) !== 1 || !coincide) {
                return res.status(401).json({ success: false, message: 'Radicado o PIN no validos.' });
            }
            // El bloqueo serializa el acceso con la rotación del PIN: un acceso
            // rechazado no deja un evento de entrada correcta.
            connection = await pool.getConnection();
            await connection.beginTransaction();
            try {
                await bloquearAccesoPortal(connection, numero, acceso.version);
            } catch (error) {
                if (error.status === 401) throw fallo(401, 'El acceso publico cambio; vuelve a ingresar el PIN.');
                throw error;
            }
            const estado = await consultarEstado(connection, numero);
            await connection.execute(
                `INSERT INTO eventos_portal_respuesta(numero_radicado,tipo,ocurrido_en_utc)
                 VALUES (?,'acceso',UTC_TIMESTAMP(6))`, [numero]);
            await connection.commit();
            const sesion = tokenPortal(sesiones, numero, acceso.version, clock());
            return res.json({ success: true, token: sesion.token, token_type: 'Bearer',
                expires_in: DURACION_TOKEN_MS / 1000,
                expira_en: new Date(sesion.expira).toISOString(), estado });
        } catch (error) {
            if (connection) {
                try { await connection.rollback(); } catch { /* conserva el error original */ }
            }
            return next(error);
        } finally { if (connection) connection.release(); }
    });

    router.get('/estado', autenticarPortal, async (req, res, next) => {
        let connection;
        try {
            connection = await pool.getConnection();
            await connection.beginTransaction();
            await bloquearAccesoPortal(connection, req.portal.numeroRadicado, req.portal.version);
            const estado = await consultarEstado(connection, req.portal.numeroRadicado);
            await connection.commit();
            return res.json({ success: true, estado });
        } catch (error) {
            if (connection) {
                try { await connection.rollback(); } catch { /* conserva el error original */ }
            }
            return next(error);
        } finally { if (connection) connection.release(); }
    });

    router.post('/acuse', autenticarPortal, async (req, res, next) => {
        let connection;
        try {
            const datos = validarAcuse(req.body, req.get('idempotency-key'));
            connection = await pool.getConnection();
            await connection.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
            await connection.beginTransaction();
            const resultado = await registrarAcuseWeb(
                connection, req.portal.numeroRadicado, datos, req.portal.version
            );
            await connection.commit();
            return res.status(resultado.replayed ? 200 : 201).json({
                success: true, replayed: resultado.replayed, acuse: resultado.acuse,
                estado: resultado.estado
            });
        } catch (error) {
            if (connection) {
                try { await connection.rollback(); } catch { /* conserva el error original */ }
            }
            return next(error);
        } finally { if (connection) connection.release(); }
    });

    router.get('/respuesta/:documento', autenticarPortal, async (req, res, next) => {
        let connection;
        try {
            if (!/^[1-9]\d*$/.test(req.params.documento)) throw fallo(400, 'Documento invalido.');
            connection = await pool.getConnection();
            await connection.beginTransaction();
            await bloquearAccesoPortal(connection, req.portal.numeroRadicado, req.portal.version);
            const [documentos] = await connection.execute(
                `SELECT dr.id,dr.respuesta_id,dr.nombre_archivo,dr.ruta_archivo,dr.tipo_mime
                 FROM documentos_respuesta dr
                 JOIN respuestas_radicado rr ON rr.id=dr.respuesta_id
                 JOIN radicados r ON r.numero_radicado=rr.numero_radicado
                 WHERE dr.id=? AND rr.numero_radicado=?
                   AND (rr.radicado_dependencia_id IS NULL OR
                        (r.destino_todas_dependencias=1 AND EXISTS (
                             SELECT 1 FROM radicado_dependencias rd
                             WHERE rd.id=rr.radicado_dependencia_id
                               AND rd.dependencia_id=r.dependencia_responsable_id
                        )))
                     AND LOWER(TRIM(r.tipo_comunicacion))='externa'
                     AND r.requiere_respuesta=1`,
                 [Number(req.params.documento), req.portal.numeroRadicado]
            );
            if (!documentos.length || !PDF_REGEX.test(documentos[0].ruta_archivo) ||
                documentos[0].tipo_mime !== 'application/pdf') throw fallo(404, 'PDF de respuesta no disponible.');
            const [publicaciones] = await connection.execute(
                 `SELECT pp.accion FROM publicaciones_portal_respuesta pp
                  WHERE pp.respuesta_id=?
                  ORDER BY pp.id DESC LIMIT 1 FOR UPDATE`, [documentos[0].respuesta_id]);
            if (publicaciones[0]?.accion !== 'publicada') throw fallo(404, 'PDF de respuesta no disponible.');
            const ruta = path.resolve(uploadDir, documentos[0].ruta_archivo);
            const relativa = path.relative(path.resolve(uploadDir), ruta);
            if (relativa.startsWith('..') || path.isAbsolute(relativa)) throw fallo(404, 'PDF de respuesta no disponible.');
            const stat = await fs.lstat(ruta).catch(error => {
                if (error.code === 'ENOENT') throw fallo(404, 'PDF de respuesta no disponible.');
                throw error;
            });
            if (!stat.isFile() || stat.isSymbolicLink()) throw fallo(404, 'PDF de respuesta no disponible.');
            res.set({
                'Content-Type': 'application/pdf',
                'Content-Disposition': `attachment; filename="${path.basename(documentos[0].nombre_archivo).replace(/["\\\r\n]/g, '_')}"`,
                'X-Content-Type-Options': 'nosniff',
                'Cache-Control': 'no-store',
                'Content-Security-Policy': "default-src 'none'",
            });
            const contenido = await fs.readFile(ruta).catch(error => {
                if (error.code === 'ENOENT') throw fallo(404, 'PDF de respuesta no disponible.');
                throw error;
            });
            await connection.execute(
                `INSERT IGNORE INTO eventos_portal_respuesta
                    (numero_radicado,respuesta_id,documento_id,tipo,ocurrido_en_utc)
                 SELECT ?,dr.respuesta_id,dr.id,'descarga',UTC_TIMESTAMP(6)
                FROM documentos_respuesta dr WHERE dr.id=?`,
                [req.portal.numeroRadicado, Number(req.params.documento)]);
            await connection.commit();
            return res.send(contenido);
        } catch (error) {
            if (connection) {
                try { await connection.rollback(); } catch { /* conserva el error original */ }
            }
            return next(error);
        } finally { if (connection) connection.release(); }
    });

    router.use((error, req, res, next) => {
        if (res.headersSent) return next(error);
        if (!error.status || error.status >= 500) console.error('Error en portal externo:', error.code || error.message);
        return res.status(error.status || 500).json({ success: false,
            message: error.status ? error.message : 'No se pudo consultar el portal externo.' });
    });
    return router;
}

function crearRouterPortalAdministracion({ pool = poolPredeterminado, sesiones = new Map() } = {}) {
    const router = express.Router();
    const autorizarGestionConPool = crearMiddlewareAutorizarGestionRadicado(pool);
    // SEC-120: el PIN identifica al ciudadano; quien responde no debe recibirlo.
    router.get('/reimpresion/:numero_radicado', permitirRoles('administrador', 'ventanilla'), autorizarGestionConPool, async (req, res, next) => {
        let connection;
        try {
            const numero = normalizarRadicado(req.params.numero_radicado);
            if (!numero) throw fallo(400, 'Numero de radicado invalido.');
            connection = await pool.getConnection();
            await connection.beginTransaction();
            if (!await revalidarCuentaParaCommit(connection, req.usuario.id)) {
                await connection.rollback();
                return res.status(403).json({ success: false, message: 'La cuenta o su dependencia ya no esta activa.' });
            }
            const [filas] = await connection.execute(
                `SELECT p.pin_cifrado,r.tipo_comunicacion
                  FROM portal_accesos_radicado p
                  JOIN radicados r ON r.numero_radicado=p.numero_radicado
                  WHERE p.numero_radicado=? LIMIT 1 FOR UPDATE`, [numero]
            );
            if (!filas.length || String(filas[0].tipo_comunicacion).trim().toLowerCase() !== 'externa') {
                throw fallo(409, 'La reimpresion con QR y PIN solo aplica a radicados externos nuevos.');
            }
            if (!filas[0].pin_cifrado) {
                throw fallo(409, 'Este radicado fue creado antes de habilitar la reimpresion segura; usa su comprobante inicial.');
            }
            const pin = descifrarPin(filas[0].pin_cifrado);
            // Si la consulta no queda registrada, el PIN no se entrega.
            await registrarEventoRadicado(connection, req, {
                numeroRadicado: numero,
                tipo: 'comprobante_pin_consultado',
                motivo: 'Se abrió el comprobante con el PIN de consulta del ciudadano.'
            });
            await connection.commit();
            res.set('Cache-Control', 'no-store');
            return res.json({ success: true, numero_radicado: numero, portal_pin: pin });
        } catch (error) {
            if (connection) {
                try { await connection.rollback(); } catch { /* conserva el error original */ }
            }
            return next(error);
        } finally { if (connection) connection.release(); }
    });
    router.post('/pin', permitirRoles('administrador'), async (req, res, next) => {
        let connection;
        try {
            const numero = normalizarRadicado(req.body?.numero_radicado);
            if (!numero || (req.body?.rotar !== undefined && typeof req.body.rotar !== 'boolean')) {
                throw fallo(400, 'Indica un radicado valido y rotar como booleano si aplica.');
            }
            connection = await pool.getConnection();
            await connection.beginTransaction();
            const resultado = await emitirPinPortal(connection, numero, { rotar: req.body.rotar === true });
            // Si no queda registrado, el PIN anterior sigue vigente.
            await registrarEventoRadicado(connection, req, {
                numeroRadicado: resultado.numero_radicado,
                tipo: 'pin_portal_generado',
                motivo: resultado.version > 1
                    ? 'Se rotó el PIN de consulta del ciudadano; el anterior dejó de funcionar.'
                    : 'Se generó el primer PIN de consulta del ciudadano.'
            });
            await connection.commit();
            invalidarSesiones(sesiones, numero);
            return res.json({ success: true, numero_radicado: resultado.numero_radicado,
                pin: resultado.pin, version: resultado.version });
        } catch (error) {
            if (connection) {
                try { await connection.rollback(); } catch { /* conserva el error original */ }
            }
            return next(error);
        } finally { if (connection) connection.release(); }
    });
    router.use((error, req, res, next) => {
        if (res.headersSent) return next(error);
        return res.status(error.status || 500).json({ success: false,
            message: error.status ? error.message : 'No se pudo emitir el PIN.' });
    });
    return router;
}

function crearRouterEntregasWebAdministracion({ pool = poolPredeterminado } = {}) {
    const router = express.Router();
    router.post('/radicados/:numero_radicado/entregas-web/:id/anulacion',
        permitirRoles('ventanilla', 'administrador'),
        async (req, res, next) => {
            try {
                await anularAcuseWeb();
            } catch (error) {
                return next(error);
            }
        });
    router.use((error, req, res, next) => {
        if (res.headersSent) return next(error);
        return res.status(error.status || 500).json({ success: false,
            message: error.status ? error.message : 'No se pudo anular el acuse web.' });
    });
    return router;
}

function crearRouterPublicacionPortal({ pool = poolPredeterminado } = {}) {
    const router = express.Router();
    const autorizarGestion = crearMiddlewareAutorizarGestionRadicado(pool);
    router.post('/radicados/:numero_radicado/respuesta/publicacion',
        permitirRoles('administrador', 'ventanilla'), autorizarGestion, async (req, res, next) => {
            let connection;
            try {
                if (!req.body || Object.keys(req.body).some(campo => !['respuesta_id', 'accion'].includes(campo)) ||
                    !Number.isSafeInteger(req.body.respuesta_id) || req.body.respuesta_id < 1 ||
                    !['publicar', 'retirar'].includes(req.body.accion)) {
                    throw fallo(400, 'Indica una respuesta y una accion de publicacion validas.');
                }
                const respuestaId = req.body.respuesta_id;
                connection = await pool.getConnection();
                await connection.beginTransaction();
                const [radicados] = await connection.execute(
                    `SELECT numero_radicado,tipo_comunicacion,estado,destino_todas_dependencias,
                            requiere_respuesta,
                            dependencia_responsable_id
                     FROM radicados
                     WHERE numero_radicado=? FOR UPDATE`, [req.params.numero_radicado]);
                if (!radicados.length) throw fallo(404, 'Radicado no encontrado.');
                if (String(radicados[0].tipo_comunicacion).trim().toLowerCase() !== 'externa') {
                    throw fallo(409, 'El portal ciudadano solo aplica a radicados externos.');
                }
                if (Number(radicados[0].requiere_respuesta) !== 1) {
                    throw fallo(409, 'Este radicado es informativo y no tiene respuesta para publicar.');
                }
                const [respuestas] = await connection.execute(
                    `SELECT rr.id,rr.numero_radicado FROM respuestas_radicado rr
                     LEFT JOIN radicado_dependencias rd ON rd.id=rr.radicado_dependencia_id
                     WHERE rr.id=? AND rr.numero_radicado=? AND
                       ((?=0 AND rr.radicado_dependencia_id IS NULL) OR
                        (?=1 AND rd.dependencia_id=?))
                     FOR UPDATE`,
                    [respuestaId, radicados[0].numero_radicado,
                        Number(radicados[0].destino_todas_dependencias) === 1 ? 1 : 0,
                        Number(radicados[0].destino_todas_dependencias) === 1 ? 1 : 0,
                        radicados[0].dependencia_responsable_id]);
                if (!respuestas.length) throw fallo(404, 'Respuesta no encontrada para este radicado.');
                const [ultimas] = await connection.execute(
                    `SELECT id,accion FROM publicaciones_portal_respuesta
                     WHERE respuesta_id=? ORDER BY id DESC LIMIT 1 FOR UPDATE`, [respuestaId]);
                const actual = ultimas[0]?.accion === 'publicada';
                const publicar = req.body.accion === 'publicar';
                if (publicar === actual) {
                    await connection.commit();
                    return res.json({ success: true, estado: actual ? 'publicada' : 'retirada', repetida: true });
                }
                if (!publicar) {
                    const [acuses] = await connection.execute(
                        `SELECT id FROM entregas_web_ciudadano
                         WHERE respuesta_id=? LIMIT 1 FOR UPDATE`, [respuestaId]);
                    if (acuses.length) throw fallo(409, 'No se puede retirar una respuesta después de que el ciudadano confirmó el acuse.');
                }
                const accion = publicar ? 'publicada' : 'retirada';
                await connection.execute(
                    `INSERT INTO publicaciones_portal_respuesta
                        (respuesta_id,numero_radicado,accion,actor_id,actor_nombre,actor_rol,ocurrido_en_utc)
                     VALUES (?,?,?,?,?,?,UTC_TIMESTAMP(6))`,
                    [respuestaId, radicados[0].numero_radicado, accion, req.usuario.id,
                        req.usuario.nombre, req.usuario.rol]);
                await registrarEventoRadicado(connection, req, {
                    numeroRadicado: radicados[0].numero_radicado,
                    tipo: publicar ? 'respuesta_publicada_portal' : 'respuesta_retirada_portal',
                    valorNuevo: accion,
                    motivo: publicar
                        ? `Respuesta ${respuestaId} publicada en el portal ciudadano.`
                        : `Publicacion de la respuesta ${respuestaId} retirada del portal ciudadano.`
                });
                const [publicacion] = await connection.execute(
                    `SELECT actor_id,actor_nombre,actor_rol,ocurrido_en_utc
                     FROM publicaciones_portal_respuesta
                     WHERE respuesta_id=? ORDER BY id DESC LIMIT 1`, [respuestaId]);
                await connection.commit();
                return res.json({ success: true, estado: accion, respuesta_id: respuestaId,
                    publicacion: publicacion[0] || null });
            } catch (error) {
                if (connection) {
                    try { await connection.rollback(); } catch { /* conserva el error original */ }
                }
                return next(error);
            } finally { if (connection) connection.release(); }
        });
    router.use((error, req, res, next) => {
        if (res.headersSent) return next(error);
        return res.status(error.status || 500).json({
            success: false, message: error.status ? error.message : 'No se pudo actualizar la publicacion del portal.'
        });
    });
    return router;
}

module.exports = {
    DURACION_TOKEN_MS,
    crearAccesoPortal,
    emitirPinPortal,
    crearRouterPortalPublico,
    crearRouterPortalAdministracion,
    crearRouterEntregasWebAdministracion,
    crearRouterPublicacionPortal,
    invalidarSesiones,
    normalizarRadicado,
    presentarEstadoPublico,
    registrarAcuseWeb,
    anularAcuseWeb,
    cifrarPin,
    descifrarPin,
};
