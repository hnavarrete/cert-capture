"""Cambiar de cuenta con un envío EN CAMINO (encargo de #01, 31-dic-2026; el fallo lo encontró #18 en Forestal).
La cuenta A deja un envío frenado en el servidor, toca Salir, entra B en el mismo equipo SIN recargar la página y el
servidor contesta entonces. Nada de A puede salir con la llave de B, ni lo de B guardarse en la base de A.
Casos: (c1) respuestas: dos versiones y una evidencia · (c2) evidencia frenada a mitad · (c3) perfil guardado sin señal:
la cédula de A no va al perfil de B · (c4) formulario del perfil abierto al cambiar de cuenta · (c5) auditorías firmadas · (c5b) servidor caído ·
(c6) lista de auditorías: la de B no entra en la base de A.
Uso: npx vite build && py pruebas/cambio_de_cuenta.py"""
import base64, json, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright
import respaldo_servidor as R
import base_por_cuenta as P
from respaldo_servidor import abrir, caso, FINCA, BASE_CUENTA

A, B = P.A, P.B
ID_A = R.sesion_de_prueba()['user']['id']


def quien(req):
    """Con la llave de quién salió la petición."""
    t = req.headers.get('authorization', '').replace('Bearer ', '').split('.')
    try:
        return json.loads(base64.urlsafe_b64decode(t[1] + '=' * (-len(t[1]) % 4))).get('email')
    except Exception:
        return 'sin sesión'


class Freno(P.Srv):
    """Frena la PRIMERA petición cuya dirección contenga `frenar`; `soltar()` la contesta después."""
    def __init__(self, frenar, **k):
        super().__init__(**k); self.frenar = frenar; self.frenada = None; self.vistas = []; self.asignadas = {}

    def atender(self, route):
        u = route.request.url.split('?')[0]
        if route.request.method != 'OPTIONS' and ('/rpc/' in u or '/object/' in u):
            self.vistas.append((u.split('/v1/')[1], quien(route.request), route.request.post_data if '/rpc/' in u else None))
        if self.frenar and self.frenar in u and self.frenada is None and route.request.method != 'OPTIONS':
            self.frenada = route; return
        return self.contestar(route)

    def contestar(self, route):
        u = route.request.url.split('?')[0]
        js = lambda c: route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'}, body=json.dumps(c))
        if u.endswith('/cert_qms_mis_inspecciones'):
            return js(self.asignadas.get(quien(route.request), []))
        if u.endswith('/cert_qms_enviar_inspeccion'):
            return js({'pct_major': 1, 'pct_minor': 1})
        return super().atender(route)

    def soltar(self):
        r, self.frenada = self.frenada, False
        self.contestar(r)

    def llaves(self, trozo):
        return [q for (u, q, _) in self.vistas if trozo in u]


def hasta(p, cond, que, ms=20000):
    fin = time.time() + ms / 1000
    while time.time() < fin:
        if cond(): return
        p.wait_for_timeout(100)
    raise Exception('no llegó: ' + que)


def cambiar_a_b(p, s):
    """Salir y entrar con B por la pantalla de ingreso, en la MISMA página (sin recargar)."""
    p.evaluate("window.__misma = true")
    p.get_by_role('button', name='Salir', exact=True).first.click()
    demo = p.get_by_text('Explorar en modo demo'); forzar = p.get_by_role('button', name='Salir de todas formas')
    demo.or_(forzar).first.wait_for(timeout=25000)
    if forzar.count(): forzar.click()
    demo.wait_for(timeout=15000)
    s.quien = P.sesion_b
    p.locator('input[type=email]').first.fill(B)
    if not p.locator('input[type=password]').count(): p.get_by_text('contraseña', exact=False).first.click()
    p.locator('input[type=password]').first.fill('Clave-de-prueba-1')
    p.locator('input[type=password]').first.press('Enter')
    hasta(p, lambda: any(q == B for (_, q, _) in s.vistas), 'B adentro')
    p.wait_for_timeout(1500)
    if not p.evaluate("window.__misma === true"): raise Exception('la página se recargó: la prueba no vale')


def c1(pw):
    s = Freno('/rpc/cert_upsert_response'); nav, p = P.vacia(pw, s)
    try:
        p.evaluate(P.SEMBRAR, [BASE_CUENTA, [P.fila('a-1', A, ['fa1']), P.fila('a-2', A, ['fa1'], version_de='a-1')], P.FOTOS[:1]])
        P.entrar(p, R.sesion_de_prueba()); hasta(p, lambda: s.frenada, 'el envío frenado')
        cambiar_a_b(p, s); s.soltar(); p.wait_for_timeout(4000)
        ll = s.llaves('cert_upsert_response') + s.llaves('object/cert-evidencias')
        caso('(c1) respuestas de A con el envío en camino: nada sale con la llave de B', ll and set(ll) == {A} and p.evaluate(P.LEER, P.BASE_B)['v'] == [], f'llaves={ll}')
    finally: nav.close()


