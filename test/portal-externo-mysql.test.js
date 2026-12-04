const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PDFDocument } = require('pdf-lib');
const { crearEntornoMysql } = require('../test-support/mysql-aislado.cjs');
const { migrarPortalExterno } = require('../migrations/032_portal_externo_ciudadano');
const { migrarPinCifrado } = require('../migrations/033_pin_cifrado_portal');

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
    const { crearAccesoPortal, emitirPinPortal, DURACION_TOKEN_MS } = require('../portal-externo');
    entorno.registrarPool(pool);
    assert.equal((await pool.query('SELECT DATABASE() AS nombre'))[0][0].nombre, entorno.nombre);
    const resultado032 = await migrarPortalExterno(pool, { aplicar: true });
    assert.equal(resultado032.estado, 'aplicada');
    assert.ok([0, 2].includes(resultado032.cambios));
    assert.deepEqual(await migrarPinCifrado(pool, { aplicar: true }), { estado: 'aplicada', cambios: 1 });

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
    assert.equal(autenticado.estado.respuesta_disponible, true);
    assert.equal(autenticado.estado.documentos_disponibles, 1);
    assert.deepEqual(autenticado.estado.hitos.map(hito => hito.titulo), [
        'Radicado recibido', 'En trámite', 'Respuesta emitida', 'Entregado'
    ]);
    assert.equal(Object.hasOwn(autenticado.estado, 'observaciones'), false);
    assert.equal(Object.hasOwn(autenticado.estado, 'usuario_id'), false);

    const tokenHeaders = { Origin: 'http://localhost:5173', Authorization: `Bearer ${autenticado.token}` };
    const estado = await fetch(`${base}/api/public/portal/estado`, { headers: tokenHeaders });
    assert.equal(estado.status, 200);
    assert.equal((await estado.json()).estado.numero_radicado, numero);
    const documento = await pool.query('SELECT id FROM documentos_respuesta WHERE respuesta_id=?', [respuesta.insertId]);
    const pdfHttp = await fetch(`${base}/api/public/portal/respuesta/${documento[0][0].id}`, { headers: tokenHeaders });
    assert.equal(pdfHttp.status, 200);
    assert.equal(pdfHttp.headers.get('content-type'), 'application/pdf');
    assert.match(pdfHttp.headers.get('content-disposition'), /attachment/);
    assert.equal(pdfHttp.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(pdfHttp.headers.get('cache-control'), 'no-store');
    assert.equal(Buffer.compare(Buffer.from(await pdfHttp.arrayBuffer()), contenido), 0);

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

    const replay = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: { ...tokenHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': claveAcuse },
        body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true })
    });
    assert.equal(replay.status, 200);
    const replayBody = await replay.json();
    assert.equal(replayBody.replayed, true);
    assert.equal(replayBody.acuse.id, acuseInicial.acuse.id);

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

    const { crearSesion } = require('../auth');
    const tokenInterno = crearSesion(actor.insertId);
    const reimpresion = await fetch(`${base}/api/public/portal/reimpresion/${numero}`, {
        headers: { Origin: headers.Origin, Authorization: `Bearer ${tokenInterno}` },
    });
    assert.equal(reimpresion.status, 200);
    assert.deepEqual(await reimpresion.json(), {
        success: true, numero_radicado: numero, portal_pin: acceso.pin,
    });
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
    assert.equal(anulacion.status, 200);
    const anulacionBody = await anulacion.json();
    assert.equal(anulacionBody.estado, 'Respondido');
    const [[filaAnulada]] = await pool.execute(
        'SELECT anulado_en_utc,motivo_anulacion FROM entregas_web_ciudadano WHERE id=?', [acuseInicial.acuse.id]
    );
    assert.ok(filaAnulada.anulado_en_utc);
    assert.equal(filaAnulada.motivo_anulacion, 'Anulacion administrativa de prueba');
    const [[estadoTrasAnulacion]] = await pool.execute('SELECT estado FROM radicados WHERE numero_radicado=?', [numero]);
    assert.equal(estadoTrasAnulacion.estado, 'Respondido');
    const nuevaClave = randomUUID();
    const nuevoAcuse = await fetch(`${base}/api/public/portal/acuse`, {
        method: 'POST',
        headers: { ...tokenHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': nuevaClave },
        body: JSON.stringify({ actor_tipo: 'ciudadano', confirmado: true })
    });
    assert.equal(nuevoAcuse.status, 201);
    const [[conteoTrasNuevaEntrega]] = await pool.execute('SELECT COUNT(*) AS total FROM entregas_web_ciudadano WHERE numero_radicado=?', [numero]);
    assert.equal(Number(conteoTrasNuevaEntrega.total), 2);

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
});
