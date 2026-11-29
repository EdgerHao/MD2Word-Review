// 性能测量：模拟博士论文规模（约 12 万字符、近千处标记）的各环节耗时。
// 这不是断言式的测试，只是量给我们看：npm run perf
import { pathToFileURL } from "node:url";

const load = (rel) => import(new URL("../" + rel, import.meta.url).href);

const p = await load("src/core/parser.ts");
const e = await load("src/editor/decorations.ts");
const a = await load("src/core/actions.ts");
const pend = await load("src/core/pending.ts");
const { EditorState, RangeSet } = await import("@codemirror/state");
const { editorLivePreviewField } = await import("obsidian");

const D = 'author="审阅者甲" date="2026-11-29"';
const rnd = (i) => String.fromCharCode(0x4e00 + ((i * 7919) % 20000));
let text = "";
for (let pgi = 0; pgi < 480; pgi++) {
  let para = "";
  for (let s = 0; s < 4; s++) {
    let body = "";
    for (let k = 0; k < 55; k++) body += rnd(pgi * 997 + s * 131 + k);
    if (s === 1) {
      body =
        body.slice(0, 20) +
        '<span class="deletion" ' + D + ">" + body.slice(20, 30) + "</span>" +
        '<span class="insertion" ' + D + ">" + body.slice(30, 38) + "</span>" +
        body.slice(38);
    }
    if (s === 3) {
      body =
        body.slice(0, 10) +
        '<span class="comment-start" id="' + (pgi + 1) + '" author="李四" date="2026-11-29">第' + (pgi + 1) + "条批注</span>" +
        body.slice(10, 40) +
        '<span class="comment-end" id="' + (pgi + 1) + '"></span>' +
        body.slice(40);
    }
    para += body;
  }
  text += para + "\n\n";
}

const ms = (t0) => +(performance.now() - t0).toFixed(1);
let t = performance.now();
const parsed = p.parse(text);
const parseMs = ms(t);
t = performance.now();
for (let i = 0; i < 5; i++) p.parse(text);
const parseAvg = ms(t) / 5;

const opt = {
  onOpenPanel() {},
  shouldOpenPanel() {
    return false;
  },
  highlightChangedChars() {
    return true;
  },
  revealChanges() {
    return false;
  },
  revealComments() {
    return false;
  },
  localAuthorName() {
    return "";
  },
};
const ext = e.reviewDecorations(opt);
t = performance.now();
const state = EditorState.create({ doc: text, extensions: [editorLivePreviewField.of(true), ext[0], ext[1], ext[2]] });
const buildMs = ms(t);
let decorations = 0;
RangeSet.spans([state.field(ext[0])], 0, text.length, {
  span() {
    decorations++;
  },
  point() {
    decorations++;
  },
});

t = performance.now();
pend.summarizeSource(text);
const pendingMs = ms(t);
t = performance.now();
const edits = a.resolveAllEdits(parsed, "accept");
const resolveAllMs = ms(t);
t = performance.now();
const fin = a.finalizeEdits(parsed, a.DEFAULT_FINALIZE);
const finalizeMs = ms(t);

console.log(
  JSON.stringify({
    chars: text.length,
    marks: parsed.all.length,
    problems: parsed.problems.length,
    parseMs,
    parseAvgMs: +parseAvg.toFixed(1),
    buildDecorationsMs: buildMs,
    decorations,
    pendingCountMs: pendingMs,
    resolveAllMs,
    edits: edits.length,
    finalizeMs,
    finalizeEdits: fin.length,
  }),
);
