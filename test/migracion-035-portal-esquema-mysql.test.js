const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { crearBaseTemporalVacia } = require('../test-support/mysql-temporal-vacia.cjs');
const {
    crearPlanBase,
    crearPlanHistorico,
} = require('../scripts/probar-migraciones-portal-aislado');

const habilitada = process.env.TEST_MIGRACION_035_MYSQL === '1';
const backend = path.resolve(__dirname, '..');
const migraciones = path.join(backend, 'migrations');

function ejecutarCli(nombreBase, archivo, argumento) {
    return spawnSync(process.execPath, [path.join(migraciones, archivo), argumento], {
        cwd: backend,
        env: { ...process.env, NODE_ENV: 'development', DB_NAME: nombreBase },
        encoding: 'utf8',
        windowsHide: true,
    });
}

async function confirmarBase(connection, nombre) {
    const [[actual]] = await connection.query('SELECT DATABASE() AS base');
    assert.equal(actual.base, nombre);
}

async function ejecutarPlan(connection, nombre, plan) {
    for (const paso of plan) {
        await confirmarBase(connection, nombre);
        const directorio = paso.directorio === 'scripts'
            ? path.join(backend, 'scripts') : migraciones;
        const rutaPaso = path.join(directorio, paso.archivo);
        if (paso.tipo === 'sql') {
            await connection.query(fs.readFileSync(rutaPaso, 'utf8'));
        } else {
            const resultado = spawnSync(process.execPath, [
                rutaPaso,
                paso.argumento,
            ], {
                cwd: backend,
                env: { ...process.env, NODE_ENV: 'development', DB_NAME: nombre },
                encoding: 'utf8',
                windowsHide: true,
            });
            assert.equal(resultado.error, undefined, resultado.error?.message);
            assert.equal(resultado.status, 0, resultado.stderr);
            if (paso.esperado) {
                const salida = JSON.parse(resultado.stdout.trim().split(/\r?\n/).at(-1));
                assert.equal(salida.estado, paso.esperado);
                assert.equal(Number(salida.cambios), 0);
            }
        }
        await confirmarBase(connection, nombre);
    }
}

test('035 crea el esquema limpio después de aplicar 000–031 sin una base fuente', {
    skip: !habilitada,
}, async t => {
    const entorno = await crearBaseTemporalVacia(t, 'portal35limpio');
    const { connection, nombre } = entorno;
    await ejecutarPlan(connection, nombre, crearPlanBase());

    const aplicado = ejecutarCli(nombre, '035_portal_esquema_compatible.js', '--aplicar');
    assert.equal(aplicado.error, undefined, aplicado.error?.message);
    assert.equal(aplicado.status, 0, aplicado.stderr);

    const [[padre]] = await connection.query(
        `SELECT COLUMN_TYPE,CHARACTER_SET_NAME,COLLATION_NAME FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='radicados' AND COLUMN_NAME='numero_radicado'`
    );
    const [tablas] = await connection.query(
        `SELECT TABLE_NAME,ENGINE,TABLE_COLLATION FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=DATABASE()
           AND TABLE_NAME IN ('portal_accesos_radicado','entregas_web_ciudadano',
                              'publicaciones_portal_respuesta','eventos_portal_respuesta')`
    );
    assert.equal(tablas.length, 4);
    assert.ok(tablas.every(tabla => tabla.ENGINE === 'InnoDB'));

    const [radicadosPortal] = await connection.query(
        `SELECT TABLE_NAME,COLUMN_TYPE,CHARACTER_SET_NAME,COLLATION_NAME,IS_NULLABLE
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE()
           AND COLUMN_NAME='numero_radicado'
           AND TABLE_NAME IN ('portal_accesos_radicado','entregas_web_ciudadano',
                              'publicaciones_portal_respuesta','eventos_portal_respuesta')`
    );
    assert.equal(radicadosPortal.length, 4);
    assert.ok(radicadosPortal.every(columna =>
        columna.COLUMN_TYPE === padre.COLUMN_TYPE &&
        columna.CHARACTER_SET_NAME === padre.CHARACTER_SET_NAME &&
        columna.COLLATION_NAME === padre.COLLATION_NAME &&
        columna.IS_NULLABLE === 'NO'));

    const [[pinCifrado]] = await connection.query(
        `SELECT COLUMN_TYPE,IS_NULLABLE FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='portal_accesos_radicado'
           AND COLUMN_NAME='pin_cifrado'`
    );
    assert.deepEqual(pinCifrado, { COLUMN_TYPE: 'varbinary(255)', IS_NULLABLE: 'YES' });

    const verificado = ejecutarCli(nombre, '035_portal_esquema_compatible.js', '--verificar');
    assert.equal(verificado.error, undefined, verificado.error?.message);
    assert.equal(verificado.status, 0, verificado.stderr);
    const repetido = ejecutarCli(nombre, '035_portal_esquema_compatible.js', '--aplicar');
    assert.equal(repetido.error, undefined, repetido.error?.message);
    assert.equal(repetido.status, 0, repetido.stderr);

    await confirmarBase(connection, nombre);
    for (const tabla of [
        'portal_accesos_radicado',
        'entregas_web_ciudadano',
        'publicaciones_portal_respuesta',
        'eventos_portal_respuesta',
    ]) {
        const [[conteo]] = await connection.query(`SELECT COUNT(*) AS total FROM \`${tabla}\``);
        assert.equal(Number(conteo.total), 0);
    }
    entorno.marcarVerificada();
});

