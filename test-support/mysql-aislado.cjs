const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { crearPlanLimpio, ejecutarPlan } =
    require('../scripts/probar-migraciones-portal-aislado');
const {
    obtenerConfiguracion,
    confirmarInstancia,
    entornoProceso,
} = require('./mariadb-local.cjs');

const VARIABLES_PROCESO = [
    'NODE_ENV', 'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'UPLOAD_DIR',
];

async function crearEntornoMysql(t, prefijo) {
    assert.match(prefijo, /^[a-z]+$/);
    assert.equal(require.cache[require.resolve('../db')], undefined,
        'Ejecutar cada integración MySQL en un proceso separado, antes de cargar db/server.');

    const nombre = `ventanilla_${prefijo}_${randomBytes(6).toString('hex')}`;
    assert.match(nombre, /^ventanilla_[a-z]+_[a-f0-9]{12}$/);
    const raizTemporal = process.env.VENTANILLA_TEST_TEMP_ROOT;
    assert.ok(typeof raizTemporal === 'string' && path.isAbsolute(raizTemporal),
        'Configura VENTANILLA_TEST_TEMP_ROOT con una carpeta temporal absoluta y exclusiva.');
    const raizTemporalResuelta = path.resolve(raizTemporal);
    const raizProyecto = path.resolve(__dirname, '../..');
    assert.ok(raizTemporalResuelta.toLowerCase() !== raizProyecto.toLowerCase() &&
        !raizTemporalResuelta.toLowerCase().startsWith(`${raizProyecto}${path.sep}`.toLowerCase()),
        'VENTANILLA_TEST_TEMP_ROOT debe estar fuera del repositorio.');
    const mysql = require('mysql2/promise');
    const configuracion = obtenerConfiguracion();
    const admin = await mysql.createConnection(configuracion);
    const entornoAnterior = Object.fromEntries(
        VARIABLES_PROCESO.map(variable => [variable, process.env[variable]])
    );
    let uploads;
    let creada = false;
    let verificada = false;
    let pool;
    let server;

    t.after(async () => {
        let errorFinalizacion;
        try {
            if (server) {
                try {
                    await new Promise((resolve, reject) =>
                        server.close(error => error ? reject(error) : resolve()));
                } catch (error) {
                    errorFinalizacion = error;
                }
            }
            if (pool) {
                try {
                    await pool.end();
                } catch (error) {
                    errorFinalizacion ||= error;
                }
            }
            if (verificada && !errorFinalizacion) {
                try {
                    await confirmarInstancia(admin, configuracion);
                    if (creada) {
                        await admin.query(`DROP DATABASE \`${nombre}\``);
                        creada = false;
                    }
                    await fs.rm(uploads, { recursive: true, force: false });
                } catch (error) {
                    errorFinalizacion = error;
                    console.error(`Recursos temporales conservados para inspección: ${nombre}; ${uploads}`);
                }
            } else if (creada || uploads) {
                console.error(`Recursos temporales conservados para inspección: ${nombre}; ${uploads || 'carpeta no creada'}`);
            }
        } finally {
            try {
                await admin.end();
            } catch (error) {
                errorFinalizacion ||= error;
            }
            for (const [variable, valor] of Object.entries(entornoAnterior)) {
                if (valor === undefined) delete process.env[variable];
                else process.env[variable] = valor;
            }
        }
        if (errorFinalizacion) throw errorFinalizacion;
    });

    try {
        await fs.mkdir(raizTemporalResuelta, { recursive: true });
        uploads = await fs.mkdtemp(path.join(
            raizTemporalResuelta,
            `ventanilla-${prefijo}-`
        ));
        await confirmarInstancia(admin, configuracion);
        const [existentes] = await admin.execute(
            'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?',
            [nombre]
        );
        assert.equal(existentes.length, 0,
            `El nombre temporal ${nombre} ya existe; no se reutiliza ni se elimina.`);
        await admin.query(
            `CREATE DATABASE \`${nombre}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
        );
        creada = true;

        const proceso = entornoProceso(nombre);
        for (const variable of VARIABLES_PROCESO) process.env[variable] = proceso[variable];
        process.env.UPLOAD_DIR = uploads;

        const connection = await mysql.createConnection({ ...configuracion, database: nombre });
        await confirmarInstancia(connection, configuracion, nombre);
        const [tablasIniciales] = await connection.execute(
            `SELECT TABLE_NAME FROM information_schema.TABLES
             WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'`
        );
        assert.equal(tablasIniciales.length, 0, 'La base temporal recién creada debe estar vacía.');
        await connection.end();

        await ejecutarPlan(configuracion, nombre, crearPlanLimpio());
        return {
            nombre,
            uploads,
            registrarPool(valor) { pool = valor; },
            registrarServidor(valor) { server = valor; },
            marcarVerificada() { verificada = true; },
        };
    } catch (error) { throw error; }
}

module.exports = { crearEntornoMysql };
