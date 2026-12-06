'use strict';
// 【渲染缓存 · GUI 守护】
// 验证网格视图签名、幂等 DOM 写入与批量插入不改动渲染结果：
//  1 网格只在视图参数或画布元素变化时重绘
//  2 幂等写入在值相同时不写入、外部改动会被检出并写回
//  3 重复渲染后节点/连线/分区/时序层的 DOM 快照逐字一致
//  4 大文档与嵌套分区下的元素数量、z 序、分区叠放顺序正确
const { launchBrowser, openApp, sleep, mkNode, assertions } = require('./helpers/launch.js');
const tally = assertions();
const ok = tally.ok;

// 页面内取一份渲染结果快照：节点外观、连线路径、标签、z 序、各层元素数量。
const SNAPSHOT = () => {
  const nodeEls = Array.from(document.querySelectorAll('#canvasNodes .node'));
  return {
    nodes: nodeEls.map(el => ({
      id: el.dataset.nodeId,
      cls: el.className,
      transform: el.style.transform,
      width: el.style.width,
      height: el.style.height,
      header: el.querySelector('.node-header').textContent,
      val: el.querySelector('.node-val').innerHTML
    })),
    lines: Array.from(document.querySelectorAll('#linesSvg .conn-group:not(.temp) .lines path'))
      .map(el => ({
        cls: el.getAttribute('class'), d: el.getAttribute('d'),
        sw: el.getAttribute('stroke-width'), style: el.getAttribute('style'),
        dash: el.getAttribute('stroke-dasharray'), fill: el.getAttribute('fill'),
        vis: el.getAttribute('visibility')
      })),
    labels: Array.from(document.querySelectorAll('#linesSvg .conn-group:not(.temp) .labels text'))
      .map(el => ({ text: el.textContent, x: el.getAttribute('x'), y: el.getAttribute('y'), cls: el.getAttribute('class') })),
    regions: Array.from(document.querySelectorAll('#regionsSvg .region-rect')).map(el => el.dataset.regionId),
    regionLabels: Array.from(document.querySelectorAll('#regionLabels .region-label')).map(el => el.dataset.regionId),
    seqLines: document.querySelectorAll('#seqSvg .seq-life').length,
    pins: document.querySelectorAll('#seqPinsSvg .seq-pin').length,
    zOrder: App._nodeZOrder.slice(),
    mainOrder: Array.from(document.querySelectorAll('#nodeLayerMain .node')).map(el => el.dataset.nodeId)
  };
};

