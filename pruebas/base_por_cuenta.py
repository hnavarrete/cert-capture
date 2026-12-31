"""Una base local por cuenta y confirmación de la cuenta en «Abrir aparte» (31-dic-2026).
Todo Supabase se intercepta; las cuentas son inventadas y nada sale a la red real.
Casos: (n1) la base común se reparte: lo propio y lo de la demostración pasan, lo ajeno se queda · (n2) mudanza cortada
a la mitad: no duplica ni pierde · (n3) B no ve ni sube lo pendiente de A; A vuelve y se respalda · (n4) en la base
común no se sube lo ajeno · (n5) enlace con código: pregunta antes de entrar; con sesión abierta no lo gasta ·
(n6, n7) mudanza con ficha sin archivo o sin espacio · (n8) sin almacenamiento · (n9) credencial en la dirección ·
(n10) el perfil guardado sin señal es de la cuenta que lo escribió.
Uso: npx vite build && py pruebas/base_por_cuenta.py"""
import json, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright
import respaldo_servidor as R
from respaldo_servidor import Servidor, abrir, abrir_formulario, guardar_con_evidencia, esperar_barra, caso, b64u, FINCA, BASE_CUENTA

COMUN = 'vg-cert-capture'
ID_B = '00000000-0000-4000-8000-00000000000b'
BASE_B = f'{COMUN}-{ID_B}'
A, B = 'prueba@ejemplo.test', 'otra.persona@ejemplo.test'


def sesion_b():
    s = R.sesion_de_prueba()
    s['user'] = {**s['user'], 'id': ID_B, 'email': B}
    s['access_token'] = b64u({'alg': 'HS256', 'typ': 'JWT'}) + '.' + b64u({'sub': ID_B, 'role': 'authenticated', 'aud': 'authenticated',
                                                                         'exp': s['expires_at'], 'email': B}) + '.prueba'
    return s


class Srv(Servidor):
    def __init__(self, *a, **k):
        super().__init__(*a, **k); self.canjes = 0; self.sin_perfil = False; self.registrados = []; self.quien = R.sesion_de_prueba

    def atender(self, route):
        u = route.request.url
        if '/functions/v1/sso-handoff-exchange' in u:
            self.canjes += 1
            s = sesion_b()
            return route.fulfill(status=200, content_type='application/json', headers={'access-control-allow-origin': '*'},
                                 body=json.dumps({'access_token': s['access_token'], 'refresh_token': 'r-b'}))
        if self.sin_perfil and u.split('?')[0].endswith(('/rpc/get_my_profile', '/rpc/ensure_producer_self', '/rpc/upsert_my_profile')):
            if u.endswith('upsert_my_profile'):
                self.registrados.append(json.loads(route.request.post_data)['p_numero_documento'])
            return route.fulfill(status=200, content_type='application/json', body='{"ok": true, "has_profile": false}')
        if '/auth/v1/token' in u and self.quien is sesion_b:   # renovación con el refresh_token de B
            return route.fulfill(status=200, content_type='application/json', body=json.dumps(sesion_b()))
        if '/auth/v1/logout' in u:
            return route.fulfill(status=204, body='')
        if '/auth/v1/user' in u:
            correo_b = b64u({'x': 1}) and (route.request.headers.get('authorization', '').split('.')[1:2] or [''])[0]
            es_b = correo_b == sesion_b()['access_token'].split('.')[1] or self.quien is sesion_b
            return route.fulfill(status=200, content_type='application/json', body=json.dumps((sesion_b if es_b else R.sesion_de_prueba)()['user']))
        return super().atender(route)


