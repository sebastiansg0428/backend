const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PDFDocument } = require('pdf-lib');
process.env.NODE_ENV = 'test';
const uploads = path.join(os.tmpdir(), `feat117-respuesta-${process.pid}`);
process.env.UPLOAD_DIR = uploads;
const pool = require('../db');
const { crearSesion, revocarSesiones } = require('../auth');
const app = require('../server');

const RECHAZO = 'Indica el motivo por el que respondes en nombre de la dependencia (10 a 2.000 caracteres).';
const ADMIN = { id: 7101, nombre: 'Admin fixture', rol: 'administrador', dependencia_id: null, activo: 1, password: 'hash-fixture' };
const FUNCIONARIO = {
    id: 7102, nombre: 'Funcionario fixture', rol: 'funcionario', dependencia_id: 3, dependencia_nombre: 'Planeacion',
    dependencia_activa: 1, activo: 1, password: 'hash-fixture'
};
const EXTERNO = {
    estado: 'Recibido', requiere_respuesta: 1, destino_todas_dependencias: 0, tipo_comunicacion: 'Externa',
    dependencia_destino_id: 3, dependencia_destino: 'Planeacion'
};

test('FEAT-117: el Administrador justifica la respuesta excepcional', async t => {
    await fs.mkdir(path.join(uploads, 'respuestas'), { recursive: true });
    const servidor = app.listen(0, '127.0.0.1');
    await once(servidor, 'listening');
    t.after(async () => {
        await new Promise(resolve => servidor.close(resolve));
        await fs.rm(uploads, { recursive: true, force: true });
    });
    const documento = await PDFDocument.create();
    documento.addPage();
    const pdf = await documento.save();

    async function responder(caso, { actor = ADMIN, radicado = EXTERNO, motivo } = {}) {
        const pasos = [];
        const escrituras = [];
        caso.mock.method(pool, 'execute', async sql => {
            assert.match(sql, /FROM usuarios u/);
            return [[actor]];
        });
        caso.mock.method(pool, 'getConnection', async () => ({
            async beginTransaction() { pasos.push('inicio'); },
            async execute(sql, valores) {
                if (sql.includes('FROM usuarios u')) return [[actor]];
                if (sql.includes('SELECT r.estado')) return [[radicado]];
                if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
                    escrituras.push({ sql, valores });
                    return [{ affectedRows: 1, insertId: 1 }];
                }
                if (sql.includes('SELECT ultimo_numero')) return [[{ ultimo_numero: 0 }]];
                return [[]];
            },
            async commit() { pasos.push('commit'); },
            async rollback() { pasos.push('rollback'); },
            release() { pasos.push('release'); }
        }));
        const form = new FormData();
        form.append('contenido', 'Respuesta institucional ficticia.');
        if (motivo !== undefined) form.append('motivo_excepcion', motivo);
        form.append('archivos', new Blob([pdf], { type: 'application/pdf' }), 'respuesta.pdf');
        const token = crearSesion(actor.id, actor.password);
        caso.after(() => revocarSesiones(actor.id));
        const antes = await fs.readdir(path.join(uploads, 'respuestas'));
        const respuesta = await fetch(`http://127.0.0.1:${servidor.address().port}/api/radicados/RAD-FIXTURE/respuesta`, {
            method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form
        });
        const despues = await fs.readdir(path.join(uploads, 'respuestas'));
        const evento = escrituras.find(({ valores }) => valores?.includes('respuesta_enviada'));
        return {
            status: respuesta.status, cuerpo: await respuesta.json(), pasos, escrituras,
            motivoGuardado: evento?.valores[5], pdfNuevos: despues.length - antes.length
        };
    }

    for (const [nombre, motivo] of [
        ['ausente', undefined], ['en blanco', '            '], ['corto', ' Ausencia '], ['largo', 'x'.repeat(2001)]
    ]) {
        await t.test(`rechaza el motivo ${nombre} sin escribir ni dejar PDF`, async caso => {
            const r = await responder(caso, { motivo });
            assert.equal(r.status, 400);
            assert.deepEqual(r.cuerpo, { success: false, message: RECHAZO });
            assert.deepEqual(r.pasos, ['inicio', 'rollback', 'release']);
            assert.deepEqual(r.escrituras, []);
            assert.equal(r.pdfNuevos, 0);
        });
    }

    await t.test('guarda el motivo en el evento y cuenta cada salto de línea una sola vez', async caso => {
        // multipart convierte cada salto en CRLF; el límite coincide con el del formulario.
        const motivo = `${'x'.repeat(1998)}\ny`;
        const r = await responder(caso, { motivo: `  ${motivo} ` });
        assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
        assert.equal(r.motivoGuardado,
            `Respuesta registrada por el Administrador en nombre de Planeacion. Motivo: ${motivo}`);
        assert.equal(r.pdfNuevos, 1);
    });

    await t.test('ignora el motivo de un funcionario', async caso => {
        const r = await responder(caso, { actor: FUNCIONARIO, motivo: 'Texto que no debe guardarse.' });
        assert.equal(r.status, 201, JSON.stringify(r.cuerpo));
        assert.equal(r.motivoGuardado, 'Respuesta institucional enviada.');
        assert.equal(JSON.stringify(r.escrituras).includes('no debe guardarse'), false);
    });

    for (const [nombre, cambios, status] of [
        ['interno individual', { tipo_comunicacion: 'Interna' }, 403],
        ['informativo', { requiere_respuesta: 0 }, 409],
        ['ya respondido', { estado: 'Respondido' }, 409]
    ]) {
        await t.test(`conserva ${status} en ${nombre}, sin pedir motivo`, async caso => {
            const r = await responder(caso, { radicado: { ...EXTERNO, ...cambios } });
            assert.equal(r.status, status);
            assert.notEqual(r.cuerpo.message, RECHAZO);
            assert.deepEqual(r.escrituras, []);
        });
    }
});
