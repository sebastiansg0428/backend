const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const pool = require('../db');
const app = require('../server');
const {
    crearSesion, revocarSesiones, hashPassword, verificarPassword, filtroDependencia,
    filtroLecturaRadicado, datosUsuario
} = require('../auth');

test('valida usuarios y nunca convierte una dependencia faltante en acceso global', () => {
    const base = { nombre: 'Prueba', email: 'prueba@example.test' };
    assert.equal(datosUsuario({ ...base, rol: 'funcionario' }), null);
    assert.equal(datosUsuario({ ...base, rol: 'administrador', dependencia_id: 1 }), null);
    assert.equal(datosUsuario({ ...base, rol: 'inventado', dependencia_id: null }), null);
    assert.throws(() => filtroDependencia({ rol: 'funcionario', dependencia_id: null }));
    assert.deepEqual(filtroDependencia({ rol: 'funcionario', dependencia_id: 2 }), {
        sql: '(r.dependencia_destino_id = ? OR EXISTS (\n' +
            '                SELECT 1 FROM radicado_dependencias rdx\n' +
            '                WHERE rdx.numero_radicado = r.numero_radicado\n' +
            '                  AND rdx.dependencia_id = ?\n' +
            '            ))', valores: [2, 2]
    });
    const lectura = filtroLecturaRadicado({ rol: 'funcionario', dependencia_id: 2 });
    assert.match(lectura.sql, /dependencia_remitente_id = \?/);
    assert.match(lectura.sql, /tipo_comunicacion.*interna/);
    assert.deepEqual(lectura.valores, [2, 2, 2]);
    assert.deepEqual(filtroLecturaRadicado({ rol: 'administrador', dependencia_id: null }),
        { sql: '1 = 1', valores: [] });
});

test('password se almacena con bcrypt y no admite claves en texto plano', async () => {
    const hash = await hashPassword('Password-de-prueba-123');
    assert.match(hash, /^\$2b\$12\$/);
    assert.notEqual(hash, 'Password-de-prueba-123');
    assert.equal(await verificarPassword('Password-de-prueba-123', hash), true);
    assert.equal(await verificarPassword('Password-distinta-123', hash), false);
    assert.equal(await verificarPassword('Password-de-prueba-123', 'Password-de-prueba-123'), false);
});

