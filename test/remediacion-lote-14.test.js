const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const bcrypt = require('bcrypt');
const express = require('express');
const pool = require('../db');
const limites = require('../limites-login');
const { presentarEstadoPublico, crearRouterPortalPublico, registrarAcuseWeb } = require('../portal-externo');

const base = {
    numero_radicado: 'RAD-20261222-9001', estado: 'Respondido', requiere_respuesta: 1,
    fecha_hora_recepcion: '2026-12-22 09:00:00', respuesta_id: null,
};

test('SEC-115: el estado público no revela una respuesta sin publicar', () => {
    const sinPublicar = presentarEstadoPublico({ ...base, respuesta_pendiente_publicacion: 1 });
    assert.equal(Object.hasOwn(sinPublicar, 'respuesta_pendiente_publicacion'), false);
    assert.equal(sinPublicar.estado, 'Recibido');
    for (const estado of ['Recibido', 'En trámite', 'Pendiente']) {
        assert.deepEqual(
            presentarEstadoPublico({ ...base, estado_previo: estado }),
            presentarEstadoPublico({ ...base, estado }),
            'Debe ser idéntico al estado previo a la respuesta.'
        );
    }
    assert.equal(presentarEstadoPublico({ ...base, estado_previo: 'Respondido' }).estado, 'Recibido');
    assert.equal(presentarEstadoPublico({ ...base, estado: 'Entregado' }).estado, 'Entregado');
    assert.equal(presentarEstadoPublico({ ...base, respuesta_id: 7 }).estado, 'Respondido');
});

test('SEC-115: un radicado entregado sin publicar completa los hitos sin dar detalles', () => {
    const estado = presentarEstadoPublico({
        ...base, estado: 'Entregado', fecha_envio: '2026-12-22 15:06:00',
        fecha_entrega: '2026-12-22 15:10:00', documentos_disponibles: 1, documentos: [{ id: 1 }],
    });
    assert.deepEqual(estado.hitos.map(hito => hito.estado), Array(4).fill('completado'));
    assert.equal(estado.hitos[2].fecha, null);
    assert.equal(estado.respuesta_disponible, false);
    assert.deepEqual(estado.documentos, []);
    const publicado = presentarEstadoPublico({
        ...base, estado: 'Entregado', respuesta_id: 7, fecha_envio: '2026-12-22 15:06:00',
    });
    assert.equal(publicado.hitos[2].fecha, '2026-12-22 15:06:00');
    assert.deepEqual(presentarEstadoPublico(base).hitos.map(hito => hito.estado),
        ['completado', 'actual', 'pendiente', 'pendiente']);
});

test('SEC-115: el acuse no distingue entre sin respuesta y sin publicar', async () => {
    const intentar = respuestas => registrarAcuseWeb({
        async execute(sql) {
            if (sql.includes('FROM portal_accesos_radicado')) return [[{ activo: 1, version: 1 }]];
            if (sql.includes('FROM respuestas_radicado')) return [respuestas];
            if (sql.includes('FROM publicaciones_portal_respuesta')) return [[]];
            if (sql.includes('FROM radicados')) return [[{ ...base, tipo_comunicacion: 'Externa' }]];
            throw new Error(`Consulta inesperada: ${sql}`);
        }
    }, base.numero_radicado, { clave: 'clave', actorTipo: 'ciudadano' }, 1).then(
        () => assert.fail('Debe rechazarse.'), error => ({ status: error.status, message: error.message }));
    const sinRespuesta = await intentar([]);
    assert.equal(sinRespuesta.status, 409);
    assert.deepEqual(await intentar([{ id: 7 }]), sinRespuesta);
});

test('SEC-115: el portal registra el acceso solo si el PIN sigue vigente', async t => {
    let versionVigente = 1;
    const eventos = [];
    const ejecutar = async sql => {
        if (sql.includes('INSERT INTO eventos_portal_respuesta')) {
            eventos.push(sql);
            return [{ affectedRows: 1 }];
        }
        if (sql.includes('SELECT activo,version')) return [[{ activo: 1, version: versionVigente }]];
        if (sql.includes('p.pin_hash')) return [[{ activo: 1, version: 1, pin_hash: 'hash', tipo_comunicacion: 'Externa' }]];
        return [[{ ...base, estado: 'Recibido' }]];
    };
    let confirmadas = 0;
    let revertidas = 0;
    let liberadas = 0;
    const router = crearRouterPortalPublico({
        pool: {
            execute: ejecutar,
            getConnection: async () => ({
                execute: ejecutar,
                async beginTransaction() {},
                async commit() { confirmadas++; },
                async rollback() { revertidas++; },
                release() { liberadas++; },
            }),
        },
        uploadDir: process.cwd(),
        limitarIntento: async () => ({ permitido: true, reintentarEn: 0, demoraMs: 0 }),
    });
    t.mock.method(bcrypt, 'compare', async () => true);
    const app = express();
    app.use(express.json());
    app.use(router);
    const servidor = app.listen(0, '127.0.0.1');
    await once(servidor, 'listening');
    t.after(() => new Promise(resolve => servidor.close(resolve)));
    const entrar = () => fetch(`http://127.0.0.1:${servidor.address().port}/acceso`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ numero_radicado: base.numero_radicado, pin: '12345678' }),
    });

    versionVigente = 2;
    const rotado = await entrar();
    assert.equal(rotado.status, 401);
    assert.equal((await rotado.json()).token, undefined);
    assert.equal(eventos.length, 0);
    assert.equal(revertidas, 1);

    versionVigente = 1;
    const vigente = await entrar();
    assert.equal(vigente.status, 200);
    assert.ok((await vigente.json()).token);
    assert.equal(eventos.length, 1);
    assert.equal(confirmadas, 1);
    assert.equal(liberadas, 2);
});

test('SEC-115: el límite por cuenta usa el correo guardado de la cuenta', async t => {
    const claves = [];
    t.mock.method(pool, 'getConnection', async () => ({
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql, valores) {
            if (sql.includes('FROM usuarios')) {
                return [valores[0].startsWith('stra') ? [{ email: 'strasse@example.test' }] : []];
            }
            if (sql.includes('SELECT ambito')) return [[
                { ambito: 'cuenta', cantidad: 0, expira: 1900, ahora: 1000 },
                { ambito: 'ip', cantidad: 0, expira: 1900, ahora: 1000 },
            ]];
            if (sql.includes('INSERT INTO limites_login') && valores[0] === 'cuenta') claves.push(valores[1]);
            return [{ affectedRows: 1 }];
        }
    }));
    for (const correo of ['strasse@example.test', 'Straße@example.test', 'nadie@example.test']) {
        await limites.reservarIntento(correo, '192.0.2.1');
    }
    assert.equal(claves[1], claves[0]);
    assert.equal(claves[2], limites.clavesLogin('nadie@example.test', '192.0.2.1')[0].clave);
});
