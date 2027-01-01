// Motor offline-first de la PWA + transport REAL a Supabase (RPC public.cert_upsert_response).
// Reusa la capa de captura agnóstica de @vgsdk/eudr-react (engine + antifraude).
import Dexie from 'dexie'
import { createCertOfflineEngine, visibleParaCuenta } from './eudr-react/capture/cert-offline-engine.js'
import { evaluateRules } from './eudr-react/capture/fraud-rules-engine.js'
import { buildAntifraudeCtxEUDR } from './eudr-react/useCertCapture.js'
import { supabase } from './supabase.js'
import { tipoReal, TIPOS_ADMITIDOS, huellaSha256 } from './eudr-react/capture/archivo-evidencia.js'

// sesión mutable (client_slug + email) que el App fija tras login + selección de tenant.
const session = { slug: null, email: null }
export function setCaptureSession({ slug, email }) {
  if (slug !== undefined) session.slug = slug
  if (email !== undefined) session.email = email
}
export function getCaptureSession() { return { ...session } }

/* 🔴 UNA BASE LOCAL POR CUENTA (31-dic-2026). Antes todas las cuentas de un teléfono compartían `vg-cert-capture`.
   Ahora cada una tiene la suya, `vg-cert-capture-<user.id>`, y la común queda para la demostración y para lo que
   todavía no reclama su dueño. Cada base tiene su propio motor y su propio transporte (crearMotor): un respaldo que
   quedó a medias al cambiar de cuenta termina de anotar en SU base, nunca en la de quien entró después. */
const BASE_COMUN = 'vg-cert-capture'
function abrirBase(nombre) {
  const d = new Dexie(nombre)
  d.version(1).stores({
    cert_responses: '++_idb_id,local_id,form_key,sync_status,created_at',
    cert_photos: 'photo_id,local_id',
    cert_sync_queue: 'queue_id,local_id'
  })
  return d
}

const BUCKET = 'cert-evidencias'
// El linaje de versiones (de qué versión parte cada guardado) viaja dentro de `data` con esta clave: la tabla del
// servidor no tiene columna para él, y sin él otro equipo no sabría plegar las versiones como lo hace este.
const CLAVE_VERSION_DE = '__version_de'

const enLinea = () => (typeof navigator === 'undefined' ? true : navigator.onLine !== false)

/**
 * Traduce un error de Supabase (RPC o Storage) a un motivo que la app puede decir en lenguaje llano.
 * tipos: sin_red · sin_sesion · sin_finca · sin_permiso · sellada · otro. El mensaje original se conserva.
 */
export function clasificarError(err) {
  const mensaje = String((err && (err.message || err.error_description || err.error)) || err || '')
  const t = tipo => ({ tipo, mensaje })
  if (!enLinea()) return t('sin_red')
  if (/failed to fetch|networkerror|load failed|network request failed|fetch failed|err_internet|err_network|timed? ?out/i.test(mensaje)) return t('sin_red')
  if (/respuesta sellada/i.test(mensaje)) return t('sellada')
  if (/<null>/.test(mensaje)) return t('sin_finca')
  if (/sin grant eudr|row-level security|not authorized|unauthorized|permission denied|\b403\b/i.test(mensaje)) return t('sin_permiso')
  if (/jwt|refresh token|invalid claim|session.*(missing|expired)|\b401\b/i.test(mensaje)) return t('sin_sesion')
  return t('otro')
}

/* «Ya existe» al subir sin reemplazo. Supabase Storage lo dice con 409, «The resource already exists» o
   «Duplicate» según la versión; se aceptan las tres formas. */
function yaExiste(err) {
  const t = [err && err.message, err && err.error, err && err.statusCode, err && err.status].filter(Boolean).join(' ')
  return /already exists|duplicate|\b409\b/i.test(t)
}

function extDe(mime) {
  return mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : mime.includes('pdf') ? 'pdf' : mime.includes('heic') ? 'heic' : 'jpg'
}

