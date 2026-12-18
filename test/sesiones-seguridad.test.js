const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { scryptSync } = require('node:crypto');
const bcrypt = require('bcrypt');
const pool = require('../db');
const app = require('../server');
const limitesLogin = require('../limites-login');
const { crearSesion, revocarSesiones } = require('../auth');

async function iniciarServidor(t) {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve())));
    return `http://127.0.0.1:${server.address().port}`;
}

test('crearSesion exige una huella de contraseña no vacía', () => {
    assert.throws(() => crearSesion(9700), TypeError);
    assert.throws(() => crearSesion(9700, ''), TypeError);
    assert.throws(() => crearSesion(9700, null), TypeError);
});

test('una sesión deja de valer cuando cambia el hash de contraseña', async t => {
    const usuario = {
        id: 9711, nombre: 'Cuenta de prueba', email: 'sesion@example.test',
        rol: 'administrador', dependencia_id: null, activo: 1
    };
    let hashVigente = 'hash-vigente-de-prueba';
    const token = crearSesion(usuario.id, hashVigente);
    t.after(() => revocarSesiones(usuario.id));
    t.mock.method(pool, 'execute', async sql => {
        assert.match(sql, /u\.password/);
        return [[{ ...usuario, password: hashVigente, dependencia_nombre: null, dependencia_activa: null }]];
    });
    const url = await iniciarServidor(t);
    const consultar = () => fetch(`${url}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` }
    });

    const vigente = await consultar();
    assert.equal(vigente.status, 200);
    const datos = (await vigente.json()).usuario;
    assert.equal(datos.id, usuario.id);
    assert.equal(Object.hasOwn(datos, 'password'), false);

    hashVigente = 'hash-nuevo-de-prueba';
    const revocada = await consultar();
    assert.equal(revocada.status, 401);
    assert.deepEqual(await revocada.json(), {
        success: false,
        message: 'Inicia sesion nuevamente; el token falta, es invalido o expiro.'
    });

    // La sesión se eliminó: restaurar el hash no rehabilita el token.
    hashVigente = 'hash-vigente-de-prueba';
    assert.equal((await consultar()).status, 401);
});

test('funcionario pierde login y sesión previa al inactivar su dependencia', async t => {
    t.mock.method(limitesLogin, 'reservarIntento', async () => ({
        permitido: true, reintentarEn: 0, demoraMs: 0
    }));
    const usuario = {
        id: 9714, nombre: 'Funcionario de prueba', email: 'funcionario@example.test',
        rol: 'funcionario', dependencia_id: 47, dependencia_nombre: 'Oficina ficticia',
        activo: 1, password: await bcrypt.hash('Password-de-prueba-123', 4)
    };
    let dependenciaActiva = 1;
    const token = crearSesion(usuario.id, usuario.password);
    t.after(() => revocarSesiones(usuario.id));
    t.mock.method(pool, 'execute', async (sql, valores) => {
        if (sql.includes('WHERE u.email')) {
            return [valores[0] === usuario.email
                ? [{ ...usuario, dependencia_activa: dependenciaActiva }]
                : []];
        }
        if (sql.includes('WHERE u.id')) {
            return [[{ ...usuario, dependencia_activa: dependenciaActiva }]];
        }
        throw new Error(`Consulta inesperada: ${sql}`);
    });
    const url = await iniciarServidor(t);
    const headers = { Authorization: `Bearer ${token}` };

    assert.equal((await fetch(`${url}/api/auth/me`, { headers })).status, 200);
    dependenciaActiva = 0;
    const rechazada = await fetch(`${url}/api/auth/me`, { headers });
    assert.equal(rechazada.status, 403);
    const login = await fetch(`${url}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: usuario.email, password: 'Password-de-prueba-123' })
    });
    assert.equal(login.status, 403);

    dependenciaActiva = 1;
    assert.equal((await fetch(`${url}/api/auth/me`, { headers })).status, 401);
});

test('el login sin cuenta ejecuta una comparación bcrypt ficticia equivalente', async t => {
    t.mock.method(limitesLogin, 'reservarIntento', async () => ({
        permitido: true, reintentarEn: 0, demoraMs: 0
    }));
    const usuario = {
        id: 9712, nombre: 'Cuenta existente', email: 'existe@example.test',
        rol: 'administrador', dependencia_id: null, activo: 1,
        password: `$2b$12$${'a'.repeat(53)}`,
        dependencia_nombre: null
    };
    t.mock.method(pool, 'execute', async (sql, valores) => {
        assert.match(sql, /WHERE u\.email/);
        return [valores[0] === usuario.email ? [usuario] : []];
    });
    const comparaciones = t.mock.method(bcrypt, 'compare', async () => false);
    const url = await iniciarServidor(t);
    const login = email => fetch(`${url}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'Password-de-prueba-123' })
    });

    const inexistente = await login('nadie@example.test');
    assert.equal(inexistente.status, 401);
    const cuerpoInexistente = await inexistente.json();
    assert.deepEqual(cuerpoInexistente, {
        success: false, message: 'Credenciales incorrectas.'
    });
    assert.equal(comparaciones.mock.callCount(), 1);
    const [password, hashFicticio] = comparaciones.mock.calls[0].arguments;
    assert.equal(password, 'Password-de-prueba-123');
    assert.match(hashFicticio, /^\$2b\$12\$[./A-Za-z0-9]{53}$/);

    const existente = await login(usuario.email);
    assert.equal(existente.status, 401);
    assert.deepEqual(await existente.json(), cuerpoInexistente);
    assert.equal(comparaciones.mock.callCount(), 2);
    assert.equal(comparaciones.mock.calls[1].arguments[1], usuario.password);
});

test('el login migrado de scrypt a bcrypt emite la sesión con el hash vigente', async t => {
    t.mock.method(limitesLogin, 'reservarIntento', async () => ({
        permitido: true, reintentarEn: 0, demoraMs: 0
    }));
    const password = 'Password-de-prueba-123';
    const sal = 'ab'.repeat(16);
    let passwordGuardada = `scrypt:${sal}:${scryptSync(password, sal, 64).toString('hex')}`;
    const usuario = {
        id: 9713, nombre: 'Cuenta heredada', email: 'heredada@example.test',
        rol: 'administrador', dependencia_id: null, activo: 1
    };
    t.after(() => revocarSesiones(usuario.id));
    t.mock.method(pool, 'execute', async (sql, valores) => {
        if (sql.includes('WHERE u.email')) {
            return [[{ ...usuario, password: passwordGuardada, dependencia_nombre: null, dependencia_activa: null }]];
        }
        if (sql.includes('UPDATE usuarios SET password')) {
            passwordGuardada = valores[0];
            return [{ affectedRows: 1 }];
        }
        if (sql.includes('FROM usuarios u')) {
            return [[{ ...usuario, password: passwordGuardada, dependencia_nombre: null, dependencia_activa: null }]];
        }
        throw new Error(`Consulta inesperada: ${sql}`);
    });
    const url = await iniciarServidor(t);
    const login = await fetch(`${url}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: usuario.email, password })
    });
    assert.equal(login.status, 200);
    const resultado = await login.json();
    assert.match(passwordGuardada, /^\$2b\$12\$/);
    assert.equal(resultado.usuario.password, undefined);

    const me = await fetch(`${url}/api/auth/me`, {
        headers: { Authorization: `Bearer ${resultado.token}` }
    });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).usuario.id, usuario.id);
});
