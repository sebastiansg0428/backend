const fs = require('node:fs');
const path = require('node:path');

const ESTADOS_VALIDOS = new Set(['proposed', 'implementing', 'completed']);
const ARCHIVOS_A_OMITIR = new Set(['_plantilla.md', 'README.md', 'indice.md']);

function listarSpecs(directorio) {
    return fs.readdirSync(directorio, { withFileTypes: true })
        .filter(entrada => entrada.isFile() && entrada.name.endsWith('.md') &&
            !ARCHIVOS_A_OMITIR.has(entrada.name))
        .map(entrada => entrada.name)
        .sort();
}

function leerMetadata(ruta, nombreArchivo) {
    const contenido = fs.readFileSync(ruta, 'utf8');
    const lineas = contenido.split(/\r?\n/);
    const metadata = {};
    const tieneFrontMatter = lineas[0]?.trim() === '---';
    if (tieneFrontMatter) {
        const fin = lineas.findIndex((linea, indice) => indice > 0 && linea.trim() === '---');
        if (fin > 0) {
            for (const linea of lineas.slice(1, fin)) {
                const coincidencia = linea.match(/^([a-zA-Z_]+):\s*(.*?)\s*$/);
                if (coincidencia) metadata[coincidencia[1]] = coincidencia[2];
            }
        }
    }

    const titulo = metadata.title || contenido.match(/^#\s+(.+)$/m)?.[1]?.trim();
    const estado = metadata.status || contenido.match(/^\s*(?:status:|-\s*Estado:|\*\*Estado:\*\*)\s*([a-zA-Z]+)\s*$/im)?.[1];
    const idNumerico = nombreArchivo.match(/^(\d{3})-/)?.[1];
    return {
        archivo: nombreArchivo,
        id: metadata.id || idNumerico || null,
        titulo: titulo || null,
        estado: estado || null,
        tieneFrontMatter,
        tieneIdDeclarado: Boolean(metadata.id),
        contenido
    };
}

function parsearIndice(ruta) {
    const filas = [];
    for (const linea of fs.readFileSync(ruta, 'utf8').split(/\r?\n/)) {
        if (!linea.trim().startsWith('|') || /^\|\s*-/.test(linea.trim())) continue;
        const celdas = linea.trim().split('|').slice(1, -1).map(celda => celda.trim());
        if (celdas.length < 3 || celdas[0] === 'ID') continue;
        const enlace = celdas[1].match(/\]\(([^)]+)\)/)?.[1];
        if (!enlace) continue;
        filas.push({
            id: celdas[0],
            enlace: enlace.replaceAll('\\', '/'),
            estado: celdas[2],
            observacion: celdas[3] || ''
        });
    }
    return filas;
}

function revisarCatalogo({ nombre, directorio, indice }) {
    const errores = [];
    const advertencias = [];
    if (!fs.existsSync(indice)) {
        return { errores: [`${nombre}: no existe ${indice}`], advertencias: [], filas: 0, specs: 0 };
    }

    const archivos = listarSpecs(directorio);
    const metadata = new Map(archivos.map(archivo => [archivo, leerMetadata(path.join(directorio, archivo), archivo)]));
    const filas = parsearIndice(indice);
    const porEnlace = new Map();
    const porId = new Map();

    for (const fila of filas) {
        if (porEnlace.has(fila.enlace)) errores.push(`${nombre}: enlace duplicado ${fila.enlace}`);
        if (porId.has(fila.id)) errores.push(`${nombre}: ID duplicado ${fila.id}`);
        porEnlace.set(fila.enlace, fila);
        porId.set(fila.id, fila);

        const rutaSpec = path.resolve(directorio, fila.enlace);
        if (!fs.existsSync(rutaSpec)) {
            errores.push(`${nombre}: el enlace ${fila.enlace} no apunta a un archivo existente`);
            continue;
        }
        const archivo = path.basename(rutaSpec);
        const dato = metadata.get(archivo) || leerMetadata(rutaSpec, archivo);
        if (!ESTADOS_VALIDOS.has(fila.estado)) errores.push(`${nombre}: estado inválido para ${fila.id}: ${fila.estado}`);
        if (dato.tieneIdDeclarado && dato.id !== fila.id) errores.push(`${nombre}: ${archivo} declara ${dato.id}, pero el índice usa ${fila.id}`);
        if (!dato.estado) errores.push(`${nombre}: ${archivo} no declara estado`);
        else if (dato.estado !== fila.estado) errores.push(`${nombre}: ${archivo} declara ${dato.estado}, pero el índice usa ${fila.estado}`);
        if (fila.estado === 'completed' && !dato.tieneIdDeclarado) {
            advertencias.push(`${nombre}: ${archivo} es legacy; su evidencia de cierre no está normalizada en front matter`);
        }
    }

    for (const archivo of archivos) {
        if (!porEnlace.has(archivo)) errores.push(`${nombre}: spec no registrada en el índice: ${archivo}`);
        const dato = metadata.get(archivo);
        if (!dato.id) errores.push(`${nombre}: ${archivo} no tiene ID declarado ni prefijo numérico`);
        if (!dato.estado || !ESTADOS_VALIDOS.has(dato.estado)) errores.push(`${nombre}: ${archivo} no tiene un estado válido`);
        if (dato.estado === 'completed' && !/(?:prueb|test|verific|evidencia)/i.test(dato.contenido)) {
            advertencias.push(`${nombre}: ${archivo} no contiene evidencia textual de pruebas o verificación`);
        }
    }

    return { errores, advertencias, filas: filas.length, specs: archivos.length };
}

function revisarTodo({ backendRoot = path.resolve(__dirname, '..'), frontendRoot = path.resolve(__dirname, '..', '..', 'ventanilla') } = {}) {
    const backendSpecs = path.join(backendRoot, 'specs');
    const frontendSpecs = path.join(frontendRoot, 'specs');
    const catalogos = [
        revisarCatalogo({
            nombre: 'backend',
            directorio: backendSpecs,
            indice: path.join(backendSpecs, 'indice.md')
        }),
        revisarCatalogo({
            nombre: 'frontend',
            directorio: frontendSpecs,
            indice: path.join(frontendSpecs, 'indice.md')
        })
    ];
    return {
        errores: catalogos.flatMap(catalogo => catalogo.errores),
        advertencias: catalogos.flatMap(catalogo => catalogo.advertencias),
        catalogos
    };
}

function main() {
    const resultado = revisarTodo();
    for (const catalogo of resultado.catalogos) {
        console.log(`specs:${catalogo.specs} índice:${catalogo.filas} (${catalogo.errores.length} errores, ${catalogo.advertencias.length} advertencias)`);
    }
    for (const advertencia of resultado.advertencias) console.warn(`ADVERTENCIA: ${advertencia}`);
    if (resultado.errores.length) {
        for (const error of resultado.errores) console.error(`ERROR: ${error}`);
        process.exitCode = 1;
        return;
    }
    console.log('Índices de specs válidos.');
}

if (require.main === module) main();

module.exports = { leerMetadata, parsearIndice, revisarCatalogo, revisarTodo };
