const TABLAS = [
    ['portal_accesos_radicado', 'fk_portal_acceso_radicado'],
    ['entregas_web_ciudadano', 'fk_entrega_web_radicado'],
    ['publicaciones_portal_respuesta', 'fk_publicacion_portal_radicado'],
    ['eventos_portal_respuesta', 'fk_evento_portal_radicado'],
];

function errorIncompatible(mensaje) {
    const error = new Error(mensaje);
    error.code = 'ESQUEMA_PORTAL_RADICADO_INCOMPATIBLE';
    return error;
}

async function obtenerPadre(connection) {
    const [[padre]] = await connection.execute(
        `SELECT COLUMN_TYPE,CHARACTER_SET_NAME,COLLATION_NAME,IS_NULLABLE
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='radicados'
           AND COLUMN_NAME='numero_radicado'`
    );
    if (!padre || padre.IS_NULLABLE !== 'NO' ||
        !/^varchar\(\d+\)$/i.test(String(padre.COLUMN_TYPE)) ||
        !/^[a-z0-9_]+$/i.test(String(padre.CHARACTER_SET_NAME)) ||
        !/^[a-z0-9_]+$/i.test(String(padre.COLLATION_NAME))) {
        throw errorIncompatible('radicados.numero_radicado no tiene una definición compatible.');
    }
    return padre;
}

async function obtenerEstadoTabla(connection, base, tabla, fk) {
    const [tablas] = await connection.execute(
        `SELECT TABLE_NAME FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?`, [tabla]
    );
    if (!tablas.length) return { existe: false, compatible: false };
    const [[columna]] = await connection.execute(
        `SELECT COLUMN_TYPE,CHARACTER_SET_NAME,COLLATION_NAME,IS_NULLABLE
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME='numero_radicado'`,
        [tabla]
    );
    const [claves] = await connection.execute(
        `SELECT k.CONSTRAINT_NAME,k.COLUMN_NAME,k.REFERENCED_TABLE_NAME,
                k.REFERENCED_COLUMN_NAME,k.REFERENCED_TABLE_SCHEMA,
                r.UPDATE_RULE,r.DELETE_RULE
         FROM information_schema.KEY_COLUMN_USAGE k
         JOIN information_schema.REFERENTIAL_CONSTRAINTS r
           ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.TABLE_NAME=k.TABLE_NAME
          AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME
         WHERE k.TABLE_SCHEMA=DATABASE() AND k.TABLE_NAME=?
           AND k.CONSTRAINT_NAME=?`,
        [tabla, fk]
    );
    return {
        existe: true,
        compatible: Boolean(columna && columna.IS_NULLABLE === 'NO' &&
            /^varchar\(\d+\)$/i.test(String(columna.COLUMN_TYPE)) &&
            claves.length === 1 &&
            claves[0].COLUMN_NAME === 'numero_radicado' &&
            claves[0].REFERENCED_TABLE_NAME === 'radicados' &&
            claves[0].REFERENCED_COLUMN_NAME === 'numero_radicado' &&
            claves[0].REFERENCED_TABLE_SCHEMA === base &&
            claves[0].UPDATE_RULE === 'RESTRICT' &&
            claves[0].DELETE_RULE === 'RESTRICT'),
        columna,
        claves,
    };
}

async function inspeccionar(connection) {
    const padre = await obtenerPadre(connection);
    const [[base]] = await connection.execute('SELECT DATABASE() AS nombre');
    const estados = await Promise.all(TABLAS.map(([tabla, fk]) =>
        obtenerEstadoTabla(connection, base.nombre, tabla, fk)));
    if (estados.every(estado => !estado.existe)) {
        return { estado: 'ausente', cambios: TABLAS.length };
    }
    if (estados.some(estado => !estado.existe)) {
        return { estado: 'incompatible', cambios: 0, diagnostico: 'El esquema portal está parcial.' };
    }
    const compatibles = estados.every((estado, indice) =>
        estado.compatible &&
        String(estado.columna.COLUMN_TYPE).toLowerCase() === String(padre.COLUMN_TYPE).toLowerCase() &&
        estado.columna.CHARACTER_SET_NAME === padre.CHARACTER_SET_NAME &&
        estado.columna.COLLATION_NAME === padre.COLLATION_NAME
    );
    return compatibles
        ? { estado: 'aplicada', cambios: 0 }
        : { estado: 'pendiente', cambios: TABLAS.length };
}

