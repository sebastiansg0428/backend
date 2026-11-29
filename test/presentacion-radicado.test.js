const test = require('node:test');
const assert = require('node:assert/strict');
const { presentarRadicadoEnFecha } = require('../presentacion-radicado');

const globalExterno = overrides => ({
    destino_todas_dependencias: 1,
    tipo_comunicacion: 'Externa',
    requiere_respuesta: 1,
    dependencia_responsable_id: 4,
    respuesta_disponible: 1,
    estado: 'Recibido',
    seguimiento_estado: 'Enterado',
    termino_fecha_recepcion: '2026-11-26',
    termino_dias: 15,
    termino_tipo_dias: 'habiles',
    termino_fecha_limite_actual: '2099-01-01',
    ...overrides
});

test('respuesta global completa el semáforo sin alterar Recibido ni Enterado individuales', () => {
    for (const estado of ['Recibido', 'Enterado']) {
        const presentado = presentarRadicadoEnFecha(
            globalExterno({ seguimiento_estado: estado }), '2026-11-27'
        );
        assert.equal(presentado.estado, estado);
        assert.equal(presentado.semaforo.nivel, 'completado');
        assert.equal(presentado.semaforo.texto, 'Completado');
    }
});

test('la dependencia responsable conserva Respondido y el global queda Completado', () => {
    const presentado = presentarRadicadoEnFecha(
        globalExterno({ seguimiento_estado: 'Respondido' }), '2026-11-27'
    );
    assert.equal(presentado.estado, 'Respondido');
    assert.equal(presentado.semaforo.nivel, 'completado');
});

test('sin respuesta global el semáforo conserva el cálculo individual', () => {
    const presentado = presentarRadicadoEnFecha(
        globalExterno({ respuesta_disponible: 0 }), '2026-11-27'
    );
    assert.equal(presentado.estado, 'Enterado');
    assert.equal(presentado.semaforo.nivel, 'a_tiempo');
});

test('individuales e internos no heredan el semáforo de una respuesta global', () => {
    for (const tipo_comunicacion of ['Externa', 'Interna']) {
        const presentado = presentarRadicadoEnFecha(globalExterno({
            destino_todas_dependencias: 0,
            tipo_comunicacion,
            dependencia_responsable_id: null,
            seguimiento_estado: undefined
        }), '2026-11-27');
        assert.equal(presentado.estado, 'Recibido');
        assert.equal(presentado.semaforo.nivel, 'a_tiempo');
    }
});
