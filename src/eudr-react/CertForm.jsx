// <CertForm> — render dinámico de un form-schema de certificación VG, offline-first.
// Lo consumen el APK VG Suite (#07) y el ERP (#03): le pasan un schema (de @vgsdk/cert-schemas) y
// un engine (createCertOfflineEngine) y obtienen la pantalla de captura completa sin construirla.
//
// Reglas VG aplicadas:
//  - R1/R2 offline-safe: al guardar se LEE DEL DOM (blur + value), no del state de React, para evitar
//    el race del IME en Android (el buffer no llega al state hasta blur). Cada input lleva [data-field].
//  - R22: el campo gps_polygon ofrece CONECTAR el polígono del visor (no recapturar) vía onConnectPolygon.
//  - Antifraude: si el engine devuelve flags/nivel, se muestran (la UI no miente sobre el estado del dato).

import React, { useRef, useState, useCallback, useEffect, useMemo } from 'react'
import { tipoReal, TIPOS_ADMITIDOS } from './capture/archivo-evidencia.js'
import { esPoligonoEjemplo } from './poligono-ejemplo.js'

const TIPOS_TEXTO = new Set(['text', 'email', 'tel', 'number', 'decimal', 'date'])

function fieldKey(seccionKey, campoKey) { return `${seccionKey}.${campoKey}` }

// Ícono de la línea visual de VG (Material Symbols). Nunca emojis en cara pública (R28).
export function Icono({ n, className = '' }) {
  return <span className={'material-symbols-outlined vg-ic ' + className} aria-hidden="true">{n}</span>
}

/* 🔴 La respuesta de un punto de control vive en `<clave>.estado` (así la escribe readFormFromContainer),
   no en `value[clave].estado`. Leyendo la forma equivocada, ni el contador de la sección ni el
   formulario reabierto veían nada respondido (5-oct-2026). */
function respuestaDe(value, sec, c) {
  const k = fieldKey(sec.key, c.key)
  if (c.tipo === 'control_point') return value[k + '.estado'] ?? (value[k] && value[k].estado)
  return value[k]
}
const lleno = v => v !== undefined && v !== null && v !== '' && v !== false && !(Array.isArray(v) && v.length === 0)

// Conteo respondidas/total por sección (badge del acordeón — gamificación seria)
function contarSeccion(sec, value = {}) {
  let total = 0, hechas = 0
  for (const c of (sec.campos || [])) {
    if (c.tipo === 'nota' || c.tipo === 'info') continue
    total++
    if (lleno(respuestaDe(value, sec, c))) hechas++
  }
  return { total, hechas }
}

// Progreso de completitud del formulario (gamificación seria): cuenta campos respondidos vs total.
// Distingue Major Must / Minor Must (control_points por nivel) para el umbral vendible del marketplace
// (100% Major + ≥95% Minor — ver export-policy / marco antifraude).
export function progresoDe(schema, data) {
  let total = 0, hechas = 0, major = 0, majorOk = 0, minor = 0, minorOk = 0, noConformes = 0
  for (const sec of (schema.secciones || [])) {
    for (const c of (sec.campos || [])) {
      const tipo = c.tipo || 'text'
      if (tipo === 'nota' || tipo === 'info') continue
      const base = fieldKey(sec.key, c.key)
      const v = tipo === 'control_point' ? data[base + '.estado'] : data[base]
      const lleno = v != null && v !== '' && !(Array.isArray(v) && v.length === 0)
      total++; if (lleno) hechas++
      if (tipo === 'control_point') {
        /* 🔴 RESPONDIDO NO ES CONFORME (14-sep-2026). Antes majorOk/minorOk se incrementaban con
           `lleno`, que solo dice que el campo tiene valor. Como 'no_cumple' ES un valor, un
           formulario contestado entero con "No cumple" daba 100% de obligaciones mayores y salía
           "✓ Listo para certificar". Delante de un auditor eso es peor que no tener indicador:
           le promete al productor que está listo justo cuando lo que tiene son incumplimientos
           declarados por él mismo.

           No se exige cero incumplimientos: la norma admite hasta 5% de obligaciones MENORES
           fallidas. Contando conformidad, un "No cumple" mayor tumba el umbral solo y unos pocos
           menores siguen tolerados, que es exactamente lo que dice la norma.

           'na' (No aplica) cuenta como conforme: es una respuesta legítima de la norma para un
           punto fuera de alcance, no una falla. */
        const conforme = v === 'cumple' || v === 'na'
        if (lleno && !conforme) noConformes++
        const niv = (c.nivel || '').toString().toLowerCase()
        if (/major|mayor|obligaci.n mayor/.test(niv)) { major++; if (conforme) majorOk++ }
        else if (/minor|menor|obligaci.n menor/.test(niv)) { minor++; if (conforme) minorOk++ }
      }
    }
  }
  const pct = total ? Math.round((100 * hechas) / total) : 0
  const majorPct = major ? Math.round((100 * majorOk) / major) : 100
  const minorPct = minor ? Math.round((100 * minorOk) / minor) : 100
  // umbral vendible/certificable: 100% Major + >=95% Minor. Un formulario vacío NUNCA es vendible
  // (hechas>0), y si no tiene puntos de control se exige completitud total (pct>=100) para no dar por
  // "listo" un formulario en blanco (los porcentajes Major/Minor caen a 100 por defecto sin controles).
  const tieneControles = major + minor > 0
  const vendible = hechas > 0 && (tieneControles ? majorPct >= 100 && minorPct >= 95 : pct >= 100)
  return { total, hechas, pct, major, majorOk, majorPct, minor, minorOk, minorPct, vendible, noConformes }
}

