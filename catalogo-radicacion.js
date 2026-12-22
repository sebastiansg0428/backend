// Revalida dentro de la transacción de radicación que las dependencias y el
// tipo de trámite sigan activos. El bloqueo compartido hace esperar a una
// desactivación simultánea sin impedir otras radicaciones.
async function revalidarCatalogoRadicacion(connection, { dependenciaIds, tipoTramiteId }) {
    const ids = [...new Set(dependenciaIds)].sort((a, b) => a - b);
    const dependencias = new Map();
    if (ids.length) {
        const [filas] = await connection.execute(
            `SELECT id, nombre FROM dependencias
             WHERE id IN (${ids.map(() => '?').join(',')}) AND activo = 1
             ORDER BY id LOCK IN SHARE MODE`, ids);
        for (const fila of filas) dependencias.set(Number(fila.id), fila);
    }
    const [tramites] = await connection.execute(
        'SELECT id FROM tipos_tramite WHERE id = ? AND activo = TRUE LOCK IN SHARE MODE',
        [tipoTramiteId]);
    return { dependencias, tramiteActivo: tramites.length === 1 };
}

module.exports = { revalidarCatalogoRadicacion };
