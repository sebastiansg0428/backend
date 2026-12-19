const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { PDFDocument } = require('pdf-lib');
process.env.NODE_ENV = 'test';
const uploadServidor = path.join(os.tmpdir(), `sec111-respuesta-${process.pid}`);
process.env.UPLOAD_DIR = uploadServidor;
const pool = require('../db');
const { revalidarCuentaParaCommit, crearSesion, revocarSesiones } = require('../auth');
const appServidor = require('../server');
const { crearRouterEntregas } = require('../entregas-respuesta');
const { crearRouterInternas } = require('../respuestas-internas');
const { router: routerTraslados } = require('../traslados');

const MENSAJE = 'La cuenta o su dependencia ya no esta activa.';

async function servir(t, app) {
    const servidor = app.listen(0, '127.0.0.1');
    await once(servidor, 'listening');
    t.after(() => new Promise(resolve => servidor.close(resolve)));
    return `http://127.0.0.1:${servidor.address().port}`;
}

function conexionRechazo({ filas, pasos, escrituras, anteriores = () => null }) {
    return {
        async query(sql) { pasos.push(sql); },
        async beginTransaction() { pasos.push('inicio'); },
        async execute(sql, valores = []) {
            pasos.push(sql);
            if (sql.includes('FROM usuarios u')) {
                assert.match(sql, /FOR UPDATE/);
                return [filas];
            }
            const previa = anteriores(sql, valores);
            if (previa) return previa;
            if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
                escrituras.push({ sql, valores });
                return [{ affectedRows: 1, insertId: 1 }];
            }
            throw new Error(`Consulta inesperada: ${sql}`);
        },
        async rollback() { pasos.push('rollback'); },
        async commit() {
            pasos.push('commit');
            throw new Error('No debe confirmar una operación rechazada.');
        },
        release() { pasos.push('release'); },
        destroy() { pasos.push('destroy'); }
    };
}

function sinEscrituras(pasos, escrituras) {
    assert.ok(pasos.includes('rollback'));
    assert.equal(pasos.includes('commit'), false);
    assert.equal(escrituras.length, 0);
}

function metadataEntregas(sql, valores = []) {
    if (sql.includes("TABLE_NAME IN ('registros_entrega_respuesta'")) return [[{ n: 2 }]];
    if (sql.includes("TABLE_NAME IN ('entregas_confirmacion'")) return [[
        { TABLE_NAME: 'entregas_confirmacion', ENGINE: 'InnoDB', TABLE_COLLATION: 'utf8mb4_unicode_ci' },
        { TABLE_NAME: 'documentos_entrega_origen', ENGINE: 'InnoDB', TABLE_COLLATION: 'utf8mb4_unicode_ci' },
    ]];
    if (sql.includes("TABLE_NAME='entregas_fecha_real'")) {
        if (sql.includes('information_schema.TABLES')) return [[{ ENGINE: 'InnoDB', TABLE_COLLATION: 'utf8mb4_unicode_ci' }]];
        if (sql.includes('information_schema.COLUMNS')) return [[
            { COLUMN_NAME: 'registro_id', COLUMN_TYPE: 'bigint unsigned', IS_NULLABLE: 'NO', EXTRA: '' },
            { COLUMN_NAME: 'justificacion_fecha_anterior', COLUMN_TYPE: 'varchar(2000)', IS_NULLABLE: 'YES', EXTRA: '' },
        ]];
        if (sql.includes('information_schema.STATISTICS')) return [[{ COLUMN_NAME: 'registro_id' }]];
        return [[{ CONSTRAINT_NAME: 'fk_fecha_real_entrega', COLUMN_NAME: 'registro_id',
            REFERENCED_TABLE_NAME: 'registros_entrega_respuesta', REFERENCED_COLUMN_NAME: 'id',
            REFERENCED_TABLE_SCHEMA: 'fixture', base: 'fixture', UPDATE_RULE: 'RESTRICT', DELETE_RULE: 'RESTRICT' }]];
    }
    if (sql.includes("INDEX_NAME='idx_entrega_fecha'")) return [[
        'respuesta_id', 'fecha_actuacion_utc', 'id'
    ].map(COLUMN_NAME => ({ COLUMN_NAME, NON_UNIQUE: 1 }))];
    const tabla = valores[0];
    const origen = tabla === 'documentos_entrega_origen';
    const campo = origen ? 'evidencia_id' : 'registro_id';
    if (sql.includes('information_schema.COLUMNS')) return [[
        { COLUMN_NAME: campo, COLUMN_TYPE: 'bigint unsigned', IS_NULLABLE: 'NO', EXTRA: '' },
        ...(origen ? [{ COLUMN_NAME: 'origen', COLUMN_TYPE: "enum('documento_respuesta','evidencia_adicional')", IS_NULLABLE: 'NO', EXTRA: '' }] : []),
    ]];
    if (sql.includes('information_schema.STATISTICS')) return [[{ COLUMN_NAME: campo }]];
    if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return [[{
        CONSTRAINT_NAME: origen ? 'fk_origen_evidencia' : 'fk_confirmacion_entrega', COLUMN_NAME: campo,
        REFERENCED_TABLE_NAME: origen ? 'evidencias_entrega' : 'registros_entrega_respuesta',
        REFERENCED_COLUMN_NAME: 'id', REFERENCED_TABLE_SCHEMA: 'fixture', base: 'fixture',
        UPDATE_RULE: 'RESTRICT', DELETE_RULE: 'RESTRICT',
    }]];
    throw new Error(`Metadata inesperada: ${sql}`);
}