// --- evaluación de show_if (contrato _CONTRATO.md): { campo, op, valor } con op
// eq/neq/in/not_in/gt/lt/truthy, + and/or anidados, + legacy { campo, igual_a }. ---
function visible(showIf, data) {
  if (!showIf) return true
  if (typeof showIf === 'function') { try { return !!showIf(data) } catch { return true } }
  if (Array.isArray(showIf.and)) return showIf.and.every(s => visible(s, data))
  if (Array.isArray(showIf.or)) return showIf.or.some(s => visible(s, data))
  if (showIf.campo) {
    const v = data[showIf.campo]
    if ('igual_a' in showIf) return v === showIf.igual_a
    if ('distinto_de' in showIf) return v !== showIf.distinto_de
    if ('op' in showIf) {
      const t = showIf.valor
      switch (showIf.op) {
        case 'eq': return v === t
        case 'neq': return v !== t
        case 'in': return Array.isArray(t) && t.includes(v)
        case 'not_in': return Array.isArray(t) && !t.includes(v)
        case 'gt': return parseFloat(v) > parseFloat(t)
        case 'lt': return parseFloat(v) < parseFloat(t)
        case 'truthy': return !!v
        default: return true
      }
    }
    return !!v
  }
  return true
}

// Campo de polígono. Delega al host vía onConnectPolygon(field) → el shell abre el mapa del VISOR
// (MapView + editor de geometría, vía el bridge SSO de #07/#11) y devuelve el geoshape. El polígono se
// REUSA del visor (no se recaptura, no hay otro mapa embebido ni cache de tiles propio). El host puede
// devolver un GeoJSON/geoshape directo o { geoshape, origen }. Se guarda el geoshape + poligono_origen.
function CampoPoligono({ campo, dataField, valor, valorOrigen, onConnectPolygon, readonly = false }) {
  const [geo, setGeo] = useState(valor ? (typeof valor === 'string' ? valor : JSON.stringify(valor)) : '')
  const [origen, setOrigen] = useState(valorOrigen || '')
  const [busy, setBusy] = useState(false)
  async function conectar() {
    if (!onConnectPolygon) return
    setBusy(true)
    try {
      const res = await onConnectPolygon(dataField)
      if (res) {
        const gj = res.geoshape ?? res.geojson ?? res.geom ?? res
        setGeo(typeof gj === 'string' ? gj : JSON.stringify(gj))
        setOrigen(res.origen || 'visor_existente')
      }
    } finally { setBusy(false) }
  }
  const ejemplo = esPoligonoEjemplo(geo)
  const sobra = ejemplo && !onConnectPolygon   // quedó guardado antes de la v46 en una cuenta real
  return (
    <div className="vg-field vg-poly">
      <label>{campo.label}{campo.required ? ' *' : ''}</label>
      {onConnectPolygon ? (
        <button type="button" onClick={conectar} disabled={busy}>
          <Icono n="map" />{busy ? 'Abriendo el mapa…' : (geo ? 'Polígono listo · cambiar' : 'Conectar polígono del visor')}
        </button>
      ) : sobra && !readonly ? (
        <button type="button" onClick={() => { setGeo(''); setOrigen('') }}>
          <Icono n="delete" />Quitar el polígono de ejemplo
        </button>
      ) : null}
      <input type="hidden" data-field={dataField} id={dataField} value={geo} readOnly />
      <input type="hidden" data-field={`${dataField}__origen`} value={origen} readOnly />
      {sobra
        ? <small role="alert"><Icono n="warning" /> Este polígono es de ejemplo, no es el de tu finca.{readonly ? '' : ' Quítalo y guarda de nuevo el formulario.'}</small>
        : ejemplo
          ? <small className="vg-poly-ok"><Icono n="check_circle" /> Polígono de ejemplo conectado.</small>
          : geo
            ? <small className="vg-poly-ok"><Icono n="check_circle" /> Polígono {origen === 'capturado_aqui' ? 'dibujado en campo' : 'conectado del visor'}.</small>
            : onConnectPolygon
              ? <small>Si la finca ya está digitalizada en el visor, se reutiliza el polígono (no se recaptura).</small>
              : <small>Todavía no se puede traer el polígono del visor desde aquí. Completa lo demás: el formulario se guarda sin él.</small>}
    </div>
  )
}

