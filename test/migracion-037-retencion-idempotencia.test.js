const test = require('node:test');
const assert = require('node:assert/strict');
const { inspeccionar, migrar, INDICE } = require('../migrations/037_retencion_idempotencia');

function conexionFalsa({ existe = true, aplicada = false } = {}) {
    return {
        async execute(sql) {
            if (sql.includes('information_schema.TABLES')) {
                return [existe ? [{ TABLE_NAME: 'intentos_radicacion' }] : []];
            }
            if (sql.includes('information_schema.STATISTICS')) {
                return [aplicada ? [{
                    INDEX_NAME: INDICE,
                    NON_UNIQUE: 1,
                    SEQ_IN_INDEX: 1,
                    COLUMN_NAME: 'creado_en',
                }] : []];
            }
            throw new Error(`Consulta inesperada: ${sql}`);
        },
        async query() {
            aplicada = true;
            return [{ affectedRows: 0 }];
        },
    };
}

test('037 inspecciona ausencia, pendiente y aplicación repetible del índice de retención', async () => {
    assert.deepEqual(await inspeccionar(conexionFalsa({ existe: false })), {
        estado: 'ausente', cambios: 1
    });
    const connection = conexionFalsa();
    assert.deepEqual(await inspeccionar(connection), { estado: 'pendiente', cambios: 1 });
    assert.deepEqual(await migrar(connection, { aplicar: false }), {
        estado: 'pendiente', cambios: 1
    });
    assert.deepEqual(await migrar(connection, { aplicar: true }), {
        estado: 'aplicada', cambios: 1
    });
    assert.deepEqual(await migrar(connection, { aplicar: true }), {
        estado: 'aplicada', cambios: 0
    });
});

test('037 no aplica sobre una base que no tiene 022', async () => {
    await assert.rejects(
        migrar(conexionFalsa({ existe: false }), { aplicar: true }),
        /requiere la tabla intentos_radicacion/
    );
});
