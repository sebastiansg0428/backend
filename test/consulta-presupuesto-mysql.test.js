const test = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');

const habilitada = process.env.TEST_CONSULTA_PRESUPUESTO_MYSQL === '1';

test('consulta paginada usa lotes acotados con un dataset grande aislado', {
    skip: !habilitada
}, async t => {
    const entorno = await crearEntornoMysql(t, 'presupuesto');
    const pool = require('../db');
    entorno.registrarPool(pool);
    await require('../migrations/036_numero_radicado_respuesta').migrar(pool, { aplicar: true });
    const { cargarDatos } = require('../scripts/benchmark-consultas-aislado');
    const carga = await cargarDatos(pool);
    assert.equal(carga.radicados, 10000);

    const { consultarPagina, opcionesConsulta } = require('../consulta-radicados');
    let consultasCandidatos = 0;
    let limiteMaximo = 0;
    const poolInstrumentado = {
        async getConnection() {
            const connection = await pool.getConnection();
            return {
                query: (...args) => connection.query(...args),
                commit: (...args) => connection.commit(...args),
                rollback: (...args) => connection.rollback(...args),
                destroy: (...args) => connection.destroy(...args),
                release: (...args) => connection.release(...args),
                async execute(sql, valores) {
                    if (sql.includes('AS coincide_filtros')) {
                        consultasCandidatos++;
                        assert.match(sql, /LIMIT \?$/);
                        limiteMaximo = Math.max(limiteMaximo, Number(valores.at(-1)));
                    }
                    return connection.execute(sql, valores);
                }
            };
        }
    };

    const [[dependencia]] = await pool.execute(
        `SELECT id FROM dependencias WHERE nombre='Benchmark 01'`
    );
    assert.ok(dependencia);
    const inicio = performance.now();
    const resultado = await consultarPagina(
        poolInstrumentado,
        { rol: 'funcionario', dependencia_id: dependencia.id },
        opcionesConsulta({ pagina: '1' })
    );
    const duracionMs = performance.now() - inicio;

    assert.equal(resultado.radicados.length, 25);
    assert.ok(resultado.total > 0);
    assert.ok(consultasCandidatos > 1);
    assert.ok(consultasCandidatos <= 41);
    assert.ok(limiteMaximo <= 251);
    assert.ok(duracionMs < 30000, `La consulta tardó ${duracionMs.toFixed(0)} ms.`);
    entorno.marcarVerificada();
});
