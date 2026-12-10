let pool;

const NOMBRE_COLUMNA = 'numero_radicado_respuesta';
const NOMBRE_INDICE = 'uq_respuestas_numero_respuesta';

function diagnostico(error) {
    return error?.code || error?.message || 'No fue posible inspeccionar el esquema.';
}

async function inspeccionar(connection) {
    try {
        const [columnas] = await connection.query(
            `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, EXTRA,
                    CHARACTER_SET_NAME, COLLATION_NAME
             FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'respuestas_radicado'
               AND COLUMN_NAME = ?`,
            [NOMBRE_COLUMNA]
        );
        if (!columnas.length) return { estado: 'pendiente', cambios: 1 };
        const columna = columnas[0];
        const [indices] = await connection.query(
            `SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
             FROM information_schema.STATISTICS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'respuestas_radicado'
               AND INDEX_NAME = ?
             ORDER BY SEQ_IN_INDEX`,
            [NOMBRE_INDICE]
        );
        const tipoCompatible = /^varchar\(100\)$/i.test(String(columna.COLUMN_TYPE || ''));
        const indiceCompatible = indices.length === 1 &&
            Number(indices[0].NON_UNIQUE) === 0 &&
            Number(indices[0].SEQ_IN_INDEX) === 1 &&
            indices[0].COLUMN_NAME === NOMBRE_COLUMNA;
        const valorPredeterminadoNulo = columna.COLUMN_DEFAULT === null ||
            String(columna.COLUMN_DEFAULT).trim().toUpperCase() === 'NULL';
        if (!tipoCompatible || columna.IS_NULLABLE !== 'YES' ||
            !valorPredeterminadoNulo || columna.EXTRA || !indiceCompatible) {
            return {
                estado: 'incompatible',
                diagnostico: 'La columna o el índice del número de respuesta no tienen la definición esperada.'
            };
        }
        return { estado: 'aplicada', cambios: 0 };
    } catch (error) {
        return { estado: 'indeterminada', diagnostico: diagnostico(error) };
    }
}

async function verificar(connection) {
    const estado = await inspeccionar(connection);
    if (estado.estado === 'aplicada') return true;
    if (estado.estado === 'pendiente') return false;
    throw new Error(`Migracion 036 incompatible: ${estado.diagnostico}`);
}

async function migrar(connection, { aplicar = false } = {}) {
    if (typeof aplicar !== 'boolean') throw new TypeError('aplicar debe ser booleano.');
    const estado = await inspeccionar(connection);
    if (estado.estado === 'aplicada') return { estado: 'aplicada', cambios: 0 };
    if (estado.estado !== 'pendiente') {
        throw new Error(`Migracion 036 no aplicable: ${estado.diagnostico || estado.estado}`);
    }
    if (!aplicar) return { estado: 'pendiente', cambios: 1 };
    try {
        await connection.query(
            `ALTER TABLE respuestas_radicado
             ADD COLUMN ${NOMBRE_COLUMNA} VARCHAR(100) NULL AFTER numero_radicado,
             ADD UNIQUE INDEX ${NOMBRE_INDICE} (${NOMBRE_COLUMNA})`
        );
        const despues = await inspeccionar(connection);
        if (despues.estado !== 'aplicada') {
            throw new Error(`La verificacion posterior no dejo 036 aplicada: ${despues.diagnostico || despues.estado}`);
        }
        return { estado: 'aplicada', cambios: 1 };
    } catch (error) {
        throw new Error(`036 interrumpida; inspecciona el esquema antes de reintentar. ${error.message}`, { cause: error });
    }
}

if (require.main === module) {
    pool = require('../db');
    const argumentos = process.argv.slice(2);
    if (argumentos.length !== 1 || !['--inspeccionar', '--verificar', '--aplicar'].includes(argumentos[0])) {
        console.error('Uso: node migrations\\036_numero_radicado_respuesta.js --inspeccionar|--verificar|--aplicar');
        process.exitCode = 1;
    } else {
        pool.getConnection().then(async connection => {
            try {
                if (argumentos[0] === '--inspeccionar') console.log(await inspeccionar(connection));
                else if (argumentos[0] === '--verificar') console.log(`Migracion 036 ${await verificar(connection) ? 'aplicada' : 'pendiente'}.`);
                else console.log(await migrar(connection, { aplicar: true }));
            } finally {
                connection.release();
            }
        }).catch(error => {
            console.error(error.message);
            process.exitCode = 1;
        }).finally(() => pool.end());
    }
}

module.exports = { inspeccionar, verificar, migrar, NOMBRE_COLUMNA, NOMBRE_INDICE };
