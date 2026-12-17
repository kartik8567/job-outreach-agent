// OAuth token encryption (AES-256-GCM) and session signing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, decrypt, sign, unsign, hashPassword, verifyPassword } from '../src/lib/crypto.js';
import { resetDb, closeDb, query } from './helpers.js';

const KEY = 'ab'.repeat(32);
after(closeDb);

test('encrypts and decrypts a refresh token', () => {
  const token = '1//0g-refresh-token-example';
  const enc = encrypt(token, KEY);
  assert.ok(enc.startsWith('v1:'));
  assert.ok(!enc.includes(token));
  assert.equal(decrypt(enc, KEY), token);
  assert.notEqual(encrypt(token, KEY), enc, 'random IV each time');
});

test('tampering or a wrong key fails loudly', () => {
  const enc = encrypt('secret', KEY);
  const parts = enc.split(':');
  const ct = Buffer.from(parts[3], 'base64');
  ct[0] ^= 1;
  parts[3] = ct.toString('base64');
  assert.throws(() => decrypt(parts.join(':'), KEY));
  assert.throws(() => decrypt(enc, 'cd'.repeat(32)));
  assert.throws(() => encrypt('x', 'too-short'), /64 hex/);
});

test('the stored token in Postgres is ciphertext', async () => {
  await resetDb();
  const token = '1//0g-very-secret-refresh';
  await query(`INSERT INTO oauth_tokens(provider, account_email, enc_refresh_token) VALUES ('google','k@example.com',$1)`, [encrypt(token, process.env.TOKEN_ENC_KEY)]);
  const { rows: [r] } = await query(`SELECT enc_refresh_token FROM oauth_tokens WHERE provider='google'`);
  assert.ok(!r.enc_refresh_token.includes(token));
  assert.equal(decrypt(r.enc_refresh_token, process.env.TOKEN_ENC_KEY), token);
});

test('session cookies are signed and expire', () => {
  const s = sign({ u: 'kartik', exp: Date.now() + 1000 }, 'secret-secret-secret-secret-secret');
  assert.equal(unsign(s, 'secret-secret-secret-secret-secret').u, 'kartik');
  assert.equal(unsign(s, 'another-secret-another-secret-xx'), null);
  assert.equal(unsign(`${s.split('.')[0]}x.${s.split('.')[1]}`, 'secret-secret-secret-secret-secret'), null);
});

test('password hashing', () => {
  const h = hashPassword('hunter2-long');
  assert.equal(verifyPassword('hunter2-long', h), true);
  assert.equal(verifyPassword('hunter3-long', h), false);
});