test('login obtiene rol de MySQL, me lo confirma y logout invalida el token', async t => {
    t.mock.method(require('../limites-login'), 'reservarIntento', async () => ({ permitido: true, reintentarEn: 0 }));
    const usuario = {
        id: 31, nombre: 'Login de prueba', email: 'login@example.test',
        password: await hashPassword('Password-de-prueba-123'),
        rol: 'funcionario', dependencia_id: 2, dependencia_nombre: 'Planeacion', dependencia_activa: 1, activo: 1
    };
    t.after(() => revocarSesiones(usuario.id));
    t.mock.method(pool, 'execute', async (sql, values) => {
        if (sql.includes('WHERE u.email')) {
            return [values[0] === usuario.email ? [usuario] : []];
        }
        if (sql.includes('WHERE u.id')) return [[usuario]];
        throw new Error(`Consulta inesperada: ${sql}`);
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve())));
    const url = `http://127.0.0.1:${server.address().port}/api/auth`;
    const login = async password => fetch(`${url}/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            email: usuario.email, password, rol: 'administrador', dependencia_id: 999
        })
    });
    assert.equal((await login('incorrecta')).status, 401);
    const respuesta = await login('Password-de-prueba-123');
    assert.equal(respuesta.status, 200);
    const resultado = await respuesta.json();
    assert.match(resultado.token, /^[a-f0-9]{64}$/);
    assert.equal(resultado.usuario.password, undefined);
    assert.equal(resultado.usuario.rol, 'funcionario');
    assert.equal(resultado.usuario.dependencia_id, 2);
    const headers = { Authorization: `Bearer ${resultado.token}` };
    assert.equal((await fetch(`${url}/me`, { headers })).status, 200);
    assert.equal((await fetch(`${url}/logout`, { method: 'POST', headers })).status, 200);
    assert.equal((await fetch(`${url}/me`, { headers })).status, 401);
});

test('RBAC HTTP aplica permisos en listas, alertas, archivos, historial y escrituras', async t => {
    const usuarios = new Map([
        [11, { id: 11, nombre: 'Admin', rol: 'administrador', dependencia_id: null, activo: 1 }],
        [12, { id: 12, nombre: 'Ventanilla', rol: 'ventanilla', dependencia_id: null, activo: 1 }],
        [13, { id: 13, nombre: 'Funcionario', rol: 'funcionario', dependencia_id: 2, dependencia_nombre: 'Planeacion', dependencia_activa: 1, activo: 1 }],
        [14, { id: 14, nombre: 'Sin oficina', rol: 'funcionario', dependencia_id: null, activo: 1 }],
        [15, { id: 15, nombre: 'Funcionaria Hacienda', rol: 'funcionario', dependencia_id: 3, dependencia_nombre: 'Hacienda', dependencia_activa: 1, activo: 1 }],
        [16, { id: 16, nombre: 'Funcionaria ajena', rol: 'funcionario', dependencia_id: 4, dependencia_nombre: 'SEDAM', dependencia_activa: 1, activo: 1 }]
    ].map(([id, u]) => [id, { ...u, password: 'hash-de-prueba' }]));
    const tokens = new Map([...usuarios.keys()].map(id => [id, crearSesion(id, 'hash-de-prueba')]));
    t.after(() => { for (const id of usuarios.keys()) revocarSesiones(id); });
    const registros = [
        { id: 1, numero_radicado: 'RAD-P', dependencia_destino_id: 2, dependencia_destino: 'Nombre historico' },
        { id: 2, numero_radicado: 'RAD-H', dependencia_destino_id: 3, dependencia_destino: 'Hacienda',
            tipo_comunicacion: 'Interna', dependencia_remitente_id: 2, dependencia_remitente: 'Planeacion' },
        { id: 3, numero_radicado: 'RAD-S', dependencia_destino_id: null, dependencia_destino: 'Planeacion',
            tipo_comunicacion: 'Externa', dependencia_remitente_id: 2 },
        { id: 4, numero_radicado: 'RAD-G', dependencia_destino_id: null,
            dependencia_destino: 'Todas las dependencias', destino_todas_dependencias: 1,
            tipo_comunicacion: 'Externa', requiere_respuesta: 1, dependencia_responsable_id: 2 }
    ].map(r => ({
        ...r, estado: 'Recibido', termino_fecha_recepcion: '2000-01-01',
        termino_dias: 1, termino_tipo_dias: 'calendario',
        termino_fecha_limite_actual: '2000-01-02'
    }));
    const contenidoPDF = '%PDF-1.4\nPrueba RBAC\n%%EOF';
    const prefijoArchivo = `rbac-${randomUUID()}`;
    for (const r of registros) {
        r.ruta_archivo = `${prefijoArchivo}-${r.numero_radicado}.pdf`;
        const archivo = path.join(__dirname, '..', 'uploads', r.ruta_archivo);
        await fs.writeFile(archivo, contenidoPDF);
        t.after(() => fs.unlink(archivo));
    }
    const asignacionesGlobales = [
        { id: 401, numero_radicado: 'RAD-G', dependencia_id: 2, estado: 'Respondido' },
        { id: 402, numero_radicado: 'RAD-G', dependencia_id: 3, estado: 'Enterado' }
    ];
    const consultas = [];
    let conexiones = 0;
    t.mock.method(pool, 'query', async (sql, values = []) => {
        consultas.push({ sql, values });
        assert.match(sql, /FROM radicados AS r/);
        assert.match(sql, /ORDER BY COALESCE\(r.fecha_hora_recepcion, r.fecha_creacion\) DESC/);
        const restringida = sql.includes('WHERE (r.dependencia_destino_id = ? OR EXISTS');
        const globalSeleccionada = values[0];
        const globals = asignacionesGlobales.filter(a => globalSeleccionada === null || a.dependencia_id === globalSeleccionada);
        let resultados = registros.flatMap(r => r.destino_todas_dependencias
            ? globals.filter(a => a.numero_radicado === r.numero_radicado).map(a => ({
                ...r, radicado_dependencia_id: a.id, seguimiento_dependencia_id: a.dependencia_id,
                seguimiento_dependencia_nombre: a.dependencia_id === 2 ? 'Planeacion' : 'Hacienda',
                seguimiento_estado: a.estado,
                seguimiento_fecha_respuesta: a.estado === 'Respondido' ? '2026-10-16 10:00:00' : null
            }))
            : [{ ...r, radicado_dependencia_id: null }]);
        const filtroOffset = 2;
        const dependenciaUsuario = restringida ? values[filtroOffset] : null;
        if (restringida) resultados = resultados.filter(r =>
            r.dependencia_destino_id === dependenciaUsuario ||
            (r.destino_todas_dependencias && r.seguimiento_dependencia_id === dependenciaUsuario));
        if (sql.includes('AND (? IS NULL OR (r.destino_todas_dependencias = 1 AND rd.dependencia_id = ?)')) {
            const offset = filtroOffset + (restringida ? 2 : 0);
            const [id, idRepetido, idDestino, nombre, nombreRepetido, nombreDestino] = values.slice(offset);
            assert.equal(id, idRepetido);
            assert.equal(id, idDestino);
            assert.equal(nombre, nombreRepetido);
            assert.equal(nombre, nombreDestino);
            resultados = resultados.filter(r =>
                (id === null || (r.destino_todas_dependencias
                    ? r.seguimiento_dependencia_id === id : r.dependencia_destino_id === id)) &&
                (nombre === null || (r.destino_todas_dependencias
                    ? r.seguimiento_dependencia_nombre === nombre : r.dependencia_destino === nombre)));
        }
        if (sql.includes('AND ((r.destino_todas_dependencias = 1 AND rd.dependencia_id = ?)')) {
            const offset = restringida ? 4 : 2;
            const dependenciaId = values[offset];
            resultados = resultados.filter(row =>
                row.destino_todas_dependencias
                    ? row.seguimiento_dependencia_id === dependenciaId
                    : row.dependencia_destino_id === dependenciaId);
        }
        const cantidadClaves = (sql.match(/\(r\.numero_radicado = \? AND COALESCE\(rd\.id, 0\) = \?\)/g) || []).length;
        if (cantidadClaves) {
            const claves = values.slice(-cantidadClaves * 2);
            resultados = resultados.filter(row => claves.some((numero, indice) =>
                indice % 2 === 0 &&
                row.numero_radicado === numero &&
                Number(row.radicado_dependencia_id || 0) === Number(claves[indice + 1])
            ));
        }
        return [resultados];
    });
    t.mock.method(pool, 'execute', async (sql, values) => {
        if (sql.includes('FROM usuarios u')) return [[usuarios.get(values[0])].filter(Boolean)];
        if (sql.includes('INNER JOIN documentos_radicado ddoc')) return [[]];
        if (sql.includes('SELECT r.id FROM radicados r')) {
            const esArchivo = sql.includes('FROM documentos_radicado ddoc');
            if (esArchivo) assert.deepEqual(values.slice(0, 3), [values[0], values[0], values[0]]);
            const indiceFiltro = esArchivo ? 4 : 1;
            const dependenciaId = values[indiceFiltro];
            const dependenciaOrigenId = values.at(-1);
            const encontrados = registros.filter(r =>
                (esArchivo ? r.ruta_archivo === values[0] : r.numero_radicado === values[0]) &&
                (!sql.includes('r.dependencia_destino_id = ?') ||
                    r.dependencia_destino_id === dependenciaId || r.destino_todas_dependencias === 1 ||
                    (sql.includes('r.dependencia_remitente_id = ?') &&
                        String(r.tipo_comunicacion).toLowerCase() === 'interna' &&
                        r.dependencia_remitente_id === dependenciaOrigenId)));
            return [encontrados];
        }
        if (sql.includes('SELECT r.destino_todas_dependencias')) {
            return [[{ destino_todas_dependencias: 0, radicado_dependencia_id: null }]];
        }
        if (sql.includes('FROM historial_radicado')) return [[{ campo_modificado: 'estado' }]];
        if (sql.includes('FROM documentos_radicado WHERE numero_radicado')) return [[]];
        if (sql.includes('FROM dependencias')) {
            return [[values[0] === 'Hacienda'
                ? { id: 3, nombre: 'Hacienda' }
                : { id: 2, nombre: 'Planeacion' }]];
        }
        throw new Error(`Consulta inesperada: ${sql}`);
    });
    t.mock.method(pool, 'getConnection', async () => {
        conexiones++;
        return {
            async query(sql) {
                if (/^(SET|START|COMMIT|ROLLBACK)\b/i.test(sql.trim())) return [[]];
                throw new Error(`Consulta de transaccion inesperada: ${sql}`);
            },
            async beginTransaction() {},
            async commit() {},
            async rollback() {},
            release() {},
            async execute(sql, values) {
                if (sql.includes('FROM usuarios u') && sql.includes('FOR UPDATE')) {
                    const actor = usuarios.get(values[0]);
                    return [actor ? [{
                        ...actor,
                        dependencia_activa: actor.rol === 'funcionario' ? 1 : null
                    }] : []];
                }
                if (sql.includes('COALESCE(SUM(')) return [[{ total: 5, hoy: 0 }]];
                if (sql.includes('COUNT(*) AS total')) return [[{ total: 5 }]];
                if (sql.includes('coincide_filtros')) {
                    const [rows] = await pool.query(sql, values);
                    return [rows.map(row => ({
                        ...row,
                        fecha_ordenamiento: row.termino_fecha_recepcion || '2026-01-01',
                        coincide_filtros: 1
                    }))];
                }
                if (sql.includes('FROM radicados AS r') && sql.includes('ORDER BY')) {
                    return pool.query(sql, values);
                }
                assert.match(sql, /radicados\.dependencia_destino_id = \?/);
                assert.deepEqual(values, ['RAD-H', 2, 2]);
                return [[]];
            }
        };
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve())));
    const url = `http://127.0.0.1:${server.address().port}`;
    const pedir = (path, id, options = {}) => fetch(url + path, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            ...(id ? { Authorization: `Bearer ${tokens.get(id)}` } : {}),
            ...options.headers
        }
    });

    assert.equal((await pedir('/api/radicados')).status, 401);
    assert.equal((await pedir('/api/radicados', null, {
        headers: { 'x-rol': 'administrador', 'x-dependencia-id': '2' }
    })).status, 401);
    for (const id of [11, 12]) {
        const respuesta = await pedir('/api/radicados?pagina=1', id);
        assert.equal(respuesta.status, 200);
        assert.equal((await respuesta.json()).total, 5);
        assert.match(consultas.at(-1).sql, /WHERE 1 = 1/);
    }
    for (const parametros of [
        '?pagina=1', '?pagina=1&dependencia_id=3&rol=administrador',
        '?pagina=1&dependencia_destino_id=3',
        '?pagina=1&dependencia=Hacienda', '?pagina=1&dependencia_id=2&dependencia_id=3'
    ]) {
        const propias = await pedir(`/api/radicados${parametros}`, 13);
        assert.equal(propias.status, 200);
        assert.deepEqual((await propias.json()).radicados.map(r => r.numero_radicado), ['RAD-P', 'RAD-G']);
        assert.match(consultas.at(-1).sql, /LIMIT \? OFFSET \?/);
    }
    const hacienda = await pedir('/api/radicados?pagina=1', 15);
    assert.equal(hacienda.status, 200);
    const radicadoGlobalHacienda = (await hacienda.json()).radicados.find(r => r.numero_radicado === 'RAD-G');
    assert.equal(radicadoGlobalHacienda.estado, 'Enterado');
    const planeacion = await pedir('/api/radicados?pagina=1', 13);
    assert.equal((await planeacion.json()).radicados.find(r => r.numero_radicado === 'RAD-G').estado, 'Respondido');
    assert.equal((await pedir('/api/radicados?pagina=1', 14)).status, 403);
    const consultasAntes = consultas.length;
    assert.equal((await pedir('/api/alertas?pagina=1&dependencia_id=3', 13)).status, 403);
    assert.equal((await pedir('/api/alertas?pagina=1&dependencia=Hacienda', 13)).status, 403);
    assert.equal((await pedir('/api/alertas?pagina=1&dependencia_id=2&dependencia_id=3', 13)).status, 400);
    assert.equal(consultas.length, consultasAntes);
    for (const parametros of ['?pagina=1&dependencia_id=2', '?pagina=1&dependencia_id=2&dependencia=Planeacion']) {
        const propias = await pedir(`/api/alertas${parametros}`, 13);
        assert.equal(propias.status, 200);
        assert.deepEqual((await propias.json()).alertas.map(r => r.numero_radicado), ['RAD-P']);
        assert.ok(consultas.at(-1).values.length >= 8);
    }
    for (const id of [11, 12]) {
        for (const [parametros, esperados] of [
            ['?pagina=1', ['RAD-P', 'RAD-H', 'RAD-S']],
            ['?pagina=1&dependencia_id=3', ['RAD-H']],
            ['?pagina=1&dependencia=Hacienda', ['RAD-H']]
        ]) {
            const respuesta = await pedir(`/api/alertas${parametros}`, id);
            assert.equal(respuesta.status, 200);
            assert.deepEqual((await respuesta.json()).alertas.map(r => r.numero_radicado), esperados);
            assert.match(consultas.at(-1).sql, /WHERE 1 = 1/);
        }
        const crear = await pedir('/api/radicados', id, { method: 'POST', body: '{}' });
        assert.equal(crear.status, 400);
        assert.equal((await crear.json()).message, 'Adjunta al menos un archivo PDF.');
    }
    const haciendaAlertasLegacy = await pedir('/api/alertas?pagina=1&dependencia_id=3', 15);
    assert.equal(haciendaAlertasLegacy.status, 200);
    assert.deepEqual((await haciendaAlertasLegacy.json()).alertas.map(r => r.numero_radicado), ['RAD-H']);
    assert.equal((await pedir('/api/radicados/RAD-H/historial', 13)).status, 200);
    assert.equal((await pedir('/api/radicados/RAD-P/historial', 13)).status, 200);
    assert.equal((await pedir('/api/radicados/RAD-H/historial', 15)).status, 200);
    assert.equal((await pedir('/api/radicados/RAD-H/historial', 16)).status, 404);
    assert.equal((await pedir('/api/radicados/RAD-S/historial', 13)).status, 404);
    assert.equal((await pedir('/api/radicados/RAD-H/documentos', 13)).status, 200);
    assert.equal((await pedir('/api/radicados/RAD-H/documentos', 16)).status, 404);
    for (const id of [11, 12]) {
        assert.equal((await pedir('/api/radicados/RAD-H/historial', id)).status, 200);
    }
    for (const method of ['GET', 'HEAD']) {
        for (const r of registros) {
            const ruta = `/uploads/${r.ruta_archivo}`;
            assert.equal((await pedir(ruta, undefined, { method })).status, 401);
            const propia = await pedir(ruta, 13, { method });
            assert.equal(propia.status,
                r.dependencia_destino_id === 2 || r.destino_todas_dependencias === 1 ||
                    (r.tipo_comunicacion === 'Interna' && r.dependencia_remitente_id === 2)
                    ? 200 : 404);
            if (method === 'GET') {
                if (propia.status === 200) {
                    assert.equal(await propia.text(), contenidoPDF);
                } else {
                    assert.deepEqual(await propia.json(), {
                        success: false, message: 'Archivo no encontrado o fuera de tu dependencia.'
                    });
                }
            }
            for (const id of [11, 12]) {
                const respuesta = await pedir(ruta, id, { method });
                assert.equal(respuesta.status, 200);
                if (method === 'GET') assert.equal(await respuesta.text(), contenidoPDF);
            }
        }
    }
    assert.equal((await pedir('/api/usuarios', 13)).status, 403);
    assert.equal((await pedir('/api/terminos-legales', 13, {
        method: 'POST', body: '{}', headers: { 'x-admin-key': 'una-clave' }
    })).status, 403);
    assert.equal((await pedir('/api/radicados', 13, { method: 'POST', body: '{}' })).status, 403);
    assert.equal((await pedir('/api/radicados/RAD-P/estado', 12, {
        method: 'PUT', body: JSON.stringify({ estado: 'Respondido' })
    })).status, 403);
    assert.ok(conexiones > 0);
    const conexionesAntesAjeno = conexiones;
    const ajeno = await pedir('/api/radicados/RAD-H/estado?dependencia_id=3', 13, {
        method: 'PUT', body: JSON.stringify({ estado: 'En trámite', dependencia_id: 3 })
    });
    assert.equal(ajeno.status, 404);
    assert.deepEqual(await ajeno.json(), {
        success: false, message: 'Radicado no encontrado o fuera de tu dependencia.'
    });
    assert.equal(conexiones, conexionesAntesAjeno + 1);
    assert.equal((await pedir('/api/auth/logout', 13, { method: 'POST', body: '{}' })).status, 200);
    assert.equal((await pedir('/api/auth/me', 13)).status, 401);
});

