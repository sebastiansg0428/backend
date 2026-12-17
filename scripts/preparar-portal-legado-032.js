const pool = require('../db');
const { DDL_ACCESO, DDL_ENTREGA } = require('../migrations/032_portal_externo_ciudadano');

function validarBase(nombre) {
    if (!/^ventanilla_portal_migracion_[a-f0-9]{12}$/.test(String(nombre || ''))) {
        throw new Error('Solo se permite preparar el esquema portal en una base temporal autorizada.');
    }
}

function quitarFkRadicado(ddl) {
    return ddl.replace(
        /,\s*CONSTRAINT\s+fk_(?:portal_acceso|entrega_web)_radicado\s+FOREIGN KEY\(numero_radicado\)\s+REFERENCES radicados\(numero_radicado\)\s+ON DELETE RESTRICT\s+ON UPDATE RESTRICT/i,
        ''
    );
}

async function preparar(connection) {
    const [[base]] = await connection.query('SELECT DATABASE() AS nombre');
    validarBase(base?.nombre);
    await connection.query(quitarFkRadicado(DDL_ACCESO));
    await connection.query(quitarFkRadicado(DDL_ENTREGA));
}

if (require.main === module) {
    if (process.argv[2] !== '--aplicar') {
        console.error('Uso: node scripts\\preparar-portal-legado-032.js --aplicar');
        process.exitCode = 1;
    } else {
        pool.getConnection().then(async connection => {
            try {
                await preparar(connection);
                console.log(JSON.stringify({ estado: 'aplicada', cambios: 2 }));
            } finally {
                connection.release();
            }
        }).catch(error => {
            console.error(error.message);
            process.exitCode = 1;
        }).finally(() => pool.end());
    }
}

module.exports = { quitarFkRadicado, preparar };
