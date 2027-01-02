// App Store Connect APIで、アプリのIDの登録とTestFlightの準備をする。testflight.yml から使う。
// 使い方: node asc.mjs prepare | node asc.mjs invite
// リポジトリが公開なので、氏名・メールアドレス・チームIDはログに出さない。
import { createPrivateKey, sign } from 'node:crypto';
import { appendFileSync } from 'node:fs';

const APP_ID = 'jp.miserumirror.app';
const GROUP = 'みせるミラー';
const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8, GITHUB_ENV } = process.env;
const base = process.env.ASC_API ?? 'https://api.appstoreconnect.apple.com';

function token() {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: 'ES256', kid: ASC_KEY_ID.trim(), typ: 'JWT' })}.${encode({
    iss: ASC_ISSUER_ID.trim(), iat: now, exp: now + 600, aud: 'appstoreconnect-v1',
  })}`;
  let key;
  try { key = createPrivateKey(ASC_KEY_P8.trim()); } catch {
    throw new Error('ASC_KEY_P8 を読み取れません。.p8ファイルの中身を、BEGINの行からENDの行まで全部登録してください。');
  }
  return `${body}.${sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function call(path, data) {
  const response = await fetch(base + path, {
    method: data ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
    body: data && JSON.stringify({ data }),
  });
  if (response.status === 401) throw new Error('Appleに拒否されました。ASC_KEY_ID・ASC_ISSUER_ID・ASC_KEY_P8 の組み合わせを確かめてください。');
  if (response.status === 403) throw new Error('権限が足りないか、App Store Connectに未同意の契約があります。キーの権限「Admin」と、トップページの案内を確かめてください。');
  const json = await response.json().catch(() => ({}));
  if (!response.ok) {
    const codes = (json.errors ?? []).map((error) => error.code).join(', ');
    throw Object.assign(new Error(`Appleからのエラー ${response.status} ${codes}`), { status: response.status });
  }
  return json.data;
}

async function registerId(identifier, name) {
  const found = (await call(`/v1/bundleIds?filter[identifier]=${identifier}&limit=200`))
    .find((item) => item.attributes.identifier === identifier);
  if (found) return found;
  try {
    const created = await call('/v1/bundleIds', { type: 'bundleIds', attributes: { identifier, name, platform: 'IOS' } });
    console.log('登録しました:', identifier);
    return created;
  } catch (error) {
    if (error.status === 409) error.message = `${identifier} を登録できません。他の人が使っている可能性があります。${error.message}`;
    throw error;
  }
}

async function findApp() {
  return (await call(`/v1/apps?filter[bundleId]=${APP_ID}`)).find((app) => app.attributes.bundleId === APP_ID);
}

async function prepare() {
  const { attributes } = await registerId(APP_ID, 'MiseruMirror');
  await registerId(`${APP_ID}.broadcast`, 'MiseruMirror Broadcast');
  console.log(`::add-mask::${attributes.seedId}`);
  appendFileSync(GITHUB_ENV, `TEAM_ID=${attributes.seedId}\n`);
  if (!await findApp()) {
    throw new Error(`IDの登録は済みました。次に、App Store Connectの「新規アプリ」で ${APP_ID} のアプリを作ってください(この作業はAPIではできません)。`);
  }
}

/** 内部テストのグループを作り、アカウントの持ち主を招待する。 */
async function invite() {
  const app = await findApp();
  const groups = await call(`/v1/apps/${app.id}/betaGroups`);
  const group = groups.find(({ attributes }) => attributes.isInternalGroup && attributes.name === GROUP)
    ?? await call('/v1/betaGroups', {
      type: 'betaGroups',
      attributes: { name: GROUP, isInternalGroup: true, hasAccessToAllBuilds: true },
      relationships: { app: { data: { type: 'apps', id: app.id } } },
    });
  const [owner] = await call('/v1/users?filter[roles]=ACCOUNT_HOLDER');
  const { username: email, firstName, lastName } = owner.attributes;
  const invited = (await call(`/v1/betaGroups/${group.id}/betaTesters?limit=200`))
    .some(({ attributes }) => attributes.email?.toLowerCase() === email.toLowerCase());
  if (!invited) {
    await call('/v1/betaTesters', {
      type: 'betaTesters',
      attributes: { email, firstName, lastName },
      relationships: { betaGroups: { data: [{ type: 'betaGroups', id: group.id }] } },
    });
  }
  console.log('アカウントの持ち主を内部テストに追加済み');
}

try {
  await { prepare, invite }[process.argv[2]]();
} catch (error) {
  console.log(`::error::${error.message}`);
  process.exitCode = 1;
}
