/**
 * preview 的「按名字找」与「把索引状态说清楚」。
 *
 * 从 `tools.js` 里抽出来单独放，有两个理由：
 *
 * 1. **能测**。`tools.js` 顶部依赖 `@deepseek-ai/dsh-tools`（插件运行时才注入），
 *    在仓库里直接 import 会解析失败，于是这一层逻辑以前没有任何测试。而它恰好
 *    是最容易悄悄错的地方：该重扫没重扫、重扫了却不说、扫完拿旧数组去匹配——
 *    这三种错法都不抛异常，只给出一句看起来很正常的结果。
 * 2. **边界更清**。这里全是纯函数加一个服务接口，不认识工具注册、图片和附件，
 *    改定位逻辑时不必在几百行工具定义里翻。
 *
 * @module dsh-android-mirror-pane/preview-lookup
 */

/** 「你可能想找」最多给几条。再多就成了噪音。 */
export const PREVIEW_CANDIDATE_LIMIT = 8

/**
 * 把用户写的模块名对到索引里唯一的模块。
 *
 * @param {string[]} modules - 索引给出的模块列表。
 * @param {string} wanted
 * @returns {{ module?: string, candidates: string[] }}
 */
export function resolveModuleFilter(modules, wanted) {
  const normalized = wanted.trim().replace(/^\.?\//, '').replace(/\/+$/, '')
  if (normalized.length === 0) return { candidates: [] }
  if (modules.includes(normalized)) return { module: normalized, candidates: [] }
  const prefixed = modules.filter((module) => module.startsWith(`${normalized}/`) || normalized.startsWith(`${module}/`))
  if (prefixed.length === 1) return { module: prefixed[0], candidates: [] }
  if (prefixed.length > 1) return { candidates: prefixed }
  const loose = modules.filter((module) => module.includes(normalized))
  if (loose.length === 1) return { module: loose[0], candidates: [] }
  if (loose.length > 1) return { candidates: loose }
  return { candidates: [] }
}

/**
 * 从 `list()` 结果里取出可用的条目。
 *
 * 索引是磁盘上的 JSON，损坏或被旧版本写坏时可能混进 null 之类的东西：
 * 先过滤成「真条目」，否则后面读 `entry.module` 会直接把工具搞崩。
 *
 * @param {object | undefined} listing
 * @returns {object[]}
 */
export function previewEntriesOf(listing) {
  return (Array.isArray(listing?.entries) ? listing.entries : [])
    .filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.key === 'string')
}

/**
 * 把一条 preview 压成一行，供错误信息与列表展示。
 * @param {object} entry
 * @returns {string}
 */
export function previewLine(entry) {
  return `${entry.key}（${entry.title}）`
}

/**
 * 按从严到宽的顺序把一个名字对到唯一的 preview。
 *
 * 档位依次是：key → fqn → previewId（函数名）→ title → 后缀 → 包含。
 * 每一档内部只看「命中几个」：恰好一个才算成功，多个就把候选原样交回去，
 * 由调用方拼一条能让模型重试的错误——猜一个渲染出来错的屏比报错糟得多。
 *
 * @param {object[]} entries - `PreviewService.list()` 返回的条目。
 * @param {string} name - 用户传入的名字。
 * @returns {{ kind: 'match', entry: object } | { kind: 'ambiguous', candidates: object[] } | { kind: 'none', candidates: object[] }}
 */
