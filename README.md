# DSH·写入规则守卫

在写入类工具执行前按配置的正则检查内容，命中即拒绝写入并把 `pwsh` 切到禁用态。本回合内任一被拦截工具真实执行成功即解除禁用，回合结束恢复允许。`mode` 默认 `all`，任何失败都禁用；选 `guard` 则只认规则拦下，执行报错不改变状态。错误信息命中 `exemptErrors` 的失败不算失败。

默认规则与工具范围由 `cordis.patch.yml` 随安装注入，匹配全角圆括号，默认覆盖 `edit` / `write` / `apply_patch` / `edit_remote` / `write_remote` / `apply_patch_remote`，都可在配置文件里改。代码不内置默认规则，`rules` 为空即不拦截。

设置页里有一页「写入规则守卫」，逐条列出规则，每条一个开关，另有总开关与拦截模式。开关与模式写入活动 profile 的 Cordis patch，和手改配置文件等价，对所有会话生效。

只想在某个会话里单独设置时，切到会话视图的「写入规则」页，可逐条关掉规则，也可单独选拦截模式。它只写当前会话的豁免与模式，不碰全局设置；豁免按规则 pattern 记在 `sessionOverrides`，模式按会话 id 记在 `sessionModes`，选「跟随全局」即回到全局模式。

## 工作方式

设置页由 client 半身绘制，经 `settings` 远端的 `describe` 与 `update` 读写配置，不另存状态。

host 半身 `lib/index.js` 维护「禁 `pwsh`」状态：`pre-execute` 按 `enabled` 与 `rules` 检查写入内容，命中即进禁态；`post-execute` 按真实结果收口，成功即解禁，`all` 模式下报错也禁用，`guard` 模式下报错不改状态。`pwsh` 放行与否由当前禁态决定。

## 拦截范围

