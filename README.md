# DSH 插件合集

我自己写的 DeepSeek Harness 插件。每个子目录是一个独立的 npm 包，通过 DSH profile 的
`file:` / `link:` 依赖挂载。

## 插件

| 目录 | 包名 | 说明 |
|---|---|---|
| `dsh-plugin-usage-cost/` | `dsh-plugin-usage-cost` | 输入框 dock 上实时显示 token 用量与估算花费 |
| `dsh-android-mirror-pane/` | `dsh-android-mirror-pane` | 右侧栏 Android 面板：真机投屏操控 + Compose `@Preview` 预览 |
| `dsh-prompt-bank/` | `dsh-prompt-bank` | 输入框左侧提示词库，点一下插入草稿 |
| [dsh-pixel-restore/](dsh-pixel-restore/) | `dsh-pixel-restore` | 像素画网格检测、对比、透明 PNG 和批量 ZIP 导出（无运行依赖） |
| `quick-explain/` | `@local/quick-explain` | 选中文本右键就地解释 |

## dsh-android-mirror-pane

右栏三个 tab。

**画面** —— 真机实时投屏，支持点击、拖拽、截图。

**日志** —— adb logcat，可按级别与关键词过滤。

**预览** —— 扫描项目里的 Compose `@Preview` 并渲染成图。

这一栏的设计取舍值得记一笔，因为它不是"把 @Preview 全渲染一遍"：

- **不预渲染**。一个模块几十个 preview，全渲染要几分钟。总览页只读索引、按需渲染，
  卡片上的圆点标出三种状态：绿=图是最新、黄=源码已变、灰=从未渲染。
- **懒渲染**。点进详情才真正跑 Gradle。此时显示渲染图 + 语义树，悬停树上任一行，
  图上会框出对应的 `bounds`。
- **两条渲染路径**。Studio 开着就走 `android studio render-compose-preview`（约 3 秒，
  语义树里是 `TextView`/`Button` 这种可读名字）；否则走 headless（约 5 秒，语义树是
  Compose 内部结构）。声明了 `productFlavors` 的模块**只能用 Studio**——CLI 的 headless
  路径会硬编码找 `debug` 变体，而实际可能叫 `StandardDebug`。
- **改了什么看得见**。「对比上一版」会比对两次渲染的语义树，报出哪些文字变了、
  哪些位移了，比盯图可靠——3 个像素的挪动人眼很难发现。

配置不写也能用，全部有默认值；要改见 `dsh-android-mirror-pane/cordis.patch.yml` 顶部的注释。

模型也能用它：`android_preview_list` 列出有哪些 preview，`android_preview_render`
渲染指定的那个并把图交回给模型。


## 换电脑后怎么恢复

### 1. 克隆本仓库

```bash
git clone <本仓库地址> ~/Repository/DeepseekPlugin
```

### 2. 确认宿主版本

已验证 macOS 桌面版 0.3.0-rc.1。Android 插件通过 peerDependencies 声明工具接口版本，运行时由桌面宿主提供。若 profile 的 pnpm-workspace.yaml 固定了 dsh-tools 版本，请与宿主保持一致。避免在插件目录单独安装旧版工具运行时。

### 3. 挂到 DSH profile

将下列项目合并到 `~/.dsh/profiles/desktop/package.json`，保留原有内置组件及其他插件。

```json
{
  "dependencies": {
    "dsh-plugin-usage-cost": "file:/Users/<你>/Repository/DeepseekPlugin/dsh-plugin-usage-cost",
    "dsh-android-mirror-pane": "file:/Users/<你>/Repository/DeepseekPlugin/dsh-android-mirror-pane",
    "dsh-prompt-bank": "file:/Users/<你>/Repository/DeepseekPlugin/dsh-prompt-bank",
    "dsh-pixel-restore": "link:/Users/<你>/Repository/DeepseekPlugin/dsh-pixel-restore",
    "@local/quick-explain": "link:/Users/<你>/Repository/DeepseekPlugin/quick-explain"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "@deepseek-ai/dsh-desktop-host",
        "dsh-plugin-usage-cost",
        "dsh-android-mirror-pane",
        "dsh-prompt-bank",
        "dsh-pixel-restore",
        "@local/quick-explain"
      ]
    }
  }
}
```

`bundles` 列表决定哪些插件真正被加载，缺了不会生效。

### 4. 同步依赖并重启 DSH

在 desktop profile 目录运行 pnpm install。file: 依赖的安装副本可能因编辑器替换文件而与源码不同，重启前可从本仓库根目录运行以下检查。

## 桌面兼容性检查

```bash
node --test test/desktop-plugins.test.mjs
(cd dsh-android-mirror-pane && npm run check)
(cd dsh-pixel-restore && npm test)
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" \
  --expose-internals tools/check-desktop.mjs
```

最后一项通过应用内置的 profile 加载器检查被跳过的包、核对本仓库的入口文件并测试宿主模块导入。该检查不会启动会话或访问设备。桌面版今后若调整了内置目录或加载接口，需要同步更新检查脚本。

## 注意

- `node_modules/` 不纳入版本控制（见 `.gitignore`）。
- `dsh-android-mirror-pane/vendor/scrcpy-server` 是二进制文件，有意保留在仓库里。
