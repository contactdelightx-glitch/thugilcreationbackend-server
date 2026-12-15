const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

// signed playback links: the token is sha256(key + path + expires [+ token_path=...]), url-safe base64
process.env.BUNNY_CDN_URL = 'https://vz-test.b-cdn.net/';
process.env.BUNNY_TOKEN_KEY = 'secret-token-key';
const bunny = require('../src/bunny');
const b64 = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sha = (s) => b64(crypto.createHash('sha256').update(s).digest());
const ID = '6f1d9c1e-3b1a-4c8e-9a52-0a5b6b3e7c11';
const NOW = 1_800_000_000_000;

test('a playlist link carries a directory token, so every piece it loads is covered', () => {
  const url = bunny.signUrl(`https://vz-test.b-cdn.net/${ID}/playlist.m3u8`, { now: NOW, seconds: 3600 });
  const expires = 1_800_000_000 + 3600;
  const dir = `/${ID}/`;
  const token = sha(`secret-token-key${dir}${expires}token_path=${dir}`);
  assert.strictEqual(url, `https://vz-test.b-cdn.net/bcdn_token=${token}&expires=${expires}&token_path=${encodeURIComponent(dir)}/${ID}/playlist.m3u8`);
});

test('a thumbnail link carries the token in its query', () => {
  const url = bunny.signUrl(`https://vz-test.b-cdn.net/${ID}/thumbnail.jpg`, { now: NOW, seconds: 60 });
  const expires = 1_800_000_060;
  assert.strictEqual(url, `https://vz-test.b-cdn.net/${ID}/thumbnail.jpg?token=${sha(`secret-token-key/${ID}/thumbnail.jpg${expires}`)}&expires=${expires}`);
});

test('the link expires: it carries the time it stops working', () => {
  const url = bunny.signUrl(`https://vz-test.b-cdn.net/${ID}/thumbnail.jpg`, { now: NOW, seconds: 600 });
  assert.strictEqual(Number(new URL(url).searchParams.get('expires')), 1_800_000_600);
});

test('links to other sites are left alone, and so is everything when there is no key', () => {
  assert.strictEqual(bunny.signUrl('https://example.com/a.m3u8'), 'https://example.com/a.m3u8');
  assert.strictEqual(bunny.signUrl('https://s3.example.com/pic.jpg'), 'https://s3.example.com/pic.jpg');
  assert.strictEqual(bunny.signUrl(null), null);
  const key = process.env.BUNNY_TOKEN_KEY; delete process.env.BUNNY_TOKEN_KEY;
  assert.strictEqual(bunny.signUrl(`https://vz-test.b-cdn.net/${ID}/playlist.m3u8`), `https://vz-test.b-cdn.net/${ID}/playlist.m3u8`);
  process.env.BUNNY_TOKEN_KEY = key;
});

test('a signed link is turned back into the plain one, so it is never saved with a token in it', () => {
  for (const f of ['playlist.m3u8', 'thumbnail.jpg']) {
    const plain = `https://vz-test.b-cdn.net/${ID}/${f}`;
    assert.strictEqual(bunny.unsignUrl(bunny.signUrl(plain)), plain);
    assert.strictEqual(bunny.unsignUrl(plain), plain);
  }
  assert.strictEqual(bunny.unsignUrl('https://example.com/a?token=x'), 'https://example.com/a?token=x');
});

test('re-signing an already signed link still signs the plain path', () => {
  const plain = `https://vz-test.b-cdn.net/${ID}/playlist.m3u8`;
  assert.strictEqual(bunny.signUrl(bunny.signUrl(plain, { now: NOW }), { now: NOW }), bunny.signUrl(plain, { now: NOW }));
});
