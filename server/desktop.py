"""PC navigation helper. Reads one JSON request per line, writes one JSON answer per line.
Input goes through the desktop's remote-control portal, so the system itself asks the user first and shows that control is active."""
import base64, io, json, os, shutil, subprocess, sys, tempfile, uuid
import dbus, gi
from dbus.mainloop.glib import DBusGMainLoop
gi.require_version('Atspi', '2.0')
from gi.repository import Atspi, GLib
from PIL import Image, ImageDraw

DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
portal = bus.get_object('org.freedesktop.portal.Desktop', '/org/freedesktop/portal/desktop')
remote = dbus.Interface(portal, 'org.freedesktop.portal.RemoteDesktop')
cast = dbus.Interface(portal, 'org.freedesktop.portal.ScreenCast')
state = {'session': None, 'stream': None, 'size': None, 'pos': (0, 0), 'a11y': None}
elements = {}
UINT = dbus.UInt32

def portal_call(fn, *args, options=None, timeout=120):
    token = 'alcove' + uuid.uuid4().hex
    path = '/org/freedesktop/portal/desktop/request/%s/%s' % (bus.get_unique_name()[1:].replace('.', '_'), token)
    loop, box = GLib.MainLoop(), {}
    def answer(code, results): box['r'] = (int(code), results); loop.quit()
    match = bus.add_signal_receiver(answer, 'Response', 'org.freedesktop.portal.Request', path=path)
    timer = GLib.timeout_add_seconds(timeout, loop.quit)
    try:
        fn(*args, dbus.Dictionary({'handle_token': token, **(options or {})}, signature='sv'))
        if 'r' not in box: loop.run()
    finally:
        match.remove(); GLib.source_remove(timer) if 'r' in box else None
    if 'r' not in box: raise RuntimeError('Nobody answered the screen control question.')
    if box['r'][0] != 0: raise RuntimeError('Screen control was not allowed.')
    return box['r'][1]

def a11y(value):
    props = dbus.Interface(bus.get_object('org.a11y.Bus', '/org/a11y/bus'), 'org.freedesktop.DBus.Properties')
    old = bool(props.Get('org.a11y.Status', 'IsEnabled')); props.Set('org.a11y.Status', 'IsEnabled', dbus.Boolean(value, variant_level=1)); return old

def start(_):
    if state['session']: return {'ok': True}
    s = portal_call(remote.CreateSession, options={'session_handle_token': 'alcove' + uuid.uuid4().hex})['session_handle']
    portal_call(remote.SelectDevices, dbus.ObjectPath(s), options={'types': UINT(3)})
    portal_call(cast.SelectSources, dbus.ObjectPath(s), options={'types': UINT(1), 'multiple': False})
    r = portal_call(remote.Start, dbus.ObjectPath(s), '')
    node, props = r['streams'][0]
    state.update(session=dbus.ObjectPath(s), stream=UINT(node), size=tuple(int(x) for x in props['size']), pos=tuple(int(x) for x in props.get('position', (0, 0))))
    # The user can end control from the system's own indicator. That must end everything, not only the mouse.
    bus.add_signal_receiver(lambda *_a: main.quit(), 'Closed', 'org.freedesktop.portal.Session', path=s)
    state['a11y'] = a11y(True)
    return {'ok': True}

def stop(_):
    if state['session']:
        try: dbus.Interface(bus.get_object('org.freedesktop.portal.Desktop', state['session']), 'org.freedesktop.portal.Session').Close()
        except dbus.DBusException: pass
    if state['a11y'] is False: a11y(False)
    state.update(session=None, stream=None, a11y=None); return {'ok': True}

def need():
    if not state['session']: raise RuntimeError('Screen control is not active.')

