const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const pool = require('../db');
const app = require('../server');
const { crearSesion, revocarSesiones } = require('../auth');
const {
    opcionesConsulta, construirFiltros, consultarPagina, presentarAlertaEnFecha,
    esAsignacionGlobalEnteradaNoResponsable, ConsultaExcesivaError,
    MAX_CANDIDATOS_CONSULTA, validarAlcanceDependencia
} = require('../consulta-radicados');
const { agregarDias, obtenerFechaLocal } = require('../semaforo');

test('consulta valida limites y filtros sin aceptar arreglos ni comodines implicitos', () => {
    assert.deepEqual(opcionesConsulta({ pagina: '1' }), {
        pagina: 1, limite: 25, busqueda: '', clase: '', hoy: false, criticos: false,
        vista: 'recibidos', alcance_dependencia: 'todos'
    });
    for (const query of [
        { pagina: '0' }, { pagina: ['1'] },
        { pagina: '1', criticos: 'true' }, { pagina: '1', hoy: ['1'] },
        { pagina: '1', busqueda: ['texto'] }, { pagina: '1', busqueda: 'x'.repeat(151) },
        { pagina: '1', tipo_comunicacion: 'inventado' }, { pagina: '1', vista: 'otra' },
        { pagina: '1', alcance_dependencia: 'otra' },
        { pagina: '1', dependencia_busqueda_id: '0' },
        { pagina: '1', dependencia_busqueda_id: 'abc' },
        { pagina: '1', indicador: 'inventado' },
        { pagina: '1', desde: '2026-12-11', hasta: '2026-12-10' },
        { pagina: '1', desde: '10-12-2026' }
    ]) assert.throws(() => opcionesConsulta(query), TypeError);
    assert.throws(() => opcionesConsulta({ pagina: '1', limite: '101' }), error =>
        error.code === 'PAGINACION_EXCESIVA' && error.status === 422
    );
    assert.throws(() => opcionesConsulta({}), error =>
        error.code === 'PAGINACION_EXCESIVA' && error.status === 422
    );
    const filtros = construirFiltros({ rol: 'funcionario', dependencia_id: 3 },
        opcionesConsulta({ pagina: '1', busqueda: "O'Neil_%", hoy: '1', tipo_comunicacion: 'sin-tipo' }), '2026-11-03');
    assert.match(filtros.base, /dependencia_destino_id = \?/);
    assert.match(filtros.filtro, /LOCATE/);
    assert.doesNotMatch(filtros.filtro, /d\.nombre/);
    assert.ok(!filtros.filtro.includes("O'Neil"));
    assert.deepEqual(filtros.valoresBase, [3, 3, 3, 3]);
    assert.deepEqual(filtros.valoresFiltro, [
        "O'Neil_%", "O'Neil_%", "O'Neil_%", "O'Neil_%",
        '2026-11-03', 'sin-tipo'
    ]);
    assert.equal(validarAlcanceDependencia(
        { rol: 'funcionario', dependencia_id: 3 },
        opcionesConsulta({ pagina: '1' })
    ), null);
    assert.equal(validarAlcanceDependencia(
        { rol: 'funcionario', dependencia_id: 3 },
        opcionesConsulta({ pagina: '1', alcance_dependencia: 'enviados' })
    ).statusCode, 403);
    assert.equal(validarAlcanceDependencia(
        { rol: 'funcionario', dependencia_id: 3 },
        opcionesConsulta({ pagina: '1', dependencia_busqueda_id: '3' })
    ).statusCode, 403);
    const enviados = construirFiltros({ rol: 'funcionario', dependencia_id: 3 },
        opcionesConsulta({ pagina: '1', vista: 'generados' }), '2026-11-03');
    assert.match(enviados.base, /tipo_comunicacion.*interna/);
    assert.match(enviados.base, /dependencia_remitente_id = \?/);
    assert.doesNotMatch(enviados.base, /dependencia_destino_id = \?/);
    assert.deepEqual(enviados.valoresBase, [3, 3, 3]);
    const enviadosSedam = construirFiltros({ rol: 'funcionario', dependencia_id: 4 },
        opcionesConsulta({ pagina: '1', vista: 'generados' }), '2026-11-03');
    assert.deepEqual(enviadosSedam.valoresBase, [4, 4, 4]);

    const enviadosPorDependencia = construirFiltros({ rol: 'administrador', dependencia_id: null },
        opcionesConsulta({
            pagina: '1', busqueda: 'Planeacion', alcance_dependencia: 'enviados',
            dependencia_busqueda_id: '4'
        }), '2026-11-03');
    assert.match(enviadosPorDependencia.filtro, /r\.dependencia_remitente_id = \?/);
    assert.doesNotMatch(enviadosPorDependencia.filtro, /r\.dependencia_destino_id = \?/);
    assert.doesNotMatch(enviadosPorDependencia.filtro, /LOCATE/);
    assert.deepEqual(enviadosPorDependencia.valoresFiltro, [4]);

    const filtrosPorAlcance = [
        ['todos', ['r\\.dependencia_destino', 'r\\.dependencia_remitente', 'd\\.nombre']],
        ['recibidos', ['r\\.dependencia_destino', 'd\\.nombre']],
        ['enviados', ['r\\.dependencia_remitente']],
        ['asignados', ['d\\.nombre']]
    ];
    for (const [alcance, camposEsperados] of filtrosPorAlcance) {
        const filtro = construirFiltros({ rol: 'administrador', dependencia_id: null },
            opcionesConsulta({
                pagina: '1', busqueda: 'Talento Humano',
                alcance_dependencia: alcance
            }), '2026-11-03').filtro;
        for (const campo of camposEsperados) assert.match(filtro, new RegExp(campo));
        for (const [otroAlcance, camposExcluidos] of filtrosPorAlcance) {
            if (otroAlcance === alcance) continue;
            for (const campo of camposExcluidos) {
                if (!camposEsperados.includes(campo)) {
                    assert.doesNotMatch(filtro, new RegExp(campo));
                }
            }
        }
    }
});

