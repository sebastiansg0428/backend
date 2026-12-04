const test = require('node:test');
const assert = require('node:assert/strict');
const { cifrarPin, descifrarPin } = require('../portal-externo');

test('el PIN se cifra y descifra sin exponer el valor en el texto cifrado', () => {
    const anterior = process.env.PORTAL_PIN_ENCRYPTION_KEY;
    process.env.PORTAL_PIN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    try {
        const cifrado = cifrarPin('47321009');
        assert.match(cifrado, /^v1\./);
        assert.doesNotMatch(cifrado, /47321009/);
        assert.equal(descifrarPin(cifrado), '47321009');
    } finally {
        if (anterior === undefined) delete process.env.PORTAL_PIN_ENCRYPTION_KEY;
        else process.env.PORTAL_PIN_ENCRYPTION_KEY = anterior;
    }
});
