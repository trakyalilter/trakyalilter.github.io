/* The inspection graph under "Vision pipeline editor".

   A synthetic camera frame is rendered, then processed for real in the page: luma, Gaussian blur, Otsu
   threshold, 4-connected blobs, Moore contour trace, count >= 7, verdict, outputs. */
(function(){
  "use strict";
  var fig = document.getElementById('pipe');
  var cv = document.getElementById('pipe-cv');
  if (!fig || !cv || !cv.getContext) return;
  var ctx = cv.getContext('2d');
  var page = document.getElementById('page');
  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var rs = getComputedStyle(fig);
  var TAU = Math.PI * 2;

  /* ── palette: CSS tokens → canvas colours ─────────────── */
  var KEYS = ['--scope-bg','--scope-grid','--surface','--surface-2','--line','--line-2','--ink',
              '--ink-2','--ink-3','--accent','--accent-mark','--data-mark','--ok','--bad'];
  var C = {}, cKey = '', themeGen = 0, rgbaCache = {};
  function pal(){
    var k = rs.getPropertyValue('--scope-bg') + rs.getPropertyValue('--ink') + rs.getPropertyValue('--ok');
    if (k !== cKey){
      cKey = k; themeGen++; rgbaCache = {};
      KEYS.forEach(function(n){ C[n] = rs.getPropertyValue(n).trim(); });
    }
    return C;
  }
  function rgba(hex, a){
    var key = hex + a;
    if (rgbaCache[key]) return rgbaCache[key];
    var h = hex.replace('#', '');
    if (h.length === 3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
    var n = parseInt(h, 16);
    var out = isNaN(n) ? hex : 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
    rgbaCache[key] = out;
    return out;
  }
  function clamp01(v){ return v < 0 ? 0 : v > 1 ? 1 : v; }
  function easeIO(k){ k = clamp01(k); return k < .5 ? 2*k*k : 1 - Math.pow(-2*k + 2, 2) / 2; }
  function easeOut(k){ k = clamp01(k); return 1 - Math.pow(1 - k, 3); }
  function easeBack(k){ k = clamp01(k); var c = 1.9; return 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2); }

  /* ── the scene: a fixture tray with seven turned flanges ── */
  var IW = 256, IH = 168, N = IW * IH, MIN_AREA = 80, LIMIT = 7, PR = 19;
  var SLOTS = [[50,50],[106,50],[162,50],[218,50],[78,117],[134,117],[190,117]];

  function rng(seed){                       // mulberry32 — same frame every visit
    return function(){
      seed = (seed + 0x6D2B79F5) | 0;
      var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function renderScene(seed, miss){
    var r = rng(seed), px = new Uint8ClampedArray(N * 4);
    var parts = [], specks = [], s, q;
    for (s = 0; s < SLOTS.length; s++){
      if (s === miss) continue;
      parts.push({ x: SLOTS[s][0] + (r() - .5) * 5, y: SLOTS[s][1] + (r() - .5) * 5,
                   rot: r() * Math.PI / 2, gain: .92 + r() * .13 });
    }
    var nSpeck = r() < .65 ? 1 + (r() * 2 | 0) : 0;      // loose chips — too small to count
    for (q = 0; q < nSpeck; q++){
      specks.push({ x: 10 + r() * (IW - 20), y: r() < .5 ? 78 + r() * 11 : 146 + r() * 14, rad: 1.3 + r() * .8 });
    }
    var lx = -.6, ly = -.8;                                   // light from the upper left
    for (var y = 0; y < IH; y++){
      for (var x = 0; x < IW; x++){
        var fx = x + .5, fy = y + .5;
        var vx = fx / IW - .5, vy = fy / IH - .5;
        var f = (1.04 - .62 * (vx*vx + vy*vy)) * (1 - .10 * vx - .12 * vy);
        // pockets machined into the tray: dark recess with a lit lip
        for (s = 0; s < SLOTS.length; s++){
          var pdx = fx - SLOTS[s][0], pdy = fy - SLOTS[s][1], pd2 = pdx*pdx + pdy*pdy;
          if (pd2 < (PR + 4) * (PR + 4)){ f *= Math.sqrt(pd2) > PR + 2.6 ? 1.2 : .7; break; }
        }
        // soft cast shadows, thrown down and to the right
        for (q = 0; q < parts.length; q++){
          var sdx = fx - parts[q].x - 2.4, sdy = fy - parts[q].y - 3, sd = Math.sqrt(sdx*sdx + sdy*sdy);
          if (sd < PR + 2) f *= .6 + .4 * clamp01((sd - PR + 2) / 4);
        }
        var R = 44 * f, G = 70 * f, B = 96 * f;              // blue anodised plate
        for (q = 0; q < parts.length; q++){
          var P = parts[q], dx = fx - P.x, dy = fy - P.y, d = Math.sqrt(dx*dx + dy*dy);
          if (d > PR + .6) continue;
          var cov = clamp01(PR + .5 - d);
          var lam = d > .01 ? (dx * lx + dy * ly) / d : 0;
          var face = d > PR - 1.8 ? .6 + .26 * lam              // outer chamfer
                   : .87 + .11 * lam * (d / PR) + .035 * Math.sin(d * 2.7);   // turned face
          if (d > 6.2 && d < 7.4) face *= .72;                 // bore chamfer
          var hole = clamp01(6.4 - d);                           // centre bore
          for (var h = 0; h < 4; h++){                           // four bolt holes
            var an = P.rot + h * Math.PI / 2;
            var hx = fx - P.x - 12.2 * Math.cos(an), hy = fy - P.y - 12.2 * Math.sin(an);
            var hc = clamp01(2.3 - Math.sqrt(hx*hx + hy*hy));
            if (hc > hole) hole = hc;
          }
          var pr = 212 * face * P.gain, pg = 184 * face * P.gain, pb = 128 * face * P.gain;
          pr = pr * (1 - hole) + 20 * hole; pg = pg * (1 - hole) + 24 * hole; pb = pb * (1 - hole) + 30 * hole;
          R = R * (1 - cov) + pr * cov; G = G * (1 - cov) + pg * cov; B = B * (1 - cov) + pb * cov;
        }
        for (q = 0; q < specks.length; q++){
          var kx = fx - specks[q].x, ky = fy - specks[q].y;
          var kc = clamp01(specks[q].rad + .5 - Math.sqrt(kx*kx + ky*ky));
          if (kc > 0){ R = R * (1 - kc) + 226 * kc; G = G * (1 - kc) + 222 * kc; B = B * (1 - kc) + 212 * kc; }
        }
        var n = (r() + r() - 1) * 15;                          // sensor noise
        var o = (y * IW + x) * 4;
        px[o] = R + n; px[o + 1] = G + n; px[o + 2] = B + n * 1.1; px[o + 3] = 255;
      }
    }
    return px;
  }

  /* ── the processing, for real ──────────────────────────── */
  function blurH(src, dst){                 // binomial [1 4 6 4 1] / 16, clamped edges
    for (var y = 0; y < IH; y++){
      var row = y * IW;
      for (var x = 0; x < IW; x++){
        var x0 = x > 1 ? x - 2 : 0, x1 = x > 0 ? x - 1 : 0, x3 = x < IW - 1 ? x + 1 : IW - 1, x4 = x < IW - 2 ? x + 2 : IW - 1;
        dst[row + x] = (src[row + x0] + 4 * src[row + x1] + 6 * src[row + x] + 4 * src[row + x3] + src[row + x4]) / 16;
      }
    }
  }
  function blurV(src, dst){
    for (var y = 0; y < IH; y++){
      var y0 = (y > 1 ? y - 2 : 0) * IW, y1 = (y > 0 ? y - 1 : 0) * IW, y2 = y * IW,
          y3 = (y < IH - 1 ? y + 1 : IH - 1) * IW, y4 = (y < IH - 2 ? y + 2 : IH - 1) * IW;
      for (var x = 0; x < IW; x++){
        dst[y2 + x] = (src[y0 + x] + 4 * src[y1 + x] + 6 * src[y2 + x] + 4 * src[y3 + x] + src[y4 + x]) / 16;
      }
    }
  }

  // Moore-neighbour trace of one blob's outer boundary (8-neighbourhood, clockwise)
  var DX = [-1,-1, 0, 1, 1, 1, 0,-1], DY = [ 0,-1,-1,-1, 0, 1, 1, 1];
  function dirOf(dx, dy){ for (var k = 0; k < 8; k++) if (DX[k] === dx && DY[k] === dy) return k; return 0; }
  function trace(lab, id, sx, sy){
    function on(x, y){ return x >= 0 && y >= 0 && x < IW && y < IH && lab[y * IW + x] === id; }
    var pts = [sx, sy], x = sx, y = sy, back = 0, p1x = -1, p1y = -1, n = 0;
    for (;;){
      var found = -1;
      for (var k = 1; k <= 8; k++){ var d = (back + k) & 7; if (on(x + DX[d], y + DY[d])){ found = d; break; } }
      if (found < 0) break;
      var pd = (found + 7) & 7, nx = x + DX[found], ny = y + DY[found];
      if (n === 0){ p1x = nx; p1y = ny; }
      else if (x === sx && y === sy && nx === p1x && ny === p1y) break;
      back = dirOf(x + DX[pd] - nx, y + DY[pd] - ny);
      x = nx; y = ny; n++;
      pts.push(x, y);
      if (n > 5000) break;
    }
    // light circular smoothing so the drawn outline reads as a contour, not a staircase
    var m = pts.length / 2, out = new Float32Array(m * 2), cum = new Float32Array(m + 1), W = m > 12 ? 2 : 0;
    for (var i = 0; i < m; i++){
      var ax = 0, ay = 0;
      for (var j = -W; j <= W; j++){ var q = ((i + j) % m + m) % m; ax += pts[2 * q]; ay += pts[2 * q + 1]; }
      out[2 * i] = ax / (2 * W + 1) + .5; out[2 * i + 1] = ay / (2 * W + 1) + .5;
    }
    for (i = 1; i <= m; i++){
      var a = (i - 1) * 2, b = (i % m) * 2;
      cum[i] = cum[i - 1] + Math.hypot(out[b] - out[a], out[b + 1] - out[a + 1]);
    }
    return { p: out, c: cum, n: m };
  }

  function analyse(fr, dry){
    var t0 = performance.now(), i, rgb = fr.rgb;
    var g = new Float32Array(N);
    for (i = 0; i < N; i++){ var o = i * 4; g[i] = .299 * rgb[o] + .587 * rgb[o + 1] + .114 * rgb[o + 2]; }
    var b = new Float32Array(g), t = new Float32Array(N);
    blurH(b, t); blurV(t, b); blurH(b, t); blurV(t, b);          // σ ≈ 1.4 px
    var hist = new Float64Array(256), sum = 0;
    for (i = 0; i < N; i++){ var v = b[i] | 0; hist[v < 0 ? 0 : v > 255 ? 255 : v]++; }
    for (i = 0; i < 256; i++) sum += i * hist[i];
    var wB = 0, sB = 0, best = -1, T = 0;
    for (i = 0; i < 256; i++){                                     // Otsu: maximise between-class variance
      wB += hist[i]; if (!wB) continue;
      var wF = N - wB; if (!wF) break;
      sB += i * hist[i];
      var mB = sB / wB, mF = (sum - sB) / wF, bv = wB * wF * (mB - mF) * (mB - mF);
      if (bv > best){ best = bv; T = i; }
    }
    var bin = new Uint8Array(N);
    for (i = 0; i < N; i++) bin[i] = b[i] > T + 0.5 ? 1 : 0;
    var lab = new Int32Array(N), stack = new Int32Array(N), blobs = [], rejected = 0, id = 0;
    for (i = 0; i < N; i++){                                       // 4-connected components
      if (!bin[i] || lab[i]) continue;
      id++;
      var sp = 0, area = 0, sx = 0, sy = 0;
      stack[sp++] = i; lab[i] = id;
      while (sp){
        var j = stack[--sp], jx = j % IW, jy = (j / IW) | 0;
        area++; sx += jx; sy += jy;
        if (jx > 0      && bin[j - 1]  && !lab[j - 1]) { lab[j - 1] = id;  stack[sp++] = j - 1; }
        if (jx < IW - 1 && bin[j + 1]  && !lab[j + 1]) { lab[j + 1] = id;  stack[sp++] = j + 1; }
        if (jy > 0      && bin[j - IW] && !lab[j - IW]){ lab[j - IW] = id; stack[sp++] = j - IW; }
        if (jy < IH - 1 && bin[j + IW] && !lab[j + IW]){ lab[j + IW] = id; stack[sp++] = j + IW; }
      }
      if (area < MIN_AREA){ rejected++; continue; }
      var c = trace(lab, id, i % IW, (i / IW) | 0);
      c.cx = sx / area + .5; c.cy = sy / area + .5; c.area = area;
      blobs.push(c);
    }
    fr.ms = performance.now() - t0;
    fr.T = T; fr.blobs = blobs; fr.count = blobs.length; fr.rejected = rejected;
    fr.pass = fr.count >= LIMIT;
    if (dry) return;
    fr.cam  = bitmap(function(d){ d.set(rgb); });
    fr.gray = bitmap(function(d){ fillGray(d, g, 1); });
    fr.blur = bitmap(function(d){ fillGray(d, b, 1); });
    fr.bin  = bitmap(function(d){ for (var k = 0; k < N; k++){ var o = k * 4, w = bin[k] ? 255 : 0; d[o] = d[o + 1] = d[o + 2] = w; d[o + 3] = 255; } });
    fr.dim  = bitmap(function(d){ fillGray(d, b, .38); });
    fr.rgb = null;
  }
  function fillGray(d, src, gain){
    for (var k = 0; k < N; k++){ var o = k * 4, v = src[k] * gain; d[o] = d[o + 1] = d[o + 2] = v; d[o + 3] = 255; }
  }
  function bitmap(fill){
    var c = document.createElement('canvas');
    c.width = IW; c.height = IH;
    var x = c.getContext('2d'), im = x.createImageData(IW, IH);
    fill(im.data);
    x.putImageData(im, 0, 0);
    return c;
  }

  // frame k: even frames carry all seven parts, odd frames are missing one
  var EMPTY = [5, 1, 3, 6, 0, 4, 2], warm = false;
  function makeFrame(k){
    var seed = 0x51F7 + k * 7919;
    var miss = k % 2 === 0 ? -1 : EMPTY[((k - 1) / 2) % EMPTY.length];
    var fr = { k: k, id: 412 + k, miss: miss, rgb: renderScene(seed, miss) };
    if (!warm){ warm = true; analyse({ rgb: fr.rgb }, true); }   // first pass only wakes the JIT; not timed
    analyse(fr);
    return fr;
  }

  /* ── layout: nodes on a grid, wires between them ───────── */
  var Lx = null, cw = 0, ch = 0, dpr = 1;
  function layout(w){
    var big = w >= 560;
    var P = big ? { cols: 4, m: 20, gx: w >= 820 ? 40 : 30, gy: 52, hd: 34, pad: 8, ft: 27, mg: 8 }
                : { cols: 3, m: 12, gx: 14, gy: 28, hd: 23, pad: 4, ft: 0, mg: 4 };
    var W = (w - 2 * P.m - (P.cols - 1) * P.gx) / P.cols;
    var tw = W - 2 * P.pad, th = Math.round(tw * IH / IW);
    var nh = P.hd + P.pad + th + (P.ft || P.pad);
    var rows = Math.ceil(8 / P.cols);
    var L = { big: big, P: P, W: W, nh: nh, H: Math.round(2 * P.m + rows * nh + (rows - 1) * P.gy),
              nodes: [], outs: [], wires: [], fan: [] };
    for (var i = 0; i < 8; i++){
      var col = i % P.cols, row = (i / P.cols) | 0;
      var x = P.m + col * (W + P.gx), y = P.m + row * (nh + P.gy);
      L.nodes.push({ x: x, y: y, w: W, h: nh, row: row, py: y + nh / 2,
                     tx: x + P.pad, ty: y + P.hd + P.pad, tw: tw, th: th });
    }
    // the last slot holds the three output nodes, stacked, spanning to the right edge
    var g = L.nodes[7], gw = (P.cols - (7 % P.cols)) * (W + P.gx) - P.gx, mh = (nh - 2 * P.mg) / 3;
    for (var k = 0; k < 3; k++) L.outs.push({ x: g.x, y: g.y + k * (mh + P.mg), w: gw, h: mh, py: g.y + k * (mh + P.mg) + mh / 2 });
    for (i = 0; i < 6; i++){
      var a = L.nodes[i], b = L.nodes[i + 1], x1 = a.x + a.w, x2 = b.x;
      if (a.row === b.row) L.wires.push(path([[x1, a.py], [x2, b.py]], 0, false));
      else {
        var e = Math.min(14, P.m - 4), ym = a.y + nh + P.gy / 2;
        L.wires.push(path([[x1, a.py], [x1 + e, a.py], [x1 + e, ym], [x2 - e, ym], [x2 - e, b.py], [x2, b.py]], Math.min(10, P.gy / 3), true));
      }
    }
    var v = L.nodes[6];
    for (k = 0; k < 3; k++) L.fan.push(bez(v.x + v.w, v.py, L.outs[k].x, L.outs[k].py));
    return L;
  }
  // polyline with rounded corners → {p: flat points, c: cumulative length, L}
  function path(pts, r, cr){
    var out = [pts[0][0], pts[0][1]];
    for (var i = 1; i < pts.length - 1; i++){
      var p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
      var d1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]), d2 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
      var rr = Math.min(r, d1 / 2, d2 / 2);
      var ax = p1[0] - (p1[0] - p0[0]) / d1 * rr, ay = p1[1] - (p1[1] - p0[1]) / d1 * rr;
      var bx = p1[0] + (p2[0] - p1[0]) / d2 * rr, by = p1[1] + (p2[1] - p1[1]) / d2 * rr;
      out.push(ax, ay);
      for (var s = 1; s <= 6; s++){ var t = s / 6, u = 1 - t; out.push(u*u*ax + 2*u*t*p1[0] + t*t*bx, u*u*ay + 2*u*t*p1[1] + t*t*by); }
    }
    out.push(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    return finish(out, cr);
  }
  function bez(x1, y1, x2, y2){
    var dx = Math.max(12, (x2 - x1) * .55), out = [];
    for (var s = 0; s <= 28; s++){
      var t = s / 28, u = 1 - t;
      out.push(u*u*u*x1 + 3*u*u*t*(x1 + dx) + 3*u*t*t*(x2 - dx) + t*t*t*x2,
               u*u*u*y1 + 3*u*u*t*y1 + 3*u*t*t*y2 + t*t*t*y2);
    }
    return finish(out, false);
  }
  function finish(out, cr){
    var n = out.length / 2, c = new Float32Array(n);
    for (var i = 1; i < n; i++) c[i] = c[i - 1] + Math.hypot(out[2*i] - out[2*i - 2], out[2*i + 1] - out[2*i - 1]);
    return { p: out, c: c, n: n, L: c[n - 1], cr: cr };
  }
  function pointAt(P, s){
    if (s <= 0) return [P.p[0], P.p[1]];
    if (s >= P.L) return [P.p[2*P.n - 2], P.p[2*P.n - 1]];
    var lo = 0, hi = P.n - 1;
    while (hi - lo > 1){ var mid = (lo + hi) >> 1; if (P.c[mid] < s) lo = mid; else hi = mid; }
    var k = (s - P.c[lo]) / ((P.c[hi] - P.c[lo]) || 1);
    return [P.p[2*lo] + (P.p[2*hi] - P.p[2*lo]) * k, P.p[2*lo + 1] + (P.p[2*hi + 1] - P.p[2*lo + 1]) * k];
  }
  function strokeRange(P, s0, s1){
    if (s1 <= s0) return;
    var a = pointAt(P, s0);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]);
    for (var i = 1; i < P.n; i++){
      if (P.c[i] <= s0) continue;
      if (P.c[i] >= s1) break;
      ctx.lineTo(P.p[2*i], P.p[2*i + 1]);
    }
    var b = pointAt(P, s1);
    ctx.lineTo(b[0], b[1]); ctx.stroke();
  }

  /* ── one inspection cycle, in seconds ──────────────────── */
  var T_NODE = [.8, .45, .5, .55, 1.25, .6, .4];   // camera … verdict
  var T_WIRE = .26, T_CR = .6, T_FAN = .4, T_OUT = .5, T_HOLD = 2.3, T_LEAD = .15;
  var S = null;
  function schedule(){
    var a = [], e = [], w = [], t = T_LEAD, i;
    for (i = 0; i < 7; i++){
      a[i] = t; e[i] = t + T_NODE[i]; t = e[i];
      if (i < 6){ var d = Lx.wires[i].cr ? T_CR : T_WIRE; w[i] = [t, t + d]; t += d; }
    }
    var fan = [], oa = [], oe = [];
    for (var k = 0; k < 3; k++){ var t0 = t + k * .08; fan[k] = [t0, t0 + T_FAN]; oa[k] = t0 + T_FAN; oe[k] = oa[k] + T_OUT; }
    S = { a: a, e: e, w: w, fan: fan, oa: oa, oe: oe, len: oe[2] + T_HOLD };
  }

  /* ── words on the canvas ───────────────────────────────── */
  var TXT = {
    en: { title: ['Camera', 'Grayscale', 'Gaussian blur', 'Threshold', 'Find contours', 'Count ≥ 7', 'Verdict'],
          short: ['Camera', 'Gray', 'Blur', 'Threshold', 'Contours', 'Count ≥ 7', 'Verdict'],
          foot: ['frame', 'luma', '5×5, twice', 'Otsu', 'area ≥ 80 px', 'limit', 'rule'],
          found: ' found', pass: 'Pass', fail: 'Fail', sigma: 'σ 1.4',
          outs: ['Modbus TCP', 'OPC UA', 'NG image'], res: 'result → ', cnt: 'count → ', saved: 'saved #', skip: 'skipped' },
    tr: { title: ['Kamera', 'Gri ton', 'Gauss bulanıklığı', 'Eşik', 'Kontur bul', 'Sayı ≥ 7', 'Karar'],
          short: ['Kamera', 'Gri', 'Bulanık', 'Eşik', 'Kontur', 'Sayı ≥ 7', 'Karar'],
          foot: ['kare', 'luma', '5×5, iki kez', 'Otsu', 'alan ≥ 80 px', 'sınır', 'kural'],
          found: ' bulundu', pass: 'Geçti', fail: 'Kaldı', sigma: 'σ 1,4',
          outs: ['Modbus TCP', 'OPC UA', 'NG görüntü'], res: 'sonuç → ', cnt: 'sayı → ', saved: 'kayıt #', skip: 'atlandı' }
  };
  var FACE = 'Barlow, "Segoe UI", system-ui, sans-serif';
  function pad4(n){ return ('000' + n).slice(-4); }
  function fit(s, maxW){
    if (maxW <= 8) return '';
    if (ctx.measureText(s).width <= maxW) return s;
    while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
    return s + '…';
  }
  function rr(c, x, y, w, h, r){
    c.beginPath();
    c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath();
  }

  /* ── static layer: dotted editor canvas + node shadows ─── */
  var bg = document.createElement('canvas'), bgKey = '';
  function paintBg(){
    var key = themeGen + ':' + cw + 'x' + ch + '@' + dpr;
    if (key === bgKey) return;
    bgKey = key;
    bg.width = Math.round(cw * dpr); bg.height = Math.round(ch * dpr);
    var b = bg.getContext('2d');
    b.setTransform(dpr, 0, 0, dpr, 0, 0);
    b.fillStyle = C['--scope-bg']; b.fillRect(0, 0, cw, ch);
    b.fillStyle = C['--scope-grid'];
    var step = Lx.big ? 18 : 14;
    for (var y = step / 2; y < ch; y += step)
      for (var x = step / 2; x < cw; x += step) b.fillRect(x - .8, y - .8, 1.6, 1.6);
    b.save();
    b.shadowColor = 'rgba(0,0,0,.22)'; b.shadowBlur = 14; b.shadowOffsetY = 4;
    b.fillStyle = C['--surface'];
    Lx.nodes.slice(0, 7).concat(Lx.outs).forEach(function(n){ rr(b, n.x + 1, n.y + 1, n.w - 2, n.h - 2, 3); b.fill(); });
    b.restore();
  }

  /* ── wires: base line, travelling pulse, afterglow ─────── */
  function drawWire(P, t, fires){
    var big = Lx.big, am = C['--accent-mark'];
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.lineWidth = big ? 1.6 : 1.3; ctx.strokeStyle = C['--line-2'];
    strokeRange(P, 0, P.L);
    if (!fires || ct < t[0]) return 0;
    var k = clamp01((ct - t[0]) / (t[1] - t[0])), s = easeIO(k) * P.L;
    var glow = ct < t[1] ? 1 : Math.max(0, 1 - (ct - t[1]) / 1.1);
    if (glow <= 0) return 0;
    ctx.lineWidth = big ? 2.2 : 1.8; ctx.strokeStyle = rgba(am, (.8 * glow).toFixed(3));
    strokeRange(P, 0, s);
    if (ct < t[1]){
      var h = pointAt(P, s), tailS = Math.max(0, s - (big ? 46 : 30)), tl = pointAt(P, tailS);
      var gr = ctx.createLinearGradient(tl[0], tl[1], h[0], h[1]);
      gr.addColorStop(0, rgba(am, 0)); gr.addColorStop(1, rgba(am, 1));
      ctx.lineWidth = big ? 3.4 : 2.6; ctx.strokeStyle = gr;
      strokeRange(P, tailS, s);
      var rg = ctx.createRadialGradient(h[0], h[1], 0, h[0], h[1], big ? 11 : 8);
      rg.addColorStop(0, rgba(am, .6)); rg.addColorStop(1, rgba(am, 0));
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(h[0], h[1], big ? 11 : 8, 0, TAU); ctx.fill();
      ctx.fillStyle = am; ctx.beginPath(); ctx.arc(h[0], h[1], big ? 3 : 2.3, 0, TAU); ctx.fill();
    }
    return glow;
  }
  function port(x, y, hot){
    ctx.beginPath(); ctx.arc(x, y, Lx.big ? 3.6 : 2.8, 0, TAU);
    ctx.fillStyle = hot > .2 ? C['--accent-mark'] : C['--surface']; ctx.fill();
    ctx.lineWidth = 1.2; ctx.strokeStyle = hot > .2 ? C['--accent-mark'] : C['--ink-3']; ctx.stroke();
  }

  /* ── node chrome ───────────────────────────────────────── */
  function nodeBox(n, run, k){
    var P = Lx.P, am = C['--accent-mark'];
    rr(ctx, n.x + .5, n.y + .5, n.w - 1, n.h - 1, 3);
    ctx.fillStyle = C['--surface']; ctx.fill();
    if (run){ ctx.lineWidth = 5; ctx.strokeStyle = rgba(am, .16); ctx.stroke(); }
    ctx.lineWidth = run ? 1.5 : 1; ctx.strokeStyle = run ? am : C['--line-2']; ctx.stroke();
    if (P.hd && n.h > P.hd + 4){
      ctx.fillStyle = C['--line']; ctx.fillRect(n.x + 1, n.y + P.hd, n.w - 2, 1);
      if (run){ ctx.fillStyle = am; ctx.fillRect(n.x + 1, n.y + P.hd - .5, (n.w - 2) * clamp01(k), 2); }
    }
  }
  function header(n, i, run, T){
    var P = Lx.P, big = Lx.big, cy = n.y + P.hd / 2 + .5, dr = big ? 3.2 : 2.4, dx = n.x + P.pad + dr;
    if (run){ ctx.fillStyle = rgba(C['--accent-mark'], .28); ctx.beginPath(); ctx.arc(dx, cy, dr + 2.6, 0, TAU); ctx.fill(); }
    ctx.fillStyle = run ? C['--accent-mark'] : C['--ok'];
    ctx.beginPath(); ctx.arc(dx, cy, dr, 0, TAU); ctx.fill();
    var tx = dx + dr + (big ? 8 : 5), right = n.x + n.w - P.pad;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    if (big){ ctx.font = '600 16px ' + FACE; ctx.fillStyle = C['--ink']; ctx.fillText(fit(T.title[i], right - tx), tx, cy + .5); }
    else {
      ctx.font = '500 ' + Math.max(11, Math.min(14, n.w * .105)).toFixed(1) + 'px ' + FACE;
      ctx.fillStyle = C['--ink']; ctx.fillText(fit(T.short[i], right - tx), tx, cy + .5);
    }
  }
  function footer(n, label, value, strong){
    var P = Lx.P;
    if (!P.ft) return;
    var y = n.ty + n.th + P.ft / 2 + 1, l = n.tx, r = n.tx + n.tw;
    ctx.font = '400 13.5px ' + FACE; ctx.textBaseline = 'middle';
    ctx.textAlign = 'right'; ctx.fillStyle = strong ? C['--accent'] : C['--ink-2'];
    ctx.fillText(value, r, y);
    var vw = value ? ctx.measureText(value).width + 10 : 0;
    ctx.textAlign = 'left'; ctx.fillStyle = C['--ink-3'];
    ctx.fillText(fit(label, n.tw - vw), l, y);
  }

  /* ── node bodies ───────────────────────────────────────── */
  var prev = null, cur = null, nxt = null, ct = 0;
  function img(bmp, n){ ctx.drawImage(bmp, 0, 0, IW, IH, n.tx, n.ty, n.tw, n.th); }
  function thumbEdge(n){ ctx.lineWidth = 1; ctx.strokeStyle = C['--line']; ctx.strokeRect(n.tx - .5, n.ty - .5, n.tw + 1, n.th + 1); }
  function tagIn(n, s){                       // compact layout: the key value sits inside the thumbnail
    if (Lx.P.ft || !s) return;
    ctx.font = '500 11px ' + FACE; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    var w = ctx.measureText(s).width + 8;
    ctx.fillStyle = 'rgba(8,10,12,.78)'; ctx.fillRect(n.tx, n.ty + n.th - 15, w, 15);
    ctx.fillStyle = '#FFFFFF'; ctx.fillText(s, n.tx + 4, n.ty + n.th - 7);
  }
  function wipe(n, key, st, k, vertical){
    if (st !== 1){ img((st === 2 ? cur : prev)[key], n); return; }
    img(prev[key], n);
    var e = easeIO(k), am = C['--accent-mark'];
    ctx.save(); ctx.beginPath();
    if (vertical) ctx.rect(n.tx, n.ty, n.tw, n.th * e); else ctx.rect(n.tx, n.ty, n.tw * e, n.th);
    ctx.clip(); img(cur[key], n); ctx.restore();
    var g, d = 14;
    if (vertical){
      var sy = n.ty + n.th * e;
      g = ctx.createLinearGradient(0, sy - d, 0, sy); g.addColorStop(0, rgba(am, 0)); g.addColorStop(1, rgba(am, .5));
      ctx.fillStyle = g; ctx.fillRect(n.tx, Math.max(n.ty, sy - d), n.tw, Math.min(d, sy - n.ty));
      ctx.fillStyle = am; ctx.fillRect(n.tx, sy - 1, n.tw, 1.6);
    } else {
      var sx = n.tx + n.tw * e;
      g = ctx.createLinearGradient(sx - d, 0, sx, 0); g.addColorStop(0, rgba(am, 0)); g.addColorStop(1, rgba(am, .5));
      ctx.fillStyle = g; ctx.fillRect(Math.max(n.tx, sx - d), n.ty, Math.min(d, sx - n.tx), n.th);
      ctx.fillStyle = am; ctx.fillRect(sx - 1, n.ty, 1.6, n.th);
    }
  }
  function cameraBody(n, st, k){
    var kk = st === 1 ? clamp01((k - .1) / .9) : k;
    wipe(n, 'cam', st === 1 && kk <= 0 ? 0 : st, kk, true);
    if (st === 1 && k < .34){                  // strobe
      ctx.fillStyle = 'rgba(255,253,246,' + (.8 * (1 - k / .34)).toFixed(3) + ')';
      ctx.fillRect(n.tx, n.ty, n.tw, n.th);
    }
  }
  function outline(b, n, f){
    var sx = n.tw / IW, sy = n.th / IH, lim = b.c[b.n] * f, p = b.p, m = b.n, tip = null;
    ctx.beginPath(); ctx.moveTo(n.tx + p[0] * sx, n.ty + p[1] * sy);
    for (var i = 1; i <= m; i++){
      var q = i % m;
      if (b.c[i] > lim){
        var a = i - 1, t = (lim - b.c[a]) / ((b.c[i] - b.c[a]) || 1);
        tip = [n.tx + (p[2*a] + (p[2*q] - p[2*a]) * t) * sx, n.ty + (p[2*a + 1] + (p[2*q + 1] - p[2*a + 1]) * t) * sy];
        ctx.lineTo(tip[0], tip[1]);
        break;
      }
      ctx.lineTo(n.tx + p[2*q] * sx, n.ty + p[2*q + 1] * sy);
    }
    if (!tip) ctx.closePath();
    ctx.stroke();
    return tip;
  }
  function contourBody(n, st, k){
    var gr = C['--ok'], big = Lx.big, j;
    if (st === 1 && k < .18){ img(prev.dim, n); ctx.globalAlpha = k / .18; img(cur.dim, n); ctx.globalAlpha = 1; }
    else img(st === 0 ? prev.dim : cur.dim, n);
    ctx.lineWidth = big ? 1.7 : 1.2; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    if (st === 0 || (st === 1 && k < .18)){
      ctx.strokeStyle = st === 0 ? gr : rgba(gr, (1 - k / .18).toFixed(3));
      for (j = 0; j < prev.blobs.length; j++){ outline(prev.blobs[j], n, 1); }
      if (st === 0) marks(prev, n);
      return;
    }
    var list = cur.blobs, m = list.length || 1, span = .74 / m;
    for (j = 0; j < list.length; j++){
      var kk = st === 2 ? 1 : clamp01((k - .2 - j * span) / (span * 1.7));
      if (kk <= 0) continue;
      ctx.strokeStyle = gr;
      var tip = outline(list[j], n, easeIO(kk));
      if (tip){ ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(tip[0], tip[1], big ? 2.4 : 1.8, 0, TAU); ctx.fill(); }
    }
    if (st === 2) marks(cur, n);
  }
  function marks(fr, n){                         // centroid crosses once a blob is closed
    var sx = n.tw / IW, sy = n.th / IH, s = Lx.big ? 2.6 : 1.8;
    ctx.strokeStyle = C['--bad']; ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (var j = 0; j < fr.blobs.length; j++){
      var x = n.tx + fr.blobs[j].cx * sx, y = n.ty + fr.blobs[j].cy * sy;
      ctx.moveTo(x - s, y); ctx.lineTo(x + s, y); ctx.moveTo(x, y - s); ctx.lineTo(x, y + s);
    }
    ctx.stroke();
  }
  function panel(n){ rr(ctx, n.tx, n.ty, n.tw, n.th, 2); ctx.fillStyle = C['--surface-2']; ctx.fill(); }
  function countBody(n, st, k){
    var fr = st === 0 ? prev : cur, cnt = fr.count;
    var shown = st === 1 ? Math.floor(clamp01((k - .12) / .68) * cnt + 1e-6) : cnt;
    var settled = st !== 1 || k > .84;
    var col = !settled ? C['--ink'] : fr.pass ? C['--ok'] : C['--bad'];
    panel(n);
    var cx = n.tx + n.tw / 2, fs = Math.round(Math.min(n.th * .48, 72));
    ctx.font = '600 ' + fs + 'px ' + FACE; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = col; ctx.fillText(String(shown), cx, n.ty + n.th * .4);
    var r = Math.max(2.4, Math.min(6, n.tw / 32)), gap = r * 3, x0 = cx - (LIMIT - 1) * gap / 2, py = n.ty + n.th * .79;
    for (var i = 0; i < LIMIT; i++){
      ctx.beginPath(); ctx.arc(x0 + i * gap, py, r, 0, TAU);
      if (i < shown){ ctx.fillStyle = settled ? col : C['--accent-mark']; ctx.fill(); }
      else {
        var miss = settled && !fr.pass;
        ctx.lineWidth = miss ? 1.4 : 1; ctx.strokeStyle = miss ? C['--bad'] : C['--line-2'];
        if (miss && ctx.setLineDash) ctx.setLineDash([2, 2]);
        ctx.stroke();
        if (ctx.setLineDash) ctx.setLineDash([]);
      }
    }
  }
  function pill(n, fr, T, scale, alpha){
    var txt = fr.pass ? T.pass : T.fail, col = fr.pass ? C['--ok'] : C['--bad'];
    var fs = Math.round(Math.max(12, Math.min(n.th * .22, 30)));
    ctx.font = '600 ' + fs + 'px ' + FACE;
    var w = ctx.measureText(txt).width + fs * 1.4, h = Math.round(fs * 1.8);
    var cx = n.tx + n.tw / 2, cy = n.ty + n.th / 2;
    ctx.save(); ctx.globalAlpha = alpha; ctx.translate(cx, cy); ctx.scale(scale, scale);
    rr(ctx, -w / 2, -h / 2, w, h, 3);
    ctx.fillStyle = rgba(col, .14); ctx.fill();
    ctx.lineWidth = 1.5; ctx.strokeStyle = col; ctx.stroke();
    ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(txt, 0, 1);
    ctx.restore();
    return { w: w, h: h, cx: cx, cy: cy, col: col };
  }
  function verdictBody(n, st, k, T){
    panel(n);
    if (st === 0){ pill(n, prev, T, 1, 1); return; }
    if (st === 1 && k < .3){ pill(n, prev, T, 1 - .14 * (k / .3), 1 - k / .3); return; }
    var kk = st === 1 ? (k - .3) / .7 : 1, p = pill(n, cur, T, .8 + .2 * easeBack(kk), clamp01(kk * 2.4));
    var tb = ct - (S.a[6] + .3 * T_NODE[6]);            // ring burst for the first ~0.7 s
    if (tb < .7){
      var b = easeOut(tb / .7), grow = (Lx.big ? 16 : 9) * b;
      ctx.lineWidth = 1.5; ctx.strokeStyle = rgba(p.col, (.55 * (1 - b)).toFixed(3));
      rr(ctx, p.cx - p.w / 2 - grow, p.cy - p.h / 2 - grow, p.w + 2 * grow, p.h + 2 * grow, 4 + grow / 2);
      ctx.stroke();
    }
  }
  function outNode(j, T){
    var m = Lx.outs[j], a = S.oa[j], st = ct < a ? 0 : ct < S.oe[j] ? 1 : 2;
    var fr = st === 0 ? prev : cur, fires = j < 2 || !fr.pass, two = m.h >= 44;
    var run = st === 1 && fires;
    rr(ctx, m.x + .5, m.y + .5, m.w - 1, m.h - 1, 3);
    ctx.fillStyle = C['--surface']; ctx.fill();
    if (run){ ctx.lineWidth = 5; ctx.strokeStyle = rgba(C['--accent-mark'], .16); ctx.stroke(); }
    ctx.lineWidth = run ? 1.5 : 1; ctx.strokeStyle = run ? C['--accent-mark'] : C['--line-2']; ctx.stroke();
    var cy = m.y + m.h / 2, lr = Lx.big ? 3.8 : 2.7, lx = m.x + (Lx.big ? 13 : 8) + lr / 2;
    var col = j === 2 ? C['--bad'] : C['--data-mark'];
    if (fires){
      var fl = st === 0 ? 0 : clamp01(1 - (ct - a) / 1.1);
      if (fl > 0){
        var g = ctx.createRadialGradient(lx, cy, 0, lx, cy, lr + 10 * fl);
        g.addColorStop(0, rgba(col, (.6 * fl).toFixed(3))); g.addColorStop(1, rgba(col, 0));
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(lx, cy, lr + 10 * fl, 0, TAU); ctx.fill();
      }
      ctx.fillStyle = col; ctx.beginPath(); ctx.arc(lx, cy, lr, 0, TAU); ctx.fill();
    } else {
      ctx.lineWidth = 1.2; ctx.strokeStyle = C['--ink-3']; ctx.beginPath(); ctx.arc(lx, cy, lr, 0, TAU); ctx.stroke();
    }
    var val = j === 0 ? T.res + (fr.pass ? 1 : 0) : j === 1 ? T.cnt + fr.count : fr.pass ? T.skip : T.saved + pad4(fr.id);
    var tx = lx + lr + (Lx.big ? 9 : 6), right = m.x + m.w - (Lx.big ? 10 : 6);
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    if (two){
      ctx.font = '600 16px ' + FACE; ctx.fillStyle = C['--ink'];
      ctx.fillText(fit(T.outs[j], right - tx), tx, cy - 10);
      ctx.font = '400 14px ' + FACE; ctx.fillStyle = fires ? C['--ink-2'] : C['--ink-3'];
      ctx.fillText(fit(val, right - tx), tx, cy + 11);
    } else {
      ctx.font = '400 11.5px ' + FACE; ctx.textAlign = 'right'; ctx.fillStyle = fires ? C['--accent'] : C['--ink-3'];
      ctx.fillText(val, right, cy + .5);
      var vw = ctx.measureText(val).width + 8;
      ctx.font = '500 11.5px ' + FACE; ctx.textAlign = 'left'; ctx.fillStyle = C['--ink'];
      ctx.fillText(fit(T.outs[j], right - vw - tx), tx, cy + .5);
    }
  }

  /* ── one picture ───────────────────────────────────────── */
  var SWITCH = [.1, .5, .5, .5, 1, 1, .3];      // when each footer starts reporting the new frame
  function draw(){
    if (!Lx || !prev || !cw) return;
    pal();
    var T = TXT[lang()];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paintBg();
    ctx.drawImage(bg, 0, 0, cw, ch);
    var hot = [], i, j;
    for (j = 0; j < 6; j++) hot[j] = drawWire(Lx.wires[j], S.w[j], true);
    for (j = 0; j < 3; j++) hot[6 + j] = drawWire(Lx.fan[j], S.fan[j], j < 2 || !cur.pass);
    for (i = 0; i < 7; i++){
      var n = Lx.nodes[i], a = S.a[i], e = S.e[i];
      var st = ct < a ? 0 : ct < e ? 1 : 2, k = st === 1 ? (ct - a) / (e - a) : st === 2 ? 1 : 0;
      var fr = st === 2 || (st === 1 && k >= SWITCH[i]) ? cur : prev;
      nodeBox(n, st === 1, k);
      header(n, i, st === 1, T);
      if (i === 0){ cameraBody(n, st, k); footer(n, T.foot[0], '#' + pad4(fr.id)); tagIn(n, '#' + pad4(fr.id)); }
      else if (i === 1){ wipe(n, 'gray', st, k, false); footer(n, T.foot[1], 'BT.601'); }
      else if (i === 2){ wipe(n, 'blur', st, k, false); footer(n, T.foot[2], T.sigma); }
      else if (i === 3){ wipe(n, 'bin', st, k, false); footer(n, T.foot[3], 'T = ' + fr.T, true); tagIn(n, 'T ' + fr.T); }
      else if (i === 4){ contourBody(n, st, k); footer(n, T.foot[4], fr.count + T.found, true); tagIn(n, String(fr.count)); }
      else if (i === 5){ countBody(n, st, k); footer(n, T.foot[5], String(LIMIT)); }
      else { verdictBody(n, st, k, T); footer(n, T.foot[6], fr.count + (fr.pass ? ' ≥ ' : ' < ') + LIMIT); }
      if (i < 5) thumbEdge(n);
    }
    for (j = 0; j < 3; j++) outNode(j, T);
    for (i = 0; i < 7; i++){                    // ports sit on top of the node edges
      var nn = Lx.nodes[i];
      if (i > 0) port(nn.x, nn.py, hot[i - 1]);
      port(nn.x + nn.w, nn.py, i < 6 ? hot[i] : Math.max(hot[6], hot[7], hot[8]));
    }
    for (j = 0; j < 3; j++) port(Lx.outs[j].x, Lx.outs[j].py, hot[6 + j]);
  }
  function lang(){ return page && page.getAttribute('data-lang') === 'tr' ? 'tr' : 'en'; }

  /* ── sizing ─────────────────────────────────────────────── */
  var lastW = 0;
  function resize(){
    var w = Math.floor(cv.parentElement.clientWidth);
    if (!w) return false;
    var d = Math.min(window.devicePixelRatio || 1, 2);
    if (w === lastW && d === dpr && Lx) return true;
    lastW = w; dpr = d; cw = w;
    Lx = layout(w); ch = Lx.H;
    cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
    cv.style.height = ch + 'px';
    schedule();
    return true;
  }

  /* ── clock: runs only while visible, on screen and wanted ─ */
  var raf = 0, last = null, onScreen = false, playing = !reduce, view = 'run';
  function active(){ return playing && onScreen && !document.hidden && view === 'run' && cw > 0; }
  function tick(ts){
    raf = 0;
    if (last === null) last = ts;
    var dt = Math.min(.05, (ts - last) / 1000);
    last = ts;
    ct += dt;
    if (!nxt && ct > S.oe[2] + .5) nxt = makeFrame(cur.k + 1);   // next frame, prepared in the quiet part
    if (ct >= S.len){
      ct = Math.min(ct - S.len, .05);
      prev = cur; cur = nxt || makeFrame(cur.k + 1); nxt = null;
      showMs();
    }
    draw();
    if (active()) raf = requestAnimationFrame(tick);
  }
  function kick(){ last = null; if (active()){ if (!raf) raf = requestAnimationFrame(tick); } else draw(); }
  function stop(){ if (raf){ cancelAnimationFrame(raf); raf = 0; } last = null; }

  /* ── controls ───────────────────────────────────────────── */
  var msEl = fig.querySelector('.pipe-ms'), pp = document.getElementById('pipe-pp');
  var stEn = fig.querySelector('.pipe-state .en'), stTr = fig.querySelector('.pipe-state .tr');
  var LABEL = {
    en: cv.getAttribute('aria-label'),
    tr: 'Hareketli muayene akışı. Flanş dolu bir tepsinin sentetik kamera karesi gri ton, Gauss bulanıklığı, ' +
        'Otsu eşiği ve kontur bulma adımlarından geçiyor; bulunan parçalar yedi sınırına göre sayılıyor, ' +
        'geçti ya da kaldı kararı veriliyor ve sonuç Modbus TCP\'ye, OPC UA\'ya ve kalırsa NG görüntü kaydına yazılıyor.'
  };
  function showMs(){
    if (!msEl || !cur) return;
    var tr = lang() === 'tr', v = cur.ms < 1 ? '< 1' : cur.ms.toFixed(1);
    msEl.textContent = tr ? 'kare başına ' + v.replace('.', ',') + ' ms' : v + ' ms per frame';
  }
  function setPlaying(p){
    playing = p;
    fig.classList.toggle('paused', !p);
    if (stEn){ stEn.textContent = p ? 'Running in your browser' : 'Computed in your browser'; }
    if (stTr){ stTr.textContent = p ? 'Tarayıcınızda çalışıyor' : 'Tarayıcınızda hesaplandı'; }
    if (pp){
      pp.querySelector('path').setAttribute('d', p ? 'M1.5 1h2.5v8H1.5zM6 1h2.5v8H6z' : 'M2 1l7 4-7 4z');
      pp.querySelector('.en').textContent = p ? 'Pause' : 'Play';
      pp.querySelector('.tr').textContent = p ? 'Duraklat' : 'Oynat';
    }
    if (p) kick(); else { stop(); draw(); }
  }
  if (pp) pp.addEventListener('click', function(){ setPlaying(!playing); });

  var tabs = Array.prototype.slice.call(fig.querySelectorAll('.pipe-tabs button'));
  var views = Array.prototype.slice.call(fig.querySelectorAll('.pipe-view'));
  var caps = Array.prototype.slice.call(fig.querySelectorAll('[data-cap]'));
  function setView(v){
    view = v;
    tabs.forEach(function(b){ b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === v)); });
    views.forEach(function(el){ el.hidden = el.getAttribute('data-view') !== v; });
    caps.forEach(function(el){ el.hidden = el.getAttribute('data-cap') !== v; });
    if (pp) pp.hidden = v !== 'run';
    fig.classList.toggle('still', v !== 'run');
    if (v === 'run'){ resize(); kick(); } else stop();
  }
  tabs.forEach(function(b){ b.addEventListener('click', function(){ setView(b.getAttribute('data-view')); }); });

  /* ── start ──────────────────────────────────────────────── */
  prev = makeFrame(0);
  cur = reduce ? prev : makeFrame(1);
  resize();
  ct = reduce ? (S ? S.len - .001 : 0) : -.9;   // rest on a complete frame before the first trigger
  if (reduce) setPlaying(false);
  cv.setAttribute('aria-label', LABEL[lang()]);
  showMs();

  if ('IntersectionObserver' in window){
    new IntersectionObserver(function(es){
      var en = es[es.length - 1];
      onScreen = en.intersectionRatio >= .3 || (onScreen && en.isIntersecting);
      if (onScreen) kick(); else stop();
    }, { threshold: [0, .3] }).observe(cv);
  } else { onScreen = true; }
  document.addEventListener('visibilitychange', function(){ if (document.hidden) stop(); else kick(); });
  if (window.ResizeObserver) new ResizeObserver(function(){ if (resize()) kick(); }).observe(cv.parentElement);
  else window.addEventListener('resize', function(){ if (resize()) kick(); });
  if (page) new MutationObserver(function(){ cv.setAttribute('aria-label', LABEL[lang()]); showMs(); kick(); })
    .observe(page, { attributes: true, attributeFilter: ['data-lang'] });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function(){ kick(); });
  kick();
})();