test('consulta aplica indicador y periodo enviados desde el dashboard', () => {
    const opciones = opcionesConsulta({
        pagina: '1',
        indicador: 'pendientes',
        desde: '2026-12-01',
        hasta: '2026-12-10'
    });
    assert.equal(opciones.indicador, 'pendientes');
    assert.equal(opciones.desde, '2026-12-01');
    assert.equal(opciones.hasta, '2026-12-10');

    const filtros = construirFiltros(
        { rol: 'administrador', dependencia_id: null },
        opciones,
        '2026-12-10'
    );
    assert.match(filtros.filtro, /fecha_hora_recepcion/);
    assert.match(filtros.filtro, /'recibido', 'en trámite', 'pendiente'/);
    assert.deepEqual(filtros.valoresFiltro, ['2026-12-01', '2026-12-10']);
});

test('alerta legacy conserva el semáforo de la asignación pendiente en un global externo', () => {
    const base = {
        numero_radicado: 'RAD-GLOBAL-LEGACY', destino_todas_dependencias: 1,
        estado: 'Recibido', seguimiento_estado: 'Recibido', respuesta_disponible: 1,
        termino_fecha_recepcion: '2026-11-03', termino_dias: 1,
        termino_tipo_dias: 'calendario', termino_fecha_limite_actual: '2026-11-04'
    };
    const alertable = presentarAlertaEnFecha({
        ...base, radicado_dependencia_id: 12, seguimiento_fecha_respuesta: null
    }, new Date('2026-11-03T05:00:00.000Z'));
    const responded = presentarAlertaEnFecha({
        ...base, radicado_dependencia_id: 11, seguimiento_estado: 'Respondido',
        seguimiento_fecha_respuesta: '2026-11-03 10:00:00'
    }, new Date('2026-11-03T05:00:00.000Z'));
    assert.ok(['alerta', 'vencido'].includes(alertable.semaforo.nivel));
    assert.notEqual(alertable.semaforo.nivel, 'completado');
    assert.equal(responded.semaforo.nivel, 'completado');
});

