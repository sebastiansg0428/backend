const TABLA = 'intentos_radicacion';
const INDICE = 'idx_intentos_radicacion_creado';

async function inspeccionar(connection) {
    const [tablas] = await connection.execute(
        `SELECT TABLE_NAME FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?`, [TABLA]
    );
    if (!tablas.length) return { estado: 'ausente', cambios: 1 };
    const [indices] = await connection.execute(
        `SELECT INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME
         FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=?
         ORDER BY SEQ_IN_INDEX`, [TABLA, INDICE]
    );
    if (indices.length && !(
        indices.length === 1 &&
        Number(indices[0].NON_UNIQUE) === 1 &&
        Number(indices[0].SEQ_IN_INDEX) === 1 &&
        indices[0].COLUMN_NAME === 'creado_en'
    )) {
        return { estado: 'incompatible', cambios: 0 };
    }
    const aplicada = indices.length === 1 &&
        Number(indices[0].NON_UNIQUE) === 1 &&
        Number(indices[0].SEQ_IN_INDEX) === 1 &&
        indices[0].COLUMN_NAME === 'creado_en';
    return aplicada
        ? { estado: 'aplicada', cambios: 0 }
        : { estado: 'pendiente', cambios: 1 };
}

async function migrar(connection, { aplicar = false } = {}) {
    if (typeof aplicar !== 'boolean') throw new TypeError('aplicar debe ser booleano.');
    const estado = await inspeccionar(connection);
    if (estado.estado === 'aplicada') return estado;
    if (estado.estado === 'ausente') {
        throw new Error('La migracion 037 requiere la tabla intentos_radicacion de 022.');
    }
    if (estado.estado === 'incompatible') {
        throw new Error('La migracion 037 no puede reutilizar un indice incompatible.');
    }
    if (!aplicar) return estado;
    await connection.query(`CREATE INDEX ${INDICE} ON ${TABLA} (creado_en)`);
    const posterior = await inspeccionar(connection);
    if (posterior.estado !== 'aplicada') {
        throw new Error('La verificacion posterior de 037 fallo.');
    }
    return { estado: 'aplicada', cambios: 1 };
}

if (require.main === module) {
    const pool = require('../db');
    const argumento = process.argv[2];
    if (!['--inspeccionar', '--verificar', '--aplicar'].includes(argumento)) {
        console.error('Uso: node migrations\\037_retencion_idempotencia.js --inspeccionar|--verificar|--aplicar');
        process.exitCode = 1;
    } else {
        pool.getConnection().then(async connection => {
            try {
                const estado = await inspeccionar(connection);
                if (argumento === '--inspeccionar') console.log(JSON.stringify(estado));
                else if (argumento === '--verificar') {
                    if (estado.estado !== 'aplicada') throw new Error('Migracion 037 no aplicada.');
                    console.log('Migracion 037 verificada.');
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

module.exports = { TABLA, INDICE, inspeccionar, migrar };
