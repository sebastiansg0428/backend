const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');
const { TABLA_ACCESO, TABLA_ENTREGA, DDL_ACCESO, DDL_ENTREGA,
    inspeccionarPortalExterno, migrarPortalExterno } = require('../migrations/032_portal_externo_ciudadano');

const habilitada = process.env.TEST_MIGRACION_032_MYSQL === '1';

function ejecutarCli(argumentos) {
    return new Promise((resolve, reject) => {
        const proceso = spawn(process.execPath, ['migrations/032_portal_externo_ciudadano.js', ...argumentos], {
            cwd: process.cwd(), env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
        });
        let salida = '';
        let error = '';
        proceso.stdout.on('data', fragmento => { salida += fragmento; });
        proceso.stderr.on('data', fragmento => { error += fragmento; });
        proceso.on('error', reject);
        proceso.on('close', codigo => resolve({ codigo, salida, error }));
    });
}

test('032 portal externo usa solo una base temporal y crea el esquema aditivo', {
    skip: !habilitada,
}, async t => {
    const entorno = await crearEntornoMysql(t, 'portal');
    const pool = require('../db');
    entorno.registrarPool(pool);
    const [[baseActual]] = await pool.query('SELECT DATABASE() AS nombre');
    assert.equal(baseActual.nombre, entorno.nombre);
    // La base fuente puede tener 032 aplicada. La prueba fuerza un esquema
    // ausente únicamente dentro de la base temporal que acaba de crear.
    await pool.query(`DROP TABLE IF EXISTS \`${TABLA_ENTREGA}\``);
    await pool.query(`DROP TABLE IF EXISTS \`${TABLA_ACCESO}\``);
    assert.doesNotMatch(`${DDL_ACCESO}\n${DDL_ENTREGA}`, /\bDROP\s+TABLE\b/i);

    assert.deepEqual(await inspeccionarPortalExterno(pool), {
        estado: 'ausente', cambios: 2, acciones: ['crear_acceso', 'crear_entrega'],
    });
    assert.deepEqual(await migrarPortalExterno(pool), { estado: 'pendiente', cambios: 2 });

    let cli = await ejecutarCli(['--verificar']);
    assert.equal(cli.codigo, 0, cli.error);
    assert.match(cli.salida, /Migracion 032 pendiente/);

    assert.deepEqual(await migrarPortalExterno(pool, { aplicar: true }), { estado: 'aplicada', cambios: 2 });
    assert.deepEqual(await migrarPortalExterno(pool, { aplicar: true }), { estado: 'aplicada', cambios: 0 });

    cli = await ejecutarCli(['--inspeccionar']);
    assert.equal(cli.codigo, 0, cli.error);
    assert.match(cli.salida, /estado: 'aplicada'/);
    cli = await ejecutarCli(['--verificar']);
    assert.equal(cli.codigo, 0, cli.error);
    assert.match(cli.salida, /Migracion 032 aplicada/);

    for (const tabla of [TABLA_ACCESO, TABLA_ENTREGA]) {
        const [[fila]] = await pool.query(`SELECT COUNT(*) AS cantidad FROM \`${tabla}\``);
        assert.equal(Number(fila.cantidad), 0);
    }
    const [[metadatos]] = await pool.query(`SELECT COUNT(*) AS cantidad
        FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
        AND TABLE_NAME IN (?,?) AND ENGINE='InnoDB' AND TABLE_COLLATION='utf8mb4_unicode_ci'`,
        [TABLA_ACCESO, TABLA_ENTREGA]);
    assert.equal(Number(metadatos.cantidad), 2);

    await pool.query(`DROP TABLE \`${TABLA_ENTREGA}\``);
    assert.deepEqual(await inspeccionarPortalExterno(pool), {
        estado: 'parcial', cambios: 1, acciones: ['crear_entrega'],
    });
    assert.deepEqual(await migrarPortalExterno(pool, { aplicar: true }), { estado: 'aplicada', cambios: 1 });
    assert.equal((await inspeccionarPortalExterno(pool)).estado, 'aplicada');
});