test('asignacion global externa Enterado no genera alerta, pero Recibido si', () => {
    const base = {
        numero_radicado: 'RAD-GLOBAL-ESTADO', destino_todas_dependencias: 1,
        tipo_comunicacion: 'Externa', requiere_respuesta: 1,
        dependencia_responsable_id: 4, estado: 'Recibido',
        termino_fecha_recepcion: '2026-11-03', termino_dias: 1,
        termino_tipo_dias: 'calendario', termino_fecha_limite_actual: '2026-11-04'
    };
    const enterada = {
        ...base, radicado_dependencia_id: 12, seguimiento_dependencia_id: 5,
        seguimiento_estado: 'Enterado'
    };
    const recibida = {
        ...base, radicado_dependencia_id: 13, seguimiento_dependencia_id: 6,
        seguimiento_estado: 'Recibido'
    };
    assert.equal(esAsignacionGlobalEnteradaNoResponsable(enterada), true);
    assert.equal(esAsignacionGlobalEnteradaNoResponsable(recibida), false);
    assert.ok(['alerta', 'vencido'].includes(
        presentarAlertaEnFecha(recibida, new Date('2026-11-03T05:00:00.000Z')).semaforo.nivel
    ));
});

test('pagina mantiene contadores globales, limita detalles y calcula alertas en una consulta', async () => {
    const hoy = obtenerFechaLocal(new Date(), 'hoy');
    const rows = Array.from({ length: 501 }, (_, i) => ({
        numero_radicado: `RAD-${String(501 - i).padStart(4, '0')}`,
        radicado_dependencia_id: null, estado: 'Recibido', requiere_respuesta: 1,
        termino_fecha_recepcion: hoy, termino_dias: 10, termino_tipo_dias: 'habiles',
        termino_fecha_limite_actual: agregarDias(hoy, 3), coincide_filtros: 1,
        fecha_ordenamiento: '2026-11-03 00:00:00'
    }));
    const consultas = [];
    let commits = 0;
    let liberadas = 0;
    let loteCandidato = 0;
    const connection = {
        async query() { },
        async execute(sql, valores) {
            consultas.push({ sql, valores });
            if (sql.includes('AS coincide_filtros')) {
                assert.match(sql, /LIMIT \?$/);
                const inicioLote = (loteCandidato++ % 3) * 250;
                return [rows.slice(inicioLote, inicioLote + valores.at(-1))];
            }
            if (sql.includes('COALESCE(SUM')) return [[{ total: 1000, hoy: 600 }]];
            if (sql.includes('COUNT(*)')) return [[{ total: 700 }]];
            if (sql.includes('LIMIT ? OFFSET ?')) return [rows.slice(valores.at(-1), valores.at(-1) + valores.at(-2))];
            return [rows.slice(25, 50)];
        },
        async commit() { commits++; },
        destroy() { },
        release() { liberadas++; }
    };
    const fakePool = { async getConnection() { return connection; } };
    const usuario = { rol: 'ventanilla', dependencia_id: null };
    const resultado = await consultarPagina(fakePool, usuario, opcionesConsulta({ pagina: '2' }));
    assert.equal(resultado.radicados.length, 25);
    assert.equal(resultado.radicados[0].respuesta_interna_pendiente, false);
    assert.equal(resultado.vista, 'recibidos');
    assert.equal(resultado.total, 700);
    assert.deepEqual(resultado.resumen, {
        total: 1000, hoy: 600, criticos: 501, por_vencer: 501, vencidos: 0
    });
    assert.equal(resultado.paginas, 28);
    assert.equal(resultado.has_more, true);
    const alertas = await consultarPagina(fakePool, usuario, opcionesConsulta({ pagina: '2' }), 3, true);
    assert.equal(alertas.total, 501);
    assert.equal(alertas.por_vencer, 501);
    assert.equal(alertas.alertas.length, 25);
    assert.equal(commits, 2);
    assert.equal(liberadas, 2);
    const consultasCandidatos = consultas.filter(c => c.sql.includes('AS coincide_filtros'));
    assert.equal(consultasCandidatos.length, 6);
    assert.ok(consultasCandidatos.every(c => !c.sql.includes('r.*')));
    // FEAT-114: la bandeja detallada también excluye los globales ya respondidos.
    assert.ok(consultasCandidatos.every(c =>
        /NOT \(\s*r\.destino_todas_dependencias = 1 AND r\.requiere_respuesta = 1/.test(c.sql)));
    const filtradaVencidos = await consultarPagina(fakePool, usuario,
        opcionesConsulta({ pagina: '1', indicador: 'vencidos' }));
    assert.equal(filtradaVencidos.total, 0);
    assert.deepEqual(filtradaVencidos.resumen, {
        total: 1000, hoy: 600, criticos: 501, por_vencer: 501, vencidos: 0
    });
    assert.match(consultasCandidatos[0].sql,
        /NULLIF\(CONVERT\(rd\.estado USING utf8mb4\) COLLATE utf8mb4_unicode_ci, ''\)/);
    assert.match(consultasCandidatos[0].sql,
        /CONVERT\(r\.estado USING utf8mb4\) COLLATE utf8mb4_unicode_ci/);
    assert.match(consultasCandidatos[0].sql,
        /LOWER\(TRIM\(COALESCE\([\s\S]*\)\)\) COLLATE utf8mb4_unicode_ci\) <> 'respondido'/);
});