// Adjuntar evidencia OFFLINE-FIRST. Registra cada blob vía addFoto(clave, file); el blob se persiste
// en IDB al guardar. En el campo va un input hidden con los nombres para que readFormFromContainer
// registre que hay evidencia.
//
// 🔴 DOS MODOS, Y LA DIFERENCIA NO ES COSMÉTICA (14-sep-2026). Antes había uno solo:
//    accept="image/*" con capture="environment". En Android ese `capture` NO abre el explorador de
//    archivos: abre la cámara. Y este mismo componente atiende la evidencia de los 818 puntos de
//    control con requiere_evidencia, muchos de los cuales piden textualmente «Documento / registro
//    (verificar vigencia y periodo)». O sea que para adjuntar un procedimiento en PDF la app
//    ofrecía sacarle una foto.
//
//    modo 'documento' -> acepta PDF e imágenes y NO lleva capture, así el teléfono abre el
//                        explorador y deja elegir un archivo que ya existe.
//    modo 'foto'      -> se mantiene con capture: es para evidencia que se toma en el momento.
//
// 🔴 Y VARIOS ARCHIVOS, SIN PISARSE. Antes era e.target.files[0] y un solo nombre en el state: el
//    segundo archivo reemplazaba al primero en silencio. Un procedimiento suele venir en varias
//    partes (el documento, su anexo, la lista de firmas). La clave del PRIMER archivo se mantiene
//    igual que antes para no cambiar el contrato ya existente; los siguientes llevan sufijo.
const ACEPTA_DOCUMENTO = 'application/pdf,image/*'

// Evidencia YA GUARDADA en una versión anterior (5-oct-2026). Se muestra al retomar el formulario y
// pasa a la versión nueva como referencia. No lleva botón de quitar: retirar lo ya guardado es otra
// cosa y lleva motivo (ver el plan, Fase 2).
/* 🔴 Evidencia guardada en OTRO equipo (6-oct-2026): su archivo no está aquí, está en el servidor. No se
   descarga ni se copia: se pide una URL firmada (getUrl) para verla. */
function PreviaItem({ f, getBlob, getUrl }) {
  const [url, setUrl] = useState(null)
  const [remota, setRemota] = useState(null)
  const esImagen = (f.mime || '').indexOf('image/') === 0
  useEffect(() => {
    let on = true, u = null
    ;(async () => {
      const b = getBlob ? await getBlob(f.photo_id).catch(() => null) : null
      if (!on) return
      if (b) { if (esImagen) { u = URL.createObjectURL(b); setUrl(u) } return }
      if (getUrl) {
        const r = await getUrl(f.photo_id).catch(() => null)
        if (on && r && r.url) { if (r.local) u = r.url; setRemota(r.url) }
      }
    })()
    return () => { on = false; if (u) URL.revokeObjectURL(u) }
  }, [f.photo_id, esImagen, getBlob, getUrl])
  const vista = url || (remota && esImagen ? remota : null)
  return (
    <div className="vg-foto-item guardado">
      {vista ? <img className="vg-foto-prev" src={vista} alt="" /> : <Icono n={(f.mime || '').indexOf('pdf') >= 0 ? 'picture_as_pdf' : 'draft'} className="vg-foto-doc" />}
      <span className="vg-foto-name">{f.name || 'archivo'}</span>
      {remota ? <a className="vg-foto-ver" href={remota} target="_blank" rel="noopener noreferrer">Ver</a> : null}
      <span className="vg-foto-ok"><Icono n="cloud_done" />{remota ? 'en el servidor' : 'guardado'}</span>
    </div>
  )
}

// siguiente clave libre del campo: la 1.ª es la clave sola; las demás llevan #2, #3… (contrato existente)
function claveLibre(fk, usadas) {
  for (let n = 1; ; n++) { const c = n === 1 ? fk : fk + '#' + n; if (!usadas.has(c)) return c }
}

