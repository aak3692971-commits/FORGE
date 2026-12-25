"""
Checks the new stream screen (assets/web/index.html) in a real browser engine with a stand-in for the phone app (Forge).
Run:  python3 test/stream_screen_check.py        (needs: pip install playwright, and its Chromium)
It proves the screen logic only. It does NOT prove WebRTC video, sound or the Kotlin code on a real phone.
"""
import asyncio, json, pathlib, sys
from playwright.async_api import async_playwright

HTML = pathlib.Path(__file__).resolve().parent.parent / 'app/src/main/assets/web/index.html'
LAYOUT = {"layout": {"id": "layout_action", "name": "x", "genre": "action", "version": 1, "controls": [
    {"id": "a", "type": "button", "action": "A", "label": "A", "x": .8, "y": .6, "width": .1, "height": .15, "opacity": .8, "z": 1},
    {"id": "lstick", "type": "stick", "action": "LeftStick", "label": "L", "x": .05, "y": .5, "width": .2, "height": .35, "opacity": .8, "z": 1},
    {"id": "dpad", "type": "dpad", "action": "move", "label": "D", "x": .3, "y": .5, "width": .2, "height": .35, "opacity": .8, "z": 1}]}, "style": "xbox"}

INIT = """
window.__calls = [];
const rec = (n) => (...a) => { window.__calls.push([n, ...a]); };
window.Forge = { ready: rec('ready'), refresh: rec('refresh'), version: () => 'test', pair: rec('pair'), pairPin: rec('pairPin'),
  stopStream: rec('stopStream'), play: rec('play'), streamLog: rec('streamLog'), setStreaming: rec('setStreaming'),
  copyLog: (t) => { window.__copied = t; window.__calls.push(['copyLog']); return true; },
  controlLayout: () => JSON.stringify(%s) };
window.__sent = [];
window.__fakeChannel = { label: 'forge-input-v1', readyState: 'open', bufferedAmount: 0, send(t) { window.__sent.push(JSON.parse(t).event); }, close() {} };
""" % json.dumps(LAYOUT)

failures = []
def check(name, ok, extra=''):
    print(('PASS  ' if ok else 'FAIL  ') + name + (('  ' + str(extra)) if extra and not ok else ''))
    if not ok: failures.append(name)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await b.new_page(viewport={'width': 900, 'height': 400})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.add_init_script(INIT)
        await page.goto(HTML.as_uri())
        calls = lambda: page.evaluate('window.__calls')
        sent = lambda: page.evaluate('window.__sent')

        # PIN-only pairing
        await page.click('#gear')
        await page.fill('#pin', '123456'); await page.click('#pair')
        check('PIN only calls pairPin', ['pairPin', '123456'] in await calls())
        await page.fill('#link', 'forge://pair?x=1'); await page.click('#pair')
        check('link still calls pair', any(c[0] == 'pair' for c in await calls()))

        # open the stream screen and fake a playing stream
        await page.evaluate("selected={id:'g1',title:'Game'}; startPlay(selected)")
        check('play asks the app to launch', ['play', 'g1'] in await calls())
        await page.evaluate("Input.attach(window.__fakeChannel); document.getElementById('load').style.display='none'; setPlaying(true)")
        check('app told streaming started', ['setStreaming', True] in await calls())
        check('touch controls drawn', await page.evaluate("document.querySelectorAll('#pad .ctl').length") == 3)

        # press and release button A with the mouse
        box = await page.evaluate("(()=>{const r=document.querySelector('.ctl.button').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()")
        await page.mouse.move(*box); await page.mouse.down()
        ev = await sent()
        check('button down sent', len(ev) == 1 and ev[0]['kind'] == 'gamepad-button' and ev[0]['action'] == 'down' and ev[0]['code'] == 'A', ev)
        await page.mouse.up()
        ev = await sent()
        check('button up sent', len(ev) == 2 and ev[1]['action'] == 'up' and ev[1]['code'] == 'A', ev)
        check('sequence increases', ev[1]['sequence'] > ev[0]['sequence'])

        # held button is released when the app goes to the background
        await page.mouse.down()
        await page.evaluate("onBackground()")
        ev = await sent()
        check('background releases held button', ev[-1]['action'] == 'up' and ev[-1]['code'] == 'A', ev[-2:])
        await page.mouse.up()
        n = len(await sent())
        check('no second release afterwards', n == len(await sent()))

        # held button is released when the channel closes / connection drops
        await page.mouse.down()
        await page.evaluate("window.__fakeChannel.onclose()")
        check('channel close clears held state', await page.evaluate("document.querySelectorAll('.ctl.on').length") == 0)
        await page.mouse.up()

        # controller (from the native shell)
        await page.evaluate("onPad('B', true)"); await page.evaluate("onPadAxis('LeftStickX', 0.5)")
        ev = await sent()
        check('controller button and stick sent', any(e['code'] == 'B' and e['action'] == 'down' for e in ev) and any(e['code'] == 'LeftStickX' and e['value'] == 0.5 for e in ev))
        check('touch controls hide when a controller is used', not await page.evaluate("document.getElementById('pad').classList.contains('on')"))
        await page.evaluate("onBackground()")
        ev = await sent()
        check('background releases controller button and stick', any(e['code'] == 'B' and e['action'] == 'up' for e in ev) and ev[-1]['code'] == 'LeftStickX' and ev[-1]['value'] == 0, ev[-3:])
        # every frame must be valid for the PC
        import re
        ok = all(re.fullmatch(r'[A-Za-z0-9_.:-]{1,48}', e['code']) and e['action'] in ('down', 'up', 'move') and (e.get('value') is None or abs(e['value']) <= 1) for e in await sent())
        check('every frame passes the PC rules', ok)

        # failure shows Retry and Copy log; retry plays again; copy gives text
        await page.evaluate("fail('The PC stopped the stream.')")
        check('Retry and Copy log are visible after a failure', await page.evaluate("getComputedStyle(document.getElementById('failrow')).display") == 'flex')
        await page.click('#copylog')
        copied = await page.evaluate('window.__copied || ""')
        check('Copy log hands the log to the app', 'stream failed' in copied and 'forge://' not in copied and 'v=0' not in copied, copied[:200])
        before = len([c for c in await calls() if c[0] == 'play'])
        await page.click('#retry')
        check('Retry launches the game again', len([c for c in await calls() if c[0] == 'play']) == before + 1)
        check('no script errors', not errors, errors)
        await b.close()
    print('\n%d failed' % len(failures) if failures else '\nAll checks passed')
    sys.exit(1 if failures else 0)
asyncio.run(main())
