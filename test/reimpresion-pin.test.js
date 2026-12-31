const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const pool = require('../db');
const app = require('../server');
const { crearSesion, revocarSesiones } = require('../auth');
const { cifrarPin } = require('../portal-externo');

const PIN = '40718263';
const NUMERO = 'RAD-20261230-9120';

test('SEC-120: solo Administrador y Ventanilla reciben el PIN y cada entrega o rotación queda registrada', async t => {
    const claveAnterior = process.env.PORTAL_PIN_ENCRYPTION_KEY;
    process.env.PORTAL_PIN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    t.after(() => {
        if (claveAnterior === undefined) delete process.env.PORTAL_PIN_ENCRYPTION_KEY;
        else process.env.PORTAL_PIN_ENCRYPTION_KEY = claveAnterior;
    });
    const pinCifrado = cifrarPin(PIN);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve())));

    async function solicitarPin(caso, rol, {
        cifrado = pinCifrado, fallaRegistro = false, version = null, rotar
    } = {}) {
        const esFuncionario = rol === 'funcionario';
        const usuario = {
            id: 91, nombre: `Cuenta ficticia ${rol}`, rol, activo: 1, password: 'hash-ficticio',
            dependencia_id: esFuncionario ? 3 : null, dependencia_activa: esFuncionario ? 1 : null
        };
        const token = crearSesion(usuario.id, usuario.password);
        caso.after(() => revocarSesiones(usuario.id));
        const r = { eventos: [], commits: 0, rollbacks: 0, conexiones: 0 };
        caso.mock.method(pool, 'execute', async sql => {
            if (sql.includes('FROM usuarios u')) return [[usuario]];
            // El radicado está dentro del alcance de cualquier rol: solo decide el rol.
            if (sql.includes('SELECT r.id FROM radicados r')) return [[{ id: 1 }]];
            assert.fail(`SQL inesperado fuera de la transacción: ${sql}`);
        });
        caso.mock.method(pool, 'getConnection', async () => {
            r.conexiones++;
            return {
                async beginTransaction() {},
                async execute(sql, valores) {
                    if (sql.includes('FROM usuarios u') && sql.includes('FOR UPDATE')) return [[usuario]];
                    if (sql.includes('SELECT numero_radicado,tipo_comunicacion FROM radicados')) {
                        return [[{ numero_radicado: NUMERO, tipo_comunicacion: 'Externa' }]];
                    }
                    if (sql.includes('SELECT numero_radicado,version FROM portal_accesos_radicado')) {
                        return [version ? [{ numero_radicado: NUMERO, version }] : []];
                    }
                    if (sql.includes('information_schema')) return [[{ total: 1 }]];
                    if (/^\s*(UPDATE|INSERT INTO) portal_accesos_radicado/.test(sql)) return [{ affectedRows: 1 }];
                    if (sql.includes('FROM portal_accesos_radicado')) {
                        return [[{ pin_cifrado: cifrado, tipo_comunicacion: 'Externa' }]];
                    }
                    if (sql.includes('INSERT INTO historial_radicado')) {
                        if (fallaRegistro) throw new Error('Fallo ficticio del historial');
                        r.eventos.push(valores);
                        return [{ affectedRows: 1 }];
                    }
                    assert.fail(`SQL inesperado en la transacción: ${sql}`);
                },
                async commit() { r.commits++; },
                async rollback() { r.rollbacks++; },
                release() {}
            };
        });
        const base = `http://127.0.0.1:${server.address().port}/api/public/portal`;
        const respuesta = rotar === undefined
            ? await fetch(`${base}/reimpresion/${NUMERO}`, { headers: { Authorization: `Bearer ${token}` } })
            : await fetch(`${base}/pin`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ numero_radicado: NUMERO, rotar })
            });
        return { ...r, status: respuesta.status, cache: respuesta.headers.get('cache-control'),
            texto: await respuesta.text() };
    }

    for (const rol of ['administrador', 'ventanilla']) {
        await t.test(`${rol} recibe el PIN y queda un evento sin el PIN`, async caso => {
            const r = await solicitarPin(caso, rol);
            assert.equal(r.status, 200);
            assert.equal(r.cache, 'no-store');
            assert.deepEqual(JSON.parse(r.texto),
                { success: true, numero_radicado: NUMERO, portal_pin: PIN });
            assert.equal(r.commits, 1);
            assert.equal(r.eventos.length, 1);
            assert.ok(r.eventos[0].includes('comprobante_pin_consultado'));
            assert.ok(r.eventos[0].includes(`Cuenta ficticia ${rol}`));
            assert.equal(JSON.stringify(r.eventos).includes(PIN), false);
        });
    }

    await t.test('el Funcionario recibe 403 sin abrir la transacción ni registrar eventos', async caso => {
        const r = await solicitarPin(caso, 'funcionario');
        assert.equal(r.status, 403);
        assert.equal(r.texto.includes(PIN), false);
        assert.equal(r.conexiones, 0);
        assert.equal(r.eventos.length, 0);
    });

    await t.test('si no se puede registrar la consulta, no entrega el PIN', async caso => {
        const r = await solicitarPin(caso, 'ventanilla', { fallaRegistro: true });
        assert.equal(r.status, 500);
        assert.equal(r.texto.includes(PIN), false);
        assert.equal(r.commits, 0);
        assert.equal(r.rollbacks, 1);
    });

    for (const [nombre, opciones, texto] of [
        ['rotar', { rotar: true, version: 1 }, /rotó el PIN/],
        ['generar el primer PIN', { rotar: false }, /primer PIN/],
    ]) {
        await t.test(`${nombre} registra al Administrador y no guarda el PIN`, async caso => {
            const r = await solicitarPin(caso, 'administrador', opciones);
            assert.equal(r.status, 200);
            const { pin } = JSON.parse(r.texto);
            assert.match(pin, /^\d{8}$/);
            assert.equal(r.commits, 1);
            assert.equal(r.eventos.length, 1);
            assert.ok(r.eventos[0].includes('pin_portal_generado'));
            assert.ok(r.eventos[0].includes('Cuenta ficticia administrador'));
            assert.match(JSON.stringify(r.eventos), texto);
            assert.equal(JSON.stringify(r.eventos).includes(pin), false);
        });
    }

    await t.test('si no se puede registrar la rotación, la revierte y no entrega el PIN', async caso => {
        const r = await solicitarPin(caso, 'administrador', { rotar: true, version: 1, fallaRegistro: true });
        assert.equal(r.status, 500);
        assert.equal(/\d{8}/.test(r.texto), false);
        assert.equal(r.commits, 0);
        assert.equal(r.rollbacks, 1);
    });

    await t.test('un externo antiguo sin PIN cifrado conserva 409 y no registra eventos', async caso => {
        const r = await solicitarPin(caso, 'ventanilla', { cifrado: null });
        assert.equal(r.status, 409);
        assert.equal(r.eventos.length, 0);
    });
});
