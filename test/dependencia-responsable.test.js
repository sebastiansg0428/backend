const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const pool = require('../db');
const app = require('../server');
const { crearSesion, revocarSesiones } = require('../auth');
const { EVENTOS_RADICADO } = require('../audit-log');

test('SEC-112: el catálogo acepta la corrección de dependencia responsable', () => {
    assert.equal(EVENTOS_RADICADO.has('dependencia_responsable_corregida'), true);
});

test('SEC-112: corregir la dependencia responsable de un global responde 200 y la audita', async t => {
    const administrador = {
        id: 81, nombre: 'Administración ficticia', rol: 'administrador',
        dependencia_id: null, dependencia_activa: null, activo: 1, password: 'hash-ficticio'
    };
    const token = crearSesion(administrador.id, administrador.password);
    t.after(() => revocarSesiones(administrador.id));
    t.mock.method(pool, 'execute', async sql => {
        if (sql.includes('FROM usuarios u')) return [[administrador]];
        if (sql.includes('SELECT r.id FROM radicados r')) return [[{ id: 1 }]];
        assert.fail(`SQL inesperado fuera de la transacción: ${sql}`);
    });
    const escrituras = [];
    let commits = 0;
    let rollbacks = 0;
    t.mock.method(pool, 'getConnection', async () => ({
        async beginTransaction() {},
        async execute(sql, valores) {
            if (sql.includes('FROM usuarios u') && sql.includes('FOR UPDATE')) {
                return [[{ id: 81, rol: 'administrador', dependencia_id: null, activo: 1 }]];
            }
            if (sql.includes('FROM radicados r WHERE r.numero_radicado = ? FOR UPDATE')) {
                return [[{
                    numero_radicado: 'RAD-GLOBAL-FICTICIO', tipo_comunicacion: 'externa',
                    destino_todas_dependencias: 1, requiere_respuesta: 1,
                    dependencia_responsable_id: 3, tiene_respuesta: 0
                }]];
            }
            if (sql.includes('FROM dependencias WHERE id = ? AND activo = 1')) {
                return [[{ id: 5, nombre: 'Hacienda ficticia' }]];
            }
            if (/^\s*(UPDATE|INSERT)/i.test(sql)) {
                escrituras.push({ sql, valores });
                return [{ affectedRows: 1 }];
            }
            assert.fail(`SQL inesperado en la transacción: ${sql}`);
        },
        async commit() { commits++; },
        async rollback() { rollbacks++; },
        release() {}
    }));
    const errores = [];
    t.mock.method(console, 'error', (...args) => errores.push(args));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve())));

    const respuesta = await fetch(
        `http://127.0.0.1:${server.address().port}/api/radicados/RAD-GLOBAL-FICTICIO/dependencia-responsable`,
        {
            method: 'PATCH',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ dependencia_responsable_id: 5 })
        }
    );
    assert.equal(respuesta.status, 200);
    assert.deepEqual(await respuesta.json(), {
        success: true, dependencia_responsable_id: 5, dependencia_responsable: 'Hacienda ficticia'
    });
    assert.equal(commits, 1);
    assert.equal(rollbacks, 0);
    assert.deepEqual(errores, []);
    assert.match(escrituras[0].sql, /UPDATE radicados SET dependencia_responsable_id/);
    assert.match(escrituras[1].sql, /INSERT INTO historial_radicado/);
    assert.equal(escrituras[1].valores[1], 'dependencia_responsable_corregida');
    assert.equal(escrituras[1].valores[2], '3');
    assert.equal(escrituras[1].valores[3], '5');
});
