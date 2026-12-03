// Local tests for oss-compat-request-modifier.js (Node >= 18).
// Usage: node function/test/run-tests.mjs
// The CloudFront runtime is emulated: the `import cf` line is stripped and a stub `cf` is injected.
// Expected Thumbor paths follow the official DIT v8.1.3 thumbor-mapper.ts as read from source;
// they are NOT verified against a deployed stack yet.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, '..', 'oss-compat-request-modifier.js'), 'utf8');

function load(originId) {
  const code = src
    .replace(/^import cf from 'cloudfront';\s*/, '')
    .replace('${ImageOriginIdParameter}', originId);
  const calls = [];
  const cf = { selectRequestOriginById: (id) => calls.push(id) };
  const quiet = { log: () => {} };
  const handler = new Function('cf', 'console', code + '\nreturn handler;')(cf, quiet);
  return { handler, calls };
}

function ev(uri, query = {}, accept) {
  const querystring = {};
  for (const [k, v] of Object.entries(query)) querystring[k] = { value: v };
  const headers = accept ? { accept: { value: accept } } : {};
  return { request: { method: 'GET', uri, querystring, headers } };
}

let pass = 0;
const fail = [];
function t(name, fn) {
  try { fn(); pass++; } catch (e) { fail.push(name + ': ' + e.message); }
}

const P = 'x-oss-process';

