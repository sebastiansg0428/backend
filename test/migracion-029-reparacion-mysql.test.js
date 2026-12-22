const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');
const { entornoProceso } = require('../test-support/mariadb-local.cjs');

const habilitada = process.env.TEST_MIGRACION_029_MYSQL === '1';

function ejecutarCli(argumentos, nombreBase) {
    return new Promise((resolve, reject) => {
        const proceso = spawn(process.execPath, [
            'migrations/029_fecha_real_entrega.js',
            ...argumentos,
        ], {
            cwd: process.cwd(),
            env: entornoProceso(nombreBase),
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let salida = '';
        let error = '';
        proceso.stdout.on('data', fragmento => { salida += fragmento; });
        proceso.stderr.on('data', fragmento => { error += fragmento; });
        proceso.on('error', reject);
        proceso.on('close', codigo => resolve({ codigo, salida, error }));
    });
}

test('029 CLI inspecciona y repara solo una base temporal', {
    skip: !habilitada,
}, async t => {
    const entorno = await crearEntornoMysql(t, 'migracion');
    const pool = require('../db');
    entorno.registrarPool(pool);
    const { inspeccionarFechaRealEntrega, repararFechaRealEntrega } =
        require('../migrations/029_fecha_real_entrega');

    const [[baseActual]] = await pool.query('SELECT DATABASE() AS nombre');
    assert.equal(baseActual.nombre, entorno.nombre);

    let cli = await ejecutarCli(['--inspeccionar'], entorno.nombre);
    assert.equal(cli.codigo, 0, cli.error);
    assert.match(cli.salida, /estado: 'aplicada'/);
    assert.match(cli.salida, /cambios: 0/);

    cli = await ejecutarCli(['--reparar'], entorno.nombre);
    assert.equal(cli.codigo, 0, cli.error);
    assert.match(cli.salida, /estado: 'aplicada'/);
    assert.match(cli.salida, /acciones: \[\]/);

    cli = await ejecutarCli(['--confirmar'], entorno.nombre);
    assert.equal(cli.codigo, 1);
    assert.match(cli.error, /Uso: node migrations/);

    await pool.query('ALTER TABLE registros_entrega_respuesta DROP INDEX idx_entrega_fecha');
    assert.equal((await inspeccionarFechaRealEntrega(pool)).estado, 'parcial_reparable');

    cli = await ejecutarCli(['--reparar'], entorno.nombre);
    assert.equal(cli.codigo, 0, cli.error);
    assert.match(cli.salida, /estado: 'parcial_reparable'/);
    assert.match(cli.salida, /crear_indice/);
    assert.match(cli.salida, /cambios: 0/);

    cli = await ejecutarCli(['--reparar', '--confirmar'], entorno.nombre);
    assert.equal(cli.codigo, 0, cli.error);
    assert.match(cli.salida, /estado: 'aplicada'/);
    assert.match(cli.salida, /cambios: 1/);
    const [[indice]] = await pool.query(`SELECT COUNT(*) AS cantidad
        FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='registros_entrega_respuesta'
        AND INDEX_NAME='idx_entrega_fecha'`);
    assert.equal(Number(indice.cantidad), 3);

    await pool.query('DROP TABLE entregas_fecha_real');
    assert.equal((await inspeccionarFechaRealEntrega(pool)).estado, 'parcial_reparable');
    cli = await ejecutarCli(['--reparar'], entorno.nombre);
    assert.equal(cli.codigo, 0, cli.error);
    assert.match(cli.salida, /crear_tabla/);
    assert.match(cli.salida, /cambios: 0/);
    cli = await ejecutarCli(['--reparar', '--confirmar'], entorno.nombre);
    assert.equal(cli.codigo, 0, cli.error);
    assert.match(cli.salida, /estado: 'aplicada'/);
    assert.match(cli.salida, /cambios: 1/);

    await pool.query('ALTER TABLE registros_entrega_respuesta DROP INDEX idx_entrega_fecha');
    await pool.query(`ALTER TABLE registros_entrega_respuesta
        ADD UNIQUE INDEX idx_entrega_fecha(respuesta_id,fecha_actuacion_utc,id)`);
    cli = await ejecutarCli(['--reparar', '--confirmar'], entorno.nombre);
    assert.equal(cli.codigo, 0, cli.error);
    assert.match(cli.salida, /estado: 'incompatible'/);
    assert.equal(cli.salida.includes('ADD INDEX'), false);
    const [[unico]] = await pool.query(`SELECT NON_UNIQUE
        FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='registros_entrega_respuesta'
        AND INDEX_NAME='idx_entrega_fecha' AND SEQ_IN_INDEX=1`);
    assert.equal(Number(unico.NON_UNIQUE), 0);
    entorno.marcarVerificada();
});