export function matchPreviewEntry(entries, name) {
  const wanted = name.trim()
  if (wanted.length === 0) return { kind: 'none', candidates: [] }
  const needle = wanted.toLowerCase()
  /* 索引里这四项理应都在，但历史上换过版本，缺字段不该让整个工具抛错。 */
  const field = (entry, key) => (typeof entry?.[key] === 'string' ? entry[key] : '')
  const lower = (entry, key) => field(entry, key).toLowerCase()
  const tiers = [
    (entry) => field(entry, 'key') === wanted,
    (entry) => field(entry, 'fqn') === wanted,
    (entry) => lower(entry, 'key') === needle || lower(entry, 'fqn') === needle,
    (entry) => field(entry, 'previewId') === wanted,
    (entry) => lower(entry, 'previewId') === needle,
    (entry) => lower(entry, 'title') === needle,
    (entry) => field(entry, 'fqn').endsWith(`.${wanted}`) || field(entry, 'key').endsWith(`::${wanted}`),
    (entry) => lower(entry, 'fqn').endsWith(`.${needle}`) || lower(entry, 'key').endsWith(`::${needle}`),
    (entry) => ['key', 'fqn', 'previewId', 'title'].some((key) => field(entry, key).includes(wanted)),
    (entry) => ['key', 'fqn', 'previewId', 'title'].some((key) => lower(entry, key).includes(needle)),
  ]
  for (const tier of tiers) {
    const hits = entries.filter(tier)
    if (hits.length === 1) return { kind: 'match', entry: hits[0] }
    if (hits.length > 1) return { kind: 'ambiguous', candidates: hits }
  }
  /* 完全没命中：按词重叠给几条「你可能想找的」，别让模型对着空结果猜。 */
  const words = needle.split(/[^a-z0-9]+/).filter((word) => word.length > 1)
  const scored = entries
    .map((entry) => {
      const haystack = `${field(entry, 'key')} ${field(entry, 'title')} ${field(entry, 'previewId')}`.toLowerCase()
      return { entry, score: words.filter((word) => haystack.includes(word)).length }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
  return { kind: 'none', candidates: scored.slice(0, PREVIEW_CANDIDATE_LIMIT).map((item) => item.entry) }
}

/**
 * 按名字找 preview，落空时重扫索引再试一次。
 *
 * 这是「写完 @Preview 让 agent 看一眼」这个最常见用例的救命绳：索引是扫描
 * 快照，刚写的 preview 不在里面，而 `list()` 只做指纹刷新、不负责发现新条目。
 * 以前渲染工具落空就报错，提示还是「先用 android_preview_list 看」——那读的是
 * 同一份旧快照，于是原地打转。
 *
 * 重扫**强制**，不走节流：模型已经指名道姓要某个 preview，这是「索引可能漏了
 * 它」的强信号，正是该扫的时候。被节流拦下就会对着旧索引报「重扫后仍然没有」，
 * 把「没查」说成「查过了没有」，比不重扫更有害。
 *
 * @param {{ list: Function, refreshIndex: Function }} svc
 * @param {string} wanted
 * @returns {Promise<{ matched: object, listing: object | undefined, entries: object[], rescanned: boolean }>}
 */
export async function resolvePreviewWithRescan(svc, wanted) {
  let listing = await svc.list()
  let entries = previewEntriesOf(listing)
  let matched = matchPreviewEntry(entries, wanted)
  if (matched.kind !== 'none') return { matched, listing, entries, rescanned: false }

  const outcome = await svc.refreshIndex({ force: true })
  /* skipped 说明 reconcile 被并发占用直接返回了，什么都没扫：
     这种情况下不能重匹配（数组还是旧的），也不能对调用方说「重扫过了」。 */
  if (outcome?.skipped === true) return { matched, listing, entries, rescanned: false }

  listing = await svc.list()
  entries = previewEntriesOf(listing)
  matched = matchPreviewEntry(entries, wanted)
  return { matched, listing, entries, rescanned: true }
}

/**
 * 把「索引现在有多新」说成一句人能判断的话。
 *
 * 这是排错时最需要的一条线索：模型看到「找不到 preview」时，唯一能自救的
 * 信息是「这份清单是什么时候扫的」——如果索引是刚扫的，那就是真的没有；
 * 如果是旧的，那要做的第一件事是刷新。缺了这句，模型只能去怀疑自己抄错了名字。
 *
 * @param {object | undefined} listing - `PreviewService.list()` 的结果。
 * @returns {string}
 */
export function describeIndexAge(listing) {
  const finishedAt = Number(listing?.scan?.finishedAt)
  if (!Number.isFinite(finishedAt) || finishedAt <= 0) {
    return '索引从未扫描过（新项目、刚清过缓存，或插件刚装配）'
  }
  const seconds = Math.max(0, Math.round((Date.now() - finishedAt) / 1000))
  const age = seconds < 90
    ? `${seconds} 秒前`
    : `${Math.round(seconds / 60)} 分钟前`
  return `索引上次扫描是 ${age}`
}

/**
 * 索引一条都没有时，解释「为什么一条都没有」以及下一步该怎么办。
 *
 * 关键在于**不要把「没有」说成「不存在」**：这两个结论后续动作完全不同。
 * 以前这里只说「要么项目里确实没有 @Preview，要么索引还没扫描过」，把判断
 * 责任推回给模型，而模型手上没有任何可用于判断的信息——于是它只能靠猜，
 * 或者去质疑用户给的类名/函数名。
 *
 * @param {object | undefined} listing
 * @returns {string}
 */
export function describeEmptyIndex(listing) {
  const root = String(listing?.projectRoot ?? '当前目录')
  /* 最先判断的应该是「这里根本不是安卓项目」：落在一个普通目录时，一切表现
     与「安卓项目但索引空」完全一样，而「再扫一次」对它毫无意义。 */
  if (listing?.isAndroidProject === false) {
    return `当前目录（${root}）看起来不是安卓工程：没有 gradlew，也没有 settings.gradle(.kts)。`
      + '预览索引只会去安卓工程里找 @Preview，所以这里没有记录是正常的——不是索引坏了，也不是刷新没生效。'
      + '请把这个会话的工作目录切到含 gradlew 的安卓项目里再试。'
  }
  const scanned = Number(listing?.scan?.finishedAt) > 0
  /* 句尾不再套一层「（索引从未扫描过…）」：那样会读成
     「…记录（索引从未扫描过（新项目…））」，两层括号。 */
  const lines = [scanned
    ? `${root} 里没有任何 @Preview 记录（${describeIndexAge(listing)}）。`
    : `${root} 里没有任何 @Preview 记录，索引也还没扫过。`]
  if (!scanned) {
    lines.push('所以这不代表项目里没有 @Preview。先带 refresh=true 调一次本工具，把索引建起来。')
  } else {
    lines.push('索引扫过但是空的：可能这个仓库确实没有 @Preview，也可能自动发现没认出模块。带 refresh=true 重扫一次可以排除后者。')
  }
  const error = typeof listing?.scan?.error === 'string' && listing.scan.error.length > 0 ? listing.scan.error : undefined
  if (error !== undefined) lines.push(`上次扫描报错：${error.slice(0, 200)}`)
  return lines.join('')
}

/**
 * 说明「当前已知哪些模块」，并且在索引可能陈旧时提醒这一点。
 *
 * @param {string[]} modules - 索引给出的模块列表。
 * @param {object | undefined} listing
 * @returns {string}
 */
export function describeKnownModules(modules, listing) {
  const age = describeIndexAge(listing)
  if (modules.length === 0) {
    return `${age}，且清单里没有任何模块——这不等于项目没有模块。带 refresh=true 调一次本工具重新发现。`
  }
  return `${age}。当前清单里的模块是：${modules.join('、')}。如果这次要看的模块不在这里，多半是索引还没收录它，带 refresh=true 重扫一次再试。`
}
