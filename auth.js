const crypto = require('crypto');
const { promisify } = require('util');
const express = require('express');
const bcrypt = require('bcrypt');
const pool = require('./db');
const { revertirTrasError } = require('./transacciones');
const { registrarEventoRadicado } = require('./audit-log');
const limitesLogin = require('./limites-login');

const scrypt = promisify(crypto.scrypt);
const ROLES = new Set(['administrador', 'ventanilla', 'funcionario']);
const sesiones = new Map();
const DURACION_SESION = 8 * 60 * 60 * 1000;
const COSTO_BCRYPT = 12;
// Hash bcrypt ficticio de costo 12: iguala el trabajo del login cuando el
// correo no existe, sin depender de ninguna cuenta real.
const HASH_FICTICIO = '$2b$12$EUkwkY3e9YOP5r/mkFH32O9Uj6PUGn3nKHnfLcGyKcg9pLPlt2BeG';
const POLITICA_PASSWORD = 'Mínimo 10 caracteres; incluye una mayúscula, una minúscula, un número y un símbolo. No se permiten espacios. Máximo 72 bytes UTF-8.';

function errorHTTP(res, status, message) {
    return res.status(status).json({ success: false, message });
}

function configuracionUsuarioValida(usuario) {
    return ROLES.has(usuario.rol) &&
        (usuario.rol === 'funcionario'
            ? Number.isInteger(usuario.dependencia_id) && usuario.dependencia_id > 0
            : usuario.dependencia_id === null);
}

async function hashPassword(password) {
    if (!passwordValido(password)) throw new Error(POLITICA_PASSWORD);
    return bcrypt.hash(password, COSTO_BCRYPT);
}

// scrypt y bcrypt de costo menor se actualizan tras un login correcto.
function necesitaRehash(guardado) {
    return guardado.startsWith('scrypt:') || bcrypt.getRounds(guardado) < COSTO_BCRYPT;
}

async function verificarPassword(password, guardado) {
    if (typeof password !== 'string' || typeof guardado !== 'string') return false;
    if (/^\$2[ab]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(guardado)) {
        if (Buffer.byteLength(password, 'utf8') > 72 || password.includes('\0')) return false;
        return bcrypt.compare(password, guardado);
    }
    if (typeof guardado !== 'string' ||
        !/^scrypt:[a-f0-9]{32}:[a-f0-9]{128}$/.test(guardado)) {
        return false;
    }
    const [, sal, hash] = guardado.split(':');
    const calculado = await scrypt(password, sal, 64);
    return crypto.timingSafeEqual(calculado, Buffer.from(hash, 'hex'));
}

// Mantiene el mismo costo observable que verificarPassword cuando el correo no
// existe, sin revelar por tiempo si la cuenta interna esta registrada.
async function compararPasswordFicticia(password) {
    if (typeof password !== 'string' ||
        Buffer.byteLength(password, 'utf8') > 72 || password.includes('\0')) {
        return false;
    }
    await bcrypt.compare(password, HASH_FICTICIO);
    return false;
}

function huellaPassword(hashGuardado) {
    return crypto.createHash('sha256').update(hashGuardado).digest('hex');
}

function huellaCoincide(sesion, hashGuardado) {
    if (!sesion?.huellaPassword || typeof hashGuardado !== 'string') return false;
    const vigente = huellaPassword(hashGuardado);
    return vigente.length === sesion.huellaPassword.length &&
        crypto.timingSafeEqual(Buffer.from(vigente), Buffer.from(sesion.huellaPassword));
}

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function crearSesion(usuarioId, hashPassword) {
    if (typeof hashPassword !== 'string' || !hashPassword) {
        throw new TypeError('crearSesion requiere el hash de password vigente.');
    }
    const ahora = Date.now();
    for (const [clave, sesion] of sesiones) {
        if (sesion.expira <= ahora) sesiones.delete(clave);
    }
    const token = crypto.randomBytes(32).toString('hex');
    sesiones.set(hashToken(token), {
        usuarioId,
        huellaPassword: huellaPassword(hashPassword),
        expira: ahora + DURACION_SESION,
        idSesion: crypto.randomUUID()
    });
    return token;
}

function revocarSesiones(usuarioId) {
    for (const [clave, sesion] of sesiones) {
        if (sesion.usuarioId === usuarioId) sesiones.delete(clave);
    }
}