// transport: sube cada fila a la RPC public.cert_upsert_response (upsert por local_id + sellado server-side).
const crearTransporte = (db, cuenta) => async function transport({ rows, photos }) {
  // sin sesión autenticada (p. ej. modo demo) no se intenta el RPC: el dato queda en IDB (no se
  // pierde, R2) y se sincroniza cuando el usuario inicie sesión con acceso a la finca.
  /* 🔴 6-oct-2026: aquí antes decía `const { data: { session } } = …`, que TAPABA la variable de módulo
     `session` (slug + email). El respaldo `session.slug` de abajo leía la sesión de autenticación, que no
     tiene slug: sin finca en la fila, el client_slug salía null y el servidor lo rechazaba. */
  const { data: { session: authSession } } = await supabase.auth.getSession()
  if (!authSession) return { ok: false, skip: true, reason: 'sin sesión', error: { tipo: 'sin_sesion', mensaje: 'sin sesión' } }
  /* Solo sube el motor de la base en uso. Al volver la señal despiertan todos los que se crearon: sin esto, el de la base
     común subía lo mismo que ya se había copiado a la de la cuenta. (Si coincide con la mudanza, el servidor no duplica:
     reconoce el local_id.) */
  if ((cuenta || '') !== activa) return { ok: false, skip: true, reason: 'base sin uso', error: { tipo: 'otra_cuenta', mensaje: 'espera a su cuenta' } }
  // lo de otra cuenta no se sube con esta sesión: espera a que su dueño vuelva a entrar
  const deOtra = { ok: false, skip: true, reason: 'otra cuenta', error: { tipo: 'otra_cuenta', mensaje: 'se guardó con otra cuenta; se respalda cuando esa cuenta entre en este equipo' } }
  if (cuenta && authSession.user?.id !== cuenta) return deOtra
  if (!cuenta && rows.some(r => !visibleParaCuenta(r, { email: authSession.user?.email, company_id: null }))) return deOtra
  /* La subida entera usa la credencial de la cuenta que se acaba de comprobar. supabase-js pondría en cada petición la
     sesión del momento: si alguien cambiara de cuenta entre una evidencia y la siguiente, se subiría a nombre de otra. */
  const credencial = `Bearer ${authSession.access_token}`
  const serverIds = {}
  for (const row of rows) {
    /* 23-dic-2026 (revisión de seguridad): la finca de la sesión solo se le pone a una fila de la misma cuenta.
       Una fila sin finca de otra persona (teléfono compartido) no se sube a la finca de quien entró después. */
    const autor = String(row.Email_Usuario || '').toLowerCase()
    const deEstaCuenta = !!session.email && autor === String(session.email).toLowerCase()
    const clientSlug = row.client_slug || row.company_id || (deEstaCuenta ? session.slug : null) || null
    // sin finca no hay a dónde respaldar: ni el bucket ni la RPC lo aceptan. Se dice, no se intenta.
    if (!clientSlug) return { ok: false, error: { tipo: 'sin_finca', mensaje: 'sin client_slug' } }
    // 1) Subir las EVIDENCIAS/fotos al bucket privado de Supabase Storage (cert-evidencias).
    //    Path: <client_slug>/<local_id>/<field>.<ext> -> la RLS valida acceso a la finca con el path.
    //    Aseguradas en el servidor + respaldadas; la referencia (path) va en cert_responses.fotos.
    const fotoRefs = []
    /* 🔴 Una versión nueva hereda evidencias de la anterior (5-oct-2026): el motor las pasa junto con las
       propias. Antes se filtraba por local_id === row.local_id y la versión subía SIN las heredadas.
       La ruta usa el local_id de la versión donde se guardó la evidencia: es la misma en todas las
       versiones, así que una evidencia ya subida no se vuelve a subir (y si se reintenta, «ya existe» cuenta como subida). */
    const ids = new Set((row.fotos || []).map(f => f.photo_id))
    for (const p of (photos || []).filter(x => x.local_id === row.local_id || ids.has(x.photo_id))) {
      const porSubir = p.sync_status !== 'synced' && !!p.blob
      /* 🔴 13-oct-2026 (ASVS L1): antes de subir se comprueba el tipo REAL por los primeros bytes (el formulario ya
         lo hace al adjuntar; esto cubre lo capturado antes del arreglo). Lo que no es de los tipos admitidos no se
         sube: la versión queda en el equipo con el motivo a la vista, sin perder nada (R1). El tipo detectado se
         guarda en el equipo para que la ruta y el tipo sean los mismos en las versiones que hereden la evidencia. */
      if (porSubir) {
        const t = await tipoReal(p.blob)
        if (!t) return { ok: false, error: { tipo: 'otro', mensaje: `la evidencia «${p.name || p.field || 'archivo'}» no es ${TIPOS_ADMITIDOS}` } }
        if (t.mime !== p.mime) { p.mime = t.mime; await db.cert_photos.update(p.photo_id, { mime: t.mime }) }
      }
      /* 🔴 HUELLA (13-oct-2026). El sello del servidor cubre la RUTA de la evidencia, no su contenido. La sha256 del
         archivo, calculada en el equipo ANTES de subirlo, viaja en la referencia (fotos[].sha256) y queda sellada
         con la respuesta: si alguien sustituye el archivo en el depósito, la huella ya no coincide. Se guarda en el
         equipo para que las versiones que heredan la evidencia lleven la MISMA huella (el servidor compara `fotos`
         al reconocer un reenvío idéntico). Una evidencia traída de otro equipo trae la suya. */
      let sha256 = p.sha256 || null
      if (!sha256 && p.blob) {
        sha256 = await huellaSha256(p.blob)
        if (sha256) { p.sha256 = sha256; await db.cert_photos.update(p.photo_id, { sha256 }) }
      }
      const mime = p.mime || 'image/jpeg'
      /* 🔴 La ruta llevaba solo el nombre del campo y el upload iba con upsert:true, así que dos
         evidencias del MISMO campo se pisaban en el bucket: subía la segunda y la primera
         desaparecía sin aviso. Se le agrega el identificador de la evidencia. Se puede cambiar
         el formato sin migrar nada porque cert_responses está en cero. */
      const safe = String(p.field || 'evidencia').replace(/[^\w.-]/g, '_')
      const sufijo = String(p.photo_id || '').replace(/[^\w]/g, '').slice(0, 8)
      // una evidencia traída del servidor (otro equipo) ya tiene su ruta: se reusa, no se vuelve a subir
      const path = p.path || `${clientSlug}/${p.local_id || row.local_id}/${safe}${sufijo ? '_' + sufijo : ''}.${extDe(mime)}`
      /* 🔴 SIN REEMPLAZO (13-oct-2026, ASVS L1). Con upsert:true, cualquiera con acceso a la finca podía sustituir
         una evidencia ya sellada subiendo otro archivo a la misma ruta. Ahora upsert:false, y «ya existe» cuenta como
         subida: la ruta lleva el identificador de la evidencia, así que si existe es porque un intento anterior de
         este mismo respaldo llegó (y se cortó antes de la respuesta). La huella permite comprobar que es el mismo. */
      if (porSubir) {
        const { error: upErr } = await supabase.storage.from(BUCKET)
          .upload(path, p.blob, { upsert: false, contentType: mime, headers: { Authorization: credencial } })
        if (upErr && !yaExiste(upErr)) return { ok: false, error: clasificarError(upErr) }
      }
      fotoRefs.push({ field: p.field, path, photo_id: p.photo_id, bucket: BUCKET, name: p.name || null, mime, sha256 })
    }
    // 2) Subir la respuesta (con las referencias de las fotos ya en Storage).
    const data = { ...(row.data || {}) }
    if (row.version_de) data[CLAVE_VERSION_DE] = row.version_de
    const payload = {
      local_id: row.local_id,
      client_slug: clientSlug,
      form_key: row.form_key,
      certificacion: row.certificacion,
      cultivo: row.cultivo || null,
      producer_id: row.productor_id || null,
      finca_id: row.finca_id || null,
      data,
      fotos: fotoRefs.length ? fotoRefs : (row.fotos || []),
      geom: row.geom ? JSON.stringify(row.geom) : null,
      email_usuario: row.Email_Usuario || authSession.user?.email || null,
      timestamp_creacion: row.Timestamp_Creacion || null,
      // 🔴 6-oct-2026: el servidor ahora GUARDA el hash del equipo y el de la versión anterior (antes los descartaba)
      audit_hash: row.audit_hash || null,
      prev_hash: row.prev_hash || null
    }
    const { data: id, error } = await supabase.rpc('cert_upsert_response', { p: payload }).setHeader('Authorization', credencial)
    if (error) return { ok: false, error: clasificarError(error) }
    serverIds[row.local_id] = id
  }
  return { ok: true, serverIds }
}

