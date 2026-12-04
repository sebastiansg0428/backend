const TABLA_ACCESO = 'portal_accesos_radicado';
const TABLA_ENTREGA = 'entregas_web_ciudadano';

const DDL_ACCESO = `CREATE TABLE \`${TABLA_ACCESO}\` (
    numero_radicado VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_ai_ci NOT NULL PRIMARY KEY,
    pin_hash CHAR(60) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    activo TINYINT(1) NOT NULL DEFAULT 1,
    version INT UNSIGNED NOT NULL DEFAULT 1,
    creado_en_utc DATETIME(6) NOT NULL,
    actualizado_en_utc DATETIME(6) NOT NULL,
    CONSTRAINT fk_portal_acceso_radicado FOREIGN KEY(numero_radicado)
        REFERENCES radicados(numero_radicado) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

const DDL_ENTREGA = `CREATE TABLE \`${TABLA_ENTREGA}\` (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    respuesta_id INT NOT NULL,
    numero_radicado VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_ai_ci NOT NULL,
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

const DEFINICIONES = {
    [TABLA_ACCESO]: [
        ['numero_radicado', 'varchar(50)', 'NO', '', 'utf8mb4_uca1400_ai_ci'],
        ['pin_hash', 'char(60)', 'NO', '', 'ascii_bin'],
        ['activo', 'tinyint(1)', 'NO', '', null],
        ['version', 'int unsigned', 'NO', '', null],
        ['creado_en_utc', 'datetime(6)', 'NO', '', null],
        ['actualizado_en_utc', 'datetime(6)', 'NO', '', null],
    ],
    [TABLA_ENTREGA]: [
        ['id', 'bigint unsigned', 'NO', 'auto_increment', null],
        ['respuesta_id', 'int', 'NO', '', null],
        ['numero_radicado', 'varchar(50)', 'NO', '', 'utf8mb4_uca1400_ai_ci'],
        ['actor_tipo', "enum('ciudadano','entidad_externa')", 'NO', '', 'utf8mb4_unicode_ci'],
        ['canal', "enum('digital_web')", 'NO', '', 'utf8mb4_unicode_ci'],
        ['fecha_acuse_utc', 'datetime(6)', 'NO', '', null],
        ['clave', 'char(36)', 'NO', '', 'ascii_bin'],
        ['creado_en_utc', 'datetime(6)', 'NO', '', null],
        ['anulado_en_utc', 'datetime(6)', 'YES', '', null],
        ['anulador_id', 'int', 'YES', '', null],
        ['anulador_nombre', 'varchar(150)', 'YES', '', 'utf8mb4_unicode_ci'],
        ['motivo_anulacion', 'varchar(2000)', 'YES', '', 'utf8mb4_unicode_ci'],
    ],
};

const INDICES = {
    [TABLA_ACCESO]: { PRIMARY: [0, ['numero_radicado']] },
    [TABLA_ENTREGA]: {
        PRIMARY: [0, ['id']],
        uq_entrega_web_clave: [0, ['clave']],
        idx_entrega_web_respuesta: [1, ['respuesta_id', 'id']],
        idx_entrega_web_radicado: [1, ['numero_radicado', 'id']],
    },
};

const FKS = {
    [TABLA_ACCESO]: [
        ['fk_portal_acceso_radicado', 'numero_radicado', 'radicados', 'numero_radicado'],
    ],
    [TABLA_ENTREGA]: [
        ['fk_entrega_web_respuesta', 'respuesta_id', 'respuestas_radicado', 'id'],
        ['fk_entrega_web_radicado', 'numero_radicado', 'radicados', 'numero_radicado'],
        ['fk_entrega_web_anulador', 'anulador_id', 'usuarios', 'id'],
    ],
};

function diagnostico(error) {
    return error?.code || error?.message || 'No fue posible inspeccionar el esquema.';
}

function normalizarTipo(tipo) {
    return String(tipo || '').replace(/\b(int|bigint)\(\d+\)/gi, '$1').replace(/\s+/g, '').toLowerCase();
}

async function tablaAplicada(connection, tabla) {
    const [[base]] = await connection.query('SELECT DATABASE() AS nombre');
    const [tablas] = await connection.execute(
        `SELECT TABLE_NAME,ENGINE,TABLE_COLLATION FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=? AND TABLE_NAME=?`, [base.nombre, tabla]);
    if (!tablas.length) return false;
    if (tablas.length !== 1 || tablas[0].ENGINE !== 'InnoDB' || tablas[0].TABLE_COLLATION !== 'utf8mb4_unicode_ci') {
        throw new Error(`La tabla ${tabla} tiene motor o colacion incompatible.`);
    }

    const [columnas] = await connection.execute(
        `SELECT COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,EXTRA,COLLATION_NAME
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=? AND TABLE_NAME=? ORDER BY ORDINAL_POSITION`,
        [base.nombre, tabla]);
    const esperadas = DEFINICIONES[tabla];
    if (columnas.length !== esperadas.length || esperadas.some((esperada, indice) => {
        const real = columnas[indice];
        return real.COLUMN_NAME !== esperada[0] || normalizarTipo(real.COLUMN_TYPE) !== normalizarTipo(esperada[1]) ||
            real.IS_NULLABLE !== esperada[2] || real.EXTRA !== esperada[3] ||
            (esperada[4] && real.COLLATION_NAME !== esperada[4]);
    })) throw new Error(`Las columnas de ${tabla} son incompatibles.`);

    const [indices] = await connection.execute(
        `SELECT INDEX_NAME,NON_UNIQUE,COLUMN_NAME,SEQ_IN_INDEX
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=? AND TABLE_NAME=?
         ORDER BY INDEX_NAME,SEQ_IN_INDEX`, [base.nombre, tabla]);
    for (const [nombre, [noUnico, campos]] of Object.entries(INDICES[tabla])) {
        const encontrados = indices.filter(indice => indice.INDEX_NAME === nombre);
        if (encontrados.length !== campos.length || encontrados.some((indice, posicion) =>
            Number(indice.NON_UNIQUE) !== noUnico || indice.COLUMN_NAME !== campos[posicion])) {
            throw new Error(`El indice ${tabla}.${nombre} es incompatible.`);
        }
    }

    const [claves] = await connection.execute(
        `SELECT k.CONSTRAINT_NAME,k.COLUMN_NAME,k.REFERENCED_TABLE_NAME,k.REFERENCED_COLUMN_NAME,
                k.REFERENCED_TABLE_SCHEMA,r.UPDATE_RULE,r.DELETE_RULE
         FROM information_schema.KEY_COLUMN_USAGE k
         JOIN information_schema.REFERENTIAL_CONSTRAINTS r
           ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.TABLE_NAME=k.TABLE_NAME
          AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME
         WHERE k.TABLE_SCHEMA=? AND k.TABLE_NAME=? AND k.REFERENCED_TABLE_NAME IS NOT NULL`,
        [base.nombre, tabla]);
    const esperadasFk = FKS[tabla];
    if (claves.length !== esperadasFk.length || esperadasFk.some(([nombre, campo, padre, campoPadre]) =>
        !claves.some(clave => clave.CONSTRAINT_NAME === nombre && clave.COLUMN_NAME === campo &&
            clave.REFERENCED_TABLE_NAME === padre && clave.REFERENCED_COLUMN_NAME === campoPadre &&
            clave.REFERENCED_TABLE_SCHEMA === base.nombre && clave.UPDATE_RULE === 'RESTRICT' &&
            clave.DELETE_RULE === 'RESTRICT'))) {
        throw new Error(`Las claves foraneas de ${tabla} son incompatibles.`);
    }
    return true;
}

async function inspeccionarPortalExterno(connection) {
    try {
        const [tablas] = await connection.execute(
            `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
             AND TABLE_NAME IN (?,?)`, [TABLA_ACCESO, TABLA_ENTREGA]);
        const presentes = new Set(tablas.map(tabla => tabla.TABLE_NAME));
        for (const tabla of presentes) await tablaAplicada(connection, tabla);
        if (presentes.size === 0) return { estado: 'ausente', cambios: 2, acciones: ['crear_acceso', 'crear_entrega'] };
        if (presentes.size !== 2) {
            return {
                estado: 'parcial',
                cambios: 2 - presentes.size,
                acciones: presentes.has(TABLA_ACCESO) ? ['crear_entrega'] : ['crear_acceso'],
            };
        }
        return { estado: 'aplicada', cambios: 0, acciones: [] };
    } catch (error) {
        return { estado: 'incompatible', cambios: 0, acciones: [], diagnostico: diagnostico(error) };
    }
}

async function verificar(connection) {
    const estado = await inspeccionarPortalExterno(connection);
    if (estado.estado === 'aplicada') return true;
    if (estado.estado === 'ausente') return false;
    throw new Error(`Migracion 032 parcial o incompatible: ${estado.diagnostico || estado.estado}`);
}

async function migrarPortalExterno(connection, { aplicar = false } = {}) {
    if (typeof aplicar !== 'boolean') throw new TypeError('aplicar debe ser booleano.');
    const estado = await inspeccionarPortalExterno(connection);
    if (estado.estado === 'aplicada') return { estado: 'aplicada', cambios: 0 };
    if (estado.estado === 'incompatible') {
        throw new Error(`Migracion 032 no aplicable: ${estado.diagnostico || 'esquema incompatible.'}`);
    }
    if (!aplicar) return { estado: estado.estado === 'ausente' ? 'pendiente' : 'parcial', cambios: estado.cambios };

    let completados = 0;
    try {
        for (const accion of estado.acciones) {
            await connection.query(accion === 'crear_acceso' ? DDL_ACCESO : DDL_ENTREGA);
            completados++;
        }
        if (!await verificar(connection)) throw new Error('La verificacion posterior no dejo 032 aplicada.');
        return { estado: 'aplicada', cambios: completados };
    } catch (error) {
        throw new Error(`032 interrumpida tras ${completados} CREATE; DDL sin rollback global. ${error.message}`, { cause: error });
    }
}

if (require.main === module) {
    const args = process.argv.slice(2);
    if (args.length !== 1 || !['--inspeccionar', '--verificar', '--aplicar'].includes(args[0])) {
        console.error('Uso: node migrations\\032_portal_externo_ciudadano.js --inspeccionar|--verificar|--aplicar');
        process.exitCode = 1;
    } else {
        const pool = require('../db');
        (async () => {
            const connection = await pool.getConnection();
            try {
                if (args[0] === '--inspeccionar') console.log(await inspeccionarPortalExterno(connection));
                else if (args[0] === '--verificar') console.log(`Migracion 032 ${await verificar(connection) ? 'aplicada' : 'pendiente'}.`);
                else console.log(await migrarPortalExterno(connection, { aplicar: true }));
            } finally { connection.release(); await pool.end(); }
        })().catch(error => { console.error(error.message); process.exitCode = 1; });
    }
}

module.exports = {
    TABLA_ACCESO,
    TABLA_ENTREGA,
    DDL_ACCESO,
    DDL_ENTREGA,
    inspeccionarPortalExterno,
    verificar,
    migrarPortalExterno,
};
