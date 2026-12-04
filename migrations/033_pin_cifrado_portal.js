const TABLA = 'portal_accesos_radicado';
const COLUMNA = 'pin_cifrado';
const DDL = `ALTER TABLE \`${TABLA}\`
    ADD COLUMN \`${COLUMNA}\` VARBINARY(255) NULL AFTER \`pin_hash\``;

function diagnostico(error) {
    return error?.code || error?.message || 'No fue posible inspeccionar el esquema.';
}

async function inspeccionarPinCifrado(connection) {
    try {
        const [tablas] = await connection.execute(
            `SELECT TABLE_NAME FROM information_schema.TABLES
             WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?`, [TABLA]
        );
        if (!tablas.length) return { estado: 'prerrequisito_faltante', cambios: 0 };
        const [columnas] = await connection.execute(
            `SELECT COLUMN_NAME,COLUMN_TYPE,IS_NULLABLE,ORDINAL_POSITION
             FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?`,
            [TABLA, COLUMNA]
        );
        if (!columnas.length) return { estado: 'pendiente', cambios: 1, acciones: ['agregar_pin_cifrado'] };
        const columna = columnas[0];
        if (columna.COLUMN_TYPE !== 'varbinary(255)' || columna.IS_NULLABLE !== 'YES') {
            return {
                estado: 'incompatible',
                cambios: 0,
                acciones: [],
                diagnostico: `La columna ${TABLA}.${COLUMNA} tiene una definición incompatible.`
            };
        }
        return { estado: 'aplicada', cambios: 0, acciones: [] };
    } catch (error) {
        return { estado: 'incompatible', cambios: 0, acciones: [], diagnostico: diagnostico(error) };
    }
}

async function verificarPinCifrado(connection) {
    const estado = await inspeccionarPinCifrado(connection);
    if (estado.estado === 'aplicada') return true;
    if (estado.estado === 'prerrequisito_faltante') {
        throw new Error('Migracion 032 debe estar aplicada antes de 033.');
    }
    if (estado.estado === 'pendiente') return false;
    throw new Error(`Migracion 033 ${estado.estado}: ${estado.diagnostico || 'revisa el esquema.'}`);
}

async function migrarPinCifrado(connection, { aplicar = false } = {}) {
    if (typeof aplicar !== 'boolean') throw new TypeError('aplicar debe ser booleano.');
    const estado = await inspeccionarPinCifrado(connection);
    if (estado.estado === 'aplicada') return { estado: 'aplicada', cambios: 0 };
    if (estado.estado === 'prerrequisito_faltante') {
        throw new Error('Migracion 032 debe estar aplicada antes de 033.');
    }
    if (estado.estado === 'incompatible') {
        throw new Error(`Migracion 033 no aplicable: ${estado.diagnostico || 'esquema incompatible.'}`);
    }
    if (!aplicar) return { estado: 'pendiente', cambios: 1, acciones: estado.acciones };
    await connection.query(DDL);
    if (!await verificarPinCifrado(connection)) throw new Error('La verificacion posterior no dejo 033 aplicada.');
    return { estado: 'aplicada', cambios: 1 };
}

if (require.main === module) {
    const args = process.argv.slice(2);
    if (args.length !== 1 || !['--inspeccionar', '--verificar', '--aplicar'].includes(args[0])) {
        console.error('Uso: node migrations\\033_pin_cifrado_portal.js --inspeccionar|--verificar|--aplicar');
        process.exitCode = 1;
    } else {
        const pool = require('../db');
        (async () => {
            const connection = await pool.getConnection();
            try {
                if (args[0] === '--inspeccionar') console.log(await inspeccionarPinCifrado(connection));
                else if (args[0] === '--verificar') console.log(`Migracion 033 ${await verificarPinCifrado(connection) ? 'aplicada' : 'pendiente'}.`);
                else console.log(await migrarPinCifrado(connection, { aplicar: true }));
            } finally { connection.release(); await pool.end(); }
        })().catch(error => { console.error(error.message); process.exitCode = 1; });
    }
}

module.exports = { TABLA, COLUMNA, DDL, inspeccionarPinCifrado, verificarPinCifrado, migrarPinCifrado };