const crearMotor = (db, cuenta) => createCertOfflineEngine({
  db,
  transport: crearTransporte(db, cuenta),
  getCompanyId: () => session.slug,        // se persiste como company_id; el transport lo usa como client_slug
  getUser: () => ({ email: session.email }),
  // Capa 1 antifraude: evalúa plausibilidad OFFLINE al guardar (no bloquea; marca el nivel de riesgo)
  antifraude: (record) => {
    try { return evaluateRules(buildAntifraudeCtxEUDR(record)) } catch { return null }
  }
})

const motores = new Map()   // cuenta ('' = la común) → { db, base }
function motorDe(cuenta) {
  if (!motores.has(cuenta)) {
    const d = abrirBase(cuenta ? `${BASE_COMUN}-${cuenta}` : BASE_COMUN)
    motores.set(cuenta, { db: d, base: crearMotor(d, cuenta || null) })
  }
  return motores.get(cuenta)
}

// `db` y `base` son SIEMPRE los de la cuenta activa. Se exporta `db` como enlace vivo: quien la importa ve el cambio.
let activa = ''
let { db, base } = motorDe('')
const oyentes = new Set()
let faltaTraer = null   // { m, email, n }: versiones de la cuenta que siguen en la base común porque la mudanza falló
/* Lo que no se pudo traer se CUENTA como pendiente y se dice: sin esto, la barra diría «todo respaldado» y «Salir» no
   avisaría. Con pendientes a la vista, la app reintenta sola cada 90 s y al tocar «Respaldar ahora». */