function metadataInternas(sql) {
    if (sql.includes("TABLE_NAME='recepciones_internas'") && sql.includes('information_schema.TABLES')) {
        return [[{ ENGINE: 'InnoDB', TABLE_COLLATION: 'utf8mb4_unicode_ci' }]];
    }
    if (sql.includes("TABLE_NAME='recepciones_internas'") && sql.includes('information_schema.COLUMNS')) {
        return [[
            { COLUMN_NAME: 'id', COLUMN_TYPE: 'bigint unsigned', IS_NULLABLE: 'NO', EXTRA: 'auto_increment' },
            { COLUMN_NAME: 'respuesta_id', COLUMN_TYPE: 'int', IS_NULLABLE: 'NO', EXTRA: '' },
            { COLUMN_NAME: 'dependencia_origen_id', COLUMN_TYPE: 'int', IS_NULLABLE: 'NO', EXTRA: '' },
            { COLUMN_NAME: 'historica', COLUMN_TYPE: 'tinyint(1)', IS_NULLABLE: 'NO', EXTRA: '' },
            { COLUMN_NAME: 'disponible_en_utc', COLUMN_TYPE: 'datetime(6)', IS_NULLABLE: 'YES', EXTRA: '' },
            { COLUMN_NAME: 'primera_apertura_utc', COLUMN_TYPE: 'datetime(6)', IS_NULLABLE: 'YES', EXTRA: '' },
            { COLUMN_NAME: 'actor_id', COLUMN_TYPE: 'int', IS_NULLABLE: 'YES', EXTRA: '' },
            { COLUMN_NAME: 'actor_nombre', COLUMN_TYPE: 'varchar(150)', IS_NULLABLE: 'YES', EXTRA: '' },
        ]];
    }
    if (sql.includes("TABLE_NAME='recepciones_internas'") && sql.includes('information_schema.STATISTICS')) {
        return [[
            { INDEX_NAME: 'PRIMARY', NON_UNIQUE: 0, COLUMN_NAME: 'id' },
            { INDEX_NAME: 'uq_recepcion_respuesta', NON_UNIQUE: 0, COLUMN_NAME: 'respuesta_id' },
            { INDEX_NAME: 'idx_recepcion_origen', NON_UNIQUE: 1, COLUMN_NAME: 'dependencia_origen_id' },
            { INDEX_NAME: 'idx_recepcion_origen', NON_UNIQUE: 1, COLUMN_NAME: 'id' },
        ]];
    }
    if (sql.includes("TABLE_NAME='recepciones_internas'") && sql.includes('information_schema.KEY_COLUMN_USAGE')) {
        return [[
            'respuesta_id', 'dependencia_origen_id', 'actor_id'
        ].map(COLUMN_NAME => ({
            COLUMN_NAME, REFERENCED_TABLE_NAME: COLUMN_NAME === 'respuesta_id'
                ? 'respuestas_radicado' : COLUMN_NAME === 'actor_id' ? 'usuarios' : 'dependencias',
            REFERENCED_COLUMN_NAME: 'id', REFERENCED_TABLE_SCHEMA: 'fixture', base: 'fixture',
            UPDATE_RULE: 'RESTRICT', DELETE_RULE: 'RESTRICT'
        }))];
    }
    if (sql.includes('COUNT(*) AS n')) return [[{ n: 0 }]];
    throw new Error(`Metadata inesperada: ${sql}`);
}

