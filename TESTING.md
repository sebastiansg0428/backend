# Guía de pruebas del backend

Esta guía explica cómo ejecutar y entender las pruebas del backend de
Ventanilla Única desde PowerShell.

## Requisitos

- Node.js 22.22.2 o una versión compatible con las herramientas actuales.
- Dependencias instaladas con `npm install`.
- MariaDB únicamente para las pruebas que la requieren.
- Una instancia MariaDB local, separada y dedicada exclusivamente a pruebas.

Las pruebas de base de datos requieren autorización explícita del responsable.
No uses producción, XAMPP, `ventanilla_unica`, `ventanilla_unica_test` ni otra
base existente o con datos reales. No copies estructura desde una base viva.
El runner crea bases nuevas `ventanilla_*`, instala el esquema desde migraciones
versionadas y genera únicamente fixtures sintéticos.

## Preparar MariaDB local exclusiva para pruebas

Usa una instancia separada de cualquier XAMPP o servicio de desarrollo, ligada
solo a loopback (`127.0.0.1` o `::1`) y con un directorio de datos dedicado que
no contenga bases reales. El runner exige un usuario local dedicado
`ventanilla_test_runner`, contraseña no vacía, puerto y ruta de datos esperados.
No inicies ni reconfigures XAMPP para satisfacer una prueba.

En PowerShell configura explícitamente estos valores para la terminal de pruebas;
no guardes contraseñas en archivos versionados:

```powershell
$env:TEST_MARIADB_HOST = '127.0.0.1'
$env:TEST_MARIADB_PORT = '3307'
$env:TEST_MARIADB_USER = 'ventanilla_test_runner'
$env:TEST_MARIADB_PASSWORD = '<contraseña local de pruebas>'
$env:TEST_MARIADB_DATADIR = 'C:\MariaDB\ventanilla-test\data'
$env:VENTANILLA_TEST_TEMP_ROOT = 'C:\Users\sebas\AppData\Local\Temp\opencode\ventanilla-tests'
```

El helper confirma que la conexión administrativa no tenga una base
seleccionada y que puerto y `@@datadir` coincidan con la instancia declarada.
Crea un esquema aleatorio `ventanilla_<suite>_<12hex>`, comprueba que no exista,
instala migraciones y verifica `SELECT DATABASE()` en las conexiones antes de
DDL/DML. `DB_NAME`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` y `UPLOAD_DIR`
se asignan al proceso de prueba antes de cargar el pool; el runner transmite
solo variables permitidas y no hereda otras variables de conexión.

Uploads y archivos temporales se guardan en una carpeta exclusiva creada bajo
`VENTANILLA_TEST_TEMP_ROOT`, fuera del repositorio. El helper registra los
recursos que crea y solo los elimina tras completar y marcar satisfactoriamente
la prueba. Ante error, interrupción, fallo del servidor o limpieza incierta,
conserva y reporta las bases/carpetas para inspección; no las borres por
comodines ni asumas que una ejecución interrumpida terminó su limpieza.

## Comprobación inicial

Desde la raíz del backend:

```powershell
cd C:\Users\sebas\OneDrive\Escritorio\ventanilla_app\backend
node --version
where.exe node
```

Estos comandos permiten confirmar qué versión de Node se está usando y desde
qué ubicación se está ejecutando. Si VS Code y PowerShell muestran ubicaciones
distintas, corrige primero el `PATH` de Windows.

## Comandos principales

### 1. Comprobar loopback

```powershell
npm run test:loopback
```

Esta prueba crea un servidor temporal en `127.0.0.1`, lo consulta con `fetch`
y lo cierra. Un resultado correcto se ve así:

```text
Loopback OK en 127.0.0.1:<puerto>
```

Ejecuta este comando cuando aparezca `fetch failed`, `EACCES`, `EPERM` o
`spawn EPERM`.

### 2. Suite general

```powershell
npm test
```

Esta es la validación diaria. Ejecuta las pruebas unitarias y HTTP que no
requieren activar MariaDB de forma explícita.

El resultado final tiene esta forma:

```text
Exitosas: 264
Omitidas: 5
Fallidas: 0
Totales: 269
```

La interpretación correcta es:

- `Exitosas`: pruebas que terminaron correctamente.
- `Omitidas`: pruebas opcionales que requieren MariaDB.
- `Fallidas`: pruebas con errores funcionales o de ejecución.
- `Totales`: suma de exitosas, omitidas y fallidas.

Una ejecución con `Fallidas: 0` es correcta aunque existan pruebas omitidas.

### 3. Suites MySQL

```powershell
npm run test:mysql
```

Este comando activa y ejecuta las suites que requieren MariaDB aislada:

- `TEST_CONSULTA_MYSQL`;
- `TEST_INTEGRIDAD_MYSQL`;
- `TEST_LOGIN_MYSQL`;
- `TEST_RECEPCION_RENDIMIENTO_MYSQL`;
- `TEST_TRASLADOS_MYSQL`;
- Migraciones 029 y 032–035 del portal.

El comando ejecuta cada archivo de forma secuencial y muestra un resumen
independiente. Antes, comprueba los cinco valores `TEST_MARIADB_*` y
`VENTANILLA_TEST_TEMP_ROOT` anteriores. Las bases se crean desde migraciones
versionadas, nunca desde `ventanilla_unica_test`. No configures estos valores
para producción, XAMPP ni otra instancia con datos reales.

Para ejecutar una suite MySQL individual:

```powershell
$env:TEST_TRASLADOS_MYSQL = '1'
node --experimental-test-isolation=none --test test\traslados-mysql.test.js
```

Al cerrar la terminal, la variable temporal desaparece. También puedes
limpiarla manualmente:

```powershell
Remove-Item Env:TEST_TRASLADOS_MYSQL -ErrorAction SilentlyContinue
```

Al terminar el grupo, limpia también las variables de conexión:

```powershell
Remove-Item Env:TEST_MARIADB_HOST, Env:TEST_MARIADB_PORT, Env:TEST_MARIADB_USER,
  Env:TEST_MARIADB_PASSWORD, Env:TEST_MARIADB_DATADIR, Env:VENTANILLA_TEST_TEMP_ROOT `
  -ErrorAction SilentlyContinue
```

