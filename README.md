# Agentero × DeepSeek Harness

[Agentero](https://github.com/poco-ai/Agentero) 是本地优先的科研工作台。这个插件把它的文献库、笔记和 PDF 阅读器带进 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（下称 dsh），让 Agent 和你坐在同一个窗口里做科研：你读论文、做判断，Agent 帮你查资料、翻笔记、整理结论。文献和笔记保存在本地 Vault。在线检索、翻译、联网核查和模型对话会向所选服务发送对应的查询或内容。

![在文献主视图里对照阅读和记录证据](docs/workspace/notes-after.png)

## 第一次打开文献

1. 点 dsh 左侧的「文献」。拖入本地 PDF 或 BibTeX，或用「导入」粘贴 DOI、arXiv 编号或论文链接。想找新论文就点「发现」。
2. 在文件夹或标签下按 `/` 搜索，回车打开第一篇匹配的论文。再点「论文库」会回到刚才的位置。勾选多篇后可点「对比论文」，把带双链的对比表复制到 Markdown 笔记。
3. 在 PDF 上选中文字，点「摘录到笔记」。点笔记里的页码可跳回原页。拖动分隔线调整笔记宽度，双击重置。
4. 用顶部「笔记」整理跨论文的想法。需要讨论时，点论文右上角的会话按钮，在对话旁继续阅读。

[查看改版前后截图、快捷键和设计依据](docs/workspace/README.md)

## 一起做科研

- 从「文献」主视图打开多篇论文，也可以在会话右侧栏阅读，把选中的片段加入对话。
- Agent 能查你已经有的文献和笔记，回答时引用真实的本地论文。
- 讨论完可以让 Agent 把结论整理成笔记，下次接着用。
- 新论文让 Agent 按 arXiv、DOI 或链接导入，不用手动整理文件。

可以这样说：

> 帮我把这个方向近两年的论文找出来，导入文献库，再结合我的笔记整理一份提纲。

> 把这轮讨论整理成一篇阅读笔记，开头列出用到的论文。

![Agent 在对话中写笔记](assets/note.png)

## 能做什么

- **管理文献与导出引用**：文件夹、阅读状态与多标签筛选，多选批量操作，按 arXiv / DOI / 本地 PDF / BibTeX 导入；支持按选中、当前筛选、文件夹或全库范围预览并导出 BibTeX、BibLaTeX、RIS、CSL-JSON 及 GB/T 7714、APA、MLA、IEEE、Chicago 文本引用，单篇支持一键复制引用。
- **读 PDF（原文 / 译文 / 对照）**：翻页、查找定位、目录与文档内链接；支持**原文**、原位重排**译文**与双栏同步滚动**对照**三种阅读模式（对照支持实时译文或本地译文 PDF），划词后复制、高亮、批注、即时翻译或加入对话。
- **多引擎翻译与模型预设**：可使用 dsh 模型或复用桌面端翻译配置，同时内置免配置免费翻译（Index-Translate 35B/2B、腾讯交互翻译、火山翻译、Google、Bing、CNKI）以及专用翻译模型一键预设（`MiniCPM5-2B`、`Tencent HY-MT3-1.8B`、OpenAI 兼容接口、DeepL），保留公式与版面并持久化本地译文缓存，重新打开秒级复用。
- **写科研笔记**：支持富文本与 Markdown 源码模式切换、YAML Frontmatter 属性栏、KaTeX 数学公式与 `\ce{...}` `mhchem` 化学反应式渲染、中英混合字数统计；`notes/` 支持多级目录管理，PDF 右侧栏支持同一篇论文下新建与切换多篇笔记。
- **让 Agent 动手**：查文献、按指定格式导出参考文献、检索与导入论文、读写论文多笔记与知识库笔记。

## 安装

需要 dsh 0.2.x、0.3.x 或 0.4.x（`engines.dsh`: `>=0.2.1-rc.5 <0.5.0-0`）、Node.js 24.9+、一个 Agentero Vault，以及 Agentero CLI 0.20+（兼容 0.18+）。

插件已发布到 npm，直接安装：

```sh
dsh plugin --profile web add agentero-dsh
```

启动：

```sh
dsh web --no-open
```

看到 `[agentero] plugin loaded` 后打开终端打印的链接。插件默认跟随当前会话的工作目录，自动识别或初始化该目录下的 Agentero Vault。在 DSH 0.4 中，如果会话没有提供目录，插件会读取工作区默认环境的主目录（第一个文件夹）。如需安装 CLI 或查看当前知识库状态，可在侧边栏「插件」中打开 `agentero-dsh`，点击 `agentero-host` 行的「配置」，或从「更多」→「设置」→「Agentero」进入同一份配置表单：

- **Agentero CLI**：点右侧「安装」会从 GitHub Release 下载与本机匹配的官方 CLI（优先使用 curl 并自动回退至 Node `fetch`），校验 SHA-256 后连同配套的 PDFium 写入用户目录，并把可执行文件路径填好。安装位置与桌面端共用，桌面端已经装过 CLI 时直接复用；版本低于 0.18 时这里会提示更新。
- **自动工作区知识库与兜底目录**：切换到带有工作区目录的会话时，插件会自动定位或通过 `agentero vault create` 初始化该目录的 Vault（若尚未安装 CLI，文献面板和设置页会提示先安装 CLI，装好后自动恢复）；也可在设置页手动指定兜底 Vault 目录，在无工作区会话时启用。
- **论文翻译**：可切换自动/Harness 模型、内置免费翻译、OpenAI 兼容预设（`MiniCPM5-2B`、`Tencent HY-MT3-1.8B`）或桌面端配置，设置目标语言与自定义翻译提示词。

![在 dsh 设置中查看 CLI 状态、创建知识库，并进入 Agentero 桌面版](assets/settings.png)

也可以手动安装 CLI：在 Agentero 桌面端打开「设置 → 关于 → 安装 CLI」，或参考 [CONTRIBUTING.md](CONTRIBUTING.md) 本地构建。确认终端里能运行：

```sh
agentero --help
```

配置会直接保存到当前 dsh profile，不需要手动编辑 `cordis.patch.yml`。设置页选择的知识库目录会立即生效；CLI 路径留空则使用 PATH 里的 `agentero`。

## 数据

论文、PDF、笔记和标注都留在 Vault 里，和 [Agentero 桌面端](https://github.com/poco-ai/Agentero) 共用。插件只在本机运行，不另建数据库。

## 桌面版

插件把 Agentero 的 Vault 带进 dsh；[Agentero 桌面版](https://github.com/poco-ai/Agentero) 提供完整的本地工作台：文献管理、PDF 标注、OCR、全文翻译、写作与 Agent 协作。两边共用同一个 Vault，可以按场景切换。

[下载 Agentero 桌面版](https://github.com/poco-ai/Agentero/releases/latest)

## 已知限制

- 若扫描件已有 MinerU / Paddle 版面分析产物（`source/layout-index.json`、`source/layout.json` 或 CLI 几何结果），阅读器会自动投影文本层用于划词和文档内查找；尚未生成版面产物的扫描件仍需先在桌面端或 CLI 做 OCR 和版面分析。
- 译文重排层保留文档内跳转链接；重排译文上的直接划词高亮暂不支持（可在原文或对照模式左栏划词标注）。

## 开发

见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 交流反馈

<p align="center">
  <img src="https://raw.githubusercontent.com/poco-ai/Agentero/main/docs/public/assets/community-qr.png" alt="Agentero 交流群二维码" width="240" />
  <br/>
  <sub>扫码加入微信群；也可以到 <a href="https://github.com/poco-ai/Agentero/issues">Agentero Issues</a> 反馈。二维码 7 天内有效。</sub>
</p>
