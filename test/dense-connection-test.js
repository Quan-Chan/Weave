'use strict';
// 【稠密连线 · GUI 守护】
// 250 节点有向全连接（62250 条连线）是已知会拖垮渲染的极端存档。
// 验证：加载后页面存活、连线层与「强制完整渲染」逐字一致、
// 重复渲染命中签名（不再逐条写 18 万个属性）、平移帧可交互。
//
// 存档在测试内按与 samples/gen-fullmesh.js 相同的布局规则生成后直接喂给
// 页面，不读磁盘上的大文件：压测存档体积过大，不入库（见 .gitignore）。
const { launchBrowser, openApp, assertions } = require('./helpers/launch.js');
const tally = assertions();
const ok = tally.ok;

// 与 samples/gen-fullmesh.js 同一套布局：250 节点、25 列 × 10 行、有向全连接。
function buildDenseDoc() {
  const COLUMNS = 25, COL_STEP = 11, ROW_STEP = 7;
  const nodes = [];
  for (let i = 0; i < 250; i++) {
    nodes.push({
      id: 'd' + i, label: 'N' + i, desc: 'node ' + i, color: 'blue',
      x: (i % COLUMNS) * COL_STEP, y: Math.floor(i / COLUMNS) * ROW_STEP,
      w: 8.5, h: 4
    });
  }
  const connections = [];
  for (const to of nodes) for (const from of nodes) {
    if (from.id !== to.id) connections.push({ from: from.id, to: to.id });
  }
  return { nodes, connections, regions: [], viewport: { panX: 0, panY: 0, scale: 0.7 } };
}
const RAW = JSON.stringify(buildDenseDoc());

(async () => {
  const { browser, cleanup } = await launchBrowser(false);
  try {
    const { page } = await openApp(browser);
    const errs = [];
    page.on('pageerror', e => errs.push(String(e).slice(0, 200)));
    const raw = RAW;

    const r = await page.evaluate(async (raw) => {
      App.saveCanvas = () => {};   // 隔离 localStorage 配额，只测渲染路径
      const d = JSON.parse(raw);
      const t0 = performance.now();
      App._loadFromData(d);
      const loadMs = performance.now() - t0;
      App._doRenderLines();

      const stat = () => ({
        dom: document.querySelectorAll('#linesSvg *').length,
        vis: App._visPathByKey ? App._visPathByKey.size : 0,
        hit: App._hitPathByKey ? App._hitPathByKey.size : 0,
        arrows: App._arrowPathByKey ? App._arrowPathByKey.size : 0
      });
      const afterLoad = stat();

      // 重复渲染：签名命中，_renderConnection 应一次都不调用
      const orig = App._renderConnection;
      let calls = 0;
      App._renderConnection = function () { calls++; return orig.apply(this, arguments); };
      const reps = [];
      for (let i = 0; i < 5; i++) {
        const t = performance.now(); App._doRenderLines(); reps.push(performance.now() - t);
      }
      App._renderConnection = orig;
      reps.sort((a, b) => a - b);
      const repeatMs = reps[2];

      // 平移一帧（视口变化但仍应命中已建立的元素）
      const t1 = performance.now();
      App.panX += 120; App.applyViewTransform(); App._doRenderLines();
      const panMs = performance.now() - t1;
      const t2 = performance.now(); App._doRenderLines();
      const panRepeatMs = performance.now() - t2;

      // 签名版连线层 vs 清空签名后的强制完整渲染：逐字一致
      const signed = document.getElementById('linesSvg').innerHTML;
      App._clearConnRenderSigs();
      App._doRenderLines();
      const forced = document.getElementById('linesSvg').innerHTML;

      // 缩放一帧（所有 d 必然重写，签名应全部失效）
      const t3 = performance.now();
      App.scale = 0.55; App.applyViewTransform(); App._doRenderLines();
      const zoomMs = performance.now() - t3;
      const t4 = performance.now(); App._doRenderLines();
      const zoomRepeatMs = performance.now() - t4;
      const zoomSigned = document.getElementById('linesSvg').innerHTML;
      App._clearConnRenderSigs(); App._doRenderLines();
      const zoomForced = document.getElementById('linesSvg').innerHTML;

      return {
        loadMs: +loadMs.toFixed(1), afterLoad,
        repeatMs: +repeatMs.toFixed(1), reps: reps.map(x => +x.toFixed(1)), calls,
        panMs: +panMs.toFixed(1), panRepeatMs: +panRepeatMs.toFixed(1),
        zoomMs: +zoomMs.toFixed(1), zoomRepeatMs: +zoomRepeatMs.toFixed(1),
        equal: signed === forced, zoomEqual: zoomSigned === zoomForced,
        lenSigned: signed.length, lenForced: forced.length,
        alive: !!document.getElementById('canvasStage'),
        mem: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null
      };
    }, raw);

    ok('稠密存档：62250 条连线加载后页面存活、无未捕获异常',
      r.alive && errs.length === 0, { alive: r.alive, errs });
    ok('稠密存档：连线层元素与映射规模一致',
      r.afterLoad.vis > 40000 && r.afterLoad.vis === r.afterLoad.hit && r.afterLoad.vis === r.afterLoad.arrows,
      r.afterLoad);
    ok('稠密存档：重复渲染 _renderConnection 调用 0 次（签名全命中）',
      r.calls === 0, { calls: r.calls });
    ok('稠密存档：重复渲染帧 < 250 ms（原版约 500 ms）',
      r.repeatMs < 250, { repeatMs: r.repeatMs, reps: r.reps });
    ok('稠密存档：平移帧 < 250 ms（原版约 570 ms）',
      r.panMs < 250, { panMs: r.panMs, panRepeatMs: r.panRepeatMs });
    ok('稠密存档：签名版连线层 HTML 与强制完整渲染逐字一致',
      r.equal, { lenSigned: r.lenSigned, lenForced: r.lenForced });
    ok('稠密存档：缩放帧后连线层 HTML 与强制完整渲染逐字一致',
      r.zoomEqual, { zoomMs: r.zoomMs, zoomRepeatMs: r.zoomRepeatMs });
    ok('稠密存档：缩放后稳定帧 < 250 ms',
      r.zoomRepeatMs < 250, { zoomRepeatMs: r.zoomRepeatMs });
  } finally {
    await cleanup();
  }
  console.log(tally.fails === 0 ? '\n✅ 稠密连线守护全部通过' : '\n❌ ' + tally.fails + ' 项失败');
  process.exit(tally.fails === 0 ? 0 : 1);
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