test('alertas de un global externo usan el estado de la asignacion consultada', async () => {
    const hoy = obtenerFechaLocal(new Date(), 'hoy');
    const pendiente = {
        numero_radicado: 'RAD-GLOBAL-ALERTA', destino_todas_dependencias: 1,
        radicado_dependencia_id: 10, seguimiento_estado: 'Recibido', estado: 'Recibido',
        tipo_comunicacion: 'Externa', requiere_respuesta: 1,
        dependencia_responsable_id: 4, respuesta_disponible: 0,
        termino_fecha_recepcion: hoy,
        termino_dias: 2, termino_tipo_dias: 'calendario',
        termino_fecha_limite_actual: agregarDias(hoy, 2, 'calendario'), coincide_filtros: 1
    };
    const respondida = {
        ...pendiente, numero_radicado: 'RAD-GLOBAL-COMPLETO', radicado_dependencia_id: 11,
        seguimiento_estado: 'Respondido', coincide_filtros: 1
    };
    const enterada = {
        ...pendiente, numero_radicado: 'RAD-GLOBAL-ENTERADO', radicado_dependencia_id: 12,
        seguimiento_dependencia_id: 5, seguimiento_estado: 'Enterado', coincide_filtros: 1
    };
    const connection = {
        async query() { },
        async execute(sql) {
            if (sql.includes('AS coincide_filtros')) {
                // FIX-113: los globales ya respondidos por su responsable se excluyen en SQL.
                assert.match(sql, /NOT \(\s*r\.destino_todas_dependencias = 1 AND r\.requiere_respuesta = 1[\s\S]*FROM respuestas_radicado rr/);
                return [[pendiente, respondida, enterada]];
            }
            if (sql.includes('SELECT r.*,')) return [[pendiente]];
            throw new Error('Consulta inesperada: ' + sql);
        },
        async commit() { },
        release() { }
    };

    const resultado = await consultarPagina(
        { async getConnection() { return connection; } },
        { rol: 'administrador', dependencia_id: null },
        opcionesConsulta({ pagina: '1' }), 3, true
    );

    assert.equal(resultado.total, 1);
    assert.equal(resultado.alertas.length, 1);
    assert.equal(resultado.alertas[0].numero_radicado, 'RAD-GLOBAL-ALERTA');
    assert.ok(['alerta', 'vencido'].includes(resultado.alertas[0].semaforo.nivel));
    assert.notEqual(resultado.alertas[0].semaforo.nivel, 'completado');
    assert.equal(resultado.por_vencer, 1);
    assert.equal(resultado.vencidos, 0);
});

test('rechaza una consulta que supera el presupuesto de candidatos', async () => {
    let lotes = 0;
    let rollbacks = 0;
    const connection = {
        async query() { },
        async execute(sql, valores) {
            if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }]];
            if (!sql.includes('AS coincide_filtros')) {
                throw new Error(`Consulta inesperada: ${sql}`);
            }
            const limite = valores.at(-1);
            lotes++;
            return [Array.from({ length: limite }, (_, indice) => ({
                numero_radicado: `RAD-LIMITE-${lotes}-${indice}`,
                radicado_dependencia_id: null,
                estado: 'Recibido',
                requiere_respuesta: 1,
                termino_fecha_recepcion: '2026-11-03',
                termino_dias: 10,
                termino_tipo_dias: 'habiles',
                termino_fecha_limite_actual: '2026-11-06',
                fecha_ordenamiento: '2026-11-03 00:00:00',
                coincide_filtros: 1
            }))];
        },
        async rollback() { rollbacks++; },
        release() { }
    };
    await assert.rejects(
        consultarPagina(
            { async getConnection() { return connection; } },
            { rol: 'administrador', dependencia_id: null },
            opcionesConsulta({ pagina: '1' })
        ),
        error => error instanceof ConsultaExcesivaError &&
            error.code === 'CONSULTA_EXCESIVA' &&
            error.statusCode === 422
    );
    assert.equal(lotes, Math.ceil((MAX_CANDIDATOS_CONSULTA + 1) / 250));
    assert.equal(rollbacks, 1);
});