function FotoEvidencia({ fieldKey: fk, label, addFoto, delFoto, compacto, modo = 'foto', previas = [], getBlob, getUrl, guardadoN = 0 }) {
  const inputRef = useRef(null)
  const [archivos, setArchivos] = useState([])
  const [revisando, setRevisando] = useState(false)
  const [rechazados, setRechazados] = useState([])
  const esDoc = modo === 'documento'
  // tras guardar, lo recién adjuntado ya es parte de `previas` (lo trae el formulario): se limpia aquí
  useEffect(() => { if (guardadoN) setArchivos([]) }, [guardadoN])

  /* 🔴 13-oct-2026 (ASVS L1): el tipo se comprueba por los primeros bytes del archivo, no por `file.type` (que
     sale de la extensión del nombre). Lo que no es PDF, JPEG, PNG, WEBP ni HEIC no se adjunta y se dice por qué.
     Mientras se revisa, el botón queda desactivado: así dos elecciones seguidas no se pisan las claves. */
  async function onPick(e) {
    const elegidos = Array.from(e.target.files || [])
    e.target.value = ''            // permite volver a elegir el MISMO archivo si se quitó por error
    if (!elegidos.length) return
    setRevisando(true)
    const tipos = await Promise.all(elegidos.map(f => tipoReal(f)))
    setRevisando(false)
    setRechazados(elegidos.filter((_, i) => !tipos[i]).map(f => f.name || 'archivo'))
    const usadas = new Set([...previas.map(p => p.field), ...archivos.map(a => a.clave)])
    const agregados = elegidos.flatMap((file, i) => {
      const t = tipos[i]
      if (!t) return []
      const clave = claveLibre(fk, usadas)
      usadas.add(clave)
      if (addFoto) addFoto(clave, file, t.mime)
      if (t.mime.indexOf('image/') === 0) {
        try {
          const r = new FileReader()
          r.onload = () => setArchivos(a => a.map(x => (x.clave === clave ? { ...x, preview: r.result } : x)))
          r.readAsDataURL(file)
        } catch {}
      }
      return [{ clave, nombre: file.name, mime: t.mime, preview: null }]
    })
    if (agregados.length) setArchivos(archivos.concat(agregados))
  }

  function quitar(clave) {
    if (delFoto) delFoto(clave)
    setArchivos(a => a.filter(x => x.clave !== clave))
  }

  const hay = archivos.length + previas.length
  const etiqueta = hay
    ? (esDoc ? 'Adjuntar otro archivo' : 'Agregar otra foto')
    : esDoc
      ? (compacto ? 'Adjuntar documento o foto' : (label ? 'Adjuntar: ' + label : 'Adjuntar documento o foto'))
      : (compacto ? 'Tomar / cargar evidencia' : (label ? 'Tomar / cargar: ' + label : 'Tomar foto o cargar archivo'))

  return (
    <div className="vg-foto-box">
      <input ref={inputRef} type="file" multiple
        accept={esDoc ? ACEPTA_DOCUMENTO : 'image/*'}
        capture={esDoc ? undefined : 'environment'}
        style={{ display: 'none' }} onChange={onPick} />
      <input type="hidden" data-field={fk} value={[...previas.map(p => p.name || 'archivo'), ...archivos.map(a => a.nombre)].join(' · ')} readOnly />
      <button type="button" className="vg-foto" disabled={revisando} onClick={() => inputRef.current && inputRef.current.click()}>
        <Icono n={esDoc ? 'attach_file' : 'photo_camera'} />{revisando ? 'Revisando el archivo…' : etiqueta}
      </button>
      {esDoc && !hay ? <small className="vg-foto-ayuda">PDF o imagen, hasta 15 MB cada uno</small> : null}
      {rechazados.length ? (
        <div className="vg-error" role="alert">
          {rechazados.length === 1 ? `«${rechazados[0]}» no se adjuntó` : `${rechazados.length} archivos no se adjuntaron (${rechazados.join(', ')})`}:
          {' '}solo se aceptan {TIPOS_ADMITIDOS}. Se revisa el contenido del archivo, no solo su nombre.
        </div>
      ) : null}
      {previas.map(f => <PreviaItem key={f.photo_id} f={f} getBlob={getBlob} getUrl={getUrl} />)}
      {archivos.map(a => (
        <div key={a.clave} className="vg-foto-item">
          {a.preview ? <img className="vg-foto-prev" src={a.preview} alt="" /> : null}
          <span className="vg-foto-name">{a.nombre}</span>
          <button type="button" className="vg-foto-quitar" onClick={() => quitar(a.clave)}
            title="Quitar este archivo" aria-label={'Quitar ' + a.nombre}><Icono n="close" /></button>
        </div>
      ))}
    </div>
  )
}

