// 偽のApp Store Connectを相手に asc.mjs を動かす。実際のAppleにはつながない。
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const p8 = privateKey.export({ type: 'pkcs8', format: 'pem' });

async function fakeApple(t, { apps = [], taken = false } = {}) {
  const state = { bundleIds: [], groups: [], testers: [] };
  const server = createServer(async (request, response) => {
    const reply = (status, body) => { response.writeHead(status).end(JSON.stringify(body)); };
    const [head, body, signature] = request.headers.authorization.slice(7).split('.');
    const valid = verify('sha256', Buffer.from(`${head}.${body}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
    if (!valid) { reply(401, {}); return; }
    const { pathname } = new URL(request.url, 'http://x');
    if (request.method === 'GET') {
      const data = {
        '/v1/bundleIds': state.bundleIds, '/v1/apps': apps, '/v1/apps/1/betaGroups': state.groups,
        '/v1/betaGroups/g/betaTesters': state.testers,
        '/v1/users': [{ attributes: { username: 'owner@example.com', firstName: 'Secret', lastName: 'Name' } }],
      }[pathname];
      reply(data ? 200 : 404, { data });
      return;
    }
    let text = '';
    for await (const chunk of request) text += chunk;
    const { data } = JSON.parse(text);
    if (taken) { reply(409, { errors: [{ code: 'ENTITY_ERROR' }] }); return; }
    if (pathname === '/v1/bundleIds') state.bundleIds.push({ attributes: { ...data.attributes, seedId: 'TEAM123456' } });
    if (pathname === '/v1/betaGroups') state.groups.push({ id: 'g', attributes: data.attributes });
    if (pathname === '/v1/betaTesters') state.testers.push(data);
    reply(201, { data: { ...data, id: 'g', attributes: { ...data.attributes, seedId: 'TEAM123456' } } });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const envFile = join(mkdtempSync(join(tmpdir(), 'asc-')), 'env');
  writeFileSync(envFile, '');
  const run = (command, key = p8) => new Promise((resolve) => {
    execFile(process.execPath, [new URL('asc.mjs', import.meta.url).pathname, command], {
      env: { ...process.env, ASC_API: `http://127.0.0.1:${server.address().port}`, ASC_KEY_ID: 'K', ASC_ISSUER_ID: 'I', ASC_KEY_P8: key, GITHUB_ENV: envFile },
    }, (error, stdout) => resolve({ ok: !error, stdout }));
  });
  return { state, run, env: () => readFileSync(envFile, 'utf8') };
}
const app = { id: '1', attributes: { bundleId: 'jp.miserumirror.app' } };

test('IDを登録し、アプリの枠がなければ次にすることを伝える', async (t) => {
  const { state, run } = await fakeApple(t);
  const { ok, stdout } = await run('prepare');
  assert.equal(ok, false);
  assert.match(stdout, /新規アプリ/);
  assert.deepEqual(state.bundleIds.map((item) => item.attributes.identifier), ['jp.miserumirror.app', 'jp.miserumirror.app.broadcast']);
});

test('2回目は登録を繰り返さず、チームIDを渡す', async (t) => {
  const { state, run, env } = await fakeApple(t, { apps: [app] });
  assert.equal((await run('prepare')).ok, true);
  assert.equal((await run('prepare')).ok, true);
  assert.equal(state.bundleIds.length, 2);
  assert.match(env(), /^TEAM_ID=TEAM123456$/m);
});

test('持ち主を一度だけ招待し、氏名やメールをログに出さない', async (t) => {
  const { state, run } = await fakeApple(t, { apps: [app] });
  const first = await run('invite');
  assert.equal(first.ok, true, first.stdout);
  assert.doesNotMatch(first.stdout, /owner@|Secret|Name/);
  state.testers[0] = { attributes: { email: 'Owner@example.com' } };
  assert.equal((await run('invite')).ok, true);
  assert.equal(state.testers.length, 1);
  assert.equal(state.groups.length, 1);
});

test('間違ったキーや、使われているIDのときに理由を伝える', async (t) => {
  const { run } = await fakeApple(t, { taken: true });
  assert.match((await run('prepare')).stdout, /他の人が使っている/);
  assert.match((await run('prepare', 'こわれたキー')).stdout, /ASC_KEY_P8 を読み取れません/);
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.match((await run('prepare', other)).stdout, /Appleに拒否されました/);
});
