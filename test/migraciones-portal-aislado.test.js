const test = require('node:test');
const assert = require('node:assert/strict');
const {
    crearPlanBase,
    crearPlanLimpio,
    crearPlanHistorico,
    crearPlanExistente,
    nombreTemporal,
    validarArchivosPlan,
    citarIdentificador,
    entornoMigracion,
} = require('../scripts/probar-migraciones-portal-aislado');

test('el plan de una instalación limpia aplica 000–031, 036, 037 y luego 035', () => {
    const plan = crearPlanLimpio();
    const archivos = plan.map(paso => paso.archivo);
    assert.equal(archivos.length, 36);
    assert.equal(archivos[0], '000_base_radicados.sql');
    assert.equal(archivos[31], '031_responsable_global_externo.js');
    assert.equal(archivos[32], '036_numero_radicado_respuesta.js');
    assert.equal(archivos[33], '037_retencion_idempotencia.js');
    assert.deepEqual(archivos.slice(34), [
        '035_portal_esquema_compatible.js',
        '035_portal_esquema_compatible.js',
    ]);
    assert.equal(plan[34].argumento, '--aplicar');
    assert.equal(plan[35].argumento, '--verificar');
    assert.ok(!archivos.some(nombre => /^0(?:32|33|34)_/.test(nombre)));
    assert.doesNotThrow(() => validarArchivosPlan(plan));
});

test('el plan existente prepara el legado 032–034, corrige 038 y confirma el no-op de 035', () => {
    const plan = crearPlanExistente();
    const archivos = plan.map(paso => paso.archivo);
    assert.equal(archivos[0], '000_base_radicados.sql');
    assert.ok(archivos.includes('preparar-portal-legado-032.js'));
    assert.ok(archivos.some(nombre => nombre.startsWith('033_')));
    assert.ok(archivos.includes('preparar-portal-legado-034.js'));
    assert.deepEqual(archivos.slice(-2), [
        '035_portal_esquema_compatible.js',
        '035_portal_esquema_compatible.js',
    ]);
    assert.equal(plan.at(-2).argumento, '--aplicar');
    assert.equal(plan.at(-2).esperado, 'sin_cambios');
    assert.equal(plan.at(-1).argumento, '--verificar');
    assert.doesNotThrow(() => validarArchivosPlan(plan));
});

test('el plan limpio no reutiliza ni reordena la secuencia común 000–031, 036 y 037', () => {
    const plan = crearPlanBase();
    assert.equal(plan.length, 34);
    assert.equal(plan[0].archivo, '000_base_radicados.sql');
    assert.equal(plan[plan.length - 3].archivo, '031_responsable_global_externo.js');
    assert.equal(plan.at(-2).archivo, '036_numero_radicado_respuesta.js');
    assert.equal(plan.at(-1).archivo, '037_retencion_idempotencia.js');
    assert.ok(plan.every(paso => paso.argumento === undefined || paso.argumento === '--aplicar'));
    assert.doesNotThrow(() => validarArchivosPlan(plan));
    assert.throws(() => validarArchivosPlan([{ tipo: 'sql', archivo: '..\\package.json' }]));
});

test('el plan histórico prepara 032–034, corrige 038 y conserva la secuencia', () => {
    const base = crearPlanBase();
    const historico = crearPlanHistorico();
    assert.deepEqual(historico.slice(0, base.length), base);
    assert.deepEqual(historico.slice(-6).map(paso => [paso.archivo, paso.argumento]), [
        ['preparar-portal-legado-032.js', '--aplicar'],
        ['033_pin_cifrado_portal.js', '--aplicar'],
        ['033_pin_cifrado_portal.js', '--verificar'],
        ['preparar-portal-legado-034.js', '--aplicar'],
        ['038_portal_numero_radicado_compatible.js', '--aplicar'],
        ['038_portal_numero_radicado_compatible.js', '--verificar'],
    ]);
    assert.doesNotThrow(() => validarArchivosPlan(historico));
});

test('el nombre temporal es aleatorio y la cita rechaza identificadores ajenos', () => {
    const primero = nombreTemporal();
    const segundo = nombreTemporal();
    assert.match(primero, /^ventanilla_portal_migracion_[a-f0-9]{12}$/);
    assert.notEqual(primero, segundo);
    assert.equal(citarIdentificador(primero), `\`${primero}\``);
    assert.throws(() => citarIdentificador('ventanilla_portal_dev'));
});

test('los procesos de migración reciben un destino explícito y no variables fuente', () => {
    const entorno = entornoMigracion('ventanilla_portal_migracion_0123456789ab');
    assert.equal(entorno.DB_NAME, 'ventanilla_portal_migracion_0123456789ab');
    assert.equal(entorno.NODE_ENV, 'development');
    for (const variable of [
        'TEST_SCHEMA_DB',
        'TRASLADOS_SCHEMA_DB',
        'INTEGRIDAD_SCHEMA_DB',
        'RECOVERY_SCHEMA_DB',
        'BENCH_SOURCE_DB',
    ]) assert.equal(entorno[variable], undefined);
});
