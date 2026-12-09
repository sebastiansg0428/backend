const test = require('node:test');
const assert = require('node:assert/strict');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');
const { inspeccionar, migrarPublicacionPortal } = require('../migrations/034_publicacion_portal_ciudadano');

test('034 crea las tablas de publicacion y trazabilidad solo en una base temporal', {
    skip: process.env.TEST_MIGRACION_034_MYSQL !== '1',
}, async t => {
    const entorno = await crearEntornoMysql(t, 'publicacion');
    const pool = require('../db');
    entorno.registrarPool(pool);
    const [[base]] = await pool.query('SELECT DATABASE() AS nombre');
    assert.equal(base.nombre, entorno.nombre);

    // El esquema se elimina solamente en esta base temporal recién creada.
    await pool.query('DROP TABLE IF EXISTS eventos_portal_respuesta');
    await pool.query('DROP TABLE IF EXISTS publicaciones_portal_respuesta');
    assert.deepEqual((await inspeccionar(pool)).estado, 'ausente');
    assert.deepEqual(await migrarPublicacionPortal(pool, { aplicar: true }), {
        estado: 'aplicada', cambios: 2,
    });
    assert.deepEqual(await migrarPublicacionPortal(pool, { aplicar: true }), {
        estado: 'aplicada', cambios: 0,
    });
    const [[tablas]] = await pool.execute(
        `SELECT COUNT(*) AS total FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=DATABASE() AND ENGINE='InnoDB'
           AND TABLE_NAME IN ('publicaciones_portal_respuesta','eventos_portal_respuesta')`
    );
    assert.equal(Number(tablas.total), 2);
});