function conLoQueFalta(s) {
  if (!faltaTraer || faltaTraer.m.db !== db || !faltaTraer.n) return s
  return { ...s, pending: s.pending + faltaTraer.n, total: s.total + faltaTraer.n,
    lastError: { tipo: 'otro', mensaje: 'no se pudieron preparar todas las versiones de este equipo; puede faltar espacio libre' } }
}
const avisar = s => { const t = conLoQueFalta(s); oyentes.forEach(fn => { try { fn(t) } catch {} }) }
let soltarEstado = base.onStatus(avisar)

let turnoCuenta = 0
/**
 * Pone en uso la base local de una cuenta (sin cuenta: la común). Se llama ANTES de mostrar la app a esa cuenta.
 * Primero trae de la base común lo que es suyo. Si eso falla, la cuenta entra igual y se reintenta al respaldar:
 * lo que no se pudo traer sigue intacto en la común.
 */
export async function activarCuenta(user) {
  const mio = ++turnoCuenta
  let cuenta = user?.id || ''
  if (cuenta === activa) return
  let m = motorDe(cuenta)
  if (cuenta) {
    try { await m.db.open(); await traerDeLaComun(m, user.email) }
    catch (e) {   // sin su base se trabaja en la común (nunca en la de la cuenta anterior): guardar no se impide (R1)
      console.warn('[base local] no se pudo abrir la de la cuenta:', e?.message || e)
      cuenta = ''; m = motorDe('')
    }
  }
  if (mio !== turnoCuenta) return   // mientras tanto entró o salió otra cuenta: manda la última
  activa = cuenta
  db = m.db; base = m.base
  soltarEstado()
  soltarEstado = base.onStatus(avisar)
  try { await base.refreshCounts() } catch (e) { console.warn('[base local] no responde:', e?.message || e) }   // nunca impide entrar
}

const propiasDe = async (d, correo) => (await d.cert_responses.toArray()).filter(r => r.local_id && visibleParaCuenta(r, { email: correo, company_id: null }))
let trayendo = null   // una mudanza a la vez: «Respaldar ahora» y la vuelta de la señal pueden coincidir
function traerDeLaComun(m, email) {
  const previa = trayendo || Promise.resolve()
  const esta = previa.then(() => traer(m, email)).finally(() => { if (trayendo === esta) trayendo = null })
  return (trayendo = esta)
}
async function traer(m, email) {
  const comun = motorDe('').db
  try { await mudarALaCuenta(comun, m.db, email); faltaTraer = null }
  catch (e) {
    console.warn('[base local] lo de la base común se traerá después:', e?.message || e)
    let n = 0
    try {   // solo las que ni están respaldadas ni alcanzaron a copiarse
      const ya = new Set((await m.db.cert_responses.toArray()).map(r => r.local_id))
      n = (await propiasDe(comun, String(email || '').toLowerCase())).filter(r => r.sync_status !== 'synced' && !ya.has(r.local_id)).length
    } catch {}
    faltaTraer = { m, email, n }
  }
}

/** Cuántas versiones de esta cuenta siguen sin respaldar en el equipo, también las que esperan en la base común. */
export async function sinRespaldar() {
  const n = await db.cert_responses.where('sync_status').anyOf('pending', 'failed').count()
  return n + (faltaTraer && faltaTraer.m.db === db ? faltaTraer.n : 0)
}

/**
 * Pasa de la base común a la de la cuenta lo que es de ella: lo que guardó, lo que trajo del servidor y, como hasta
 * ahora, lo de la demostración y lo que no tiene autor («inicia sesión para respaldar»). Lo de otra cuenta se queda
 * donde está hasta que esa cuenta entre.
 *
 * 🔴 Copia, comprueba y solo entonces borra (R1). IndexedDB no tiene transacciones entre dos bases: si se corta a la
 * mitad, la próxima vez encuentra lo ya copiado por su local_id, no lo duplica y termina de borrar.
 * @returns {Promise<number>} versiones que salieron de la base común.
 */