test('HTTP devuelve 422 cuando la consulta supera el presupuesto', async t => {
    const usuario = {
        id: 98763, nombre: 'Fixture limite', rol: 'administrador',
        dependencia_id: null, dependencia_activa: null, activo: 1, password: 'hash-de-prueba'
    };
    const token = crearSesion(usuario.id, usuario.password);
    t.after(() => revocarSesiones(usuario.id));
    t.mock.method(pool, 'execute', async sql => {
        assert.match(sql, /FROM usuarios u/);
        return [[usuario]];
    });
    const connection = {
        async query() { },
        async execute(sql, valores) {
            if (sql.includes('COALESCE(SUM')) return [[{ total: 0, hoy: 0 }]];
            if (sql.includes('AS coincide_filtros')) {
                const limite = valores.at(-1);
                return [Array.from({ length: limite }, (_, indice) => ({
                    numero_radicado: `RAD-HTTP-LIMITE-${indice}`,
                    radicado_dependencia_id: null,
                    estado: 'Recibido',
                    requiere_respuesta: 1,
                    termino_fecha_recepcion: '2026-11-03',
                    termino_dias: 10,
                    termino_tipo_dias: 'habiles',
                    termino_fecha_limite_actual: '2026-11-06',
                    fecha_ordenamiento: '2026-11-03 00:00:00',
                    coincide_filtros: 1
                }))];
            }
            throw new Error(`Consulta inesperada: ${sql}`);
        },
        async rollback() { },
        release() { }
    };
    t.mock.method(pool, 'getConnection', async () => connection);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

    const respuesta = await fetch(
        `http://127.0.0.1:${server.address().port}/api/radicados?pagina=1`,
        { headers: { Authorization: `Bearer ${token}` } }
    );
    assert.equal(respuesta.status, 422);
    assert.deepEqual(await respuesta.json(), {
        success: false,
        message: 'La consulta es demasiado amplia. Aplica filtros mas especificos.'
    });
});

