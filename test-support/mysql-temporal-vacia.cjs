const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');

async function crearBaseTemporalVacia(t, prefijo) {
    assert.match(prefijo, /^[a-z]+$/);
    const nombre = `ventanilla_${prefijo}_${randomBytes(6).toString('hex')}`;
    assert.match(nombre, /^ventanilla_[a-z]+_[a-f0-9]{12}$/);

    const mysql = require('mysql2/promise');
    const configuracion = {
        host: process.env.DB_HOST || 'localhost',
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
        connectTimeout: 10000,
        dateStrings: true,
        multipleStatements: true,
    };
    const admin = await mysql.createConnection(configuracion);
    let creada = false;
    let aprobadaParaLimpieza = false;
    let connection;

    t.after(async () => {
        let errorFinalizacion;
        try {
            if (connection) {
                try {
                    await connection.end();
                } catch (error) {
                    errorFinalizacion = error;
                }
            }
            if (creada && aprobadaParaLimpieza && !errorFinalizacion) {
                try {
                    const [[seleccion]] = await admin.query('SELECT DATABASE() AS base');
                    assert.equal(seleccion.base, null);
                    await admin.query(`DROP DATABASE \`${nombre}\``);
                } catch (error) {
                    errorFinalizacion = error;
                    console.error(`Base temporal conservada para inspección: ${nombre}`);
                }
            } else if (creada) {
                console.error(`Base temporal conservada para inspección: ${nombre}`);
            }
        } finally {
            try {
                await admin.end();
            } catch (error) {
                errorFinalizacion ||= error;
            }
        }
        if (errorFinalizacion) throw errorFinalizacion;
    });

    const [[seleccion]] = await admin.query('SELECT DATABASE() AS base');
    assert.equal(seleccion.base, null);
    const [existentes] = await admin.execute(
        'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?',
        [nombre]
    );
    assert.equal(existentes.length, 0);
    await admin.query(
        `CREATE DATABASE \`${nombre}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    creada = true;
    connection = await mysql.createConnection({ ...configuracion, database: nombre });
    const [[actual]] = await connection.query('SELECT DATABASE() AS base');
    assert.equal(actual.base, nombre);

    return {
        nombre,
        connection,
        marcarVerificada() {
            aprobadaParaLimpieza = true;
        },
    };
}

module.exports = { crearBaseTemporalVacia };
