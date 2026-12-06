'use strict';
// 缩放 + 平移并发一致性回归（A/B 差分，定位与 diff-test.js 相同）
//
// 用户报告过：滚轮缩放的同时拖动画布，连线会乱飘错位。当时的缩放快速路径
// 把几何按「基准 scale」预乘、再用层 transform 承担差值；而平移分支走
// _panUpdateConnections 增量路径，只更新可见性、不重建 path 的 d，层变换被
// 清掉后几何停在旧基准，端点相对画布错位上千像素、连线条数也对不上。
//
// 本脚本同时驱动 A = git HEAD 原版、B = 当前工作区，逐帧执行完全相同的
// 「缩放 + 同时拖动」手势，把每条连线 path 起点的屏幕坐标（getScreenCTM）
// 排序成多重集后比较。随机连线 id 每次载入都不同，故按坐标集合比较。
//
// 用法: cd test && node zoom-pan-consistency-test.js
//      浏览器路径由台架解析（WEAVE_EDGE 可覆盖）；须在 git 仓库内运行，
//      原版取自 git HEAD。
const { launchBrowser } = require('./helpers/launch.js');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const NEW_FILE = path.join(ROOT, 'APPs', 'Weave.html');
const TMP_DIR = path.join(__dirname, 'tmp');
const ORIG_FILE = path.join(TMP_DIR, 'orig.html');
const SAMPLE = JSON.parse(fs.readFileSync(path.join(__dirname, 'samples', 'weave_250_nodes.json'), 'utf8').replace(/^\uFEFF/, ''));

fs.mkdirSync(TMP_DIR, { recursive: true });
// 原版 = git HEAD 中的 Weave.html（工作区改动未提交时正好是回归基准）
const orig = execFileSync('git', ['-c', 'safe.directory=' + ROOT, '-C', ROOT, 'show', 'HEAD:APPs/Weave.html']);
fs.writeFileSync(ORIG_FILE, orig);

const PROBE = () => {
  const pts = [];
  document.querySelectorAll('#linesSvg .line').forEach(e => {
    const m = e.getScreenCTM();
    if (!m || !e.getTotalLength()) return;
    const p = e.getPointAtLength(0);
    pts.push([+(m.a * p.x + m.c * p.y + m.e).toFixed(2),
              +(m.b * p.x + m.d * p.y + m.f).toFixed(2)]);
  });
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return { pts, transforms: ['linesSvg', 'regionsSvg', 'regionLabels', 'seqSvg', 'seqPinsSvg']
    .map(id => (document.getElementById(id).style.transform || '')) };
};

// 一段「滚轮缩放 + 同时拖动画布」的真实手势；每帧结束采样一次屏幕坐标。
const GESTURE = async () => {
  App.saveCanvas = () => {};
  App._loadFromData(window.__sample);
  App.scale = 0.9; App.panX = 500; App.panY = 400;
  App._refreshContainerCache(); App.renderCanvas({ center: false });
  const frames = [];
  for (let i = 0; i < 10; i++) {
    const next = 0.9 - i * 0.04;
    const fx = 640, fy = 400, old = App.scale;
    App.scale = next;
    App.panX = fx - ((fx - App.panX) / old) * next;
    App.panY = fy - ((fy - App.panY) / old) * next;
    App.applyViewTransform();

    // 同一帧里用户又拖动了画布（平移 mousemove 分支的真实调用链）
    App.panX += 17; App.panY += 9;
    App.clampPan();
    const world = App._getEl('canvasWorld');
    if (world) world.style.transform = 'translate(' + App.panX + 'px, ' + App.panY + 'px)';
    App._drawGrid();
    App.updateCoordDisplay();
    if (App._nodeCells && !App._linesRaf) App._panUpdateConnections();

    frames.push(window.__probe());
    await new Promise(r => requestAnimationFrame(r));
  }
  return frames;
};

(async () => {
  const { browser, cleanup } = await launchBrowser(false);
  const res = {};
  try {
    for (const [label, file] of [['原版', ORIG_FILE], ['当前版', NEW_FILE]]) {
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage();
      await page.evaluateOnNewDocument(() => { try { localStorage.clear(); } catch (e) {} });
      await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
      await page.waitForFunction('!!window.App && !!document.getElementById("canvasStage")', { timeout: 20000 });
      await page.evaluate(s => { window.__sample = s; }, SAMPLE);
      await page.evaluate(fn => { window.__probe = new Function('return (' + fn + ')')(); }, PROBE.toString());
      res[label] = await page.evaluate(GESTURE);
      await page.close(); await ctx.close();
    }
    const A = res['原版'], B = res['当前版'];
    let worst = 0, badFrames = 0;
    console.log('帧 | 原版线数 / 当前版线数 | 坐标最大偏差 | 不匹配点数');
    for (let f = 0; f < Math.min(A.length, B.length); f++) {
      const a = A[f].pts, b = B[f].pts;
      let maxD = 0, mism = 0;
      const n = Math.min(a.length, b.length);
      for (let i = 0; i < n; i++) {
        const d = Math.hypot(a[i][0] - b[i][0], a[i][1] - b[i][1]);
        if (d > maxD) maxD = d;
        if (d > 1) mism++;
      }
      mism += Math.abs(a.length - b.length);
      if (maxD > worst) worst = maxD;
      if (mism > 0 || maxD > 1) badFrames++;
      console.log(`${String(f + 1).padStart(2)} | ${String(a.length).padStart(4)} / ${String(b.length).padStart(4)} | ${maxD.toFixed(1).padStart(9)} px | ${String(mism).padStart(5)}`);
    }
    // 五个渲染层不得残留任何层 transform
    const layerTransforms = B.flatMap(f => f.transforms).filter(Boolean);
    if (layerTransforms.length) { console.log('❌ 当前版残留层 transform:', layerTransforms.slice(0, 5)); badFrames++; }
    console.log('\n最大坐标偏差', worst.toFixed(2), 'px；出现错位的帧', badFrames, '/', A.length);
    if (badFrames) { console.log('❌ 缩放+平移并发一致性失败'); process.exitCode = 1; }
    else console.log('✅ 缩放+平移并发：逐帧连线位置与原版一致');
  } finally { await cleanup(); }
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
