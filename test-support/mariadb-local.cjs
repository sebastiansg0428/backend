const assert = require('node:assert/strict');
const path = require('node:path');

const HOSTS_LOCALES = new Set(['127.0.0.1', '::1']);
const USUARIO_PRUEBAS = 'ventanilla_test_runner';

function obtenerConfiguracion() {
    const host = process.env.TEST_MARIADB_HOST;
    const port = Number(process.env.TEST_MARIADB_PORT);
    const user = process.env.TEST_MARIADB_USER;
    const password = process.env.TEST_MARIADB_PASSWORD;
    const datadir = process.env.TEST_MARIADB_DATADIR;

    assert.ok(HOSTS_LOCALES.has(host),
        'TEST_MARIADB_HOST debe ser 127.0.0.1 o ::1.');
    assert.ok(Number.isInteger(port) && port >= 1 && port <= 65535,
        'Configura TEST_MARIADB_PORT con el puerto de la instancia local de pruebas.');
    assert.equal(user, USUARIO_PRUEBAS,
        `La conexión debe usar el usuario dedicado ${USUARIO_PRUEBAS}.`);
    assert.ok(typeof password === 'string' && password.length > 0,
        'Configura TEST_MARIADB_PASSWORD; no se permite una contraseña vacía.');
    assert.ok(typeof datadir === 'string' && path.isAbsolute(datadir),
        'TEST_MARIADB_DATADIR debe identificar la carpeta absoluta de datos de la instancia de pruebas.');

    return {
        host,
        port,
        user,
        password,
        connectTimeout: 10000,
        dateStrings: true,
        multipleStatements: true,
    };
}

async function confirmarInstancia(connection, configuracion, baseEsperada = null) {
    const [[estado]] = await connection.query(
        'SELECT DATABASE() AS base, @@port AS puerto, @@datadir AS directorio'
    );
    assert.equal(estado.base, baseEsperada,
        `La conexión debe seleccionar ${baseEsperada === null ? 'ninguna base' : baseEsperada}.`);
    assert.equal(Number(estado.puerto), configuracion.port,
        'La conexión llegó a un puerto distinto de la instancia local autorizada.');
    assert.equal(path.resolve(String(estado.directorio)).toLowerCase(),
        path.resolve(process.env.TEST_MARIADB_DATADIR).toLowerCase(),
        'La conexión llegó a un directorio de datos distinto de la instancia de pruebas autorizada.');
}

function entornoProceso(nombreBase) {
    const entorno = {};
    for (const variable of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
        if (process.env[variable] !== undefined) entorno[variable] = process.env[variable];
    }
    entorno.NODE_ENV = 'development';
    entorno.DB_HOST = process.env.TEST_MARIADB_HOST;
    entorno.DB_PORT = process.env.TEST_MARIADB_PORT;
    entorno.DB_USER = process.env.TEST_MARIADB_USER;
    entorno.DB_PASSWORD = process.env.TEST_MARIADB_PASSWORD;
    entorno.DB_NAME = nombreBase;
    return entorno;
}

module.exports = {
    USUARIO_PRUEBAS,
    obtenerConfiguracion,
    confirmarInstancia,
    entornoProceso,
};
