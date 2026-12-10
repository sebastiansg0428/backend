const test = require('node:test');
const assert = require('node:assert/strict');
const { opcionesDashboard, establecerNoStore } = require('../dashboard-indicadores');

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
