const test = require('node:test');
const assert = require('node:assert/strict');
const {
    crearRouterDashboard, opcionesDashboard, filtrosDashboard, establecerNoStore
} = require('../dashboard-indicadores');
const {
    opcionesExportacion,
    construirFiltroExportacion,
    formatearFecha,
    formatearFechaHoraBogota,
    crearLibroExcel,
    EVENTOS_EXPORTACION
} = require('../dashboard-exportacion');

test('dashboard evita que el navegador almacene la respuesta', () => {
    const encabezados = {};
    const respuesta = {
        set(nombre, valor) {
            encabezados[nombre] = valor;
        }
    };
    let continuo = false;

    establecerNoStore({}, respuesta, () => {
        continuo = true;
    });

    assert.equal(encabezados['Cache-Control'], 'no-store');
    assert.equal(continuo, true);
});

test('dashboard usa el mes actual y la fecha de Bogotá por defecto', () => {
    const opciones = opcionesDashboard({}, new Date('2026-12-10T04:30:00.000Z'));
    assert.deepEqual(opciones, {
        desde: '2026-12-01',
        hasta: '2026-12-09',
        hoy: '2026-12-09',
        limiteHabiles: '2026-12-14',
        limiteCalendario: '2026-12-12'
    });
});

test('dashboard valida fechas y rechaza un periodo invertido', () => {
    assert.throws(
        () => opcionesDashboard({ desde: '2026-12-11', hasta: '2026-12-10' }),
        /desde no puede ser posterior/i
    );
    assert.throws(
        () => opcionesDashboard({ desde: '10-12-2026' }),
        /formato YYYY-MM-DD/i
    );
});

test('FEAT-118: los filtros de pantalla aceptan dependencia y tipo, vacíos o ausentes', () => {
    assert.deepEqual(filtrosDashboard({}), { dependenciaId: null, tipoComunicacion: null });
    assert.deepEqual(filtrosDashboard({ dependencia_id: '', tipo_comunicacion: '' }),
        { dependenciaId: null, tipoComunicacion: null });
    assert.deepEqual(filtrosDashboard({ dependencia_id: '3', tipo_comunicacion: 'interna' }),
        { dependenciaId: 3, tipoComunicacion: 'interna' });
});

// Ejecuta la ruta sin servidor, con una conexión que registra cada consulta.
async function pedirIndicadores(query) {
    const consultas = [];
    let conexiones = 0;
    const connection = {
        query: async () => [[]],
        execute: async (sql, valores) => {
            consultas.push({ sql, valores });
            return [consultas.length === 1 ? [{ total: '2' }] : []];
        },
        commit: async () => {}, rollback: async () => {}, release() {}
    };
    const router = crearRouterDashboard({
        pool: { getConnection: async () => { conexiones++; return connection; } }
    });
    const ruta = router.stack.find(capa => capa.route?.path === '/dashboard/indicadores').route;
    const respuesta = {
        estado: 200,
        status(codigo) { this.estado = codigo; return this; },
        json(cuerpo) { this.cuerpo = cuerpo; return this; }
    };
    await ruta.stack.at(-1).handle({ query }, respuesta);
    return { respuesta, consultas, conexiones };
}

test('FEAT-118: indicadores y distribuciones comparten el filtro parametrizado', async () => {
    const { respuesta, consultas } = await pedirIndicadores({
        desde: '2026-12-01', hasta: '2026-12-10', dependencia_id: '3', tipo_comunicacion: 'externa'
    });
    assert.equal(respuesta.estado, 200);
    assert.deepEqual(respuesta.cuerpo.filtros, {
        desde: '2026-12-01', hasta: '2026-12-10', dependencia_id: 3, tipo_comunicacion: 'externa'
    });
    assert.equal(consultas.length, 4);
    for (const { sql, valores } of consultas) {
        assert.match(sql, /rd_filtro\.dependencia_id = \?/);
        assert.deepEqual(valores.slice(-5), ['2026-12-01', '2026-12-10', 'externa', 3, 3]);
        assert.equal(sql.split('?').length - 1, valores.length);
    }
});

test('FEAT-118: sin filtros nuevos solo se consulta por periodo', async () => {
    const { respuesta, consultas } = await pedirIndicadores({ desde: '2026-12-01', hasta: '2026-12-10' });
    assert.equal(respuesta.cuerpo.filtros.dependencia_id, null);
    assert.equal(respuesta.cuerpo.filtros.tipo_comunicacion, null);
    for (const { sql, valores } of consultas) {
        assert.doesNotMatch(sql, /rd_filtro/);
        assert.equal(sql.split('?').length - 1, valores.length);
    }
    assert.deepEqual(consultas[1].valores, ['2026-12-01', '2026-12-10']);
});

test('FEAT-118: un filtro inválido responde 400 sin abrir conexión', async () => {
    for (const filtro of [
        { dependencia_id: '0' }, { dependencia_id: '3 OR 1=1' }, { dependencia_id: ['3', '4'] },
        { tipo_comunicacion: 'sin-tipo' }, { tipo_comunicacion: ['interna'] }
    ]) {
        const { respuesta, conexiones } = await pedirIndicadores({
            desde: '2026-12-01', hasta: '2026-12-10', ...filtro
        });
        assert.equal(respuesta.estado, 400, JSON.stringify(filtro));
        assert.equal(conexiones, 0);
    }
});

