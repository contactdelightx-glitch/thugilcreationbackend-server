// Course videos live on Bunny Stream. The admin's browser uploads the file straight to Bunny (so a big video never
// passes through this server): the server creates the video on Bunny, signs a resumable (TUS) upload for it, and
// afterwards reports how far Bunny has got with encoding. Same flow the course admin server uses.
const crypto = require('crypto');

const apiBase = () => process.env.BUNNY_API_BASE || 'https://video.bunnycdn.com';
const key = () => process.env.BUNNY_STREAM_API_KEY;
const library = () => process.env.BUNNY_LIBRARY_ID;
const cdn = () => (process.env.BUNNY_CDN_URL || '').replace(/\/+$/, '');
const tusEndpoint = () => process.env.BUNNY_TUS_ENDPOINT || 'https://video.bunnycdn.com/tusupload';

const isConfigured = () => Boolean(key() && library() && cdn());

class BunnyError extends Error {}

async function call(path, { method = 'GET', body } = {}) {
  if (!isConfigured()) throw new BunnyError('Video upload is not set up on the server (Bunny settings are missing)');
  const res = await fetch(`${apiBase()}/library/${library()}${path}`, {
    method,
    headers: { AccessKey: key(), Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new BunnyError(`Bunny answered ${res.status} for ${method} ${path.split('?')[0]}`);
  return res.status === 204 ? null : res.json().catch(() => ({}));
}

/** the collection the course videos are filed under (created the first time) */
async function collectionId() {
  const name = process.env.BUNNY_COLLECTION_NAME || 'course-videos';
  const list = await call(`/collections?search=${encodeURIComponent(name)}&itemsPerPage=100`);
  const found = (list.items || []).find((c) => c.name === name);
  if (found) return found.guid;
  return (await call('/collections', { method: 'POST', body: { name } })).guid;
}

/** makes the (empty) video on Bunny and returns its id */
async function createVideo(title) {
  const guid = (await call('/videos', { method: 'POST', body: { title: String(title).slice(0, 255), collectionId: await collectionId() } })).guid;
  if (!guid) throw new BunnyError('Bunny did not return a video id');
  return guid;
}

/** what the browser needs to upload `videoId` directly: sha256(libraryId + apiKey + expires + videoId) */
function tusSignature(videoId, validSeconds = 6 * 3600) {
  const expires = Math.floor(Date.now() / 1000) + validSeconds;
  const signature = crypto.createHash('sha256').update(`${library()}${key()}${expires}${videoId}`).digest('hex');
  return { endpoint: tusEndpoint(), signature, expires, libraryId: String(library()), videoId };
}

const STATUS = { 0: 'created', 1: 'uploaded', 2: 'processing', 3: 'processing', 4: 'completed', 5: 'completed', 6: 'failed' };

/** where Bunny is with a video: 'created' (nothing uploaded yet) ... 'completed' (ready to play) or 'failed' */
async function getStatus(videoId) {
  const v = await call(`/videos/${encodeURIComponent(videoId)}`);
  const res = Array.isArray(v.availableResolutions) ? v.availableResolutions
    : typeof v.availableResolutions === 'string' ? v.availableResolutions.split(',').map((r) => r.trim()).filter(Boolean) : [];
  return {
    bunny_video_id: videoId,
    status: STATUS[v.status] ?? 'processing',
    progress: v.encodeProgress || 0,
    duration_seconds: Math.round(v.length || 0),
    video_url: `${cdn()}/${videoId}/playlist.m3u8`,
    thumbnail_url: `${cdn()}/${videoId}/thumbnail.jpg`,
    available_resolutions: res,
  };
}

// ---------- signed playback links ----------
// The library only plays for thugilcreation.com AND only for links that carry a short-lived token ("CDN token authentication").
// A link copied out of the page stops working when its time is up, so it cannot be shared around. The token key is the
// "Token authentication key" on the library's Security page (BUNNY_TOKEN_KEY). Nothing is changed on Bunny: links are only signed here.
const tokenKey = () => process.env.BUNNY_TOKEN_KEY;
const signTtl = () => Number(process.env.BUNNY_SIGN_SECONDS) || 6 * 3600; // how long a link works: long enough for a lesson
const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** the token Bunny expects. `method`: sha256 (default), md5, or hmac (HS256-, "advanced") */
function makeToken(method, key, signaturePath, expires, parameterData = '') {
  const base = `${signaturePath}${expires}${parameterData}`;
  if (method === 'hmac') return `HS256-${b64url(crypto.createHmac('sha256', key).update(base).digest())}`;
  return b64url(crypto.createHash(method === 'md5' ? 'md5' : 'sha256').update(`${key}${base}`).digest());
}

/**
 * Signs a link on the Bunny CDN for a few hours. A playlist (.m3u8) gets a "directory" token in its path, so the pieces the
 * player loads from it (relative links) are covered too; any other file (a thumbnail) gets the token in its query.
 * Links to anywhere else, or when no key is set, are returned unchanged.
 */
function signUrl(url, { seconds = signTtl(), method = process.env.BUNNY_TOKEN_METHOD || 'sha256', now = Date.now() } = {}) {
  const key = tokenKey();
  if (!url || !key || !cdn()) return url;
  let u;
  try { u = new URL(url); } catch { return url; }
  if (u.host !== new URL(cdn()).host) return url;
  const path = decodeURIComponent(unsignedPath(u.pathname));
  const expires = Math.floor(now / 1000) + seconds;
  if (/\.m3u8$/i.test(path)) {
    const dir = path.slice(0, path.lastIndexOf('/') + 1);
    const token = makeToken(method, key, dir, expires, `token_path=${dir}`);
    return `${u.origin}/bcdn_token=${token}&expires=${expires}&token_path=${encodeURIComponent(dir)}${path}`;
  }
  return `${u.origin}${path}?token=${makeToken(method, key, path, expires)}&expires=${expires}`;
}

// the stored link without any signing in it (so a signed link the admin page sends back is never saved)
const unsignedPath = (pathname) => pathname.replace(/^\/bcdn_token=[^/]*(?=\/)/, '');
function unsignUrl(url) {
  if (!url || !cdn()) return url;
  let u;
  try { u = new URL(url); } catch { return url; }
  if (u.host !== new URL(cdn()).host) return url;
  u.searchParams.delete('token'); u.searchParams.delete('expires'); u.searchParams.delete('token_path');
  u.pathname = unsignedPath(u.pathname);
  return u.toString();
}

// This module only ever creates a new video and reads its status. It never changes or deletes anything that exists on Bunny.
module.exports = { isConfigured, createVideo, tusSignature, getStatus, signUrl, unsignUrl, makeToken, BunnyError };