test('semaforo agrupado de global externo responde al flujo global sin alterar asignaciones', async () => {
    const filas = [
        {
            numero_radicado: 'RAD-GLOBAL-RESPONDIDO',
            destino_todas_dependencias: 1,
            tipo_comunicacion: 'Externa',
            requiere_respuesta: 1,
            dependencia_responsable_id: 4,
            estado: 'Recibido',
            respuesta_disponible: 1,
            radicado_dependencia_id: 1,
            seguimiento_dependencia_id: 4,
            seguimiento_dependencia_nombre: 'Oficina de Planeación',
            seguimiento_estado: 'Respondido',
            termino_fecha_recepcion: '2026-11-26',
            termino_dias: 2,
            termino_tipo_dias: 'calendario',
            termino_fecha_limite_inicial: '2026-12-01',
            termino_fecha_limite_actual: '2026-12-01'
        },
        {
            numero_radicado: 'RAD-GLOBAL-RESPONDIDO',
            destino_todas_dependencias: 1,
            tipo_comunicacion: 'Externa',
            requiere_respuesta: 1,
            dependencia_responsable_id: 4,
            estado: 'Recibido',
            respuesta_disponible: 1,
            radicado_dependencia_id: 2,
            seguimiento_dependencia_id: 5,
            seguimiento_dependencia_nombre: 'SEDAM',
            seguimiento_estado: 'Enterado',
            termino_fecha_recepcion: '2026-11-26',
            termino_dias: 2,
            termino_tipo_dias: 'calendario',
            termino_fecha_limite_inicial: '2026-12-01',
            termino_fecha_limite_actual: '2026-12-01'
        },
        {
            numero_radicado: 'RAD-INDIVIDUAL',
            destino_todas_dependencias: 0,
            tipo_comunicacion: 'Externa',
            requiere_respuesta: 1,
            estado: 'Recibido',
            respuesta_disponible: 0,
            termino_fecha_recepcion: '2026-11-26',
            termino_dias: 2,
            termino_tipo_dias: 'calendario',
            termino_fecha_limite_inicial: '2099-01-01',
            termino_fecha_limite_actual: '2099-01-01'
        }
    ];
    const connection = {
        async query() { },
        async execute(sql) {
            if (sql.includes('COALESCE(SUM')) return [[{ total: 1, hoy: 0 }]];
            if (sql.includes('AS coincide_filtros')) return [[]];
            if (sql.includes('COUNT(DISTINCT r.numero_radicado)')) return [[{ total: 2 }]];
            if (sql.includes('GROUP BY r.numero_radicado')) {
                return [[{ numero_radicado: 'RAD-GLOBAL-RESPONDIDO' }, { numero_radicado: 'RAD-INDIVIDUAL' }]];
            }
            if (sql.includes('SELECT r.*,')) return [filas];
            throw new Error('Consulta inesperada: ' + sql);
        },
        async commit() { },
        release() { }
    };

    const resultado = await consultarPagina(
        { async getConnection() { return connection; } },
        { rol: 'administrador', dependencia_id: null },
        opcionesConsulta({ pagina: '1', presentacion: 'agrupada' })
    );
    const global = resultado.radicados[0];
    const individual = resultado.radicados.find(({ numero_radicado }) => numero_radicado === 'RAD-INDIVIDUAL');

    assert.equal(global.estado, 'Recibido');
    assert.equal(global.fecha_limite_inicial, '2026-12-01');
    assert.equal(global.fecha_limite_actual, '2026-12-01');
    assert.equal(global.tiempo_de_respuesta, '2 días calendario');
    assert.equal(global.semaforo.nivel, 'completado');
    assert.equal(global.semaforo.texto, 'Completado');
    assert.deepEqual(global.asignaciones.map(({ estado }) => estado), ['Respondido', 'Enterado']);
    assert.equal(individual.estado, 'Recibido');
    assert.equal(individual.fecha_limite_actual, '2099-01-01');
    assert.equal(individual.semaforo.nivel, 'a_tiempo');
});

test('FIX-113: los indicadores y la lista crítica agrupada cuentan cada radicado una vez', async () => {
    const hoy = obtenerFechaLocal(new Date(), 'hoy');
    const base = {
        estado: 'Recibido', requiere_respuesta: 1, tipo_comunicacion: 'Interna',
        termino_fecha_recepcion: hoy, termino_dias: 10, termino_tipo_dias: 'habiles',
        termino_fecha_limite_actual: '2026-11-06',
        fecha_ordenamiento: '2026-11-03 00:00:00', coincide_filtros: 1
    };
    // 300 asignaciones obligan a repartir el mismo radicado en dos lotes de 250.
    const global = Array.from({ length: 300 }, (_, i) => ({
        ...base, numero_radicado: 'RAD-GLOBAL', destino_todas_dependencias: 1,
        radicado_dependencia_id: 300 - i, seguimiento_dependencia_id: 300 - i,
        seguimiento_dependencia_nombre: `Dependencia ficticia ${300 - i}`,
        seguimiento_estado: 'Recibido', coincide_filtros: i === 0 ? 0 : 1
    }));
    const individual = {
        ...base, numero_radicado: 'RAD-INDIVIDUAL', destino_todas_dependencias: 0,
        radicado_dependencia_id: null
    };
    const candidatos = [...global, individual];
    for (const [pagina, esperado, filas] of [['1', 'RAD-GLOBAL', global], ['2', 'RAD-INDIVIDUAL', [individual]]]) {
        let leidos = 0;
        const connection = {
            async query() { },
            async execute(sql, valores) {
                if (sql.includes('AS coincide_filtros')) {
                    const lote = candidatos.slice(leidos, leidos + valores.at(-1));
                    leidos += lote.length;
                    return [lote];
                }
                if (sql.includes('AS hoy')) {
                    assert.match(sql, /COUNT\(DISTINCT r\.numero_radicado\) AS total/);
                    assert.match(sql, /COUNT\(DISTINCT CASE WHEN .* THEN r\.numero_radicado END\) AS hoy/);
                    return [[{ total: 77, hoy: 1 }]];
                }
                if (sql.includes('SELECT r.*,')) {
                    assert.equal(valores.at(-1), esperado);
                    return [filas];
                }
                throw new Error('Consulta inesperada: ' + sql);
            },
            async commit() { }, async rollback() { }, release() { }
        };
        const resultado = await consultarPagina(
            { async getConnection() { return connection; } },
            { rol: 'administrador', dependencia_id: null },
            opcionesConsulta({ pagina, limite: '1', presentacion: 'agrupada', criticos: '1' })
        );
        assert.deepEqual(resultado.resumen, {
            total: 77, hoy: 1, criticos: 2, por_vencer: 0, vencidos: 2
        });
        assert.equal(resultado.total, 2);
        assert.equal(resultado.paginas, 2);
        assert.equal(resultado.has_more, pagina === '1');
        assert.deepEqual(resultado.radicados.map(r => r.numero_radicado), [esperado]);
        assert.equal(resultado.radicados[0].asignaciones.length, pagina === '1' ? 300 : 0);
    }
});

