"use strict";

// scripts/test-cover-draw.ts
var import_node_child_process2 = require("node:child_process");
var import_node_fs2 = require("node:fs");
var import_node_os = require("node:os");
var import_node_path2 = require("node:path");

// src/main/pipeline/coverDraw.ts
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
var import_node_child_process = require("node:child_process");
var CoverDrawError = class extends Error {
};
function ffColor(c) {
  return c.startsWith("#") ? `0x${c.slice(1)}` : c;
}
function fitFontsize(lines, min, max) {
  const maxLen = Math.max(1, ...lines.map((l) => [...l].length));
  return Math.max(min, Math.min(max, Math.floor(980 / maxLen)));
}
function drawtextFilter(opts) {
  return `drawtext=${[
    `fontfile=${opts.fontName}`,
    `textfile=${opts.textName}`,
    `fontsize=${opts.fontsize}`,
    `fontcolor=${ffColor(opts.color)}`,
    `borderw=${opts.borderw}`,
    `bordercolor=${ffColor(opts.border)}`,
    "x=(w-text_w)/2",
    `y=${opts.y}`
  ].join(":")}`;
}
function drawCoverImage(opts) {
  const { ffmpegBin, dir: dir2, spec, template, fontPath, bgName } = opts;
  if (!fontPath || !(0, import_node_fs.existsSync)(fontPath)) throw new CoverDrawError("\u5C01\u9762\u5B57\u4F53\u7F3A\u5931");
  const titleLines = spec.title.split(/\n/).map((s) => s.trim()).filter(Boolean).slice(0, 2);
  const subLines = spec.subtitle.split(/\n/).map((s) => s.trim()).filter(Boolean).slice(0, 2);
  if (!titleLines.length) throw new CoverDrawError("\u5C01\u9762\u4E3B\u6807\u9898\u4E3A\u7A7A");
  const fontName = `.cover-font${fontPath.toLowerCase().endsWith(".ttf") ? ".ttf" : ".otf"}`;
  (0, import_node_fs.copyFileSync)(fontPath, (0, import_node_path.join)(dir2, fontName));
  const tFs = fitFontsize(titleLines, 64, 150);
  const sFs = fitFontsize(subLines, 44, 88);
  const filters = [];
  const temps = [fontName];
  titleLines.forEach((_, i) => {
    const tn = `.cover-t${i}.txt`;
    (0, import_node_fs.writeFileSync)((0, import_node_path.join)(dir2, tn), titleLines[i], "utf8");
    temps.push(tn);
    filters.push(drawtextFilter({
      fontName,
      textName: tn,
      fontsize: tFs,
      color: template.titleColor,
      border: template.titleBorder,
      borderw: Math.max(6, Math.round(tFs * 0.11)),
      y: `h*0.28+${i}*${Math.round(tFs * 1.28)}`
    }));
  });
  subLines.forEach((_, i) => {
    const tn = `.cover-s${i}.txt`;
    (0, import_node_fs.writeFileSync)((0, import_node_path.join)(dir2, tn), subLines[i], "utf8");
    temps.push(tn);
    filters.push(drawtextFilter({
      fontName,
      textName: tn,
      fontsize: sFs,
      color: template.subColor,
      border: template.subBorder,
      borderw: Math.max(4, Math.round(sFs * 0.12)),
      y: `h*0.78+${i}*${Math.round(sFs * 1.3)}`
    }));
  });
  const outName = opts.outputFile ?? "cover.png";
  const r = (0, import_node_child_process.spawnSync)(
    ffmpegBin,
    [
      "-y",
      "-v",
      "error",
      "-i",
      bgName,
      "-vf",
      `scale=1080:1920,${filters.join(",")}`,
      "-frames:v",
      "1",
      outName
    ],
    { encoding: "utf8", timeout: 12e4, cwd: dir2 }
  );
  for (const tn of temps) {
    try {
      (0, import_node_fs.unlinkSync)((0, import_node_path.join)(dir2, tn));
    } catch {
    }
  }
  if (r.status !== 0) throw new CoverDrawError(`\u5C01\u9762\u538B\u5B57\u5931\u8D25\uFF1A${(r.stderr || "").slice(-1500)}`);
  if (!(0, import_node_fs.existsSync)((0, import_node_path.join)(dir2, outName))) throw new CoverDrawError("\u5C01\u9762\u538B\u5B57\u672A\u4EA7\u51FA\u6587\u4EF6");
  return (0, import_node_path.join)(dir2, outName);
}