export async function mudarALaCuenta(origen, destino, email) {
  const correo = String(email || '').toLowerCase()
  if (!correo) return 0
  const mias = await propiasDe(origen, correo)
  if (!mias.length) return 0
  const locales = new Set(mias.map(r => r.local_id))
  const refs = r => (r.fotos || []).map(f => f && f.photo_id).filter(Boolean)
  // evidencias: las propias de esas versiones y las que heredan de otra versión. Primero solo las claves, y de una
  // en una después: juntar todos los archivos en memoria podría cerrar la app en un teléfono modesto.
  const idsFotos = [...new Set([...mias.flatMap(refs), ...await origen.cert_photos.where('local_id').anyOf([...locales]).primaryKeys()])]
  for (const id of idsFotos) {
    const p = await origen.cert_photos.get(id)
    if (!p) continue
    await destino.transaction('rw', destino.cert_photos, async () => {
      // la que vino del servidor es solo una referencia (sin archivo): si aquí está el archivo, vale el archivo
      const ya = await destino.cert_photos.get(id)
      if (!ya || (!ya.blob && p.blob)) await destino.cert_photos.put(p)
    })
    const q = await destino.cert_photos.get(id)
    if (p.blob && q?.blob?.size !== p.blob.size) throw new Error('una evidencia no se copió completa')
  }
  const cola = (await origen.cert_sync_queue.toArray()).filter(q => locales.has(q.local_id))
  await destino.transaction('rw', destino.cert_responses, destino.cert_sync_queue, async () => {
    const nuevas = new Set()
    for (const { _idb_id, ...r } of mias) {
      if (await destino.cert_responses.where('local_id').equals(r.local_id).first()) continue
      await destino.cert_responses.add(r); nuevas.add(r.local_id)
    }
    // la cola viaja con su versión: la de una que ya estaba no se repone (pudo haberse subido entretanto)
    const suya = cola.filter(q => nuevas.has(q.local_id))
    if (suya.length) await destino.cert_sync_queue.bulkPut(suya)
  })
  const llegaron = await destino.cert_responses.where('local_id').anyOf([...locales]).count()
  if (llegaron < locales.size) throw new Error('no llegaron todas las versiones')
  await origen.transaction('rw', origen.cert_responses, origen.cert_photos, origen.cert_sync_queue, async () => {
    await origen.cert_responses.bulkDelete(mias.map(r => r._idb_id))
    const quedan = await origen.cert_responses.toArray()
    const enUso = new Set(quedan.flatMap(refs)), vivas = new Set(quedan.map(r => r.local_id))
    const sobran = []
    for (const id of idsFotos) { const p = await origen.cert_photos.get(id); if (p && !enUso.has(id) && !vivas.has(p.local_id)) sobran.push(id) }
    await origen.cert_photos.bulkDelete(sobran)
    await origen.cert_sync_queue.bulkDelete(cola.map(q => q.queue_id))
  })
  return mias.length
}

// promesa con tope de tiempo: sin señal o con red lenta, la app no se queda esperando al servidor
function conTope(promesa, ms) {
  let t
  return Promise.race([promesa, new Promise(res => { t = setTimeout(() => res({ tope: true }), ms) })]).finally(() => clearTimeout(t))
}

async function contexto() {
  if (!session.slug) return { motivo: 'sin_finca' }
  if (!enLinea()) return { motivo: 'sin_red' }
  const { data: { session: authSession } } = await supabase.auth.getSession()
  if (!authSession) return { motivo: 'sin_sesion' }
  // la sesión guardada puede ser ya de otra persona (otra pestaña, o alguien que acaba de entrar)
  if (activa && authSession.user?.id !== activa) return { motivo: 'cambio_de_cuenta' }
  return { slug: session.slug, llave: `Bearer ${authSession.access_token}` }
}

/**
 * RETOMAR DESDE OTRO EQUIPO (6-oct-2026). Trae las versiones que el servidor tiene de la finca elegida
 * (public.cert_mis_respuestas) y guarda en este equipo las que falten, como YA RESPALDADAS. El formulario las
 * pliega después con la misma lógica de versiones de siempre (rehidratarVersiones). Las evidencias NO se
 * descargan: se guarda su ruta y se muestran con una URL firmada cuando se abren. Sin sesión, sin finca o sin
 * red no hace nada: la app sigue con lo que hay en el equipo.
 * @param {string|null} form_key - un formulario, o null para todos los de la finca.
 */
