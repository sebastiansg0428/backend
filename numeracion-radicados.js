const { obtenerFechaLocal } = require('./semaforo');

async function reservarNumeroRadicadoRespuesta(connection, fecha) {
    const fechaLocal = obtenerFechaLocal(fecha, 'fecha de respuesta');
    const anoRadicacion = Number(fechaLocal.slice(0, 4));
    await connection.execute(
        `INSERT INTO secuencias_radicado (ano, ultimo_numero)
         VALUES (?, 0) ON DUPLICATE KEY UPDATE ano = VALUES(ano)`,
        [anoRadicacion]
    );
    const [secuencias] = await connection.execute(
        'SELECT ultimo_numero FROM secuencias_radicado WHERE ano = ? FOR UPDATE',
        [anoRadicacion]
    );
    let consecutivo = Number(secuencias[0]?.ultimo_numero || 0) + 1;
    const fechaNumeroRadicado = fechaLocal.replace(/-/g, '');
    while (true) {
        const numero = `RAD-${fechaNumeroRadicado}-${String(consecutivo).padStart(4, '0')}`;
        const [coincidencias] = await connection.execute(
            `SELECT numero_radicado FROM radicados WHERE numero_radicado = ?
             UNION ALL
             SELECT numero_radicado FROM radicado_terminos WHERE numero_radicado = ?
             UNION ALL
             SELECT numero_radicado_respuesta FROM respuestas_radicado
              WHERE numero_radicado_respuesta = ?
             LIMIT 1`,
            [numero, numero, numero]
        );
        if (!coincidencias.length) {
            await connection.execute(
                'UPDATE secuencias_radicado SET ultimo_numero = ? WHERE ano = ?',
                [consecutivo, anoRadicacion]
            );
            return numero;
        }
        consecutivo++;
    }
}

module.exports = { reservarNumeroRadicadoRespuesta };