// ---------- Mode 1: function on a behavior whose origin is the image API ----------
{
  const { handler } = load('');
  const run = (uri, proc, accept) => handler(ev(uri, proc === undefined ? {} : { [P]: proc }, accept));

  // Typical OSS usage patterns (resize + quality + format, p_N, srcset widths, GIF, download as JPEG)
  t('webp only', () => assert.equal(run('/a/b.png', 'image/format,webp').uri, '/filters:format(webp)/a/b.png'));
  t('avif', () => assert.equal(run('/banner.jpg', 'image/resize,w_1920/format,avif').uri, '/1920x0/filters:format(avif):no_upscale()/banner.jpg'));
  t('w400 q90 webp jpg', () => assert.equal(run('/ip.jpg', 'image/resize,w_400/quality,q_90/format,webp').uri, '/400x0/filters:format(webp):quality(90):no_upscale()/ip.jpg'));
  t('w400 q90 webp png: quality before format ignored like OSS', () =>
    assert.equal(run('/ip.png', 'image/resize,w_400/quality,q_90/format,webp').uri, '/400x0/filters:format(webp):no_upscale()/ip.png'));
  t('png: format before quality keeps quality', () =>
    assert.equal(run('/ip.png', 'image/resize,w_400/format,webp/quality,q_90').uri, '/400x0/filters:format(webp):quality(90):no_upscale()/ip.png'));
  t('w900 q70', () => assert.equal(run('/wap.jpg', 'image/resize,w_900/quality,q_70/format,webp').uri, '/900x0/filters:format(webp):quality(70):no_upscale()/wap.jpg'));
  t('quality only jpg', () => assert.equal(run('/avatar.jpg', 'image/quality,q_50').uri, '/filters:quality(50)/avatar.jpg'));
  t('quality only png -> original (OSS ignores)', () => assert.equal(run('/avatar.png', 'image/quality,q_50').uri, '/avatar.png'));
  t('Q absolute', () => assert.equal(run('/a.jpg', 'image/quality,Q_80').uri, '/filters:quality(80)/a.jpg'));
  t('p_30', () => assert.equal(run('/sku.jpg', 'image/resize,p_30').uri, '/filters:proportion(0.3)/sku.jpg'));
  t('p_60 + webp', () => assert.equal(run('/sku.jpg', 'image/resize,p_60/format,webp').uri, '/filters:format(webp):proportion(0.6)/sku.jpg'));
  t('fit width', () => assert.equal(run('/detail.jpg', 'image/resize,w_800').uri, '/800x0/filters:no_upscale()/detail.jpg'));
  t('lfit w+h', () => assert.equal(run('/d.jpg', 'image/resize,m_lfit,w_800,h_600').uri, '/fit-in/800x600/filters:no_upscale()/d.jpg'));
  t('srcset 2560', () => assert.equal(run('/home/banner.jpg', 'image/resize,w_2560/format,webp').uri, '/2560x0/filters:format(webp):no_upscale()/home/banner.jpg'));
  t('placeholder 80', () => assert.equal(run('/card.jpg', 'image/resize,w_80/quality,q_20/format,webp').uri, '/80x0/filters:format(webp):quality(20):no_upscale()/card.jpg'));
  t('gif -> webp keeps animation', () => assert.equal(run('/anim.gif', 'image/resize,w_400/format,webp').uri, '/400x0/filters:format(webp):animated(true):no_upscale()/anim.gif'));
  t('gif -> avif no animated flag', () => assert.equal(run('/anim.gif', 'image/resize,w_400/format,avif').uri, '/400x0/filters:format(avif):no_upscale()/anim.gif'));
  t('jpg -> webp no animated flag', () => assert.equal(run('/a.jpg', 'image/format,webp').uri, '/filters:format(webp)/a.jpg'));
  t('animated webp src resize keeps animation', () => assert.equal(run('/a.webp', 'image/resize,w_400').uri, '/400x0/filters:animated(true):no_upscale()/a.webp'));
  t('animated webp src quality only', () => assert.equal(run('/a.webp', 'image/quality,q_80').uri, '/filters:animated(true):quality(80)/a.webp'));
  t('animated webp src -> webp explicit', () => assert.equal(run('/a.WEBP', 'image/resize,w_400/format,webp').uri, '/400x0/filters:format(webp):animated(true):no_upscale()/a.WEBP'));
  t('webp src -> gif no flag (DIT animates gif output)', () => assert.equal(run('/a.webp', 'image/resize,w_400/format,gif').uri, '/400x0/filters:format(gif):no_upscale()/a.webp'));
  t('webp src -> avif / jpg no flag', () => {
    assert.equal(run('/a.webp', 'image/resize,w_400/format,avif').uri, '/400x0/filters:format(avif):no_upscale()/a.webp');
    assert.equal(run('/a.webp', 'image/format,jpg').uri, '/filters:format(jpeg)/a.webp');
  });
  t('webp src no-op -> original', () => assert.equal(run('/a.webp', 'image/interlace,1').uri, '/a.webp'));
  t('gif src no format -> no flag (DIT animates gif)', () => assert.equal(run('/anim.gif', 'image/resize,w_240').uri, '/240x0/filters:no_upscale()/anim.gif'));
  t('gif quality ignored',() => assert.equal(run('/anim.gif', 'image/resize,w_400/quality,q_80').uri, '/400x0/filters:no_upscale()/anim.gif'));
  t('download jpg', () => assert.equal(run('/wall.png', 'image/format,jpg').uri, '/filters:format(jpeg)/wall.png'));
  t('video snapshot rejected', () => {
    const r = run('/v/home.mp4', 'video/snapshot,t_1000,f_jpg,w_800');
    assert.equal(r.statusCode, 400);
    assert.equal(r.headers['x-image-error'].value, 'video-not-supported');
  });

  // Other OSS resize modes
  t('pad', () => assert.equal(run('/a.jpg', 'image/resize,m_pad,w_400,h_400,color_000000').uri, '/fit-in/400x400/filters:fill(000000):no_upscale()/a.jpg'));
  t('pad single side -> square', () => assert.equal(run('/a.jpg', 'image/resize,m_pad,w_300').uri, '/fit-in/300x300/filters:fill(FFFFFF):no_upscale()/a.jpg'));
  t('fill (cover crop)', () => assert.equal(run('/a.jpg', 'image/resize,m_fill,w_200,h_100').uri, '/200x100/filters:no_upscale()/a.jpg'));
  t('fixed (stretch)', () => assert.equal(run('/a.jpg', 'image/resize,m_fixed,w_200,h_100').uri, '/200x100/filters:stretch():no_upscale()/a.jpg'));
  t('fixed single side = proportional', () => assert.equal(run('/a.jpg', 'image/resize,m_fixed,h_100').uri, '/0x100/filters:no_upscale()/a.jpg'));
  t('limit_0 allows upscale', () => assert.equal(run('/a.jpg', 'image/resize,w_3000,limit_0').uri, '/3000x0/a.jpg'));
  t('auto-orient', () => assert.equal(run('/a.jpg', 'image/auto-orient,1/resize,w_400').uri, '/400x0/filters:rotate():no_upscale()/a.jpg'));
  t('interlace ignored', () => assert.equal(run('/a.jpg', 'image/resize,w_400/interlace,1').uri, '/400x0/filters:no_upscale()/a.jpg'));
  t('url-encoded process', () => assert.equal(run('/a.jpg', 'image%2Fresize%2Cw_400%2Fformat%2Cwebp').uri, '/400x0/filters:format(webp):no_upscale()/a.jpg'));

  // Unsupported -> original (default ON_UNSUPPORTED = 'original')
  t('mfit w+h -> original', () => assert.equal(run('/a.jpg', 'image/resize,m_mfit,w_200,h_100').uri, '/a.jpg'));
  t('l_ -> original', () => assert.equal(run('/a.jpg', 'image/resize,l_400').uri, '/a.jpg'));
  t('crop -> original', () => assert.equal(run('/a.jpg', 'image/crop,w_100,h_100').uri, '/a.jpg'));
  t('unknown style -> original', () => assert.equal(run('/a.jpg', 'style/small').uri, '/a.jpg'));
  t('bmp -> original', () => assert.equal(run('/a.jpg', 'image/format,bmp').uri, '/a.jpg'));
  t('x-oss-process removed from query', () => assert.equal(run('/a.jpg', 'image/crop,w_1').querystring, ''));

  // Limits -> 400
  t('too large', () => assert.equal(run('/a.jpg', 'image/resize,w_99999').statusCode, 400));
  t('bad quality', () => assert.equal(run('/a.jpg', 'image/quality,q_0').statusCode, 400));
  t('bad p', () => assert.equal(run('/a.jpg', 'image/resize,p_0').statusCode, 400));

  // Official behaviour kept
  t('official: query filtered + sorted', () => {
    const r = handler(ev('/a.jpg', { width: '400', format: 'webp', foo: '1' }));
    assert.equal(r.querystring, 'format=webp&width=400');
  });
  t('official: accept normalised', () => {
    const r = handler(ev('/a.jpg', {}, 'image/avif,image/webp,*/*'));
    assert.equal(r.headers.accept.value, 'image/webp');
  });
  t('other query params dropped after translation', () => {
    const r = handler(ev('/a.jpg', { [P]: 'image/resize,w_400', v: '123' }));
    assert.equal(r.uri, '/400x0/filters:no_upscale()/a.jpg');
    assert.equal(r.querystring, '');
  });
}

