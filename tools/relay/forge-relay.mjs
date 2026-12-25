#!/usr/bin/env node
// FORGE relay: a tiny meeting point you run on a small server (any VPS with a public address).
// The PC connects OUT to it, so no router settings are needed at home. The phone connects to the
// public port; the relay joins the two. Everything the phone and PC exchange is encrypted end to end
// (the phone pins the PC's own certificate), so the relay only ever carries unreadable bytes.
// No dependencies. Needs Node 18 or newer.
import net from 'node:net';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MAX_PENDING = 8, MAX_ACTIVE = 8, OPEN_TIMEOUT_MS = 10_000, AUTH_TIMEOUT_MS = 5_000, IDLE_MS = 5 * 60_000;
const hmac = (secret, text) => createHmac('sha256', secret).update(text).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };

export function createRelay({ secret, publicPort = 48600, tunnelPort = 48601, bind = '0.0.0.0', log = () => {} }) {
  if (typeof secret !== 'string' || secret.length < 16) throw new Error('A secret of at least 16 characters is required');
  let control = null;
  const pending = new Map();   // id -> { phone, timer }
  let active = 0;
  const failures = new Map();  // ip -> { count, since }

  const blocked = ip => { const f = failures.get(ip); return !!f && Date.now() - f.since < 60_000 && f.count >= 10; };
  const fail = ip => { const f = failures.get(ip); failures.set(ip, !f || Date.now() - f.since >= 60_000 ? { count: 1, since: Date.now() } : { count: f.count + 1, since: f.since }); };

  // Phone side: anyone may knock, but nothing happens unless the PC is connected, and the PC's certificate decides who is trusted.
  const publicServer = net.createServer(phone => {
    phone.setNoDelay(true);
    phone.on('error', () => phone.destroy());
    if (!control || pending.size >= MAX_PENDING || active >= MAX_ACTIVE) { phone.destroy(); return; }
    const id = randomBytes(8).toString('hex');
    phone.pause();
    const timer = setTimeout(() => { pending.delete(id); phone.destroy(); }, OPEN_TIMEOUT_MS);
    phone.once('close', () => { clearTimeout(timer); pending.delete(id); });
    pending.set(id, { phone, timer });
    try { control.write(`OPEN ${id}\n`); } catch { phone.destroy(); }
  });

  // PC side: greeting with a one-time number, the PC answers with a proof made from the secret (the secret itself is never sent).
  const tunnelServer = net.createServer(sock => {
    const ip = sock.remoteAddress ?? '?';
    sock.setNoDelay(true);
    sock.on('error', () => sock.destroy());
    if (blocked(ip)) { sock.destroy(); return; }
    const nonce = randomBytes(16).toString('hex');
    sock.write(`FORGE-RELAY 1 ${nonce}\n`);
    let buf = '';
    const timer = setTimeout(() => sock.destroy(), AUTH_TIMEOUT_MS);
    const onData = chunk => {
      buf += chunk.toString('latin1');
      if (buf.length > 256) { sock.destroy(); return; }
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      sock.off('data', onData); clearTimeout(timer); sock.pause();
      const parts = buf.slice(0, nl).trim().split(' ');
      if (parts[0] === 'CONTROL' && parts.length === 2 && same(parts[1], hmac(secret, `control:${nonce}`))) {
        if (control) control.destroy();
        control = sock;
        sock.setKeepAlive(true, 15_000);
        sock.write('OK\n');
        log('pc_connected', { ip });
        const ping = setInterval(() => { try { sock.write('PING\n'); } catch { /* closing */ } }, 20_000);
        sock.once('close', () => { clearInterval(ping); if (control === sock) { control = null; log('pc_disconnected'); } });
        sock.on('data', () => {}); sock.resume();
      } else if (parts[0] === 'DATA' && parts.length === 3 && /^[a-f0-9]{16}$/.test(parts[1]) && same(parts[2], hmac(secret, `data:${parts[1]}:${nonce}`))) {
        const entry = pending.get(parts[1]);
        if (!entry) { sock.destroy(); return; }
        pending.delete(parts[1]); clearTimeout(entry.timer);
        active++;
        const { phone } = entry;
        let finished = false;
        const done = () => { if (finished) return; finished = true; active = Math.max(0, active - 1); sock.destroy(); phone.destroy(); };
        sock.setTimeout(IDLE_MS, done); phone.setTimeout(IDLE_MS, done);
        sock.once('close', done); phone.once('close', done);
        const rest = buf.slice(nl + 1);
        if (rest.length) phone.write(Buffer.from(rest, 'latin1'));
        sock.pipe(phone); phone.pipe(sock);
        sock.resume(); phone.resume();
      } else {
        fail(ip); sock.destroy();
      }
    };
    sock.on('data', onData);
  });

  return {
    start() {
      return Promise.all([
        new Promise((res, rej) => { publicServer.once('error', rej); publicServer.listen(publicPort, bind, res); }),
        new Promise((res, rej) => { tunnelServer.once('error', rej); tunnelServer.listen(tunnelPort, bind, res); })
      ]).then(() => ({ publicPort: publicServer.address().port, tunnelPort: tunnelServer.address().port }));
    },
    stop() {
      for (const { phone, timer } of pending.values()) { clearTimeout(timer); phone.destroy(); }
      pending.clear(); control?.destroy();
      publicServer.close(); tunnelServer.close();
    },
    get pcConnected() { return control !== null; }
  };
}

/** One paste-able code for the PC: where the relay is, how to prove who the PC is, and optional TURN details. */
export function makeConnectionCode({ host, publicPort, tunnelPort, secret, turn }) {
  const body = { v: 1, h: host, p: publicPort, t: tunnelPort, s: secret, ...(turn ? { turn } : {}) };
  return 'FORGE-' + Buffer.from(JSON.stringify(body)).toString('base64url');
}

// ---- run directly: node forge-relay.mjs --host my.server.example [--public-port 48600] [--tunnel-port 48601] [--turn-url turn:my.server.example:3478 --turn-user u --turn-pass p]
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const opt = n => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
  const host = opt('host') ?? process.env.FORGE_RELAY_HOST;
  if (!host) { console.error('Usage: node forge-relay.mjs --host <your server name or IP>'); process.exit(1); }
  const publicPort = Number(opt('public-port') ?? 48600), tunnelPort = Number(opt('tunnel-port') ?? 48601);
  const secretFile = new URL('./relay-secret.txt', import.meta.url);
  let secret = process.env.FORGE_RELAY_SECRET;
  if (!secret) {
    if (existsSync(secretFile)) secret = readFileSync(secretFile, 'utf8').trim();
    else { secret = randomBytes(24).toString('hex'); writeFileSync(secretFile, secret + '\n', { mode: 0o600 }); }
  }
  const turn = opt('turn-url') && opt('turn-user') && opt('turn-pass') ? { url: opt('turn-url'), username: opt('turn-user'), credential: opt('turn-pass') } : undefined;
  const relay = createRelay({ secret, publicPort, tunnelPort, log: (e, d) => console.log(new Date().toISOString(), e, d ? JSON.stringify(d) : '') });
  relay.start().then(p => {
    console.log(`FORGE relay running. Phones connect on ${p.publicPort}, the PC connects on ${p.tunnelPort}.`);
    console.log('\nPaste this code on your PC (FORGE: outside-access.txt):\n');
    console.log(makeConnectionCode({ host, publicPort: p.publicPort, tunnelPort: p.tunnelPort, secret, turn }));
    console.log('');
  }).catch(e => { console.error('Could not start:', e.message); process.exit(1); });
}