# crea la base con el esquema de Dexie v1 (versión 10 en IndexedDB) y le pone filas; las evidencias llevan un archivo
SEMBRAR = """([base, filas, fotos]) => new Promise((ok, mal) => { const q = indexedDB.open(base, 10); q.onerror = () => mal(q.error)
  q.onupgradeneeded = () => { const d = q.result
    const r = d.createObjectStore('cert_responses', { keyPath: '_idb_id', autoIncrement: true })
    for (const i of ['local_id', 'form_key', 'sync_status', 'created_at']) r.createIndex(i, i)
    d.createObjectStore('cert_photos', { keyPath: 'photo_id' }).createIndex('local_id', 'local_id')
    d.createObjectStore('cert_sync_queue', { keyPath: 'queue_id' }).createIndex('local_id', 'local_id') }
  q.onsuccess = () => { const d = q.result, t = d.transaction(['cert_responses', 'cert_photos', 'cert_sync_queue'], 'readwrite')
    for (const f of filas) { t.objectStore('cert_responses').add(f); t.objectStore('cert_sync_queue').put({ queue_id: 'q-' + f.local_id, local_id: f.local_id }) }
    for (const p of fotos) t.objectStore('cert_photos').put({ ...p, blob: new Blob([new TextEncoder().encode('%PDF-1.4 ' + p.photo_id)], { type: 'application/pdf' }), mime: 'application/pdf', sync_status: 'pending' })
    t.oncomplete = () => { d.close(); ok() }; t.onerror = () => mal(t.error) } })"""
CONTRASTE = '''l => l.map(e => { const c = t => t.match(/[\\d.]+/g).map(Number), lum = r => r.slice(0, 3).map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0)
  let f = e; while (f && (c(getComputedStyle(f).backgroundColor)[3] ?? 1) === 0) f = f.parentElement
  const a = lum(c(getComputedStyle(e).color)), b = f ? lum(c(getComputedStyle(f).backgroundColor)) : 1; return +((Math.max(a, b) + .05) / (Math.min(a, b) + .05)).toFixed(1) })'''
LEER = """base => new Promise(async res => { if (!(await indexedDB.databases()).some(d => d.name === base)) return res(null)
  const q = indexedDB.open(base); q.onsuccess = () => { const d = q.result, t = d.transaction(['cert_responses', 'cert_photos', 'cert_sync_queue']), o = {}
    for (const s of ['cert_responses', 'cert_photos', 'cert_sync_queue']) { const g = t.objectStore(s).getAll(); g.onsuccess = () => { o[s] = g.result } }
    t.oncomplete = () => { d.close(); res({ v: o.cert_responses.map(r => r.local_id).sort(), f: o.cert_photos.map(p => p.photo_id + ':' + (p.blob ? p.blob.size : 0)).sort(), q: o.cert_sync_queue.length }) } } })"""


def fila(lid, autor, fotos=(), **k):
    return {'local_id': lid, 'form_key': R.FORM, 'certificacion': 'GLOBALGAP', 'sync_status': 'pending', 'created_at': 1, 'updated_at': 1,
            'company_id': FINCA, 'Email_Usuario': autor, 'data': {'x': lid}, 'fotos': [{'field': 'e', 'photo_id': i} for i in fotos], **k}


def vacia(pw, s, demo=False):
    """Navegador sin sesión, con la app cerrada (página en blanco del mismo origen) para sembrar antes de abrirla."""
    nav, p = abrir(pw, s, sesion=False)
    p.goto(R.APP + 'ayuda/ayuda.json')
    return nav, p


def entrar(p, ses, slug=FINCA):
    p.evaluate("([k, s, slug]) => { localStorage.setItem(k, JSON.stringify(s)); localStorage.setItem('vg_slug', slug) }", [R.CLAVE_SESION, ses, slug])
    p.goto(R.APP); p.locator('header.topbar').wait_for(timeout=15000)


def borrar_base(p, base):
    p.evaluate("b => new Promise(r => { const q = indexedDB.deleteDatabase(b); q.onsuccess = q.onerror = q.onblocked = () => r() })", base)


FILAS = [fila('a-1', A, ['fa1']), fila('a-2', A, ['fa1', 'fb1'], version_de='a-1'), fila('demo-1', 'demo@vg.local'), fila('b-1', B, ['fb1'])]
FOTOS = [{'photo_id': 'fa1', 'local_id': 'a-1', 'field': 'e'}, {'photo_id': 'fb1', 'local_id': 'b-1', 'field': 'e'}]