def c2(pw):
    s = Freno('/object/cert-evidencias'); nav, p = P.vacia(pw, s)
    try:
        p.evaluate(P.SEMBRAR, [BASE_CUENTA, [P.fila('a-1', A, ['fa1', 'fa2'])], [P.FOTOS[0], {'photo_id': 'fa2', 'local_id': 'a-1', 'field': 'e2'}]])
        P.entrar(p, R.sesion_de_prueba()); hasta(p, lambda: s.frenada, 'la evidencia frenada')
        cambiar_a_b(p, s); s.soltar(); p.wait_for_timeout(4000)
        ll = s.llaves('object/cert-evidencias') + s.llaves('cert_upsert_response')
        caso('(c2) evidencia de A a medio subir: el resto sigue con la llave de A', len(ll) >= 1 and set(ll) == {A}, f'llaves={ll}')
    finally: nav.close()


PERFIL = {'tipo': 'cedula', 'ident': '0000000000', 'nombre': 'N', 'apellido': 'A', 'cargo': 'c', 'telefono': '', 'consent': True}


def c3(pw):
    s = Freno('/rpc/ensure_producer_self'); s.sin_perfil = True; nav, p = P.vacia(pw, s)
    try:
        p.evaluate("d => localStorage.setItem('vg_perfil_pendiente', JSON.stringify(d))", {**PERFIL, 'cuenta': A})
        P.entrar(p, R.sesion_de_prueba()); hasta(p, lambda: s.frenada, 'el registro frenado')
        cambiar_a_b(p, s); s.soltar(); p.wait_for_timeout(3000)
        ll = s.llaves('upsert_my_profile')
        caso('(c3) el perfil guardado sin señal de A no se escribe en el de B', B not in ll, f'perfil escrito con la llave de {ll}')
    finally: nav.close()


def c4(pw):
    # el formulario del perfil quedó abierto y otra pestaña cambió de cuenta: la sesión guardada ya es de B
    s = Freno(None); s.sin_perfil = True; nav, p = P.vacia(pw, s)
    try:
        p.evaluate("([k, v]) => { localStorage.setItem(k, v); localStorage.setItem('vg_slug', 'f') }", [R.CLAVE_SESION, json.dumps(R.sesion_de_prueba())])
        p.goto(R.APP); p.get_by_text('Tu perfil de productor').wait_for(timeout=15000)
        campos = p.locator('.login input:not([type=checkbox])')
        for i in range(campos.count()): campos.nth(i).fill('0000000000' if i == 0 else 'dato')
        p.locator('.login input[type=checkbox]').first.check()
        p.evaluate("([k, v]) => localStorage.setItem(k, v)", [R.CLAVE_SESION, json.dumps(P.sesion_b())])
        p.get_by_role('button', name='Guardar mi perfil').click(); p.wait_for_timeout(2500)
        ll = s.llaves('upsert_my_profile'); dice = p.get_by_text('es de otra cuenta').count()
        caso('(c4) el formulario abierto por A no se guarda en la cuenta de B, y se dice', not ll and dice == 1, f'perfil escrito con la llave de {ll} · aviso={dice}')
    finally: nav.close()


def c5b(pw):
    # el servidor contesta 503: no es un rechazo; lo firmado sigue esperando, sin error ni «Corregir y volver a firmar»
    s = Freno(None); nav, p = P.vacia(pw, s); s.caido = True
    orig = s.contestar
    def contestar(route):
        if route.request.url.endswith('/cert_qms_enviar_inspeccion') and s.caido:
            return route.fulfill(status=503, content_type='application/json', headers={'access-control-allow-origin': '*'}, body='{"message":"Service Unavailable"}')
        return orig(route)
    s.contestar = contestar
    try:
        p.evaluate(SEMBRAR_AUD, ['vg-cert-qms-' + ID_A, [aud('a1')]])
        P.entrar(p, R.sesion_de_prueba()); p.get_by_role('button', name='Mis auditorías').click(); p.get_by_text('Firmada, sin enviar').wait_for(timeout=15000); p.wait_for_timeout(1500)
        p.get_by_role('button', name='Enviar 1 firmada').click(); p.get_by_text('El servidor no responde').wait_for(timeout=10000)
        rechazo = p.get_by_text('El servidor no la aceptó').count(); s.caido = False
        p.get_by_role('button', name='Enviar 1 firmada').click(); p.get_by_text('Informe enviado').wait_for(timeout=10000)
        caso('(c5b) servidor caído (503): la auditoría firmada espera y después sale', rechazo == 0, f'avisos de rechazo={rechazo}')
    finally: nav.close()