function Campo({ seccionKey, campo, valor, valores = {}, addFoto, delFoto, onConnectPolygon, readonly = false, ev = {} }) {
  const dataField = fieldKey(seccionKey, campo.key)
  const tipo = campo.tipo || 'text'
  const common = { 'data-field': dataField, id: dataField, defaultValue: valor ?? '' }

  /* 🔴 NOTA / INFO — texto que se LEE, no que se llena (24-ago-2026).
     Sin esta rama, un campo `nota` caía al <input> genérico del final: una caja de texto vacía
     donde debe haber un aviso. Peor que no mostrarlo, porque parece que hay que escribir algo.
     El primer uso son los dos avisos de destino del dato (decisión de Henrry sobre propiedad):
     el brigadista se los LEE al productor antes de pedirle la firma. `progresoDe` los salta a
     propósito — una nota no se llena, así que no puede contar en el porcentaje de avance. */
  if (tipo === 'nota' || tipo === 'info') {
    return (
      <div className="vg-field vg-nota" data-field={dataField} role="note">
        {campo.label ? <strong>{campo.label}</strong> : null}
        <p style={{ margin: '6px 0 0', lineHeight: 1.5 }}>{campo.texto || campo.help || ''}</p>
      </div>
    )
  }

  if (tipo === 'control_point') {
    return (
      <div className="vg-cp">
        <div className="vg-cp-criterio"><strong>{campo.code || campo.key}</strong> · {campo.label}
          {campo.nivel ? <span className="vg-cp-nivel"> [{campo.nivel}]</span> : null}</div>
        {campo.criterio ? (
          <details className="vg-cp-oficial"><summary>Ver texto oficial de la norma (referencia)</summary>
            <div className="vg-cp-texto">{campo.criterio}</div></details>
        ) : null}
        {Array.isArray(campo.verifica) && campo.verifica.length ? (
          <details className="vg-cp-verifica"><summary>Qué revisa el auditor · {campo.verifica.length}</summary>
            <ul className="vg-cp-checklist">{campo.verifica.map((v, i) => <li key={i}>{v}</li>)}</ul>
            {Array.isArray(campo.evidencia_requerida) && campo.evidencia_requerida.length ? (
              <div className="vg-cp-evid"><strong>Evidencia:</strong> {campo.evidencia_requerida.join(' · ')}</div>
            ) : null}
          </details>
        ) : null}
        <select data-field={`${dataField}.estado`} id={`${dataField}.estado`}
          defaultValue={valores[dataField + '.estado'] || (valor && valor.estado) || ''}
          aria-label={'Respuesta ' + (campo.code || campo.key)}>
          <option value="">— sin responder —</option>
          <option value="cumple">Cumple</option>
          <option value="no_cumple">No cumple</option>
          <option value="na">No aplica</option>
        </select>
        {campo.requiere_evidencia ? (
          /* modo documento: lo que un punto de control pide casi siempre es un papel, no una foto */
          <FotoEvidencia fieldKey={`${dataField}__evidencia`} addFoto={addFoto} delFoto={delFoto}
            compacto modo="documento" previas={ev.previasDe ? ev.previasDe(`${dataField}__evidencia`) : []}
            getBlob={ev.getBlob} getUrl={ev.getUrl} guardadoN={ev.guardadoN} />
        ) : null}
      </div>
    )
  }

  if (tipo === 'gps_polygon') {
    return <CampoPoligono campo={campo} dataField={dataField} valor={valor} valorOrigen={valores[dataField + '__origen']} onConnectPolygon={onConnectPolygon} readonly={readonly} />
  }

  /* 🔴 DOCUMENT — 55 campos en 24 formularios (14-sep-2026). Sin esta rama caían al <input> de
     texto del final: una caja de texto vacía donde debe ir un adjunto. Entre ellos los que sostienen
     el lado del auditor — eudr_auditoria_third_party.no_conformidades.evidencia, reporte_auditoria,
     fsc_no_conformidades.evidencia_accion — y todo procedimiento que un productor quiera subir.
     Es por donde arranca la Fase 0: el bucket y el transporte ya aceptaban PDF, faltaba el control. */
  if (tipo === 'document') {
    return (
      <div className="vg-field">
        <label>{campo.label}{campo.required ? ' *' : ''}</label>
        <FotoEvidencia fieldKey={dataField} label={campo.label} addFoto={addFoto} delFoto={delFoto}
          modo="documento" previas={ev.previasDe ? ev.previasDe(dataField) : []} getBlob={ev.getBlob} getUrl={ev.getUrl} guardadoN={ev.guardadoN} />
        {campo.help ? <small>{campo.help}</small> : null}
      </div>
    )
  }

  /* foto_evidencia — 32 campos (PEFC, RSPO, ISCC, carbono). Es un alias de photo en el bundle;
     sin la rama se pintaba como caja de texto y no había forma de adjuntar nada. */
  if (tipo === 'photo' || tipo === 'foto_evidencia') {
    return (
      <div className="vg-field">
        <label>{campo.label}{campo.required ? ' *' : ''}</label>
        <FotoEvidencia fieldKey={dataField} label={campo.label} addFoto={addFoto} delFoto={delFoto}
          previas={ev.previasDe ? ev.previasDe(dataField) : []} getBlob={ev.getBlob} getUrl={ev.getUrl} guardadoN={ev.guardadoN} />
        {campo.help ? <small>{campo.help}</small> : null}
      </div>
    )
  }

  if (tipo === 'signature') {
    return (
      <div className="vg-field">
        <label htmlFor={dataField}>{campo.label}</label>
        <input data-field={dataField} id={dataField} placeholder="Firma (nombre o canvas en el host)" defaultValue={valor ?? ''} />
      </div>
    )
  }

  if (tipo === 'textarea') {
    return (
      <div className="vg-field">
        <label htmlFor={dataField}>{campo.label}{campo.required ? ' *' : ''}</label>
        <textarea {...common} rows={3} />
        {campo.help ? <small>{campo.help}</small> : null}
      </div>
    )
  }

  /* picklist_catalogo — 9 campos. Traía sus `opciones` y caía al input de texto, que las perdía:
     el usuario tenía que adivinar y escribir a mano un valor de catálogo. Se pinta como select. */
  if (tipo === 'select' || tipo === 'picklist_catalogo') {
    return (
      <div className="vg-field">
        <label htmlFor={dataField}>{campo.label}{campo.required ? ' *' : ''}</label>
        <select data-field={dataField} id={dataField} defaultValue={valor ?? ''}>
          <option value="">— seleccionar —</option>
          {(campo.opciones || []).map((o, i) => { const op = typeof o === 'string' ? { valor: o, label: o } : o; return <option key={`${op.valor}_${i}`} value={op.valor}>{op.label ?? op.valor}</option> })}
        </select>
        {campo.help ? <small>{campo.help}</small> : null}
      </div>
    )
  }

  if (tipo === 'multiselect') {
    return (
      <fieldset className="vg-field vg-multi" data-field={dataField} data-multiselect="1">
        <legend>{campo.label}{campo.required ? ' *' : ''}</legend>
        {(campo.opciones || []).map(o => (
          <label key={o.valor} className="vg-check">
            <input type="checkbox" data-opt={o.valor} defaultChecked={Array.isArray(valor) && valor.includes(o.valor)} />
            {o.label}
          </label>
        ))}
        {campo.help ? <small>{campo.help}</small> : null}
      </fieldset>
    )
  }

  if (tipo === 'boolean') {
    return (
      <div className="vg-field vg-bool">
        <label className="vg-check">
          <input type="checkbox" data-field={dataField} id={dataField} data-bool="1" defaultChecked={!!valor} />
          {campo.label}
        </label>
        {campo.help ? <small className="vg-oficial">{campo.help}</small> : null}
      </div>
    )
  }

  // text / decimal / date / number / email / tel
  return (
    <div className="vg-field">
      <label htmlFor={dataField}>{campo.label}{campo.required ? ' *' : ''}</label>
      <input type={tipo === 'decimal' || tipo === 'number' ? 'number' : (TIPOS_TEXTO.has(tipo) ? tipo : 'text')}
        step={tipo === 'decimal' ? 'any' : undefined} {...common} />
      {campo.unidad ? <span className="vg-unidad">{campo.unidad}</span> : null}
      {campo.help ? <small>{campo.help}</small> : null}
    </div>
  )
}

