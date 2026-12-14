import test from 'node:test'
import assert from 'node:assert/strict'

let plugin
globalThis.window = {
  __ModuleLoader__: {
    load(m) {
      plugin = m.factory(() => ({}))
    },
  },
}
await import('./client.js')
delete globalThis.window
const { detect, sample, removeBackground, quantize, zip } = plugin._internals

function pattern(width, height, fn) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set(fn(x, y), 4 * (y * width + x))
  return { width, height, data }
}
const tile = (x, y) => [
  (x % 2) * 180,
  (y % 2) * 160,
  (13 * x + 7 * y) % 256,
  255,
]

test('non-integer scale, rectangular grid, exact samples', () => {
  const img = pattern(1024, 360, (x, y) =>
    tile(Math.floor((x + 0.5) / 12.8), Math.floor((y + 0.5) / 9)),
  )
  const axes = detect(img)
  assert.deepEqual(
    axes.map((a) => a.count),
    [80, 40],
  )
  assert.deepEqual(sample(img, axes), pattern(80, 40, tile))
})
test('shifted grid recovers phase', () => {
  const img = pattern(200, 100, (x, y) =>
    tile(2 + Math.floor((x - 2) / 10), Math.floor((y + 1) / 5)),
  )
  const axes = detect(img)
  assert.deepEqual(
    axes.map((a) => Math.round(a.offset)),
    [2, -1],
  )
  assert.deepEqual(
    axes.map((a) => a.count),
    [20, 20],
  )
})
test('no edges keeps native grid with warning', () => {
  const img = pattern(20, 15, () => [37, 37, 37, 255])
  assert.deepEqual(
    detect(img).map((a) => a.confidence),
    [0, 0],
  )
  removeBackground(img, 'auto', 15)
  assert.equal(img.data[3], 255)
})
test('enclosed white gap removable or protected', () => {
  for (const mode of ['auto', 'edge', 'keep', 'white']) {
    const img = pattern(5, 5, (x, y) =>
      x * y === 0 || x === 4 || y === 4 || (x === 2 && y === 2)
        ? [254, 254, 254, 255]
        : [1, 2, 3, 255],
    )
    removeBackground(img, mode, 10)
    assert.equal(
      img.data[12 * 4 + 3],
      ['auto', 'white'].includes(mode) ? 0 : 255,
    )
    assert.equal(img.data[3], mode === 'keep' ? 255 : 0)
  }
})
test('alpha and palette size', () => {
  const img = pattern(32, 32, (x, y) => [x * 7, y * 7, x + y, x ? 255 : 0])
  const axes = [
    { count: 32, offset: 0 },
    { count: 32, offset: 0 },
  ]
  const out = sample(img, axes)
  assert.equal(quantize(out, 24).length, 24)
  assert.equal(out.data[3], 0)
  assert.equal(out.data[7], 255)
})
test('zip includes UTF-8 filename and end record', async () => {
  const bytes = await zip([['猫.png', Uint8Array.of(1, 2, 3)]]).arrayBuffer()
  assert.match(new TextDecoder().decode(bytes), /猫.png/)
  assert.equal(
    new DataView(bytes).getUint32(bytes.byteLength - 22, true),
    0x06054b50,
  )
})

test('resolve competing harmonics on a wide canvas without forcing equal counts', () => {
  // 48 × 24 coarse grid. Independent fits pick 96 columns but 24 rows.
  // Genuine half-cell edges on both axes justify the finer grid.
  for (const both of [false, true]) {
    const img = pattern(1024, 512, (x, y) => {
      const u = Math.floor(((x + 0.5) * 96) / 1024)
      const v = Math.floor(((y + 0.5) * 96) / 1024)
      return [
        ((u >> 1) % 2) * 160 + (u % 2 && v < 2 ? 65 : 0),
        ((v >> 1) % 2) * 160 + (both && v % 2 && u < 6 ? 27 : 0),
        0,
        255,
      ]
    })
    const axes = detect(img)
    assert.deepEqual(
      axes.map((a) => a.count),
      both ? [96, 48] : [48, 24],
    )
    assert.equal(axes[0].step, axes[1].step)
  }
})

test('a featureless axis inherits pitch with low confidence', () => {
  const img = pattern(240, 160, (x) => tile(Math.floor(x / 8), 0))
  const [x, y] = detect(img)
  assert.deepEqual([x.count, y.count], [30, 20])
  assert.equal(y.confidence, 0)
})

test('unstructured large images preserve aspect ratio at the grid limit', () => {
  const axes = detect(pattern(1200, 600, () => [0, 0, 0, 255]))
  assert.deepEqual(
    axes.map((a) => a.count),
    [512, 256],
  )
})

test('registers only the right sidebar guide and matching pane slots', () => {
  let tab
  const slots = []
  const scope = {
    effect: (f) => f(),
    sidebarRightTabs: {
      register: (entry) => {
        tab = entry
      },
    },
    slots: {
      inject: (_, f) => f(),
      register: ({ name, key }) => slots.push([name, key]),
    },
  }
  plugin.apply({
    inject: (services, init) => {
      assert.deepEqual(services, ['sidebarRightTabs'])
      init(scope)
    },
  })
  assert.equal(tab.guide[0].title(), '像素还原')
  assert.deepEqual(slots, [
    ['sidebar.right.pane.tab', tab.id],
    ['sidebar.right.pane.tab.title', tab.id],
  ])
})

test('file drags stay in the pane from entry through drop or cancellation', () => {
  const dialog = new EventTarget()
  const received = []
  const stage = {
    classList: {
      toggle: (_, value) => {
        stage.active = value
      },
    },
  }
  plugin._internals.bindFileDrop(dialog, stage, (files) =>
    received.push(...files),
  )
  function send(type, types = ['Files']) {
    const e = new Event(type, { cancelable: true, bubbles: true })
    e.dataTransfer = { types, files: ['sprite.png'] }
    let stopped = false
    e.stopPropagation = () => {
      stopped = true
    }
    dialog.dispatchEvent(e)
    assert.equal(stopped, types.includes('Files'))
    assert.equal(e.defaultPrevented, stopped)
  }
  send('dragenter')
  send('dragover')
  assert.equal(stage.active, true)
  send('dragleave')
  assert.equal(stage.active, false)
  send('dragenter')
  send('dragover')
  send('drop')
  assert.equal(stage.active, false)
  send('dragenter', ['text/plain'])
  send('drop', ['text/plain'])
  assert.deepEqual(received, ['sprite.png'])
})

test('palette edits preserve transparent pixels and support merged colors and undo', () => {
  const { recolor } = plugin._internals
  const data = Uint8ClampedArray.of(
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    255,
    255,
    0,
    0,
    255,
    255,
    0,
    1,
    255,
  )
  const edits = [
    [0, 0xff0000],
    [0xff0000, 0x0acafe],
  ]
  const merged = data.slice()
  recolor(merged, edits)
  assert.deepEqual(
    [...merged],
    [0, 0, 0, 0, 10, 202, 254, 255, 10, 202, 254, 255, 255, 0, 1, 255],
  )
  edits.pop()
  recolor(data, edits)
  assert.deepEqual([...data.slice(4, 8)], [255, 0, 0, 255])
})
test('color picker keeps RGB values when opening existing swatches', () => {
  const { fromHSV, toHSV } = plugin._internals
  for (const color of [
    0, 0xffffff, 0x808080, 0xcb876c, 0x00ffee, 0xff00ff, 0x0000ff,
  ])
    assert.equal(fromHSV(...toHSV(color)), color)
})