async function autenticar(req, res, next) {
    const coincidencia = /^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization') || '');
    const clave = coincidencia ? hashToken(coincidencia[1]) : null;
    const sesion = clave ? sesiones.get(clave) : null;
    if (!sesion || sesion.expira <= Date.now()) {
        if (clave) sesiones.delete(clave);
        return errorHTTP(res, 401, 'Inicia sesion nuevamente; el token falta, es invalido o expiro.');
    }
    try {
        const [rows] = await pool.execute(
             `SELECT u.id, u.nombre, u.email, u.rol, u.dependencia_id, u.activo,
                     u.password, d.nombre AS dependencia_nombre, d.activo AS dependencia_activa
             FROM usuarios u
             LEFT JOIN dependencias d ON d.id = u.dependencia_id
             WHERE u.id = ?`,
            [sesion.usuarioId]
        );
        if (rows[0] && rows[0].activo !== 1) {
            revocarSesiones(rows[0].id);
            return errorHTTP(res, 403, 'La cuenta esta inactiva. Contacta al administrador.');
        }
        if (!rows[0] || !configuracionUsuarioValida(rows[0]) ||
            (rows[0].rol === 'funcionario' &&
                (!rows[0].dependencia_nombre || rows[0].dependencia_activa !== 1))) {
            if (rows[0]?.rol === 'funcionario' && rows[0].dependencia_activa !== 1) {
                revocarSesiones(rows[0].id);
            } else {
                sesiones.delete(clave);
            }
            return errorHTTP(res, 403, 'El usuario no tiene una asignacion de rol y dependencia valida.');
        }
        if (!huellaCoincide(sesion, rows[0].password)) {
            sesiones.delete(clave);
            return errorHTTP(res, 401, 'Inicia sesion nuevamente; el token falta, es invalido o expiro.');
        }
        const { password: hashVigente, ...usuario } = rows[0];
        req.usuario = usuario;
        req.claveSesion = clave;
        req.idSesion = sesion.idSesion;
        return next();
    } catch (error) {
        return next(error);
    }
}

async function revalidarCuentaParaCommit(connection, usuarioId) {
    const [rows] = await connection.execute(
         `SELECT u.id, u.rol, u.dependencia_id, u.activo, d.nombre AS dependencia_nombre,
                 d.activo AS dependencia_activa
         FROM usuarios u
         LEFT JOIN dependencias d ON d.id = u.dependencia_id
         WHERE u.id = ?
         FOR UPDATE`,
        [usuarioId]
    );
    const usuario = rows[0];
    return Boolean(usuario && usuario.activo === 1 &&
         configuracionUsuarioValida(usuario) &&
         (usuario.rol !== 'funcionario' ||
             (usuario.dependencia_nombre && usuario.dependencia_activa === 1)));
}

async function bloquearCatalogoDependencias(connection) {
    await connection.execute(
        'SELECT id FROM dependencias ORDER BY id FOR UPDATE'
    );
}

async function asignarDependenciaARadicadosGlobales(connection, req, dependenciaId) {
    const [pendientes] = await connection.execute(
        `SELECT r.numero_radicado FROM radicados r
         WHERE r.destino_todas_dependencias = 1
           AND NOT EXISTS (
               SELECT 1 FROM radicado_dependencias rd
               WHERE rd.numero_radicado = r.numero_radicado
                 AND rd.dependencia_id = ?
           )`,
        [dependenciaId]
    );
    if (!pendientes.length) return;
    await connection.execute(
        `INSERT IGNORE INTO radicado_dependencias (numero_radicado, dependencia_id)
         SELECT numero_radicado, ? FROM radicados WHERE destino_todas_dependencias = 1`,
        [dependenciaId]
    );
    const [asignaciones] = await connection.execute(
        `SELECT rd.id, rd.numero_radicado, rd.dependencia_id, d.nombre
         FROM radicado_dependencias rd
         JOIN dependencias d ON d.id = rd.dependencia_id
         WHERE rd.dependencia_id = ? AND rd.numero_radicado IN (
             SELECT numero_radicado FROM radicados WHERE destino_todas_dependencias = 1
         )`,
        [dependenciaId]
    );
    const numerosPendientes = new Set(pendientes.map(({ numero_radicado }) => numero_radicado));
    for (const asignacion of asignaciones) {
        if (!numerosPendientes.has(asignacion.numero_radicado)) continue;
        await registrarEventoRadicado(connection, req, {
            numeroRadicado: asignacion.numero_radicado,
            tipo: 'radicado_asignado',
            dependenciaId: asignacion.dependencia_id,
            dependenciaNombre: asignacion.nombre,
            radicadoDependenciaId: asignacion.id,
            valorNuevo: asignacion.nombre,
            motivo: 'Radicado global asignado a nueva dependencia activa.'
        });
    }
}