test('SEC-111: la revalidación central rechaza cuenta inactiva, rol inválido y dependencia inactiva', async t => {
    const base = { id: 7001, activo: 1, rol: 'funcionario', dependencia_id: 3,
        dependencia_nombre: 'Origen', dependencia_activa: 1 };
    const pasos = [];
    assert.equal(await revalidarCuentaParaCommit(conexionRechazo({ filas: [base], pasos }), 7001), true);
    assert.equal(pasos.filter(sql => sql.includes('FROM usuarios u')).length, 1);

    for (const filas of [
        [{ ...base, activo: 0 }],
        [{ ...base, rol: 'funcionario', dependencia_id: null }],
        [{ ...base, dependencia_activa: 0 }]
    ]) {
        const revisados = [];
        const conexion = conexionRechazo({ filas, pasos: revisados });
        assert.equal(await revalidarCuentaParaCommit(conexion, 7001), false);
        assert.equal(revisados.some(sql => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)), false);
    }
});

test('SEC-111: una entrega multipart no se confirma ni deja temporales si se revoca el actor', async t => {
    const actor = { id: 7002, nombre: 'Ventanilla fixture', rol: 'ventanilla', dependencia_id: null, activo: 1 };
    const pasos = [];
    const escrituras = [];
    const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sec111-entregas-'));
    t.after(() => fs.rm(uploadDir, { recursive: true, force: true }));
    t.mock.method(pool, 'query', async (sql, valores) => metadataEntregas(sql, valores));
    t.mock.method(pool, 'execute', async sql => {
        if (sql.includes('FROM usuarios u')) return [[actor]];
        if (sql.includes('SELECT r.id FROM radicados')) return [[{ id: 1 }]];
        if (sql.includes('SELECT destino_todas_dependencias')) return [[{
            destino_todas_dependencias: 0, tipo_comunicacion: 'Externa',
            requiere_respuesta: 1, dependencia_responsable_id: null
        }]];
        throw new Error(`Consulta inesperada: ${sql}`);
    });
    t.mock.method(pool, 'getConnection', async () => conexionRechazo({
        filas: [{ ...actor, activo: 0 }], pasos, escrituras
    }));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.usuario = actor; next(); });
    app.use('/api', crearRouterEntregas(uploadDir));
    const base = await servir(t, app);
    const documento = await PDFDocument.create();
    documento.addPage();
    const pdf = Buffer.from(await documento.save());
    const datos = {
        version: '3', clave: randomUUID(), canal: 'presencial', resultado: 'enviado',
        destinatario: 'Persona fixture', destino: 'Sede fixture', observaciones: '',
        fecha_actuacion: '2026-01-05T10:00:00', documentos_respuesta: '[]',
        justificacion_fecha_anterior: ''
    };
    const form = new FormData();
    Object.entries(datos).forEach(([clave, valor]) => form.append(clave, valor));
    form.append('archivos', new Blob([pdf], { type: 'application/pdf' }), 'evidencia.pdf');
    const respuesta = await fetch(`${base}/api/radicados/RAD-FIXTURE/entregas`, { method: 'POST', body: form });
    assert.equal(respuesta.status, 403);
    assert.deepEqual(await respuesta.json(), { success: false, message: MENSAJE });
    sinEscrituras(pasos, escrituras);
    const carpeta = path.join(uploadDir, 'entregas');
    const restantes = await fs.readdir(carpeta).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    assert.deepEqual(restantes, []);
});

