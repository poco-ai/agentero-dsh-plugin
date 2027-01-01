# 贡献指南

`agentero-dsh-plugin` 是 Agentero 的 DeepSeek Harness 组合包。它单独成库，本地检出放在 Agentero 工作树里，方便对照 Motif 源码开发。

```text
motif/
├── deepseek-harness/      # Harness 宿主
└── agentero-dsh-plugin/   # 本仓库
```

本仓库的 Git 远程是 <https://github.com/poco-ai/agentero-dsh-plugin>。不要把这个目录提交进 Motif。

## 如何贡献

1. 从 `main` 拉出功能分支。
2. 按下面的「体验」在 `web` profile 里确认插件能加载，并能打开一篇论文。
3. 用 [Conventional Commits](https://www.conventionalcommits.org/) 写提交说明，例如 `feat: register the agentero tool`。一次提交只做一件事。
4. 推送分支，打开 Pull Request，说明改了什么、如何验证。

问题用 GitHub Issues。破坏性改动写在 PR 描述里。

## 环境要求

对照 [DeepSeek Harness 开发指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/development.md)：

- Node.js 24.9 或更新。本仓库 `engines.node` 与宿主一致。
- pnpm 11.28.5。Harness 在根 `package.json` 的 `packageManager` 里锁定这个版本。本机若已有别的 pnpm，在仓库目录里用 Corepack 启动，避免用到旧版本：

  ```sh
  corepack enable
  corepack prepare pnpm@11.28.5 --activate
  corepack pnpm --version
  ```

- Git 2.26 或更新。
- 调用模型时再准备 DeepSeek API key。只验证插件是否加载时不需要。

当前宿主同时兼容 DSH `0.2.x`、`0.3.x` 与 `0.4.x`。本包在根 `package.json` 中用 `engines.dsh` 声明 `>=0.2.1-rc.5 <0.5.0-0`，四个子包将 `@deepseek-ai/cordis` 的 `peerDependencies` 设为 `>=4.0.5 <5.0.0`。DSH Market 元数据通过根包的 `dsh.manifestVersion: 1`、`dsh.bundle.listedByDefault: true`、`icon`（`./assets/icon.svg`）以及 `locale/{en,zh}.json` 提供。

## 体验

宿主仍然是上面的并列检出，供 `pnpm dsh` 启动源码版。插件自身的类型检查改用 npm 上的 `@deepseek-ai/*` 包，不再读取旁边的检出。看文献和 PDF 还需要一份已经有论文的 Agentero Vault（含 `papers/` 和 `.agentero/catalog.sqlite`），以及本仓库上层 Motif 编出来的 `agentero-cli`（0.18 及以上）。

先构建宿主、插件和 CLI：

```sh
cd motif/deepseek-harness
corepack pnpm install
corepack pnpm run build

cd ../agentero-dsh-plugin
corepack pnpm install

cd ..
cargo build -p agentero-cli
```

宿主的 `pnpm run build` 生成仓库产物，之后 `pnpm dsh` 直接使用这些产物。已经构建过就可以跳过。插件的安装不再自动构建，改完代码后运行 `corepack pnpm build` 生成四个包的 Node 入口和浏览器 client bundle（同时将 `mermaid/dist/mermaid.min.js` 复制到 `packages/host/lib/vendor/mermaid.min.js`）。`lib/` 和 `node_modules/` 不提交。只做类型检查时运行 `corepack pnpm typecheck`。

四个包把 `@deepseek-ai/cordis` 放在 `peerDependencies`（`>=4.0.5 <5.0.0`）。客户端专用 UI/编辑器/渲染依赖（`lucide-react`、`radix-ui`、`@platejs/*`、`@embedpdf/core`、`mermaid` 等）只放在各子包的 `devDependencies` 中由 esbuild 打包进 `lib/client.js`，不放入运行期 `dependencies`，以避免在 DSH 0.3 `verifyGenerationPeers()` 中引入传递 `peerDependencies`；`host` 的运行期 `dependencies` 仅保留 Node 端所需包（`@embedpdf/pdfium`、`fflate`、`pdf-lib`、`tar`）。根 `package.json` 用 `workspace:^` 依赖这四个包，`pnpm publish` 会把它写成具体版本。

装进 `dsh web` 启动的那个 profile。CLI 把第一个非选项词当成 profile 名：`dsh web` 就是 `--profile web`。不要再写一遍 `--profile`，否则会报 profile 选了两次。名为 `desktop` 的 profile 只给 Electron 用，CLI 不能启动它。

```sh
cd motif/deepseek-harness
corepack pnpm dsh plugin --profile web add ../agentero-dsh-plugin
corepack pnpm dsh web --dump-config
```

`--dump-config` 里应能看到 `# == agentero-dsh`，以及 `agentero-host`、`agentero-library`、`agentero-notes`、`agentero-pdf` 四行。

Vault 可以在文献面板顶部的「选择知识库」中指定：选择已有知识库根目录并打开，DSH 会保存到当前 profile，并记住最近的目录。切换前先保存笔记，切换后页面会重新载入。CLI 路径仍可在本机 profile 配置；也可手动配置 Vault。不要把本机路径写进会提交的 `cordis.patch.yml`。编辑 `~/.dsh/profiles/web/cordis.patch.yml`（设置了 `DSH_HOME` 时是 `$DSH_HOME/profiles/web/cordis.patch.yml`）。后一层会整段替换目标行的 `config`，不会按键合并，所以两个字段写在一起：

```yaml
- id: agentero-host
  config:
    vault: /绝对路径/到/Vault
    agenteroBin: /绝对路径/motif/target/debug/agentero-cli
```

仅当工作区、配置和自动发现均未能提供可用的 Vault 时，依赖知识库的接口才返回 503。`agenteroBin` 也可以是 PATH 上的 `agentero`，写绝对路径更稳。

启动：

```sh
corepack pnpm dsh web --no-open
```

终端出现 `[agentero] plugin loaded` 后，用它打印的 `http://127.0.0.1:3080/?token=...` 打开。在左侧「文献」主视图点论文行打开 PDF，选中文字并摘录到笔记。返回论文库检查滚动位置，再点论文标签的会话按钮验证右侧栏。只看界面时不需要 DeepSeek API key。更多验证步骤见[工作区说明](docs/workspace/README.md)。

卸下插件：

```sh
corepack pnpm dsh plugin --profile web remove agentero-dsh
```

profile 目录不属于任何一个 Git 仓库。

## 插件在仓库里的形态

根目录是组合包，不自己导出 `apply`。`cordis.patch.yml` 按包名插入四个 loader 行：

```yaml
- insert:
    - id: agentero-host
      name: 'agentero-dsh-host'
    - id: agentero-library
      name: 'agentero-dsh-library'
    - id: agentero-notes
      name: 'agentero-dsh-notes'
    - id: agentero-pdf
      name: 'agentero-dsh-pdf'
```

每个包的 Node 入口导出 `name` 与 `apply`。带界面的包另外声明 `dsh.client.platform: web`，`exports["./client"]` 指向 `lib/client.js`。这个文件以 `window.__ModuleLoader__.load` 开头，React 和 `@deepseek-ai/dsh-client-*` 保持为外部 `require()`；非 baseline 的外部模块请求在 `dsh.client.external` 中显式声明（如 `host` 声明 `@deepseek-ai/dsh-client-ui-primitives`，`library` 声明 `@deepseek-ai/dsh-client-store` 与 `@deepseek-ai/dsh-client-ui-primitives` 并通过 `dsh.client.inject` 声明前置依赖）。

Host 的 Node 插件名是 `agentero-host`。它默认启用自动工作区 Vault 路由（`followWorkspace: true`）：优先解析当前活跃会话工作区 `cwd` 下的 Vault，并在 CLI 可用时自动初始化；若 CLI 尚未安装或初始化失败，会在 `VaultInfo.workspaceInitError` 中透出简要原因并回退到手动配置的兜底 `vault`（默认 `""`）。同时支持 DSH 0.3 `webserver/authorize` 传入的已鉴权 `peer`、DSH 0.2 `connection.requestRejection` 以及本地 loopback host 校验。Host 在 `/agentero/api` 下提供论文列表、PDF 字节、标注、`mermaid.js`（优先读取 `lib/vendor/mermaid.min.js`），以及 `<vault>/notes` 的笔记列表和文件读写。文献包 `agentero-dsh-library` 同时注册左侧边栏主视图（`sidebar.panellist` + `main` 槽位 `agentero-library`）和右侧边栏标签页（`sidebar.right.pane.tab`）；主视图通过 `agentero.workspace.reader`、`agentero.workspace.notes` 和 `agentero.workspace.paper-notes` 复用阅读器及编辑器，跨包类型见 `packages/workspace-slots.d.ts`。点击论文或笔记在原位打开标签。用户选择「在会话侧栏打开论文」时，才切回会话主视图并调用右侧栏 opener。笔记面板列出并编辑 `notes/`，并填进 PDF 右侧的论文笔记槽。PDF 面板用 EmbedPDF / PDFium 阅读；划词得到的选区坐标由 Host 直接写入 `marks/`，与桌面端共用同一套标注格式。它注册两个资源地址：vault 内的 `*.pdf` 文件，以及用论文目录表示的 `dsh-resource://agentero-paper/<论文目录>`。文献库点一行走后者，因为右侧标签页跨刷新只保留地址，不保留导航参数。Host 另外提供 `GET /agentero/api/pdfium.wasm`。

Host 只调用 Agentero CLI 0.18 起的命令目录（`paper` / `annotation` / `file` / `vault`）。成功时 stdout 直接是 JSON 文档，失败时 stderr 是 `{ error: { code, message, hint } }`，列表命令按 `--limit` 和 `--cursor` 分页。适配层分三处：`cli-run.ts` 负责调用、错误解析和翻页，`catalog.ts` 对应单条命令，`paper-list.ts` 负责文献列表——`paper list` 只带标题、阅读状态、标签和 revision，作者与年份由每篇一次 `paper get` 补全并按 revision 缓存；改已读状态要带上列表里的 revision（`paper update --if-revision`）。这些纯逻辑的测试在 `packages/host/tests/cli.test.ts`。`cli-install.ts` 把 CLI 装到与桌面端相同的 `<data>/Agentero/cli/v-<版本>/`，二进制旁边必须保留同一压缩包里的 PDFium，文本定位靠它加载。

设置页在 `packages/host/src/client/settings.tsx`，同时注册到 Settings 的 `settings.section`（导航名 `Agentero`）和插件详情页的 `plugins.row.config`（key 为 `agentero-dsh#agentero-host`）。两个入口共用 `AgenteroSettings` 与同一个 `AgenteroSettingsModel`；插件页的 summary 仅显示摘要，page 显示完整表单，不使用 owner 提供的通用 form。插件页契约通过 `@deepseek-ai/dsh-client-ui-plugin-manager/client` 的 type-only import 引入，注册由 `ctx.slots.inject` 管理生命周期。CLI 字段通过 `ctx.configForms.get('agentero-host')` 走 dsh 的配置表单，`settings-model.ts` 负责草稿和保存；知识库走会校验目录的 `PUT /agentero/api/vault`，成功后刷新页面。文献主视图顶部和会话侧栏都可切换知识库。`packages/host` 单独配置了 shadcn（`components.json`，别名 `@/*` 指向 `src/client/*`）；新增原子组件可以 `cd packages/host && npx shadcn@latest add <name>`，也可以照 `src/client/ui/` 现有写法手写。其他面板各自维护自己的组件。

生效配置从空根开始，按这个顺序叠层：

1. profile 的 `dsh.profile.bundles`，先是 `@deepseek-ai/dsh-base`，再是后安装的组合包。
2. profile 自己的 `cordis.patch.yml`。
3. `$DSH_HOME/cordis.patch.yml`。
4. 命令行上的每个 `--patch`。

后应用的层按行覆盖。patch 会替换目标行的整个 `config`，不会按键深度合并。

## 日常改代码

1. 改对应包的 `packages/<name>/src/`。
2. 在本仓库运行 `corepack pnpm build`。
3. 重启 `corepack pnpm dsh web --no-open`。

只改 profile 或 home 的 `cordis.patch.yml` 里已有行的 `config` 时，Cordis 会热替换该插件。`vault`、`agenteroBin`、`recentVaults` 是 volatile 字段，改它们只会更新运行中的引用，不会重挂载。组合包的安装和移除要重启进程后才生效。

临时用绝对路径加载 TypeScript、不经过 `lib/` 时，在本仓库写一份不提交的 `dev.patch.yml`：

```yaml
- insert:
    - id: agentero-host
      name: '/绝对路径/motif/agentero-dsh-plugin/packages/host/src/index.ts'
```

然后：

```sh
cd motif/deepseek-harness
corepack pnpm dsh web --patch ../agentero-dsh-plugin/dev.patch.yml --no-open
```

这条路径只用于冒烟。要安装、分发的仍然是声明了 `dsh.bundle` 的组合包。

## 发布到 npm

插件按产物分发：发布时构建，用户装到的是 `lib/`，安装阶段不执行构建脚本，也不需要 `allowBuilds`。

发布由 GitHub Actions 完成：推送 `v*` 标签后，`.github/workflows/release.yml` 会安装依赖、做类型检查、构建、校验标签与六个包的版本一致，然后按拓扑顺序先发子包、再发根包。仓库或组织的 Actions secrets 里需要有 `NPM_TOKEN`，它来自有这几个包发布权限的 npm 账号。

发版步骤：

```sh
corepack pnpm bump 0.1.2
git add package.json pnpm-lock.yaml packages/*/package.json
git commit -m "chore(release): v0.1.2"
git tag v0.1.2
git push origin main --tags
```

`bump` 会把根包和四个子包的版本一起改掉。带预发布后缀的版本（如 `0.1.1-beta.1`）会自动发到 `next` dist-tag，正式版发到 `latest`。

npm 对非交互发布启用了 staged publishing：CI 上传成功只代表版本进了暂存队列，不会直接上线；未批准的版本显示为 `0.0.0-stage`，不能安装。上传后需要维护者在本地用 2FA 批准：

```sh
npx npm@latest stage list
npx npm@latest stage approve <stage-id>
```

本地 npm 需要 11.15.0 或更新才有 `npm stage`（当前检出环境是 11.13，所以用 `npx npm@latest`），也可以在 npmjs.com 的包页面批准。六个包都要批。

本地手动发布（备用）：

```sh
npm login --registry=https://registry.npmjs.org
corepack pnpm release
```

`npm publish` 只认 `--otp`。账号开了 2FA 时把验证码通过 `npm_config_otp` 传进去，例如 `npm_config_otp=123456 corepack pnpm release`。

这些包不带 scope，可以直接由个人 npm 账号发布，包名在 npm 上全局唯一，六个包分别是：

| 包 | 用途 |
| --- | --- |
| `agentero-dsh` | 组合包，声明 `dsh.bundle` |
| `agentero-dsh-host` | Host 与设置页 |
| `agentero-dsh-library` | 文献库面板 |
| `agentero-dsh-notes` | 笔记面板 |
| `agentero-dsh-pdf` | PDF 面板 |

用户安装：

```sh
dsh plugin --profile web add agentero-dsh
```

不要再从 `github:` 安装：Git 安装拿到的是源码，pnpm 会拦截 `prepare`，而用户 profile 里的 `allowBuilds` 键带有 commit hash、每次推送都会失效。npm 包里已经包含构建产物。

## 提交时不要带上

- `node_modules/`
- `lib/`
- `dev.patch.yml`（里面是本机绝对路径）
- API key、`.env`、profile 目录

发布前先运行 `corepack pnpm build`，让四个包的 `lib/` 进入各自的 npm 包；`lib/` 仍然不提交。根包只携带 `cordis.patch.yml`，四个子包通过 `dependencies` 装进 profile。
