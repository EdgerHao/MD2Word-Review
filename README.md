# MD2Word-Review

> Word 式的修订与批注，直接写在 Markdown 里；经 Pandoc 导出 Word 时就是**原生修订和批注**，不需要任何过滤器或额外配置。

**Word-style track changes and comments in Markdown that export to native Word revisions and comments through Pandoc — no filter, no extra configuration.**

---

## 它解决什么问题

写作者的正文在 Obsidian，合作者只在 Word 里工作。已有的两个 Obsidian 审阅插件（Commentator、Track Changes）都把标记写成 CriticMarkup（`{++插入++}`、`{>>批注<<}`），导出 Word 时会变成字面的花括号。

本插件把两者的功能合并为一，并换成 Pandoc 表示 Word 修订的写法：

```markdown
页岩的润湿性受有机质控制<span class="deletion" author="张三" date="2026-11-29T10:00:00+08:00">，这一点非常重要</span><span class="insertion" author="张三" date="2026-11-29T10:00:00+08:00">，其机理仍有争议</span>。<span class="comment-start" id="3" author="李四" date="2026-11-29T10:05:00+08:00">建议补充 TOC 与接触角的交会图</span>已有研究表明两者呈负相关<span class="comment-end" id="3"></span>。
```

- `pandoc 笔记.md -t docx` → Word 里是真正的修订（带作者、时间）和批注。
- `pandoc 笔记.docx -f docx -t gfm --track-changes=all` → 转回同样的写法，插件照样显示、接受、拒绝。

## 功能

| 类别 | 功能 |
| --- | --- |
| **创建** | 插入新增、标记删除、标记替换、高亮、批注（选区批注或光标处零宽批注，对话框内输入正文）、AI 文本标记 |
| **实时预览** | 新增绿底、删除红底加删除线、替换处“旧 → 新”并强调变化的字符、高亮、AI 文字彩虹色；批注显示为作者小标签 + 底色范围；按作者配下划线颜色；方向键自动跳过看不见的标签 |
| **阅读模式** | 按“接受后”的样子显示；批注为一个可悬浮的图标；可切换为全部显示或“拒绝后” |
| **审阅面板** | 每处修订、每个批注线程、每处高亮一张卡片；接受、拒绝、回复、编辑批注、删除消息或线程；点击卡片跳到正文 |
| **批量** | 光标处接受/拒绝、选区内接受/拒绝、全文接受/拒绝（带确认）、定稿（按规则一次清理） |
| **全库** | 待审总览（哪些笔记还有未决项）、状态栏计数、可跳过的文件夹 |
| **跳转** | 上一处/下一处修订、上一条/下一条批注 |
| **导出** | 零配置导出为 Word 原生修订与批注（见下） |
| **界面** | 简体中文 / English，默认跟随 Obsidian |

## 安装

**BRAT 测试版**：安装 [BRAT](https://github.com/TfTHacker/obsidian42-brat) → 打开 BRAT 设置 → 「Beta plugin list」→ 填 `EdgerHao/MD2Word-Review` → 启用插件。

**手动**：把 Release 里的 `main.js`、`manifest.json`、`styles.css` 放进 `<库>/.obsidian/plugins/md2word-review/`。

要求 Obsidian ≥ 1.13。

## 使用

1. 在设置里填「我的名字」（会写进每个标记的作者）。
2. 选中文字 → 命令面板或右键菜单「审阅」→ 标记为删除 / 替换 / 高亮 / 插入批注；光标处 → 插入新增，然后直接输入。
3. 右侧「审阅」面板里逐条处理。
4. 像平时一样用 Pandoc 导出 Word。

## 导出与导入

```sh
# Markdown → Word：修订与批注即为原生格式，不需要过滤器
pandoc note.md -f markdown -t docx -o note.docx

# Word → Markdown：修订与批注保留为同一种写法
pandoc note.docx -f docx -t gfm --track-changes=all --wrap=none -o note.md
```

输入格式需为 Pandoc Markdown 家族（`markdown`、`gfm` 等）。带 `<sub>`/`<sup>` 的笔记照常挂自己的过滤器即可，与本插件无关。

**已知边界**（来自 Pandoc 本身，详见 [PRD](docs/PRD.md) §3.9）：

- 段落标记不被跟踪：整段新增在 Word 里“全部拒绝”后会留下空段落。
- 高亮在 Word 中固定为黄色、无作者；要署名请用批注。
- AI 文本标记导出为普通文字（它本来就只是视觉标记）。
- Word 转回 Markdown 后，纯空白的修订会丢失跟踪（极少见）。

## 给 AI 助手

让 AI 助手以「修订」而不是「直接覆盖」的方式改稿时，把 [docs/SKILL.md](docs/SKILL.md) 交给它。里面是完整的格式规范和写作守则。

## 相关文档

- [产品需求文档 PRD](docs/PRD.md) — 格式规范、功能需求、与两个上游插件的功能对齐矩阵、技术验证记录
- [SKILL.md](docs/SKILL.md) — 给任意 Agent 的标记格式规范
- [AGENTS.md](AGENTS.md) — 仓库维护指南
- [CHANGELOG](CHANGELOG.md)

## 致谢与许可

合并了两个 MIT 许可的 Obsidian 插件的功能并包含源自它们的代码：

- [obsidian-track-changes](https://github.com/philphilphil/obsidian-track-changes)（Track Changes, © philphilphil）— 工程骨架、审阅面板、全库总览、定稿、编辑引擎的骨架
- [obsidian-criticmarkup](https://github.com/Fevol/obsidian-criticmarkup)（Commentator, © kometenstaub and Fevol）— 功能设计

MIT。上游许可文本见 [THIRD_PARTY_LICENSES/](THIRD_PARTY_LICENSES/)。

---

## English

### What it is

Write revisions and comments directly in Markdown, see them in Obsidian the way Word shows them, accept or reject them — and when the note is exported with Pandoc, they come out as **native Word tracked changes and comments**, with author and date, without any filter.

### Install

BRAT → add `EdgerHao/MD2Word-Review` → enable. Or copy `main.js`, `manifest.json`, `styles.css` from the latest release into `<vault>/.obsidian/plugins/md2word-review/`. Requires Obsidian 1.13+.

### Use

Set your name in the plugin settings. Select text and use the commands or the *Review* context menu to mark a deletion, a replacement, a highlight or a comment; put the cursor somewhere and insert an addition, then type. Work through the review panel. Export with Pandoc as usual.

```sh
pandoc note.md -f markdown -t docx -o note.docx                                   # marks → Word revisions
pandoc note.docx -f docx -t gfm --track-changes=all --wrap=none -o note.md        # Word revisions → marks
```

### Notes for agents

Hand [docs/SKILL.md](docs/SKILL.md) to any agent that should edit a note as tracked changes rather than overwrite it.

### Known limits (Pandoc's, not the plugin's)

Paragraph marks are not tracked; a whole inserted paragraph leaves an empty paragraph in Word after "reject all". Highlights are plain yellow in Word and carry no author. The AI-text mark exports as plain text.

### License

MIT. Contains code derived from two MIT-licensed plugins, [obsidian-track-changes](https://github.com/philphilphil/obsidian-track-changes) and [obsidian-criticmarkup](https://github.com/Fevol/obsidian-criticmarkup); their notices are preserved in [THIRD_PARTY_LICENSES/](THIRD_PARTY_LICENSES/).
