// Cortes anuales — la foto fechada y sellada de cada finca, por año (EUDR, art. 9(1) y 12(3): conservar cinco años).
// La regla vive en la base, no aquí: cert_corte_anual solo corta años cerrados, solo la toma quien puede escribir en la
// empresa, nunca rehace un corte ya hecho, y el disparador trg_cert_corte_inmutable impide cambiarlo o borrarlo antes de
// «conservar hasta» (migración 20261202140000). Esta pantalla solo lo muestra, lo pide y lo descarga para el auditor.
import React, { useEffect, useMemo, useState } from 'react'
import { supabase } from './supabase.js'
import { Icono } from './eudr-react/CertForm.jsx'

const ZONA = 'America/Guayaquil'
// El año cerrado más reciente se calcula con la hora de Ecuador: el 1 de enero en Quito ya se puede cortar el año anterior.
const ANIO_HOY = Number(new Intl.DateTimeFormat('en', { timeZone: ZONA, year: 'numeric' }).format(new Date()))
const ULTIMO_CERRADO = ANIO_HOY - 1
const PRIMER_ANIO = 2020 // fecha de corte del reglamento EUDR: 31-dic-2020
const ANIOS = Array.from({ length: ULTIMO_CERRADO - PRIMER_ANIO + 1 }, (_, i) => ULTIMO_CERRADO - i)

// Una fecha sin hora («2031-01-01», como conservar_hasta) se lee tal cual: new Date() la tomaría como medianoche UTC y en
// Ecuador retrocedería un día. Un instante (fecha_corte) sí se pasa a la hora de Ecuador.
const FECHA = d => {
  try {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ''))
    const x = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 12)) : new Date(d)
    return x.toLocaleDateString('es-EC', { day: 'numeric', month: 'long', year: 'numeric', timeZone: m ? 'UTC' : ZONA })
  } catch { return String(d || '') }
}

function descargar(nombre, datos, tipo) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(datos, null, 2)], { type: tipo }))
  const a = document.createElement('a')
  a.href = url; a.download = nombre
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

// Los errores de la base, en lenguaje llano.
function explicar(e) {
  if (!e) return null
  if (e.code === '42501') return 'Tu cuenta no puede tomar cortes de esta empresa: hace falta un rol que pueda guardar capturas.'
  if (e.code === '22023') return 'Solo se corta un año que ya terminó. El corte de este año se podrá tomar desde el 1 de enero.'
  if (/fetch|network|Failed/i.test(e.message || '')) return 'Sin conexión con el servidor. El corte se toma en línea: inténtalo al volver la señal.'
  return 'No se pudo completar: ' + (e.message || 'error desconocido') + '.'
}