export async function traerDelServidor(form_key = null) {
  const c = await contexto()
  if (!c.slug) return { ok: false, motivo: c.motivo }
  const quien = String(session.email || '').toLowerCase() || null   // se fija antes de pedir (no después)
  const { db: local, base: motor } = motores.get(activa)            // y la base también: si cambia la cuenta, no se mezcla
  const { data, error } = await supabase.rpc('cert_mis_respuestas', { p_client_slug: c.slug, p_form_key: form_key || null }).setHeader('Authorization', c.llave)
  if (error) return { ok: false, error: clasificarError(error) }
  // si mientras tanto cambió la cuenta o la finca, lo traído no se guarda: sería de otra sesión
  if ((String(session.email || '').toLowerCase() || null) !== quien || session.slug !== c.slug || local !== db) return { ok: false, motivo: 'cambio_de_cuenta' }
  let nuevas = 0
  for (const r of (Array.isArray(data) ? data : [])) {
    if (!r || !r.local_id) continue
    if (await local.cert_responses.where('local_id').equals(r.local_id).first()) continue   // ya está en este equipo
    const d = { ...(r.data || {}) }
    const version_de = d[CLAVE_VERSION_DE] || null
    delete d[CLAVE_VERSION_DE]
    const fotos = []
    for (const f of (Array.isArray(r.fotos) ? r.fotos : [])) {
      if (!f || !f.photo_id) continue
      fotos.push({ field: f.field, photo_id: f.photo_id })
      if (!(await local.cert_photos.get(f.photo_id))) {
        await local.cert_photos.put({
          photo_id: f.photo_id, local_id: r.local_id, field: f.field, blob: null, mime: f.mime || null,
          name: f.name || null, path: f.path || null, bucket: f.bucket || BUCKET, sha256: f.sha256 || null,
          sync_status: 'synced', remota: true
        })
      }
    }
    const ts = Date.parse(r.timestamp_creacion || r.created_at) || Date.now()
    await local.cert_responses.put({
      local_id: r.local_id, form_key: r.form_key, certificacion: r.certificacion || null,
      company_id: r.client_slug, productor_id: r.producer_id || null, finca_id: r.finca_id || null,
      data: d, fotos, version_de, geom: null, Email_Usuario: null,
      Timestamp_Creacion: r.timestamp_creacion || null, created_at: ts, updated_at: ts,
      audit_hash: r.audit_hash || null, prev_hash: r.prev_hash || null, audit_chain_seq: r.audit_chain_seq ?? null,
      content_hash: r.content_hash || null, sync_status: 'synced', server_id: r.id || null, synced_at: Date.now(),
      desde_servidor: true, traida_por: quien   // quién la trajo a este equipo
    })
    nuevas++
  }
  if (nuevas) await motor.refreshCounts()
  return { ok: true, nuevas, total: Array.isArray(data) ? data.length : 0 }
}

/**
 * Integridad del registro encadenado de un formulario EN EL SERVIDOR (public.cert_verificar_cadena).
 * Devuelve { ok, broken_at, total } o { error } / { motivo } si no se pudo consultar.
 */
export async function verificarCadena(form_key) {
  const c = await contexto()
  if (!c.slug) return { motivo: c.motivo }
  const { data, error } = await supabase.rpc('cert_verificar_cadena', { p_client_slug: c.slug, p_form_key: form_key })
  if (error) return { error: clasificarError(error) }
  const fila = Array.isArray(data) ? data[0] : data
  if (!fila) return { ok: true, broken_at: null, total: 0 }
  return { ok: fila.ok !== false, broken_at: fila.broken_at || null, total: Number(fila.total || 0) }
}

/**
 * Dirección para VER una evidencia. Si el archivo está en este equipo, una URL local del blob (quien la pide la
 * libera con URL.revokeObjectURL). Si vino del servidor, una URL firmada de una hora: el archivo no se duplica.
 * @returns {Promise<{ url, local: boolean } | null>}
 */
export async function urlEvidencia(photo_id) {
  const p = await db.cert_photos.get(photo_id)
  if (!p) return null
  if (p.blob) return { url: URL.createObjectURL(p.blob), local: true }
  if (!p.path) return null
  const { data, error } = await supabase.storage.from(p.bucket || BUCKET).createSignedUrl(p.path, 3600)
  if (error || !data?.signedUrl) return null
  return { url: data.signedUrl, local: false }
}

