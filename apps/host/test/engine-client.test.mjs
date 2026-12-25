import test from 'node:test';
import assert from 'node:assert/strict';
import { EngineClient } from '../dist/engine/engine-client.js';

function fake(replies) {
  const calls = [];
  const request = async req => {
    calls.push(req);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply ?? { status: 200, body: '{}' };
  };
  return { calls, request };
}
const make = (replies, extra = {}) => { const f = fake(replies); return { ...f, client: new EngineClient({ username: 'u', password: 'p', request: f.request, ...extra }) }; };

test('only an engine on this PC is allowed', () => {
  assert.throws(() => new EngineClient({ username: 'u', password: 'p', host: '192.168.1.20' }), /this PC/);
  assert.throws(() => new EngineClient({ username: '', password: 'p' }), /required/);
  assert.doesNotThrow(() => new EngineClient({ username: 'u', password: 'p', host: 'localhost' }));
});

test('status maps replies to plain states', async () => {
  assert.equal(await make([{ status: 200, body: '{"apps":[]}' }]).client.status(), 'ready');
  assert.equal(await make([{ status: 401, body: '' }]).client.status(), 'bad_login');
  assert.equal(await make([{ status: 404, body: '' }]).client.status(), 'unexpected_reply');
  assert.equal(await make([new Error('ECONNREFUSED')]).client.status(), 'not_running');
});

test('requests carry basic auth and go to the local API port', async () => {
  const { client, calls } = make([{ status: 200, body: '{"apps":[]}' }]);
  await client.status();
  assert.equal(calls[0].host, '127.0.0.1');
  assert.equal(calls[0].port, 47990);
  assert.equal(calls[0].headers.Authorization, 'Basic ' + Buffer.from('u:p').toString('base64'));
});

test('PIN must be four digits and is sent with the device name', async () => {
  const { client, calls } = make([{ status: 200, body: '{"status":true}' }, { status: 200, body: '{"status":false}' }]);
  await assert.rejects(() => client.submitPin('12a4', 'Phone'), /4 digits/);
  assert.equal(await client.submitPin('1234', 'My\u0000 Phone'), true);
  assert.deepEqual(JSON.parse(calls[0].body), { pin: '1234', name: 'My Phone' });
  assert.equal(calls[0].path, '/api/pin');
  assert.equal(await client.submitPin('5678', 'Phone'), false);
});

test('a refused login is reported, not hidden', async () => {
  const { client } = make([{ status: 401, body: '' }]);
  await assert.rejects(() => client.submitPin('1234', 'Phone'), /refused/);
});

test('sync adds new games, skips existing ones and rejects bad paths', async () => {
  const { client, calls } = make([{ status: 200, body: JSON.stringify({ apps: [{ name: 'Desktop' }, { name: 'Halo' }] }) }]);
  const result = await client.syncGames([
    { name: 'Halo', exePath: 'C:\\Games\\Halo\\halo.exe' },
    { name: 'Hades', exePath: 'D:\\Games\\Hades\\Hades.exe' },
    { name: 'Bad', exePath: 'not-a-path' },
    { name: 'Script', exePath: 'C:\\x\\run.bat' }
  ]);
  assert.deepEqual(result, { added: ['Hades'], skipped: ['Halo'], failed: ['Bad', 'Script'] });
  const post = calls.find(c => c.method === 'POST');
  const body = JSON.parse(post.body);
  assert.equal(post.path, '/api/apps');
  assert.equal(body.index, -1);
  assert.equal(body.cmd, '"D:\\Games\\Hades\\Hades.exe"');
  assert.equal(body['working-dir'], 'D:\\Games\\Hades');
});

test('a failed add is counted, not thrown', async () => {
  const { client } = make([{ status: 200, body: '{"apps":[]}' }, { status: 500, body: '' }]);
  const result = await client.syncGames([{ name: 'Hades', exePath: 'D:\\Games\\Hades.exe' }]);
  assert.deepEqual(result, { added: [], skipped: [], failed: ['Hades'] });
});