- 工具：常态拦 `edit`、`write` 和 `apply_patch` 的写入内容，patch 默认再拦 [dsh-remote-file-system](https://github.com/better-er/dsh-remote-file-system) 的 `edit_remote`、`write_remote` 与 `apply_patch_remote`，也可自行配置更多工具。`pwsh` 被拦时的文案由 `pwshMessage` 决定。
- 字段：`edit` 的 `new_string`、`write` 的 `content`、`apply_patch` 经 `@deepseek-ai/dsh-fs-patch` 解析出的 `add` 正文与 `update` 各 hunk `newLines`；`extraTools` 的工具按各自 `contentKey` 提取新内容，声明 `kind: patch` 时按补丁解析并按文件归集路径。默认 `edit_remote` 取 `new_string`、`write_remote` 取 `content`、`apply_patch_remote` 取 `input` 补丁。
- 场景：默认全局所有会话生效，`run_code` 内嵌的 `edit` / `write` 子调用同样被捕获；会话视图的「写入规则」页可以只给当前会话关掉指定条目或单独设置拦截模式。

## 宣传片

四件一起讲的宣传片，中文与日语配音两版同在一个投稿里：

| 文件四件套宣传片 · 一个核心，三个辅助 |
| :---: |
| [![文件四件套宣传片](https://i2.hdslb.com/bfs/archive/8a1e21d2afe4c23f587ed11bd94ef9172ea5651e.jpg)](https://www.bilibili.com/video/BV1EUar6YEp3/) |

## 安装

**从 GitHub 安装**：源码在 `src/`，`lib/` 不入仓库，安装时 npm 会触发 `prepare` 脚本现场构建出 `lib/index.js` 与 `lib/client.js`。

```powershell
dsh plugin --profile web add github:better-er/dsh-write-rule-guard
```

**从 npm 安装**：包内已含构建产物 `lib/index.js` 与 `lib/client.js`，安装时不再构建。

```powershell
dsh plugin --profile web add dsh-write-rule-guard
```

两种方式装完都会自动挂载，重启 DSH web 后启用，无需手工编辑任何文件。

## 卸载

```powershell
dsh plugin --profile web remove dsh-write-rule-guard
```

彻底移除，重启 DSH web 后不再加载。

## 配置

插件通过 cordis 配置注入，默认 `enabled`: true、`mode`: `all`。规则列表 `rules` 由 `cordis.patch.yml` 随安装带入一条匹配全角圆括号的默认规则；代码不兜底默认，`rules` 为空即不拦截。`extraTools` 由 `cordis.patch.yml` 随安装带入 [dsh-remote-file-system](https://github.com/better-er/dsh-remote-file-system) 的 `edit_remote` 与 `write_remote`，给空数组则只拦内置的 `edit` / `write`。

配置文件位于 `~/.dsh/profiles/web/cordis.patch.yml`，在此文件中添加对本插件的 config 覆盖即可。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | true | 是否启用拦截 |
| `mode` | `all` | `all` 任何失败都禁用 `pwsh`；`guard` 只认规则拦下。写入成功后都解除禁用 |
| `sessionModes` | `{}` | 会话级拦截模式，键为会话 id，值为 `all` / `guard` / `inherit`。`inherit` 或未设置时跟随全局 `mode`。由会话视图的「写入规则」页写入 |
| `joiner` | 单个空格 | 多规则命中时拼接各规则文案的分隔符，可填空格或 \n 等，由配置决定形态 |
| `pwshMessage` | 内置默认文案 | 禁 `pwsh` 态下的拦截文案，支持 {reason} 占位符嵌入最近一次失败理由 |
| `rules` | patch 注入的单条匹配全角圆括号的默认规则，为空则不拦截 | 规则列表，每条含 `enabled` / `title` / `pattern` / `message`。`title` 只用于设置页显示，留空则显示正则本身 |
| `extraTools` | patch 注入的 `edit_remote` 与 `write_remote` | 额外拦截的工具，每项含 `name` 与 `contentKey`；空数组则只拦内置的 `edit` / `write`。路径固定按 `file_path` 读取，同名的条目覆盖内置映射 |
| `sessionOverrides` | `{}` | 会话级豁免，键为会话 id，值为该会话关掉的规则 `pattern` 列表。由会话视图的「写入规则」页写入 |
| `exemptErrors` | patch 注入 `old_string and new_string must differ` | 放过的失败，字符串列表。写入工具返回的错误信息包含其中任一字符串时不进入禁 `pwsh` 态，状态保持原样；给空数组则任何失败都禁用。只在 `all` 模式有实际作用，`guard` 模式下执行报错本来就不计 |

设置页与配置文件改同一份配置，以 profile 覆盖层为准。改过之后配置固定，升级不再自动更新；想回到插件默认值，删掉 profile `cordis.patch.yml` 里本插件的 `config`。规则逐条检查、任一命中即拦，缺 `pattern` 的条目被忽略。多条命中用顶层 `joiner` 拼接。

配置示例，等价于 patch 注入的默认规则与工具范围：

> patch 的 `config` 是整块替换而不是逐键合并，所以在 profile 里覆盖本插件的 config 时必须重述 `extraTools`，否则会退回空数组。

```yaml
- id: dsh-write-rule-guard
  config:
    enabled: true
    mode: all
    sessionModes: {}
    joiner: ' '
    pwshMessage: 'あー！坏孩子被抓住啦！用 pwsh 绕过可不行哦！先改对了再来吧！'
    rules:
      - enabled: true
        title: 全角括号
        pattern: '[\uFF08\uFF09]'
        message: 本次写入未遵循用户偏好，已被用户拒绝写入。请修改为不使用括号的描述方式。行：{lines}；文件：{file}
    extraTools:
      - name: edit_remote
        contentKey: new_string
      - name: write_remote
        contentKey: content
      - name: apply_patch_remote
        contentKey: input
        kind: patch
    exemptErrors:
      - 'old_string and new_string must differ'
```

`pattern` 支持任意合法正则，非法正则的条目放行不阻断。`message` 支持 {file}、{count}、{lines}、{pattern} 占位符，{lines} 填充违规行号。输出完全由 `message` 决定。

## 状态机

对每个会话，按被拦截工具的结果维护一个只在当前回合内有效的开关：

| 事件 | 结果 |
| --- | --- |
| 被拦截工具内容命中规则被拦 | 进入禁 `pwsh` 态，记录该次规则理由，两种模式相同 |
| 被拦截工具真实执行返回错误 | `all` 模式进入禁 `pwsh` 态并记录错误信息；`guard` 模式不管，状态保持原样 |
| 失败的错误信息命中 `exemptErrors` | 不算失败，状态保持原样 |
| 被拦截工具真实执行成功 | 解除禁 `pwsh` 态，本回合后续 `pwsh` 放行 |
| 回合开始或结束 | 一律重置为允许 `pwsh` |

守卫只检查写入工具的内容，`pwsh` 命令行本身不参与匹配。一次真实成功写入即视为模型已遵守规则，本回合随后放行 `pwsh`，此时仍可用 `pwsh` 写文件。`extraTools` 的远程工具同样过规则检查，成败由远端宿主判定。

## 构建

源码为 TypeScript：host 半身 `src/index.ts`，client 半身 `src/client/index.ts` 与 `src/client/panel.tsx`，用 tsdown 分别打包到 `lib/index.js` 与 `lib/client.js`。产物本身不带运行时依赖，tsdown 仅作 devDependency。

```powershell
pnpm install
pnpm build    # 生成 lib/index.js 与 lib/client.js
pnpm watch    # 增量重建
```

## 导出

- `compilePattern`(`pattern`)：编译用户正则，非法时返回 null。
- `findMatches`(`content`, `pattern`)：扫描文本，返回匹配位置清单。
- `collectLines`(hits)：提取命中所在的不重复行号，升序排列。
- `fillMessage`(template, ctx)：替换报错文案占位符，ctx 含 file / count / line / `pattern`。
- `buildReason`(`message`, file, hits, `pattern`)：构造单条规则的单行拒绝原因。

## 许可

本项目采用 [MITNC-1.0](./LICENSE)，允许修改、分发和商用。授权范围不包括 Anthropic 及第 2 条列明的其他主体。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
