/* The board at the top of the page.

   A real ChArUco board (DICT_4X4_50, 8 x 6 squares of 30 mm) in front of a virtual pinhole camera.
   The 35 inner corners are projected into a 640 px wide image and pixel noise is added to them. The pose
   is then solved back from those 35 image points alone: homography, decomposition, Gauss-Newton on the
   reprojection error. "Error" on the page is the distance between that answer and the true position. */
(function () {
  'use strict';
  var cv = document.getElementById('board');
  if (!cv || !cv.getContext) return;
  var ctx = cv.getContext('2d');
  var scene = cv.closest('.scene');
  var page = document.getElementById('page');
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var COLS = 8, ROWS = 6, SQ = 30, MK = 22.5, EDGE = 9;       // mm
  var VW = 640, F = 820, NOISE = 0.2;                          // px of the virtual camera
  // DICT_4X4_50, ids 0 to 23, read out of OpenCV. Most significant bit = top left.
  var BITS = [0xB532, 0x0F9A, 0x332D, 0x9946, 0x549E, 0x79CD, 0x9E2E, 0xC4F2, 0xFEDA, 0xCF56, 0xF991, 0x11A7,
              0x0EB7, 0x2A0F, 0x24B1, 0x263E, 0x4665, 0x6600, 0x6C5E, 0x76AF, 0x868B, 0xB02B, 0xCCD5, 0xDD82];
  var WHITE = '#F5F5F2', BLACK = '#0B0C0D', RED = '#FF4B3E', GREEN = '#17C964', BLUE = '#4D74FF';

  /* ── small linear algebra ─────────────────────────────── */
  function mul(A, B) {
    var C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (var i = 0; i < 3; i++) for (var j = 0; j < 3; j++) for (var k = 0; k < 3; k++) C[i][j] += A[i][k] * B[k][j];
    return C;
  }
  function apply(R, t, X, Y, Z) {
    return [R[0][0] * X + R[0][1] * Y + R[0][2] * Z + t[0],
            R[1][0] * X + R[1][1] * Y + R[1][2] * Z + t[1],
            R[2][0] * X + R[2][1] * Y + R[2][2] * Z + t[2]];
  }
  function solveLinear(A, b) {                                  // Gaussian elimination with partial pivoting
    var n = b.length, i, j, k;
    for (i = 0; i < n; i++) {
      var p = i;
      for (j = i + 1; j < n; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j;
      if (Math.abs(A[p][i]) < 1e-14) return null;
      var tr = A[i]; A[i] = A[p]; A[p] = tr;
      var tb = b[i]; b[i] = b[p]; b[p] = tb;
      for (j = i + 1; j < n; j++) {
        var f = A[j][i] / A[i][i];
        for (k = i; k < n; k++) A[j][k] -= f * A[i][k];
        b[j] -= f * b[i];
      }
    }
    for (i = n - 1; i >= 0; i--) {
      for (j = i + 1; j < n; j++) b[i] -= A[i][j] * b[j];
      b[i] /= A[i][i];
    }
    return b;
  }
  function rodrigues(w) {
    var a = Math.hypot(w[0], w[1], w[2]);
    if (a < 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    var x = w[0] / a, y = w[1] / a, z = w[2] / a, c = Math.cos(a), s = Math.sin(a), v = 1 - c;
    return [[c + x * x * v, x * y * v - z * s, x * z * v + y * s],
            [y * x * v + z * s, c + y * y * v, y * z * v - x * s],
            [z * x * v - y * s, z * y * v + x * s, c + z * z * v]];
  }
  function rad(d) { return d * Math.PI / 180; }

  /* ── pose back from image points ──────────────────────── */
  // obj: board points in mm around its centre (Z = 0); img: pixels around the image centre
  function solvePose(obj, img) {
    var n = obj.length, S = 100, i, j, k, r;
    var N = [], g = [];
    for (i = 0; i < 8; i++) { N.push([0, 0, 0, 0, 0, 0, 0, 0]); g.push(0); }
    for (i = 0; i < n; i++) {
      var X = obj[i][0] / S, Y = obj[i][1] / S, x = img[i][0] / F, y = img[i][1] / F;
      var rows = [[X, Y, 1, 0, 0, 0, -x * X, -x * Y], [0, 0, 0, X, Y, 1, -y * X, -y * Y]], rhs = [x, y];
      for (r = 0; r < 2; r++) for (j = 0; j < 8; j++) {
        g[j] += rows[r][j] * rhs[r];
        for (k = 0; k < 8; k++) N[j][k] += rows[r][j] * rows[r][k];
      }
    }
    var h = solveLinear(N, g);
    if (!h) return null;
    var c1 = [h[0] / S, h[3] / S, h[6] / S], c2 = [h[1] / S, h[4] / S, h[7] / S];
    var l = 2 / (Math.hypot(c1[0], c1[1], c1[2]) + Math.hypot(c2[0], c2[1], c2[2]));
    var t = [l * h[2], l * h[5], l];
    // nearest orthonormal pair to the two scaled columns
    var a = [0, 0, 0], b = [0, 0, 0];
    for (i = 0; i < 3; i++) { a[i] = c1[i] + c2[i]; b[i] = c1[i] - c2[i]; }
    var na = Math.hypot(a[0], a[1], a[2]); for (i = 0; i < 3; i++) a[i] /= na;
    var ab = a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; for (i = 0; i < 3; i++) b[i] -= ab * a[i];
    var nb = Math.hypot(b[0], b[1], b[2]); for (i = 0; i < 3; i++) b[i] /= nb;
    var q = Math.SQRT1_2, r1 = [], r2 = [];
    for (i = 0; i < 3; i++) { r1[i] = (a[i] + b[i]) * q; r2[i] = (a[i] - b[i]) * q; }
    var r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    var R = [[r1[0], r2[0], r3[0]], [r1[1], r2[1], r3[1]], [r1[2], r2[2], r3[2]]];

    for (var it = 0; it < 8; it++) {                            // Gauss-Newton on the reprojection error
      var H = [], e = [0, 0, 0, 0, 0, 0];
      for (i = 0; i < 6; i++) H.push([0, 0, 0, 0, 0, 0]);
      for (i = 0; i < n; i++) {
        var q0 = apply(R, [0, 0, 0], obj[i][0], obj[i][1], 0);
        var P = [q0[0] + t[0], q0[1] + t[1], q0[2] + t[2]], iz = 1 / P[2];
        // dP/dw = -[q0]x, dP/dt = I
        var dP = [[0, q0[2], -q0[1], 1, 0, 0], [-q0[2], 0, q0[0], 0, 1, 0], [q0[1], -q0[0], 0, 0, 0, 1]];
        for (var ax = 0; ax < 2; ax++) {
          var J = [], res = img[i][ax] - F * P[ax] * iz;
          for (j = 0; j < 6; j++) J[j] = F * (dP[ax][j] - P[ax] * iz * dP[2][j]) * iz;
          for (j = 0; j < 6; j++) { e[j] += J[j] * res; for (k = 0; k < 6; k++) H[j][k] += J[j] * J[k]; }
        }
      }
      var d = solveLinear(H, e);
      if (!d) break;
      R = mul(rodrigues(d), R);
      t = [t[0] + d[3], t[1] + d[4], t[2] + d[5]];
      if (Math.hypot(d[3], d[4], d[5]) < 1e-6) break;
    }
    return { R: R, t: t };
  }

  /* ── the scene ────────────────────────────────────────── */
  var HW = COLS * SQ / 2, HH = ROWS * SQ / 2;
  var OBJ = [];
  for (var cj = 1; cj < ROWS; cj++) for (var ci = 1; ci < COLS; ci++) OBJ.push([ci * SQ - HW, cj * SQ - HH]);
  // u runs right and v runs down on the board, as printed
  var REST = { yaw: -24, pitch: 40, roll: 7, z: 470 };
  var FRONT = { yaw: 0, pitch: 0, roll: 0, z: 760 };
  var cur = copy(reduce ? REST : FRONT), aim = copy(REST), shown = reduce ? 1 : 0, clock = 0;
  var pose = null, truth = null, W = 0, H = 0, dpr = 1;

  function copy(o) { return { yaw: o.yaw, pitch: o.pitch, roll: o.roll, z: o.z }; }
  function truePose(s) {
    var a = rad(-s.pitch), b = rad(s.yaw), c = rad(s.roll);   // pitch up = the near edge comes closer, as on a table
    var Rx = [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
    var Ry = [[Math.cos(b), 0, Math.sin(b)], [0, 1, 0], [-Math.sin(b), 0, Math.cos(b)]];
    var Rz = [[Math.cos(c), -Math.sin(c), 0], [Math.sin(c), Math.cos(c), 0], [0, 0, 1]];
    return { R: mul(Rx, mul(Ry, Rz)), t: [0, 4, s.z] };
  }
  function gauss() { return Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random()); }
  function measure() {
    truth = truePose(cur);
    var img = OBJ.map(function (p) {
      var P = apply(truth.R, truth.t, p[0], p[1], 0);
      return [F * P[0] / P[2] + NOISE * gauss(), F * P[1] / P[2] + NOISE * gauss()];
    });
    pose = solvePose(OBJ, img);
    return img;
  }

  /* ── drawing ──────────────────────────────────────────── */
  function px(p) { var k = W / VW; return [W / 2 + p[0] * k, H / 2 + p[1] * k]; }
  function onBoard(x, y, z) {
    var P = apply(truth.R, truth.t, x - HW, y - HH, z || 0);
    return px([F * P[0] / P[2], F * P[1] / P[2]]);
  }
  function quad(x0, y0, x1, y1, colour) {
    var a = onBoard(x0, y0), b = onBoard(x1, y0), c = onBoard(x1, y1), d = onBoard(x0, y1);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c[0], c[1]); ctx.lineTo(d[0], d[1]);
    ctx.closePath(); ctx.fillStyle = colour; ctx.fill();
  }
  function draw(img) {
    if (!W) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    quad(-EDGE, -EDGE, COLS * SQ + EDGE, ROWS * SQ + EDGE, WHITE);
    var id = 0, pad = (SQ - MK) / 2, m = MK / 6;
    for (var j = 0; j < ROWS; j++) for (var i = 0; i < COLS; i++) {
      var x = i * SQ, y = j * SQ;
      if ((i + j) % 2 === 0) { quad(x, y, x + SQ, y + SQ, BLACK); continue; }
      var bits = BITS[id++], mx = x + pad, my = y + pad;
      quad(mx, my, mx + MK, my + MK, BLACK);
      for (var r = 0; r < 4; r++) for (var c = 0; c < 4; c++) {
        if (!(bits >> (15 - r * 4 - c) & 1)) continue;
        var e = 0.06;                                           // hides hairlines between neighbouring modules
        quad(mx + (c + 1) * m - e, my + (r + 1) * m - e, mx + (c + 2) * m + e, my + (r + 2) * m + e, WHITE);
      }
    }
    var n = Math.floor(shown * OBJ.length + 1e-6), s = Math.max(2.6, W / 190);
    ctx.lineWidth = Math.max(1.4, W / 380); ctx.strokeStyle = GREEN;
    for (var q = 0; q < n; q++) {
      var p = px(img[q]);
      ctx.strokeRect(p[0] - s, p[1] - s, 2 * s, 2 * s);
    }
    if (shown >= 1 && pose) axes();
  }
  function axes() {                                             // drawn with the solved pose, not the true one
    var L = 62, x0 = -HW, y0 = HH;
    function at(x, y, z) {
      var P = apply(pose.R, pose.t, x, y, z);
      return px([F * P[0] / P[2], F * P[1] / P[2]]);
    }
    var o = at(x0, y0, 0);
    [[at(x0, y0, -L), BLUE], [at(x0, y0 - L, 0), GREEN], [at(x0 + L, y0, 0), RED]].forEach(function (a) {
      var e = a[0], an = Math.atan2(e[1] - o[1], e[0] - o[0]), w = Math.max(3, W / 170), hd = w * 3.2;
      ctx.lineCap = 'butt'; ctx.lineWidth = w; ctx.strokeStyle = ctx.fillStyle = a[1];
      ctx.beginPath(); ctx.moveTo(o[0], o[1]);
      ctx.lineTo(e[0] - hd * 0.8 * Math.cos(an), e[1] - hd * 0.8 * Math.sin(an)); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(e[0], e[1]);
      ctx.lineTo(e[0] - hd * Math.cos(an - 0.42), e[1] - hd * Math.sin(an - 0.42));
      ctx.lineTo(e[0] - hd * Math.cos(an + 0.42), e[1] - hd * Math.sin(an + 0.42));
      ctx.closePath(); ctx.fill();
    });
    ctx.fillStyle = WHITE; ctx.beginPath(); ctx.arc(o[0], o[1], Math.max(3, W / 170), 0, 2 * Math.PI); ctx.fill();
  }

  /* ── the three numbers under it ───────────────────────── */
  var outD = document.getElementById('pose-d'), outA = document.getElementById('pose-a'), outE = document.getElementById('pose-e');
  var saidAt = -1;
  function num(v, d) {
    var s = v.toFixed(d);
    return page && page.getAttribute('data-lang') === 'tr' ? s.replace('.', ',') : s;
  }
  function say(force) {
    if (!pose || !outD || (!force && clock - saidAt < 0.12)) return;
    saidAt = clock;
    var t = pose.t, u = truth.t;
    outD.textContent = num(Math.hypot(t[0], t[1], t[2]), 1) + ' mm';
    outA.textContent = num(Math.acos(Math.min(1, Math.abs(pose.R[2][2]))) * 180 / Math.PI, 1) + '°';
    outE.textContent = num(Math.hypot(t[0] - u[0], t[1] - u[1], t[2] - u[2]), 2) + ' mm';
  }

  /* ── clock: runs while something moves, then stops ────── */
  var raf = 0, last = null, visible = true, img = null;
  function moving() {
    return shown < 1 || Math.abs(cur.yaw - aim.yaw) + Math.abs(cur.pitch - aim.pitch) + Math.abs(cur.roll - aim.roll) + Math.abs(cur.z - aim.z) / 8 > 0.03;
  }
  function frame(ts) {
    raf = 0;
    if (last === null) last = ts;
    var dt = Math.min(0.05, (ts - last) / 1000); last = ts; clock += dt;
    var k = reduce ? 1 : 1 - Math.exp(-dt * 4.2);
    ['yaw', 'pitch', 'roll', 'z'].forEach(function (n) { cur[n] += (aim[n] - cur[n]) * k; });
    if (clock > 0.9) shown = Math.min(1, shown + dt / 0.9);
    img = measure(); draw(img); say(!moving());
    if (moving() && visible && !document.hidden) raf = requestAnimationFrame(frame); else last = null;
  }
  function kick() { if (!raf && W && visible && !document.hidden) { last = null; raf = requestAnimationFrame(frame); } }

  /* ── moving it: pointer, finger, arrow keys ───────────── */
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  var grab = null;
  scene.addEventListener('pointermove', function (e) {
    if (shown < 1) return;
    var r = scene.getBoundingClientRect();
    if (e.pointerType === 'mouse') {
      aim.yaw = clamp(((e.clientX - r.left) / r.width - 0.5) * 100, -50, 50);
      aim.pitch = clamp(((e.clientY - r.top) / r.height) * 70 - 4, -4, 62);
    } else if (grab) {
      aim.yaw = clamp(grab.yaw + (e.clientX - grab.x) * 0.35, -50, 50);
      aim.pitch = clamp(grab.pitch + (e.clientY - grab.y) * 0.35, -4, 62);
    }
    kick();
  });
  scene.addEventListener('pointerdown', function (e) {
    if (e.pointerType !== 'mouse') grab = { x: e.clientX, y: e.clientY, yaw: aim.yaw, pitch: aim.pitch };
  });
  ['pointerup', 'pointercancel'].forEach(function (n) { scene.addEventListener(n, function () { grab = null; }); });
  scene.addEventListener('pointerleave', function (e) {
    if (e.pointerType === 'mouse') { aim.yaw = REST.yaw; aim.pitch = REST.pitch; kick(); }
  });
  cv.addEventListener('keydown', function (e) {
    var s = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key];
    if (!s) return;
    e.preventDefault();
    aim.yaw = clamp(aim.yaw + s[0], -50, 50); aim.pitch = clamp(aim.pitch + s[1], -4, 62);
    kick();
  });

  function resize() {
    var w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w === W && h === H && cv.width === Math.round(w * dpr)) return;
    W = w; H = h;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    if (!img) img = measure();
    draw(img); say(true); kick();
  }
  if (window.ResizeObserver) new ResizeObserver(resize).observe(cv); else window.addEventListener('resize', resize);
  if (window.IntersectionObserver) new IntersectionObserver(function (es) {
    visible = es[es.length - 1].isIntersecting; if (visible) kick();
  }).observe(scene);
  document.addEventListener('visibilitychange', kick);
  if (page) new MutationObserver(function () { say(true); }).observe(page, { attributes: true, attributeFilter: ['data-lang'] });
  resize();
})();
