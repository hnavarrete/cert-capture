// Formularios PROPIOS de una empresa (es_custom) → SQL que los deja en compliance.cert_form_defs.schema_json.
//
// Por qué así (2-dic-2026): el estándar interno de un cliente no puede ir en src/schemas.bundle.json, que es público
// (lo descarga cualquiera que abra la app) y nombraría al cliente. Va al servidor, y la app lo pide después de
// iniciar sesión con public.cert_formularios_propios(), que solo lo entrega a quien tiene acceso a la empresa dueña.
//
// Uso:  node scripts/sql-formularios-propios.mjs [form_key ...]  > salida.sql
//   Sin argumentos genera todos los es_custom de la fuente. Escribe SQL a la salida estándar: NO toca la base.
//   El SQL solo ACTUALIZA filas que ya existen en cert_form_defs (no crea formularios nuevos sin ficha).
// Fuente de verdad: ../../encuestador-eudr/frontend/src/form-schemas (o CERT_SCHEMAS_SRC).

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { aShapeBundle } from './forma-bundle.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SRC_DIR = process.env.CERT_SCHEMAS_SRC
  ? path.resolve(process.env.CERT_SCHEMAS_SRC)
  : path.resolve(__dirname, '../../encuestador-eudr/frontend/src/form-schemas')
const { ALL_SCHEMAS, CERTIFICACIONES } = await import(`${pathToFileURL(SRC_DIR).href}/_index.js`)

const pedidos = new Set(process.argv.slice(2))
const propios = ALL_SCHEMAS.filter(s => s.es_custom && s.programa_owner && (!pedidos.size || pedidos.has(s.form_key)))
if (!propios.length) { console.error('· ningún formulario propio coincide'); process.exit(1) }

const titulos = Object.fromEntries((CERTIFICACIONES || []).map(c => [c.key, c.titulo]))
const lit = v => "'" + String(v).replace(/'/g, "''") + "'"

console.log('-- Generado por scripts/sql-formularios-propios.mjs el ' + new Date().toISOString())
console.log('begin;')
for (const s of propios) {
  const forma = aShapeBundle(s)
  forma.cert_titulo = titulos[s.certificacion] || null
  console.log(`update compliance.cert_form_defs set schema_json = ${lit(JSON.stringify(forma))}::jsonb, updated_at = now()` +
    ` where form_key = ${lit(s.form_key)} and es_custom and programa_owner = ${lit(s.programa_owner)};`)
  console.error(`· ${s.form_key} (${s.programa_owner}): ${forma.n_campos} campos`)
}
console.log('commit;')