def n1(pw):
    s = Srv(); nav, p = vacia(pw, s)
    try:
        borrar_base(p, COMUN); p.evaluate(SEMBRAR, [COMUN, FILAS, FOTOS])
        entrar(p, R.sesion_de_prueba()); esperar_barra(p, '3 respaldadas')
        c, a = p.evaluate(LEER, COMUN), p.evaluate(LEER, BASE_CUENTA)
        subidos = sorted(x['local_id'] for x in s.payloads)
        caso('(n1) la base común se reparte', c['v'] == ['b-1'] and c['f'] == ['fb1:12'] and c['q'] == 1 and a['v'] == ['a-1', 'a-2', 'demo-1']
             and a['f'] == ['fa1:12', 'fb1:12'] and subidos == ['a-1', 'a-2', 'demo-1'] and not s.inesperadas,
             f'común={c} · cuenta={a} · subidos={subidos} · inesperadas={s.inesperadas}')
    finally:
        nav.close()


def n2(pw):
    s = Srv(upsert=lambda x, n: 'cortar'); nav, p = vacia(pw, s)
    try:
        borrar_base(p, COMUN); p.evaluate(SEMBRAR, [COMUN, FILAS, FOTOS])
        p.evaluate(SEMBRAR, [BASE_CUENTA, FILAS[:1], FOTOS[:1]])   # quedó copiado a-1 y no se alcanzó a borrar
        entrar(p, R.sesion_de_prueba()); esperar_barra(p, '3 pendientes')
        c, a = p.evaluate(LEER, COMUN), p.evaluate(LEER, BASE_CUENTA)
        caso('(n2) mudanza cortada: termina sin duplicar ni perder', c['v'] == ['b-1'] and a['v'] == ['a-1', 'a-2', 'demo-1'] and a['f'] == ['fa1:12', 'fb1:12'], f'común={c} · cuenta={a}')
        p.reload(); esperar_barra(p, '3 pendientes')
        caso('(n2b) otra entrada no repite nada', p.evaluate(LEER, BASE_CUENTA)['v'] == a['v'], 'igual tras recargar')
    finally:
        nav.close()


def n3(pw):
    s = Srv(upsert=lambda x, n: 'cortar'); nav, p = abrir(pw, s)
    try:
        abrir_formulario(p); guardar_con_evidencia(p); esperar_barra(p, '1 pendiente')
        de_a = p.evaluate(LEER, BASE_CUENTA)
        p.get_by_role('button', name='Salir').click()
        p.get_by_text('sin respaldar').first.wait_for(timeout=20000)
        p.get_by_role('button', name='Salir de todas formas').click()
        p.get_by_text('Explorar en modo demo').wait_for(timeout=15000)
        s.upsert = lambda x, n: (200, '"11111111-1111-4111-8111-%012d"' % n); s.payloads.clear(); s.subidas.clear(); s.quien = sesion_b
        entrar(p, sesion_b()); p.wait_for_timeout(3000)
        barra = R.barra(p)[1]; abrir_formulario(p); p.wait_for_timeout(1000)
        campo = p.get_by_label('Respuesta FV-Smart 03.02').input_value()
        caso('(n3) B, en la misma finca, no ve ni sube lo pendiente de A', not s.payloads and '0 pendientes' in barra and campo != 'cumple'
             and p.evaluate(LEER, BASE_B)['v'] == [] and p.evaluate(LEER, BASE_CUENTA) == de_a, f'subidas de B={len(s.payloads)} · barra «{barra[-60:]}» · campo={campo!r}')
        p.get_by_role('button', name='Salir').click(); p.get_by_text('Explorar en modo demo').wait_for(timeout=15000)
        s.quien = R.sesion_de_prueba
        entrar(p, R.sesion_de_prueba()); esperar_barra(p, '1 respaldada')
        caso('(n3b) A vuelve y lo suyo se respalda', [x['local_id'] for x in s.payloads] == de_a['v'] and len(s.subidas) == 1, f'subidas={len(s.payloads)} · evidencias={len(s.subidas)}')
    finally:
        nav.close()


