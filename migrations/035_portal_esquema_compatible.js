const TABLAS = [
    'portal_accesos_radicado',
    'entregas_web_ciudadano',
    'publicaciones_portal_respuesta',
    'eventos_portal_respuesta',
];

const CONTRATO_PORTAL = {
    reglas: {
        pin: 'hash_bcrypt_y_pin_cifrado_aes_256_gcm_para_reimpresion',
        publicacion: 'historial_append_only_y_ultima_accion_controla_visibilidad',
        acceso: 'evento_por_acceso_correcto',
        descarga: 'un_evento_por_documento',
        acuse: 'clave_unica_y_primera_entrega_final_vigente',
    },
    portal_accesos_radicado: {
        motor: 'InnoDB',
        colacion_tabla: 'utf8mb4_unicode_ci',
        columnas: [
            ['numero_radicado', 'igual_a_radicados.numero_radicado', 'NO', null],
            ['pin_hash', 'char(60)', 'NO', null, 'ascii_bin'],
            ['pin_cifrado', 'varbinary(255)', 'YES', null],
            ['activo', 'tinyint(1)', 'NO', '1'],
            ['version', 'int unsigned', 'NO', '1'],
            ['creado_en_utc', 'datetime(6)', 'NO', null],
            ['actualizado_en_utc', 'datetime(6)', 'NO', null],
        ],
        indices: {
            PRIMARY: [0, ['numero_radicado']],
        },
        clavesForaneas: [
            ['fk_portal_acceso_radicado', ['numero_radicado'], 'radicados', ['numero_radicado'], 'RESTRICT', 'RESTRICT'],
        ],
    },
    entregas_web_ciudadano: {
        motor: 'InnoDB',
        colacion_tabla: 'utf8mb4_unicode_ci',
        columnas: [
            ['id', 'bigint unsigned', 'NO', 'auto_increment'],
            ['respuesta_id', 'int', 'NO', null],
            ['numero_radicado', 'igual_a_radicados.numero_radicado', 'NO', null],
            ['actor_tipo', "enum('ciudadano','entidad_externa')", 'NO', null],
            ['canal', "enum('digital_web')", 'NO', "'digital_web'"],
            ['fecha_acuse_utc', 'datetime(6)', 'NO', null],
            ['clave', 'char(36)', 'NO', null, 'ascii_bin'],
            ['creado_en_utc', 'datetime(6)', 'NO', null],
            ['anulado_en_utc', 'datetime(6)', 'YES', null],
            ['anulador_id', 'int', 'YES', null],
            ['anulador_nombre', 'varchar(150)', 'YES', null],
            ['motivo_anulacion', 'varchar(2000)', 'YES', null],
        ],
        indices: {
            PRIMARY: [0, ['id']],
            uq_entrega_web_clave: [0, ['clave']],
            idx_entrega_web_respuesta: [1, ['respuesta_id', 'id']],
            idx_entrega_web_radicado: [1, ['numero_radicado', 'id']],
        },
        clavesForaneas: [
            ['fk_entrega_web_respuesta', ['respuesta_id'], 'respuestas_radicado', ['id'], 'RESTRICT', 'RESTRICT'],
            ['fk_entrega_web_radicado', ['numero_radicado'], 'radicados', ['numero_radicado'], 'RESTRICT', 'RESTRICT'],
            ['fk_entrega_web_anulador', ['anulador_id'], 'usuarios', ['id'], 'RESTRICT', 'RESTRICT'],
        ],
    },
    publicaciones_portal_respuesta: {
        motor: 'InnoDB',
        colacion_tabla: 'utf8mb4_unicode_ci',
        columnas: [
            ['id', 'bigint unsigned', 'NO', 'auto_increment'],
            ['respuesta_id', 'int', 'NO', null],
            ['numero_radicado', 'igual_a_radicados.numero_radicado', 'NO', null],
            ['accion', "enum('publicada','retirada')", 'NO', null],
            ['actor_id', 'int', 'NO', null],
            ['actor_nombre', 'varchar(150)', 'NO', null],
            ['actor_rol', "enum('administrador','ventanilla')", 'NO', null],
            ['ocurrido_en_utc', 'datetime(6)', 'NO', null],
        ],
        indices: {
            PRIMARY: [0, ['id']],
            idx_publicacion_portal_respuesta: [1, ['respuesta_id', 'id']],
            idx_publicacion_portal_radicado: [1, ['numero_radicado', 'id']],
        },
        clavesForaneas: [
            ['fk_publicacion_portal_respuesta', ['respuesta_id'], 'respuestas_radicado', ['id'], 'RESTRICT', 'RESTRICT'],
            ['fk_publicacion_portal_radicado', ['numero_radicado'], 'radicados', ['numero_radicado'], 'RESTRICT', 'RESTRICT'],
            ['fk_publicacion_portal_actor', ['actor_id'], 'usuarios', ['id'], 'RESTRICT', 'RESTRICT'],
        ],
    },
    eventos_portal_respuesta: {
        motor: 'InnoDB',
        colacion_tabla: 'utf8mb4_unicode_ci',
        columnas: [
            ['id', 'bigint unsigned', 'NO', 'auto_increment'],
            ['numero_radicado', 'igual_a_radicados.numero_radicado', 'NO', null],
            ['respuesta_id', 'int', 'YES', null],
            ['documento_id', 'int', 'YES', null],
            ['tipo', "enum('acceso','descarga')", 'NO', null],
            ['ocurrido_en_utc', 'datetime(6)', 'NO', null],
        ],
        indices: {
            PRIMARY: [0, ['id']],
            uq_evento_portal_documento: [0, ['documento_id']],
            idx_evento_portal_radicado: [1, ['numero_radicado', 'id']],
            idx_evento_portal_respuesta: [1, ['respuesta_id', 'id']],
        },
        clavesForaneas: [
            ['fk_evento_portal_radicado', ['numero_radicado'], 'radicados', ['numero_radicado'], 'RESTRICT', 'RESTRICT'],
            ['fk_evento_portal_respuesta', ['respuesta_id'], 'respuestas_radicado', ['id'], 'RESTRICT', 'RESTRICT'],
            ['fk_evento_portal_documento', ['documento_id'], 'documentos_respuesta', ['id'], 'RESTRICT', 'RESTRICT'],
        ],
    },
};