function permitirRoles(...roles) {
    return (req, res, next) => {
        if (!req.usuario || !roles.includes(req.usuario.rol)) {
            return errorHTTP(res, 403, 'Tu rol no permite realizar esta accion.');
        }
        return next();
    };
}

function filtroDependencia(usuario, alias = 'r') {
    if (!configuracionUsuarioValida(usuario)) {
        throw new Error('No se puede consultar sin un usuario y una dependencia validos.');
    }
    return usuario.rol === 'funcionario'
        ? {
            sql: `(${alias}.dependencia_destino_id = ? OR EXISTS (
                SELECT 1 FROM radicado_dependencias rdx
                WHERE rdx.numero_radicado = ${alias}.numero_radicado
                  AND rdx.dependencia_id = ?
            ))`,
            valores: [usuario.dependencia_id, usuario.dependencia_id]
        }
        : { sql: '1 = 1', valores: [] };
}

function filtroLecturaRadicado(usuario, alias = 'r') {
    const filtro = filtroDependencia(usuario, alias);
    if (usuario.rol !== 'funcionario') return filtro;
    return {
        sql: `(${filtro.sql} OR (
            LOWER(TRIM(COALESCE(${alias}.tipo_comunicacion, ''))) = 'interna'
            AND ${alias}.dependencia_remitente_id = ?
        ))`,
        valores: [...filtro.valores, usuario.dependencia_id]
    };
}

function filtroGestionRadicado(usuario, alias = 'r') {
    return filtroDependencia(usuario, alias);
}

async function autorizarRadicado(req, res, next) {
    try {
        const filtro = filtroLecturaRadicado(req.usuario);
        const [rows] = await pool.execute(
            `SELECT r.id FROM radicados r WHERE r.numero_radicado = ? AND ${filtro.sql} LIMIT 1`,
            [req.params.numero_radicado, ...filtro.valores]
        );
        if (!rows.length) {
            return errorHTTP(res, 404, 'Radicado no encontrado o fuera de tu dependencia.');
        }
        return next();
    } catch (error) {
        return next(error);
    }
}

function crearMiddlewareAutorizarGestionRadicado(poolAutorizacion = pool) {
    return async function autorizarGestionRadicado(req, res, next) {
        try {
            const filtro = filtroGestionRadicado(req.usuario);
            const [rows] = await poolAutorizacion.execute(
                `SELECT r.id FROM radicados r WHERE r.numero_radicado = ? AND ${filtro.sql} LIMIT 1`,
                [req.params.numero_radicado, ...filtro.valores]
            );
            if (!rows.length) {
                return errorHTTP(res, 404, 'Radicado no encontrado o fuera de tu dependencia.');
            }
            return next();
        } catch (error) {
            return next(error);
        }
    };
}

const autorizarGestionRadicado = crearMiddlewareAutorizarGestionRadicado();

function datosUsuario(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    if (body.dependencia_id !== undefined && body.dependencia_id !== null &&
        typeof body.dependencia_id !== 'number' && typeof body.dependencia_id !== 'string') {
        return null;
    }
    const nombre = typeof body.nombre === 'string' ? body.nombre.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const dependenciaId = body.dependencia_id === null || body.dependencia_id === undefined
        ? null : Number(body.dependencia_id);
    const usuario = { nombre, email, rol: body.rol, dependencia_id: dependenciaId };
    if (!nombre || nombre.length > 150 || email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        !configuracionUsuarioValida(usuario)) {
        return null;
    }
    return usuario;
}

function passwordValido(password) {
    return typeof password === 'string' && Array.from(password).length >= 10 &&
        Buffer.byteLength(password, 'utf8') <= 72 && !password.includes('\0') &&
        !/\s/u.test(password) &&
        /\p{Lu}/u.test(password) && /\p{Ll}/u.test(password) &&
        /[0-9]/.test(password) && /[^\p{L}\p{N}\s]/u.test(password);
}

const router = express.Router();

