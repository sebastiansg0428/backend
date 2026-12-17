const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');

const RAIZ = path.resolve(__dirname, '..');
const MIGRACIONES = path.join(RAIZ, 'migrations');
const TABLAS_PORTAL = [
    'portal_accesos_radicado',
    'entregas_web_ciudadano',
    'publicaciones_portal_respuesta',
    'eventos_portal_respuesta',
];
const VARIABLES_FUENTE = [
    'TEST_SCHEMA_DB',
    'TRASLADOS_SCHEMA_DB',
    'INTEGRIDAD_SCHEMA_DB',
    'RECOVERY_SCHEMA_DB',
    'BENCH_SOURCE_DB',
];

function cliPaso(archivo, argumento = '--aplicar', directorio = 'migrations') {
    return { tipo: 'cli', archivo, argumento, directorio };
}

function crearPlanBase() {
    const pasos = [];
    const sql = nombre => ({ tipo: 'sql', archivo: nombre });
    const cli = cliPaso;

    pasos.push(sql('000_base_radicados.sql'));
    pasos.push(sql('001_control_terminos.sql'));
    pasos.push(cli('002_actualizar_tipos_tramite.js'));
    pasos.push(sql('003_rbac.sql'));
    for (let numero = 4; numero <= 8; numero++) {
        const nombres = {
            4: '004_respuestas_institucionales.sql',
            5: '005_documentos_respuesta.sql',
            6: '006_usuarios_activos.sql',
            7: '007_dependencias_activas.sql',
            8: '008_secuencia_y_documentos_radicado.sql',
        };
        pasos.push(sql(nombres[numero]));
    }
    pasos.push(cli('009_consolidar_dependencias.js'));
    for (const nombre of [
        '010_limites_login.sql',
        '011_campos_recepcion_documental.sql',
        '012_retirar_copias_y_declaracion_firma.sql',
        '013_normalizar_adjuntos_radicado.sql',
        '014_retirar_tipo_movimiento.sql',
        '015_comunicaciones_internas_externas.sql',
        '016_terminos_generales_peticion.sql',
        '017_destino_todas_dependencias.sql',
        '018_seguimiento_por_dependencia.sql',
        '019_procedencia_radicados.sql',
    ]) pasos.push(sql(nombre));
    pasos.push(cli('020_informativos_sin_respuesta.js'));
    pasos.push(sql('021_audit_log_radicados.sql'));
    pasos.push(sql('022_idempotencia_radicacion.sql'));
    pasos.push(cli('023_solicitudes_traslado.js'));
    for (const [archivo, argumento] of [
        ['024_integridad_referencial.js', '--aplicar'],
        ['025_seguimiento_entrega.js', '--aplicar'],
        ['026_documentos_entrega.js', '--aplicar'],
        ['027_respuestas_internas.js', '--aplicar'],
        ['028_rol_actor_historial.js', '--aplicar'],
        ['029_fecha_real_entrega.js', '--aplicar'],
        ['030_estado_entregado.js', '--aplicar'],
        ['031_responsable_global_externo.js', '--aplicar'],
        ['036_numero_radicado_respuesta.js', '--aplicar'],
        ['037_retencion_idempotencia.js', '--aplicar'],
    ]) pasos.push(cli(archivo, argumento));

    return pasos;
}

function agregarMigracionVerificada(plan, archivo) {
    plan.push({ tipo: 'cli', archivo, argumento: '--aplicar' });
    plan.push({ tipo: 'cli', archivo, argumento: '--verificar' });
    return plan;
}

function crearPlanLimpio() {
    return agregarMigracionVerificada(
        crearPlanBase(),
        '035_portal_esquema_compatible.js'
    );
}

function crearPlanHistorico() {
    const plan = crearPlanBase();
    plan.push(cliPaso('preparar-portal-legado-032.js', '--aplicar', 'scripts'));
    agregarMigracionVerificada(plan, '033_pin_cifrado_portal.js');
    plan.push(cliPaso('preparar-portal-legado-034.js', '--aplicar', 'scripts'));
    agregarMigracionVerificada(plan, '038_portal_numero_radicado_compatible.js');
    return plan;
}

