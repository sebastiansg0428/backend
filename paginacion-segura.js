const MAX_TAMANO_PAGINA = 100;
const MAX_OFFSET_PAGINACION = 10_000;

class ConsultaPaginacionExcesivaError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ConsultaPaginacionExcesivaError';
        this.code = 'PAGINACION_EXCESIVA';
        this.status = 422;
    }
}

function enteroPositivo(valor, nombre) {
    if (typeof valor !== 'string' || !/^[1-9]\d*$/.test(valor) ||
        !Number.isSafeInteger(Number(valor))) {
        throw Object.assign(new TypeError(`${nombre} debe ser un entero positivo.`), { status: 400 });
    }
    return Number(valor);
}

function paginaSegura(valor, { obligatoria = true, tamano = 25 } = {}) {
    if (valor === undefined) {
        if (!obligatoria) return 1;
        throw new ConsultaPaginacionExcesivaError('La consulta requiere el parámetro pagina.');
    }
    if (Array.isArray(valor)) {
        throw Object.assign(new TypeError('pagina debe ser un entero positivo.'), { status: 400 });
    }
    const pagina = enteroPositivo(valor, 'pagina');
    const offset = (pagina - 1) * tamano;
    if (!Number.isSafeInteger(offset) || offset > MAX_OFFSET_PAGINACION) {
        throw new ConsultaPaginacionExcesivaError(
            'La consulta excede el límite de paginación permitido. Usa una página menor o filtros más específicos.'
        );
    }
    return pagina;
}

function tamanoPagina(valor, defecto = 25) {
    if (valor === undefined) return defecto;
    if (Array.isArray(valor)) {
        throw Object.assign(new TypeError('limite debe ser un entero positivo.'), { status: 400 });
    }
    const limite = enteroPositivo(valor, 'limite');
    if (limite > MAX_TAMANO_PAGINA) {
        throw new ConsultaPaginacionExcesivaError(
            `El tamaño de página excede el límite permitido de ${MAX_TAMANO_PAGINA} registros.`
        );
    }
    return limite;
}

module.exports = {
    MAX_TAMANO_PAGINA,
    MAX_OFFSET_PAGINACION,
    ConsultaPaginacionExcesivaError,
    paginaSegura,
    tamanoPagina,
};