async function migrar(connection, { aplicar = false } = {}) {
    if (typeof aplicar !== 'boolean') throw new TypeError('aplicar debe ser booleano.');
    const estado = await inspeccionar(connection);
    if (estado.estado === 'aplicada') return estado;
    if (estado.estado === 'ausente') {
        throw errorIncompatible('La migracion 038 requiere las tablas portal historicas 032-034.');
    }
    if (estado.estado === 'incompatible') {
        throw errorIncompatible(`Migracion 038 no aplicable: ${estado.diagnostico}`);
    }
    if (!aplicar) return estado;
    const padre = await obtenerPadre(connection);
    const [[base]] = await connection.execute('SELECT DATABASE() AS nombre');
    const tipo = `${padre.COLUMN_TYPE} CHARACTER SET ${padre.CHARACTER_SET_NAME} COLLATE ${padre.COLLATION_NAME}`;
    const longitudPadre = Number(String(padre.COLUMN_TYPE).match(/\((\d+)\)/)?.[1]);
    let cambios = 0;
    for (const [tabla, fk] of TABLAS) {
        const estadoTabla = await obtenerEstadoTabla(connection, base.nombre, tabla, fk);
        if (estadoTabla.compatible &&
            String(estadoTabla.columna.COLUMN_TYPE).toLowerCase() === String(padre.COLUMN_TYPE).toLowerCase() &&
            estadoTabla.columna.CHARACTER_SET_NAME === padre.CHARACTER_SET_NAME &&
            estadoTabla.columna.COLLATION_NAME === padre.COLLATION_NAME) {
            continue;
        }
        if (!estadoTabla.columna) {
            throw errorIncompatible(`Falta ${tabla}.numero_radicado.`);
        }
        if (estadoTabla.claves.length &&
            estadoTabla.claves.some(clave => clave.CONSTRAINT_NAME !== fk)) {
            throw errorIncompatible(`La tabla ${tabla} tiene una clave foránea no administrada por 038.`);
        }
        const [[exceso]] = await connection.execute(
            `SELECT COUNT(*) AS total FROM \`${tabla}\`
             WHERE CHAR_LENGTH(numero_radicado) > ?`,
            [longitudPadre]
        );
        if (Number(exceso.total) > 0) {
            throw errorIncompatible(`Hay valores de ${tabla}.numero_radicado que exceden el tamaño del radicado padre.`);
        }
        const eliminarFk = estadoTabla.claves.length ? `DROP FOREIGN KEY \`${fk}\`,` : '';
        await connection.query(
            `ALTER TABLE \`${tabla}\`
             ${eliminarFk}
             MODIFY COLUMN numero_radicado ${tipo} NOT NULL,
             ADD CONSTRAINT \`${fk}\` FOREIGN KEY(numero_radicado)
                 REFERENCES radicados(numero_radicado) ON DELETE RESTRICT ON UPDATE RESTRICT`
        );
        cambios++;
    }
    const posterior = await inspeccionar(connection);
    if (posterior.estado !== 'aplicada') {
        throw errorIncompatible('La verificación posterior de 038 falló.');
    }
    return { estado: 'aplicada', cambios };
}

if (require.main === module) {
    const pool = require('../db');
    const argumento = process.argv[2];
    if (!['--inspeccionar', '--verificar', '--aplicar'].includes(argumento)) {
        console.error('Uso: node migrations\\038_portal_numero_radicado_compatible.js --inspeccionar|--verificar|--aplicar');
        process.exitCode = 1;
    } else {
        pool.getConnection().then(async connection => {
            try {
                const estado = await inspeccionar(connection);
                if (argumento === '--inspeccionar') console.log(JSON.stringify(estado));
                else if (argumento === '--verificar') {
                    if (estado.estado !== 'aplicada') {
                        throw new Error('Migracion 038 no aplicada.');
                    }
                    console.log('Migracion 038 verificada.');
                } else console.log(JSON.stringify(await migrar(connection, { aplicar: true })));
            } finally {
                connection.release();
            }
        }).catch(error => {
            console.error(error.message);
            process.exitCode = 1;
        }).finally(() => pool.end());
    }
}

module.exports = { TABLAS, inspeccionar, migrar };