function crearPlanExistente() {
    const plan = crearPlanHistorico();
    plan.push({
        tipo: 'cli',
        archivo: '035_portal_esquema_compatible.js',
        argumento: '--aplicar',
        esperado: 'sin_cambios',
    });
    plan.push({
        tipo: 'cli',
        archivo: '035_portal_esquema_compatible.js',
        argumento: '--verificar',
    });
    return plan;
}

function nombreTemporal() {
    return `ventanilla_portal_migracion_${randomBytes(6).toString('hex')}`;
}

function validarArchivosPlan(plan = crearPlanBase()) {
    for (const paso of plan) {
        const directorio = paso.directorio === 'scripts' ? path.join(RAIZ, 'scripts') : MIGRACIONES;
        const ruta = path.join(directorio, paso.archivo);
        if (!fs.existsSync(ruta) ||
            !path.resolve(ruta).startsWith(`${path.resolve(directorio)}${path.sep}`)) {
            throw new Error(`No está disponible el archivo versionado ${paso.archivo}.`);
        }
    }
}

function citarIdentificador(nombre) {
    if (!/^ventanilla_portal_migracion_[a-f0-9]{12}$/.test(nombre)) {
        throw new Error('Nombre temporal interno no válido.');
    }
    return `\`${nombre}\``;
}

function entornoMigracion(nombre) {
    const entorno = { ...process.env, NODE_ENV: 'development', DB_NAME: nombre };
    for (const variable of VARIABLES_FUENTE) delete entorno[variable];
    return entorno;
}

async function confirmarBase(connection, esperada) {
    const [[fila]] = await connection.query('SELECT DATABASE() AS base');
    if (fila.base !== esperada) {
        throw new Error('La conexión no seleccionó la base temporal esperada; operación detenida.');
    }
}

async function verificarDestino(configuracion, nombre) {
    const connection = await mysql.createConnection({ ...configuracion, database: nombre });
    try {
        await confirmarBase(connection, nombre);
    } finally {
        await connection.end();
    }
}

async function ejecutarPaso(connection, paso, entorno) {
    const directorio = paso.directorio === 'scripts' ? path.join(RAIZ, 'scripts') : MIGRACIONES;
    const ruta = path.join(directorio, paso.archivo);
    if (!fs.existsSync(ruta)) throw new Error(`No existe el archivo versionado ${paso.archivo}.`);

    if (paso.tipo === 'sql') {
        await connection.query(fs.readFileSync(ruta, 'utf8'));
        return;
    }

    const resultado = spawnSync(process.execPath, [ruta, paso.argumento], {
        cwd: RAIZ,
        env: entorno,
        encoding: 'utf8',
        windowsHide: true,
    });
    if (resultado.error || resultado.status !== 0) {
        throw new Error(`Falló ${paso.archivo} ${paso.argumento}; se conserva la base temporal.`);
    }
    if (paso.esperado) {
        let salida;
        try {
            salida = JSON.parse(resultado.stdout.trim().split(/\r?\n/).at(-1));
        } catch {
            throw new Error(`${paso.archivo} no devolvió un resultado JSON verificable.`);
        }
        if (salida.estado !== paso.esperado || Number(salida.cambios) !== 0) {
            throw new Error(`${paso.archivo} debía informar ${paso.esperado} sin cambios.`);
        }
    }
}