/**
 * AL SALIR (13-oct-2026, auditoría ASVS L1). «Salir» solo cerraba la sesión: todo lo capturado —respuestas y
 * evidencias— quedaba en el teléfono, a la vista de quien lo usara después. Esto borra de ESTE EQUIPO lo que ya
 * está respaldado en el servidor; al volver a entrar se trae de nuevo (traerDelServidor), con su cadena y sus
 * versiones, y las evidencias se ven por URL firmada.
 *
 * 🔴 Lo que NO está respaldado no se toca (R1: el dato del campo es sagrado), y tampoco las evidencias que una
 * versión pendiente hereda de una ya respaldada: sin su archivo, esa versión subiría sin la evidencia.
 * @returns {Promise<{ borradas: number, evidencias: number, quedan: number }>}
 */
export async function limpiarRespaldadoDelEquipo() {
  const { db, base } = motores.get(activa)   // fija para toda la limpieza
  const r = await db.transaction('rw', db.cert_responses, db.cert_photos, db.cert_sync_queue, async () => {
    const todas = await db.cert_responses.toArray()
    const quedan = todas.filter(x => x.sync_status !== 'synced')
    const borrar = todas.filter(x => x.sync_status === 'synced')
    const vivas = new Set(quedan.map(x => x.local_id))
    const usadas = new Set(quedan.flatMap(x => (x.fotos || []).map(f => f.photo_id)).filter(Boolean))
    await db.cert_responses.bulkDelete(borrar.map(x => x._idb_id))
    const fotos = (await db.cert_photos.toArray())
      .filter(p => !vivas.has(p.local_id) && !usadas.has(p.photo_id)).map(p => p.photo_id)
    await db.cert_photos.bulkDelete(fotos)
    const cola = (await db.cert_sync_queue.toArray()).filter(q => !vivas.has(q.local_id)).map(q => q.queue_id)
    await db.cert_sync_queue.bulkDelete(cola)
    return { borradas: borrar.length, evidencias: fotos.length, quedan: quedan.length }
  })
  await base.refreshCounts()
  return r
}

/* 🔴 RESCATE (21-dic-2026). Cada versión queda marcada con la finca escrita al guardarla (company_id) y el envío usa
   ESA marca. Las cuentas sin finca asignada veían un campo de texto libre: lo que escribieron allí el servidor lo
   rechaza siempre, y asignarles la finca después no bastaba, porque lo viejo seguía con la marca escrita a mano. */

/**
 * Versiones sin respaldar cuya marca no es ninguna de las fincas de esta cuenta. Solo las de esta misma cuenta (o
 * las del modo demo, que no llevan correo): en un equipo compartido no se tocan las de otra persona.
 */
export async function versionesSinFincaValida(fincas, email) {
  const mias = new Set(fincas || [])
  const correo = String(email || '').toLowerCase()
  if (!mias.size || !correo) return []
  const filas = await db.cert_responses.where('sync_status').anyOf('pending', 'failed').toArray()
  return filas.filter(r => {
    const marca = r.client_slug || r.company_id
    const autor = String(r.Email_Usuario || '').toLowerCase()
    const deDemo = !autor || autor === 'demo@vg.local'
    /* 31-dic-2026: lo hecho en la demostración sin elegir finca no lleva marca y nunca se ofrecía: quedaba sin respaldar
       para siempre. Lo propio sin marca no entra aquí: el envío le pone la finca elegida. */
    return marca ? !mias.has(marca) && (deDemo || autor === correo) : deDemo
  })
}

/**
 * Pasa esas versiones a `destino` (una finca de la cuenta) para que se puedan respaldar. El contenido, las evidencias
 * y la huella no cambian: la huella del equipo no cubre la finca. La marca anterior se conserva en `finca_anterior`.
 */
export async function pasarAFinca(destino, fincas, email) {
  if (!destino || !(fincas || []).includes(destino)) return 0
  const { db, base } = motores.get(activa)
  const filas = await versionesSinFincaValida(fincas, email)
  await db.transaction('rw', db.cert_responses, async () => {
    for (const r of filas) {
      await db.cert_responses.update(r._idb_id, {
        company_id: destino, client_slug: destino, finca_anterior: r.client_slug || r.company_id,
        sync_status: 'pending', sync_error: null
      })
    }
  })
  await base.refreshCounts()
  return filas.length
}

const enBase64 = blob => new Promise((res, rej) => {
  const l = new FileReader()
  l.onload = () => res(String(l.result)); l.onerror = () => rej(l.error)
  l.readAsDataURL(blob)
})

