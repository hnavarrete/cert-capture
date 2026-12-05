// Banco de prueba de la pantalla «Cortes anuales» (no se publica: no es entrada de Vite).
// Sustituye supabase.rpc por respuestas inventadas para ver la rama con datos sin una cuenta real ni tocar la base.
// Uso: npx vite --port 5199  →  http://localhost:5199/pruebas/cortes/   (?caso=vacio | permiso | cerrado)
import React from 'react'
import { createRoot } from 'react-dom/client'
import { supabase } from '../../src/supabase.js'
import CortesAnuales from '../../src/CortesAnuales.jsx'

const caso = new URLSearchParams(location.search).get('caso') || 'datos'
const poli = (x, y) => ({ type: 'Polygon', coordinates: [[[x, y], [x + 0.002, y], [x + 0.002, y + 0.002], [x, y + 0.002], [x, y]]] })
const CORTES = caso === 'vacio' ? [] : [
  { id: 'c1', anio: 2025, finca_id: 'demo_finca_01', fecha_corte: '2026-01-01T04:59:59Z', n_respuestas: 6, n_evidencias: 3, huella: 'a3f9c2e17b0d44e1aa9b2c3d4e5f60718293a4b5c6d7e8f9', conservar_hasta: '2031-01-01', geom: poli(-79.10, -0.75), respuestas: [], evidencias: [] },
  { id: 'c2', anio: 2025, finca_id: 'demo_finca_02', fecha_corte: '2026-01-01T04:59:59Z', n_respuestas: 1, n_evidencias: 0, huella: '7e21b04c9d3f5a6b7c8d9e0f1a2b3c4d5e6f708192a3b4c5', conservar_hasta: '2031-01-01', geom: null, respuestas: [], evidencias: [] }
]
window.__llamadas = []
supabase.rpc = async (fn, args) => {
  window.__llamadas.push({ fn, args })
  if (fn === 'cert_mis_cortes') return { data: CORTES, error: null }
  if (fn === 'cert_corte_anual') {
    if (caso === 'permiso') return { data: null, error: { code: '42501', message: 'sin permiso de escritura' } }
    if (caso === 'cerrado') return { data: null, error: { code: '22023', message: 'solo se corta un año ya cerrado' } }
    return { data: { cortes_nuevos: 0 }, error: null }
  }
  return { data: null, error: { message: 'rpc no simulada: ' + fn } }
}
createRoot(document.getElementById('root')).render(
  <CortesAnuales slug="demo_cacao" conSesion puedeCortar={caso !== 'lector'} onClose={() => (window.__cerrado = true)} />
)
