const test = require('node:test');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
const { crearMiddlewareAutorizarGestionRadicado } = require('../auth');

test('la autorizacion de gestion usa el pool inyectado', async () => {
    const consultas = [];
    const poolAislado = {
        async execute(...argumentos) {
            consultas.push(argumentos);
            return [[{ id: 42 }]];
        }
    };
    const req = {
        params: { numero_radicado: 'RAD-20261205-0001' },
        usuario: { rol: 'administrador', dependencia_id: null }
    };
    const respuestas = {
        statusCode: null,
        cuerpo: null,
        status(codigo) {
            this.statusCode = codigo;
            return this;
        },
        json(cuerpo) {
            this.cuerpo = cuerpo;
            return this;
        }
    };
    let continuo = false;

    await crearMiddlewareAutorizarGestionRadicado(poolAislado)(req, respuestas, () => {
        continuo = true;
    });

    assert.equal(consultas.length, 1);
    assert.match(consultas[0][0], /FROM radicados/);
    assert.deepEqual(consultas[0][1], ['RAD-20261205-0001']);
    assert.equal(continuo, true);
    assert.equal(respuestas.statusCode, null);
    assert.equal(respuestas.cuerpo, null);
});

test('la autorizacion conserva el 404 cuando el pool inyectado no encuentra el radicado', async () => {
    const poolAislado = { async execute() { return [[]]; } };
    const req = {
        params: { numero_radicado: 'RAD-20261205-9999' },
        usuario: { rol: 'administrador', dependencia_id: null }
    };
    const respuestas = {
        statusCode: null,
        cuerpo: null,
        status(codigo) {
            this.statusCode = codigo;
            return this;
        },
        json(cuerpo) {
            this.cuerpo = cuerpo;
            return this;
        }
    };
    let continuo = false;

    await crearMiddlewareAutorizarGestionRadicado(poolAislado)(req, respuestas, () => {
        continuo = true;
    });

    assert.equal(respuestas.statusCode, 404);
    assert.deepEqual(respuestas.cuerpo, {
        success: false,
        message: 'Radicado no encontrado o fuera de tu dependencia.'
    });
    assert.equal(continuo, false);
});
