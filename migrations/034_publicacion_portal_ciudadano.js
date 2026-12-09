const DDL = [
    `CREATE TABLE publicaciones_portal_respuesta (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        respuesta_id INT NOT NULL,
        numero_radicado VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_ai_ci NOT NULL,
        accion ENUM('publicada','retirada') NOT NULL,
        actor_id INT NOT NULL,
        actor_nombre VARCHAR(150) NOT NULL,
        actor_rol ENUM('administrador','ventanilla') NOT NULL,
        ocurrido_en_utc DATETIME(6) NOT NULL,
        CONSTRAINT fk_publicacion_portal_respuesta FOREIGN KEY(respuesta_id)
            REFERENCES respuestas_radicado(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
        CONSTRAINT fk_publicacion_portal_radicado FOREIGN KEY(numero_radicado)
            REFERENCES radicados(numero_radicado) ON DELETE RESTRICT ON UPDATE RESTRICT,
        CONSTRAINT fk_publicacion_portal_actor FOREIGN KEY(actor_id)
            REFERENCES usuarios(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
        INDEX idx_publicacion_portal_respuesta(respuesta_id,id),
        INDEX idx_publicacion_portal_radicado(numero_radicado,id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
    `CREATE TABLE eventos_portal_respuesta (
        id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        numero_radicado VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_ai_ci NOT NULL,
        respuesta_id INT NULL,
        documento_id INT NULL,
        tipo ENUM('acceso','descarga') NOT NULL,
        ocurrido_en_utc DATETIME(6) NOT NULL,
        CONSTRAINT fk_evento_portal_radicado FOREIGN KEY(numero_radicado)
            REFERENCES radicados(numero_radicado) ON DELETE RESTRICT ON UPDATE RESTRICT,
        CONSTRAINT fk_evento_portal_respuesta FOREIGN KEY(respuesta_id)
            REFERENCES respuestas_radicado(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
        CONSTRAINT fk_evento_portal_documento FOREIGN KEY(documento_id)
            REFERENCES documentos_respuesta(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
        UNIQUE KEY uq_evento_portal_documento(documento_id),
        INDEX idx_evento_portal_radicado(numero_radicado,id),
        INDEX idx_evento_portal_respuesta(respuesta_id,id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
];

async function inspeccionar(connection) {
    const [filas] = await connection.execute(
        `SELECT TABLE_NAME,ENGINE,TABLE_COLLATION FROM information_schema.TABLES
         WHERE TABLE_SCHEMA=DATABASE()
           AND TABLE_NAME IN ('publicaciones_portal_respuesta','eventos_portal_respuesta')`
    );
    if (!filas.length) return { estado: 'ausente', cambios: 2 };
    if (filas.length !== 2 || filas.some(fila =>
        fila.ENGINE !== 'InnoDB' || fila.TABLE_COLLATION !== 'utf8mb4_unicode_ci')) {
        return { estado: 'incompatible', cambios: 0 };
    }
    return { estado: 'aplicada', cambios: 0 };
}

async function migrarPublicacionPortal(connection, { aplicar = false } = {}) {
    if (typeof aplicar !== 'boolean') throw new TypeError('aplicar debe ser booleano.');
    const estado = await inspeccionar(connection);
    if (estado.estado === 'aplicada') return estado;
    if (estado.estado === 'incompatible') throw new Error('Migracion 034 parcial o incompatible; inspecciona el esquema antes de continuar.');
    if (!aplicar) return { estado: 'pendiente', cambios: estado.cambios };
    let completados = 0;
    try {
        for (const sql of DDL) {
            await connection.query(sql);
            completados++;
        }
        const verificacion = await inspeccionar(connection);
        if (verificacion.estado !== 'aplicada') throw new Error('La verificacion posterior de 034 fallo.');
        return { estado: 'aplicada', cambios: completados };
    } catch (error) {
        throw new Error(`034 interrumpida tras ${completados} CREATE; no reejecutes a ciegas. ${error.message}`, { cause: error });
    }
}

if (require.main === module) {
    const args = process.argv.slice(2);
    if (args.length !== 1 || !['--inspeccionar', '--verificar', '--aplicar'].includes(args[0])) {
        console.error('Uso: node migrations\\034_publicacion_portal_ciudadano.js --inspeccionar|--verificar|--aplicar');
        process.exitCode = 1;
    } else {
        const pool = require('../db');
        (async () => {
            const connection = await pool.getConnection();
            try {
                const estado = await inspeccionar(connection);
                if (args[0] === '--inspeccionar') console.log(estado);
                else if (args[0] === '--verificar') {
                    if (estado.estado !== 'aplicada') throw new Error(`Migracion 034 ${estado.estado}.`);
                    console.log('Migracion 034 aplicada.');
                } else console.log(await migrarPublicacionPortal(connection, { aplicar: true }));
            } finally {
                connection.release();
                await pool.end();
            }
        })().catch(error => { console.error(error.message); process.exitCode = 1; });
    }
}

module.exports = { DDL, inspeccionar, migrarPublicacionPortal };