export default function CortesAnuales({ slug, conSesion = false, demo = false, puedeCortar = false, onClose }) {
  const [cortes, setCortes] = useState(null)
  const [error, setError] = useState(null)
  const [anio, setAnio] = useState(ULTIMO_CERRADO)
  const [tomando, setTomando] = useState(false)
  const [aviso, setAviso] = useState(null)

  const enLinea = conSesion && !demo && !!slug

  const cargar = async () => {
    if (!enLinea) { setCortes([]); return }
    setError(null)
    const { data, error: e } = await supabase.rpc('cert_mis_cortes', { p_client_slug: slug })
    if (e) { setError(explicar(e)); setCortes([]); return }
    setCortes(Array.isArray(data) ? data : [])
  }
  useEffect(() => { cargar() }, [slug, conSesion, demo])

  const porAnio = useMemo(() => {
    const g = new Map()
    for (const c of cortes || []) { if (!g.has(c.anio)) g.set(c.anio, []); g.get(c.anio).push(c) }
    return [...g.entries()].sort((a, b) => b[0] - a[0])
  }, [cortes])

  const tomar = async () => {
    setTomando(true); setAviso(null); setError(null)
    const { data, error: e } = await supabase.rpc('cert_corte_anual', { p_client_slug: slug, p_anio: Number(anio) })
    setTomando(false)
    if (e) { setError(explicar(e)); return }
    const n = data?.cortes_nuevos ?? 0
    setAviso(n > 0
      ? `Corte de ${anio} tomado y sellado: ${n} ${n === 1 ? 'finca' : 'fincas'}. Se conserva cinco años.`
      : `El corte de ${anio} no agregó fincas: ya estaba tomado o no hay capturas guardadas en el servidor hasta el 31 de diciembre de ${anio}.`)
    cargar()
  }

  const bajarAnio = (a, lista) => descargar(`corte-anual-${slug}-${a}.json`, {
    producto: 'VG Certificaciones™ · Visión Geográfica™',
    empresa: slug,
    anio: a,
    descargado: new Date().toISOString(),
    nota: 'Foto sellada de cada finca al 31 de diciembre: polígono vigente, respuestas selladas y huella SHA-256 de cada '
      + 'evidencia. La «huella» de cada corte es la que se calculó y guardó en el servidor al tomarlo; el corte no se '
      + 'puede modificar ni borrar antes de «conservar_hasta».',
    cortes: lista
  }, 'application/json')

  const bajarPoligonos = (a, lista) => descargar(`corte-anual-${slug}-${a}-poligonos.geojson`, {
    type: 'FeatureCollection',
    features: lista.filter(c => c.geom).map(c => ({
      type: 'Feature',
      geometry: c.geom,
      properties: {
        empresa: slug, finca_id: c.finca_id, anio: c.anio, fecha_corte: c.fecha_corte,
        conservar_hasta: c.conservar_hasta, n_respuestas: c.n_respuestas, n_evidencias: c.n_evidencias, huella: c.huella
      }
    }))
  }, 'application/geo+json')

  return (
    <div className="overlay" onClick={onClose}>
      <div className="sheet" onClick={e => e.stopPropagation()} role="dialog" aria-labelledby="cortes-titulo">
        <div className="sheet-head">
          <strong id="cortes-titulo"><Icono n="inventory_2" />Cortes anuales{slug ? ` · ${slug}` : ''}</strong>
          <button className="link" onClick={onClose}>Cerrar <Icono n="close" /></button>
        </div>

        <div className="tablero">
          <p className="muted" style={{ marginTop: 0 }}>
            Cada año se toma una foto de cada finca al 31 de diciembre: su polígono, las respuestas selladas y la huella de
            cada evidencia. Queda sellada y se conserva <strong>cinco años</strong>, como pide el reglamento europeo
            (EUDR). Nadie puede cambiarla ni borrarla en ese tiempo. Es lo que se entrega al auditor.
          </p>

          {demo && !conSesion ? (
            <div className="cortes-caja info"><Icono n="info" /><span>En la demostración no se toman cortes: el corte se sella en
              el servidor y solo existe con una cuenta real.</span></div>
          ) : !conSesion ? (
            <div className="cortes-caja info"><Icono n="info" /><span>Inicia sesión para ver y tomar los cortes de tu empresa.</span></div>
          ) : !slug ? (
            <div className="cortes-caja info"><Icono n="info" /><span>Elige primero tu finca en «Contexto del levantamiento».</span></div>
          ) : (
            <>
              {puedeCortar ? (
                <div className="cortes-tomar">
                  <label htmlFor="cortes-anio">Año a cortar</label>
                  <select id="cortes-anio" value={anio} onChange={e => setAnio(Number(e.target.value))}>
                    {ANIOS.map(a => <option key={a} value={a}>{a}</option>)}
                  </select>
                  <button type="button" className="primary" onClick={tomar} disabled={tomando}>
                    {tomando ? 'Tomando el corte…' : `Tomar el corte de ${anio}`}
                  </button>
                </div>
              ) : (
                <p className="muted">Tu rol puede ver y descargar los cortes; tomarlos le corresponde a quien guarda las capturas.</p>
              )}
              <p className="muted" style={{ fontSize: 13 }}>
                Solo se cortan años que ya terminaron. El corte de {ANIO_HOY} se podrá tomar desde el 1 de enero de {ANIO_HOY + 1}.
                Tomarlo otra vez no cambia nada: se respeta la primera foto.
              </p>

              {aviso ? <div className="cortes-caja ok" role="status"><Icono n="check_circle" /><span>{aviso}</span></div> : null}
              {error ? <div className="cortes-caja err" role="alert"><Icono n="error" /><span>{error}</span></div> : null}

              {cortes === null ? <p className="muted">Buscando los cortes…</p>
                : porAnio.length === 0 ? <p className="muted">Todavía no hay cortes tomados para esta empresa.</p>
                  : porAnio.map(([a, lista]) => (
                    <section key={a} className="cortes-anio">
                      <div className="cortes-anio-head">
                        <div>
                          <h4>Corte de {a}</h4>
                          <div className="muted" style={{ fontSize: 13 }}>
                            {lista.length} {lista.length === 1 ? 'finca' : 'fincas'} · foto al {FECHA(lista[0].fecha_corte)} · se conserva hasta el {FECHA(lista[0].conservar_hasta)}
                          </div>
                        </div>
                        <div className="cortes-botones">
                          <button type="button" className="link demo-link" onClick={() => bajarAnio(a, lista)}><Icono n="download" />Corte completo (JSON)</button>
                          <button type="button" className="link demo-link" onClick={() => bajarPoligonos(a, lista)}><Icono n="map" />Polígonos (GeoJSON)</button>
                        </div>
                      </div>
                      <div className="bov-list">
                        {lista.map(c => (
                          <div key={c.id} className="bov-row">
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div className="bov-form">{c.finca_id}</div>
                              <div className="muted" style={{ fontSize: 12 }}>
                                {c.n_respuestas} {c.n_respuestas === 1 ? 'respuesta' : 'respuestas'} · {c.n_evidencias} {c.n_evidencias === 1 ? 'evidencia' : 'evidencias'}{c.geom ? ' · con polígono' : ' · sin polígono'}
                              </div>
                            </div>
                            <code className="cortes-huella" title={'Huella SHA-256 del corte: ' + c.huella}>{String(c.huella || '').slice(0, 12)}…</code>
                          </div>
                        ))}
                      </div>
                    </section>
                  ))}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
