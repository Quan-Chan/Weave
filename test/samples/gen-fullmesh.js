// 生成 250 节点压测存档，输出到本脚本所在目录。
// 双击 gen-fullmesh.cmd，或在本目录执行 node gen-fullmesh.js。
// 产物均不入库（见 .gitignore）：体积过大，需要时用本脚本重新生成。
//
// 生成四种变体：
//   weave_250_fullmesh.json          有向全连接 62250 条，25 列 × 10 行常规间距
//   weave_250_full_directed.json     同上，但排布更密（列距 11 格）
//   weave_250_full_undirected.json   无向全连接 31125 条
//   weave_250_dense_clustered.json   250 节点全部挤进同一视口，用于最密集渲染
//
// test/dense-connection-test.js 在内存中独立生成有向全连接存档（同一布局
// 规则），不读取这里的文件，因此 CI 不需要这些存档。
const fs = require('fs');
const path = require('path');

const NODE_COUNT = 250;
const COLUMNS = 25;
// 与 M01 的 PRESET_COLORS 顺序一致，按序循环取色。
const COLORS = ['blue', 'cyan', 'green', 'yellow', 'orange'];

// 按给定排布与连线规则生成一份存档。directed=false 时每对节点只保留一条。
function build({ idPrefix, labelPrefix, withDesc, colStep, rowStep, originX, originY,
                 directed, viewport }) {
  const nodes = [];
  for (let i = 0; i < NODE_COUNT; i++) {
    nodes.push({
      id: idPrefix + i,
      label: labelPrefix + i,
      desc: withDesc ? 'node ' + i : '',
      color: COLORS[i % COLORS.length],
      x: originX + (i % COLUMNS) * colStep,
      y: originY + Math.floor(i / COLUMNS) * rowStep,
      w: 8.5,
      h: 4
    });
  }
  const connections = [];
  for (let a = 0; a < nodes.length; a++) {
    for (let b = 0; b < nodes.length; b++) {
      if (a === b) continue;
      if (!directed && b < a) continue;
      connections.push({ from: nodes[a].id, to: nodes[b].id });
    }
  }
  return { nodes, connections, regions: [], viewport };
}

const VARIANTS = [
  {
    file: 'weave_250_fullmesh.json',
    data: () => build({
      idPrefix: 'n_', labelPrefix: '节点', withDesc: false,
      colStep: 14, rowStep: 7, originX: -168, originY: -35,
      directed: true, viewport: { panX: 0, panY: 0, scale: 0.5 }
    })
  },
  {
    file: 'weave_250_full_directed.json',
    data: () => build({
      idPrefix: 'd', labelPrefix: 'N', withDesc: true,
      colStep: 11, rowStep: 7, originX: 0, originY: 0,
      directed: true, viewport: { panX: 0, panY: 0, scale: 0.7 }
    })
  },
  {
    file: 'weave_250_full_undirected.json',
    data: () => build({
      idPrefix: 'd', labelPrefix: 'N', withDesc: true,
      colStep: 11, rowStep: 7, originX: 0, originY: 0,
      directed: false, viewport: { panX: 0, panY: 0, scale: 0.7 }
    })
  },
  {
    file: 'weave_250_dense_clustered.json',
    data: () => build({
      idPrefix: 'c', labelPrefix: 'N', withDesc: true,
      colStep: 1, rowStep: 1, originX: 0, originY: 0,
      directed: true, viewport: { panX: 0, panY: 0, scale: 0.7 }
    })
  }
];

for (const v of VARIANTS) {
  const data = v.data();
  const file = path.join(__dirname, v.file);
  fs.writeFileSync(file, JSON.stringify(data), 'utf8');
  const mb = (fs.statSync(file).size / 1048576).toFixed(1);
  console.log('已生成 ' + file + '（节点 ' + data.nodes.length +
    ' 个，连线 ' + data.connections.length + ' 条，' + mb + ' MB）');
}
console.log('在 Weave 中通过「导入」加载这些文件。');