SEMBRAR_AUD = '''([n, l]) => new Promise((ok, mal) => { const q = indexedDB.open(n, 10); q.onerror = mal; q.onupgradeneeded = () => { const t = q.result.createObjectStore('auditorias', { keyPath: 'id' }); t.createIndex('estado_local', 'estado_local'); t.createIndex('fecha_plan', 'fecha_plan') }
          q.onsuccess = () => { const t = q.result.transaction('auditorias', 'readwrite'); l.forEach(x => t.objectStore('auditorias').put(x)); t.oncomplete = () => { q.result.close(); ok() } } })'''
aud = lambda i: {'id': i, 'estado_local': 'por_enviar', 'fecha_plan': '2026-12-31', 'socio_nombre': 'Socio ' + i, 'client_slug': FINCA, 'resultados': {}, 'inicio': '2026-12-31T10:00:00Z', 'fin': '2026-12-31T11:00:00Z'}


def c5(pw):
    s = Freno('/rpc/cert_qms_enviar_inspeccion'); nav, p = P.vacia(pw, s)
    s.asignadas = {A: [], B: [{'id': 'de-b', 'client_slug': FINCA, 'fecha_plan': '2026-12-31', 'socio_nombre': 'Socio de B', 'socio_identificacion': '0', 'productos': [], 'sitios': []}]}
    try:
        p.evaluate(SEMBRAR_AUD, ['vg-cert-qms-' + ID_A, [aud('a1'), aud('a2')]])
        P.entrar(p, R.sesion_de_prueba())
        p.get_by_role('button', name='Mis auditorías').click(); hasta(p, lambda: s.frenada, 'la auditoría frenada')
        p.get_by_role('button', name='Cerrar').first.click()
        cambiar_a_b(p, s); s.soltar(); p.wait_for_timeout(3000)
        ll = s.llaves('cert_qms_enviar_inspeccion')
        caso('(c5) auditorías firmadas de A: ninguna sale con la llave de B', ll and set(ll) == {A}, f'llaves={ll}')
    finally: nav.close()


def c6(pw):
    s = Freno(None); nav, p = P.vacia(pw, s)
    s.asignadas = {A: [], B: [{'id': 'de-b', 'client_slug': FINCA, 'fecha_plan': '2026-12-31', 'socio_nombre': 'Socio de B', 'socio_identificacion': '0', 'productos': [], 'sitios': []}]}
    try:
        # otra pestaña del mismo navegador cambió de cuenta: la sesión guardada ya es de B y esta pantalla sigue siendo de A
        s.asignadas[A] = [{**s.asignadas[B][0], 'id': 'de-a', 'socio_nombre': 'Socio de A'}]
        P.entrar(p, R.sesion_de_prueba()); p.get_by_role('button', name='Mis auditorías').click()
        p.get_by_text('Socio de A').wait_for(timeout=15000)
        p.evaluate("([k, v]) => localStorage.setItem(k, v)", [R.CLAVE_SESION, json.dumps(P.sesion_b())])
        p.get_by_role('button', name='Actualizar la lista').click(); p.wait_for_timeout(2500)
        en_a = p.evaluate('''n => new Promise(ok => { const q = indexedDB.open(n); q.onsuccess = () => { const g = q.result.transaction('auditorias').objectStore('auditorias').getAllKeys(); g.onsuccess = () => { q.result.close(); ok(g.result) } } })''', 'vg-cert-qms-' + ID_A)
        caso('(c6) la lista de auditorías de B no entra en la base de A, ni borra lo de A', en_a == ['de-a'], f'base de A={en_a}')
    finally: nav.close()


if __name__ == '__main__':
    prev = subprocess.Popen(f'npx vite preview --port {R.PUERTO} --strictPort', cwd=R.AQUI, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            try: urllib.request.urlopen(R.APP, timeout=1); break
            except Exception: time.sleep(0.5)
        with sync_playwright() as pw:
            for f in (c1, c2, c3, c4, c5, c5b, c6):
                try: f(pw)
                except Exception as e: caso(f.__name__, False, f'excepción: {str(e)[:400]}')
    finally:
        subprocess.run(f'taskkill /F /T /PID {prev.pid}', shell=True, capture_output=True)
    malos = [r for r in R.RESULTADOS if not r[1]]
    print(f'{len(R.RESULTADOS) - len(malos)}/{len(R.RESULTADOS)}'); sys.exit(1 if malos else 0)