def n4(pw):
    s = Srv(); nav, p = vacia(pw, s)
    try:
        borrar_base(p, COMUN); p.evaluate(SEMBRAR, [COMUN, FILAS, FOTOS])
        # sin poder abrir la base de la cuenta, la app trabaja en la común y no se lleva lo ajeno
        p.context.add_init_script("""(() => { const o = IDBFactory.prototype.open; IDBFactory.prototype.open = function (n, ...r) {
          if (/^vg-cert-capture-/.test(n)) throw new DOMException('sin espacio (prueba)', 'QuotaExceededError'); return o.call(this, n, ...r) } })()""")
        entrar(p, R.sesion_de_prueba()); p.wait_for_timeout(4000)
        subidos = sorted(x['local_id'] for x in s.payloads)
        caso('(n4) sin base propia: se sigue trabajando y lo ajeno no se sube', subidos == ['a-1', 'a-2', 'demo-1'], f'subidos={subidos}')
    finally:
        nav.close()


def n5(pw):
    s = Srv(); s.quien = sesion_b; nav, p = vacia(pw, s)
    ses = lambda: p.evaluate(f"!!localStorage.getItem('{R.CLAVE_SESION}')")
    try:
        p.goto(R.APP + '?vg_handoff=codigo-1'); p.get_by_text(f'¿Entrar como {B}?').wait_for(timeout=15000)
        limpia, antes = 'vg_handoff' not in p.url, ses()
        R.captura(p, 'n5-confirmar-cuenta.png')
        contraste = p.locator('.login button').evaluate_all(CONTRASTE)
        alto = [round(x.bounding_box()['height']) for x in p.locator('.login button').all()]
        p.get_by_role('button', name='No, usar otra cuenta').click(); p.get_by_text('Explorar en modo demo').wait_for(timeout=15000)
        caso('(n5) enlace: pregunta, y con «No» no entra', limpia and not antes and not ses() and s.canjes == 1 and min(contraste) >= 4.5, f'contraste={contraste} · URL limpia={limpia} · sesión antes={antes} después={ses()} · altos={alto}')
        p.goto(R.APP + '?vg_handoff=codigo-2'); p.get_by_role('button', name='Sí, es mi cuenta').click()
        p.locator('header.topbar').wait_for(timeout=15000)
        caso('(n5b) con «Sí» entra', ses() and s.canjes == 2, f'canjes={s.canjes}')
        p.goto(R.APP + '?vg_handoff=codigo-3&x=1'); p.locator('header.topbar').wait_for(timeout=15000)
        caso('(n5c) con sesión abierta el código no se gasta', s.canjes == 2 and p.url.endswith('?x=1'), f'canjes={s.canjes} · {p.url}')
    finally:
        nav.close()


def n6(pw):
    s = Srv(); nav, p = vacia(pw, s)
    try:
        # la cuenta ya tiene la ficha de la evidencia sin archivo (así llega del servidor); el archivo está en la común
        borrar_base(p, COMUN); p.evaluate(SEMBRAR, [COMUN, FILAS[:1], FOTOS[:1]]); p.evaluate(SEMBRAR, [BASE_CUENTA, [], []])
        p.evaluate("""b => new Promise(ok => { const q = indexedDB.open(b); q.onsuccess = () => { const d = q.result, t = d.transaction('cert_photos', 'readwrite')
          t.objectStore('cert_photos').put({ photo_id: 'fa1', local_id: 'a-1', field: 'e', blob: null, sync_status: 'synced' }); t.oncomplete = () => { d.close(); ok() } } })""", BASE_CUENTA)
        entrar(p, R.sesion_de_prueba()); esperar_barra(p, '1 respaldada')
        c, a = p.evaluate(LEER, COMUN), p.evaluate(LEER, BASE_CUENTA)
        caso('(n6) la ficha sin archivo no traba la mudanza', c['v'] == [] and a['v'] == ['a-1'] and a['f'] == ['fa1:12'] and len(s.payloads) == 1, f'común={c} · cuenta={a}')
    finally:
        nav.close()