function errorEsquema(mensaje) {
    const error = new Error(mensaje);
    error.code = 'ESQUEMA_PORTAL_INCOMPATIBLE';
    return error;
}

function normalizarTipo(valor) {
    return String(valor || '')
        .replace(/\b(int|bigint)\(\d+\)/gi, '$1')
        .replace(/\s+/g, '')
        .toLowerCase();
}

function normalizarDefault(valor) {
    if (valor === null || valor === undefined) return null;
    const normalizado = String(valor).replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1');
    return /^null$/i.test(normalizado.trim()) ? null : normalizado;
}

async function obtenerBase(connection) {
    const [[fila]] = await connection.query('SELECT DATABASE() AS nombre');
    if (!fila?.nombre) throw errorEsquema('La conexión no tiene una base seleccionada.');
    return fila.nombre;
}

async function obtenerDefinicionRadicado(connection, base) {
    const [columnas] = await connection.execute(
        `SELECT COLUMN_TYPE,IS_NULLABLE,CHARACTER_SET_NAME,COLLATION_NAME
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=? AND TABLE_NAME='radicados' AND COLUMN_NAME='numero_radicado'`,
        [base]
    );
    const columna = columnas[0];
    if (!columna || columna.IS_NULLABLE !== 'NO' ||
        !/^varchar\(\d+\)$/i.test(columna.COLUMN_TYPE) ||
        !/^[a-z0-9_]+$/i.test(columna.CHARACTER_SET_NAME || '') ||
        !/^[a-z0-9_]+$/i.test(columna.COLLATION_NAME || '')) {
        throw errorEsquema('radicados.numero_radicado no tiene una definición VARCHAR compatible.');
    }
    const [indices] = await connection.execute(
        `SELECT INDEX_NAME,NON_UNIQUE,COLUMN_NAME,SEQ_IN_INDEX
         FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA=? AND TABLE_NAME='radicados'`,
        [base]
    );
    const unico = new Map();
    for (const indice of indices) {
        if (Number(indice.NON_UNIQUE) !== 0) continue;
        if (!unico.has(indice.INDEX_NAME)) unico.set(indice.INDEX_NAME, []);
        unico.get(indice.INDEX_NAME).push(indice);
    }
    if (![...unico.values()].some(campos =>
        campos.length === 1 && campos[0].COLUMN_NAME === 'numero_radicado' &&
        Number(campos[0].SEQ_IN_INDEX) === 1)) {
        throw errorEsquema('radicados.numero_radicado requiere una clave única para las claves foráneas.');
    }
    return columna;
}

