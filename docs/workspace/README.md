# 从找论文到写笔记

从 DSH 左侧打开「文献」。顶部是当前知识库、论文库、笔记和已打开的论文。先在论文库筛选，打开几篇原文，再切回论文库，刚才的筛选、勾选和滚动位置都会保留。需要和 Agent 讨论时，点论文右上角的会话按钮，在会话侧栏继续读这篇论文。

## 同一窗口下的改动

以下截图取自真实的 DSH Web 页面，窗口为 1440 × 900。改版前使用 [ddef4e1](https://github.com/poco-ai/agentero-dsh-plugin/commit/ddef4e13ff83a48ded5622ace66f52f7e903c765) 的客户端源码。该版本的引用核查回调未通过类型检查，截图时直接打包了原有 PDF 客户端。文献、作者、摘要和 PDF 均为演示数据。笔记改版后展示了实际写入的摘录和研究问题。点击图片可看原图。

| 任务 | 改版前 | 改版后 |
| --- | --- | --- |
| 第一次打开空库 | [![只有空结果提示](empty-before.png)](empty-before.png) | [![本地导入、标识符导入和在线发现](empty-after.png)](empty-after.png) |
| 从 16 篇文献里找论文 | [![搜索嵌在表头，导入用加号表示](library-before.png)](library-before.png) | [![独立的导航、筛选和操作区](library-after.png)](library-after.png) |
| 点击同一篇论文 | [![回到会话，在右侧阅读](reader-before.png)](reader-before.png) | [![在主视图打开可关闭的论文标签](reader-after.png)](reader-after.png) |
| 边读边写 | [![会话右栏内上下排列](notes-before.png)](notes-before.png) | [![可调整宽度的笔记栏和页码回链](notes-after.png)](notes-after.png) |

在这组截图中，阅读器按页宽适配时显示的缩放值从 102.4% 提高到 186.2%。这只描述同一份 PDF 在该窗口中的显示大小。打开笔记后仍可见整栏正文和研究问题。窗口较窄时，阅读和笔记改为上下排列，论文库、笔记入口保持可见。

## 三个常用操作

**按主题查找。** 按 `/` 聚焦本地搜索。表格里可用上下键移到相邻行，空格勾选，回车打开。点击左栏的文件夹和标签可组合筛选，点击条件即可移除。无匹配时可将关键词带到「发现」，确认后才发起在线检索。文献库左上角的面板按钮可收起导航，在窄窗口中可用它展开文件夹和标签。

**读到证据就摘录。** 选中 PDF 文字，点「摘录到笔记」，原文和页码会追加到当前论文笔记。富文本模式下点页码可回到原页，也可继续用 Markdown 源码编辑。宽窗口里拖动分隔线调整宽度，双击恢复默认。键盘聚焦分隔线后可使用左右键，Home 和 End 可直接调到最小或最大宽度。

![划词菜单中的摘录动作](selection.png)

**对照多篇研究。** 勾选两篇或更多文献，在底部点「对比论文」。按选中顺序对照作者、年份、出处、标签、标识符和已有摘要。没有数据的整行会隐藏，单篇缺失的值标为「—」。可直接打开某篇的原文或笔记，复制带论文双链的 Markdown 表格，或复制一段带来源的对比提问。复制不会向模型发送内容。

![三篇论文的本地对比表](comparison.png)

[390 × 844 窄屏阅读与笔记](mobile.png) · [英文深色文献库](dark.png)

## 为什么这样布局

| 参考 | 观察与取舍 |
| --- | --- |
| [Agentero 桌面版工作区](https://github.com/poco-ai/Agentero/tree/d5cc0beafff26ebb3422706b8deb0ce991d47388/docs/public/assets/screenshots)、[文献组件](https://github.com/poco-ai/Agentero/tree/d5cc0beafff26ebb3422706b8deb0ce991d47388/src/components/library)、[阅读器](https://github.com/poco-ai/Agentero/tree/d5cc0beafff26ebb3422706b8deb0ce991d47388/src/components/viewer/pdf/chrome) | 延续左侧整理、顶部切换文档、正文旁写笔记的习惯。两端共用 Vault 和 Markdown，DSH 自己的会话入口仍在。 |
| [DSH 官方插件管理器](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-plugin-manager/README.zh.md) | 让导航和搜索留在可预期的位置，结果区独立滚动。搜索框支持 Escape 清空，窄窗口按实际可用宽度收起目录。 |
| [dsh-explorer 的文档状态](https://github.com/ZrSiO4-y/dsh-explorer/blob/main/lib/client.js#L354-L438) | 借鉴按路径复用标签和分栏阅读。页码、标注和论文子笔记都指向同一篇文献，只挂载当前阅读器，避免同时渲染多份 PDF。 |
| [dsh-git-sidebar 的面板](https://github.com/dsh-plugins/dsh-git-sidebar/blob/main/src/client/panel.ts) 与 [样式](https://github.com/dsh-plugins/dsh-git-sidebar/blob/main/src/client/styles.ts) | 参考按会话保存状态和有限宽度下的操作分组。主视图保留完整标签，紧凑视图将次要工具收进菜单，文献和笔记保持会话侧栏入口。 |
| [dsh-marktext](https://github.com/Roland0511/dsh-marktext/blob/main/README.zh.md) | 重视本地文件的一致性。保存附带读取时的修订值，遇到冲突时提示用户，避免用旧文稿覆盖外部修改。 |
| [Zotero 阅读器与笔记](https://www.zotero.org/support/pdf_reader) 和 [Overleaf 布局](https://docs.overleaf.com/navigating-in-the-editor/working-with-the-pdf-viewer/editor-and-pdf-layout-and-sizing) | 摘录保留来源页，分隔线可拖动。读原文和写笔记的空间由用户决定。 |
| [alphaXiv](https://www.alphaxiv.org/commentguidelines) 和 [ClawsGO Science](https://clawsgo.cn/) | 讨论要能落回论文，综述需要可复用的对照材料。对比表明确保留每列对应的论文，提问可先审阅再发送。 |

上述参考来自公开源码、项目文档、产品介绍和本地桌面仓库。没有引入第三方插件运行时。产品介绍仅用于理解工作流程。

## 验证与边界

- 在 macOS、Node.js 26.14.0、Agentero CLI 0.22.0、DSH 0.3.0-rc.5 和 Chromium 中使用独立临时知识库。运行 `pnpm typecheck`、`pnpm build`、`pnpm test`、`node scripts/check-packs.mjs`。
- 浏览器验证覆盖空库导入 PDF、拖动归档和文件夹改名、搜索和连续多选、卡片和图谱、三篇对比与剪贴板、切回会话侧栏、刷新恢复标签、缺少 PDF 时打开笔记及补回文件后重试。
- 从第一页划词，将摘录和页码写入笔记。在源码模式追加问题并立即切换标签，检查磁盘内容和重新打开的编辑器。连续两次由第二页点回第一页，再翻到第二页切换标签，验证恢复页码。
- 分别检查了 390、600、760、1000 和 1440 像素宽的浏览器视口。移动端截图来自 Chromium 窄视口。未做手机真机、全版本 DSH、线上模型或外部检索服务的端到端测试。检索和翻译协议用测试替身验证。
- 论文标签列表保存在当前浏览器会话中，阅读位置和分栏宽度存在本机。两端共享文献、笔记和标注文件，窗口布局各自保留。摘录回链精确到页。论文对比展示已有字段，不自动生成结论。
