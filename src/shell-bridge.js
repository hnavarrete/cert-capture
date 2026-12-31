// Bridge SSO del APK VG Suite (bus B12 / B1). Cuando el encuestador corre EMBEBIDO en el shell
// (iframe), la sesión NO viene por cookie (cross-site): el shell la pasa por postMessage. Usamos el
// guest canónico de @vgsdk/auth (createSsoGuest) para pedir el JWT al shell e inyectarlo en el cliente
// Supabase. FUERA del iframe es no-op total → la app standalone (cert.visiongeografica.com) sigue con su
// login Google normal, sin cambios. Contrato verificado contra @vgsdk/auth@0.4.0 (dist/sso.d.ts).
import { createSsoGuest } from '@vgsdk/auth/sso'
import { supabase, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, tomarEnlaceEntrante } from './supabase.js'

const HANDOFF_PARAM = 'vg_handoff'

// el correo de la cuenta que viene en el token (solo para mostrarlo; quien valida el token es el servidor)
function correoDelToken(token) {
  try {
    const p = String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(p), c => c.charCodeAt(0)))).email || null
  } catch { return null }
}

/**
 * Handoff SSO "Abrir aparte": cuando el APK abre cert STANDALONE en el navegador, la URL trae
 * `?vg_handoff=<code>` (code opaco one-time; el JWT JAMÁS va en la URL). Lo canjea por una sesión
 * Supabase y la inyecta → no re-login. Inline (sin @vgsdk@0.6); contrato confirmado por #01/#03/#11
 * (from-01-to-05-…-DESBLOQUEO-handoff-inline; espejo de consumeSsoHandoff de #06 commit 7da0ad6).
 * NUNCA lanza: ante error degrada al login normal (cero regresión). Single-use: limpia la URL siempre.
 * Devuelve true si adoptó una sesión por handoff.
 *
 * 🔴 ENTRADA FORZADA (31-dic-2026). Cualquier cuenta puede generar un código suyo y mandar el enlace: quien lo
 * abría entraba a la cuenta DEL OTRO sin darse cuenta, y lo que levantara se guardaba allí. Ahora, igual que Campo,
 * Agroclima y AgriOps: con una sesión ya abierta el código se descarta sin gastarlo; sin sesión, se pregunta
 * «¿Entrar como <correo>?» ANTES de adoptarla.
 * @param {(correo: string) => Promise<boolean>} confirmar - pregunta a la persona; sin respuesta afirmativa no se entra.
 */
export async function entrarPorEnlace(confirmar) {
  try {
    if (typeof window === 'undefined') return false
    const delCorreo = tomarEnlaceEntrante()   // #access_token=… (enlace del correo), ya apartado de la dirección
    const url = new URL(window.location.href)
    const code = url.searchParams.get(HANDOFF_PARAM)
    if (!code && !delCorreo) return false
    // limpia el code de la URL SIEMPRE (single-use, anti-leak), pase lo que pase con el canje
    if (code) {
      url.searchParams.delete(HANDOFF_PARAM)
      try { window.history.replaceState({}, document.title, url.toString()) } catch {}
    }
    if (estamosEmbebidos()) return false   // dentro de la app la sesión solo llega del shell
    const { data: previa } = await supabase.auth.getSession()
    if (previa?.session) return false   // ya hay una cuenta en este navegador: no se cambia por un enlace
    const s = delCorreo || await canjear(code)
    const access_token = s?.access_token || s?.session?.access_token
    const refresh_token = s?.refresh_token || s?.session?.refresh_token
    if (!access_token || !refresh_token) return false
    const correo = correoDelToken(access_token)
    if (!correo || typeof confirmar !== 'function' || !(await confirmar(correo))) return false
    const { error } = await supabase.auth.setSession({ access_token, refresh_token })
    if (error) { console.warn('[enlace] setSession:', error.message); return false }
    return true
  } catch (e) { console.warn('[enlace] sin entrar (login normal):', e?.message || e); return false }
}

async function canjear(code) {
  const resp = await fetch(`${SUPABASE_URL}/functions/v1/sso-handoff-exchange`, {
    method: 'POST',
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'content-type': 'text/plain' },
    body: code
  })
  if (!resp.ok) { console.warn('[handoff] exchange', resp.status, '→ login normal'); return null }
  return resp.json()
}

// Orígenes de shell aceptados (whitelist que valida el guest). PROD + staging + local.
const SHELL_ORIGINS = [
  'https://app.visiongeografica.com',
  'https://visor.visiongeografica.com',
  'https://piloto.visorgeografico.com',
  'https://localhost',       // APK Android (WebView Capacitor, scheme https por defecto) — #07 confirmó capacitor.config
  'capacitor://localhost',   // APK iOS (futuro, no estorba)
  'http://localhost:5173',
  'http://localhost:5180'
]

export function estamosEmbebidos() {
  try { return typeof window !== 'undefined' && window.parent && window.parent !== window } catch { return false }
}

/**
 * Si corremos dentro del shell del APK, pide la sesión al shell y la inyecta en Supabase.
 * Devuelve true si adoptó una sesión del shell; false si no (standalone, sin shell, o sin sesión).
 * NUNCA lanza: ante cualquier fallo, deja que la app caiga a su login normal (R1: no bloquear).
 */
export async function adoptShellSessionIfEmbedded() {
  if (!estamosEmbebidos()) return false
  let guest
  try {
    guest = createSsoGuest({ shellOrigins: SHELL_ORIGINS, timeoutMs: 6000 })
    const s = await guest.requestSession()
    // El shell puede devolver {access_token, refresh_token} o {session:{...}}; aceptamos ambos.
    const access_token = s?.access_token || s?.session?.access_token
    const refresh_token = s?.refresh_token || s?.session?.refresh_token
    if (access_token && refresh_token) {
      const { error } = await supabase.auth.setSession({ access_token, refresh_token })
      if (error) { console.warn('[shell-bridge] setSession:', error.message); return false }
      return true
    }
    console.warn('[shell-bridge] el shell no devolvió tokens utilizables')
    return false
  } catch (e) {
    console.warn('[shell-bridge] sin sesión del shell (sigo con login normal):', e?.message || e)
    return false
  } finally {
    try { guest?.dispose() } catch {}
  }
}
