const test = require('node:test');
const assert = require('node:assert/strict');
const {
    MAX_OFFSET_PAGINACION,
    MAX_TAMANO_PAGINA,
    paginaSegura,
    tamanoPagina,
} = require('../paginacion-segura');

test('paginacion segura exige pagina y limita el desplazamiento', () => {
    assert.equal(paginaSegura('1'), 1);
    assert.equal(paginaSegura(String(Math.floor(MAX_OFFSET_PAGINACION / 25) + 1)), 401);
    assert.equal(paginaSegura('101', { tamano: 100 }), 101);
    assert.throws(() => paginaSegura('102', { tamano: 100 }), error =>
        error.code === 'PAGINACION_EXCESIVA' && error.status === 422
    );
    assert.throws(() => paginaSegura(undefined), error =>
        error.code === 'PAGINACION_EXCESIVA' &&
        error.status === 422 &&
        error.message === 'La consulta requiere el parámetro pagina.'
    );
    assert.throws(() => paginaSegura(String(Math.floor(MAX_OFFSET_PAGINACION / 25) + 2)), error =>
        error.code === 'PAGINACION_EXCESIVA' && error.status === 422
    );
    assert.throws(() => paginaSegura('0'), error => error.status === 400);
});

test('paginacion segura limita el tamaño de página', () => {
    assert.equal(tamanoPagina(undefined), 25);
    assert.equal(tamanoPagina(String(MAX_TAMANO_PAGINA)), MAX_TAMANO_PAGINA);
    assert.throws(() => tamanoPagina(String(MAX_TAMANO_PAGINA + 1)), error =>
        error.code === 'PAGINACION_EXCESIVA' &&
        error.status === 422 &&
        error.message.includes(String(MAX_TAMANO_PAGINA))
    );
    assert.throws(() => tamanoPagina('0'), error => error.status === 400);
});
