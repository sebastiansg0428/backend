const test = require('node:test');
const assert = require('node:assert/strict');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');
const { COLUMNA, DDL, inspeccionarPinCifrado, migrarPinCifrado } = require('../migrations/033_pin_cifrado_portal');

test('033 agrega el almacenamiento cifrado solo en una base temporal', {
    skip: process.env.TEST_MIGRACION_033_MYSQL !== '1',
}, async t => {
    const entorno = await crearEntornoMysql(t, 'portalpin');
    const pool = require('../db');
    entorno.registrarPool(pool);
    const [[baseActual]] = await pool.query('SELECT DATABASE() AS nombre');
    assert.equal(baseActual.nombre, entorno.nombre);
    assert.doesNotMatch(DDL, /\bDROP\b/i);

    // 035 instala el contrato compatible con PIN cifrado. Retira la columna
    // solo en la base temporal para simular el esquema histórico pendiente de 033.
    await pool.query('ALTER TABLE portal_accesos_radicado DROP COLUMN pin_cifrado');
    assert.deepEqual(await inspeccionarPinCifrado(pool), {
        estado: 'pendiente', cambios: 1, acciones: ['agregar_pin_cifrado'],
    });
    assert.deepEqual(await migrarPinCifrado(pool), {
        estado: 'pendiente', cambios: 1, acciones: ['agregar_pin_cifrado'],
    });
    assert.deepEqual(await migrarPinCifrado(pool, { aplicar: true }), {
        estado: 'aplicada', cambios: 1,
    });
    assert.deepEqual(await migrarPinCifrado(pool, { aplicar: true }), {
        estado: 'aplicada', cambios: 0,
    });

    const [[columna]] = await pool.query(
        `SELECT COLUMN_TYPE,IS_NULLABLE FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='portal_accesos_radicado' AND COLUMN_NAME=?`,
        [COLUMNA]
    );
    assert.deepEqual(columna, { COLUMN_TYPE: 'varbinary(255)', IS_NULLABLE: 'YES' });
    const [[conteo]] = await pool.query('SELECT COUNT(*) AS total FROM portal_accesos_radicado');
    assert.equal(Number(conteo.total), 0);
    entorno.marcarVerificada();
});
