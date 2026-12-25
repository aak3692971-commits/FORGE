import { BrowserWindow } from 'electron';

let notice: BrowserWindow | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Two rising notes, played by the notice window itself so no sound file has to ship. */
const CHIME = `<script>const a=new AudioContext();[[880,0],[1320,.14]].forEach(([f,t])=>{const o=a.createOscillator(),g=a.createGain(),s=a.currentTime+t;o.frequency.value=f;g.gain.setValueAtTime(.001,s);g.gain.exponentialRampToValueAtTime(.35,s+.02);g.gain.exponentialRampToValueAtTime(.001,s+.35);o.connect(g).connect(a.destination);o.start(s);o.stop(s+.4)})</script>`;

function page(ok: boolean, title: string, hint: string): string {
  const color = ok ? '#35e07a' : '#ff4d57';
  const mouth = ok ? 'M38 72 Q60 94 82 72' : 'M38 86 Q60 64 82 86';
  return `<!doctype html><meta charset="utf-8"><style>
body{margin:0;height:100vh;display:grid;place-content:center;justify-items:center;text-align:center;overflow:hidden;
background:#14161c;border:2px solid ${color};border-radius:18px;box-sizing:border-box;color:#fff;font:600 18px "Segoe UI",sans-serif}
svg{width:120px;height:120px;fill:none;stroke:${color};stroke-width:7;stroke-linecap:round}
.ring{stroke-dasharray:0 17.28;transform-origin:60px 60px;animation:spin 8s linear infinite}
.face{transform-origin:60px 60px;animation:pop .5s cubic-bezier(.3,1.6,.5,1) both}
p{margin:14px 24px 0}small{margin:6px 24px 0;font-weight:400;font-size:13px;color:#b8bfcc}
@keyframes spin{to{transform:rotate(360deg)}}@keyframes pop{from{transform:scale(.3);opacity:0}}
@media(prefers-reduced-motion:reduce){.ring,.face{animation:none}}
</style><svg viewBox="0 0 120 120"><circle class="ring" cx="60" cy="60" r="55"/><g class="face"><path d="M43 46v4M77 46v4"/><path d="${mouth}"/></g></svg>
<p>${title}</p><small>${hint}</small>${ok ? CHIME : ''}`;
}

/** Small centred window above other apps. It never takes keyboard focus away from the game. */
export function showConnectNotice(ok: boolean, title: string, hint = ''): void {
  clearTimeout(timer);
  if (!notice || notice.isDestroyed()) {
    notice = new BrowserWindow({
      width: 360, height: 260, center: true, show: false, frame: false, transparent: true,
      resizable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required' },
    });
    notice.setAlwaysOnTop(true, 'screen-saver');
  }
  const window = notice;
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(ok, title, hint))}`)
    .then(() => { if (!window.isDestroyed()) window.showInactive(); })
    .catch(() => undefined);
  timer = setTimeout(() => { if (!window.isDestroyed()) window.close(); }, ok ? 3000 : 8000);
}