### 4. Verificar sintaxis

```powershell
node --check server.js
node --check auth.js
node --check entregas-respuesta.js
```

Estas comprobaciones detectan errores de sintaxis, pero no sustituyen las
pruebas funcionales.

### 5. Revisar el diff

```powershell
git diff --check
```

Detecta espacios problemáticos y errores básicos de formato en los cambios.

## Qué hacer si aparece un error

### `fetch failed` con `127.0.0.1` o `localhost`

Primero ejecuta:

```powershell
npm run test:loopback
```

Si aparece una causa como `EACCES 127.0.0.1:<puerto>`, es una restricción de
permisos del entorno, no un fallo del endpoint.

En ese caso:

1. Ejecuta PowerShell fuera del entorno restringido de Codex.
2. Solicita permisos ampliados para la prueba.
3. Comprueba que Windows Defender o el antivirus no bloquee `node.exe`.
4. Repite `npm test`.

No clasifiques como infraestructura un `fetch failed` sin revisar su causa.
Si contiene una aserción incorrecta, un código HTTP inesperado o una excepción
de negocio, es un fallo funcional.

### `spawn EPERM`

Significa que Windows no permitió crear un proceso secundario. Puede ocurrir
cuando el ejecutor de VS Code, Node, el antivirus o una política de permisos
bloquea la tarea.

Prueba desde una terminal PowerShell normal:

```powershell
npm run test:loopback
npm test
```

Si es necesario, reinicia VS Code y cierra procesos Node anteriores. No edites
el código para resolver un problema de permisos del sistema.

### MariaDB no disponible

Mensajes como `ECONNREFUSED 3306`, `ER_ACCESS_DENIED_ERROR` o errores de
conexión a MariaDB son de infraestructura cuando la base de pruebas no está
disponible.

Verifica que las variables apunten a la instancia MariaDB exclusiva de pruebas.
No cambies a `ventanilla_unica_test`, XAMPP ni otra base existente como
alternativa. Si la conexión no coincide con el puerto/directorio de datos
esperado, la ejecución debe detenerse sin crear esquemas.

### Fallo funcional

Trata como fallo funcional:

- `Expected ... but received ...`;
- código HTTP distinto al esperado;
- permisos incorrectos;
- respuesta JSON incompleta o incompatible;
- excepción de aplicación sin una causa de infraestructura comprobable.

En ese caso conserva el mensaje completo, identifica el archivo y la línea de
la prueba, y revisa primero la ruta, el controlador, el servicio y la spec
relacionada antes de editar.

## Mensajes de error esperados en las pruebas

Algunas pruebas provocan errores intencionalmente para comprobar rollback,
limpieza de archivos, rechazo de PDFs cifrados o fallos de auditoría. Por eso
pueden aparecer mensajes como:

```text
Fallo de consulta simulado
Fallo de lectura simulado
PDF cifrado
Fallo ficticio de auditoría
```

No son fallos de la suite si el subtest termina con `ok` y el resumen muestra
`Fallidas: 0`.

## Flujo recomendado

### Para cambios pequeños de backend

```powershell
npm run test:loopback
npm test
node --check server.js
git diff --check
```

### Para cambios de autenticación, permisos, traslados o MySQL

```powershell
npm run test:loopback
npm test
npm run test:mysql
node --check server.js
git diff --check
```

### Para cambios de entregas o documentos

Además de las pruebas generales y MySQL, revisa específicamente:

- permisos por rol y dependencia;
- límites de tamaño y cantidad;
- PDFs corruptos o cifrados;
- limpieza de archivos temporales;
- idempotencia y reintentos;
- rollback y auditoría.

## Reporte final recomendado

Al terminar una tarea, registra:

```text
Comandos:
- npm test
- npm run test:mysql
- node --check server.js
- git diff --check

Resultados:
- Exitosas: ___
- Omitidas: ___
- Fallidas: ___

Clasificación:
- Funcionales: ___
- Infraestructura: ___

Revisión manual pendiente:
- ___
```

No marques una spec como `completed` mientras haya fallos funcionales,
decisiones pendientes o revisión humana sin confirmar.
