const test = require('node:test');
const assert = require('node:assert/strict');
const { CONTRATO_PORTAL } = require('../migrations/035_portal_esquema_compatible');

test('035 conserva el contrato estructural completo de 032, 033 y 034', () => {
    assert.deepEqual(CONTRATO_PORTAL, {
        reglas: {
            pin: 'hash_bcrypt_y_pin_cifrado_aes_256_gcm_para_reimpresion',
            publicacion: 'historial_append_only_y_ultima_accion_controla_visibilidad',
            acceso: 'evento_por_acceso_correcto',
            descarga: 'un_evento_por_documento',
            acuse: 'clave_unica_y_primera_entrega_final_vigente',
        },
        portal_accesos_radicado: {
            motor: 'InnoDB',
            colacion_tabla: 'utf8mb4_unicode_ci',
            columnas: [
                ['numero_radicado', 'igual_a_radicados.numero_radicado', 'NO', null],
                ['pin_hash', 'char(60)', 'NO', null, 'ascii_bin'],
                ['pin_cifrado', 'varbinary(255)', 'YES', null],
                ['activo', 'tinyint(1)', 'NO', '1'],
                ['version', 'int unsigned', 'NO', '1'],
                ['creado_en_utc', 'datetime(6)', 'NO', null],
                ['actualizado_en_utc', 'datetime(6)', 'NO', null],
            ],
            indices: {
                PRIMARY: [0, ['numero_radicado']],
            },
            clavesForaneas: [
                ['fk_portal_acceso_radicado', ['numero_radicado'], 'radicados', ['numero_radicado'], 'RESTRICT', 'RESTRICT'],
            ],
        },
        entregas_web_ciudadano: {
            motor: 'InnoDB',
            colacion_tabla: 'utf8mb4_unicode_ci',
            columnas: [
                ['id', 'bigint unsigned', 'NO', 'auto_increment'],
                ['respuesta_id', 'int', 'NO', null],
                ['numero_radicado', 'igual_a_radicados.numero_radicado', 'NO', null],
                ['actor_tipo', "enum('ciudadano','entidad_externa')", 'NO', null],
                ['canal', "enum('digital_web')", 'NO', "'digital_web'"],
                ['fecha_acuse_utc', 'datetime(6)', 'NO', null],
                ['clave', 'char(36)', 'NO', null, 'ascii_bin'],
                ['creado_en_utc', 'datetime(6)', 'NO', null],
                ['anulado_en_utc', 'datetime(6)', 'YES', null],
                ['anulador_id', 'int', 'YES', null],
                ['anulador_nombre', 'varchar(150)', 'YES', null],
                ['motivo_anulacion', 'varchar(2000)', 'YES', null],
            ],
            indices: {
                PRIMARY: [0, ['id']],
                uq_entrega_web_clave: [0, ['clave']],
                idx_entrega_web_respuesta: [1, ['respuesta_id', 'id']],
                idx_entrega_web_radicado: [1, ['numero_radicado', 'id']],
            },
            clavesForaneas: [
                ['fk_entrega_web_respuesta', ['respuesta_id'], 'respuestas_radicado', ['id'], 'RESTRICT', 'RESTRICT'],
                ['fk_entrega_web_radicado', ['numero_radicado'], 'radicados', ['numero_radicado'], 'RESTRICT', 'RESTRICT'],
                ['fk_entrega_web_anulador', ['anulador_id'], 'usuarios', ['id'], 'RESTRICT', 'RESTRICT'],
            ],
        },
        publicaciones_portal_respuesta: {
            motor: 'InnoDB',
            colacion_tabla: 'utf8mb4_unicode_ci',
            columnas: [
                ['id', 'bigint unsigned', 'NO', 'auto_increment'],
                ['respuesta_id', 'int', 'NO', null],
                ['numero_radicado', 'igual_a_radicados.numero_radicado', 'NO', null],
                ['accion', "enum('publicada','retirada')", 'NO', null],
                ['actor_id', 'int', 'NO', null],
                ['actor_nombre', 'varchar(150)', 'NO', null],
                ['actor_rol', "enum('administrador','ventanilla')", 'NO', null],
                ['ocurrido_en_utc', 'datetime(6)', 'NO', null],
            ],
            indices: {
                PRIMARY: [0, ['id']],
                idx_publicacion_portal_respuesta: [1, ['respuesta_id', 'id']],
                idx_publicacion_portal_radicado: [1, ['numero_radicado', 'id']],
            },
            clavesForaneas: [
                ['fk_publicacion_portal_respuesta', ['respuesta_id'], 'respuestas_radicado', ['id'], 'RESTRICT', 'RESTRICT'],
                ['fk_publicacion_portal_radicado', ['numero_radicado'], 'radicados', ['numero_radicado'], 'RESTRICT', 'RESTRICT'],
                ['fk_publicacion_portal_actor', ['actor_id'], 'usuarios', ['id'], 'RESTRICT', 'RESTRICT'],
            ],
        },
        eventos_portal_respuesta: {
            motor: 'InnoDB',
            colacion_tabla: 'utf8mb4_unicode_ci',
            columnas: [
                ['id', 'bigint unsigned', 'NO', 'auto_increment'],
                ['numero_radicado', 'igual_a_radicados.numero_radicado', 'NO', null],
                ['respuesta_id', 'int', 'YES', null],
                ['documento_id', 'int', 'YES', null],
                ['tipo', "enum('acceso','descarga')", 'NO', null],
                ['ocurrido_en_utc', 'datetime(6)', 'NO', null],
            ],
            indices: {
                PRIMARY: [0, ['id']],
                uq_evento_portal_documento: [0, ['documento_id']],
                idx_evento_portal_radicado: [1, ['numero_radicado', 'id']],
                idx_evento_portal_respuesta: [1, ['respuesta_id', 'id']],
            },
            clavesForaneas: [
                ['fk_evento_portal_radicado', ['numero_radicado'], 'radicados', ['numero_radicado'], 'RESTRICT', 'RESTRICT'],
                ['fk_evento_portal_respuesta', ['respuesta_id'], 'respuestas_radicado', ['id'], 'RESTRICT', 'RESTRICT'],
                ['fk_evento_portal_documento', ['documento_id'], 'documentos_respuesta', ['id'], 'RESTRICT', 'RESTRICT'],
            ],
        },
    });
});

test('035 declara en su contrato que las reglas de comportamiento son aditivas', () => {
    assert.deepEqual(CONTRATO_PORTAL.reglas, {
        pin: 'hash_bcrypt_y_pin_cifrado_aes_256_gcm_para_reimpresion',
        publicacion: 'historial_append_only_y_ultima_accion_controla_visibilidad',
        acceso: 'evento_por_acceso_correcto',
        descarga: 'un_evento_por_documento',
        acuse: 'clave_unica_y_primera_entrega_final_vigente',
    });
});