router.post('/auth/login', async (req, res, next) => {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || !email.trim() || email.length > 254 ||
        typeof password !== 'string' || password.length > 128) {
        return errorHTTP(res, 400, 'Indica email y password validos.');
    }
    try {
        let reserva;
        try {
            reserva = await limitesLogin.reservarIntento(email, req.ip);
        } catch (error) {
            console.error('No se pudo aplicar el limite compartido de login:', error);
            return errorHTTP(res, 503, 'Inicio de sesion temporalmente no disponible. Intenta mas tarde.');
        }
        if (!reserva.permitido) {
            res.set('Retry-After', String(reserva.reintentarEn));
            return errorHTTP(res, 429, 'Demasiados intentos. Espera antes de reintentar.');
        }
        await limitesLogin.esperarDemora(reserva.demoraMs);
        const [rows] = await pool.execute(
             `SELECT u.*, d.nombre AS dependencia_nombre, d.activo AS dependencia_activa
             FROM usuarios u LEFT JOIN dependencias d ON d.id = u.dependencia_id
             WHERE u.email = ? LIMIT 1`,
            [email.trim().toLowerCase()]
        );
        const usuario = rows[0];
        if (!usuario) {
            await compararPasswordFicticia(password);
            return errorHTTP(res, 401, 'Credenciales incorrectas.');
        }
        if (!await verificarPassword(password, usuario.password)) {
            return errorHTTP(res, 401, 'Credenciales incorrectas.');
        }
        if (usuario.activo !== 1) {
            revocarSesiones(usuario.id);
            return errorHTTP(res, 403, 'La cuenta esta inactiva. Contacta al administrador.');
        }
        if (!configuracionUsuarioValida(usuario)) {
            return errorHTTP(res, 403, 'El usuario tiene una configuracion de rol o dependencia invalida.');
        }
        if (usuario.rol === 'funcionario' &&
            (!usuario.dependencia_nombre || usuario.dependencia_activa !== 1)) {
            revocarSesiones(usuario.id);
            return errorHTTP(res, 403, 'La dependencia del usuario esta inactiva.');
        }
        let hashVigente = usuario.password;
        if (necesitaRehash(usuario.password) &&
            Buffer.byteLength(password, 'utf8') <= 72 && !password.includes('\0')) {
            const nuevoHash = await bcrypt.hash(password, COSTO_BCRYPT);
            const [actualizacion] = await pool.execute(
                'UPDATE usuarios SET password = ? WHERE id = ? AND password = ? AND activo = 1',
                [nuevoHash, usuario.id, usuario.password]
            );
            if (!actualizacion.affectedRows) {
                return errorHTTP(res, 409, 'La cuenta cambio durante el login. Inicia sesion nuevamente.');
            }
            hashVigente = nuevoHash;
        }
        const { password: hash, ...publico } = usuario;
        return res.json({ success: true, token: crearSesion(usuario.id, hashVigente), usuario: publico });
    } catch (error) {
        return next(error);
    }
});

router.get('/auth/me', autenticar, (req, res) => {
    res.json({ success: true, usuario: req.usuario });
});

router.post('/auth/logout', autenticar, (req, res) => {
    sesiones.delete(req.claveSesion);
    res.json({ success: true, message: 'Sesion cerrada.' });
});

router.get('/dependencias', autenticar, async (req, res, next) => {
    const incluirInactivos = req.query.incluir_inactivos;
    if (incluirInactivos !== undefined && incluirInactivos !== '0' && incluirInactivos !== '1') {
        return errorHTTP(res, 400, 'incluir_inactivos debe ser 0 o 1.');
    }
    if (incluirInactivos === '1' && req.usuario.rol !== 'administrador') {
        return errorHTTP(res, 403, 'Solo el administrador puede consultar el catalogo completo.');
    }
    try {
        const [rows] = await pool.execute(
            `SELECT id, nombre, activo FROM dependencias
             WHERE (? IS NULL OR id = ?)
               AND (activo = 1 OR ? = 1) ORDER BY nombre`,
            req.usuario.rol === 'funcionario'
                ? [req.usuario.dependencia_id, req.usuario.dependencia_id, 1]
                : [null, null, incluirInactivos === '1' ? 1 : 0]
        );
        res.json({ success: true, dependencias: rows });
    } catch (error) { next(error); }
});

