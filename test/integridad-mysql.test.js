const test = require('node:test');
const assert = require('node:assert/strict');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');

test('024 MySQL: referencias, unicidad, repetición y concurrencia con esquema creado desde migraciones', {
    skip: process.env.TEST_INTEGRIDAD_MYSQL !== '1',
}, async t => {
    const entorno = await crearEntornoMysql(t, 'integridad');
    const pool = require('../db');
    entorno.registrarPool(pool);
    const [[seleccion]] = await pool.query('SELECT DATABASE() AS base');
    assert.equal(seleccion.base, entorno.nombre);

    const migracion = require('../migrations/024_integridad_referencial');
    assert.deepEqual(await migracion.migrarIntegridad(pool), {
        estado: 'aplicada', cambios: 0, aplicada: true,
    });

    const [dependenciaA] = await pool.execute(
        'INSERT INTO dependencias(nombre,activo) VALUES (?,1)', ['Oficina ficticia A']
    );
    const [dependenciaB] = await pool.execute(
        'INSERT INTO dependencias(nombre,activo) VALUES (?,1)', ['Oficina ficticia B']
    );
    const [usuario] = await pool.execute(
        `INSERT INTO usuarios(nombre,email,password,rol,dependencia_id,activo)
         VALUES ('Actor ficticio','actor-integridad@example.test','no-utilizable','funcionario',?,1)`,
        [dependenciaA.insertId]
    );
    const [tipo] = await pool.execute(
        `INSERT INTO tipos_tramite(codigo,nombre,categoria_general,requiere_respuesta)
         VALUES ('fixture024','Trámite ficticio','peticion_general',1)`
    );
    const [otroTipo] = await pool.execute(
        `INSERT INTO tipos_tramite(codigo,nombre,categoria_general,requiere_respuesta)
         VALUES ('fixture024b','Otro ficticio','consulta',1)`
    );
    const [termino] = await pool.execute(
        `INSERT INTO terminos_legales(tipo_tramite_id,dias,tipo_dias,fundamento_legal,vigente_desde)
         VALUES (?,15,'habiles','Norma ficticia','2000-01-01')`,
        [tipo.insertId]
    );

    async function radicar(numero, global = false) {
        await pool.execute(
            `INSERT INTO radicados(numero_radicado,tipo_documento,tipo_comunicacion,
                tiempo_de_respuesta,remitente_nombre,remitente_documento,remitente_telefono,
                dependencia_destino,dependencia_destino_id,asunto_documento,usuario_recibe,
                fecha_hora_recepcion,destino_todas_dependencias)
             VALUES (?,'Solicitud','Externa','15 dias habiles','Persona ficticia','000','000',
                'Oficina ficticia A',?,'Prueba ficticia','Ventanilla ficticia',
                '2026-01-01 09:00:00',?)`,
            [numero, dependenciaA.insertId, Number(global)]
        );
    }
    await radicar('FIX-024-A');
    await radicar('FIX-024-B');
    await radicar('FIX-024-GLOBAL', true);
    await pool.execute(
        `INSERT INTO radicado_dependencias(numero_radicado,dependencia_id)
         VALUES ('FIX-024-GLOBAL',?),('FIX-024-GLOBAL',?)`,
        [dependenciaA.insertId, dependenciaB.insertId]
    );
    await pool.execute(
        `INSERT INTO radicado_terminos(numero_radicado,tipo_tramite_id,termino_legal_id,fecha_recepcion,
            termino_dias_aplicado,tipo_dias_aplicado,fundamento_legal_aplicado,
            fecha_limite_inicial,fecha_limite_actual)
         VALUES ('FIX-024-A',?,?, '2026-01-01',15,'habiles','Norma ficticia','2026-01-23','2026-01-23')`,
        [tipo.insertId, termino.insertId]
    );

    await assert.rejects(
        pool.execute(
            `INSERT INTO radicado_terminos(numero_radicado,tipo_tramite_id,fecha_recepcion)
             VALUES ('RADICADO-INEXISTENTE',?,'2026-01-01')`,
            [tipo.insertId]
        ),
        error => ['ER_NO_REFERENCED_ROW_2', 'ER_NO_REFERENCED_ROW'].includes(error.code)
    );
    await assert.rejects(
        pool.execute(
            `INSERT INTO respuestas_radicado(numero_radicado,contenido,usuario_id)
             VALUES ('FIX-024-A','Respuesta ficticia duplicada',?)`,
            [usuario.insertId]
        ).then(() => pool.execute(
            `INSERT INTO respuestas_radicado(numero_radicado,contenido,usuario_id)
             VALUES ('FIX-024-A','Otra respuesta ficticia',?)`,
            [usuario.insertId]
        )),
        { code: 'ER_DUP_ENTRY' }
    );
    await assert.rejects(
        pool.execute(
            `INSERT INTO intentos_radicacion(actor_id,clave,huella)
             VALUES (999999,'00000000-0000-4000-8000-000000000001',REPEAT('a',64))`
        ),
        error => ['ER_NO_REFERENCED_ROW_2', 'ER_NO_REFERENCED_ROW'].includes(error.code)
    );

    const [[asignacionGlobalA]] = await pool.execute(
        `SELECT id FROM radicado_dependencias
         WHERE numero_radicado='FIX-024-GLOBAL' AND dependencia_id=?`,
        [dependenciaA.insertId]
    );
    const [[asignacionGlobalB]] = await pool.execute(
        `SELECT id FROM radicado_dependencias
         WHERE numero_radicado='FIX-024-GLOBAL' AND dependencia_id=?`,
        [dependenciaB.insertId]
    );
    assert.ok(asignacionGlobalA);
    assert.ok(asignacionGlobalB);
    const [respuestaGlobalA] = await pool.execute(
        `INSERT INTO respuestas_radicado(numero_radicado,radicado_dependencia_id,contenido,usuario_id)
         VALUES ('FIX-024-GLOBAL',?,'Respuesta ficticia A',?)`,
        [asignacionGlobalA.id, usuario.insertId]
    );
    assert.ok(respuestaGlobalA.insertId);
    const [respuestaGlobalB] = await pool.execute(
        `INSERT INTO respuestas_radicado(numero_radicado,radicado_dependencia_id,contenido,usuario_id)
         VALUES ('FIX-024-GLOBAL',?,'Respuesta ficticia B',?)`,
        [asignacionGlobalB.id, usuario.insertId]
    );
    assert.ok(respuestaGlobalB.insertId);

    const conexionA = await pool.getConnection();
    const conexionB = await pool.getConnection();
    try {
        const sql = `INSERT INTO respuestas_radicado(numero_radicado,contenido,usuario_id)
                     VALUES ('FIX-024-B','Respuesta concurrente ficticia',?)`;
        const resultados = await Promise.allSettled([
            conexionA.execute(sql, [usuario.insertId]),
            conexionB.execute(sql, [usuario.insertId]),
        ]);
        assert.equal(resultados.filter(resultado => resultado.status === 'fulfilled').length, 1);
        assert.equal(
            resultados.find(resultado => resultado.status === 'rejected').reason.code,
            'ER_DUP_ENTRY'
        );
    } finally {
        conexionA.release();
        conexionB.release();
    }

    assert.deepEqual(await migracion.migrarIntegridad(pool, { aplicar: true }), {
        estado: 'aplicada', cambios: 0, aplicada: true,
    });
    const [[respuestas]] = await pool.execute(
        `SELECT COUNT(*) AS total FROM respuestas_radicado
         WHERE numero_radicado IN ('FIX-024-A','FIX-024-B','FIX-024-GLOBAL')`
    );
    assert.equal(Number(respuestas.total), 4);
    assert.equal(await require('../migrations/035_portal_esquema_compatible').verificar(pool), true);
    entorno.marcarVerificada();
});