test('SEC-112: la vista agrupada pagina en SQL y solo carga las filas de la página', async () => {
    const consultas = [];
    const filaGlobal = asignacion => ({
        numero_radicado: 'RAD-AGRUPADO-B', destino_todas_dependencias: 1, tipo_comunicacion: 'Externa',
        requiere_respuesta: 1, dependencia_responsable_id: 4, estado: 'Recibido', respuesta_disponible: 0,
        radicado_dependencia_id: asignacion, seguimiento_dependencia_id: asignacion + 3,
        seguimiento_dependencia_nombre: `Dependencia ficticia ${asignacion}`, seguimiento_estado: 'Recibido',
        termino_fecha_recepcion: '2026-11-26', termino_dias: 2, termino_tipo_dias: 'calendario',
        termino_fecha_limite_inicial: '2099-01-01', termino_fecha_limite_actual: '2099-01-01'
    });
    const connection = {
        async query() { },
        async execute(sql, valores) {
            consultas.push({ sql, valores });
            if (sql.includes('COALESCE(SUM')) return [[{ total: 3, hoy: 0 }]];
            if (sql.includes('AS coincide_filtros')) return [[]];
            if (sql.includes('COUNT(DISTINCT r.numero_radicado)')) return [[{ total: 3 }]];
            if (sql.includes('GROUP BY r.numero_radicado')) {
                assert.match(sql, /ORDER BY MAX\(COALESCE\(r\.fecha_hora_recepcion, r\.fecha_creacion\)\) DESC, r\.numero_radicado DESC\s+LIMIT \? OFFSET \?/);
                return [[{ numero_radicado: 'RAD-AGRUPADO-B' }]];
            }
            if (sql.includes('SELECT r.*,')) {
                assert.match(sql, /AND r\.numero_radicado IN \(\?\)/);
                assert.equal(valores.at(-1), 'RAD-AGRUPADO-B');
                return [[filaGlobal(1), filaGlobal(2)]];
            }
            throw new Error('Consulta inesperada: ' + sql);
        },
        async commit() { },
        release() { }
    };

    const resultado = await consultarPagina(
        { async getConnection() { return connection; } },
        { rol: 'administrador', dependencia_id: null },
        opcionesConsulta({ pagina: '2', limite: '1', presentacion: 'agrupada' })
    );

    const paginaSql = consultas.find(({ sql }) => sql.includes('GROUP BY r.numero_radicado'));
    assert.deepEqual(paginaSql.valores.slice(-2), [1, 1]);
    assert.equal(resultado.total, 3);
    assert.equal(resultado.paginas, 3);
    assert.equal(resultado.has_more, true);
    assert.deepEqual(resultado.radicados.map(({ numero_radicado }) => numero_radicado), ['RAD-AGRUPADO-B']);
    assert.equal(resultado.radicados[0].asignaciones.length, 2);
    assert.equal(consultas.some(({ sql }) => sql.includes('SELECT r.*,') && !sql.includes('IN (')), false);
});

