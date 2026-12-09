const test = require('node:test');
const assert = require('node:assert/strict');
const { DDL, inspeccionar, migrarPublicacionPortal } = require('../migrations/034_publicacion_portal_ciudadano');

test('034 publica y registra eventos con tablas nuevas sin mutar datos historicos', async () => {
    const consultas = [];
    let creada = false;
    const connection = {
        async execute(sql) {
            assert.match(sql, /information_schema\.TABLES/);
            return [creada ? [
                { TABLE_NAME: 'publicaciones_portal_respuesta', ENGINE: 'InnoDB', TABLE_COLLATION: 'utf8mb4_unicode_ci' },
                { TABLE_NAME: 'eventos_portal_respuesta', ENGINE: 'InnoDB', TABLE_COLLATION: 'utf8mb4_unicode_ci' },
            ] : []];
        },
        async query(sql) {
            consultas.push(sql);
            creada = true;
            return [{ affectedRows: 0 }];
        },
    };

    assert.deepEqual(await inspeccionar(connection), { estado: 'ausente', cambios: 2 });
    assert.deepEqual(await migrarPublicacionPortal(connection), { estado: 'pendiente', cambios: 2 });
    assert.equal(consultas.length, 0);
    assert.deepEqual(await migrarPublicacionPortal(connection, { aplicar: true }), {
        estado: 'aplicada', cambios: 2,
    });
    assert.equal(consultas.length, 2);
    assert.deepEqual(DDL.map(sql => (sql.match(/CREATE TABLE/g) || []).length), [1, 1]);
    assert.ok(DDL.every(sql => !/^\s*(?:DROP|TRUNCATE|UPDATE|DELETE)\b/im.test(sql)));
});

test('034 exige booleano explicito y no acepta una migracion parcial o incompatible', async () => {
    const partial = {
        async execute() {
            return [[{
                TABLE_NAME: 'publicaciones_portal_respuesta',
                ENGINE: 'InnoDB',
                TABLE_COLLATION: 'utf8mb4_unicode_ci',
            }]];
        },
    };
    assert.equal((await inspeccionar(partial)).estado, 'incompatible');
    await assert.rejects(migrarPublicacionPortal(partial, { aplicar: true }), /034 parcial o incompatible/);
    await assert.rejects(migrarPublicacionPortal(partial, { aplicar: 1 }), /booleano/);
});