test('exportacion valida filtros avanzados y conserva consultas parametrizadas', () => {
    const opciones = opcionesExportacion({
        desde: '2026-12-01',
        hasta: '2026-12-10',
        estado: 'pendientes',
        dependencia_id: '3',
        tipo_comunicacion: 'externa',
        actor_id: '8',
        evento: 'estado_cambiado'
    }, new Date('2026-12-10T05:00:00.000Z'));
    const filtro = construirFiltroExportacion(opciones);

    assert.deepEqual(filtro.valores, [
        '2026-12-01', '2026-12-10',
        'recibido', 'en trámite', 'pendiente',
        'externa', 3, 3, 8, 'estado_cambiado'
    ]);
    assert.match(filtro.sql, /IN \(\?, \?, \?\)/);
    assert.match(filtro.sql, /h_actor\.actor_id = \?/);
    assert.match(filtro.sql, /h_evento\.event_type/);
    assert.throws(
        () => opcionesExportacion({ desde: '2026-12-01', hasta: '2026-12-10', actor_id: '0' }),
        /actor_id debe ser un entero positivo/
    );
});

test('exportacion crea las hojas de resumen, radicados, auditoria y alertas', async () => {
    const libro = crearLibroExcel({
        opciones: {
            desde: '2026-12-01',
            hasta: '2026-12-10',
            estado: null,
            dependenciaId: null,
            tipoComunicacion: null,
            actorId: null,
            evento: null
        },
        indicadores: {
            total: 1,
            pendientes: 1,
            respondidos: 0,
            entregados: 0,
            por_vencer: 0,
            vencidos: 0,
            traslados_pendientes: 0,
            respuestas_externas: 0
        },
        radicados: [],
        auditoria: [],
        alertas: []
    });
    assert.deepEqual(libro.worksheets.map(hoja => hoja.name), [
        'Informe ejecutivo', 'Resumen', 'Radicados', 'Auditoría', 'Alertas'
    ]);
    assert.ok(EVENTOS_EXPORTACION.includes('estado_cambiado'));
    const archivo = await libro.xlsx.writeBuffer();
    assert.ok(archivo.length > 1000);
});

test('exportacion muestra meses con nombre, ejemplos de eventos y valores visibles', () => {
    const libro = crearLibroExcel({
        opciones: { desde: '2026-01-05', hasta: '2026-12-30' },
        indicadores: { total: 9, pendientes: 3, traslados_pendientes: 0 },
        radicados: [], auditoria: [], alertas: []
    });
    const filas = nombre => new Map(libro.getWorksheet(nombre).getSheetValues()
        .filter(Boolean).map(fila => [fila[1], fila[2]]));
    const ejecutivo = filas('Informe ejecutivo');
    assert.equal(ejecutivo.get('Periodo analizado'),
        '05-enero-2026 hasta 30-diciembre-2026 (hora de Bogotá).');
    assert.match(ejecutivo.get('Generado en'), /^\d{2}-[a-z]+-\d{4} \d{2}:\d{2}:\d{2}$/);
    // Cada ejemplo usa una clave que existe en la hoja Auditoría.
    const claves = [...ejecutivo.get('Auditoría').matchAll(/• (\w+):/g)].map(([, clave]) => clave);
    assert.equal(claves.length, 5);
    for (const clave of claves) assert.ok(EVENTOS_EXPORTACION.includes(clave), clave);

    const resumen = filas('Resumen');
    assert.equal(resumen.get('Periodo desde'), '05-enero-2026');
    assert.equal(resumen.get('Periodo hasta'), '30-diciembre-2026');
    assert.equal(resumen.get('Generado en'), ejecutivo.get('Generado en'));
    assert.equal(resumen.get('Radicados recibidos'), 9);
    assert.equal(resumen.get('Traslados pendientes'), 0);
    // Alineados a la izquierda: a la derecha quedaban fuera de la ventana.
    libro.getWorksheet('Resumen').getColumn(2).eachCell((celda, fila) => {
        if (fila > 2) assert.equal(celda.alignment.horizontal, 'left');
    });
});

test('exportacion nombra la dependencia filtrada y usa fechas limite reales de Excel', () => {
    const radicado = {
        numero_radicado: 'FICTICIO-1', dependencia_destino: 'Todas las dependencias',
        fecha_limite: '2027-01-01', tipo_alerta: 'Por vencer'
    };
    const libro = crearLibroExcel({
        opciones: {
            desde: '2026-12-15', hasta: '2026-12-30',
            dependenciaId: 8, dependenciaNombre: 'Oficina ficticia'
        },
        indicadores: {},
        radicados: [radicado, { ...radicado, fecha_limite: null }], auditoria: [], alertas: [radicado]
    });
    const filtro = 'Dependencia: Oficina ficticia (incluye los enviados a todas las dependencias)';
    assert.equal(libro.getWorksheet('Informe ejecutivo').getCell('B4').value, filtro);
    assert.equal(libro.getWorksheet('Resumen').getCell('B6').value, filtro);
    for (const celda of [
        libro.getWorksheet('Radicados').getCell('J3'), libro.getWorksheet('Alertas').getCell('D3')
    ]) {
        assert.equal(celda.value.toISOString(), '2027-01-01T00:00:00.000Z');
        assert.equal(celda.numFmt, 'dd-mmm-yyyy');
    }
    assert.equal(libro.getWorksheet('Radicados').getCell('J4').value, '');
});

test('exportacion presenta fechas legibles y convierte auditoria UTC a Bogotá', () => {
    assert.equal(formatearFecha('2026-12-07'), '07-12-2026');
    assert.equal(
        formatearFechaHoraBogota('2026-12-11 16:38:47.262'),
        '11-12-2026 11:38:47'
    );
});
