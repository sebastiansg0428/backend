const test = require('node:test');
const assert = require('node:assert/strict');
const { opcionesDashboard, establecerNoStore } = require('../dashboard-indicadores');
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

test('exportacion presenta fechas legibles y convierte auditoria UTC a Bogotá', () => {
    assert.equal(formatearFecha('2026-12-07'), '07-12-2026');
    assert.equal(
        formatearFechaHoraBogota('2026-12-11 16:38:47.262'),
        '11-12-2026 11:38:47'
    );
});
