const test = require('node:test');
const assert = require('node:assert/strict');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');
const { DDL_ACCESO, DDL_ENTREGA, migrarPortalExterno } =
    require('../migrations/032_portal_externo_ciudadano');
const { TABLAS, migrar: migrarPortalCompatible } =
    require('../migrations/035_portal_esquema_compatible');

const habilitada = process.env.TEST_MIGRACION_032_MYSQL === '1';

test('032 no se aplica directamente al esquema limpio; 035 conserva la definición compatible', {
    skip: !habilitada,
}, async t => {
    const entorno = await crearEntornoMysql(t, 'portal');
    const pool = require('../db');
    entorno.registrarPool(pool);
    const [[baseActual]] = await pool.query('SELECT DATABASE() AS nombre');
    assert.equal(baseActual.nombre, entorno.nombre);
    assert.doesNotMatch(`${DDL_ACCESO}\n${DDL_ENTREGA}`, /\bDROP\s+TABLE\b/i);

    for (const tabla of TABLAS) await pool.query(`DROP TABLE \`${tabla}\``);
    await assert.rejects(
        migrarPortalExterno(pool, { aplicar: true }),
        /032|foreign|incompatible/i
    );

    // Las tablas históricas parcialmente creadas solo se retiran en este esquema
    // temporal; la instalación limpia soportada vuelve a instalarse con 035.
    for (const tabla of TABLAS) await pool.query(`DROP TABLE IF EXISTS \`${tabla}\``);
    assert.deepEqual(await migrarPortalCompatible(pool, { aplicar: true }), {
        estado: 'aplicada', cambios: 4,
    });
    assert.deepEqual(await migrarPortalCompatible(pool, { aplicar: true }), {
        estado: 'sin_cambios', cambios: 0,
    });

    const [[columnas]] = await pool.query(
        `SELECT COUNT(*) AS total FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?,?,?,?)
           AND COLUMN_NAME='numero_radicado'
           AND COLUMN_TYPE=(SELECT COLUMN_TYPE FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='radicados'
               AND COLUMN_NAME='numero_radicado')
           AND CHARACTER_SET_NAME=(SELECT CHARACTER_SET_NAME FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='radicados'
               AND COLUMN_NAME='numero_radicado')
           AND COLLATION_NAME=(SELECT COLLATION_NAME FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='radicados'
               AND COLUMN_NAME='numero_radicado')`,
        TABLAS
    );
    assert.equal(Number(columnas.total), 4);
    entorno.marcarVerificada();
});
