// Exercise the client contracts used by our plugins without starting a session.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

function mount(pkg) {
  let mod, interaction, tab
  const slots = new Map()
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (value) => [value, () => {}],
    useRef: (current) => ({ current }),
    useEffect() {},
    useCallback: (cb) => cb,
    useMemo: (cb) => cb(),
  }
  const window = {
    __ModuleLoader__: {
      load(m) {
        mod = m
      },
    },
  }
  const document = {
    querySelector: () => null,
    createElement: () => ({ dataset: {}, setAttribute() {}, remove() {} }),
    head: { appendChild() {} },
  }
  const manifest = JSON.parse(
    readFileSync(new URL('../' + pkg + '/package.json', import.meta.url)),
  )
  const file = new URL(
    '../' + pkg + '/' + manifest.exports['./client'],
    import.meta.url,
  )
  runInNewContext(readFileSync(file, 'utf8'), {
    window,
    document,
    navigator: { language: 'zh-CN' },
  })
  assert.equal(mod.id, manifest.name)
  const ctx = {
    inject: (_, fn) => fn(ctx),
    effect: (fn) => fn(),
    slots: {
      inject: (_, fn) => fn(),
      register(opts, component) {
        slots.set(opts.name, { opts, component })
        return () => {}
      },
    },
    sidebarRightTabs: {
      register(def) {
        tab = def
        return () => {}
      },
    },
    locale: {
      register() {
        return () => {}
      },
    },
    uiConversation: {
      interactions: {
        register(def) {
          interaction = def
          return () => {}
        },
      },
    },
    configForms: { get: (key) => ({ key }) },
  }
  const plugin = mod.factory((name) => (name === 'react' ? React : {}))
  plugin.apply(ctx)
  return { slots, interaction, tab }
}

test('Android publishes a component icon in the 0.3 guide', () => {
  const { tab, slots } = mount('dsh-android-mirror-pane')
  assert.equal(tab.guide[0].icon({ size: 26 }).props.width, 26)
  assert.equal(slots.get('sidebar.right.pane.tab').opts.key, tab.id)
})

test('usage replaces the 0.3 usage pill without taking over activity', () => {
  const { opts, component } = mount('dsh-plugin-usage-cost').slots.get(
    'conversation.composer.dock',
  )
  assert.equal(opts.id, 'usage')
  assert.ok(opts.priority < 0)
  const pill = component({
    useProjection: (key) =>
      key === 'tokenUsage' ? { outputTokens: 123 } : undefined,
  })
  assert.match(JSON.stringify(pill), /123 tok/)
  assert.doesNotMatch(JSON.stringify(pill), /NaN/)
})

test('prompt bank receives draft actions and its own settings form', () => {
  const { component } = mount('dsh-prompt-bank').slots.get(
    'conversation.input.left',
  )
  const inputActions = {}
  const view = component({ inputActions })
  assert.equal(view.props.inputActions, inputActions)
  assert.equal(view.props.form.key, 'dsh-prompt-bank')
})

test('quick explain only takes over a selection context menu', () => {
  const { interaction, slots } = mount('quick-explain')
  assert.equal(
    slots.get('conversation.chat.text-interaction').opts.key,
    interaction.id,
  )
  const calls = []
  for (const [trigger, text] of [
    ['selection', 'abc'],
    ['contextmenu', null],
    ['contextmenu', 'abc'],
  ]) {
    interaction.onInteraction({
      trigger,
      readText: () => text,
      open: () => calls.push('open'),
      preventDefault: () => calls.push('prevent'),
    })
  }
  assert.deepEqual(calls, ['prevent', 'open'])
})