test('funcionario sin dependencia valida recibe 403 sin consultar radicados ni iniciar escrituras', async t => {
    let usuario;
    t.after(() => revocarSesiones(41));
    t.mock.method(pool, 'execute', async sql => {
        assert.match(sql, /FROM usuarios u/);
        return [[usuario]];
    });
    t.mock.method(pool, 'query', async () => {
        assert.fail('No debe consultar datos de radicados con una dependencia invalida.');
    });
    t.mock.method(pool, 'getConnection', async () => {
        assert.fail('No debe iniciar escrituras con una dependencia invalida.');
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve, reject) =>
        server.close(error => error ? reject(error) : resolve())));
    const url = `http://127.0.0.1:${server.address().port}`;
    const rutas = [
        ['/api/radicados?pagina=1&dependencia_id=3', 'GET'],
        ['/api/alertas?pagina=1&dependencia_id=3', 'GET'],
        ['/api/radicados/RAD-H/historial', 'GET'],
        ['/uploads/ajeno.pdf', 'GET'],
        ['/uploads/ajeno.pdf', 'HEAD'],
        ['/api/radicados/RAD-H/estado', 'PUT'],
        ['/api/radicados', 'POST']
    ];
    for (const [dependencia_id, dependencia_nombre] of [
        [undefined, 'Planeacion'], [null, 'Planeacion'], [0, 'Planeacion'],
        [-1, 'Planeacion'], [1.5, 'Planeacion'], ['2', 'Planeacion'],
        [2, null], [2, ''], [999, null]
    ]) {
        usuario = { id: 41, nombre: 'Invalido', rol: 'funcionario', dependencia_id, dependencia_nombre, activo: 1, password: 'hash-de-prueba' };
        for (const [ruta, method] of rutas) {
            const token = crearSesion(usuario.id, usuario.password);
            const respuesta = await fetch(url + ruta, {
                method,
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                ...(method === 'PUT' || method === 'POST'
                    ? { body: JSON.stringify({ estado: 'Respondido' }) } : {})
            });
            assert.equal(respuesta.status, 403, `${method} ${ruta}, dependencia ${dependencia_id}`);
            if (method !== 'HEAD') {
                assert.deepEqual(await respuesta.json(), {
                    success: false, message: 'El usuario no tiene una asignacion de rol y dependencia valida.'
                });
            } else {
                assert.equal(await respuesta.text(), '');
            }
        }
    }
});
