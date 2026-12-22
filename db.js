const mysql = require('mysql2/promise');

const entorno = String(process.env.NODE_ENV || '').trim().toLowerCase();
const entornosLocales = new Set(['development', 'test']);
const esEntornoLocal = entornosLocales.has(entorno);
const variablesCriticas = ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];
const faltantes = variablesCriticas.filter(nombre => {
    const valor = process.env[nombre];
    return valor === undefined || String(valor).trim() === '';
});

if (!esEntornoLocal && faltantes.length) {
    throw new Error(
        `[db] Configuración MySQL incompleta para NODE_ENV="${entorno || 'no definido'}". ` +
        `Faltan variables obligatorias: ${faltantes.join(', ')}.`
    );
}

const pool = mysql.createPool({
    host: process.env.DB_HOST || (esEntornoLocal ? 'localhost' : undefined),
    port: process.env.DB_PORT ? Number(process.env.DB_PORT) : undefined,
    user: process.env.DB_USER || (esEntornoLocal ? 'root' : undefined),
    password: process.env.DB_PASSWORD || (esEntornoLocal ? '' : undefined),
    database: process.env.DB_NAME || (esEntornoLocal ? 'ventanilla_unica' : undefined),
    dateStrings: true,
    waitForConnections: true,
    connectionLimit: 10,
    // SEC-112: cola finita; al llenarse, mysql2 rechaza con 'Queue limit reached.'
    // y el manejador global responde 503.
    queueLimit: 50
});

console.log('📦 Pool de conexiones MySQL configurado.');

module.exports = pool;
