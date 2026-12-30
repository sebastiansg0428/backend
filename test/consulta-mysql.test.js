const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');

const habilitada = process.env.TEST_CONSULTA_MYSQL === '1';

test('HTTP y MySQL aislados: paginas, permisos, PDFs, respuesta, Enterado y globales', {
    skip: !habilitada
}, async t => {
    const entorno = await crearEntornoMysql(t, 'consulta');
    const pool = require('../db');
    entorno.registrarPool(pool);
    await require('../migrations/031_responsable_global_externo').migrar(pool, { aplicar: true });
    await require('../migrations/036_numero_radicado_respuesta').migrar(pool, { aplicar: true });
    assert.equal(await require('../migrations/035_portal_esquema_compatible').verificar(pool), true);
    const [[baseActual]] = await pool.execute('SELECT DATABASE() AS nombre');
    assert.equal(baseActual.nombre, entorno.nombre);
    await pool.execute(`ALTER TABLE radicados
        MODIFY estado VARCHAR(30) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci
        NOT NULL DEFAULT 'Recibido'`);
    await pool.execute(`ALTER TABLE radicado_dependencias
        MODIFY estado VARCHAR(30) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin
        NOT NULL DEFAULT 'Recibido'`);
    const app = require('../server');
    const { crearSesion, revocarSesiones, hashPassword } = require('../auth');
    const { agregarDias, obtenerFechaLocal } = require('../semaforo');
    const { PDFDocument } = require('pdf-lib');
    const prefijo = `CONSULTA-${randomUUID()}`;
    const dependencias = [];
    const usuarios = [];
    const numeros = [];
    let tipo;
    let termino;
    t.after(async () => {
        for (const id of usuarios) revocarSesiones(id);
    });
    for (const letra of ['A', 'B']) {
        const [resultado] = await pool.execute('INSERT INTO dependencias(nombre, activo) VALUES (?, 1)', [`${prefijo}-${letra}`]);
        dependencias.push(resultado.insertId);
    }
    const password = await hashPassword(`Fixture!9a-${randomUUID()}`);
    const tokens = [];
    for (const [rol, dependencia] of [
        ['administrador', null], ['ventanilla', null],
        ['funcionario', dependencias[0]], ['funcionario', dependencias[1]]
    ]) {
        const [resultado] = await pool.execute(
            'INSERT INTO usuarios(nombre, email, password, rol, dependencia_id, activo) VALUES (?, ?, ?, ?, ?, 1)',
            ['Usuario ficticio', `${randomUUID()}@example.test`, password, rol, dependencia]);
        usuarios.push(resultado.insertId);
        tokens.push(crearSesion(resultado.insertId, password));
    }
    const [tipoCreado] = await pool.execute(
        `INSERT INTO tipos_tramite(codigo, nombre, categoria_general, requiere_respuesta)
         VALUES (?, ?, 'peticion_general', 1)`, [randomUUID(), prefijo]);
    tipo = tipoCreado.insertId;
    const [terminoCreado] = await pool.execute(
        `INSERT INTO terminos_legales(tipo_tramite_id, dias, tipo_dias, fundamento_legal, vigente_desde)
         VALUES (?, 15, 'habiles', 'Regla ficticia de prueba', '2000-01-01')`, [tipo]);
    termino = terminoCreado.insertId;
    const hoy = obtenerFechaLocal(new Date(), 'hoy');
    const futuro = agregarDias(hoy, 50);
    async function insertar(numero, dependencia, global = false, sinRespuesta = false, limite = futuro, estado = 'Recibido', legacy = false) {
        await pool.execute(
            `INSERT INTO radicados(numero_radicado, tipo_documento, tipo_comunicacion, tiempo_de_respuesta,
                remitente_nombre, remitente_documento, remitente_telefono, dependencia_destino, dependencia_destino_id,
                asunto_documento, usuario_recibe, estado, fecha_creacion, fecha_hora_recepcion,
                destino_todas_dependencias, requiere_respuesta)
             VALUES (?, 'Solicitud', 'Externa', '1 dia calendario', 'Persona ficticia', '000000', '0000000000',
                'Oficina ficticia', ?, 'Asunto ficticio', 'Ventanilla ficticia', ?, '2000-01-01', ?, ?, ?)`,
            [numero, dependencia, estado, `${hoy} 08:00:00`, global ? 1 : 0, sinRespuesta ? 0 : 1]);
        numeros.push(numero);
        if (!legacy && !sinRespuesta) await pool.execute(
            `INSERT INTO radicado_terminos(numero_radicado, tipo_tramite_id, termino_legal_id,
                fecha_recepcion, termino_dias_aplicado, tipo_dias_aplicado, fundamento_legal_aplicado,
                fecha_limite_inicial, fecha_limite_actual, fecha_respuesta)
             VALUES (?, ?, ?, '2000-01-01', 15, 'habiles', 'Regla ficticia', '2000-01-20', ?, ?)`,
            [numero, tipo, termino, limite, estado === 'Respondido' ? `${hoy} 09:00:00` : null]);
    }
    for (let i = 0; i < 30; i++) {
        await insertar(`${prefijo}-${String(i).padStart(2, '0')}`, dependencias[0], false, i === 6,
            i === 1 ? '2000-01-20' : i === 2 ? agregarDias(hoy, 3) : futuro,
            i === 4 ? '  rEsPoNdIdO  ' : 'Recibido', i === 0);
    }
    await insertar(`${prefijo}-B`, dependencias[1]);
    const global = `${prefijo}-G`;
    await insertar(global, null, true, false, '2000-01-20');
    const asignaciones = [];
    for (const [indice, dependencia] of dependencias.entries()) {
        const [resultado] = await pool.execute(
            `INSERT INTO radicado_dependencias(numero_radicado, dependencia_id, estado, fecha_respuesta)
             VALUES (?, ?, ?, ?)`,
            [global, dependencia, indice === 0 ? '  rEsPoNdIdO  ' : 'Recibido',
                indice === 0 ? `${hoy} 09:00:00` : null]);
        asignaciones.push(resultado.insertId);
    }
    await pool.execute(
        'UPDATE radicados SET dependencia_responsable_id = ? WHERE numero_radicado = ?',
        [dependencias[1], global]
    );
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const bytes = await pdf.save();
    const nombreArchivo = `${randomUUID()}.pdf`;
    const archivo = path.join(entorno.uploads, nombreArchivo);
    await fs.writeFile(archivo, bytes);
    const globalNombreArchivo = `${randomUUID()}.pdf`;
    await fs.writeFile(path.join(entorno.uploads, globalNombreArchivo), bytes);
    const informativoNombreArchivo = `${randomUUID()}.pdf`;
    await fs.writeFile(path.join(entorno.uploads, informativoNombreArchivo), bytes);
    await pool.execute(
        `INSERT INTO documentos_radicado(numero_radicado, nombre_archivo, ruta_archivo, tipo_mime, tamano_bytes)
         VALUES (?, 'fixture.pdf', ?, 'application/pdf', ?)`, [numeros[2], nombreArchivo, bytes.length]);
    await pool.execute(
        `INSERT INTO documentos_radicado(numero_radicado, nombre_archivo, ruta_archivo, tipo_mime, tamano_bytes)
          VALUES (?, 'global-fixture.pdf', ?, 'application/pdf', ?)`, [global, globalNombreArchivo, bytes.length]);
    await pool.execute(
        `INSERT INTO documentos_radicado(numero_radicado, nombre_archivo, ruta_archivo, tipo_mime, tamano_bytes)
          VALUES (?, 'informativo-fixture.pdf', ?, 'application/pdf', ?)`, [numeros[6], informativoNombreArchivo, bytes.length]);
    const server = app.listen(0, '127.0.0.1');
    entorno.registrarServidor(server);
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    const solicitar = (indice, ruta, opciones = {}) => fetch(url + ruta, {
        ...opciones, headers: { ...opciones.headers, Authorization: `Bearer ${tokens[indice]}` }
    });
    const seguimientoAdministrador = await (await solicitar(0, `/api/radicados/${global}/seguimiento-global`)).json();
    assert.equal(seguimientoAdministrador.asignaciones.length, 2);
    assert.equal(seguimientoAdministrador.resumen.alcance, 'global');
    const seguimientoVentanilla = await (await solicitar(1, `/api/radicados/${global}/seguimiento-global`)).json();
    assert.equal(seguimientoVentanilla.asignaciones.length, 2);
    assert.equal(seguimientoVentanilla.resumen.alcance, 'global');
    const seguimientoResponsable = await (await solicitar(3, `/api/radicados/${global}/seguimiento-global`)).json();
    assert.equal(seguimientoResponsable.asignaciones.length, 1);
    assert.equal(seguimientoResponsable.asignaciones[0].radicado_dependencia_id, asignaciones[1]);
    assert.equal(seguimientoResponsable.contenido_respuesta_visible, true);
    const seguimientoAjeno = await (await solicitar(2, `/api/radicados/${global}/seguimiento-global`)).json();
    assert.equal(seguimientoAjeno.asignaciones.length, 1);
    assert.equal(seguimientoAjeno.asignaciones[0].radicado_dependencia_id, asignaciones[0]);
    assert.equal(seguimientoAjeno.resumen.alcance, 'propio');
    assert.equal(seguimientoAjeno.contenido_respuesta_visible, false);
    assert.equal('dependencia_responsable_id' in seguimientoAjeno.radicado, false);
    const consulta = async (indice, extra = '') => {
        const respuesta = await solicitar(indice, `/api/radicados?pagina=1&busqueda=${prefijo}${extra}`);
        assert.equal(respuesta.status, 200);
        return respuesta.json();
    };
    for (const indice of [0, 1, 2, 3]) {
        const resultado = await consulta(indice);
        assert.equal(resultado.total, indice < 2 ? 33 : indice === 2 ? 31 : 2);
        assert.equal(resultado.radicados.length, Math.min(25, resultado.total));
        if (indice === 2) assert.ok(resultado.radicados.every(r =>
            r.dependencia_destino_id === dependencias[0] || r.seguimiento_dependencia_id === dependencias[0]));
    }
    const primera = await consulta(0);
    const segundaRespuesta = await solicitar(0, `/api/radicados?pagina=2&busqueda=${prefijo}`);
    const segunda = await segundaRespuesta.json();
    const claves = rows => rows.map(r => `${r.numero_radicado}:${r.radicado_dependencia_id || 0}`);
    assert.equal(new Set([...claves(primera.radicados), ...claves(segunda.radicados)]).size, 33);
    assert.equal((await consulta(0, '&hoy=1')).total, 33);
    assert.equal((await consulta(0, '&tipo_comunicacion=interna')).total, 0);
    assert.equal((await consulta(2, '&criticos=1')).total, 3);
    assert.equal((await consulta(3, '&criticos=1')).total, 1);
    assert.equal((await solicitar(2, `/api/alertas?pagina=1&dependencia_id=${dependencias[1]}`)).status, 403);
    const alertas = await (await solicitar(2, `/api/alertas?pagina=1&dependencia_id=${dependencias[0]}`)).json();
    assert.equal(alertas.total, 3);
    // SEC-112: la vista agrupada paginada en SQL coincide con una sola página completa.
    const agrupada = async (pagina, limite) => {
        const respuesta = await solicitar(0,
            `/api/radicados?pagina=${pagina}&limite=${limite}&presentacion=agrupada&busqueda=${prefijo}`);
        assert.equal(respuesta.status, 200);
        return respuesta.json();
    };
    const agrupadaCompleta = await agrupada(1, 100);
    assert.equal(agrupadaCompleta.total, 32);
    assert.equal(agrupadaCompleta.radicados.length, 32);
    assert.equal(new Set(agrupadaCompleta.radicados.map(r => r.numero_radicado)).size, 32);
    assert.equal(agrupadaCompleta.radicados.find(r => r.numero_radicado === global).asignaciones.length, 2);
    const agrupadaPorPaginas = [];
    for (let pagina = 1; pagina <= 7; pagina++) {
        const parcial = await agrupada(pagina, 5);
        assert.equal(parcial.total, 32);
        assert.equal(parcial.paginas, 7);
        assert.equal(parcial.has_more, pagina < 7);
        agrupadaPorPaginas.push(...parcial.radicados);
    }
    assert.deepEqual(agrupadaPorPaginas, agrupadaCompleta.radicados);
    // FIX-113: con sus dos dependencias pendientes, el global cuenta y aparece una vez.
    await pool.execute(
        "UPDATE radicado_dependencias SET estado = 'Recibido', fecha_respuesta = NULL WHERE id = ?",
        [asignaciones[0]]);
    const criticosAgrupados = async (extra, pagina = 1, limite = 100) => {
        const respuesta = await solicitar(0,
            `/api/radicados?pagina=${pagina}&limite=${limite}&presentacion=agrupada${extra}`);
        assert.equal(respuesta.status, 200);
        return respuesta.json();
    };
    assert.deepEqual((await criticosAgrupados('')).resumen, { total: 32, hoy: 32, criticos: 4, por_vencer: 1, vencidos: 3 });
    // FEAT-118: el dashboard y su enlace «Ver radicados» cuentan los mismos radicados.
    const totalDashboard = async filtros => {
        const respuesta = await solicitar(0, `/api/dashboard/indicadores?desde=${hoy}&hasta=${hoy}${filtros}`);
        assert.equal(respuesta.status, 200);
        const { indicadores, distribuciones } = await respuesta.json();
        for (const lista of Object.values(distribuciones)) {
            assert.equal(lista.reduce((suma, { valor }) => suma + valor, 0), indicadores.total);
        }
        return indicadores.total;
    };
    for (const [dependencia, tipo, esperado] of [
        ['', '', 32], [dependencias[0], '', 31], [dependencias[1], '', 2],
        [dependencias[1], 'externa', 2], [dependencias[0], 'interna', 0]
    ]) {
        assert.equal(await totalDashboard(`&dependencia_id=${dependencia}&tipo_comunicacion=${tipo}`), esperado);
        const listado = await criticosAgrupados(`&desde=${hoy}&hasta=${hoy}&tipo_comunicacion=${tipo}` +
            (dependencia ? `&alcance_dependencia=recibidos&dependencia_busqueda_id=${dependencia}` : ''));
        assert.equal(listado.total, esperado);
    }
    // El funcionario cuenta en su bandeja los mismos radicados que el dashboard de su dependencia.
    for (const [indice, dependencia] of [[2, dependencias[0]], [3, dependencias[1]]]) {
        const bandeja = await solicitar(indice, `/api/radicados?pagina=1&desde=${hoy}&hasta=${hoy}`);
        assert.equal(bandeja.status, 200);
        assert.equal((await bandeja.json()).total, await totalDashboard(`&dependencia_id=${dependencia}`));
    }
    // El Excel nombra la dependencia filtrada, aunque también traiga radicados globales.
    const excel = await solicitar(0,
        `/api/dashboard/exportar.xlsx?desde=${hoy}&hasta=${hoy}&dependencia_id=${dependencias[1]}`);
    assert.equal(excel.status, 200);
    const libro = new (require('exceljs').Workbook)();
    await libro.xlsx.load(Buffer.from(await excel.arrayBuffer()));
    assert.equal(libro.getWorksheet('Informe ejecutivo').getCell('B4').value,
        `Dependencia: ${prefijo}-B (incluye los enviados a todas las dependencias)`);
    assert.equal(libro.getWorksheet('Radicados').rowCount, 4);
    assert.ok(libro.getWorksheet('Alertas').getCell('D3').value instanceof Date);
    assert.equal((await solicitar(0, '/api/dashboard/indicadores?dependencia_id=0')).status, 400);
    assert.equal((await solicitar(1, '/api/dashboard/indicadores')).status, 403);
    const criticosCompletos = await criticosAgrupados('&criticos=1');
    assert.deepEqual(criticosCompletos.resumen, { total: 32, hoy: 32, criticos: 4, por_vencer: 1, vencidos: 3 });
    assert.equal(criticosCompletos.total, 4);
    assert.equal(new Set(criticosCompletos.radicados.map(r => r.numero_radicado)).size, 4);
    const globalCritico = criticosCompletos.radicados.find(r => r.numero_radicado === global);
    assert.equal(globalCritico.asignaciones.length, 2);
    const criticosPorPaginas = [];
    for (let pagina = 1; pagina <= 4; pagina++) {
        const parcial = await criticosAgrupados('&criticos=1', pagina, 1);
        assert.equal(parcial.paginas, 4);
        assert.equal(parcial.has_more, pagina < 4);
        criticosPorPaginas.push(...parcial.radicados);
    }
    assert.deepEqual(criticosPorPaginas, criticosCompletos.radicados);
    // El radicado heredado (numeros[0]) también vence: su plazo parte de fecha_creacion, en 2000.
    const alertaGlobal = async indice => {
        const respuesta = await solicitar(indice,
            `/api/alertas?pagina=1&limite=100&dependencia_id=${dependencias[0]}`);
        assert.equal(respuesta.status, 200);
        return (await respuesta.json()).alertas.some(r => r.numero_radicado === global);
    };
    // Sin respuesta de la responsable, la dependencia pendiente sigue alertada.
    for (const indice of [0, 1, 2]) assert.equal(await alertaGlobal(indice), true);
    const vencidosAgrupados = await criticosAgrupados('&indicador=vencidos');
    assert.equal(vencidosAgrupados.total, 3);
    assert.deepEqual(vencidosAgrupados.resumen, criticosCompletos.resumen);
    assert.equal((await criticosAgrupados('&indicador=por_vencer')).total, 1);
    // FEAT-114: sin respuesta de la responsable, el funcionario conserva el vencido.
    const vencidoFuncionario = async () => {
        const resultado = await consulta(2, '&indicador=vencidos');
        assert.equal(resultado.resumen.vencidos, resultado.total);
        assert.equal(resultado.resumen.por_vencer + resultado.resumen.vencidos, resultado.resumen.criticos);
        return resultado.radicados.some(r => r.numero_radicado === global);
    };
    assert.equal(await vencidoFuncionario(), true);
    assert.deepEqual(vencidosAgrupados.radicados.map(r => r.numero_radicado).sort(),
        [numeros[0], numeros[1], global].sort());
    assert.equal((await criticosAgrupados(`&busqueda=${numeros[1]}`)).resumen.total, 32);
    await pool.execute(
        'UPDATE radicado_dependencias SET estado = ?, fecha_respuesta = ? WHERE id = ?',
        ['  rEsPoNdIdO  ', `${hoy} 09:00:00`, asignaciones[0]]);
    // SEC-112: la corrección de dependencia responsable responde 200 y queda auditada.
    for (const dependencia of [dependencias[0], dependencias[1]]) {
        const correccion = await solicitar(0, `/api/radicados/${global}/dependencia-responsable`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dependencia_responsable_id: dependencia })
        });
        assert.equal(correccion.status, 200);
        assert.equal((await correccion.json()).dependencia_responsable_id, dependencia);
    }
    const historialCorreccion = await (await solicitar(0, `/api/radicados/${global}/historial`)).json();
    assert.equal(historialCorreccion.historial
        .filter(e => e.event_type === 'dependencia_responsable_corregida').length, 2);
    // SEC-112: las descargas protegidas no se pueden almacenar en caché compartida.
    const descargaPropia = await solicitar(2, `/uploads/${nombreArchivo}`);
    assert.equal(descargaPropia.status, 200);
    assert.equal(descargaPropia.headers.get('cache-control'), 'private, no-store');
    assert.equal(descargaPropia.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await solicitar(3, `/uploads/${nombreArchivo}`)).status, 404);
    assert.equal((await solicitar(3, `/uploads/${globalNombreArchivo}`)).status, 200);
    let historialPlaneacion = await (await solicitar(3, `/api/radicados/${global}/historial`)).json();
    assert.equal(historialPlaneacion.historial.filter(e => e.event_type === 'documento_original_abierto').length, 1);
    assert.equal(historialPlaneacion.historial.find(e => e.event_type === 'documento_original_abierto').radicado_dependencia_id, asignaciones[1]);
    assert.equal((await solicitar(3, `/uploads/${globalNombreArchivo}`)).status, 200);
    historialPlaneacion = await (await solicitar(3, `/api/radicados/${global}/historial`)).json();
    assert.equal(historialPlaneacion.historial.filter(e => e.event_type === 'documento_original_abierto').length, 1);
    assert.equal((await solicitar(2, `/uploads/${globalNombreArchivo}`)).status, 200);
    const historialOtraDependencia = await (await solicitar(2, `/api/radicados/${global}/historial`)).json();
    assert.equal(historialOtraDependencia.historial.filter(e => e.event_type === 'documento_original_abierto').length, 1);
    assert.ok(historialOtraDependencia.historial.every(e =>
        e.radicado_dependencia_id === asignaciones[0]));
    const archivoAusente = `${randomUUID()}.pdf`;
    await pool.execute(
        `INSERT INTO documentos_radicado(numero_radicado, nombre_archivo, ruta_archivo, tipo_mime, tamano_bytes)
         VALUES (?, 'global-ausente.pdf', ?, 'application/pdf', ?)`, [global, archivoAusente, bytes.length]);
    assert.equal((await solicitar(3, `/uploads/${archivoAusente}`)).status, 404);
    const historialTrasFallo = await (await solicitar(3, `/api/radicados/${global}/historial`)).json();
    assert.equal(historialTrasFallo.historial.filter(e => e.event_type === 'documento_original_abierto').length, 1);
    assert.ok(historialTrasFallo.historial.every(e =>
        e.radicado_dependencia_id === asignaciones[1]));
    const historialAdministrador = await (await solicitar(0, `/api/radicados/${global}/historial`)).json();
    assert.ok(historialAdministrador.historial.some(e =>
        e.radicado_dependencia_id === asignaciones[0]));
    assert.ok(historialAdministrador.historial.some(e =>
        e.radicado_dependencia_id === asignaciones[1]));
    const historialVentanilla = await (await solicitar(1, `/api/radicados/${global}/historial`)).json();
    assert.ok(historialVentanilla.historial.some(e =>
        e.radicado_dependencia_id === asignaciones[0]));
    assert.ok(historialVentanilla.historial.some(e =>
        e.radicado_dependencia_id === asignaciones[1]));
    const form = new FormData();
    form.append('contenido', 'Respuesta ficticia para validar la consulta.');
    form.append('archivos', new Blob([bytes], { type: 'application/pdf' }), 'respuesta-fixture.pdf');
    const respuesta = await solicitar(2, `/api/radicados/${numeros[2]}/respuesta`, { method: 'POST', body: form });
    assert.equal(respuesta.status, 201);
    const guardada = await (await solicitar(2, `/api/radicados/${numeros[2]}/respuesta`)).json();
    for (const documento of guardada.respuesta.documentos) {
        assert.equal((await solicitar(2, `/uploads/${documento.ruta_archivo}`)).status, 200);
    }
    assert.equal((await consulta(2, '&criticos=1')).total, 2);
    const historial = await (await solicitar(2, `/api/radicados/${numeros[2]}/historial`)).json();
    assert.ok(historial.historial.some(e => e.event_type === 'respuesta_enviada'));
    assert.equal((await solicitar(2, `/uploads/${informativoNombreArchivo}`)).status, 200);
    const enterado = await solicitar(2, `/api/radicados/${numeros[6]}/estado`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ estado: 'Enterado' })
    });
    assert.equal(enterado.status, 200);
    assert.equal((await enterado.json()).estado, 'Enterado');
    const respuestaGlobal = new FormData();
    respuestaGlobal.append('contenido', 'Respuesta ficticia de la oficina B.');
    respuestaGlobal.append('radicado_dependencia_id', String(asignaciones[1]));
    respuestaGlobal.append('archivos', new Blob([bytes], { type: 'application/pdf' }), 'respuesta-global-fixture.pdf');
    assert.equal((await solicitar(3, `/api/radicados/${global}/respuesta`, {
        method: 'POST', body: respuestaGlobal
    })).status, 201);
    assert.equal((await consulta(3, '&criticos=1')).total, 0);
    // FIX-113: respondido por la responsable, el global sale de críticos aunque otra
    // dependencia siga en Recibido, y conserva su seguimiento en la bandeja.
    await pool.execute(
        "UPDATE radicado_dependencias SET estado = 'Recibido', fecha_respuesta = NULL WHERE id = ?",
        [asignaciones[0]]);
    assert.equal(await vencidoFuncionario(), false);
    for (const [filtro, campo] of [['&criticos=1', 'criticos'], ['&indicador=vencidos', 'vencidos']]) {
        const criticos = await criticosAgrupados(filtro);
        assert.equal(criticos.resumen[campo], criticos.total);
        assert.equal(criticos.radicados.some(r => r.numero_radicado === global), false);
    }
    for (const indice of [0, 1, 2]) assert.equal(await alertaGlobal(indice), false);
    const globalRespondido = (await criticosAgrupados('')).radicados.find(r => r.numero_radicado === global);
    assert.deepEqual(globalRespondido.asignaciones.map(a => a.estado).sort(), ['Recibido', 'Respondido']);
    entorno.marcarVerificada();
});
