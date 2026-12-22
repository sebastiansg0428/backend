const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const pool = require('../db');
const app = require('../server');
const { crearSesion, revocarSesiones } = require('../auth');

test('SEC-112: el pool limita su cola de espera a 50 solicitudes', () => {
    assert.equal(pool.pool.config.connectionLimit, 10);
    assert.equal(pool.pool.config.queueLimit, 50);
});

test('SEC-112: la cola de conexiones llena responde 503 sin detalles internos', async t => {
    const usuario = {
        id: 82, nombre: 'Funcionario ficticio', rol: 'funcionario',
        dependencia_id: 4, dependencia_nombre: 'Dependencia ficticia', dependencia_activa: 1,
        activo: 1, password: 'hash-ficticio'
    };
    const token = crearSesion(usuario.id, usuario.password);
    t.after(() => revocarSesiones(usuario.id));
    t.mock.method(pool, 'execute', async sql => {
        if (sql.includes('FROM usuarios u')) return [[usuario]];
        throw new Error('Queue limit reached.');
    });
    const avisos = [];
    t.mock.method(console, 'warn', (...args) => avisos.push(args));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve())));

    const respuesta = await fetch(
        `http://127.0.0.1:${server.address().port}/api/radicados/RAD-FICTICIO/historial`,
        { headers: { Authorization: `Bearer ${token}` } }
    );
    assert.equal(respuesta.status, 503);
    assert.equal(respuesta.headers.get('retry-after'), '5');
    const cuerpo = await respuesta.json();
    assert.equal(cuerpo.success, false);
    assert.doesNotMatch(cuerpo.message, /queue|mysql|pool/i);
    assert.equal(avisos.length, 1);
});