async function compararTabla(connection, base, tabla, padre) {
    const contrato = CONTRATO_PORTAL[tabla];
    const [[metadatos]] = await connection.execute(
        `SELECT ENGINE,TABLE_COLLATION FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=? AND TABLE_NAME=?`,
        [base, tabla]
    );
    if (!metadatos || metadatos.ENGINE !== contrato.motor ||
        metadatos.TABLE_COLLATION !== contrato.colacion_tabla) {
        throw errorEsquema(`Motor o colación incompatible en ${tabla}.`);
    }

    const [columnas] = await connection.execute(
        `SELECT COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,
                CHARACTER_SET_NAME,COLLATION_NAME
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=? AND TABLE_NAME=? ORDER BY ORDINAL_POSITION`,
        [base, tabla]
    );
    if (columnas.length !== contrato.columnas.length) {
        throw errorEsquema(`Cantidad de columnas incompatible en ${tabla}.`);
    }
    for (let indice = 0; indice < contrato.columnas.length; indice++) {
        const [nombre, tipo, nulable, defecto, colacion] = contrato.columnas[indice];
        const real = columnas[indice];
        const tipoEsperado = tipo === 'igual_a_radicados.numero_radicado'
            ? padre.COLUMN_TYPE : tipo;
        const colacionEsperada = tipo === 'igual_a_radicados.numero_radicado'
            ? padre.COLLATION_NAME : colacion;
        const charsetEsperado = tipo === 'igual_a_radicados.numero_radicado'
            ? padre.CHARACTER_SET_NAME : colacion === 'ascii_bin' ? 'ascii' : undefined;
        const extraEsperado = defecto === 'auto_increment' ? 'auto_increment' : '';
        const defaultEsperado = defecto === 'auto_increment' ? null : defecto;
        if (real.COLUMN_NAME !== nombre ||
            normalizarTipo(real.COLUMN_TYPE) !== normalizarTipo(tipoEsperado) ||
            real.IS_NULLABLE !== nulable ||
            normalizarDefault(real.COLUMN_DEFAULT) !== normalizarDefault(defaultEsperado) ||
            String(real.EXTRA || '').toLowerCase() !== extraEsperado ||
            (colacionEsperada && real.COLLATION_NAME !== colacionEsperada) ||
            (charsetEsperado && real.CHARACTER_SET_NAME !== charsetEsperado)) {
            throw errorEsquema(`Definición incompatible en ${tabla}.${nombre}.`);
        }
    }

    const [indices] = await connection.execute(
        `SELECT INDEX_NAME,NON_UNIQUE,COLUMN_NAME,SEQ_IN_INDEX
         FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA=? AND TABLE_NAME=? ORDER BY INDEX_NAME,SEQ_IN_INDEX`,
        [base, tabla]
    );
    for (const [nombre, [noUnico, campos]] of Object.entries(contrato.indices)) {
        const encontrados = indices.filter(indice => indice.INDEX_NAME === nombre);
        if (encontrados.length !== campos.length || encontrados.some((indice, posicion) =>
            Number(indice.NON_UNIQUE) !== noUnico ||
            indice.COLUMN_NAME !== campos[posicion] ||
            Number(indice.SEQ_IN_INDEX) !== posicion + 1)) {
            throw errorEsquema(`Índice incompatible: ${tabla}.${nombre}.`);
        }
    }

    const [claves] = await connection.execute(
        `SELECT k.CONSTRAINT_NAME,k.COLUMN_NAME,k.REFERENCED_TABLE_NAME,
                k.REFERENCED_COLUMN_NAME,k.REFERENCED_TABLE_SCHEMA,
                r.UPDATE_RULE,r.DELETE_RULE
         FROM information_schema.KEY_COLUMN_USAGE k
         JOIN information_schema.REFERENTIAL_CONSTRAINTS r
           ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.TABLE_NAME=k.TABLE_NAME
          AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME
         WHERE k.TABLE_SCHEMA=? AND k.TABLE_NAME=? AND k.REFERENCED_TABLE_NAME IS NOT NULL`,
        [base, tabla]
    );
    if (claves.length !== contrato.clavesForaneas.length ||
        contrato.clavesForaneas.some(([nombre, campos, tablaPadre, camposPadre, update, del]) =>
            campos.some((campo, posicion) => !claves.some(clave =>
                clave.CONSTRAINT_NAME === nombre && clave.COLUMN_NAME === campo &&
                clave.REFERENCED_TABLE_NAME === tablaPadre &&
                clave.REFERENCED_COLUMN_NAME === camposPadre[posicion] &&
                clave.REFERENCED_TABLE_SCHEMA === base &&
                clave.UPDATE_RULE === update && clave.DELETE_RULE === del)))) {
        throw errorEsquema(`Claves foráneas incompatibles en ${tabla}.`);
    }
}