def shot():
    need(); fd, f = tempfile.mkstemp(suffix='.png'); os.close(fd)
    try:
        if shutil.which('spectacle'): subprocess.run(['spectacle', '-b', '-n', '-f', '-o', f], check=True, timeout=20, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else: # any other desktop: one frame from the stream the user shared
            fd2 = cast.OpenPipeWireRemote(state['session'], dbus.Dictionary({}, signature='sv')).take()
            try: subprocess.run(['gst-launch-1.0', '-q', 'pipewiresrc', 'fd=%d' % fd2, 'path=%d' % state['stream'], 'num-buffers=1', '!', 'videoconvert', '!', 'pngenc', '!', 'filesink', 'location=' + f], check=True, timeout=20, pass_fds=[fd2], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            finally: os.close(fd2)
            return Image.open(f).convert('RGB')
        im = Image.open(f).convert('RGB'); im.load()
        (x, y), (w, h) = state['pos'], state['size']
        return im.crop((x, y, x + w, y + h)) if im.width >= x + w and im.height >= y + h else im # only the screen the user shared
    finally: os.unlink(f)

def jpeg(im):
    b = io.BytesIO(); im.save(b, 'JPEG', quality=78); return {'jpeg': base64.b64encode(b.getvalue()).decode()}

def screenshot(_):
    im = shot(); im.thumbnail((1280, 1280)); return jpeg(im)

def peek(q):
    im = shot(); x, y = (max(0, min(1000, float(q[k]))) / 1000 * (n - 1) for k, n in (('x', im.width), ('y', im.height)))
    d = ImageDraw.Draw(im); d.ellipse((x - 16, y - 16, x + 16, y + 16), outline=(255, 0, 90), width=4)
    return jpeg(im.crop((int(max(0, x - 260)), int(max(0, y - 150)), int(min(im.width, x + 260)), int(min(im.height, y + 150)))))

def label(q):
    need(); e = elements.get(int(q['element']))
    if not e: raise RuntimeError('There is no element with that number. Call desktop_read again.')
    app = e.get_application(); return {'text': '%s "%s" in %s' % (e.get_role_name(), (e.get_name() or '').strip()[:120], app.get_name() if app else 'an unknown app')}

def active_window():
    desk = Atspi.get_desktop(0)
    for i in range(desk.get_child_count()):
        app = desk.get_child_at_index(i)
        if not app: continue
        for j in range(min(app.get_child_count(), 30)):
            w = app.get_child_at_index(j)
            if w and w.get_state_set().contains(Atspi.StateType.ACTIVE): return app, w
    return None, None

def secret_focused():
    _, w = active_window()
    stack, n = [w] if w else [], 0
    while stack and n < 3000:
        e = stack.pop(); n += 1
        try:
            if e.get_role() == Atspi.Role.PASSWORD_TEXT: return True
            stack += [c for c in (e.get_child_at_index(i) for i in range(min(e.get_child_count(), 150))) if c]
        except GLib.Error: continue
    return False

def read(_):
    need(); elements.clear(); app, w = active_window()
    if not w: return {'text': 'The active window does not describe its controls. Use desktop_screenshot instead.'}
    out, stack, n = [], [w], 0
    while stack and n < 3000 and len(out) < 100:
        e = stack.pop(); n += 1
        try:
            st = e.get_state_set()
            if st.contains(Atspi.StateType.SHOWING) or e is w:
                a, name = e.get_action_iface(), (e.get_name() or '').strip().replace('\n', ' ')[:80]
                if a and a.get_n_actions() and name:
                    i = len(out) + 1; elements[i] = e; out.append('[%d] %s "%s"' % (i, e.get_role_name(), name))
                stack += [c for c in reversed([e.get_child_at_index(k) for k in range(min(e.get_child_count(), 150))]) if c]
        except GLib.Error: continue
    return {'text': 'Active window: %s, "%s"\n%s' % (app.get_name(), w.get_name(), '\n'.join(out) or '(no named controls)')}

def press(q):
    need(); e = elements.get(int(q['element']))
    if not e: raise RuntimeError('There is no element with that number. Call desktop_read again.')
    e.get_action_iface().do_action(0); return {'ok': True}

def move(q):
    x, y = float(q['x']), float(q['y'])
    if not (0 <= x <= 1000 and 0 <= y <= 1000): raise RuntimeError('x and y go from 0 to 1000.')
    remote.NotifyPointerMotionAbsolute(state['session'], dbus.Dictionary({}, signature='sv'), state['stream'], x / 1000 * (state['size'][0] - 1), y / 1000 * (state['size'][1] - 1))

def click(q):
    need(); move(q); o = dbus.Dictionary({}, signature='sv')
    b = dbus.Int32({'left': 0x110, 'right': 0x111, 'middle': 0x112}[q.get('button') or 'left'])
    for _i in range(2 if q.get('double') else 1):
        remote.NotifyPointerButton(state['session'], o, b, UINT(1)); remote.NotifyPointerButton(state['session'], o, b, UINT(0))
    return {'ok': True}

def scroll(q):
    need(); move(q)
    remote.NotifyPointerAxisDiscrete(state['session'], dbus.Dictionary({}, signature='sv'), UINT(0), dbus.Int32(max(-20, min(20, int(q.get('steps', 3)))))); return {'ok': True}

KEYS = dict(enter=0xff0d, tab=0xff09, escape=0xff1b, backspace=0xff08, delete=0xffff, home=0xff50, end=0xff57, left=0xff51, up=0xff52, right=0xff53, down=0xff54,
            pageup=0xff55, pagedown=0xff56, space=0x20, ctrl=0xffe3, shift=0xffe1, alt=0xffe9, super=0xffeb, **{'f%d' % i: 0xffbd + i for i in range(1, 13)})
def sym(k):
    if k.lower() in KEYS: return KEYS[k.lower()]
    if len(k) != 1: raise RuntimeError('Unknown key "%s".' % k)
    c = ord(k); return c if c < 0x100 else 0x01000000 + c
def send(s, down): remote.NotifyKeyboardKeysym(state['session'], dbus.Dictionary({}, signature='sv'), dbus.Int32(s), UINT(1 if down else 0))

def type_(q):
    need()
    if secret_focused(): raise RuntimeError('A password field is on screen. Call hand_over so the user can sign in.')
    for ch in str(q['text'])[:2000]:
        s = KEYS['enter'] if ch == '\n' else KEYS['tab'] if ch == '\t' else sym(ch)
        send(s, True); send(s, False); GLib.usleep(4000)
    return {'ok': True}

def key(q):
    need(); ks = [sym(k.strip()) for k in str(q['keys']).split('+')]
    if secret_focused() and len(ks) == 1 and ks[0] < 0xff00: raise RuntimeError('A password field is on screen. Call hand_over so the user can sign in.')
    for k in ks: send(k, True)
    for k in reversed(ks): send(k, False)
    return {'ok': True}

OPS = dict(start=start, screenshot=screenshot, peek=peek, label=label, read=read, press=press, click=click, scroll=scroll, type=type_, key=key)
main = GLib.MainLoop()
def request(source, _condition):
    line = source.readline()
    if not line: main.quit(); return False
    q = json.loads(line)
    try: r = OPS[q['op']](q)
    except Exception as e: r = {'error': str(e) or type(e).__name__}
    print(json.dumps({'id': q['id'], **r}), flush=True)
    return True
if __name__ == '__main__':
    GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, request)
    try: main.run()
    finally: stop({})