// ---------- Mode 2: function on the existing S3 behavior, switches origin for image requests ----------
{
  t('origin switch for x-oss-process', () => {
    const { handler, calls } = load('dit-image-api');
    const r = handler(ev('/a.jpg', { [P]: 'image/resize,w_400' }));
    assert.equal(r.uri, '/400x0/filters:no_upscale()/a.jpg');
    assert.deepEqual(calls, ['dit-image-api']);
  });
  t('plain request stays on S3 untouched', () => {
    const { handler, calls } = load('dit-image-api');
    const r = handler(ev('/a.jpg', { v: '1' }, 'image/avif,image/webp'));
    assert.equal(r.uri, '/a.jpg');
    assert.equal(r.headers.accept.value, 'image/avif,image/webp');
    assert.equal(r.querystring.v.value, '1');
    assert.deepEqual(calls, []);
  });
  t('unsupported -> original from S3, no switch', () => {
    const { handler, calls } = load('dit-image-api');
    const r = handler(ev('/a.jpg', { [P]: 'image/crop,w_1' }));
    assert.equal(r.uri, '/a.jpg');
    assert.equal(r.querystring[P], undefined);
    assert.deepEqual(calls, []);
  });
  t('png quality-only -> original from S3, no switch', () => {
    const { handler, calls } = load('dit-image-api');
    assert.equal(handler(ev('/avatar.png', { [P]: 'image/quality,q_50' })).uri, '/avatar.png');
    assert.deepEqual(calls, []);
  });
  t('new-style thumbor path also switches', () => {
    const { handler, calls } = load('dit-image-api');
    handler(ev('/400x0/filters:format(webp)/a.jpg'));
    assert.deepEqual(calls, ['dit-image-api']);
  });
  t('official query params also switch', () => {
    const { handler, calls } = load('dit-image-api');
    handler(ev('/a.jpg', { width: '400' }));
    assert.deepEqual(calls, ['dit-image-api']);
  });
  t('unsubstituted placeholder = no switch', () => {
    const code = src.replace(/^import cf from 'cloudfront';\s*/, '');
    const calls = [];
    const h = new Function('cf', 'console', code + '\nreturn handler;')({ selectRequestOriginById: (id) => calls.push(id) }, { log() {} });
    h(ev('/a.jpg', { [P]: 'image/resize,w_400' }));
    assert.deepEqual(calls, []);
  });
}

// ---------- Static checks ----------
t('size <= 10 KB with a 64-char origin id', () => {
  const sized = src.replace('${ImageOriginIdParameter}', 'x'.repeat(64));
  assert.ok(Buffer.byteLength(sized) <= 10240, 'bytes=' + Buffer.byteLength(sized));
});
t('ASCII only', () => assert.ok(/^[\x00-\x7f]*$/.test(src)));
t('only one ${ placeholder (Fn::Sub safe)', () => assert.equal(src.split('${').length - 1, 1));

console.log(`passed ${pass}, failed ${fail.length}`);
for (const f of fail) console.log('  FAIL ' + f);
console.log('function bytes: ' + Buffer.byteLength(src));
process.exit(fail.length ? 1 : 0);
