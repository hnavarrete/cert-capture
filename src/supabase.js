import { createClient } from '@supabase/supabase-js'
import { salirDeEsteEquipo } from '@vgsdk/auth'

// URL + publishable key del proyecto ERP (corp-erp-geo-ia). La publishable key es PÚBLICA por diseño
// (va en el cliente); el acceso real lo controla RLS (fn_user_has_client_access) + el JWT del usuario.
export const SUPABASE_URL = 'https://fcahhxxzhsfdqqhhdrcl.supabase.co'
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_YTi04Ze30LGy1j_KKJ8tyg_6DHYzLQa'

/* 🔴 PENDIENTE · PKCE (auditoría ASVS L1, 13-oct-2026). Sin `flowType`, supabase-js usa el flujo IMPLÍCITO: al volver
   de Google o del enlace por correo, el access_token y el refresh_token llegan en el fragmento de la URL
   (#access_token=…), donde pueden quedar en el historial del navegador o en una captura de pantalla. Con
   `flowType: 'pkce'` llega solo un `?code=` de un solo uso, que se canjea con un verificador guardado en ESTE
   navegador.

   No se cambia todavía porque puede dejar a la gente fuera y solo se comprueba en vivo:
   - Ingreso con Google: las URL de retorno permitidas en Supabase deben aceptar `?code=`; hay que probarlo en el
     dominio publicado, no en local.
   - Enlace por correo: con PKCE el enlace solo funciona en el MISMO navegador que lo pidió. En el teléfono, el
     correo suele abrirlo en otro navegador o en la vista interna de la app de correo, y el ingreso fallaría.
   - Embebido en el APK y «Abrir aparte» (shell-bridge.js) entran con setSession y no pasan por aquí: no cambian,
     pero se prueban igual.
   Cuando se haga: agregar `flowType: 'pkce'` abajo, desplegar y probar los tres caminos en un teléfono real. */

/* 🔴 CREDENCIAL EN LA DIRECCIÓN (31-dic-2026, revisión de seguridad). Con el flujo implícito, supabase-js adopta lo que
   venga en #access_token=… sin preguntar, y REEMPLAZA la sesión abierta: un enlace armado con la credencial de otra
   persona dejaba a quien lo tocara dentro de esa cuenta. Se aparta ANTES de crear el cliente. Solo pasa directo la
   vuelta de Google o Microsoft que empezó en esta misma pestaña; lo demás (el enlace del correo) espera a que la
   persona confirme la cuenta (entrarPorEnlace, en shell-bridge.js). No depende del navegador: el enlace del correo
   sigue sirviendo aunque se abra en otro. */
const IDA_OAUTH = 'vg_ida_oauth', VIGENCIA_MS = 15 * 60 * 1000
export function marcarIdaOAuth() { try { sessionStorage.setItem(IDA_OAUTH, String(Date.now())) } catch {} }
export function olvidarIdaOAuth() { try { sessionStorage.removeItem(IDA_OAUTH) } catch {} }
let enlace = null, vieneDeOAuth = false
if (typeof window !== 'undefined') {
  // la marca se gasta en CADA carga, traiga credencial o no: la que sobrara de un intento abandonado abriría la puerta
  let ida = 0
  try { ida = Number(sessionStorage.getItem(IDA_OAUTH)) || 0 } catch {}
  olvidarIdaOAuth()
  window.addEventListener('pageshow', e => { if (e.persisted) olvidarIdaOAuth() })   // «Atrás» desde Google, sin recargar
  // se lee igual que supabase-js (parseParametersFromURL): primero lo de #, encima lo de ?, y gana el último repetido
  const url = new URL(window.location.href)
  const delHash = new URLSearchParams(url.hash.slice(1)), p = {}
  delHash.forEach((v, k) => { p[k] = v }); url.searchParams.forEach((v, k) => { p[k] = v })
  if (p.access_token) {
    vieneDeOAuth = Date.now() - ida < VIGENCIA_MS && !url.searchParams.has('access_token')
    if (!vieneDeOAuth) {
      enlace = { access_token: p.access_token, refresh_token: p.refresh_token }
      for (const k of ['access_token', 'refresh_token', 'provider_token', 'provider_refresh_token', 'expires_in', 'expires_at', 'token_type', 'type']) url.searchParams.delete(k)
      url.hash = ''
      // la dirección ENTERA: solo la ruta falla si empieza con `//`, y la app quedaba en blanco (#14, 1-ene-2027)
      try { window.history.replaceState(window.history.state, document.title, url.toString()) } catch {}
    }
  }
}
/** La credencial que llegó en la dirección y espera confirmación (se entrega una sola vez). */
export function tomarEnlaceEntrante() { const e = enlace; enlace = null; return e }

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  // lo que venga en la dirección lo adopta la librería SOLO si es la vuelta de Google o Microsoft (ver arriba)
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: vieneDeOAuth }
})

/* SALIR DE ESTE EQUIPO (31-dic-2026, encargo de #11). `supabase.auth.signOut()` a secas cierra la cuenta en TODOS los
   equipos y productos de la persona —lo anotado sin señal en su teléfono dejaba de subir—, y sin señal no cerraba ni este.
   Aquí se borra primero la sesión del equipo y después se avisa al servidor, 3 s como máximo. Si no se pudo borrar, se
   quita a mano y se recarga, para que no quede nada en memoria. */
export async function salirDelEquipo() {
  try { await salirDeEsteEquipo(supabase); return } catch { /* sigue a mano */ }
  try {
    localStorage.removeItem(supabase.auth.storageKey)
    localStorage.removeItem(supabase.auth.storageKey + '-code-verifier')
  } catch {}
  window.location.reload()
}

/* 🔴 LA LLAVE DE UNA CUENTA, NO LA DEL MOMENTO (31-dic-2026; el fallo lo encontró #18 en Forestal). supabase-js le pone a
   cada petición la sesión que haya en ese instante. Si alguien sale y entra otra persona con un envío en camino, lo que
   seguía de la primera salía con la llave de la segunda: la cédula de una quedaba en el perfil de la otra. Lo que se
   guardó a nombre de una cuenta pide su llave aquí y la fija en la petición (`conLlave`).
   Devuelve null si no hay sesión, y lanza `otra_cuenta` si la sesión abierta es de otra persona. */
export async function llaveDe(cuenta) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) return null
  if (!cuenta || session.user?.id !== cuenta) throw Object.assign(new Error('La sesión abierta es de otra cuenta. Esto espera a que vuelva a entrar quien lo guardó.'), { tipo: 'otra_cuenta' })
  return `Bearer ${session.access_token}`
}
export const conLlave = (fn, args, llave) => {
  const q = supabase.rpc(fn, args)
  return llave ? q.setHeader('Authorization', llave) : q
}

/* Comprueba con el servidor de QUIÉN es una credencial antes de preguntar «¿Entrar como…?», sin tocar la sesión del
   navegador. El correo escrito dentro del token no basta: con uno falso y vencido, y un refresh_token de otra cuenta, la
   pregunta mostraría un correo y se entraría en otro. Devuelve la sesión ya comprobada o null. */
export async function comprobarCredencial({ access_token, refresh_token }) {
  const aparte = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'vg-comprobar-enlace' }
  })
  const { data, error } = await aparte.auth.setSession({ access_token, refresh_token })
  if (error || !data?.session) return null
  const { data: u, error: e2 } = await aparte.auth.getUser(data.session.access_token)   // el correo lo dice el servidor
  if (e2 || !u?.user?.email) return null
  return { correo: u.user.email, access_token: data.session.access_token, refresh_token: data.session.refresh_token }
}
