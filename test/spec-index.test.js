const test = require('node:test');
const assert = require('node:assert/strict');
const { revisarTodo } = require('../scripts/check-spec-index.cjs');

test('los índices backend y frontend cubren sus specs sin duplicar IDs', () => {
    const resultado = revisarTodo();
    assert.deepEqual(resultado.errores, []);
    assert.equal(resultado.catalogos.length, 2);
    assert.ok(resultado.catalogos.every(catalogo => catalogo.filas === catalogo.specs));
});