def n7(pw):
    s = Srv(); nav, p = vacia(pw, s)
    try:
        borrar_base(p, COMUN); p.evaluate(SEMBRAR, [COMUN, FILAS, FOTOS])
        # equipo lleno: la base de la cuenta abre, pero no deja guardar evidencias
        p.context.add_init_script("""(() => { for (const m of ['add', 'put']) { const o = IDBObjectStore.prototype[m]; IDBObjectStore.prototype[m] = function (...a) {
          if (this.name === 'cert_photos' && /^vg-cert-capture-/.test(this.transaction.db.name) && !window.__hayEspacio) throw new DOMException('lleno (prueba)', 'QuotaExceededError')
          return o.apply(this, a) } } })()""")
        entrar(p, R.sesion_de_prueba()); esperar_barra(p, '3 pendientes')
        dice = R.barra(p)[1]
        p.get_by_role('button', name='Salir').click(); p.get_by_text('sin respaldar').first.wait_for(timeout=20000)
        avisa = p.get_by_role('button', name='Salir de todas formas').is_visible() and min(p.locator('.sheet .tablero button').evaluate_all(CONTRASTE)) >= 4.5
        caso('(n7) equipo lleno: lo que no se pudo traer se cuenta y «Salir» avisa', avisa and not s.payloads and len(p.evaluate(LEER, COMUN)['v']) == 4, f'barra «{dice[-90:]}»')
        p.evaluate('window.__hayEspacio = true'); p.keyboard.press('Escape')
        for n in ('Cancelar', 'Quedarme', 'Seguir aquí', 'Volver'):
            if p.get_by_role('button', name=n).count(): p.get_by_role('button', name=n).first.click(); break
        p.evaluate("window.dispatchEvent(new Event('online'))"); esperar_barra(p, '3 respaldadas')
        caso('(n7b) con espacio se trae y se respalda sin recargar', sorted(x['local_id'] for x in s.payloads) == ['a-1', 'a-2', 'demo-1'] and p.evaluate(LEER, COMUN)['v'] == ['b-1'], f'subidas={len(s.payloads)}')
    finally:
        nav.close()


def n8(pw):
    s = Srv(); nav, p = vacia(pw, s)
    try:
        p.context.add_init_script("IDBFactory.prototype.open = function () { throw new DOMException('bloqueado (prueba)', 'InvalidStateError') }")
        entrar(p, R.sesion_de_prueba())
        caso('(n8) sin almacenamiento local la app no se queda en «Cargando…»', p.locator('header.topbar').is_visible(), 'entró')
        esperar_barra(p, 'No se pudo leer'); _, txt = R.barra(p)
        p.get_by_role('button', name='Salir', exact=True).click(); p.locator('#salida-titulo').wait_for(timeout=15000)
        caso('(n8b) si no se puede leer, nunca dice «0 pendientes» y «Salir» pregunta', '0 pendientes' not in txt and 'sin contar' in txt and 'No se pudo leer' in p.locator('#salida-titulo').inner_text(), txt[-120:])
    finally:
        nav.close()