// src/main/coverTemplates.ts
var COVER_TEMPLATES = [
  {
    id: "ink-gold",
    name: "\u6C34\u58A8\u6E05\u5355",
    desc: "\u5BF9\u6807\u6B3E\uFF1A\u5BA3\u7EB8\u6C34\u58A8\u5E95 + \u9EC4\u5B57\u9ED1\u8FB9\uFF0C\u4E2D\u8001\u5E74\u7F29\u7565\u56FE\u53EF\u8BFB\u6027\u6700\u5F3A",
    font: "noto-bold",
    bgPrompt: "\uFF0C\u4E2D\u56FD\u4F20\u7EDF\u6C34\u58A8\u753B\uFF0C\u7C73\u767D\u5BA3\u7EB8\u5E95\u8272\uFF0C\u753B\u9762\u660E\u4EAE\u5E72\u51C0\uFF0C\u4E3B\u4F53\u5C45\u4E2D\u504F\u4E0B\u6784\u56FE\uFF0C\u56DB\u5468\u5927\u91CF\u7559\u767D\uFF0C\u610F\u5883\u542B\u84C4\uFF0C\u7AD6\u5C4F\u6784\u56FE\uFF0C\u9AD8\u6E05\u7EC6\u8282\uFF0C\u753B\u9762\u65E0\u6587\u5B57",
    titleColor: "#FFD84D",
    titleBorder: "#1a1208",
    subColor: "#FFFFFF",
    subBorder: "#1a1208"
  },
  {
    id: "ink-shu",
    name: "\u4E66\u6CD5\u91D1\u53E5",
    desc: "\u7559\u767D\u6C34\u58A8\u5E95 + \u6BDB\u7B14\u6977\u4E66\u5927\u5B57\uFF0C\u91D1\u53E5\u5361\u586B\u5145\u7528",
    font: "mashanzheng",
    bgPrompt: "\uFF0C\u4E2D\u56FD\u4F20\u7EDF\u6C34\u58A8\u753B\uFF0C\u5BA3\u7EB8\u5E95\u8272\u5927\u91CF\u7559\u767D\uFF0C\u4E00\u679D\u58A8\u7AF9\u6216\u5C71\u77F3\u70B9\u7F00\u8FB9\u89D2\uFF0C\u6587\u4EBA\u753B\u610F\u5883\uFF0C\u7D20\u96C5\uFF0C\u7AD6\u5C4F\u6784\u56FE\uFF0C\u9AD8\u6E05\u7EC6\u8282\uFF0C\u753B\u9762\u65E0\u6587\u5B57",
    titleColor: "#2b2b2b",
    titleBorder: "#f5efdd",
    subColor: "#8a6d3b",
    subBorder: "#f5efdd"
  },
  {
    id: "festive",
    name: "\u559C\u5E86\u7EA2\u91D1",
    desc: "\u7EA2\u91D1\u8272\u8C03\u5E95 + \u91D1\u5B57\u6DF1\u7EA2\u8FB9\uFF0C\u8282\u5E86\u4E0E\u60C5\u611F\u5411",
    font: "noto-bold",
    bgPrompt: "\uFF0C\u4E2D\u56FD\u4F20\u7EDF\u5409\u7965\u5E74\u753B\u98CE\uFF0C\u6B63\u7EA2\u4E0E\u938F\u91D1\u8272\u8C03\uFF0C\u7965\u4E91\u4E0E\u706F\u7B3C\u7EB9\u6837\u70B9\u7F00\uFF0C\u753B\u9762\u559C\u5E86\u6E29\u6696\uFF0C\u4E3B\u4F53\u5C45\u4E2D\uFF0C\u7AD6\u5C4F\u6784\u56FE\uFF0C\u9AD8\u6E05\u7EC6\u8282\uFF0C\u753B\u9762\u65E0\u6587\u5B57",
    titleColor: "#FFE066",
    titleBorder: "#7a1010",
    subColor: "#FFFFFF",
    subBorder: "#7a1010"
  },
  {
    id: "cinema",
    name: "\u7535\u5F71\u6697\u8272",
    desc: "\u6697\u8272\u7535\u5F71\u611F\u5E95 + \u767D\u5B57\u7EC6\u8FB9\uFF0C\u4EBA\u7269\u6545\u4E8B/\u5386\u53F2\u6A21\u677F\u517C\u5BB9",
    font: "noto-bold",
    bgPrompt: "\uFF0C\u5386\u53F2\u5199\u5B9E\u98CE\u683C\u7ED8\u753B\uFF0C\u7535\u5F71\u955C\u5934\u611F\uFF0C\u771F\u5B9E\u5149\u7167\uFF0C\u6C89\u7A33\u7684\u51B7\u6696\u8272\u8C03\uFF0C\u620F\u5267\u5F20\u529B\uFF0C\u7AD6\u5C4F\u6784\u56FE\uFF0C\u9AD8\u6E05\u7EC6\u8282\uFF0C\u753B\u9762\u65E0\u6587\u5B57",
    titleColor: "#FFFFFF",
    titleBorder: "#0d0d0d",
    subColor: "#E8C878",
    subBorder: "#0d0d0d"
  }
];