router.post('/dependencias', autenticar, permitirRoles('administrador'), async (req, res, next) => {
    const nombre = typeof req.body?.nombre === 'string' ? req.body.nombre.trim() : '';
    if (!nombre || nombre.length > 150) {
        return errorHTTP(res, 400, 'El nombre de la dependencia es obligatorio (maximo 150 caracteres).');
    }
    let connection;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        if (!await revalidarCuentaParaCommit(connection, req.usuario.id)) {
            throw Object.assign(new Error('La cuenta o su dependencia ya no esta activa.'), { status: 403 });
        }
        await bloquearCatalogoDependencias(connection);
        const [result] = await connection.execute('INSERT INTO dependencias (nombre) VALUES (?)', [nombre]);
        await asignarDependenciaARadicadosGlobales(connection, req, result.insertId);
        await connection.commit();
        res.status(201).json({ success: true, dependencia: { id: result.insertId, nombre, activo: 1 } });
    } catch (error) {
        ({ connection, error } = await revertirTrasError(connection, error));
        if (error.status === 403) return errorHTTP(res, 403, error.message);
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

router.get('/dependencias/:id', autenticar, permitirRoles('administrador'), async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
        return errorHTTP(res, 400, 'ID de dependencia invalido.');
    }
    try {
        const [rows] = await pool.execute('SELECT id, nombre, activo FROM dependencias WHERE id = ?', [id]);
        if (!rows.length) return errorHTTP(res, 404, 'Dependencia no encontrada.');
        res.json({ success: true, dependencia: rows[0] });
    } catch (error) { next(error); }
});

router.put('/dependencias/:id', autenticar, permitirRoles('administrador'), async (req, res, next) => {
    const id = Number(req.params.id);
    const nombre = typeof req.body?.nombre === 'string' ? req.body.nombre.trim() : '';
    if (!Number.isSafeInteger(id) || id < 1 || !nombre || nombre.length > 150 ||
        req.body?.activo !== undefined) {
        return errorHTTP(res, 400, 'Indica un ID valido y un nombre de 1 a 150 caracteres.');
    }
    try {
        const [result] = await pool.execute('UPDATE dependencias SET nombre = ? WHERE id = ?', [nombre, id]);
        if (!result.affectedRows) return errorHTTP(res, 404, 'Dependencia no encontrada.');
        res.json({ success: true, dependencia: { id, nombre }, message: 'Dependencia actualizada.' });
    } catch (error) { next(error); }
});

router.patch('/dependencias/:id/estado', autenticar, permitirRoles('administrador'), async (req, res, next) => {
    const id = Number(req.params.id);
    const activo = req.body?.activo;
    if (!Number.isSafeInteger(id) || id < 1 || (activo !== 0 && activo !== 1)) {
        return errorHTTP(res, 400, 'Indica un ID valido y activo como 0 o 1.');
    }
    let connection;
    let reversionIntentada = false;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        if (!await revalidarCuentaParaCommit(connection, req.usuario.id)) {
            reversionIntentada = true;
            await connection.rollback();
            return errorHTTP(res, 403, 'La cuenta o su dependencia ya no esta activa.');
        }
        await bloquearCatalogoDependencias(connection);
        const [funcionarios] = activo === 0
            ? await connection.execute('SELECT id FROM usuarios WHERE dependencia_id = ?', [id])
            : [[]];
        const [result] = await connection.execute('UPDATE dependencias SET activo = ? WHERE id = ?', [activo, id]);
        if (!result.affectedRows) {
            reversionIntentada = true;
            await connection.rollback();
            return errorHTTP(res, 404, 'Dependencia no encontrada.');
        }
        if (activo === 1) {
            await asignarDependenciaARadicadosGlobales(connection, req, id);
        }
        await connection.commit();
        if (activo === 0) {
            for (const funcionario of funcionarios) revocarSesiones(funcionario.id);
        }
        res.json({
            success: true, dependencia: { id, activo },
            message: activo === 1 ? 'Dependencia activada.' : 'Dependencia inactivada.'
        });
    } catch (error) {
        ({ connection, error } = await revertirTrasError(connection, error, reversionIntentada));
        next(error);
    } finally {
        if (connection) connection.release();
    }
});

router.get('/usuarios/ventanilla', autenticar, permitirRoles('administrador'), async (req, res, next) => {
    try {
        const [rows] = await pool.execute(
            "SELECT id, nombre FROM usuarios WHERE rol = 'ventanilla' AND activo = 1 ORDER BY nombre"
        );
        res.json({ success: true, usuarios: rows });
    } catch (error) { next(error); }
});

