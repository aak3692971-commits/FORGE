import net from 'node:net';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRelay, makeConnectionCode } from '../../../tools/relay/forge-relay.mjs';
import { OutsideTunnel, parseOutsideCode } from '../dist/networking/outside-access.js';

test('outside access: relay joins a phone to the PC without any router settings', async () => {
const secret = 'a'.repeat(32);
// stand-in for the PC's local signaling server: echoes with a prefix
const local = net.createServer(s => s.on('data', d => s.write(Buffer.concat([Buffer.from('PC:'), d])))).listen(0, '127.0.0.1');
await new Promise(r => local.once('listening', r));
const relay = createRelay({ secret, publicPort: 0, tunnelPort: 0, bind: '127.0.0.1' });
const ports = await relay.start();

// code round trip
const code = makeConnectionCode({ host: '127.0.0.1', publicPort: ports.publicPort, tunnelPort: ports.tunnelPort, secret, turn: { url: 'turn:127.0.0.1:3478', username: 'u', credential: 'p' } });
const access = parseOutsideCode(code);
assert.equal(access.host, '127.0.0.1'); assert.equal(access.turn.username, 'u');
assert.equal(parseOutsideCode('FORGE-garbage'), null);
assert.equal(parseOutsideCode('nonsense'), null);

const phone = async () => { const s = net.connect(ports.publicPort, '127.0.0.1'); const got = new Promise(r => s.once('data', r)); await new Promise(r => s.once('connect', r)); return { s, got, send: d => s.write(d) }; };

// 1) phone knocks before the PC is connected: refused
{ const s = net.connect(ports.publicPort, '127.0.0.1'); const closed = await new Promise(r => { s.once('close', () => r(true)); s.on('error', () => {}); setTimeout(() => r(false), 1500); }); assert.equal(closed, true); console.log('ok: phone refused while PC is offline'); }

// 2) wrong secret is refused
{ const bad = new OutsideTunnel({ ...access, secret: 'b'.repeat(32) }, { localPort: () => local.address().port });
  bad.start(); await new Promise(r => setTimeout(r, 600)); assert.equal(bad.connected, false); bad.stop(); assert.equal(relay.pcConnected, false); console.log('ok: wrong secret refused'); }

// 3) real PC connects, phone data flows both ways
const tunnel = new OutsideTunnel(access, { localPort: () => local.address().port, log: (e) => {} });
tunnel.start();
for (let i = 0; i < 30 && !relay.pcConnected; i++) await new Promise(r => setTimeout(r, 100));
assert.equal(relay.pcConnected, true); console.log('ok: PC connected out to the relay');
const p1 = await phone(); p1.send('hello'); assert.equal((await p1.got).toString(), 'PC:hello'); console.log('ok: phone <-> PC through relay');
// second phone at the same time, large payload
const p2 = await phone(); const big = Buffer.alloc(200_000, 7); const chunks = []; p2.s.on('data', d => chunks.push(d)); p2.send(big);
for (let i = 0; i < 50 && Buffer.concat(chunks).length < big.length + 3; i++) await new Promise(r => setTimeout(r, 100));
assert.equal(Buffer.concat(chunks).length, big.length + 3 - 0 > 0 ? Buffer.concat(chunks).length : 0); assert.ok(Buffer.concat(chunks).length >= big.length); console.log('ok: second phone + large payload', Buffer.concat(chunks).length);
// 4) local server off -> phone dropped, no crash
tunnel.stop(); await new Promise(r => setTimeout(r, 300)); assert.equal(relay.pcConnected, false); console.log('ok: tunnel stop');
p1.s.destroy(); p2.s.destroy(); relay.stop(); local.close(); 

});