async function inspeccionar(connection) {
    const base = await obtenerBase(connection);
    const [filas] = await connection.execute(
        `SELECT TABLE_NAME FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (?,?,?,?)`,
        [base, ...TABLAS]
    );
    const presentes = new Set(filas.map(fila => fila.TABLE_NAME));
    if (presentes.size === 0) return { estado: 'ausente', cambios: TABLAS.length };
    if (presentes.size !== TABLAS.length) {
        return { estado: 'incompatible', cambios: 0, diagnostico: 'El esquema portal está parcial.' };
    }
    try {
        const padre = await obtenerDefinicionRadicado(connection, base);
        for (const tabla of TABLAS) await compararTabla(connection, base, tabla, padre);
        return { estado: 'sin_cambios', cambios: 0 };
    } catch (error) {
        return {
            estado: 'incompatible',
            cambios: 0,
            diagnostico: error.message,
        };
    }
}

async function crearTablas(connection, padre) {
    const numeroRadicado = `${padre.COLUMN_TYPE} CHARACTER SET ${padre.CHARACTER_SET_NAME} COLLATE ${padre.COLLATION_NAME}`;
    const ddl = [
        `CREATE TABLE portal_accesos_radicado (
            numero_radicado ${numeroRadicado} NOT NULL PRIMARY KEY,
            pin_hash CHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            pin_cifrado VARBINARY(255) NULL,
            activo TINYINT(1) NOT NULL DEFAULT 1,
            version INT UNSIGNED NOT NULL DEFAULT 1,
            creado_en_utc DATETIME(6) NOT NULL,
            actualizado_en_utc DATETIME(6) NOT NULL,
            CONSTRAINT fk_portal_acceso_radicado FOREIGN KEY(numero_radicado)
                REFERENCES radicados(numero_radicado) ON DELETE RESTRICT ON UPDATE RESTRICT
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
        `CREATE TABLE entregas_web_ciudadano (
            id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            respuesta_id INT NOT NULL,
            numero_radicado ${numeroRadicado} NOT NULL,
            actor_tipo ENUM('ciudadano','entidad_externa') NOT NULL,
            canal ENUM('digital_web') NOT NULL DEFAULT 'digital_web',
            fecha_acuse_utc DATETIME(6) NOT NULL,
            clave CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
            creado_en_utc DATETIME(6) NOT NULL,
            anulado_en_utc DATETIME(6) NULL,
            anulador_id INT NULL,
            anulador_nombre VARCHAR(150) NULL,
            motivo_anulacion VARCHAR(2000) NULL,
            CONSTRAINT fk_entrega_web_respuesta FOREIGN KEY(respuesta_id)
                REFERENCES respuestas_radicado(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
            CONSTRAINT fk_entrega_web_radicado FOREIGN KEY(numero_radicado)
                REFERENCES radicados(numero_radicado) ON DELETE RESTRICT ON UPDATE RESTRICT,
            CONSTRAINT fk_entrega_web_anulador FOREIGN KEY(anulador_id)
                REFERENCES usuarios(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
            UNIQUE KEY uq_entrega_web_clave(clave),
            INDEX idx_entrega_web_respuesta(respuesta_id,id),
            INDEX idx_entrega_web_radicado(numero_radicado,id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
        `CREATE TABLE publicaciones_portal_respuesta (
            id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            respuesta_id INT NOT NULL,
            numero_radicado ${numeroRadicado} NOT NULL,
            accion ENUM('publicada','retirada') NOT NULL,
            actor_id INT NOT NULL,
            actor_nombre VARCHAR(150) NOT NULL,
            actor_rol ENUM('administrador','ventanilla') NOT NULL,
            ocurrido_en_utc DATETIME(6) NOT NULL,
            CONSTRAINT fk_publicacion_portal_respuesta FOREIGN KEY(respuesta_id)
                REFERENCES respuestas_radicado(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
            CONSTRAINT fk_publicacion_portal_radicado FOREIGN KEY(numero_radicado)
                REFERENCES radicados(numero_radicado) ON DELETE RESTRICT ON UPDATE RESTRICT,
            CONSTRAINT fk_publicacion_portal_actor FOREIGN KEY(actor_id)
                REFERENCES usuarios(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
            INDEX idx_publicacion_portal_respuesta(respuesta_id,id),
            INDEX idx_publicacion_portal_radicado(numero_radicado,id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
        `CREATE TABLE eventos_portal_respuesta (
            id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
            numero_radicado ${numeroRadicado} NOT NULL,
            respuesta_id INT NULL,
            documento_id INT NULL,
            tipo ENUM('acceso','descarga') NOT NULL,
            ocurrido_en_utc DATETIME(6) NOT NULL,
            CONSTRAINT fk_evento_portal_radicado FOREIGN KEY(numero_radicado)
                REFERENCES radicados(numero_radicado) ON DELETE RESTRICT ON UPDATE RESTRICT,
            CONSTRAINT fk_evento_portal_respuesta FOREIGN KEY(respuesta_id)
                REFERENCES respuestas_radicado(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
            CONSTRAINT fk_evento_portal_documento FOREIGN KEY(documento_id)
                REFERENCES documentos_respuesta(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
            UNIQUE KEY uq_evento_portal_documento(documento_id),
            INDEX idx_evento_portal_radicado(numero_radicado,id),
            INDEX idx_evento_portal_respuesta(respuesta_id,id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    ];
    let creadas = 0;
    try {
        for (const sentencia of ddl) {
            await connection.query(sentencia);
            creadas++;
        }
    } catch (error) {
        throw new Error(`035 interrumpida tras ${creadas} CREATE; no se intentó reparar. ${error.message}`, {
            cause: error,
        });
    }
}

async function verificar(connection) {
    const resultado = await inspeccionar(connection);
    if (resultado.estado === 'sin_cambios') return true;
    throw errorEsquema(`Migración 035 no verificada: ${resultado.diagnostico || resultado.estado}.`);
}

async function migrar(connection, { aplicar = false } = {}) {
    if (typeof aplicar !== 'boolean') throw new TypeError('aplicar debe ser booleano.');
    const antes = await inspeccionar(connection);
    if (antes.estado === 'sin_cambios') return { estado: 'sin_cambios', cambios: 0 };
    if (antes.estado === 'incompatible') {
        throw errorEsquema(`Migración 035 no aplicable: ${antes.diagnostico}`);
    }
    if (!aplicar) return { estado: 'pendiente', cambios: TABLAS.length };

    const base = await obtenerBase(connection);
    const padre = await obtenerDefinicionRadicado(connection, base);
    await crearTablas(connection, padre);
    await verificar(connection);
    return { estado: 'aplicada', cambios: TABLAS.length };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    if (args.length !== 1 || !['--inspeccionar', '--verificar', '--aplicar'].includes(args[0])) {
        console.error('Uso: node migrations\\035_portal_esquema_compatible.js --inspeccionar|--verificar|--aplicar');
        process.exitCode = 1;
    } else {
        const pool = require('../db');
        (async () => {
            const connection = await pool.getConnection();
            try {
                if (args[0] === '--inspeccionar') console.log(JSON.stringify(await inspeccionar(connection)));
                else if (args[0] === '--verificar') {
                    await verificar(connection);
                    console.log('Migración 035 verificada.');
                } else {
                    console.log(JSON.stringify(await migrar(connection, { aplicar: true })));
                }
            } finally {
                connection.release();
                await pool.end();
            }
        })().catch(error => {
            console.error(error.message);
            process.exitCode = 1;
        });
    }
}

module.exports = { CONTRATO_PORTAL, TABLAS, inspeccionar, verificar, migrar };