/**
 * Copia de TODO lo guardado en este equipo, evidencias incluidas, en un solo archivo. No necesita cuenta, finca ni
 * señal: es la salida cuando el servidor no recibe. Se arma por partes para no juntar todas las fotos en un texto.
 * @returns {Promise<{ blob: Blob, versiones: number, evidencias: number, ilegibles: number }>}
 */
/* 23-dic-2026 (revisión de seguridad): la copia lleva solo lo de la cuenta que la pide, más lo de la demostración y
   lo que no tiene autor. En un teléfono compartido, la copia de una cuenta no se lleva las capturas de otra.
   Sin cuenta (o en la demostración), solo lo de la demostración y lo que no tiene autor. */
export async function copiaDelEquipo(email) {
  const correo = String(email || '').toLowerCase()
  const { db } = motores.get(activa)
  // si algo de esta cuenta no se pudo traer de la base común, la copia lo lleva igual
  const bases = faltaTraer && faltaTraer.m.db === db ? [db, motorDe('').db] : [db]
  // lo traído del servidor ya está respaldado: entra solo en la copia de la cuenta que lo trajo
  const propia = r => visibleParaCuenta(r, { email: correo, company_id: null })   // sin finca: solo lo propio
  const filas = [], ids = [], vistas = new Set(), fotos = new Set()
  for (const b of bases) {
    const suyas = (await b.cert_responses.toArray()).filter(r => propia(r) && !vistas.has(r.local_id))
    for (const r of suyas) { filas.push(r); vistas.add(r.local_id) }
    const locales = suyas.map(r => r.local_id).filter(Boolean)
    const claves = [...(locales.length ? await b.cert_photos.where('local_id').anyOf(locales).primaryKeys() : []),
      ...suyas.flatMap(r => (r.fotos || []).map(f => f && f.photo_id)).filter(Boolean)]   // + las heredadas de otra versión
    for (const id of claves) if (!fotos.has(id)) { fotos.add(id); ids.push([b, id]) }
  }
  let evidencias = 0, ilegibles = 0
  const partes = ['{"formato":"vg-cert-copia/1","creada":' + JSON.stringify(new Date().toISOString())
    + ',"versiones":' + JSON.stringify(filas) + ',"evidencias":[']
  for (const [b, id] of ids) {
    let guardada = await b.cert_photos.get(id)
    // si aquí solo está la ficha (vino del servidor) y otra base tiene el archivo, la copia lleva el archivo
    if (guardada && !guardada.blob) for (const otra of bases) { const g = await otra.cert_photos.get(id); if (g?.blob) { guardada = g; break } }
    if (!guardada) continue
    const { blob, ...ficha } = guardada
    let archivo = null
    if (blob) { try { archivo = await enBase64(blob); evidencias++ } catch { ilegibles++ } }
    partes.push((partes.length > 1 ? ',' : '') + JSON.stringify({ ...ficha, archivo }))
  }
  partes.push(']}')
  return { blob: new Blob(partes, { type: 'application/json' }), versiones: filas.length, evidencias, ilegibles }
}

/* El motor que usa la app. Al abrir un formulario (getLatestState), antes de leer el equipo trae del servidor lo
   que falte, con un tope de 6 s: sin señal o con el servidor lento, se abre con lo que hay en el equipo. */
export const engine = {
  // cada llamada va al motor de la cuenta activa EN ESE MOMENTO: no se copian sus funciones una sola vez
  saveResponse: a => base.saveResponse(a),
  async flush() {
    if (faltaTraer && faltaTraer.m.db === db) { await traerDeLaComun(faltaTraer.m, faltaTraer.email); await base.refreshCounts() }
    return base.flush()
  },
  listResponses: k => base.listResponses(k),
  getResponse: id => base.getResponse(id),
  getPhotoBlob: id => base.getPhotoBlob(id),
  verifyResponseChain: k => base.verifyResponseChain(k),
  refreshCounts: () => base.refreshCounts(),
  statusSnapshot: () => conLoQueFalta(base.statusSnapshot()),
  onStatus(fn) { oyentes.add(fn); fn(conLoQueFalta(base.statusSnapshot())); return () => oyentes.delete(fn) },
  async getLatestState(form_key, ctx) {
    try { await conTope(traerDelServidor(form_key), 6000) } catch { /* nunca bloquea abrir el formulario */ }
    return base.getLatestState(form_key, ctx)
  },
  getPhotoUrl: urlEvidencia
}

export { db }