/**
 * Lee TODO el formulario desde el DOM (R2 offline-safe) en un objeto data plano por seccion.campo.
 * Maneja checkbox (boolean), multiselect (array de data-opt marcados) y el resto por value.
 */
export function readFormFromContainer(containerEl, { blur = true } = {}) {
  /* 🔴 blur:false para el recálculo EN VIVO (5-oct-2026). El recálculo corre en cada tecla (onInput) y
     el blur de abajo le quitaba el foco al campo que se estaba escribiendo: de «1801» quedaba «1» y en
     el teléfono el teclado se cerraba tras cada letra. Lo destapó la grabación del video de ayuda.
     El blur sigue al GUARDAR, que es donde importa el race del IME (R2). */
  const data = {}
  if (!containerEl) return data
  // multiselects
  containerEl.querySelectorAll('[data-multiselect="1"]').forEach(fs => {
    const field = fs.getAttribute('data-field')
    const vals = []
    fs.querySelectorAll('input[type=checkbox][data-opt]').forEach(cb => { if (cb.checked) vals.push(cb.getAttribute('data-opt')) })
    data[field] = vals
  })
  // resto de inputs con data-field
  containerEl.querySelectorAll('[data-field]:not([data-multiselect])').forEach(el => {
    const field = el.getAttribute('data-field')
    if (data[field] !== undefined) return
    if (blur) { try { el.blur && el.blur() } catch {} }
    if (el.getAttribute('data-bool') === '1' || el.type === 'checkbox') data[field] = !!el.checked
    else data[field] = el.value != null ? el.value : (el.textContent || '')
  })
  return data
}

/**
 * <CertForm schema engine value onSaved onConnectPolygon onPhoto readonly />
 * - schema: un form-schema de @vgsdk/cert-schemas.
 * - engine: instancia de createCertOfflineEngine (offline-first). Si falta, usa onSave(data).
 * - value: valores iniciales. Si el engine sabe retomar (getLatestState), manda lo guardado.
 * - onSaved(result): callback tras guardar (result trae local_id, sync_status, antifraude...).
 *
 * 🔴 RETOMAR LO GUARDADO (5-oct-2026). Antes el formulario se abría SIEMPRE vacío y cada guardado
 * nacía de cero: quien cargaba por partes durante días veía desaparecer lo del día anterior, aunque
 * seguía en la bóveda del dispositivo. Ahora, al abrir, se arma el estado vigente con todas las
 * versiones guardadas de ese formulario en ese contexto (engine.getLatestState) y se muestra, con sus
 * evidencias. Guardar sigue creando una VERSIÓN NUEVA de la cadena de integridad (la anterior no se
 * toca), pero ya completa y enlazada a la anterior (`version_de`).
 */
export default function CertForm(props) {
  const { schema, engine, value, productor_id, finca_id } = props
  const puedeRetomar = !!(engine && typeof engine.getLatestState === 'function')
  const [base, setBase] = useState(puedeRetomar ? undefined : null)   // undefined = cargando
  useEffect(() => {
    if (!puedeRetomar || !schema) return
    let on = true
    setBase(undefined)
    engine.getLatestState(schema.form_key, { productor_id: productor_id || null, finca_id: finca_id || null })
      .then(b => { if (on) setBase(b || null) })
      .catch(() => { if (on) setBase(null) })   // si la bóveda no responde, se abre vacío (nunca bloquea)
    return () => { on = false }
  }, [puedeRetomar, engine, schema, productor_id, finca_id])

  if (!schema) return null
  if (base === undefined) return <div className="vg-certform vg-cargando"><Icono n="hourglass_top" /> Abriendo lo guardado…</div>
  return <CertFormCuerpo key={schema.form_key + '|' + (base?.local_id || 'nuevo')} {...props}
    value={base ? { ...(value || {}), ...base.data } : (value || {})} base={base} />
}

// igualdad «de lo que se ve»: vacío, null, false y [] cuentan igual
const norma = v => (v === undefined || v === null || v === false ? '' : Array.isArray(v) ? v.join('|') : String(v))

const FECHA_HORA = ts => { try { return new Date(ts).toLocaleString('es', { dateStyle: 'long', timeStyle: 'short' }) } catch { return '' } }

