"""«Salir» cierra SOLO este equipo, y también sin señal (encargo de #11, 31-dic-2026). Sirve para Certificaciones y Custody.
(s1) con señal: la petición lleva scope=local · (s2) sin señal · (s3) el servidor no contesta · (s4) sesión vencida y sin señal:
en todas, la sesión ya no está en el equipo, se ve el ingreso y al recargar sigue fuera · (s5) el aviso de quien salió llega
tarde, cuando ya entró otra persona: no la saca.
Uso: py pruebas/salir_de_este_equipo.py <carpeta construida> <puerto>   (dist de cert-capture, o app/dist de Custody)"""
import functools, http.server, json, sys, threading, time
from playwright.sync_api import sync_playwright
import respaldo_servidor as R
import base_por_cuenta as P

CARPETA, PUERTO = sys.argv[1], int(sys.argv[2])
URL, K = f'http://127.0.0.1:{PUERTO}/', R.CLAVE_SESION
JS = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}
fallas = 0
CERT = 'cert-capture' in CARPETA


class Callado(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass


def caso(nombre, ok, det):
    global fallas; fallas += not ok; print(('OK    ' if ok else 'FALLA ') + nombre + ': ' + det, flush=True)


def probar(pw, nombre, modo, vencida=False, entra_b=False):
    nav = pw.chromium.launch(); c = nav.new_context(service_workers='block'); p = c.new_page(); st = {'modo': 'bien', 'salidas': [], 'colgadas': []}; falso = P.Srv()
    def red(route):
        u, m = route.request.url, route.request.method
        if 'supabase.co' not in u: return route.fulfill(status=204, body='')
        if m == 'OPTIONS': return route.fulfill(status=204, headers=JS, body='')
        if '/logout' in u: st['salidas'].append(u)
        if st['modo'] == 'corte': return route.abort('internetdisconnected')
        if st['modo'] == 'mudo' and '/auth/v1/' in u: st['colgadas'].append(route); return
        if '/logout' in u: return route.fulfill(status=204, headers=JS, body='')
        if CERT: return falso.atender(route)
        s = R.sesion_de_prueba()
        if '/auth/v1/token' in u: return route.fulfill(status=200, headers=JS, content_type='application/json', body=json.dumps(s))
        if '/auth/v1/user' in u: return route.fulfill(status=200, headers=JS, content_type='application/json', body=json.dumps(s['user']))
        cuerpo = '{"ok": true, "has_profile": true}' if u.endswith('get_my_profile') else '[]'
        return route.fulfill(status=200, headers=JS, content_type='application/json', body=cuerpo)
    p.route(lambda u: not u.startswith(URL), red)
    try:
        p.goto(URL); p.evaluate("([k, s]) => { localStorage.setItem(k, s); localStorage.setItem('vg_slug', 'f') }", [K, json.dumps(R.sesion_de_prueba())]); p.goto(URL)
        boton = p.get_by_role('button', name='Salir', exact=True).first; boton.wait_for(timeout=15000); p.wait_for_timeout(1200)
        st['modo'] = modo
        if modo == 'corte': c.set_offline(True)
        if vencida: p.evaluate("k => { const s = JSON.parse(localStorage.getItem(k)); s.expires_at = 1000; localStorage.setItem(k, JSON.stringify(s)) }", K)
        t = time.time(); boton.click(); forzar = p.get_by_role('button', name='Salir de todas formas')
        hay = lambda: p.evaluate("k => localStorage.getItem(k) !== null", K)
        while time.time() - t < 16:
            try:
                if forzar.count(): forzar.click()
                if not hay(): break
            except Exception: pass
            p.wait_for_timeout(100)
        seg = time.time() - t; queda = hay()
        if entra_b:
            b = json.dumps(P.sesion_b()); p.evaluate("([k, s]) => localStorage.setItem(k, s)", [K, b])
            for r in st['colgadas']: r.fulfill(status=204, headers=JS, body='')
            p.wait_for_timeout(4500)
            quien = p.evaluate("k => JSON.parse(localStorage.getItem(k) || 'null')?.user?.email || null", K)
            return caso(nombre, not queda and quien == P.B, f'salió={not queda} · después sigue dentro={quien == P.B}')
        p.wait_for_timeout(3500)
        if modo == 'corte': c.set_offline(False)   # la página de prueba es local: se recarga con el servidor de sesión aún cortado
        p.goto(URL); p.wait_for_timeout(2500)
        fuera = p.get_by_role('button', name='Salir', exact=True).count() == 0 and not hay()
        solo = bool(st['salidas']) and all('scope=local' in u for u in st['salidas'])
        caso(nombre, not queda and fuera and (solo or modo != 'bien') and not any('scope=global' in u for u in st['salidas']),
             f'sesión quitada en {seg:.1f} s={not queda} · al recargar sigue fuera={fuera} · avisos={[u.split("?")[-1] for u in st["salidas"]]}')
    except Exception as e:
        caso(nombre, False, 'excepción: ' + str(e)[:200])
    finally:
        for r in st['colgadas']:
            try: r.abort()
            except Exception: pass
        p.unroute_all(behavior='ignoreErrors'); nav.close()


def por_enlace(pw, nombre, previa=None, ida=False, confirma=False, espera=None):
    """Solo Custody: una dirección con #access_token de B. Certificaciones lo prueba en base_por_cuenta.py."""
    nav = pw.chromium.launch(); c = nav.new_context(service_workers='block'); p = c.new_page(); b = P.sesion_b()   # una sola: la credencial lleva la hora
    def red(route):
        if route.request.method == 'OPTIONS': return route.fulfill(status=204, headers=JS, body='')
        if '/auth/v1/user' in route.request.url:
            return route.fulfill(status=200, headers=JS, content_type='application/json', body=json.dumps((b if b['access_token'] in route.request.headers.get('authorization', '') else R.sesion_de_prueba())['user']))
        if 'supabase.co' in route.request.url: return route.fulfill(status=200, headers=JS, content_type='application/json', body='[]')
        return route.fulfill(status=204, body='')
    p.route(lambda u: not u.startswith(URL), red)
    try:
        p.goto(URL)
        if previa: p.evaluate("([k, s]) => localStorage.setItem(k, s)", [K, json.dumps(previa)])
        if ida: p.evaluate("() => sessionStorage.setItem('custody_ida_oauth', String(Date.now()))")
        p.goto(f"{URL}?v=1#access_token={b['access_token']}&refresh_token=r-b&expires_in=3600&expires_at={b['expires_at']}&token_type=bearer"); p.wait_for_timeout(2500)
        quien = lambda: p.evaluate("k => JSON.parse(localStorage.getItem(k) || 'null')?.user?.email || null", K)
        pregunta = p.get_by_text('Entrar como', exact=True).count() == 1; antes = quien()
        if confirma: p.get_by_role('button', name='Entrar', exact=True).click(); p.wait_for_timeout(2000)
        ok = quien() == espera and pregunta == confirma and (not confirma or antes is None) and 'access_token' not in p.url
        caso(nombre, ok, f'preguntó={pregunta} · antes={antes} · queda={quien()}')
    except Exception as e: caso(nombre, False, 'excepción: ' + str(e)[:200])
    finally: nav.close()


srv = http.server.ThreadingHTTPServer(('127.0.0.1', PUERTO), functools.partial(Callado, directory=CARPETA))
threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as pw:
    probar(pw, '(s1) con señal, cierra solo este equipo', 'bien')
    probar(pw, '(s2) sin señal', 'corte')
    probar(pw, '(s3) el servidor no contesta', 'mudo')
    probar(pw, '(s4) sesión vencida y sin señal', 'corte', vencida=True)
    probar(pw, '(s5) el aviso tarde no saca a quien entró después', 'mudo', entra_b=True)
def ruta_doble(pw, nombre):
    nav = pw.chromium.launch(); p = nav.new_context(service_workers='block').new_page(); err = []; p.on('pageerror', lambda e: err.append(str(e)[:80]))
    p.route(lambda u: not u.startswith(URL), lambda route: route.fulfill(status=401, headers=JS, content_type='application/json', body='{}'))
    p.goto(URL + '/#access_token=x.y.z&refresh_token=r'); p.wait_for_timeout(3000)
    ve = p.locator('input[type=email]').count(); caso(nombre, ve == 1 and not err and 'access_token' not in p.url, f'ingreso visible={ve} · errores={err}'); nav.close()


n = 6
with sync_playwright() as pw: ruta_doble(pw, '(s9) la ruta con doble barra no deja la app en blanco')
if not CERT:
    n = 9
    with sync_playwright() as pw:
        por_enlace(pw, '(s6) enlace con credencial: pregunta antes de entrar', confirma=True, espera=P.B)
        por_enlace(pw, '(s7) enlace ajeno con sesión abierta: se queda la que había', previa=R.sesion_de_prueba(), espera=P.A)
        por_enlace(pw, '(s8) vuelta de Google en la misma pestaña: entra directo', ida=True, espera=P.B)
print(f'{n - fallas}/{n}'); sys.exit(1 if fallas else 0)
