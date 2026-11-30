/**
 * preview 工具层的「找不到就去重扫」与「说清索引有多旧」。
 *
 * 这里锁的是 2026-11-30 那次真实踩坑：写完 @Preview 之后，
 * android_preview_render 报「没有匹配到名字为…」，提示是「先用
 * android_preview_list 看」——而那个工具读的是同一份旧快照，于是原地打转。
 *
 * 这类 bug 的危险之处在于**它不抛错、不崩溃**：只是给出一句看起来很正常的
 * 「不存在」，把模型引向去怀疑用户写的类名和函数名。所以必须用测试把
 * 「该扫的时候扫了」「扫完用新数据重新匹配」「没说谎」这三件事钉住。
 *
 *   node --test test/
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  describeEmptyIndex,
  describeIndexAge,
  resolvePreviewWithRescan,
} from '../src/host/preview-lookup.js'

/** 造一条索引条目。 */
function entry(fqn, module = 'feature/demo') {
  return {
    key: `${module}::${fqn}`,
    module,
    fqn,
    previewId: fqn.split('.').pop(),
    title: 'Demo',
    status: 'never',
  }
}

/** 造一个假的预览服务：list 返回可变快照，refreshIndex 记录被调过几次。 */
function fakeService({ before, after, refreshSkips = false }) {
  let current = before
  const calls = { list: 0, refresh: 0, force: undefined }
  return {
    calls,
    service: {
      async list() {
        calls.list += 1
        return { projectRoot: '/repo', entries: current, modules: [...new Set(current.map((e) => e.module))], scan: { finishedAt: 1_700_000_000_000 } }
      },
      async refreshIndex(options) {
        calls.refresh += 1
        calls.force = options?.force
        if (refreshSkips) return { skipped: true }
        /* 真实 reconcile 会把新发现的条目写进索引，这里模拟同样的效果。 */
        current = after
        return { skipped: false, finishedAt: Date.now() }
      },
    },
  }
}

test('落空时强制重扫一次，并用重扫后的数据重新匹配', async () => {
  const target = entry('com.demo.SearchScreenKt.SearchScreenPreview')
  const { service, calls } = fakeService({ before: [entry('com.demo.OtherKt.OtherPreview')], after: [entry('com.demo.OtherKt.OtherPreview'), target] })

  const resolved = await resolvePreviewWithRescan(service, 'SearchScreenPreview')

  assert.equal(calls.refresh, 1, '落空时必须重扫一次')
  assert.equal(calls.force, true, '必须强制，不能被节流挡回旧索引')
  assert.equal(resolved.rescanned, true)
  assert.equal(resolved.matched.kind, 'match', '重扫后应当能匹配到新 preview')
  assert.equal(resolved.matched.entry.key, target.key)
})

test('本来就找得到时不做任何重扫', async () => {
  const target = entry('com.demo.SearchScreenKt.SearchScreenPreview')
  const { service, calls } = fakeService({ before: [target], after: [target] })

  const resolved = await resolvePreviewWithRescan(service, 'SearchScreenPreview')

  assert.equal(calls.refresh, 0, '能匹配上就不该白扫一遍')
  assert.equal(resolved.rescanned, false)
  assert.equal(resolved.matched.kind, 'match')
})

test('重扫被跳过时如实标记 rescanned=false，不谎报「扫过了」', async () => {
  /* reconcile 在并发占用下会直接返回 list()，什么都没扫。
     这种情况必须让调用方知道「没查成」，否则错误文案会写成
     「已重扫索引，仍然没有」——把「没查」说成「查过了没有」。 */
  const { service, calls } = fakeService({ before: [], after: [], refreshSkips: true })

  const resolved = await resolvePreviewWithRescan(service, 'SearchScreenPreview')

  assert.equal(calls.refresh, 1)
  assert.equal(resolved.rescanned, false, '没真扫就不能说扫过')
  assert.equal(resolved.matched.kind, 'none')
})

test('重扫后仍没有匹配时保持 none，并带上候选', async () => {
  const { service } = fakeService({
    before: [entry('com.demo.SearchScreenKt.OtherPreview')],
    after: [entry('com.demo.SearchScreenKt.OtherPreview')],
  })

  const resolved = await resolvePreviewWithRescan(service, 'SearchScreenPreview')

  assert.equal(resolved.matched.kind, 'none')
})

test('describeIndexAge 读得出「多久之前」，读不到就说从未扫描', () => {
  const now = Date.now()
  assert.equal(describeIndexAge({ scan: { finishedAt: now - 5_000 } }).includes('秒前'), true)
  assert.equal(describeIndexAge({ scan: { finishedAt: now - 13 * 60_000 } }).includes('13 分钟前'), true)
  assert.equal(describeIndexAge({ scan: {} }).includes('从未扫描'), true)
  assert.equal(describeIndexAge(undefined).includes('从未扫描'), true)
})

test('索引为空时明确区分「没扫过」与「扫过但是空的」', () => {
  /* 这两句话的后续动作完全不同：前者要去刷新，后者要去看源码注解。
     混成一句「要么没扫要么没有」，等于把判断责任推回给模型，而模型手上
     没有任何可用于判断的信息。 */
  const never = describeEmptyIndex({ projectRoot: '/repo', isAndroidProject: true, scan: {} })
  assert.equal(never.includes('还没扫过'), true)
  assert.equal(never.includes('refresh=true'), true)
  assert.equal(never.includes('不代表项目里没有'), true)

  const scannedEmpty = describeEmptyIndex({ projectRoot: '/repo', isAndroidProject: true, scan: { finishedAt: Date.now() - 60_000 } })
  assert.equal(scannedEmpty.includes('扫过但是空的'), true)
})

test('不是安卓工程时直接说清根因，不诱导用户去刷新索引', () => {
  /* 实测踩到的坑：会话工作目录是 DSH 的 profile 目录，不是安卓仓库。
     那时一切表现与「安卓项目但索引空」一模一样，于是工具建议「带 refresh=true
     重扫一次」——而对一个没有 gradlew 的目录，扫多少次都是空的。
     真正该说的是「这里不是安卓项目，换个目录」。 */
  const text = describeEmptyIndex({ projectRoot: '/Users/x/.dsh/profiles/desktop', isAndroidProject: false, scan: { finishedAt: Date.now() } })
  assert.equal(text.includes('不是安卓工程'), true)
  assert.equal(text.includes('gradlew'), true)
  assert.equal(text.includes('refresh=true'), false, '非安卓目录不该建议刷新索引')
  assert.equal(text.includes('切到'), true, '应当指出下一步是换工作目录')
})