async function ejecutarPlan(configuracion, nombre, plan) {
    const entorno = entornoMigracion(nombre);
    for (const paso of plan) {
        await verificarDestino(configuracion, nombre);
        const connection = await mysql.createConnection({
            ...configuracion,
            database: nombre,
            multipleStatements: true,
        });
        try {
            await confirmarBase(connection, nombre);
            await ejecutarPaso(connection, paso, entorno);
            await confirmarBase(connection, nombre);
        } finally {
            await connection.end();
        }
    }
    const connection = await mysql.createConnection({ ...configuracion, database: nombre });
    try {
        await confirmarBase(connection, nombre);
        const [tablas] = await connection.execute(
            `SELECT TABLE_NAME FROM information_schema.TABLES
             WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?,?,?,?)`,
            TABLAS_PORTAL
        );
        if (tablas.length !== TABLAS_PORTAL.length) {
            throw new Error(`La ruta de ${nombre} no terminó con las cuatro tablas del portal.`);
        }
    } finally {
        await connection.end();
    }
}

async function ejecutar() {
    if (process.argv.length !== 3 || process.argv[2] !== '--confirmar-base-temporal') {
        console.error('Uso: node scripts/probar-migraciones-portal-aislado.js --confirmar-base-temporal');
        process.exitCode = 2;
        return;
    }

    const configuracion = {
        host: process.env.DB_HOST || 'localhost',
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
        connectTimeout: 10000,
        multipleStatements: true,
    };
    const nombres = [nombreTemporal(), nombreTemporal()];
    const planes = [
        { nombre: nombres[0], ruta: 'limpia 000–031–035', pasos: crearPlanLimpio() },
        { nombre: nombres[1], ruta: 'legado 000–031–fixture 032–034–037–038–035', pasos: crearPlanExistente() },
    ];
    let admin;
    let completada = false;
    const creadas = new Set();

    try {
        for (const plan of planes) validarArchivosPlan(plan.pasos);
        admin = await mysql.createConnection(configuracion);
        const [[seleccion]] = await admin.query('SELECT DATABASE() AS base');
        if (seleccion.base !== null) {
            throw new Error('La conexión administrativa no está aislada; operación detenida.');
        }
        for (const plan of planes) {
            const temporal = citarIdentificador(plan.nombre);
            const [existentes] = await admin.execute(
                'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?',
                [plan.nombre]
            );
            if (existentes.length) throw new Error(`Colisión de nombre temporal ${plan.nombre}; operación detenida.`);
            await admin.query(
                `CREATE DATABASE ${temporal} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
            );
            creadas.add(plan.nombre);
            console.log(`Ejecutando ruta ${plan.ruta} en base temporal ${plan.nombre}.`);
            await ejecutarPlan(configuracion, plan.nombre, plan.pasos);
        }
        completada = true;
        console.log('Rutas limpia y legada del portal aplicadas y verificadas.');
    } catch (error) {
        console.error(error.message || 'La ejecución de migraciones aisladas falló.');
        process.exitCode = 1;
    } finally {
        if (admin) {
            try {
                const [[seleccion]] = await admin.query('SELECT DATABASE() AS base');
                if (seleccion.base !== null) {
                    throw new Error('La conexión administrativa seleccionó un esquema; no se elimina nada.');
                }
                if (completada) {
                    for (const nombre of creadas) {
                        await admin.query(`DROP DATABASE ${citarIdentificador(nombre)}`);
                        creadas.delete(nombre);
                    }
                    console.log('Se eliminaron únicamente las bases temporales verificadas de esta ejecución.');
                } else if (creadas.size) {
                    console.error(`Bases temporales conservadas para inspección: ${[...creadas].join(', ')}`);
                }
            } catch (error) {
                console.error(`No se completó la limpieza temporal: ${error.message}`);
                if (creadas.size) {
                    console.error(`Bases temporales que deben conservarse/revisarse: ${[...creadas].join(', ')}`);
                }
                process.exitCode = 1;
            } finally {
                await admin.end();
            }
        }
    }
}

if (require.main === module) ejecutar();

module.exports = {
    crearPlanBase,
    crearPlanLimpio,
    crearPlanHistorico,
    crearPlanExistente,
    nombreTemporal,
    validarArchivosPlan,
    citarIdentificador,
    entornoMigracion,
};