test('SEC-111: una respuesta multipart real devuelve 403, revierte y limpia el PDF', async t => {
    const actor = {
        id: 7007, nombre: 'Funcionario fixture', email: 'funcionario@example.test',
        rol: 'funcionario', dependencia_id: 3, dependencia_nombre: 'Planeacion',
        activo: 1, dependencia_activa: 1, password: 'hash-fixture'
    };
    const token = crearSesion(actor.id, actor.password);
    const pasos = [];
    const escrituras = [];
    await fs.rm(uploadServidor, { recursive: true, force: true });
    await fs.mkdir(path.join(uploadServidor, 'respuestas'), { recursive: true });
    t.after(async () => {
        revocarSesiones(actor.id);
        await fs.rm(uploadServidor, { recursive: true, force: true });
    });
    t.mock.method(pool, 'execute', async sql => {
        if (sql.includes('FROM usuarios u')) {
            return [[actor]];
        }
        throw new Error(`Consulta inesperada fuera de la transacción: ${sql}`);
    });
    t.mock.method(pool, 'getConnection', async () => ({
        async beginTransaction() { pasos.push('inicio'); },
        async execute(sql) {
            pasos.push(sql);
            if (sql.includes('FROM usuarios u')) {
                return [[{ ...actor, activo: 0 }]];
            }
            if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
                escrituras.push(sql);
                return [{ affectedRows: 1, insertId: 1 }];
            }
            throw new Error(`Consulta inesperada después de revalidar: ${sql}`);
        },
        async rollback() { pasos.push('rollback'); },
        async commit() { pasos.push('commit'); },
        release() { pasos.push('release'); }
    }));

    const servidor = appServidor.listen(0, '127.0.0.1');
    await once(servidor, 'listening');
    t.after(() => new Promise((resolve, reject) =>
        servidor.close(error => error ? reject(error) : resolve())));
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const form = new FormData();
    form.append('contenido', 'Respuesta institucional de prueba con longitud suficiente.');
    form.append('plantilla', '');
    form.append('archivos', new Blob([Buffer.from(await pdf.save())], { type: 'application/pdf' }), 'respuesta.pdf');
    const respuesta = await fetch(
        `http://127.0.0.1:${servidor.address().port}/api/radicados/RAD-FIXTURE/respuesta`,
        { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form }
    );

    assert.equal(respuesta.status, 403);
    assert.deepEqual(await respuesta.json(), { success: false, message: MENSAJE });
    assert.ok(pasos.includes('inicio'));
    assert.ok(pasos.includes('rollback'));
    assert.equal(pasos.includes('commit'), false);
    assert.deepEqual(escrituras, []);
    assert.deepEqual(await fs.readdir(path.join(uploadServidor, 'respuestas')), []);
});

test('SEC-111: la anulación de entrega revierte sin escribir si la cuenta fue revocada', async t => {
    const actor = { id: 7003, nombre: 'Ventanilla fixture', rol: 'ventanilla', dependencia_id: null, activo: 1 };
    const pasos = [];
    const escrituras = [];
    t.mock.method(pool, 'query', async (sql, valores) => metadataEntregas(sql, valores));
    t.mock.method(pool, 'execute', async sql => {
        if (sql.includes('FROM usuarios u')) return [[actor]];
        if (sql.includes('SELECT r.id FROM radicados')) return [[{ id: 1 }]];
        if (sql.includes('SELECT destino_todas_dependencias')) return [[{
            destino_todas_dependencias: 0, tipo_comunicacion: 'Externa',
            requiere_respuesta: 1, dependencia_responsable_id: null
        }]];
        throw new Error(`Consulta inesperada: ${sql}`);
    });
    t.mock.method(pool, 'getConnection', async () => conexionRechazo({
        filas: [{ ...actor, activo: 0 }], pasos, escrituras
    }));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.usuario = actor; next(); });
    app.use('/api', crearRouterEntregas(path.join(os.tmpdir(), 'sec111-anulacion')));
    const base = await servir(t, app);
    const respuesta = await fetch(`${base}/api/radicados/RAD-FIXTURE/entregas/1/anulacion`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'Motivo de prueba con longitud suficiente.' })
    });
    assert.equal(respuesta.status, 403);
    assert.deepEqual(await respuesta.json(), { success: false, message: MENSAJE });
    sinEscrituras(pasos, escrituras);
});

