const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PDFDocument } = require('pdf-lib');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');

test('portal externo autentica, protege PDF y cierra entrega con idempotencia hibrida', {
    skip: process.env.TEST_PORTAL_PUBLICO_MYSQL !== '1',
}, async t => {
    const entorno = await crearEntornoMysql(t, 'portalapi');
    const claveAnterior = process.env.PORTAL_PIN_ENCRYPTION_KEY;
    process.env.PORTAL_PIN_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
    t.after(() => {
        if (claveAnterior === undefined) delete process.env.PORTAL_PIN_ENCRYPTION_KEY;
        else process.env.PORTAL_PIN_ENCRYPTION_KEY = claveAnterior;
    });
    const pool = require('../db');
    const {
        crearAccesoPortal, emitirPinPortal, registrarAcuseWeb, DURACION_TOKEN_MS
    } = require('../portal-externo');
    entorno.registrarPool(pool);
    assert.equal((await pool.query('SELECT DATABASE() AS nombre'))[0][0].nombre, entorno.nombre);
    const [[traslados]] = await pool.execute(
        `SELECT COUNT(*) AS total FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='solicitudes_traslado'`
    );
    if (Number(traslados.total) === 0) {
        await require('../migrations/023_solicitudes_traslado')(pool);
    }
    const [[intentos]] = await pool.execute(
        `SELECT COUNT(*) AS total FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='intentos_radicacion'`
    );
    if (Number(intentos.total) === 0) {
        const sqlOriginal = await fs.readFile(
            path.join(__dirname, '../migrations/022_idempotencia_radicacion.sql'), 'utf8'
        );
        const [[columnaRadicado]] = await pool.execute(
            `SELECT COLUMN_TYPE,CHARACTER_SET_NAME,COLLATION_NAME
             FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='radicados'
               AND COLUMN_NAME='numero_radicado'`
        );
        assert.ok(columnaRadicado, 'La base temporal debe tener radicados.numero_radicado.');
        const tipoRadicado = `${columnaRadicado.COLUMN_TYPE} CHARACTER SET ${columnaRadicado.CHARACTER_SET_NAME} COLLATE ${columnaRadicado.COLLATION_NAME}`;
        const sqlIdempotencia = sqlOriginal.replace(
            /numero_radicado VARCHAR\(100\) NULL/,
            `numero_radicado ${tipoRadicado} NULL`
        );
        assert.notEqual(sqlIdempotencia, sqlOriginal, 'El fixture 022 debe adaptar tipo y colación dentro de la base temporal.');
        await pool.query(sqlIdempotencia);
    }
    await require('../migrations/024_integridad_referencial')
        .migrarIntegridad(pool, { aplicar: true });
    await require('../migrations/025_seguimiento_entrega')
        .migrarEntregas(pool, { aplicar: true });
    await require('../migrations/026_documentos_entrega')
        .migrarDocumentosEntrega(pool, { aplicar: true });
    await require('../migrations/028_rol_actor_historial')
        .migrarRolActor(pool, { aplicar: true });
    await require('../migrations/030_estado_entregado')
        .migrarEstadoEntregado(pool, { aplicar: true });
    await require('../migrations/031_responsable_global_externo')
        .migrar(pool, { aplicar: true });
    await require('../migrations/036_numero_radicado_respuesta')
        .migrar(pool, { aplicar: true });
    assert.equal(await require('../migrations/035_portal_esquema_compatible').verificar(pool), true);

    const numero = 'RAD-20261203-9001';
    await pool.execute(`INSERT INTO radicados(numero_radicado,tipo_documento,tipo_comunicacion,
        tiempo_de_respuesta,remitente_nombre,remitente_documento,remitente_telefono,
        dependencia_destino,asunto_documento,usuario_recibe,estado,fecha_hora_recepcion,
        destino_todas_dependencias,requiere_respuesta)
        VALUES (?,'Solicitud','Externa','15 dias habiles','Persona externa','12345','0000000000',
        'Dependencia de prueba','Asunto publico','Ventanilla de prueba','Respondido',
        '2026-12-03 12:00:00',0,1)`, [numero]);
    const [actor] = await pool.execute(
        `INSERT INTO usuarios(nombre,email,password,rol,dependencia_id,activo)
         VALUES ('Actor portal','actor-portal@example.test','no-utilizable','ventanilla',NULL,1)`
    );
    const [dependenciaFuncionario] = await pool.execute(
        `INSERT INTO dependencias(nombre) VALUES ('Dependencia funcionario portal')`
    );
    const [funcionario] = await pool.execute(
        `INSERT INTO usuarios(nombre,email,password,rol,dependencia_id,activo)
         VALUES ('Funcionario portal','funcionario-portal@example.test','no-utilizable','funcionario',?,1)`,
        [dependenciaFuncionario.insertId]
    );
    const [dependenciaAjena] = await pool.execute(
        `INSERT INTO dependencias(nombre) VALUES ('Dependencia ajena portal')`
    );
    const [funcionarioAjeno] = await pool.execute(
        `INSERT INTO usuarios(nombre,email,password,rol,dependencia_id,activo)
         VALUES ('Funcionario ajeno portal','funcionario-ajeno-portal@example.test','no-utilizable','funcionario',?,1)`,
        [dependenciaAjena.insertId]
    );
    await pool.execute(
        'UPDATE radicados SET dependencia_destino_id=? WHERE numero_radicado=?',
        [dependenciaFuncionario.insertId, numero]
    );
    const [respuesta] = await pool.execute(
        `INSERT INTO respuestas_radicado(numero_radicado,contenido,usuario_id)
         VALUES (?, 'Respuesta publica de prueba', ?)`, [numero, actor.insertId]
    );
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const contenido = Buffer.from(await pdf.save({ useObjectStreams: false }));
    const rutaRelativa = 'respuestas/portal-fase2.pdf';
    await fs.mkdir(path.join(entorno.uploads, 'respuestas'), { recursive: true });
    await fs.writeFile(path.join(entorno.uploads, rutaRelativa), contenido);
    await pool.execute(`INSERT INTO documentos_respuesta
        (respuesta_id,nombre_archivo,ruta_archivo,tipo_mime,tamano_bytes)
        VALUES (?,'respuesta-publica.pdf',?,'application/pdf',?)`,
    [respuesta.insertId, rutaRelativa, contenido.length]);
    const acceso = await crearAccesoPortal(pool, numero, new Date('2026-12-03T17:00:00.000Z'));
    assert.equal(acceso.disponible, true);
    assert.match(acceso.pin, /^\d{8}$/);
    const [[accesoGuardado]] = await pool.execute(
        'SELECT pin_hash,pin_cifrado FROM portal_accesos_radicado WHERE numero_radicado=?', [numero]
    );
    assert.notEqual(accesoGuardado.pin_cifrado.toString(), acceso.pin);
    assert.equal(accesoGuardado.pin_cifrado.toString().startsWith('v1.'), true);
    const numeroGlobal = 'RAD-20261203-9005';
    await pool.execute(`INSERT INTO radicados(numero_radicado,tipo_documento,tipo_comunicacion,
        tiempo_de_respuesta,remitente_nombre,remitente_documento,remitente_telefono,
        dependencia_destino,dependencia_destino_id,dependencia_responsable_id,
        asunto_documento,usuario_recibe,estado,fecha_hora_recepcion,
        destino_todas_dependencias,requiere_respuesta)
        VALUES (?,'Solicitud','Externa','15 dias habiles','Persona externa','12345','0000000000',
        'Todas las dependencias',?,?, 'Asunto global','Ventanilla de prueba','Respondido',
        '2026-12-03 12:00:00',1,1)`,
    [numeroGlobal, dependenciaFuncionario.insertId, dependenciaFuncionario.insertId]);
    await pool.execute(
        'INSERT INTO radicado_dependencias(numero_radicado,dependencia_id) VALUES (?,?),(?,?)',
        [numeroGlobal, dependenciaFuncionario.insertId, numeroGlobal, dependenciaAjena.insertId]);
    const accesoGlobal = await crearAccesoPortal(pool, numeroGlobal, new Date('2026-12-03T17:00:00.000Z'));
    assert.equal(accesoGlobal.disponible, true);
    assert.equal(DURACION_TOKEN_MS, 15 * 60 * 1000);

    const app = require('../server');
    const servidor = app.listen(0, '127.0.0.1');
    await once(servidor, 'listening');
    entorno.registrarServidor(servidor);
    const base = `http://127.0.0.1:${servidor.address().port}`;
    const headers = { Origin: 'http://localhost:5173', 'Content-Type': 'application/json' };

    const accesoHttp = await fetch(`${base}/api/public/portal/acceso`, {
        method: 'POST', headers, body: JSON.stringify({ numero_radicado: numero, pin: acceso.pin })
    });
    assert.equal(accesoHttp.status, 200);
    assert.equal(accesoHttp.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const autenticado = await accesoHttp.json();
    assert.equal(autenticado.expires_in, 900);
    assert.equal(autenticado.estado.respuesta_disponible, false);
    assert.equal(Object.hasOwn(autenticado.estado, 'respuesta_pendiente_publicacion'), false);
    assert.equal(autenticado.estado.estado, 'Recibido');
    assert.equal(autenticado.estado.documentos_disponibles, 0);
    assert.deepEqual(autenticado.estado.hitos.map(hito => hito.titulo), [
        'Radicado recibido', 'En trámite', 'Respuesta emitida', 'Entregado'
    ]);
    assert.equal(Object.hasOwn(autenticado.estado, 'observaciones'), false);
    assert.equal(Object.hasOwn(autenticado.estado, 'usuario_id'), false);
    assert.equal(Object.hasOwn(autenticado.estado.hitos[1], 'dependencia'), false);
    assert.equal(Object.hasOwn(autenticado.estado.hitos[1], 'dependencia_destino'), false);

    const tokenHeaders = { Origin: 'http://localhost:5173', Authorization: `Bearer ${autenticado.token}` };
    const { crearSesion } = require('../auth');
    const tokenInterno = crearSesion(actor.insertId, 'no-utilizable');
    const tokenFuncionario = crearSesion(funcionario.insertId, 'no-utilizable');
    const tokenFuncionarioAjeno = crearSesion(funcionarioAjeno.insertId, 'no-utilizable');
    const intentoFuncionario = await fetch(`${base}/api/radicados/${numero}/respuesta/publicacion`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenFuncionario}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ respuesta_id: respuesta.insertId, accion: 'publicar' })
    });
    assert.equal(intentoFuncionario.status, 403);
    const publicar = await fetch(`${base}/api/radicados/${numero}/respuesta/publicacion`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ respuesta_id: respuesta.insertId, accion: 'publicar' })
    });
    assert.equal(publicar.status, 200);
    const publicacionBody = await publicar.json();
    assert.equal(publicacionBody.estado, 'publicada');
    assert.equal(publicacionBody.publicacion.actor_nombre, 'Actor portal');
    assert.equal(publicacionBody.publicacion.actor_rol, 'ventanilla');
    const retirarAntesDelAcuse = await fetch(`${base}/api/radicados/${numero}/respuesta/publicacion`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ respuesta_id: respuesta.insertId, accion: 'retirar' })
    });
    assert.equal(retirarAntesDelAcuse.status, 200);
    const estado = await fetch(`${base}/api/public/portal/estado`, { headers: tokenHeaders });
    assert.equal(estado.status, 200);
    assert.equal((await estado.clone().json()).estado.respuesta_disponible, false);
    const republicar = await fetch(`${base}/api/radicados/${numero}/respuesta/publicacion`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ respuesta_id: respuesta.insertId, accion: 'publicar' })
    });
    assert.equal(republicar.status, 200);
    const estadoFinal = await fetch(`${base}/api/public/portal/estado`, { headers: tokenHeaders });
    assert.equal(estadoFinal.status, 200);
    const estadoPublicado = (await estadoFinal.json()).estado;
    assert.equal(estadoPublicado.respuesta_disponible, true);
    assert.equal(estadoPublicado.documentos[0].descargado, false);
    assert.equal(estadoPublicado.numero_radicado, numero);
    const documento = await pool.query('SELECT id FROM documentos_respuesta WHERE respuesta_id=?', [respuesta.insertId]);
    const pdfHttp = await fetch(`${base}/api/public/portal/respuesta/${documento[0][0].id}`, { headers: tokenHeaders });
    assert.equal(pdfHttp.status, 200);
    assert.equal(pdfHttp.headers.get('content-type'), 'application/pdf');
    assert.match(pdfHttp.headers.get('content-disposition'), /attachment/);
    assert.equal(pdfHttp.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(pdfHttp.headers.get('cache-control'), 'no-store');
    assert.equal(Buffer.compare(Buffer.from(await pdfHttp.arrayBuffer()), contenido), 0);
    const pdfReintentado = await fetch(`${base}/api/public/portal/respuesta/${documento[0][0].id}`, { headers: tokenHeaders });
    assert.equal(pdfReintentado.status, 200);
    await pdfReintentado.arrayBuffer();
    const [[conteoDescargas]] = await pool.execute(
        `SELECT COUNT(*) AS total FROM eventos_portal_respuesta
         WHERE respuesta_id=? AND documento_id=? AND tipo='descarga'`,
        [respuesta.insertId, documento[0][0].id]
    );
    assert.equal(Number(conteoDescargas.total), 1);

    const claveAcuse = randomUUID();
    const acuseHttp = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: { ...tokenHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': claveAcuse },
        body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true })
    });
    assert.equal(acuseHttp.status, 201);
    const acuseInicial = await acuseHttp.json();
    assert.equal(acuseInicial.replayed, false);
    assert.equal(acuseInicial.acuse.canal, 'digital_web');
    assert.equal(acuseInicial.estado.estado, 'Entregado');
    const [[estadoTrasAcuse]] = await pool.execute('SELECT estado FROM radicados WHERE numero_radicado=?', [numero]);
    assert.equal(estadoTrasAcuse.estado, 'Entregado');
    const [[conteoInicial]] = await pool.execute('SELECT COUNT(*) AS total FROM entregas_web_ciudadano WHERE numero_radicado=?', [numero]);
    assert.equal(Number(conteoInicial.total), 1);
    const [registroFisicoConWeb] = await pool.execute(`INSERT INTO registros_entrega_respuesta
        (respuesta_id,canal,resultado,destinatario,destino,fecha_actuacion_utc,observaciones,
         actor_id,actor_nombre,clave,huella,creado_en_utc)
        VALUES (?,'presencial','entrega_acreditada','Persona externa','Oficina de prueba',
        '2026-12-03 12:02:00','Entrega presencial de prueba',?,?,?,REPEAT('b',64),UTC_TIMESTAMP(6))`,
    [respuesta.insertId, actor.insertId, 'Actor portal', randomUUID()]);
    const anulacionFisicaConWeb = await fetch(`${base}/api/radicados/${numero}/entregas/${registroFisicoConWeb.insertId}/anulacion`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'Correccion de entrega fisica de prueba' })
    });
    assert.equal(anulacionFisicaConWeb.status, 200);
    assert.equal((await anulacionFisicaConWeb.json()).estado, 'Entregado');
    const [[estadoTrasAnulacionFisica]] = await pool.execute(
        'SELECT estado FROM radicados WHERE numero_radicado=?', [numero]
    );
    assert.equal(estadoTrasAnulacionFisica.estado, 'Entregado');
    const [[registroFisicoAnulado]] = await pool.execute(
        'SELECT anulado_en_utc FROM registros_entrega_respuesta WHERE id=?', [registroFisicoConWeb.insertId]
    );
    assert.ok(registroFisicoAnulado.anulado_en_utc);
    const reanulacionFisicaConWeb = await fetch(`${base}/api/radicados/${numero}/entregas/${registroFisicoConWeb.insertId}/anulacion`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'Correccion de entrega fisica de prueba' })
    });
    assert.equal(reanulacionFisicaConWeb.status, 200);
    assert.equal((await reanulacionFisicaConWeb.json()).estado, 'Entregado');

    const replay = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: { ...tokenHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': claveAcuse },
        body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true })
    });
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.replayed, true);
    assert.equal(replayBody.acuse.id, acuseInicial.acuse.id);
    const [[conteoTrasReplay]] = await pool.execute(
        'SELECT COUNT(*) AS total FROM entregas_web_ciudadano WHERE numero_radicado=?',
        [numero]
    );
    assert.equal(Number(conteoTrasReplay.total), 1);

    const claveDistinta = randomUUID();
    const segundoIntento = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: { ...tokenHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': claveDistinta },
        body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true })
    });
    assert.equal(segundoIntento.status, 409);

    const claveActorDistinto = randomUUID();
    const actorDistinto = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: { ...tokenHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': claveActorDistinto },
        body: JSON.stringify({ actor_tipo: 'entidad_externa', confirmado: true })
    });
    assert.equal(actorDistinto.status, 409);

    const numeroFisico = 'RAD-20261203-9002';
    await pool.execute(`INSERT INTO radicados(numero_radicado,tipo_documento,tipo_comunicacion,
        tiempo_de_respuesta,remitente_nombre,remitente_documento,remitente_telefono,
        dependencia_destino,asunto_documento,usuario_recibe,estado,fecha_hora_recepcion,
        destino_todas_dependencias,requiere_respuesta)
        VALUES (?,'Solicitud','Externa','15 dias habiles','Persona externa','12346','0000000000',
        'Dependencia de prueba','Asunto fisico','Ventanilla de prueba','Respondido',
        '2026-12-03 12:00:00',0,1)`, [numeroFisico]);
    const [respuestaFisica] = await pool.execute(
        `INSERT INTO respuestas_radicado(numero_radicado,contenido,usuario_id,fecha_envio)
          VALUES (?, 'Respuesta para prueba fisica', ?, '2026-12-03 12:01:00')`, [numeroFisico, actor.insertId]
    );
    const rutaFisica = 'respuestas/portal-fisica.pdf';
    await fs.writeFile(path.join(entorno.uploads, rutaFisica), contenido);
    await pool.execute(
        `INSERT INTO publicaciones_portal_respuesta
            (respuesta_id,numero_radicado,accion,actor_id,actor_nombre,actor_rol,ocurrido_en_utc)
          VALUES (?,?,'publicada',?,'Actor portal','ventanilla',UTC_TIMESTAMP(6))`,
        [respuestaFisica.insertId, numeroFisico, actor.insertId]);
    const [documentoFisico] = await pool.execute(
        `INSERT INTO documentos_respuesta
            (respuesta_id,nombre_archivo,ruta_archivo,tipo_mime,tamano_bytes)
         VALUES (?,'respuesta-fisica.pdf',?,'application/pdf',?)`,
        [respuestaFisica.insertId, rutaFisica, contenido.length]
    );
    await pool.execute(
        `INSERT INTO eventos_portal_respuesta(numero_radicado,respuesta_id,tipo,ocurrido_en_utc)
          VALUES (?,?,'descarga',UTC_TIMESTAMP(6))`, [numeroFisico, respuestaFisica.insertId]);
    await pool.execute(`INSERT INTO registros_entrega_respuesta
        (respuesta_id,canal,resultado,destinatario,destino,fecha_actuacion_utc,observaciones,
         actor_id,actor_nombre,clave,huella,creado_en_utc)
        VALUES (?,'presencial','entrega_acreditada','Persona externa','Oficina de prueba',
        '2026-12-03 12:02:00','Entrega presencial de prueba',?,?,?,REPEAT('a',64),UTC_TIMESTAMP(6))`,
    [respuestaFisica.insertId, actor.insertId, 'Actor portal', randomUUID()]);
    const accesoFisico = await crearAccesoPortal(pool, numeroFisico, new Date('2026-12-03T17:00:00.000Z'));
    const accesoFisicoHttp = await fetch(`${base}/api/public/portal/acceso`, {
        method: 'POST', headers, body: JSON.stringify({ numero_radicado: numeroFisico, pin: accesoFisico.pin })
    });
    assert.equal(accesoFisicoHttp.status, 200);
    const estadoFisico = await accesoFisicoHttp.json();
    const conexionRetiroConcurrente = await pool.getConnection();
    let descargaEsperando;
    try {
        await conexionRetiroConcurrente.beginTransaction();
        await conexionRetiroConcurrente.execute(
            'SELECT numero_radicado FROM radicados WHERE numero_radicado=? FOR UPDATE',
            [numeroFisico]
        );
        descargaEsperando = fetch(
            `${base}/api/public/portal/respuesta/${documentoFisico.insertId}`,
            { headers: { Origin: headers.Origin, Authorization: `Bearer ${estadoFisico.token}` } }
        );
        await new Promise(resolve => setImmediate(resolve));
        await conexionRetiroConcurrente.execute(
            `INSERT INTO publicaciones_portal_respuesta
                (respuesta_id,numero_radicado,accion,actor_id,actor_nombre,actor_rol,ocurrido_en_utc)
             VALUES (?,?,'retirada',?,'Actor portal','ventanilla',UTC_TIMESTAMP(6))`,
            [respuestaFisica.insertId, numeroFisico, actor.insertId]
        );
        await conexionRetiroConcurrente.commit();
        const descargaTrasRetiro = await descargaEsperando;
        assert.equal(descargaTrasRetiro.status, 404);
        const [[eventosTrasRetiro]] = await pool.execute(
            `SELECT COUNT(*) AS total FROM eventos_portal_respuesta
             WHERE respuesta_id=? AND documento_id=? AND tipo='descarga'`,
            [respuestaFisica.insertId, documentoFisico.insertId]
        );
        assert.equal(Number(eventosTrasRetiro.total), 0);
    } finally {
        if (conexionRetiroConcurrente) {
            try { await conexionRetiroConcurrente.rollback(); } catch { /* ya confirmada */ }
            conexionRetiroConcurrente.release();
        }
    }
    const acuseFisico = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${estadoFisico.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true })
    });
    assert.equal(acuseFisico.status, 409);
    const claveEnOtroRadicado = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${estadoFisico.token}`, 'Content-Type': 'application/json', 'Idempotency-Key': claveAcuse },
        body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true })
    });
    assert.equal(claveEnOtroRadicado.status, 409);

    // SEC-115: entrega en persona, publicación posterior y copia por el portal.
    const numeroCopia = 'RAD-20261203-9015';
    await pool.execute(`INSERT INTO radicados(numero_radicado,tipo_documento,tipo_comunicacion,
        tiempo_de_respuesta,remitente_nombre,remitente_documento,remitente_telefono,
        dependencia_destino,asunto_documento,usuario_recibe,estado,fecha_hora_recepcion,
        destino_todas_dependencias,requiere_respuesta)
        VALUES (?,'Solicitud','Externa','15 dias habiles','Persona externa','12348','0000000000',
        'Dependencia de prueba','Asunto copia','Ventanilla de prueba','Respondido',
        '2026-12-03 12:00:00',0,1)`, [numeroCopia]);
    const [respuestaCopia] = await pool.execute(
        `INSERT INTO respuestas_radicado(numero_radicado,contenido,usuario_id,fecha_envio)
         VALUES (?, 'Respuesta para copia', ?, '2026-12-03 12:01:00')`, [numeroCopia, actor.insertId]);
    await fs.writeFile(path.join(entorno.uploads, 'respuestas/portal-copia.pdf'), contenido);
    const [documentoCopia] = await pool.execute(
        `INSERT INTO documentos_respuesta(respuesta_id,nombre_archivo,ruta_archivo,tipo_mime,tamano_bytes)
         VALUES (?,'respuesta-copia.pdf','respuestas/portal-copia.pdf','application/pdf',?)`,
        [respuestaCopia.insertId, contenido.length]);
    await pool.execute(
        `INSERT INTO historial_radicado(numero_radicado,campo_modificado,valor_anterior,valor_nuevo,
            usuario,motivo,event_type)
         VALUES (?,'respuesta_enviada','En trámite','Respondido','1','Prueba','respuesta_enviada')`, [numeroCopia]);
    const accesoCopia = await crearAccesoPortal(pool, numeroCopia, new Date('2026-12-03T17:00:00.000Z'));
    const entradaCopia = await (await fetch(`${base}/api/public/portal/acceso`, {
        method: 'POST', headers, body: JSON.stringify({ numero_radicado: numeroCopia, pin: accesoCopia.pin })
    })).json();
    assert.equal(entradaCopia.estado.estado, 'En trámite');
    const headersCopia = { Origin: headers.Origin, Authorization: `Bearer ${entradaCopia.token}` };
    const verCopia = async () => (await (await fetch(`${base}/api/public/portal/estado`, { headers: headersCopia })).json()).estado;
    const bajarCopia = () => fetch(`${base}/api/public/portal/respuesta/${documentoCopia.insertId}`, { headers: headersCopia });

    await pool.execute(`INSERT INTO registros_entrega_respuesta
        (respuesta_id,canal,resultado,destinatario,destino,fecha_actuacion_utc,observaciones,
         actor_id,actor_nombre,clave,huella,creado_en_utc)
        VALUES (?,'presencial','entrega_acreditada','Persona externa','Oficina de prueba',
        '2026-12-03 12:02:00','Entrega presencial de prueba',?,?,?,REPEAT('c',64),UTC_TIMESTAMP(6))`,
    [respuestaCopia.insertId, actor.insertId, 'Actor portal', randomUUID()]);
    await pool.execute("UPDATE radicados SET estado='Entregado' WHERE numero_radicado=?", [numeroCopia]);
    const entregadoSinPublicar = await verCopia();
    assert.equal(entregadoSinPublicar.estado, 'Entregado');
    assert.equal(entregadoSinPublicar.respuesta_disponible, false);
    assert.deepEqual(entregadoSinPublicar.hitos.map(hito => hito.estado), Array(4).fill('completado'));
    assert.equal(entregadoSinPublicar.hitos[2].fecha, null);
    assert.equal((await bajarCopia()).status, 404);

    const publicarCopia = await fetch(`${base}/api/radicados/${numeroCopia}/respuesta/publicacion`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ respuesta_id: respuestaCopia.insertId, accion: 'publicar' })
    });
    assert.equal(publicarCopia.status, 200);
    for (let i = 0; i < 2; i++) {
        const copia = await bajarCopia();
        assert.equal(copia.status, 200);
        assert.equal(Buffer.compare(Buffer.from(await copia.arrayBuffer()), contenido), 0);
    }
    const acuseCopia = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: { ...headersCopia, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true })
    });
    assert.equal(acuseCopia.status, 409);
    assert.equal((await verCopia()).estado, 'Entregado');
    const [[entregasCopia]] = await pool.execute(
        `SELECT (SELECT COUNT(*) FROM entregas_web_ciudadano WHERE respuesta_id=?) AS web,
                (SELECT COUNT(*) FROM registros_entrega_respuesta WHERE respuesta_id=?) AS fisicas`,
        [respuestaCopia.insertId, respuestaCopia.insertId]);
    assert.equal(Number(entregasCopia.web), 0);
    assert.equal(Number(entregasCopia.fisicas), 1);

    // SEC-115: el catálogo se revalida y queda bloqueado hasta confirmar.
    const { revalidarCatalogoRadicacion } = require('../catalogo-radicacion');
    const [[tramite]] = await pool.execute('SELECT id FROM tipos_tramite WHERE activo=TRUE ORDER BY id LIMIT 1');
    assert.ok(tramite, 'El esquema de prueba debe incluir un trámite activo.');
    const solicitud = {
        dependenciaIds: [dependenciaAjena.insertId, dependenciaFuncionario.insertId], tipoTramiteId: tramite.id
    };
    const radicando = await pool.getConnection();
    const desactivando = await pool.getConnection();
    try {
        await desactivando.query('SET SESSION innodb_lock_wait_timeout=1');
        await radicando.beginTransaction();
        const activo = await revalidarCatalogoRadicacion(radicando, solicitud);
        assert.equal(activo.dependencias.size, 2);
        assert.equal(activo.tramiteActivo, true);
        await assert.rejects(desactivando.execute(
            'UPDATE dependencias SET activo=0 WHERE id=?', [dependenciaAjena.insertId]), { code: 'ER_LOCK_WAIT_TIMEOUT' });
        await assert.rejects(desactivando.execute(
            'UPDATE tipos_tramite SET activo=0 WHERE id=?', [tramite.id]), { code: 'ER_LOCK_WAIT_TIMEOUT' });
        await radicando.rollback();
        await desactivando.execute('UPDATE dependencias SET activo=0 WHERE id=?', [dependenciaAjena.insertId]);
        await desactivando.execute('UPDATE tipos_tramite SET activo=0 WHERE id=?', [tramite.id]);
        await radicando.beginTransaction();
        const inactivo = await revalidarCatalogoRadicacion(radicando, solicitud);
        assert.deepEqual([...inactivo.dependencias.keys()], [dependenciaFuncionario.insertId]);
        assert.equal(inactivo.tramiteActivo, false);
        await radicando.rollback();
        await desactivando.execute('UPDATE dependencias SET activo=1 WHERE id=?', [dependenciaAjena.insertId]);
        await desactivando.execute('UPDATE tipos_tramite SET activo=1 WHERE id=?', [tramite.id]);
        await desactivando.query('SET SESSION innodb_lock_wait_timeout=DEFAULT');
    } finally {
        radicando.release();
        desactivando.release();
    }

    const numeroConcurrencia = 'RAD-20261203-9003';
    await pool.execute(`INSERT INTO radicados(numero_radicado,tipo_documento,tipo_comunicacion,
        tiempo_de_respuesta,remitente_nombre,remitente_documento,remitente_telefono,
        dependencia_destino,asunto_documento,usuario_recibe,estado,fecha_hora_recepcion,
        destino_todas_dependencias,requiere_respuesta)
        VALUES (?,'Solicitud','Externa','15 dias habiles','Persona externa','12347','0000000000',
        'Dependencia de prueba','Asunto concurrencia','Ventanilla de prueba','Respondido',
        '2026-12-03 12:00:00',0,1)`, [numeroConcurrencia]);
    const [respuestaConcurrente] = await pool.execute(
        `INSERT INTO respuestas_radicado(numero_radicado,contenido,usuario_id,fecha_envio)
         VALUES (?, 'Respuesta para prueba concurrente', ?, '2026-12-03 12:01:00')`, [numeroConcurrencia, actor.insertId]
    );
    await pool.execute(
        `INSERT INTO publicaciones_portal_respuesta
            (respuesta_id,numero_radicado,accion,actor_id,actor_nombre,actor_rol,ocurrido_en_utc)
         VALUES (?,?,'publicada',?,'Actor portal','ventanilla',UTC_TIMESTAMP(6))`,
        [respuestaConcurrente.insertId, numeroConcurrencia, actor.insertId]);
    await pool.execute(
        `INSERT INTO eventos_portal_respuesta(numero_radicado,respuesta_id,tipo,ocurrido_en_utc)
         VALUES (?,?,'descarga',UTC_TIMESTAMP(6))`, [numeroConcurrencia, respuestaConcurrente.insertId]);
    const accesoConcurrente = await crearAccesoPortal(pool, numeroConcurrencia, new Date('2026-12-03T17:00:00.000Z'));
    const accesoConcurrenteHttp = await fetch(`${base}/api/public/portal/acceso`, {
        method: 'POST', headers, body: JSON.stringify({ numero_radicado: numeroConcurrencia, pin: accesoConcurrente.pin })
    });
    const estadoConcurrente = await accesoConcurrenteHttp.json();
    const headersConcurrentes = {
        Origin: headers.Origin, Authorization: `Bearer ${estadoConcurrente.token}`, 'Content-Type': 'application/json'
    };
    const concurrentes = await Promise.all([randomUUID(), randomUUID()].map(clave => fetch(
        `${base}/api/public/portal/acuse`, {
            method: 'POST', headers: { ...headersConcurrentes, 'Idempotency-Key': clave },
            body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true })
        }
    )));
    assert.deepEqual(concurrentes.map(respuesta => respuesta.status).sort(), [201, 409]);
    const [[conteoConcurrente]] = await pool.execute('SELECT COUNT(*) AS total FROM entregas_web_ciudadano WHERE respuesta_id=?', [respuestaConcurrente.insertId]);
    assert.equal(Number(conteoConcurrente.total), 1);

    const numeroCommitIncierto = 'RAD-20261203-9004';
    await pool.execute(`INSERT INTO radicados(numero_radicado,tipo_documento,tipo_comunicacion,
        tiempo_de_respuesta,remitente_nombre,remitente_documento,remitente_telefono,
        dependencia_destino,asunto_documento,usuario_recibe,estado,fecha_hora_recepcion,
        destino_todas_dependencias,requiere_respuesta)
        VALUES (?,'Solicitud','Externa','15 dias habiles','Persona externa','12348','0000000000',
        'Dependencia de prueba','Asunto commit incierto','Ventanilla de prueba','Respondido',
        '2026-12-03 12:00:00',0,1)`, [numeroCommitIncierto]);
    const [respuestaCommitIncierto] = await pool.execute(
        `INSERT INTO respuestas_radicado(numero_radicado,contenido,usuario_id,fecha_envio)
         VALUES (?, 'Respuesta para commit incierto', ?, '2026-12-03 12:01:00')`,
        [numeroCommitIncierto, actor.insertId]
    );
    await pool.execute(
        `INSERT INTO publicaciones_portal_respuesta
            (respuesta_id,numero_radicado,accion,actor_id,actor_nombre,actor_rol,ocurrido_en_utc)
         VALUES (?,?,'publicada',?,'Actor portal','ventanilla',UTC_TIMESTAMP(6))`,
        [respuestaCommitIncierto.insertId, numeroCommitIncierto, actor.insertId]
    );
    await pool.execute(
        `INSERT INTO eventos_portal_respuesta(numero_radicado,respuesta_id,tipo,ocurrido_en_utc)
         VALUES (?,?,'descarga',UTC_TIMESTAMP(6))`,
        [numeroCommitIncierto, respuestaCommitIncierto.insertId]
    );
    const accesoCommitIncierto = await crearAccesoPortal(
        pool,
        numeroCommitIncierto,
        new Date('2026-12-03T17:00:00.000Z')
    );
    const accesoCommitInciertoHttp = await fetch(`${base}/api/public/portal/acceso`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
            numero_radicado: numeroCommitIncierto,
            pin: accesoCommitIncierto.pin,
        }),
    });
    assert.equal(accesoCommitInciertoHttp.status, 200);
    const estadoCommitIncierto = await accesoCommitInciertoHttp.json();
    const headersCommitIncierto = {
        Origin: headers.Origin,
        Authorization: `Bearer ${estadoCommitIncierto.token}`,
        'Content-Type': 'application/json',
    };
    const claveCommitIncierto = randomUUID();
    const obtenerConexion = pool.getConnection.bind(pool);
    const falloCommit = t.mock.method(pool, 'getConnection', async () => {
        falloCommit.mock.restore();
        const connection = await obtenerConexion();
        const commit = connection.commit.bind(connection);
        const release = connection.release.bind(connection);
        connection.commit = async () => {
            await commit();
            throw Object.assign(
                new Error('Conexion ficticia perdida despues del COMMIT'),
                { code: 'FIXTURE_COMMIT' }
            );
        };
        connection.release = () => {
            connection.commit = commit;
            connection.release = release;
            release();
        };
        return connection;
    });
    try {
        const acuseCommitIncierto = await fetch(`${base}/api/public/portal/acuse`, {
            method: 'POST',
            headers: {
                ...headersCommitIncierto,
                'Idempotency-Key': claveCommitIncierto,
            },
            body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true }),
        });
        assert.equal(acuseCommitIncierto.status, 500);
    } finally {
        falloCommit.mock.restore();
    }
    const replayCommitIncierto = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: {
            ...headersCommitIncierto,
            'Idempotency-Key': claveCommitIncierto,
        },
        body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true }),
    });
    assert.equal(replayCommitIncierto.status, 200);
    const replayCommitInciertoBody = await replayCommitIncierto.json();
    assert.equal(replayCommitInciertoBody.replayed, true);
    const [[conteoCommitIncierto]] = await pool.execute(
        'SELECT COUNT(*) AS total FROM entregas_web_ciudadano WHERE numero_radicado=?',
        [numeroCommitIncierto]
    );
    assert.equal(Number(conteoCommitIncierto.total), 1);
    const [[estadoCommitInciertoGuardado]] = await pool.execute(
        'SELECT estado FROM radicados WHERE numero_radicado=?',
        [numeroCommitIncierto]
    );
    assert.equal(estadoCommitInciertoGuardado.estado, 'Entregado');

    const reimpresion = await fetch(`${base}/api/public/portal/reimpresion/${numero}`, {
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}` },
    });
    assert.equal(reimpresion.status, 200);
    assert.deepEqual(await reimpresion.json(), {
        success: true, numero_radicado: numero, portal_pin: acceso.pin,
    });
    const reimpresionFuncionario = await fetch(`${base}/api/public/portal/reimpresion/${numero}`, {
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenFuncionario}` },
    });
    assert.equal(reimpresionFuncionario.status, 403);
    assert.equal((await reimpresionFuncionario.text()).includes(acceso.pin), false);
    const reimpresionFuncionarioAjeno = await fetch(`${base}/api/public/portal/reimpresion/${numero}`, {
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenFuncionarioAjeno}` },
    });
    assert.equal(reimpresionFuncionarioAjeno.status, 403);
    const reimpresionGlobalResponsable = await fetch(`${base}/api/public/portal/reimpresion/${numeroGlobal}`, {
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenFuncionario}` },
    });
    assert.equal(reimpresionGlobalResponsable.status, 403);
    assert.equal((await reimpresionGlobalResponsable.text()).includes(accesoGlobal.pin), false);
    const reimpresionGlobalAjena = await fetch(`${base}/api/public/portal/reimpresion/${numeroGlobal}`, {
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenFuncionarioAjeno}` },
    });
    assert.equal(reimpresionGlobalAjena.status, 403);
    const reimpresionGlobalVentanilla = await fetch(`${base}/api/public/portal/reimpresion/${numeroGlobal}`, {
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}` },
    });
    assert.equal(reimpresionGlobalVentanilla.status, 200);
    assert.equal((await reimpresionGlobalVentanilla.json()).portal_pin, accesoGlobal.pin);
    // SEC-120: un evento por cada PIN entregado, ninguno por los rechazos y nunca el PIN.
    const [consultasPin] = await pool.execute(
        `SELECT * FROM historial_radicado WHERE event_type='comprobante_pin_consultado' ORDER BY id`
    );
    assert.deepEqual(consultasPin.map(e => [e.numero_radicado, e.actor_id, e.actor_role]), [
        [numero, actor.insertId, 'ventanilla'], [numeroGlobal, actor.insertId, 'ventanilla'],
    ]);
    const historialPin = JSON.stringify(consultasPin);
    assert.equal(historialPin.includes(acceso.pin) || historialPin.includes(accesoGlobal.pin), false);
    const [[conteoRadicado]] = await pool.execute(
        'SELECT COUNT(*) AS total FROM radicados WHERE numero_radicado=?', [numero]
    );
    assert.equal(Number(conteoRadicado.total), 1);
    await pool.execute('UPDATE portal_accesos_radicado SET pin_cifrado=NULL WHERE numero_radicado=?', [numero]);
    const reimpresionAntigua = await fetch(`${base}/api/public/portal/reimpresion/${numero}`, {
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}` },
    });
    assert.equal(reimpresionAntigua.status, 409);
    const anulacion = await fetch(`${base}/api/radicados/${numero}/entregas-web/${acuseInicial.acuse.id}/anulacion`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'Anulacion administrativa de prueba' })
    });
    assert.equal(anulacion.status, 409);
    const anulacionFuncionario = await fetch(`${base}/api/radicados/${numero}/entregas-web/${acuseInicial.acuse.id}/anulacion`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenFuncionario}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ motivo: 'Intento no autorizado' })
    });
    assert.equal(anulacionFuncionario.status, 403);
    let conexionesAnulacion = 0;
    const obtenerConexionAnulacion = t.mock.method(pool, 'getConnection', async () => {
        conexionesAnulacion += 1;
        throw new Error('La anulacion web no debe abrir conexiones.');
    });
    const consultasAnulacion = [];
    const ejecutarConsulta = pool.execute.bind(pool);
    const ejecutarAnulacion = t.mock.method(pool, 'execute', async (sql, ...parametros) => {
        consultasAnulacion.push(String(sql));
        if (!/^\s*SELECT\b/i.test(String(sql))) {
            throw new Error('La anulacion web no debe escribir en la base.');
        }
        return ejecutarConsulta(sql, ...parametros);
    });
    try {
        const anulacionSinEscritura = await fetch(`${base}/api/radicados/${numero}/entregas-web/${acuseInicial.acuse.id}/anulacion`, {
            method: 'POST',
            headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ motivo: 'Segundo intento administrativo' })
        });
        assert.equal(anulacionSinEscritura.status, 409);
    } finally {
        ejecutarAnulacion.mock.restore();
        obtenerConexionAnulacion.mock.restore();
    }
    assert.equal(conexionesAnulacion, 0);
    assert.ok(consultasAnulacion.length >= 1);
    assert.ok(consultasAnulacion.every(sql => /^\s*SELECT\b/i.test(sql)));
    const retirarTrasAcuse = await fetch(`${base}/api/radicados/${numero}/respuesta/publicacion`, {
        method: 'POST',
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ respuesta_id: respuesta.insertId, accion: 'retirar' })
    });
    assert.equal(retirarTrasAcuse.status, 409);
    const [[filaNoAlterada]] = await pool.execute(
        'SELECT anulado_en_utc,motivo_anulacion FROM entregas_web_ciudadano WHERE id=?', [acuseInicial.acuse.id]
    );
    assert.equal(filaNoAlterada.anulado_en_utc, null);
    assert.equal(filaNoAlterada.motivo_anulacion, null);
    const [[estadoNoAlterado]] = await pool.execute('SELECT estado FROM radicados WHERE numero_radicado=?', [numero]);
    assert.equal(estadoNoAlterado.estado, 'Entregado');

    const invalido = await fetch(`${base}/api/public/portal/acceso`, {
        method: 'POST', headers, body: JSON.stringify({ numero_radicado: numero, pin: '00000000' })
    });
    assert.equal(invalido.status, 401);
    const sinAuth = await fetch(`${base}/api/public/portal/estado`, { headers: { Origin: headers.Origin } });
    assert.equal(sinAuth.status, 401);
    const pinSinSesion = await fetch(`${base}/api/public/portal/pin`, {
        method: 'POST', headers, body: JSON.stringify({ numero_radicado: numero })
    });
    assert.equal(pinSinSesion.status, 401);

    const antes = acceso.pin;
    await assert.rejects(emitirPinPortal(pool, numero), error => error.status === 409);
    const rotado = await emitirPinPortal(pool, numero, { rotar: true });
    assert.equal(rotado.version, 2);
    assert.notEqual(rotado.pin, antes);
    const tokenTrasRotacion = await fetch(`${base}/api/public/portal/estado`, {
        headers: tokenHeaders
    });
    assert.equal(tokenTrasRotacion.status, 401);
    const documentoTrasRotacion = await fetch(
        `${base}/api/public/portal/respuesta/${documento[0][0].id}`, { headers: tokenHeaders }
    );
    assert.equal(documentoTrasRotacion.status, 401);
    const acuseTrasRotacion = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: { ...tokenHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true })
    });
    assert.equal(acuseTrasRotacion.status, 401);
    const conexionVersionObsoleta = await pool.getConnection();
    try {
        await conexionVersionObsoleta.beginTransaction();
        await assert.rejects(
            registrarAcuseWeb(conexionVersionObsoleta, numero, {
                clave: randomUUID(), actorTipo: 'ciudadano'
            }, 1),
            error => error.status === 401
        );
        await conexionVersionObsoleta.rollback();
    } finally {
        conexionVersionObsoleta.release();
    }
    const [[conteoTrasVersionObsoleta]] = await pool.execute(
        'SELECT COUNT(*) AS total FROM entregas_web_ciudadano WHERE numero_radicado=?', [numero]
    );
    assert.equal(Number(conteoTrasVersionObsoleta.total), 1);

    // SEC-120: la rotación por HTTP queda en el historial, sin ningún PIN.
    const [administrador] = await pool.execute(
        `INSERT INTO usuarios(nombre,email,password,rol,dependencia_id,activo)
         VALUES ('Administrador portal','administrador-portal@example.test','no-utilizable','administrador',NULL,1)`
    );
    const rotarPorHttp = token => fetch(`${base}/api/public/portal/pin`, {
        method: 'POST',
        headers: { ...headers, Authorization: `Bearer ${token}` },
        body: JSON.stringify({ numero_radicado: numero, rotar: true })
    });
    assert.equal((await rotarPorHttp(tokenInterno)).status, 403);
    assert.equal((await rotarPorHttp(tokenFuncionario)).status, 403);
    const rotacionHttp = await rotarPorHttp(crearSesion(administrador.insertId, 'no-utilizable'));
    assert.equal(rotacionHttp.status, 200);
    const pinRotado = await rotacionHttp.json();
    assert.equal(pinRotado.version, 3);
    const [rotaciones] = await pool.execute(
        `SELECT * FROM historial_radicado WHERE event_type='pin_portal_generado'`
    );
    assert.deepEqual(rotaciones.map(e => [e.numero_radicado, e.actor_id, e.actor_role]),
        [[numero, administrador.insertId, 'administrador']]);
    assert.equal(JSON.stringify(rotaciones).includes(pinRotado.pin), false);
    entorno.marcarVerificada();
});