router.get('/usuarios', autenticar, permitirRoles('administrador'), async (req, res, next) => {
    try {
        const [rows] = await pool.query('SELECT id, nombre, email, rol, dependencia_id, activo FROM usuarios ORDER BY nombre');
        res.json({ success: true, usuarios: rows });
    } catch (error) { next(error); }
});

router.get('/usuarios/:id', autenticar, permitirRoles('administrador'), async (req, res, next) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) {
        return errorHTTP(res, 400, 'ID de usuario invalido.');
    }
    try {
        const [rows] = await pool.execute(
            'SELECT id, nombre, email, rol, dependencia_id, activo FROM usuarios WHERE id = ?',
            [id]
        );
        if (!rows.length) return errorHTTP(res, 404, 'Usuario no encontrado.');
        res.json({ success: true, usuario: rows[0] });
    } catch (error) { next(error); }
});

router.post('/usuarios', autenticar, permitirRoles('administrador'), async (req, res, next) => {
    const usuario = datosUsuario(req.body);
    if (!usuario || !passwordValido(req.body.password)) {
        return errorHTTP(res, 400, `Datos invalidos. ${POLITICA_PASSWORD} Funcionario requiere dependencia; los otros roles, NULL.`);
    }
    try {
        const password = await hashPassword(req.body.password);
        const [result] = await pool.execute(
            'INSERT INTO usuarios (nombre, email, password, rol, dependencia_id) VALUES (?, ?, ?, ?, ?)',
            [usuario.nombre, usuario.email, password, usuario.rol, usuario.dependencia_id]
        );
        res.status(201).json({ success: true, usuario: { id: result.insertId, ...usuario, activo: 1 } });
    } catch (error) { next(error); }
});

router.put('/usuarios/:id', autenticar, permitirRoles('administrador'), async (req, res, next) => {
    const id = Number(req.params.id);
    const usuario = datosUsuario(req.body);
    if (!Number.isSafeInteger(id) || id < 1 || !usuario ||
        (req.body.password !== undefined && !passwordValido(req.body.password))) {
        return errorHTTP(res, 400, `Datos de usuario invalidos. ${POLITICA_PASSWORD}`);
    }
    if (id === req.usuario.id && usuario.rol !== 'administrador') {
        return errorHTTP(res, 409, 'No puedes quitarte tu propio rol de administrador.');
    }
    try {
        const password = req.body.password === undefined ? null : await hashPassword(req.body.password);
        const [result] = await pool.execute(
            `UPDATE usuarios SET nombre = ?, email = ?, rol = ?, dependencia_id = ?,
                password = COALESCE(?, password) WHERE id = ?`,
            [usuario.nombre, usuario.email, usuario.rol, usuario.dependencia_id, password, id]
        );
        if (!result.affectedRows) return errorHTTP(res, 404, 'Usuario no encontrado.');
        revocarSesiones(id);
        res.json({ success: true, usuario: { id, ...usuario }, message: 'Usuario actualizado; sus sesiones se revocaron.' });
    } catch (error) { next(error); }
});

router.patch('/usuarios/:id/estado', autenticar, permitirRoles('administrador'), async (req, res, next) => {
    const id = Number(req.params.id);
    const activo = req.body?.activo;
    if (!Number.isSafeInteger(id) || id < 1 || (activo !== 0 && activo !== 1)) {
        return errorHTTP(res, 400, 'Indica un ID valido y activo como 0 o 1.');
    }
    if (id === req.usuario.id && activo === 0) {
        return errorHTTP(res, 409, 'No puedes inactivar tu propia cuenta de administrador.');
    }
    try {
        const [result] = await pool.execute('UPDATE usuarios SET activo = ? WHERE id = ?', [activo, id]);
        if (!result.affectedRows) return errorHTTP(res, 404, 'Usuario no encontrado.');
        revocarSesiones(id);
        res.json({
            success: true, usuario: { id, activo },
            message: activo === 1
                ? 'Usuario activado; debe iniciar sesion nuevamente.'
                : 'Usuario inactivado; sus sesiones se revocaron.'
        });
    } catch (error) { next(error); }
});

module.exports = {
    router, autenticar, permitirRoles, filtroDependencia, filtroLecturaRadicado, filtroGestionRadicado, autorizarRadicado,
    autorizarGestionRadicado, crearMiddlewareAutorizarGestionRadicado,
    hashPassword, verificarPassword, passwordValido, POLITICA_PASSWORD,
    crearSesion, revocarSesiones, revalidarCuentaParaCommit, bloquearCatalogoDependencias, datosUsuario
};