test('SEC-111: la apertura interna no marca entrega si la dependencia quedó inactiva', async t => {
    const actor = { id: 7004, nombre: 'Funcionario fixture', rol: 'funcionario', dependencia_id: 3 };
    const pasos = [];
    const escrituras = [];
    t.mock.method(pool, 'query', async sql => metadataInternas(sql));
    t.mock.method(pool, 'getConnection', async () => conexionRechazo({
        filas: [{ ...actor, activo: 1, dependencia_nombre: 'Origen', dependencia_activa: 0 }],
        pasos, escrituras
    }));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.usuario = actor; next(); });
    app.use('/api', crearRouterInternas(path.join(os.tmpdir(), 'sec111-internas')));
    const base = await servir(t, app);
    const respuesta = await fetch(`${base}/api/respuestas-internas/1/apertura`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    assert.equal(respuesta.status, 403);
    assert.deepEqual(await respuesta.json(), { success: false, message: MENSAJE });
    sinEscrituras(pasos, escrituras);
});

test('SEC-111: la solicitud de traslado no bloquea el radicado si el rol cambió', async t => {
    const actor = { id: 7005, nombre: 'Funcionario fixture', rol: 'funcionario', dependencia_id: 3 };
    const pasos = [];
    const escrituras = [];
    t.mock.method(pool, 'getConnection', async () => conexionRechazo({
        filas: [{ ...actor, activo: 1, rol: 'funcionario', dependencia_id: null }],
        pasos, escrituras
    }));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.usuario = actor; next(); });
    app.use('/api', routerTraslados);
    const base = await servir(t, app);
    const respuesta = await fetch(`${base}/api/radicados/RAD-FIXTURE/traslados`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clave_solicitud: randomUUID(), destino_sugerido_id: 4,
            motivo: 'Revisar competencia de prueba.' })
    });
    assert.equal(respuesta.status, 403);
    assert.deepEqual(await respuesta.json(), { success: false, message: MENSAJE });
    sinEscrituras(pasos, escrituras);
    assert.equal(pasos.some(sql => sql.includes('FROM radicados WHERE')), false);
});

test('SEC-111: la decisión mantiene el orden de bloqueos y revierte si se revocó el decisor', async t => {
    const actor = { id: 7006, nombre: 'Ventanilla fixture', rol: 'ventanilla', dependencia_id: null };
    const pasos = [];
    const escrituras = [];
    t.mock.method(pool, 'getConnection', async () => conexionRechazo({
        filas: [{ ...actor, activo: 0 }], pasos, escrituras,
        anteriores: (sql, valores) => {
            if (sql.includes('FROM solicitudes_traslado WHERE id = ?') && !sql.includes('FOR UPDATE')) {
                return [[{ numero_radicado: 'RAD-FIXTURE', origen_id: 3 }]];
            }
            if (sql.includes('SELECT id FROM dependencias WHERE id = ? FOR UPDATE')) {
                return [[{ id: valores[0] }]];
            }
            return null;
        }
    }));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.usuario = actor; next(); });
    app.use('/api', routerTraslados);
    const base = await servir(t, app);
    const respuesta = await fetch(`${base}/api/traslados/1/decision`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'aprobada', destino_id: 4, motivo: 'Decisión central justificada.' })
    });
    assert.equal(respuesta.status, 403);
    assert.deepEqual(await respuesta.json(), { success: false, message: MENSAJE });
    sinEscrituras(pasos, escrituras);
    const indiceDependencias = pasos.findIndex(sql => sql.includes('SELECT id FROM dependencias WHERE id = ? FOR UPDATE'));
    const indiceUsuario = pasos.findIndex(sql => sql.includes('FROM usuarios u'));
    assert.ok(indiceDependencias >= 0 && indiceDependencias < indiceUsuario);
    assert.equal(pasos.some(sql => sql.includes('FROM radicados WHERE')), false);
});