test('035 no-op preserva esquema y filas del portal legado 032–034', {
    skip: !habilitada,
}, async t => {
    const entorno = await crearBaseTemporalVacia(t, 'portal35legado');
    const { connection, nombre } = entorno;
    await ejecutarPlan(connection, nombre, crearPlanHistorico());

    await confirmarBase(connection, nombre);
    const numero = 'RAD-20261207-9035';
    await connection.execute(`INSERT INTO radicados(
        numero_radicado,tipo_documento,tipo_comunicacion,tiempo_de_respuesta,
        remitente_nombre,remitente_documento,remitente_telefono,dependencia_destino,
        asunto_documento,usuario_recibe,estado,fecha_hora_recepcion,
        destino_todas_dependencias,requiere_respuesta
    ) VALUES (?,'Solicitud','Externa','15 dias habiles','Persona fixture','12345',
        '0000000000','Dependencia de prueba','Asunto fixture','Ventanilla fixture',
        'Respondido','2026-12-07 12:00:00',0,1)`, [numero]);
    const [actor] = await connection.execute(
        `INSERT INTO usuarios(nombre,email,password,rol,dependencia_id,activo)
         VALUES ('Actor fixture','actor-035@example.test','no-utilizable','ventanilla',NULL,1)`
    );
    const [respuesta] = await connection.execute(
        `INSERT INTO respuestas_radicado(numero_radicado,contenido,usuario_id)
         VALUES (?,'Respuesta fixture',?)`, [numero, actor.insertId]
    );
    const [documento] = await connection.execute(
        `INSERT INTO documentos_respuesta
         (respuesta_id,nombre_archivo,ruta_archivo,tipo_mime,tamano_bytes)
         VALUES (?,'respuesta.pdf','respuestas/fixture.pdf','application/pdf',1)`,
        [respuesta.insertId]
    );
    await connection.execute(
        `INSERT INTO portal_accesos_radicado
         (numero_radicado,pin_hash,pin_cifrado,activo,version,creado_en_utc,actualizado_en_utc)
         VALUES (?,REPEAT('x',60),?,1,2,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))`,
        [numero, Buffer.from('cipher-fixture')]
    );
    await connection.execute(
        `INSERT INTO entregas_web_ciudadano
         (respuesta_id,numero_radicado,actor_tipo,canal,fecha_acuse_utc,clave,creado_en_utc)
         VALUES (?,?,'ciudadano','digital_web',UTC_TIMESTAMP(6),
                 '00000000-0000-4000-8000-000000000035',UTC_TIMESTAMP(6))`,
        [respuesta.insertId, numero]
    );
    await connection.execute(
        `INSERT INTO publicaciones_portal_respuesta
         (respuesta_id,numero_radicado,accion,actor_id,actor_nombre,actor_rol,ocurrido_en_utc)
         VALUES (?,?,'publicada',?,'Actor fixture','ventanilla',UTC_TIMESTAMP(6))`,
        [respuesta.insertId, numero, actor.insertId]
    );
    await connection.execute(
        `INSERT INTO eventos_portal_respuesta
         (numero_radicado,respuesta_id,tipo,ocurrido_en_utc)
         VALUES (?,?,'acceso',UTC_TIMESTAMP(6))`,
        [numero, respuesta.insertId]
    );
    await connection.execute(
        `INSERT INTO eventos_portal_respuesta
         (numero_radicado,respuesta_id,documento_id,tipo,ocurrido_en_utc)
         VALUES (?,?,?,'descarga',UTC_TIMESTAMP(6))`,
        [numero, respuesta.insertId, documento.insertId]
    );

    const tablasPortal = [
        'portal_accesos_radicado',
        'entregas_web_ciudadano',
        'publicaciones_portal_respuesta',
        'eventos_portal_respuesta',
    ];
    const antes = new Map();
    for (const tabla of tablasPortal) {
        const [[ddl]] = await connection.query(`SHOW CREATE TABLE \`${tabla}\``);
        const [filas] = await connection.query(`SELECT * FROM \`${tabla}\` ORDER BY 1`);
        antes.set(tabla, { ddl: ddl['Create Table'], filas });
    }

    await confirmarBase(connection, nombre);
    const noOp = ejecutarCli(nombre, '035_portal_esquema_compatible.js', '--aplicar');
    assert.equal(noOp.error, undefined, noOp.error?.message);
    assert.equal(noOp.status, 0, noOp.stderr);
    assert.match(noOp.stdout, /sin_cambios/i);

    for (const tabla of tablasPortal) {
        const [[ddl]] = await connection.query(`SHOW CREATE TABLE \`${tabla}\``);
        const [filas] = await connection.query(`SELECT * FROM \`${tabla}\` ORDER BY 1`);
        assert.deepEqual({ ddl: ddl['Create Table'], filas }, antes.get(tabla));
    }
    entorno.marcarVerificada();
});
