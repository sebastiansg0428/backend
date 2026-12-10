const test = require('node:test');
const assert = require('node:assert/strict');
const { reservarNumeroRadicadoRespuesta } = require('../numeracion-radicados');

function conexion({ ultimo = 0, colisiones = [] } = {}) {
    const consultas = [];
    let indiceColision = 0;
    return {
        consultas,
        execute: async (sql, valores = []) => {
            consultas.push({ sql, valores });
            if (sql.startsWith('SELECT ultimo_numero')) return [[{ ultimo_numero: ultimo }]];
            if (sql.startsWith('SELECT numero_radicado FROM radicados')) {
                const numero = valores[0];
                return [colisiones.includes(numero) && indiceColision++ === 0 ? [{ numero_radicado: numero }] : []];
            }
            return [[]];
        }
    };
}

test('reserva número de respuesta con fecha Bogotá y cuatro dígitos', async () => {
    const c = conexion({ ultimo: 7 });
    const numero = await reservarNumeroRadicadoRespuesta(c, '2026-12-10T23:30:00.000Z');
    assert.equal(numero, 'RAD-20261210-0008');
    assert.deepEqual(c.consultas.at(-1).valores, [8, 2026]);
});

test('salta una colisión sin reutilizar el consecutivo', async () => {
    const c = conexion({ ultimo: 8, colisiones: ['RAD-20261210-0009'] });
    const numero = await reservarNumeroRadicadoRespuesta(c, '2026-12-10');
    assert.equal(numero, 'RAD-20261210-0010');
});