def n11(pw):
    # lo que falta por subir, siempre a la vista: aviso fijo al bajar, y las auditorías firmadas también cuentan
    s = Srv(); nav, p = vacia(pw, s)
    try:
        entrar(p, R.sesion_de_prueba()); fijo = p.locator('.por-subir-fijo'); limpio = fijo.count()
        abrir_formulario(p); p.context.set_offline(True); guardar_con_evidencia(p); esperar_barra(p, '1 pendiente')
        p.evaluate('window.scrollTo(0, 1e6)'); fijo.wait_for(timeout=15000)
        uno, alto = fijo.inner_text(), round(fijo.bounding_box()['height'])
        p.evaluate('''n => new Promise((ok, mal) => { const q = indexedDB.open(n, 10); q.onerror = mal; q.onupgradeneeded = () => q.result.createObjectStore('auditorias', { keyPath: 'id' }).createIndex('estado_local', 'estado_local')
          q.onsuccess = () => { const t = q.result.transaction('auditorias', 'readwrite'); t.objectStore('auditorias').put({ id: 'x', estado_local: 'por_enviar', fecha_plan: '2026-12-31' }); t.oncomplete = () => { q.result.close(); ok() } } })''', 'vg-cert-qms-' + R.sesion_de_prueba()['user']['id'])
        p.evaluate("window.dispatchEvent(new Event('online'))"); p.wait_for_function("document.querySelector('.por-subir-fijo')?.innerText.includes('2 por subir')", timeout=15000)
        p.screenshot(path=f'{R.AQUI}/pruebas/capturas/n11-por-subir.png')
        fijo.click(); p.wait_for_timeout(500); sin = fijo.count(); _, txt = R.barra(p)
        p.get_by_role('button', name='Salir', exact=True).click(); p.locator('#salida-titulo').wait_for(timeout=20000); tit = p.locator('#salida-titulo').inner_text()
        caso('(n11) lo que falta por subir acompaña al bajar y suma las auditorías firmadas', limpio == 0 and '1 por subir' in uno and alto >= 56 and sin == 0 and '1 por enviar' in txt and '1 versión y 1 auditoría firmada' in tit,
             f'«{uno.strip()}» · alto={alto} · barra «{txt[-70:]}» · salir «{tit}»')
    finally:
        nav.close()


def n9(pw):
    s = Srv(); s.quien = sesion_b; nav, p = vacia(pw, s)
    de = lambda: p.evaluate(f"JSON.parse(localStorage.getItem('{R.CLAVE_SESION}') || 'null')?.user?.email || null")
    b = sesion_b(); hash_ = f"#access_token={b['access_token']}&refresh_token=r-b&expires_in=3600&expires_at={b['expires_at']}&token_type=bearer&type=magiclink"
    try:
        p.goto(R.APP + '?m=1' + hash_); p.get_by_text(f'¿Entrar como {B}?').wait_for(timeout=15000)
        limpia, antes = 'access_token' not in p.url, de()
        p.get_by_role('button', name='No, usar otra cuenta').click(); p.get_by_text('Explorar en modo demo').wait_for(timeout=15000)
        caso('(n9) credencial en la dirección: pregunta, y con «No» no entra', limpia and antes is None and de() is None, f'limpia={limpia} · antes={antes} · después={de()}')
        p.goto(R.APP + '?m=2' + hash_); p.get_by_role('button', name='Sí, es mi cuenta').click(); p.locator('header.topbar').wait_for(timeout=15000)
        caso('(n9b) el enlace del correo, confirmado, entra', de() == B, f'{de()}')
        s.quien = R.sesion_de_prueba; entrar(p, R.sesion_de_prueba())
        p.goto(R.APP + '?m=3' + hash_); p.locator('header.topbar').wait_for(timeout=15000); p.wait_for_timeout(1500)
        caso('(n9c) con una cuenta abierta el enlace no la reemplaza', de() == A and 'access_token' not in p.url, f'{de()}')
        # por ? y con el parámetro repetido: la librería los lee, así que también se apartan
        for i, dire in enumerate((f'?m=q&{hash_[1:]}', f'?m=r#access_token=&{hash_[1:]}')):
            p.goto(R.APP + dire); p.locator('header.topbar').wait_for(timeout=15000); p.wait_for_timeout(1500)
            caso(f'(n9e{i + 1}) credencial por otra vía de la dirección: no reemplaza', de() == A and 'access_token' not in p.url, f'{de()} · {p.url}')
        # marca sobrante de un intento abandonado: se gasta en la carga siguiente
        p.evaluate("sessionStorage.setItem('vg_ida_oauth', String(Date.now()))"); p.goto(R.APP + '?m=s'); p.locator('header.topbar').wait_for(timeout=15000)
        p.goto(R.APP + '?m=t' + hash_); p.locator('header.topbar').wait_for(timeout=15000); p.wait_for_timeout(1500)
        caso('(n9f) la marca de un intento abandonado no sirve después', de() == A, f'{de()}')
        # token falso y vencido con el correo de A + refresh_token de B: se pregunta por B, que es quien entraría
        p.evaluate('localStorage.clear()'); s.quien = sesion_b
        falso = b64u({'alg': 'HS256', 'typ': 'JWT'}) + '.' + b64u({'sub': 'x', 'exp': 1000, 'email': A}) + '.falso'
        p.goto(R.APP + f'?m=u#access_token={falso}&refresh_token=r-b&expires_in=3600&token_type=bearer'); p.wait_for_timeout(3000)
        caso('(n9g) correo falsificado en el token: no se muestra', p.get_by_text(f'¿Entrar como {A}?').count() == 0 and de() is None, f'pregunta por B={p.get_by_text(f"¿Entrar como {B}?").count()}')
        p.evaluate('localStorage.clear()'); p.goto(R.APP + '?m=4'); p.get_by_text('Explorar en modo demo').wait_for(timeout=15000)
        s.quien = sesion_b; p.evaluate("sessionStorage.setItem('vg_ida_oauth', String(Date.now()))")   # la pone el botón de Google
        p.goto(R.APP + '?m=5' + hash_); p.locator('header.topbar').wait_for(timeout=15000)
        caso('(n9d) la vuelta de Google entra directo y la marca vale una vez', de() == B and p.evaluate("sessionStorage.getItem('vg_ida_oauth')") is None, f'{de()}')
    finally:
        nav.close()


