const test = require('node:test');
const assert = require('node:assert/strict');
const { inspeccionar, migrar } = require('../migrations/036_numero_radicado_respuesta');

function conexion({ columna = null, indice = [] } = {}) {
    const llamadas = [];
    return {
        llamadas,
        query: async (sql, valores = []) => {
            llamadas.push({ sql, valores });
            if (sql.includes('information_schema.COLUMNS')) return [columna ? [columna] : []];
            if (sql.includes('information_schema.STATISTICS')) return [indice];
            if (sql.startsWith('ALTER TABLE')) return [[]];
            return [[]];
        }
    };
}

const columnaValida = {
    COLUMN_NAME: 'numero_radicado_respuesta',
    COLUMN_TYPE: 'varchar(100)',
    IS_NULLABLE: 'YES',
    COLUMN_DEFAULT: 'NULL',
    EXTRA: '',
};

const indiceValido = [{
    INDEX_NAME: 'uq_respuestas_numero_respuesta',
    NON_UNIQUE: 0,
    SEQ_IN_INDEX: 1,
    COLUMN_NAME: 'numero_radicado_respuesta',
}];

test('036 reconoce la columna e índice del número de respuesta', async () => {
    const c = conexion({ columna: columnaValida, indice: indiceValido });
    assert.deepEqual(await inspeccionar(c), { estado: 'aplicada', cambios: 0 });
    assert.equal(await migrar(c, { aplicar: true }).then(r => r.cambios), 0);
});

test('036 propone el DDL sin ejecutarlo cuando no se autoriza', async () => {
    const c = conexion();
    assert.deepEqual(await migrar(c), { estado: 'pendiente', cambios: 1 });
    const ddl = c.llamadas.find(({ sql }) => sql.startsWith('ALTER TABLE'));
    assert.equal(ddl, undefined);
});