(async () => {
  const { browser, cleanup } = await launchBrowser(false);
  try {
    const { page } = await openApp(browser);

    // ── 0 HTML 转义输出 ──
    // 纯字符串替换须与浏览器 textContent → innerHTML 的序列化逐字一致；
    // 输出变化会改动节点描述、色板 title 与彩蛋说明的 HTML。
    const escapeMismatch = await page.evaluate(samples => {
      const domEscape = text => {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
      };
      return samples.filter(s => Weave.Util.escapeHtml(s) !== domEscape(s));
    }, [
      '', '普通标题', 'a & b < c > d "q" \'s\'',
      '<script>alert("x")</script>', '&amp; &lt; &#39;',
      'line1\nline2\ttab', '空格 与\u00a0不换行空格',
      'emoji \ud83d\ude00 中文', '<img src=x onerror=alert(1)>',
      '\u0000<>&"\'', 'x'.repeat(300) + '<>&'
    ]);
    ok('escapeHtml 输出与浏览器序列化逐字一致', escapeMismatch.length === 0, escapeMismatch);

    // ── 1 幂等写入工具 ──
    const util = await page.evaluate(() => {
      const el = document.createElement('div');
      let writes = 0;
      const origSetAttr = el.setAttribute;
      el.setAttribute = function (...a) { writes++; return origSetAttr.apply(this, a); };
      Weave.Util.setAttr(el, 'data-k', 'v1');
      const afterFirst = writes;
      Weave.Util.setAttr(el, 'data-k', 'v1');
      const afterSame = writes;
      el.setAttribute('data-k', 'external');
      Weave.Util.setAttr(el, 'data-k', 'v1');
      const afterExternal = writes;
      const attrRestored = el.getAttribute('data-k');

      Weave.Util.setText(el, '标题');
      el.textContent = '外部编辑';
      Weave.Util.setText(el, '标题');
      const textRestored = el.textContent;

      Weave.Util.setHtml(el, '<i>描述</i>');
      el.innerHTML = '<b>外部</b>';
      Weave.Util.setHtml(el, '<i>描述</i>');
      const htmlRestored = el.innerHTML;

      Weave.Util.setStyle(el, 'pointerEvents', 'none');
      el.style.pointerEvents = 'auto';
      Weave.Util.setStyle(el, 'pointerEvents', 'none');
      const styleRestored = el.style.pointerEvents;
      return { afterFirst, afterSame, afterExternal, attrRestored, textRestored, htmlRestored, styleRestored };
    });
    ok(util.afterFirst === 1 && util.afterSame === 1,
      'setAttr 值相同时不写入属性 (first=' + util.afterFirst + ', same=' + util.afterSame + ')');
    ok(util.afterExternal === 3 && util.attrRestored === 'v1',
      'setAttr 检出外部改动并写回 (writes=' + util.afterExternal + ', value=' + util.attrRestored + ')');
    ok(util.textRestored === '标题', 'setText 检出外部改动并写回 (' + util.textRestored + ')');
    ok(util.htmlRestored === '<i>描述</i>', 'setHtml 检出外部改动并写回 (' + util.htmlRestored + ')');
    ok(util.styleRestored === 'none', 'setStyle 检出外部改动并写回 (' + util.styleRestored + ')');

    // ── 1b 新增幂等工具：自定义属性与整层清空 ──
    const util2 = await page.evaluate(() => {
      const el = document.createElement('div');
      let propWrites = 0;
      const origSet = el.style.setProperty;
      el.style.setProperty = function () { propWrites++; return origSet.apply(this, arguments); };
      Weave.Util.setCssVar(el, '--clamp', '2');
      const first = propWrites;
      Weave.Util.setCssVar(el, '--clamp', '2');
      const same = propWrites;
      el.style.setProperty('--clamp', '9');
      Weave.Util.setCssVar(el, '--clamp', '2');
      const restored = el.style.getPropertyValue('--clamp');
      const externalWrites = propWrites;

      //拦截实例上的 textContent 写入，只看 clear 是否真的写。
      const emptyLayer = document.createElement('div');
      let emptyWrites = 0;
      Object.defineProperty(emptyLayer, 'textContent', {
        configurable: true, get() { return ''; }, set() { emptyWrites++; }
      });
      Weave.Util.clear(emptyLayer);
      const filled = document.createElement('div');
      filled.innerHTML = '<i>x</i>';
      let filledWrites = 0;
      Object.defineProperty(filled, 'textContent', {
        configurable: true, get() { return ''; }, set() { filledWrites++; }
      });
      Weave.Util.clear(filled);
      return { first, same, restored, externalWrites, emptyWrites, filledWrites };
    });
    ok(util2.first === 1 && util2.same === 1, 'setCssVar 值相同时不写入自定义属性');
    ok(util2.restored === '2' && util2.externalWrites === 3,
      'setCssVar 检出外部改动并写回 (' + util2.restored + ')');
    ok(util2.emptyWrites === 0 && util2.filledWrites === 1,
      'clear 空层不写入、有内容时清空一次 (' + util2.emptyWrites + '/' + util2.filledWrites + ')');

    // ── 2 网格视图签名 ──
    const grid = await page.evaluate(() => {
      const orig = Weave.Util.strokeGridLines;
      let calls = 0;
      Weave.Util.strokeGridLines = function (...a) { calls++; return orig.apply(this, a); };
      const realCanvas = App._getEl('gridCvs');
      try {
        App._gridView = null;
        App._drawGrid();
        const first = calls;
        App._drawGrid(); App._drawGrid();
        const idle = calls;
        App.panX += 17;
        App._drawGrid();
        const panned = calls;
        App.panX -= 17;
        App.scale = 1.25;
        App._drawGrid();
        const zoomed = calls;
        App.scale = 1;
        //骨架重建会换掉 canvas 元素：签名须把元素身份计入。
        const fresh = document.createElement('canvas');
        App._els.gridCvs = fresh;
        App._drawGrid();
        const replaced = calls;
        return { first, idle, panned, zoomed, replaced };
      } finally {
        Weave.Util.strokeGridLines = orig;
        App._els.gridCvs = realCanvas;
        App._gridView = null;
        App._drawGrid();
      }
    });
    ok(grid.first > 0, '首次 _drawGrid 绘制网格 (strokeGridLines 调用 ' + grid.first + ' 次)');
    ok(grid.idle === grid.first, '视图未变时重复 _drawGrid 不重绘 (' + grid.idle + ')');
    ok(grid.panned > grid.idle, '平移后重绘网格 (' + grid.panned + ')');
    ok(grid.zoomed > grid.panned, '缩放后重绘网格 (' + grid.zoomed + ')');
    ok(grid.replaced > grid.zoomed, '画布元素更换后重绘网格 (' + grid.replaced + ')');

    // ── 3 标准链：重复渲染结果一致 ──
    await page.evaluate(([ns, cs]) => {
      App.canvasState.nodes = ns;
      App.canvasState.connections = cs;
      App._nodeZOrder = ns.map(n => n.id);
      App.saveCanvasSnapshot();
      App.renderCanvas();
    }, [
      [mkNode('x_A', 'A', 0, 0), mkNode('x_B', 'B', 320, 0), mkNode('x_C', 'C', 640, 0)],
      [
        { id: 'c_AB', from: 'x_A', to: 'x_B', label: 'AB', mirrored: false },
        { id: 'c_BC', from: 'x_B', to: 'x_C', label: 'BC', mirrored: false, dashed: true }
      ]
    ]);
    await sleep(300);
    const before = await page.evaluate(SNAPSHOT);
    await page.evaluate(() => {
      App._doRenderLines();
      App.renderCanvas();
      App._doRenderLines();
    });
    await sleep(150);
    const after = await page.evaluate(SNAPSHOT);
    ok(JSON.stringify(before) === JSON.stringify(after), '重复渲染后节点/连线/标签/各层快照逐字一致');
    ok(before.nodes.length === 3 && before.lines.length >= 6 && before.labels.length === 2,
      '标准链的元素数量正确 (nodes=' + before.nodes.length + ', paths=' + before.lines.length + ', labels=' + before.labels.length + ')');
    ok(JSON.stringify(before.mainOrder) === JSON.stringify(before.zOrder), '主层节点顺序与 z 序一致 (fragment 批量插入不改变顺序)');

    //主扫描把 _getConnGeometry 的结果交给 _renderConnection 复用；
    //两条产线必须给出完全相同的路径与颜色。
    const geoEquiv = await page.evaluate(() => {
      const conn = App.canvasState.connections[0];
      const from = App._getNodeById(conn.from), to = App._getNodeById(conn.to);
      const g = App._getConnGeometry(conn, from, to);
      const a = App._buildLinePath(conn, from, to, App.scale);
      const b = App._buildLinePathFromGeo(conn, from, g, App.scale);
      const hidden = App._collapseDerivedData().hiddenIds;
      const emptyHidden = App._isConnectionCollapseHidden(conn);
      hidden.add(conn.from);
      const withHidden = App._isConnectionCollapseHidden(conn);
      hidden.delete(conn.from);
      const restored = App._isConnectionCollapseHidden(conn);
      return { equal: JSON.stringify(a) === JSON.stringify(b), emptyHidden, withHidden, restored };
    });
    ok(geoEquiv.equal, '_buildLinePathFromGeo 复用几何与 _buildLinePath 输出逐字一致');
    ok(geoEquiv.emptyHidden === false && geoEquiv.withHidden === true && geoEquiv.restored === false,
      '折叠隐藏快速路径：空集恒 false、有隐藏端点时命中、移除后恢复');

    // ── 4 大文档 + 嵌套分区：批量插入后元素齐全 ──
    const big = await page.evaluate(() => {
      const nodes = [], conns = [], regions = [];
      for (let i = 0; i < 120; i++) {
        nodes.push({ id: 'p' + i, label: '节点' + i, desc: '描述' + i, color: 'blue',
                     x: (i % 12) * 240, y: Math.floor(i / 12) * 160, w: 170, h: 80 });
      }
      for (let i = 0; i < 180; i++) {
        conns.push({ id: 'pc' + i, from: 'p' + (i % 120), to: 'p' + ((i + 7) % 120),
                     label: 'L' + i, mirrored: false });
      }
      for (let i = 0; i < 12; i++) {
        regions.push({ id: 'pr' + i, label: '分区' + i, color: 'blue',
                       x: (i % 4) * 720 - 100, y: Math.floor(i / 4) * 480 - 100, w: 640, h: 400,
                       nodeIds: [], parentId: i % 3 === 0 ? null : 'pr' + (i - 1) });
      }
      App.canvasState.nodes = nodes;
      App.canvasState.connections = conns;
      App.canvasState.regions = regions;
      App._nodeByIdCache = null; App._collapseDerived = null; App._connOffsCache = null;
      //保留 _nodeElMap，由 _ensureCanvasSkeleton 按新文档移除旧节点。
      App._rebuildZOrder();
      App.scale = 0.6; App.panX = 400; App.panY = 300;
      App._refreshContainerCache();
      App.renderCanvas();
      const count = () => ({
        nodeEls: document.querySelectorAll('#canvasNodes .node').length,
        regionRects: document.querySelectorAll('#regionsSvg .region-rect').length,
        regionLabels: document.querySelectorAll('#regionLabels .region-label').length,
        mainOrder: Array.from(document.querySelectorAll('#nodeLayerMain .node')).map(el => el.dataset.nodeId),
        zOrder: App._nodeZOrder.slice(),
        regionOrder: Array.from(document.querySelectorAll('#regionsSvg .region-rect')).map(el => el.dataset.regionId)
      });
      const first = count();
      App.renderCanvas(); App._doRenderLines();
      const second = count();
      //父分区必须排在子分区之前（深度升序，同级保持创建序）
      const idx = id => second.regionOrder.indexOf(id);
      const parentBeforeChild = regions.every(r => !r.parentId || idx(r.parentId) < idx(r.id));
      return { first, second, parentBeforeChild, nodeCount: nodes.length };
    });
    ok(big.first.nodeEls === big.nodeCount && big.second.nodeEls === big.nodeCount,
      '120 节点批量插入后 DOM 数量正确且重复渲染不增减 (' + big.first.nodeEls + '/' + big.second.nodeEls + ')');
    ok(big.first.regionRects === 12 && big.second.regionRects === 12 &&
       big.first.regionLabels === 12 && big.second.regionLabels === 12,
      '12 个分区矩形与标签一次插入且数量稳定 (' + big.second.regionRects + '/' + big.second.regionLabels + ')');
    ok(JSON.stringify(big.first.mainOrder) === JSON.stringify(big.first.zOrder) &&
       JSON.stringify(big.second.mainOrder) === JSON.stringify(big.second.zOrder),
      '大文档主层节点顺序与 z 序一致');
    ok(big.parentBeforeChild, '嵌套分区按父先子后顺序渲染');
    ok(JSON.stringify(big.first) === JSON.stringify(big.second), '大文档重复渲染后计数与顺序一致');

    // ── 5 时序图：整层重建与重复渲染 ──
    const seq = await page.evaluate(() => {
      App._setMode('sequence');
      const nodes = [], conns = [];
      for (let i = 0; i < 8; i++) {
        nodes.push({ id: 'q' + i, label: 'P' + i, desc: '', color: 'blue',
                     x: i * 240, y: 0, w: 170, h: 80, life: 500 });
      }
      for (let i = 0; i < 10; i++) {
        conns.push({ id: 'qc' + i, from: 'q' + (i % 8), to: 'q' + ((i + 1) % 8),
                     label: 'm' + i, y: 200 + (i % 4) * 40, mirrored: false });
      }
      App.canvasState.nodes = nodes; App.canvasState.connections = conns; App.canvasState.regions = [];
      App._nodeByIdCache = null; App._collapseDerived = null; App._connOffsCache = null;
      App._rebuildZOrder();
      App.scale = 1; App.panX = 0; App.panY = 0; App._refreshContainerCache();
      App.renderCanvas();
      const count = () => ({
        lives: document.querySelectorAll('#seqSvg .seq-life').length,
        lifeHits: document.querySelectorAll('#seqSvg .seq-life-hit').length,
        handles: document.querySelectorAll('#seqSvg .seq-life-handle').length,
        pins: document.querySelectorAll('#seqPinsSvg .seq-pin').length,
        pinInners: document.querySelectorAll('#seqPinsSvg .seq-pin-inner').length,
        pinOrder: Array.from(document.querySelectorAll('#seqPinsSvg .seq-pin')).map(el => el.dataset.nodeId || '')
      });
      const first = count();
      App._doRenderLines(); App._doRenderLines();
      const second = count();
      return { first, second, nodeCount: nodes.length };
    });
    ok(seq.first.lives === seq.nodeCount && seq.first.lifeHits === seq.nodeCount && seq.first.handles === seq.nodeCount,
      '时序线/命中线/末端把手各一份 (' + seq.first.lives + '/' + seq.first.lifeHits + '/' + seq.first.handles + ')');
    ok(seq.first.pins > 0 && seq.first.pins === seq.first.pinInners,
      '连接点与内点成对且同高度去重 (pins=' + seq.first.pins + ')');
    ok(seq.second.lives === seq.first.lives && seq.second.pins === seq.first.pins &&
       seq.second.pins === seq.second.pinInners,
      '重复 _doRenderLines 后时序层元素数量稳定 (' + seq.second.lives + '/' + seq.second.pins + ')');

    // ── 6 缩放 + 平移并发：逐帧几何与屏幕坐标必须精确一致 ──
    // 回归守护（用户实际报告的 bug）：曾用「几何基准 + 层 transform」做缩放
    // 快速路径，而平移分支走 _panUpdateConnections 增量路径、不会重建 path
    // 的 d；缩放与拖动画布交织时层变换被清掉、几何却停在旧基准，连线端点
    // 相对画布错位上千像素，连线条数也对不上。
    // 现在每帧都按当前 scale 精确重建。下面的判据不依赖随机连线 id，直接
    // 由当前数据独立推导期望 d 与期望屏幕坐标；任何层 transform、第二套缩放
    // 基准或「延迟重建」都会让断言失败。
    const zoomPan = await page.evaluate(async () => {
      if (App._isSeqMode()) App._setMode('graph');
      App.saveCanvas = () => {};
      const nodes = [], conns = [];
      for (let i = 0; i < 250; i++) nodes.push({ id: 'zp' + i, label: '节点' + i,
        desc: '描述' + i, color: 'blue', x: (i % 20) * 220, y: Math.floor(i / 20) * 140, w: 170, h: 80 });
      for (let i = 0; i < 400; i++) conns.push({ id: 'zc' + i, from: 'zp' + (i % 250),
        to: 'zp' + ((i * 7 + 13) % 250), label: 'L' + i, mirrored: false });
      App.canvasState.nodes = nodes; App.canvasState.connections = conns; App.canvasState.regions = [];
      App._nodeByIdCache = null; App._collapseDerived = null; App._connOffsCache = null;
      App._nodeElMap.clear(); App._rebuildZOrder();
      App.scale = 0.9; App.panX = 500; App.panY = 400;
      App._refreshContainerCache(); App.renderCanvas({ center: false });

      const layerIds = ['linesSvg', 'regionsSvg', 'regionLabels', 'seqSvg', 'seqPinsSvg'];
      const connById = new Map(conns.map(c => [c.id, c]));
      const frames = [];
      for (let i = 0; i < 10; i++) {
        // 滚轮缩放（以视口中心为焦点）
        const next = 0.9 - i * 0.04;
        const fx = 640, fy = 400, old = App.scale;
        App.scale = next;
        App.panX = fx - ((fx - App.panX) / old) * next;
        App.panY = fy - ((fy - App.panY) / old) * next;
        App.applyViewTransform();

        // 同一帧里用户又拖动了画布：平移 mousemove 分支的真实调用链
        App.panX += 17; App.panY += 9;
        App.clampPan();
        const world = App._getEl('canvasWorld');
        if (world) world.style.transform = 'translate(' + App.panX + 'px, ' + App.panY + 'px)';
        App._drawGrid();
        App.updateCoordDisplay();
        if (App._nodeCells && !App._linesRaf) App._panUpdateConnections();

        // renderLines() 把精确重建排在 rAF；先让这一帧的重建执行，
        // 再采样，否则读到的是上一帧的 d（原版同样是这个调度节奏）。
        await new Promise(r => requestAnimationFrame(r));

        // 独立基准：按当前 scale 从数据直接推导 d 与端点屏幕坐标
        const rect = App._getEl('canvasStage').getBoundingClientRect();
        const nodeMap = App._getNodeMap();
        let checked = 0, dMismatch = 0, posMismatch = 0, maxPosErr = 0;
        document.querySelectorAll('#linesSvg .line').forEach(el => {
          const conn = connById.get(el.getAttribute('data-conn-key'));
          if (!conn) return;
          const from = nodeMap.get(conn.from), to = nodeMap.get(conn.to);
          if (!from || !to) return;
          const geo = App._buildLinePath(conn, from, to, App.scale);
          if (el.getAttribute('d') !== geo.d) dMismatch++;
          const m = el.getScreenCTM();
          if (m && el.getTotalLength()) {
            const p = el.getPointAtLength(0);
            const sx = m.a * p.x + m.c * p.y + m.e;
            const sy = m.b * p.x + m.d * p.y + m.f;
            const ex = rect.left + App.panX + geo.fromOut.x * App.scale;
            const ey = rect.top + App.panY + geo.fromOut.y * App.scale;
            const err = Math.hypot(sx - ex, sy - ey);
            if (err > maxPosErr) maxPosErr = err;
            if (err > 1) posMismatch++;
          }
          checked++;
        });
        frames.push({ checked, dMismatch, posMismatch, maxPosErr,
                      transforms: layerIds.map(id => (document.getElementById(id).style.transform || '')) });
      }
      return frames;
    });
    ok(zoomPan.every(f => f.checked > 0),
      '缩放+平移并发：每帧都有可校验的连线',
      zoomPan.map(f => f.checked).join('/'));
    ok(zoomPan.every(f => f.transforms.every(t => t === '')),
      '缩放+平移并发：连线/分区/时序层不残留任何层 transform');
    ok(zoomPan.every(f => f.dMismatch === 0),
      '缩放+平移并发：每条连线的 d 逐帧按当前 scale 精确生成（无几何基准残留）',
      zoomPan.map(f => f.dMismatch).join('/'));
    ok(zoomPan.every(f => f.posMismatch === 0 && f.maxPosErr < 1),
      '缩放+平移并发：连线端点屏幕坐标与数据推导值逐帧一致（不错位）',
      '最大偏差 ' + Math.max(...zoomPan.map(f => f.maxPosErr)).toFixed(3) + ' px');

    // ── 7 容器尺寸缓存：缩放热路径不触发强制同步布局 ──
    const layout = await page.evaluate(() => {
      const stage = document.getElementById('canvasStage');
      let proto = stage, desc = null;
      while (proto && !desc) { desc = Object.getOwnPropertyDescriptor(proto, 'clientWidth'); proto = Object.getPrototypeOf(proto); }
      //先建立缓存（这一步本就该读一次），再安装计数 getter 并清零，
      //这样 reads 只统计后续缩放热路径里的读取。
      App._refreshContainerCache();
      let reads = 0;
      Object.defineProperty(stage, 'clientWidth', {
        configurable: true, get() { reads++; return desc.get.call(this); }
      });
      reads = 0;
      App.scale = 0.5; App.applyViewTransform();
      App.scale = 0.55; App.applyViewTransform();
      App.scale = 0.6; App.applyViewTransform();
      const during = reads;
      let refreshed = 0;
      const origRefresh = App._refreshContainerCache;
      App._refreshContainerCache = function () { refreshed++; return origRefresh.apply(this, arguments); };
      window.dispatchEvent(new Event('resize'));
      App._refreshContainerCache = origRefresh;
      delete stage.clientWidth;
      return { during, refreshed, cachedCW: App._cachedCW };
    });
    ok(layout.during === 0, '缩放热路径不读 clientWidth（避免全文档强制同步布局）',
      '读取 ' + layout.during + ' 次');
    ok(layout.refreshed >= 1 && layout.cachedCW > 0,
      '窗口 resize 刷新容器尺寸缓存（网格与视口剔除用上新尺寸）',
      '刷新 ' + layout.refreshed + ' 次, cw=' + layout.cachedCW);
    // ── 8 空间索引重建去重：索引内容与「每次重建」逐字一致 ──
    // _buildSpatialIndex 每帧被 _doRenderLines 与 _postRenderUpdate 调用，
    // 纯视图变化下第二份索引是纯重复计算。指纹跳过必须与「每次重建」的
    // 4 个 Map 完全一致，且 _lastVisibleCells 的副作用不得丢失。
    const spatial = await page.evaluate(() => {
      if (App._isSeqMode()) App._setMode('graph');
      App.saveCanvas = () => {};
      const nodes = [], conns = [];
      for (let i = 0; i < 60; i++) nodes.push({ id: 'sp' + i, label: 'N' + i, desc: '',
        color: 'blue', x: (i % 10) * 220, y: Math.floor(i / 10) * 140, w: 170, h: 80 });
      for (let i = 0; i < 120; i++) conns.push({ id: 'sk' + i, from: 'sp' + (i % 60),
        to: 'sp' + ((i * 7 + 13) % 60), label: 'L' + i, mirrored: false });
      App.canvasState.nodes = nodes; App.canvasState.connections = conns; App.canvasState.regions = [];
      App._nodeByIdCache = null; App._collapseDerived = null; App._connOffsCache = null;
      App._spatialSig = null; App._nodeElMap.clear(); App._rebuildZOrder();
      App.scale = 0.8; App.panX = 300; App.panY = 250; App._refreshContainerCache();
      App.renderCanvas({ center: false });

      //独立基准：与源码里的重建逻辑同构，但每次都真的重建
      const rebuildAll = () => {
        const cs = App._cellSize;
        const nc = new Map(), ncm = new Map(), cbn = new Map(), cbm = new Map();
        for (const n of App.canvasState.nodes) {
          const cx = isNaN(n.x) ? 0 : Math.floor(n.x / cs);
          const cy = isNaN(n.y) ? 0 : Math.floor(n.y / cs);
          const ck = cx + ',' + cy;
          if (!nc.has(ck)) nc.set(ck, new Set());
          nc.get(ck).add(n.id); ncm.set(n.id, ck); cbn.set(n.id, new Set());
        }
        for (const c of App.canvasState.connections) {
          cbm.set(c.id, c);
          const fs = cbn.get(c.from); if (fs) fs.add(c.id);
          const ts = cbn.get(c.to); if (ts) ts.add(c.id);
        }
        return { nc, ncm, cbn, cbm };
      };
      const ser = m => {
        const o = {};
        for (const [k, v] of m) o[k] = v instanceof Set ? [...v].sort().join('|') : (v && v.id) || String(v);
        return JSON.stringify(Object.entries(o).sort());
      };
      const steps = [];
      const check = (name, mutate) => {
        mutate();
        App._buildSpatialIndex();
        const got = [ser(App._nodeCells), ser(App._nodeCellMap),
                     ser(App._connByNode), ser(App._connByIdMap)].join('~');
        const w = rebuildAll();
        const want = [ser(w.nc), ser(w.ncm), ser(w.cbn), ser(w.cbm)].join('~');
        steps.push({ name, equal: got === want, reset: App._lastVisibleCells === null });
      };
      check('初次构建', () => {});
      check('重复调用（数据未变，应跳过重建）', () => {});
      check('节点移动（跨格）', () => { nodes[3].x += 900; nodes[3].y += 700; });
      check('节点移动（同格内）', () => { nodes[5].x += 20; });
      check('新增节点', () => { nodes.push({ id: 'spNew', label: '新', desc: '', color: 'blue', x: 12345, y: 6789, w: 170, h: 80 }); });
      check('删除节点', () => { nodes.splice(2, 1); });
      check('新增连线', () => { conns.push({ id: 'skNew', from: nodes[0].id, to: nodes[1].id, label: '新线', mirrored: false }); });
      check('删除连线', () => { conns.splice(4, 1); });
      check('改连线端点', () => { conns[1].to = nodes[6].id; });
      check('cellSize 变化', () => { App._cellSize = 800; });
      App._cellSize = 500;
      check('cellSize 还原', () => {});
      check('改节点 id', () => { nodes[0].id = 'spRenamed'; });

      //命中率：数据未变时连续 20 次不该重建（用 Map 引用是否变化判断）
      const ref = App._nodeCells;
      let rebuilt = 0;
      for (let i = 0; i < 20; i++) { App._buildSpatialIndex(); if (App._nodeCells !== ref) rebuilt++; }
      return { steps, rebuilt };
    });
    ok(spatial.steps.every(x => x.equal && x.reset),
      '空间索引去重：12 类数据变更后 4 个 Map 与每次重建逐字一致、副作用保留',
      spatial.steps.map(x => x.name + '=' + (x.equal && x.reset ? 'OK' : 'FAIL')).join(', '));
    ok(spatial.rebuilt === 0,
      '空间索引去重：数据未变时连续 20 次调用零重建',
      '重建 ' + spatial.rebuilt + ' 次');

    // ── 9 箭头曲线采样缓存：DOM 与独立计算逐字一致 ──
    // connArrowParts 是与 scale/颜色无关的纯函数，按 conn.id 缓存。签名漏失效
    // 会让箭头 d 与数据脱节。每步把 DOM 箭头 d 与独立 connArrows 逐条比对。
    const arrowCache = await page.evaluate(async () => {
      if (App._isSeqMode()) App._setMode('graph');
      App.saveCanvas = () => {};
      const nodes = [], conns = [];
      for (let i = 0; i < 80; i++) nodes.push({ id: 'ar' + i, label: 'N' + i, desc: '',
        color: 'blue', x: (i % 10) * 220, y: Math.floor(i / 10) * 140, w: 170, h: 80 });
      for (let i = 0; i < 130; i++) conns.push({ id: 'ak' + i, from: 'ar' + (i % 80),
        to: 'ar' + ((i * 7 + 11) % 80), label: 'L' + i, mirrored: false });
      App.canvasState.nodes = nodes; App.canvasState.connections = conns; App.canvasState.regions = [];
      App._nodeByIdCache = null; App._collapseDerived = null; App._connOffsCache = null;
      App._connArrowPartsCache = null; App._nodeElMap.clear(); App._rebuildZOrder();
      App.scale = 0.8; App.panX = 300; App.panY = 250; App._refreshContainerCache();
      App.renderCanvas({ center: false });

      const check = () => {
        const nm = App._getNodeMap();
        const byId = new Map(App.canvasState.connections.map(c => [c.id, c]));
        const dom = new Map();
        document.querySelectorAll('#linesSvg .conn-arrow').forEach(el => {
          const k = el.getAttribute('data-conn-key');
          if (!dom.has(k)) dom.set(k, []);
          dom.get(k).push({ d: el.getAttribute('d'), fill: el.getAttribute('fill') });
        });
        let checked = 0, mismatch = 0;
        for (const [k, arr] of dom) {
          const conn = byId.get(k); if (!conn) continue;
          const fn = nm.get(conn.from), tn = nm.get(conn.to);
          if (!fn || !tn) continue;
          const geo = App._buildLinePath(conn, fn, tn, App.scale);
          const seq = App._isSeqMode();
          const dir = geo.toIn.x >= geo.fromOut.x ? 1 : -1;
          const bo = seq ? dir : Weave.Geom.connArrowBaseX(fn);
          const bi = seq ? dir : Weave.Geom.connArrowBaseX(tn);
          const want = Weave.Geom.connArrows(geo.fromOut, geo.toIn, geo.cp, App.scale, geo.hex, bo, bi);
          checked++;
          if (JSON.stringify(arr.map(x => x.d)) !== JSON.stringify([want.dOut, want.dIn]) ||
              arr.some(x => x.fill !== want.hex)) mismatch++;
        }
        return { checked, mismatch };
      };
      const steps = [];
      const step = async (name, mutate) => {
        mutate();
        await new Promise(r => requestAnimationFrame(r));
        const r = check();
        steps.push({ name, ...r });
      };
      await step('初始 / 重复渲染（命中缓存）', () => { App._doRenderLines(); App._doRenderLines(); });
      await step('缩放 0.8 → 0.45（采样命中、形状按新 scale）', () => {
        App.scale = 0.45; App.applyViewTransform(); App._doRenderLines();
      });
      await step('缩放 0.45 → 1.2', () => { App.scale = 1.2; App.applyViewTransform(); App._doRenderLines(); });
      await step('平移（采样命中）', () => { App.panX += 220; App.panY -= 140; App.applyViewTransform(); App._doRenderLines(); });
      await step('移动节点（签名失效重算）', () => { nodes[4].x += 130; nodes[4].y -= 70; App._doRenderLines(); });
      await step('镜像节点（baseX 变化重算）', () => { nodes[9].mirrored = true; App._doRenderLines(); });
      await step('改控制点（曲线形状变化重算）', () => { conns[3].cp1 = { dx: 60, dy: -40 }; App._doRenderLines(); });
      await step('改连线颜色（hex 变化但采样命中）', () => { conns[5].color = 'red'; App._doRenderLines(); });
      await step('新增/删除连线', () => {
        conns.push({ id: 'akNew', from: 'ar0', to: 'ar1', label: '新', mirrored: false });
        conns.splice(2, 1); App._connOffsCache = null; App._doRenderLines();
      });
      await step('切到时序图（单向箭头全部重算）', () => {
        App._setMode('sequence');
        const sn = [], sc = [];
        for (let i = 0; i < 12; i++) sn.push({ id: 'sa' + i, label: 'P' + i, desc: '', color: 'blue',
          x: i * 240, y: 0, w: 170, h: 80, life: 500 });
        for (let i = 0; i < 20; i++) sc.push({ id: 'sm' + i, from: 'sa' + (i % 12),
          to: 'sa' + ((i + 3) % 12), label: 'm' + i, y: 200 + (i % 4) * 40, mirrored: false });
        App.canvasState.nodes = sn; App.canvasState.connections = sc; App.canvasState.regions = [];
        App._nodeByIdCache = null; App._collapseDerived = null; App._connOffsCache = null;
        App._connArrowPartsCache = null; App._rebuildZOrder();
        App.renderCanvas({ center: false }); App._doRenderLines();
      });
      await step('切回节点图', () => {
        App._setMode('graph'); App._connOffsCache = null; App._connArrowPartsCache = null;
        App.renderCanvas({ center: false }); App._doRenderLines();
      });
      const orig = Weave.Geom.connArrowParts;
      let calls = 0;
      Weave.Geom.connArrowParts = function () { calls++; return orig.apply(this, arguments); };
      for (let i = 0; i < 10; i++) App._doRenderLines();
      Weave.Geom.connArrowParts = orig;
      return { steps, calls };
    });
    ok(arrowCache.steps.every(x => x.checked > 0 && x.mismatch === 0),
      '箭头采样缓存：11 类输入变化后 DOM 箭头 d / fill 与独立计算逐条一致',
      arrowCache.steps.map(x => x.name + '=' + x.mismatch).join(', '));
    ok(arrowCache.calls === 0,
      '箭头采样缓存：连续 10 次渲染曲线采样调用 0 次（命中率 100%）',
      '调用 ' + arrowCache.calls + ' 次');

    // ── 10 连线输出签名：等价性、命中率与外部改动作废 ──
    // 签名命中会整条跳过 _renderConnection。正确性靠三点：
    //   ① 输入变化 → 签名变化 → 重新渲染（DOM 与强制完整渲染逐字一致）；
    //   ② 绕过渲染改 DOM 的入口（hover / 内联编辑 / 高亮抬升 / 删除 / 换文档）
    //      必须作废签名，使下一次渲染走完整写入路径；
    //   ③ 命中时复查元素仍在 DOM，兜住任何遗漏的删除路径。
    const sig = await page.evaluate(async () => {
      if (App._isSeqMode()) App._setMode('graph');
      App.saveCanvas = () => {};
      const nodes = [], conns = [];
      const N = 120;
      for (let i = 0; i < N; i++) nodes.push({ id: 'sg' + i, label: 'N' + i, desc: '',
        color: 'blue', x: (i % 12) * 200, y: Math.floor(i / 12) * 130, w: 170, h: 80 });
      for (let i = 0; i < N * 20; i++) conns.push({ id: 'sk' + i, from: 'sg' + (i % N),
        to: 'sg' + ((i * 7 + 13) % N), label: i % 3 === 0 ? 'L' + i : '', mirrored: false });
      App.canvasState.nodes = nodes; App.canvasState.connections = conns; App.canvasState.regions = [];
      App._nodeByIdCache = null; App._collapseDerived = null; App._connOffsCache = null;
      App._clearConnRenderSigs(); App._nodeElMap.clear(); App._rebuildZOrder();
      App.scale = 0.8; App.panX = 200; App.panY = 150; App._refreshContainerCache();
      App.renderCanvas({ center: false }); App._doRenderLines();

      const html = () => document.getElementById('linesSvg').innerHTML;
      const steps = [];
      const step = async (name, mutate) => {
        mutate();
        App._doRenderLines();
        const a = html();                       // 签名版
        App._clearConnRenderSigs();
        App._doRenderLines();
        const b = html();                       // 强制完整渲染
        steps.push({ name, equal: a === b, len: a.length });
      };
      await step('初始 / 重复渲染（签名全命中）', () => { App._doRenderLines(); });
      await step('平移', () => { App.panX += 160; App.panY -= 80; App.applyViewTransform(); });
      await step('缩放 0.8 → 0.5', () => { App.scale = 0.5; App.applyViewTransform(); });
      await step('缩放 0.5 → 1.3', () => { App.scale = 1.3; App.applyViewTransform(); });
      await step('选中 / 取消选中', () => { App.selectedConnIds.add(conns[3].id); App._doRenderLines(); App.selectedConnIds.clear(); });
      await step('移动节点', () => { nodes[5].x += 90; nodes[5].y -= 50; });
      await step('镜像节点', () => { nodes[7].mirrored = true; });
      await step('改节点尺寸', () => { nodes[8].w = 260; nodes[8].h = 130; });
      await step('改节点颜色', () => { nodes[9].color = 'red'; });
      await step('改连线颜色', () => { conns[4].color = 'green'; });
      await step('改连线为虚线', () => { conns[6].dashed = true; });
      await step('改 / 删连线标签', () => { conns[9].label = '新标签'; App._doRenderLines(); conns[9].label = ''; });
      await step('改控制点', () => { conns[2].cp1 = { dx: 55, dy: -30 }; });
      await step('新增平行连线（扇出偏移变化）', () => {
        const c = conns[2]; conns.push({ id: 'skNew', from: c.from, to: c.to, label: '新', mirrored: false });
        App._connOffsCache = null;
      });
      await step('删除连线', () => { conns.splice(3, 1); App._connOffsCache = null; });
      await step('时序移动态', () => { App._seqMoveState = { kind: 'conn', connId: conns[1].id }; App._doRenderLines(); App._seqMoveState = null; });
      await step('关联高亮抬升', () => {
        const c = conns[1];
        App.hlConnKeys = new Set([c.id]); App.hlNodeIds = new Set([c.from, c.to]);
        App._doRenderLines();
        const svg = document.getElementById('linesSvg');
        if (svg) App._hlLiftConnection(c.id, svg);
        App.hlConnKeys = null; App.hlNodeIds = null;
      });
      await step('切到时序图', () => {
        App._setMode('sequence');
        const sn = [], sc = [];
        for (let i = 0; i < 12; i++) sn.push({ id: 'ss' + i, label: 'P' + i, desc: '', color: 'blue',
          x: i * 240, y: 0, w: 170, h: 80, life: 500 });
        for (let i = 0; i < 20; i++) sc.push({ id: 'sx' + i, from: 'ss' + (i % 12),
          to: 'ss' + ((i + 3) % 12), label: 'm' + i, y: 200 + (i % 4) * 40, mirrored: false });
        App.canvasState.nodes = sn; App.canvasState.connections = sc; App.canvasState.regions = [];
        App._nodeByIdCache = null; App._collapseDerived = null; App._connOffsCache = null;
        App._rebuildZOrder(); App.renderCanvas({ center: false });
      });
      await step('时序图改 conn.y / life', () => { App.canvasState.connections[4].y = 310; App.canvasState.nodes[2].life = 640; });
      await step('切回节点图', () => {
        App._setMode('graph'); App._connOffsCache = null; App.renderCanvas({ center: false });
      });

      // 失效入口 ①：hover 直接改 class / stroke-width，签名作废后渲染应写回
      const hoverKey = App.canvasState.connections[1].id;
      const hit = document.querySelector('#linesSvg .hit-path[data-conn-key="' + hoverKey + '"]');
      let hoverRestored = null;
      if (hit) {
        hit.dispatchEvent(new MouseEvent('mouseenter'));
        App._doRenderLines();
        const vis = document.querySelector('#linesSvg .line[data-conn-key="' + hoverKey + '"]');
        hoverRestored = vis ? vis.getAttribute('stroke-width') : null;
        hit.dispatchEvent(new MouseEvent('mouseleave'));
      }
      // 失效入口 ②：外部删掉某条连线的元素，签名命中也必须重新建出来
      const delKey = App.canvasState.connections[2].id;
      App._doRenderLines();
      App._removeConnection(delKey);
      App._doRenderLines();
      const rebuilt = !!(App._visPathByKey && App._visPathByKey.has(delKey));

      // 命中率：连续 10 次渲染不再调用 _renderConnection
      const orig = App._renderConnection;
      let calls = 0;
      App._renderConnection = function () { calls++; return orig.apply(this, arguments); };
      App._doRenderLines();
      App._doRenderLines();
      App._renderConnection = orig;
      return { steps, hoverRestored, rebuilt, calls };
    });
    ok(sig.steps.every(x => x.equal),
      '连线输出签名：' + sig.steps.length + ' 类输入变化后 DOM 与强制完整渲染逐字一致',
      sig.steps.filter(x => !x.equal).map(x => x.name).join(', ') || '全部一致');
    ok(sig.calls === 0,
      '连线输出签名：连续重复渲染 _renderConnection 调用 0 次（命中率 100%）',
      '调用 ' + sig.calls + ' 次');
    ok(sig.hoverRestored !== null && sig.hoverRestored === String(2.5 * 1.3),
      '连线输出签名：hover 外部改动作废签名，渲染把 stroke-width 写回',
      '写回 ' + sig.hoverRestored);
    ok(sig.rebuilt,
      '连线输出签名：元素被外部删除后命中路径会重建（存在性校验生效）');

  } finally {
    await cleanup();
  }
  console.log(tally.fails === 0 ? '\n✅ 渲染缓存守护全部通过' : '\n❌ ' + tally.fails + ' 项失败');
  process.exit(tally.fails === 0 ? 0 : 1);
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