def n10(pw):
    s = Srv(); s.sin_perfil = True; nav, p = vacia(pw, s)
    pend = {'tipo': 'cedula', 'ident': '0000000000', 'nombre': 'N', 'apellido': 'A', 'cargo': '', 'telefono': '', 'consent': True}
    try:
        for cuenta, debe in ((B, []), (None, []), (A, ['0000000000'])):
            s.registrados.clear()
            p.evaluate("([d, k, v]) => { localStorage.setItem('vg_perfil_pendiente', JSON.stringify(d)); localStorage.setItem(k, v); localStorage.setItem('vg_slug', 'f') }",
                       [{**pend, **({'cuenta': cuenta} if cuenta else {})}, R.CLAVE_SESION, json.dumps(R.sesion_de_prueba())])
            p.goto(R.APP); p.wait_for_timeout(3500)
            hay = p.evaluate("!!localStorage.getItem('vg_perfil_pendiente')"); formulario = p.get_by_text('Tu perfil de productor').count() > 0
            escrito = p.locator('input').evaluate_all("l => l.some(i => i.value === '0000000000')")
            caso(f'(n10) perfil guardado por {cuenta or "nadie anotado"}: se registra solo si es de esta cuenta',
                 s.registrados == debe and not hay and formulario == (not debe) and not escrito, f'registrados={len(s.registrados)} · queda={hay} · formulario vacío={formulario and not escrito}')
    finally:
        nav.close()


if __name__ == '__main__':
    prev = subprocess.Popen(f'npx vite preview --port {R.PUERTO} --strictPort', cwd=R.AQUI, shell=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(R.APP, timeout=1); break
            except Exception:
                time.sleep(0.5)
        with sync_playwright() as pw:
            for f in (n1, n2, n3, n4, n5, n6, n7, n8, n9, n10, n11):
                try:
                    f(pw)
                except Exception as e:
                    caso(f.__name__, False, f'excepción: {str(e)[:500]}')
    finally:
        subprocess.run(f'taskkill /F /T /PID {prev.pid}', shell=True, capture_output=True)
    malos = [r for r in R.RESULTADOS if not r[1]]
    print(f'{len(R.RESULTADOS) - len(malos)}/{len(R.RESULTADOS)}'); sys.exit(1 if malos else 0)