function CertFormCuerpo({ schema, engine, value = {}, base = null, onSave, onSaved, onConnectPolygon, onPhoto, productor_id, finca_id, readonly = false }) {
  const containerRef = useRef(null)
  const fotosRef = useRef({})
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState(null)
  // versión de la que parte el próximo guardado, y lo último que quedó guardado (para no duplicar)
  const versionDeRef = useRef(base ? base.local_id : null)
  const guardadoRef = useRef(base ? base.data : null)
  const [previas, setPrevias] = useState(() => (base ? base.fotos : []))
  const [guardadoN, setGuardadoN] = useState(0)
  const getBlob = useMemo(() => (engine && engine.getPhotoBlob ? (id) => engine.getPhotoBlob(id) : null), [engine])
  const getUrl = useMemo(() => (engine && engine.getPhotoUrl ? (id) => engine.getPhotoUrl(id) : null), [engine])
  const ev = useMemo(() => ({
    previasDe: (fk) => previas.filter(f => String(f.field || '').split('#')[0] === fk),
    getBlob, getUrl, guardadoN
  }), [previas, getBlob, getUrl, guardadoN])

  // registra el blob de una foto/evidencia por campo (offline-first; se persiste en IDB al guardar)
  // `mime` es el tipo REAL detectado por los primeros bytes (13-oct-2026); file.type solo como respaldo
  const addFoto = useCallback((field, file, mime) => {
    fotosRef.current[field] = { field, blob: file, mime: mime || file.type || 'application/octet-stream', name: file.name }
  }, [])
  // quitar una evidencia adjuntada por error, ANTES de guardar. No borra nada del servidor: retirar
  // lo ya guardado es otra cosa y lleva motivo (ver el plan, Fase 2).
  const delFoto = useCallback((field) => { delete fotosRef.current[field] }, [])

  // acordeón de secciones (virtualización): solo la sección abierta se PINTA; TODO queda montado
  // (display:none) para que el guardado siga leyendo del DOM (R1/R2 offline-safe). 1ª sección abierta.
  const primeraSec = schema?.secciones?.[0]?.key
  const [abiertas, setAbiertas] = useState(() => new Set(primeraSec ? [primeraSec] : []))
  // montadas = secciones a renderizar (las demás NO se montan = DOM mínimo = perf). Se MONTAN al abrir y
  // se quedan montadas (display:none al cerrar) para no perder lo editado en el guardado-desde-DOM.
  // De entrada: la 1ª sección + TODA sección que ya tenga datos (así un form guardado no se trunca al re-guardar).
  const [montadas, setMontadas] = useState(() => {
    const s = new Set(primeraSec ? [primeraSec] : [])
    for (const sec of (schema?.secciones || [])) {
      if ((sec.campos || []).some(c => lleno(respuestaDe(value, sec, c)))) s.add(sec.key)
    }
    return s
  })
  const toggleSeccion = useCallback((k) => {
    setAbiertas(prev => { const n = new Set(prev); if (n.has(k)) n.delete(k); else n.add(k); return n })
    setMontadas(prev => prev.has(k) ? prev : new Set(prev).add(k))
  }, [])

  // progreso de completitud en vivo (gamificación). Parte de lo guardado: las secciones sin montar
  // no están en el DOM pero sus respuestas siguen contando.
  const [prog, setProg] = useState(() => progresoDe(schema, value))
  // liveData = valores actuales (value inicial + lectura del DOM en cada cambio) para evaluar show_if
  // de forma reactiva sin controlar los inputs (mantiene la seguridad-IME). Merge para no perder
  // valores de secciones colapsadas/no-montadas (controlan condicionales cross-sección).
  const [liveData, setLiveData] = useState(value)
  const recalc = useCallback(() => {
    if (!containerRef.current) return
    try {
      const d = readFormFromContainer(containerRef.current, { blur: false })
      setLiveData(prev => ({ ...prev, ...d }))
    } catch {}
  }, [])
  useEffect(() => { setProg(progresoDe(schema, liveData)) }, [schema, liveData])
  useEffect(() => { recalc() }, [recalc])

  const handleSave = useCallback(async () => {
    if (!containerRef.current) return
    setSaving(true)
    try {
      const data = readFormFromContainer(containerRef.current)
      const nuevas = Object.values(fotosRef.current)
      /* 🔴 Guardar sin haber cambiado nada creaba otra versión idéntica en la bóveda (y otra fila sellada
         en el servidor al sincronizar). Si lo que se ve es lo mismo que quedó guardado, no se escribe. */
      const prev = guardadoRef.current
      if (prev && versionDeRef.current && !nuevas.length && Object.keys(data).every(k => norma(data[k]) === norma(prev[k]))) {
        setStatus({ sin_cambios: true })
        return
      }
      const fotos = nuevas.map(f => ({ field: f.field, blob: f.blob, mime: f.mime, name: f.name }))
      let result
      if (engine && typeof engine.saveResponse === 'function') {
        result = await engine.saveResponse({
          form_key: schema.form_key, certificacion: schema.certificacion,
          data, fotos, productor_id, finca_id,
          version_de: versionDeRef.current || undefined,
          fotos_previas: previas.map(f => ({ field: f.field, photo_id: f.photo_id }))
        })
      } else if (onSave) {
        result = await onSave(data, fotos)
      }
      if (result && result.local_id) {
        // lo recién guardado pasa a ser «lo guardado»: la próxima versión parte de aquí
        versionDeRef.current = result.local_id
        guardadoRef.current = { ...(prev || {}), ...data }
        const recien = (result.fotos || []).filter(f => !previas.some(p => p.photo_id === f.photo_id)).map(f => {
          const n = fotosRef.current[f.field] || {}
          return { field: f.field, photo_id: f.photo_id, name: n.name || null, mime: n.mime || null }
        })
        setPrevias(p => [...p, ...recien])
        fotosRef.current = {}
        setGuardadoN(n => n + 1)
      }
      setStatus(result || { ok: true })
      if (onSaved) onSaved(result, data)
    } catch (e) {
      setStatus({ error: e.message })
    } finally { setSaving(false) }
  }, [engine, schema, onSave, onSaved, productor_id, finca_id, previas])

  if (!schema) return null

  return (
    <form ref={containerRef} className="vg-certform" onInput={recalc} onChange={recalc} onSubmit={e => { e.preventDefault(); handleSave() }}>
      <header className="vg-certform-head">
        <h2>{schema.titulo}</h2>
        {schema.descripcion ? <p>{schema.descripcion}</p> : null}
        <span className="vg-cert-tag">{schema.certificacion}</span>
        {base ? (
          <div className="vg-retomado" role="status">
            <Icono n="history" />
            <span>Retomando lo guardado el {FECHA_HORA(base.updated_at)}
              {base.versiones > 1 ? ` (${base.versiones} guardados)` : ''}
              {base.remotas ? `, ${base.remotas === base.versiones ? 'traído' : 'con ' + base.remotas + ' traído' + (base.remotas > 1 ? 's' : '')} del servidor` : ''}.
              Lo que agregues se guarda como una versión nueva; las anteriores quedan intactas.</span>
          </div>
        ) : null}
        <div className="vg-progreso">
          <div className="vg-prog-bar"><span className={prog.vendible ? 'ok' : ''} style={{ width: prog.pct + '%' }} /></div>
          <div className="vg-prog-info">
            <strong>{prog.pct}% completo</strong> · {prog.hechas}/{prog.total} preguntas
            {prog.major ? <span> · obligaciones mayores conformes {prog.majorPct}%</span> : null}
            {prog.noConformes ? <span className="vg-prog-nc"> · {prog.noConformes} en No cumple</span> : null}
            {prog.vendible
              ? <span className="vg-prog-badge ok"><Icono n="check_circle" />Listo para la auditoría</span>
              : <span className="vg-prog-badge">
                  {prog.noConformes ? 'Hay puntos en No cumple: resuélvelos antes de la auditoría'
                    : 'Complétalo para preparar la auditoría y poder compartir'}
                </span>}
          </div>
        </div>
      </header>

      {(schema.secciones || []).map(sec => {
        if (!visible(sec.show_if, liveData)) return null
        const abierta = abiertas.has(sec.key)
        const cont = contarSeccion(sec, liveData)
        const completa = cont.total > 0 && cont.hechas === cont.total
        return (
          <section key={sec.key} className={'vg-seccion' + (abierta ? ' abierta' : '')}>
            <h3 className="vg-seccion-head" role="button" tabIndex={0} aria-expanded={abierta}
              onClick={() => toggleSeccion(sec.key)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleSeccion(sec.key) } }}>
              <Icono n={abierta ? 'expand_more' : 'chevron_right'} className="vg-seccion-caret" />
              <span className="vg-seccion-titulo">{sec.titulo}</span>
              <span className={'vg-seccion-cont' + (completa ? ' ok' : '')}>{cont.hechas}/{cont.total}</span>
            </h3>
            <div className="vg-seccion-body" style={{ display: abierta ? '' : 'none' }}>
              {montadas.has(sec.key) ? (
                <>
                  {sec.descripcion ? <p className="vg-seccion-desc">{sec.descripcion}</p> : null}
                  {(sec.campos || []).map(campo => (
                    visible(campo.show_if, liveData) ? (
                      <Campo key={campo.key} seccionKey={sec.key} campo={campo}
                        valor={value[fieldKey(sec.key, campo.key)]} valores={value}
                        addFoto={addFoto} delFoto={delFoto} onConnectPolygon={onConnectPolygon} readonly={readonly} ev={ev} />
                    ) : null
                  ))}
                </>
              ) : null}
            </div>
          </section>
        )
      })}

      {!readonly ? (
        <footer className="vg-certform-foot">
          <button type="submit" disabled={saving}>{saving ? 'Guardando…' : 'Guardar (offline)'}</button>
          {status && status.sin_cambios ? <span className="vg-sync">Sin cambios desde el último guardado.</span> : null}
          {status && status.sync_status ? (
            <span className="vg-sync"><Icono n="check_circle" className="ok" />Guardado en este dispositivo
              {status.sync_status === 'synced' ? ' y respaldado' : '; se respalda al sincronizar'}.</span>
          ) : null}
          {status && status.antifraude && status.antifraude.flags && status.antifraude.flags.length ? (
            <span className="vg-flags"><Icono n="warning" />{status.antifraude.flags.length} alerta(s) · riesgo {status.antifraude.nivel_riesgo}</span>
          ) : null}
          {status && status.error ? <span className="vg-error">Error: {status.error}</span> : null}
        </footer>
      ) : null}
    </form>
  )
}
