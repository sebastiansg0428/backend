const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dbPath = path.resolve(__dirname, '..', 'db.js');

function ejecutarDb(overrides = {}) {
    const env = { ...process.env, ...overrides };
    for (const nombre of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
        if (env[nombre] === undefined) delete env[nombre];
    }
    return spawnSync(process.execPath, ['-e', `require(${JSON.stringify(dbPath)})`], {
        env,
        encoding: 'utf8'
    });
}

test('db exige variables críticas fuera de entornos locales', () => {
    const resultado = ejecutarDb({ NODE_ENV: 'production' });

    assert.notEqual(resultado.status, 0);
    assert.match(
        `${resultado.stdout}${resultado.stderr}`,
        /Faltan variables obligatorias: DB_HOST, DB_USER, DB_PASSWORD, DB_NAME/
    );
});

test('db conserva la configuración local para development y test', () => {
    for (const NODE_ENV of ['development', 'test']) {
        const resultado = ejecutarDb({ NODE_ENV });
        assert.equal(resultado.status, 0, `falló NODE_ENV=${NODE_ENV}: ${resultado.stderr}`);
    }
});

test('db acepta configuración completa fuera de entornos locales', () => {
    const resultado = ejecutarDb({
        NODE_ENV: 'production',
        DB_HOST: 'db.example.test',
        DB_USER: 'app_user',
        DB_PASSWORD: 'fixture-secret',
        DB_NAME: 'ventanilla_produccion'
    });

    assert.equal(resultado.status, 0, resultado.stderr);
});
