// Mi bóveda — estado de respaldo/sincronización de las capturas. Da confianza al
// encuestador/proveedor: muestra qué ya está respaldado en el servidor y qué sigue
// solo en el dispositivo (se subirá al volver la señal). Espejo de la "Libreta de
// Campo" del visor. Offline-first: lee de IndexedDB, sirve sin señal.
import React, { useEffect, useState } from 'react'
import { db, copiaDelEquipo } from './engine.js'
import { visibleParaCuenta } from './eudr-react/capture/cert-offline-engine.js'
import { Icono } from './eudr-react/CertForm.jsx'
import { estadoRespaldo, IntegridadCadena } from './Respaldo.jsx'

const FECHA = ts => { try { return new Date(ts).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' }) } catch { return '' } }
const esSync = s => s === 'synced' || s === 'ok' || s === 'sincronizado'
const esFail = s => s === 'failed' || s === 'error'

export default function Boveda({ slug, productor, finca, status, onFlush, onClose, conSesion = false, demo = false, email = null, sinFincas = false }) {
  const [rows, setRows] = useState(null)
  const [sincronizando, setSincronizando] = useState(false)
  const offline = status?.offline

  const cargar = async () => {
    const all = await db.cert_responses.toArray()
    const ctx = all.filter(r => {
      if (!visibleParaCuenta(r, { email, company_id: slug || null })) return false
      const rs = r.client_slug || r.company_id
      if (slug && rs && rs !== slug) return false
      if (productor && r.productor_id && r.productor_id !== productor) return false
      if (finca && r.finca_id && r.finca_id !== finca) return false
      return true
    }).map(r => ({ form_key: r.form_key, estado: r.sync_status || 'pending', ts: r.created_at, id: r.local_id || r._idb_id, remota: !!r.desde_servidor, error: r.sync_error || null }))
    ctx.sort((a, b) => (b.ts || 0) - (a.ts || 0))
    setRows(ctx)
  }
  // se recarga cuando cambia el estado del motor (un respaldo terminó, llegó algo del servidor)
  useEffect(() => { cargar() }, [slug, productor, finca, status?.synced, status?.pending, status?.failed])

  const respaldados = (rows || []).filter(r => esSync(r.estado))
  const conError = (rows || []).filter(r => esFail(r.estado))
  const enDispositivo = (rows || []).filter(r => !esSync(r.estado) && !esFail(r.estado))
  const porSubir = enDispositivo.length + conError.length
  const total = (rows || []).length

  const sincronizar = async () => {
    if (!onFlush || offline) return
    setSincronizando(true)
    try { await onFlush() } catch {}
    setTimeout(() => { cargar(); setSincronizando(false) }, 1200)
  }

  const [copia, setCopia] = useState(null) // null | 'armando' | texto con el resultado
  const descargarCopia = async () => {
    setCopia('armando')
    try {
      const c = await copiaDelEquipo(email)
      const url = URL.createObjectURL(c.blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `certificaciones-copia-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60000)
      setCopia(`Copia lista: ${c.versiones} ${c.versiones === 1 ? 'versión' : 'versiones'} y ${c.evidencias} ${c.evidencias === 1 ? 'evidencia' : 'evidencias'}.`
        + (c.ilegibles ? ` ${c.ilegibles} no se pudieron leer.` : ''))
    } catch (e) { setCopia('No se pudo armar la copia: ' + ((e && e.message) || 'sin detalle')) }
  }

  // causa del último intento, en lenguaje llano (la misma frase que la barra de respaldo)
  const causa = estadoRespaldo({ status: status || {}, conSesion, demo, slug, email, sinFincas })
  // formularios con versiones respaldadas: su registro encadenado se verifica en el servidor
  const formsRespaldados = [...new Set(respaldados.map(r => r.form_key))].slice(0, 12)

  const Badge = ({ estado, remota }) => esSync(estado)
    ? <span className="bov-badge ok">{remota ? 'respaldado · otro equipo' : 'respaldado'}</span>
    : esFail(estado) ? <span className="bov-badge err">error al subir</span>
      : <span className="bov-badge pend">en este dispositivo</span>

  return (
    <div className="overlay" onClick={onClose}>
      <div className="sheet" onClick={e => e.stopPropagation()}>
        <div className="sheet-head">
          <strong><Icono n="lock" />Mi bóveda{slug ? ` · ${slug}` : ''}</strong>
          <button className="link" onClick={onClose}>Cerrar <Icono n="close" /></button>
        </div>

        <div className="tablero">
          {rows === null ? <p className="muted">Abriendo tu bóveda…</p> : (
            <>
              <div style={{ padding: '12px 14px', borderRadius: 12, background: porSubir ? 'var(--warn-bg)' : 'var(--ok-bg)', marginBottom: 14 }}>
                <p style={{ margin: 0, fontWeight: 700, color: porSubir ? 'var(--warn-ink)' : 'var(--ok-ink)' }}>
                  {total === 0 ? 'Tu bóveda está lista'
                    : porSubir === 0 ? 'Todo tu trabajo está respaldado en el servidor'
                      : `${porSubir} ${porSubir === 1 ? 'registro' : 'registros'} aún en tu dispositivo`}
                </p>
                <p className="muted" style={{ margin: '4px 0 0', color: porSubir ? 'var(--warn-ink)' : 'var(--ok-ink)' }}>
                  {total === 0
                    ? 'Cada captura se guarda primero en tu dispositivo (aunque no haya señal) y se respalda en el servidor al sincronizar. Nada se pierde.'
                    : porSubir === 0
                      ? 'Hiciste tu parte: todo lo capturado está a salvo en el servidor.'
                      : causa.nivel === 'ok' || causa.nivel === 'info' || offline
                        ? 'Tu trabajo está guardado en este dispositivo y se subirá solo al volver la señal.'
                        : 'Tu trabajo está guardado solo en este dispositivo. Para que suba hace falta lo que se indica abajo; mientras tanto, no borres los datos del navegador y descarga una copia.'}
                </p>
                {porSubir > 0 && causa.nivel !== 'ok' && causa.nivel !== 'info' ? (
                  <p className="bov-causa" data-causa={causa.nivel}><Icono n={causa.icono} /><span><strong>{causa.titulo}.</strong> {causa.detalle}</span></p>
                ) : null}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10, marginBottom: 14 }}>
                <Metric label="Respaldados" value={respaldados.length} color="var(--ok-ink)" />
                <Metric label="En el dispositivo" value={enDispositivo.length} color="var(--warn-ink)" />
                <Metric label="Con error" value={conError.length} color={conError.length ? 'var(--err-ink)' : 'var(--muted)'} />
              </div>

              {porSubir > 0 ? (
                <button type="button" className="primary" style={{ width: '100%', marginBottom: 14 }} onClick={sincronizar} disabled={offline || sincronizando}>
                  {offline ? 'Sin conexión: se respaldará al volver' : sincronizando ? 'Respaldando…' : `Respaldar ahora (${porSubir})`}
                </button>
              ) : null}

              <div style={{ marginBottom: 14 }}>
                <button type="button" className="respaldo-btn sec" onClick={descargarCopia} disabled={copia === 'armando'}>
                  <Icono n="download" /> {copia === 'armando' ? 'Armando la copia…' : 'Descargar copia de este equipo'}
                </button>
                <p className="muted" style={{ margin: '6px 0 0', fontSize: 12 }} role="status">
                  {copia && copia !== 'armando' ? copia : 'Un archivo con todo lo guardado aquí, evidencias incluidas. Funciona sin cuenta y sin señal.'}
                </p>
              </div>

              {total === 0 ? <p className="muted">Aún no has capturado registros en este contexto.</p> : (
                <div className="bov-list">
                  {[...conError, ...enDispositivo, ...respaldados].slice(0, 40).map((r, i) => (
                    <div key={r.id || i} className="bov-row">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div className="bov-form">{r.form_key}</div>
                        <div className="muted" style={{ fontSize: 12 }}>{FECHA(r.ts)}</div>
                      </div>
                      <Badge estado={r.estado} remota={r.remota} />
                    </div>
                  ))}
                </div>
              )}

              {conSesion && slug && formsRespaldados.length ? (
                <div className="bov-cadena">
                  <h4><Icono n="link" />Registro encadenado en el servidor</h4>
                  {formsRespaldados.map(fk => (
                    <div key={fk} className="bov-cadena-fila">
                      <div className="bov-form">{fk}</div>
                      <IntegridadCadena formKey={fk} refrescar={status?.synced} />
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function Metric({ label, value, color }) {
  return (
    <div style={{ background: 'var(--bg)', borderRadius: 11, padding: '10px 12px', textAlign: 'center' }}>
      <div style={{ fontSize: 22, fontWeight: 800, color }}>{value}</div>
      <div className="muted" style={{ margin: 0, fontSize: 12 }}>{label}</div>
    </div>
  )
}
