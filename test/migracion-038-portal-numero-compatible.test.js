const test = require('node:test');
const assert = require('node:assert/strict');
const { TABLAS, inspeccionar, migrar } = require('../migrations/038_portal_numero_radicado_compatible');

function conexionFalsa({ exceso = 0 } = {}) {
    const estados = new Map(TABLAS.map(([tabla]) => [tabla, {
        tipo: 'varchar(50)',
        charset: 'utf8mb4',
        collation: 'utf8mb4_uca1400_ai_ci',
        fk: true,
    }]));
    const consultas = [];
    return {
        consultas,
        async execute(sql, parametros = []) {
            if (sql.includes("TABLE_NAME='radicados'")) {
                return [[{
                    COLUMN_TYPE: 'varchar(100)',
                    CHARACTER_SET_NAME: 'utf8mb4',
                    COLLATION_NAME: 'utf8mb4_unicode_ci',
                    IS_NULLABLE: 'NO',
                }]];
            }
            if (sql === 'SELECT DATABASE() AS nombre') return [[{ nombre: 'base-prueba' }]];
            if (sql.includes('information_schema.TABLES')) {
                return [[{ TABLE_NAME: parametros[0] }]];
            }
            if (sql.includes('information_schema.COLUMNS')) {
                const estado = estados.get(parametros[0]);
                return [[{
                    COLUMN_TYPE: estado.tipo,
                    CHARACTER_SET_NAME: estado.charset,
                    COLLATION_NAME: estado.collation,
                    IS_NULLABLE: 'NO',
                }]];
            }
            if (sql.includes('information_schema.KEY_COLUMN_USAGE')) {
                const tabla = parametros[0];
                const fk = parametros[1];
                return [estados.get(tabla).fk ? [{
                    CONSTRAINT_NAME: fk,
                    COLUMN_NAME: 'numero_radicado',
                    REFERENCED_TABLE_NAME: 'radicados',
                    REFERENCED_COLUMN_NAME: 'numero_radicado',
                    REFERENCED_TABLE_SCHEMA: 'base-prueba',
                    UPDATE_RULE: 'RESTRICT',
                    DELETE_RULE: 'RESTRICT',
                }] : []];
            }
            if (sql.includes('COUNT(*) AS total')) return [[{ total: exceso }]];
            throw new Error(`Consulta inesperada: ${sql}`);
        },
        async query(sql) {
            consultas.push(sql);
            for (const [tabla] of TABLAS) {
                if (sql.includes(`\`${tabla}\``)) {
                    estados.get(tabla).tipo = 'varchar(100)';
                    estados.get(tabla).collation = 'utf8mb4_unicode_ci';
                    estados.get(tabla).fk = true;
                }
            }
            return [{ affectedRows: 0 }];
        },
    };
}

test('038 corrige las cuatro tablas históricas y es repetible', async () => {
    const connection = conexionFalsa();
    assert.deepEqual((await inspeccionar(connection)).estado, 'pendiente');
    assert.deepEqual(await migrar(connection, { aplicar: true }), {
        estado: 'aplicada', cambios: 4
    });
    assert.deepEqual(await migrar(connection, { aplicar: true }), {
        estado: 'aplicada', cambios: 0
    });
    assert.equal(connection.consultas.length, 4);
    assert.ok(connection.consultas.every(sql =>
        /MODIFY COLUMN numero_radicado varchar\(100\) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL/.test(sql)
    ));
});

test('038 detiene la reparación si truncaría un valor histórico', async () => {
    await assert.rejects(
        migrar(conexionFalsa({ exceso: 1 }), { aplicar: true }),
        /exceden el tamaño/
    );
});
