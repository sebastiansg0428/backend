const test = require('node:test');
const assert = require('node:assert/strict');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');
const { migrarPublicacionPortal } = require('../migrations/034_publicacion_portal_ciudadano');
const { TABLAS, migrar: migrarPortalCompatible } =
    require('../migrations/035_portal_esquema_compatible');

test('034 no se aplica directamente al esquema limpio y 035 lo restaura sin datos heredados', {
    skip: process.env.TEST_MIGRACION_034_MYSQL !== '1',
}, async t => {
    const entorno = await crearEntornoMysql(t, 'publicacion');
    const pool = require('../db');
    entorno.registrarPool(pool);
    const [[base]] = await pool.query('SELECT DATABASE() AS nombre');
    assert.equal(base.nombre, entorno.nombre);

    for (const tabla of TABLAS) await pool.query(`DROP TABLE \`${tabla}\``);
    await assert.rejects(
        migrarPublicacionPortal(pool, { aplicar: true }),
        /034|foreign|incompatible/i
    );

    // Recuperación únicamente dentro de la base temporal, usando la ruta limpia.
    for (const tabla of TABLAS) await pool.query(`DROP TABLE IF EXISTS \`${tabla}\``);
    assert.deepEqual(await migrarPortalCompatible(pool, { aplicar: true }), {
        estado: 'aplicada', cambios: 4,
    });
    assert.deepEqual(await migrarPortalCompatible(pool, { aplicar: true }), {
        estado: 'sin_cambios', cambios: 0,
    });
    const [[tablas]] = await pool.execute(
        `SELECT COUNT(*) AS total FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=DATABASE() AND ENGINE='InnoDB'
           AND TABLE_NAME IN (?,?,?,?)`,
        TABLAS
    );
    assert.equal(Number(tablas.total), 4);
    entorno.marcarVerificada();
});
