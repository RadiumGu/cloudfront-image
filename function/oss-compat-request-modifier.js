import cf from 'cloudfront';
// oss-compat viewer-request function, r2.
// Superset of DIT v8.1.3 apig-request-modifier.js: same Accept/query normalisation,
// plus Aliyun OSS "x-oss-process=image/..." -> Thumbor path translation.
// Runtime: cloudfront-js-2.0. Max size 10 KB. Keep ASCII only; the placeholder below must be
// the only dollar-brace sequence because the template wraps this code in Fn::Sub.

// Origin ID of the image API origin in the SAME distribution. Empty = this function sits on a
// behavior whose origin already is the image API (no origin switch).
var IMAGE_ORIGIN_ID = '${ImageOriginIdParameter}';
if (IMAGE_ORIGIN_ID.charAt(0) === '$') IMAGE_ORIGIN_ID = '';

var ON_UNSUPPORTED = 'original';   // 'original' = serve untransformed image, 'reject' = HTTP 400
var SKIP_QUALITY_ON_LOSSLESS = true; // OSS ignores quality on PNG; mimic it (also GIF)
var MAX_DIM = 4096;                // reject larger width/height
var ALLOWED_WIDTHS = [];           // e.g. [80,400,900,1280,1920,2560]; empty = any width <= MAX_DIM
var STYLES = {};                   // OSS style name -> 'image/...', e.g. {small: 'image/resize,w_400'}

