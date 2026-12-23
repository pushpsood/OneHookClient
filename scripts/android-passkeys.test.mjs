import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { approved, association, verify } from './android-passkeys.mjs';

const digest = 'ab'.repeat(32);
const formatted = Array(32).fill('AB').join(':');

test('Gamma trusts its USB signer and all three Play signers for credentials only', async () => {
  const url = new URL('../public/.well-known/assetlinks.json', import.meta.url);
  const links = JSON.parse(await readFile(url, 'utf8'));
  assert.deepEqual(links, [{
    relation: ['delegate_permission/common.get_login_creds'],
    target: {
      namespace: 'android_app',
      package_name: 'club.onehook.android.gamma',
      sha256_cert_fingerprints: [
        '97:A5:2F:01:EF:AE:0B:58:B1:A7:26:D1:F6:DE:7D:3B:08:E7:34:26:19:AE:6D:93:70:5E:21:CE:29:47:8C:EB',
        '71:8B:A9:02:D8:61:9C:18:14:D8:7A:0A:4B:01:5F:33:98:9E:56:FD:1E:F2:03:EC:CF:8F:94:D6:C1:1C:83:6B',
        'E6:CC:CB:69:F2:C4:DA:9D:0E:C1:01:9B:90:52:C1:29:1C:B5:13:1C:05:BF:A3:11:CC:46:B6:96:28:7B:07:45',
        '31:22:CB:68:67:A5:F0:8D:85:BD:7D:AA:3D:A2:D4:58:6D:7C:A1:55:7B:86:74:2C:17:19:40:BF:4E:7D:EA:7D',
      ],
    },
  }]);
  await verify(Response.json(links));
});

test('a future production entry is separate from Gamma and requires a real digest', () => {
  const [play] = association([digest, formatted]);
  assert.equal(play.target.package_name, 'club.onehook.android');
  assert.deepEqual(play.target.sha256_cert_fingerprints, [formatted]);
  assert.throws(() => association([]));
  assert.throws(() => association(['invalid']));
  assert.throws(() => association([digest], 'debug'));
});

test('the site must serve JSON directly with no error page or redirect', async () => {
  for (const response of [new Response('', {status: 404}), Response.redirect('https://onehook.club'),
    new Response(JSON.stringify(approved()))]) {
    await assert.rejects(verify(response));
  }
});

test('unexpected packages, signing keys and additional permissions are rejected', async () => {
  for (const change of [s => s.target.package_name = 'club.onehook.android',
    s => s.target.package_name += '.uitest',
    s => s.relation.push('delegate_permission/common.handle_all_urls'),
    s => s.target.sha256_cert_fingerprints.pop(),
    s => s.target.sha256_cert_fingerprints.push('F3:5B:FD:AF:CB:1D:D4:0F:4A:F1:4D:D5:00:12:0D:A4:30:DB:0F:61:1F:26:90:0F:AF:22:AB:60:75:5A:21:4F'),
    s => s.target.sha256_cert_fingerprints.push(formatted),
    s => s.target.sha256_cert_fingerprints = [formatted]]) {
    const doc = approved();
    change(doc[0]);
    await assert.rejects(verify(Response.json(doc)));
  }
  await assert.rejects(verify(Response.json([...approved(), ...association([digest])])));
});