// scripts/test-cover-draw.ts
var dir = (0, import_node_path2.join)((0, import_node_os.tmpdir)(), "reelbook-cover-test");
(0, import_node_fs2.mkdirSync)(dir, { recursive: true });
var bg = (0, import_node_path2.join)(dir, "bg.png");
(0, import_node_child_process2.execFileSync)("ffmpeg", [
  "-y",
  "-v",
  "error",
  "-f",
  "lavfi",
  "-i",
  "gradients=s=1440x2560:c0=0xF2EAD8:c1=0xCBC0A0",
  "-frames:v",
  "1",
  bg
]);
console.log("\u5E95\u56FE\uFF1A", bg);
var fontsRoot = (0, import_node_path2.join)(__dirname, "..", "assets", "fonts");
var cases = [
  { id: "ink-gold", title: "\u4EBA\u8FD9\u8F88\u5B50\u6709\u56DB\u6837\u4E1C\u897F", subtitle: "\u4F60\u6525\u5F97\u518D\u7D27\u4E5F\u7559\u4E0D\u4F4F" },
  { id: "ink-shu", title: "\u5FC3\u5BBD\u4E00\u5BF8\n\u8EAB\u5B89\u4E00\u4E08", subtitle: "\u5341\u53E5\u8BDD\u6559\u4F60\u628A\u5FC3\u653E\u5BBD" },
  { id: "festive", title: "\u4EBA\u8FC7\u4E2D\u5E74\u6709\u56DB\u7B14\u8D26", subtitle: "\u4F60\u4E0D\u8BA4\u4E5F\u5F97\u8BA4" },
  { id: "cinema", title: "\u738B\u9633\u660E\u88AB\u8D2C\u9F99\u573A\u90A3\u4E09\u5E74", subtitle: "\u60F3\u660E\u767D\u4E86\u65E5\u5B50\u5C31\u597D\u8FC7" }
];
for (const c of cases) {
  const tpl = COVER_TEMPLATES.find((t) => t.id === c.id);
  const fontPath = (0, import_node_path2.join)(fontsRoot, tpl.font === "noto-bold" ? "NotoSansSC-Bold.otf" : "MaShanZheng-Regular.ttf");
  const out = drawCoverImage({
    ffmpegBin: "ffmpeg",
    dir,
    spec: { templateId: c.id, title: c.title, subtitle: c.subtitle, bgMode: "ai" },
    template: tpl,
    fontPath,
    bgName: "bg.png",
    outputFile: `cover-${c.id}.png`
  });
  console.log("OK", out);
}
