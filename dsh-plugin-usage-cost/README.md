# dsh-plugin-usage-cost

一个本地 DSH bundle：在输入框下方的 dock 上实时显示**当前会话的 token 用量与估算花费（人民币）**，点开看分项（未命中 / 缓存命中 / 缓存写入 / 输出）、堆叠占比条、缓存命中率和轮次/速度。

## 长什么样

- 收起：`● ≈¥0.254 · 10.3M tok`。圆点绿色是空闲价，橙色是高峰价。
- 展开：总价、高峰/空闲标记、当前模型、四段堆叠条、逐项 token 与费用、`4 轮 · 93 步 · 235 tok/s · 模型 2m00s · 工具 30s`。
- 点面板外面任意空白处、按 Esc、或点右上角 × 都能关闭。面板用 portal 挂在 body 上，不会被 composer 裁切。

## 数据来源

三个会话投影，随回合结算自动刷新，没有 RPC：

| 投影 | 用途 |
|---|---|
| `tokenUsage` | 四个计费桶的累计 token |
| `modelSelection` | 会话最近一次请求实际用的模型（`next ?? lastUsed`），价格自动跟随 |
| `sessionStats` | 轮数、步数、解码速度、模型/工具耗时，填面板里的那行 meta |

模型是自动读的，面板里不再有下拉框——只有会话真正用过的那个模型参与计价。

## 价格口径

DeepSeek 官网人民币价目（元 / 百万 tokens），空闲 / 高峰两档：

| 模型 | 缓存命中 | 缓存未命中 | 输出 |
|---|---|---|---|
| deepseek-flash | 0.02 / 0.04 | 1 / 2 | 4 / 8 |
| deepseek-v4-pro | 0.15 / 0.30 | 4.5 / 9.0 | 13.5 / 27.0 |

高峰 = **北京时间**周一至周五 09:00–12:00、14:00–18:00；其余时间（含周末）空闲。中国法定节假日未建模。

**这不是账单**，只是按当前时段单价对累计 token 的估算。模型识别不到时退回 `deepseek-flash` 并在面板底部注明。

改价：改 `lib/client.js` 顶部的 `PRICES`，刷新页面即生效。

## 和内置统计的关系

DSH 0.3 的输入栏将活动统计和用量分开。插件使用 usage 插槽显示费用和 token，保留内置 activity 的轮次与速度。

## 安装与卸载

按仓库 README 在桌面 profile 中加入本包。卸载时仅从 dependencies 和 dsh.profile.bundles 移除本包，保留其他插件的设置。同步依赖后重启桌面应用。

## 结构

```
package.json        dsh.bundle.patch + dsh.client.platform=web
cordis.patch.yml    插入一行 id: usage-cost
lib/index.js        host 半侧：空 apply（只为让行存在）
lib/client.js       浏览器半侧：__ModuleLoader__ + React，挂在 conversation.composer.dock
```

没有构建步骤：客户端 bundle 是手写的 CJS factory，`react` / `react-dom` 由宿主平台的模块表提供。

## 已知限制

- 费用按**当前时段**单价乘累计 token；跨高峰/空闲边界的会话会有偏差。
- 高峰判定不含中国法定节假日。
- 一个会话中途换过模型时，整段历史都按当前模型计价（投影只给最近一次）。