test('calcula respuesta interna pendiente solo para radicados respondidos', () => {
    const presentar = require('../presentacion-radicado').presentarRadicadoEnFecha;
    const base = {
        tipo_comunicacion: 'Interna', estado: 'Respondido', fecha_respuesta: '2026-11-23 10:00:00',
        termino_fecha_recepcion: '2026-11-23', termino_dias: 15, termino_tipo_dias: 'habiles',
        termino_fecha_limite_actual: '2026-12-14'
    };
    assert.equal(presentar(base, new Date()).respuesta_interna_pendiente, true);
    assert.equal(presentar({ ...base, estado: 'Recibido', fecha_respuesta: null }, new Date()).respuesta_interna_pendiente, false);
    assert.equal(presentar({ ...base, tipo_comunicacion: 'Externa' }, new Date()).respuesta_interna_pendiente, false);
    assert.equal(presentar({ ...base, estado: 'Entregado' }, new Date()).respuesta_interna_pendiente, false);
});

test('consulta revierte y explicita fallos de lectura y rollback', async () => {
    let destruida = false;
    const connection = {
        async query() { },
        async execute() { throw new Error('lectura fallida'); },
        async rollback() { throw new Error('rollback fallido'); },
        destroy() { destruida = true; },
        release() { assert.fail('No liberar una conexion destruida.'); }
    };
    await assert.rejects(consultarPagina({ async getConnection() { return connection; } },
        { rol: 'administrador', dependencia_id: null }, opcionesConsulta({ pagina: '1' })), AggregateError);
    assert.equal(destruida, true);
});

test('HTTP paginado valida filtros y deriva la vista de origen de la sesion', async t => {
    let usuario = {
        id: 98761, nombre: 'Fixture consulta', rol: 'funcionario',
        dependencia_id: 3, dependencia_nombre: 'Oficina ficticia', dependencia_activa: 1, activo: 1,
        password: 'hash-de-prueba'
    };
    const token = crearSesion(usuario.id, usuario.password);
    t.after(() => revocarSesiones(usuario.id));
    t.mock.method(pool, 'execute', async () => [[usuario]]);
    const consultas = [];
    t.mock.method(pool, 'getConnection', async () => ({
        async query() { },
        async execute(sql, values) {
            consultas.push({ sql, values });
            if (sql.includes('COALESCE(SUM')) return [[{ total: 0, hoy: 0 }]];
            if (sql.includes('AS coincide_filtros')) return [[]];
            if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }]];
            if (sql.includes('LIMIT ? OFFSET ?')) return [[]];
            throw new Error(`Consulta inesperada: ${sql}`);
        },
        async commit() { },
        release() { }
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    const url = `http://127.0.0.1:${server.address().port}`;
    const headers = { Authorization: `Bearer ${token}` };
    for (const ruta of [
        '/api/radicados?pagina=0',
        '/api/radicados?pagina=1&criticos=si', '/api/radicados?pagina=1&vista=otra',
        '/api/alertas?pagina=1',
        '/api/alertas?pagina=1&dependencia_id=3.5'
    ]) assert.equal((await fetch(url + ruta, { headers })).status, 400);
    for (const ruta of [
        '/api/radicados', '/api/alertas?dependencia_id=3',
        '/api/radicados?pagina=402', '/api/alertas?pagina=402&dependencia_id=3',
        '/api/radicados?pagina=1&limite=101'
    ]) assert.equal((await fetch(url + ruta, { headers })).status, 422);
    assert.equal((await fetch(url + '/api/alertas?pagina=1&dependencia_id=4', { headers })).status, 403);
    const generados = await fetch(url + '/api/radicados?pagina=1&vista=generados', { headers });
    assert.equal(generados.status, 200);
    const resultadoGenerados = await generados.json();
    assert.equal(resultadoGenerados.vista, 'generados');
    assert.deepEqual(resultadoGenerados.radicados, []);
    assert.equal(consultas.length, 4);
    assert.ok(consultas.every(({ sql }) => /dependencia_remitente_id = \?/.test(sql)));
    assert.ok(consultas.every(({ sql }) => /tipo_comunicacion.*interna/.test(sql)));
    const adminToken = crearSesion(98762, 'hash-de-prueba');
    t.after(() => revocarSesiones(98762));
    usuario = {
        id: 98762, nombre: 'Fixture admin', rol: 'administrador',
        dependencia_id: null, activo: 1, password: 'hash-de-prueba'
    };
    const respuestaAdmin = await fetch(url + '/api/radicados?pagina=1&vista=generados', {
        headers: { Authorization: 'Bearer ' + adminToken }
    });
    assert.equal(respuestaAdmin.status, 403);
});