var ALLOWED_PARAMS = ['signature', 'expires', 'format', 'fit', 'width', 'height', 'rotate', 'flip', 'flop', 'grayscale'];
var FORMATS = { webp: 'webp', avif: 'avif', jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif' };
var THUMBOR_RE = /^\/(fit-in\/|\d+x\d+\/|filters:)/;

function handler(event) {
  var req = event.request;
  var qs = req.querystring || {};
  var proc = lastValue(qs['x-oss-process']);
  var toImage = false;

  if (proc !== undefined) {
    delete qs['x-oss-process'];
    var r = translate(safeDecode(proc), req.uri);
    if (r.error) {
      console.log('oss-compat ' + r.error + ' uri=' + req.uri + ' p=' + proc);
      if (r.reject || ON_UNSUPPORTED === 'reject') return reject(r.error);
    } else if (r.uri !== req.uri) {
      req.uri = r.uri;
      toImage = true;
    }
  } else if (THUMBOR_RE.test(req.uri) || hasTransformParam(qs)) {
    toImage = true;
  }

  if (IMAGE_ORIGIN_ID && !toImage) {
    req.querystring = qs;   // plain request: stay on the default origin untouched
    return req;
  }

  // Same normalisation as the official function
  if (req.headers && req.headers.accept && req.headers.accept.value) {
    req.headers.accept.value = req.headers.accept.value.indexOf('image/webp') > -1 ? 'image/webp' : '';
  }
  req.querystring = filterQuery(qs).join('&');
  if (IMAGE_ORIGIN_ID) cf.selectRequestOriginById(IMAGE_ORIGIN_ID);
  return req;
}

// Returns {uri} or {error, reject?}
function translate(proc, uri) {
  if (proc.indexOf('style/') === 0) {
    var st = STYLES[proc.slice(6)];
    if (!st) return { error: 'unknown-style' };
    proc = st;
  }
  if (proc.indexOf('video/') === 0) return { error: 'video-not-supported', reject: true };
  if (proc.indexOf('image/') !== 0) return { error: 'unsupported-process' };

  var dot = uri.lastIndexOf('.');
  var cur = dot > 0 ? uri.slice(dot + 1).toLowerCase() : '';
  cur = FORMATS[cur] || cur;
  var srcFmt = cur;

  var w = 0, h = 0, fitIn = false, fill = '', stretch = false, ratio = 0, limit = true;
  var q = 0, fmt = '', rot = '', resized = false;
  var ops = proc.slice(6).split('/');

  for (var i = 0; i < ops.length; i++) {
    if (!ops[i]) continue;
    var parts = ops[i].split(',');
    var name = parts[0];
    var p = {};
    for (var j = 1; j < parts.length; j++) {
      var k = parts[j].indexOf('_');
      if (k > 0) p[parts[j].slice(0, k)] = parts[j].slice(k + 1);
    }

    if (name === 'resize') {
      if (resized) return { error: 'resize-twice' };
      resized = true;
      if (p.limit === '0') limit = false;
      if (p.p !== undefined) {
        if (p.w || p.h) return { error: 'resize-p-with-wh' };
        ratio = parseFloat(p.p) / 100;
        if (!(ratio > 0 && ratio <= 10)) return { error: 'bad-p', reject: true };
        continue;
      }
      w = toInt(p.w);
      h = toInt(p.h);
      if (w < 0 || h < 0) return { error: 'bad-size', reject: true };
      if (!w && !h) return { error: 'resize-without-wh' };
      var m = p.m || 'lfit';
      var both = w > 0 && h > 0;
      if (m === 'fill' || m === 'pad') {
        if (!w) w = h;
        if (!h) h = w;
        fitIn = m === 'pad';
        if (m === 'pad') fill = (p.color || 'FFFFFF').replace(/[^0-9a-fA-F]/g, '');
      } else if (m === 'lfit' || m === 'mfit' || m === 'fixed') {
        if (both && m === 'mfit') return { error: 'resize-m-mfit' };
        if (both && m === 'fixed') stretch = true;
        if (both && m === 'lfit') fitIn = true;
      } else {
        return { error: 'resize-m-' + m };
      }
      if (w > MAX_DIM || h > MAX_DIM) return { error: 'size-too-large', reject: true };
      if (ALLOWED_WIDTHS.length && w && ALLOWED_WIDTHS.indexOf(w) < 0) return { error: 'width-not-allowed', reject: true };
    } else if (name === 'quality') {
      var n = toInt(p.Q !== undefined ? p.Q : p.q);
      if (!(n >= 1 && n <= 100)) return { error: 'bad-quality', reject: true };
      if (SKIP_QUALITY_ON_LOSSLESS && (cur === 'png' || cur === 'gif')) continue;
      q = n;
    } else if (name === 'format') {
      var f = FORMATS[(parts[1] || '').toLowerCase()];
      if (!f) return { error: 'format-' + parts[1] };
      fmt = f;
      cur = f;
    } else if (name === 'auto-orient') {
      if (parts[1] === '1') rot = 'rotate()';
    } else if (name === 'rotate') {
      var deg = toInt(parts[1]);
      if (!(deg >= 0 && deg <= 360)) return { error: 'bad-rotate', reject: true };
      if (deg % 360) rot = 'rotate(' + deg + ')';
    } else if (name === 'interlace') {
      // progressive JPEG flag: no equivalent, ignored
    } else {
      return { error: 'op-' + name };
    }
  }

  var flt = [];
  if (fmt) flt.push('format(' + fmt + ')');
  // DIT reads all frames only when the OUTPUT type is gif, so webp output from a gif or an
  // animated webp source needs animated(true); DIT falls back to one page for static images.
  // Not added for jpeg/png/avif output (all frames would be stacked into one tall image).
  var anim = (fmt || srcFmt) === 'webp' && (srcFmt === 'gif' || srcFmt === 'webp');
  if (anim) flt.push('animated(true)');
  if (q) flt.push('quality(' + q + ')');
  if (ratio) flt.push('proportion(' + ratio + ')');
  if (fill) flt.push('fill(' + fill + ')');
  if (stretch) flt.push('stretch()');
  if (rot) flt.push(rot);
  if ((w || h) && limit) flt.push('no_upscale()');
  if (anim && flt.length === 1 && !(w || h)) flt = [];   // nothing else to do: serve the original

  var prefix = (fitIn ? '/fit-in' : '') + (w || h ? '/' + w + 'x' + h : '') + (flt.length ? '/filters:' + flt.join(':') : '');
  return { uri: prefix + uri };
}

function filterQuery(qs) {
  var out = [];
  for (var key in qs) {
    if (ALLOWED_PARAMS.indexOf(key) < 0) continue;
    var v = lastValue(qs[key]);
    if (v !== undefined) out.push(key + '=' + v);
  }
  return out.sort();
}

function hasTransformParam(qs) {
  for (var key in qs) {
    if (key !== 'signature' && key !== 'expires' && ALLOWED_PARAMS.indexOf(key) >= 0) return true;
  }
  return false;
}

function lastValue(o) {
  if (!o) return undefined;
  if (o.multiValue && o.multiValue.length) return o.multiValue[o.multiValue.length - 1].value;
  return o.value;
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch (e) { return s; }
}

function toInt(s) {
  if (s === undefined || s === '') return 0;
  var n = parseInt(s, 10);
  return isNaN(n) ? -1 : n;
}

function reject(msg) {
  return {
    statusCode: 400,
    statusDescription: 'Bad Request',
    headers: { 'x-image-error': { value: msg }, 'cache-control': { value: 'max-age=60' } }
  };
}
