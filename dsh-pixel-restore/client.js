window.__ModuleLoader__.load({
  id: 'dsh-pixel-restore',
  factory(require) {
    const React = require('react')
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
    // Fit a periodic lattice to projected edge energy. The complex phase
    // recovers the origin independently of the image margins.
    function fit(edges, pitch) {
      const n = edges.length,
        points = []
      let total = 0,
        best = 0,
        count = 1,
        phase = 0
      for (let i = 1; i < n; i++) {
        if (!edges[i]) continue
        points.push([i, edges[i]])
        total += edges[i]
      }
      const tau = Math.PI * 2
      function score(f) {
        let x = 0,
          y = 0
        const k = (tau * f) / n
        for (const [pos, weight] of points) {
          x += weight * Math.cos(k * pos)
          y += weight * Math.sin(k * pos)
        }
        const power = Math.hypot(x, y) / total
        // Prefer the fundamental and whole-cell frames for near ties.
        const rank = power - (0.08 * f) / n + (Number.isInteger(f) ? 0.012 : 0)
        if (rank > best) {
          best = rank
          count = f
          phase = Math.atan2(y, x) / k
        }
      }
      if (pitch) {
        // Test the other axis's pitch, but estimate this axis's own phase.
        if (n / pitch > 512 || n / pitch < 1 || points.length < 3) return null
        score(n / pitch)
      } else if (points.length >= 3) {
        const limit = Math.min(512, n / 2)
        for (let f = 2; f <= limit; f += 0.25) score(f)
        const peak = count
        for (let i = -6; i <= 6; i++) {
          const f = peak + i * 0.025
          if (f >= 2 && f <= limit) score(f)
        }
      }
      if (best < 0.38)
        return { count: Math.min(n, 512), offset: 0, confidence: 0 }
      const step = n / count
      if (Math.abs(phase) < 0.55) phase = 0
      // Include a partial cell when its center is still in the frame.
      const cells = clamp(Math.round((n - phase) / step), 1, 512)
      return {
        count: cells,
        offset: phase,
        step,
        confidence: Math.min(0.99, best),
      }
    }

    // Harmonics also align with every coarse edge. Only choose the finer
    // grid if there are real edges between the coarse lines on both axes.
    function hasSubdivisions(edges, coarse, fine) {
      let total = 0,
        intermediate = 0
      const distance = (pos, axis) => {
        const t = (pos - axis.offset) / axis.step
        return Math.abs(t - Math.round(t))
      }
      for (let i = 1; i < edges.length; i++) {
        if (!edges[i]) continue
        total += edges[i]
        if (distance(i, fine) < 0.12 && distance(i, coarse) > 0.18)
          intermediate += edges[i]
      }
      return intermediate > total * 0.005
    }

    function reconcile(projections) {
      const axes = projections.map((edges) => fit(edges))
      if (axes.some((a) => !a.step)) {
        // A featureless direction must not fall back to one cell per
        // source pixel while the other direction is downsampled.
        const known = axes.find((a) => a.confidence >= 0.65)
        const pitch = Math.max(
          known?.step || 1,
          ...projections.map((p) => p.length / 512),
        )
        return projections.map((p, i) => {
          if (axes[i].step === pitch) return axes[i]
          const count = Math.max(1, Math.round(p.length / pitch))
          return { count, offset: 0, step: p.length / count, confidence: 0 }
        })
      }

      const i = axes[0].step < axes[1].step ? 0 : 1
      const j = 1 - i
      const fine = axes[i],
        coarse = axes[j]
      const ratio = coarse.step / fine.step
      const multiple = Math.round(ratio)
      if (multiple < 2 || multiple > 4 || Math.abs(ratio - multiple) > 0.04)
        return axes

      const coarser = fit(projections[i], coarse.step)
      // Preserve genuinely rectangular grids: a strong independent fine
      // frequency will not fit the coarse lattice almost equally well.
      if (
        !coarser ||
        coarser.confidence < Math.max(0.65, fine.confidence - 0.06)
      )
        return axes
      const finer = fit(projections[j], fine.step)
      if (
        finer &&
        finer.confidence >= Math.max(0.65, coarse.confidence - 0.06) &&
        hasSubdivisions(projections[i], coarser, fine) &&
        hasSubdivisions(projections[j], coarse, finer)
      ) {
        axes[j] = finer
      } else {
        axes[i] = coarser
      }
      return axes
    }

    function detect({ data: d, width: w, height: h }) {
      const x = new Float64Array(w),
        y = new Float64Array(h)
      function edge(a, b) {
        const alpha = Math.min(d[a + 3], d[b + 3]) / 255
        const delta = Math.max(
          Math.abs(d[a + 3] - d[b + 3]),
          alpha *
            Math.max(
              Math.abs(d[a] - d[b]),
              Math.abs(d[a + 1] - d[b + 1]),
              Math.abs(d[a + 2] - d[b + 2]),
            ),
        )
        return Math.max(0, delta - 14)
      }
      for (let j = 0, i = 0; j < h; j++)
        for (let k = 0; k < w; k++, i += 4) {
          if (k) x[k] += edge(i, i - 4)
          if (j) y[j] += edge(i, i - w * 4)
        }
      return reconcile([x, y])
    }

    function sample({ data, width, height }, axes) {
      const [ax, ay] = axes,
        w = ax.count,
        h = ay.count
      const pixels = new Uint8ClampedArray(w * h * 4)
      function spans(a, n) {
        const pitch = a.step || n / a.count
        return Array.from({ length: a.count }, (_, i) => {
          const l = clamp(Math.round(i * pitch + a.offset), 0, n - 1)
          const r = clamp(Math.round((i + 1) * pitch + a.offset), l + 1, n)
          const pad = Math.floor((r - l) / 4)
          const length = r - l - 2 * pad
          return Array.from(
            { length: Math.min(9, length) },
            (_, k) =>
              l + pad + Math.floor(((k + 0.5) * length) / Math.min(9, length)),
          )
        })
      }
      const xs = spans(ax, width),
        ys = spans(ay, height)
      const channels = [[], [], []]
      let out = 0
      for (const rows of ys)
        for (const cols of xs) {
          let n = 0
          for (const y of rows)
            for (const x of cols) {
              const i = (y * width + x) * 4
              if (data[i + 3] < 128) continue
              for (let c = 0; c < 3; c++) channels[c][n] = data[i + c]
              n++
            }
          if (n * 2 >= rows.length * cols.length) {
            for (let c = 0; c < 3; c++) {
              const values = channels[c]
              values.length = n
              values.sort((a, b) => a - b)
              pixels[out + c] = (values[(n - 1) >> 1] + values[n >> 1]) / 2
            }
            pixels[out + 3] = 255
          }
          out += 4
        }
      return { data: pixels, width: w, height: h }
    }

    function removeBackground(
      { data: d, width: w, height: h },
      mode,
      tolerance,
    ) {
      if (mode === 'keep') return
      let bg = [255, 255, 255]
      const close = (i) =>
        Math.max(...bg.map((v, k) => Math.abs(v - d[i + k]))) <= tolerance
      if (mode !== 'white') {
        const border = []
        for (let i = 0; i < w * h; i++)
          if (i < w || i >= w * (h - 1) || i % w === 0 || i % w === w - 1)
            border.push(i * 4)
        if (border.some((i) => !d[i + 3])) return
        bg = bg.map(
          (_, k) =>
            border.map((i) => d[i + k]).sort((a, b) => a - b)[
              border.length >> 1
            ],
        )
        if (border.filter(close).length < 0.94 * border.length) return
      }
      const key = new Uint8Array(w * h)
      let matches = 0
      for (let i = 0; i < key.length; i++)
        if (d[4 * i + 3] && close(i * 4)) {
          key[i] = 1
          matches++
        }
      if (mode === 'auto' && matches === key.length) return
      if (mode !== 'edge') {
        for (let i = 0; i < key.length; i++) if (key[i]) d[i * 4 + 3] = 0
        return
      }
      // Flood-fill only matching border regions to protect interior highlights.
      const queue = []
      function visit(i) {
        if (key[i]) {
          key[i] = 0
          d[i * 4 + 3] = 0
          queue.push(i)
        }
      }
      for (let i = 0; i < w * h; i++)
        if (i < w || i >= w * (h - 1) || i % w === 0 || i % w === w - 1)
          visit(i)
      for (let j = 0; j < queue.length; j++) {
        const i = queue[j]
        if (i % w) visit(i - 1)
        if (i % w < w - 1) visit(i + 1)
        visit(i - w)
        visit(i + w)
      }
    }

    // Weighted variance splitting followed by centroid refinement.
    function quantize({ data: d }, limit) {
      const bins = new Map()
      const key = (i) => (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]
      for (let i = 0; i < d.length; i += 4)
        if (d[i + 3]) {
          const id = key(i)
          if (!bins.has(id))
            bins.set(id, { rgb: [d[i], d[i + 1], d[i + 2]], n: 0 })
          bins.get(id).n++
        }
      const colors = [...bins.values()]
      if (!colors.length) throw Error('没有可见像素，请调整背景或网格')
      if (!limit || colors.length <= limit) return colors.map((c) => c.rgb)
      function box(list) {
        const weight = list.reduce((s, c) => s + c.n, 0)
        const mean = [0, 1, 2].map(
          (k) => list.reduce((s, c) => s + c.rgb[k] * c.n, 0) / weight,
        )
        const variance = mean.map((m, k) =>
          list.reduce((s, c) => s + c.n * (c.rgb[k] - m) ** 2, 0),
        )
        const score = Math.max(...variance)
        return { list, mean, score, axis: variance.indexOf(score) }
      }
      const boxes = [box(colors)]
      while (boxes.length < limit) {
        boxes.sort((a, b) => b.score - a.score)
        const { list, axis, mean } = boxes.shift()
        const left = [],
          right = []
        for (const c of list) (c.rgb[axis] < mean[axis] ? left : right).push(c)
        boxes.push(box(left), box(right))
      }
      const palette = boxes.map((b) => b.mean)
      for (let pass = 0; pass < 8; pass++) {
        const sums = palette.map(() => [0, 0, 0, 0])
        let changed = false
        for (const c of colors) {
          let best = Infinity,
            index = 0
          const [r, g, b] = c.rgb
          for (let j = 0; j < palette.length; j++) {
            const p = palette[j],
              dist = (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2
            if (dist < best) {
              best = dist
              index = j
            }
          }
          if (c.index !== index) changed = true
          c.index = index
          const s = sums[index]
          s[0] += c.n * r
          s[1] += c.n * g
          s[2] += c.n * b
          s[3] += c.n
        }
        if (!changed) break
        sums.forEach((s, j) => {
          if (s[3]) palette[j] = s.slice(0, 3).map((v) => Math.round(v / s[3]))
        })
      }
      for (let i = 0; i < d.length; i += 4)
        if (d[i + 3]) d.set(palette[bins.get(key(i)).index], i)
      return quantize({ data: d }, 0)
    }

    function canvas(w, h) {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      return c
    }
    const rgbKey = (d, i = 0) => (d[i] << 16) | (d[i + 1] << 8) | d[i + 2]
    const hex = (key) => '#' + key.toString(16).padStart(6, '0')
    function paint(d, i, key) {
      d[i] = key >>> 16
      d[i + 1] = (key >> 8) & 255
      d[i + 2] = key & 255
    }

    // Apply substitutions in edit order so a merged swatch remains editable.
    // Only opaque pixels are indexed, even when recoloring black.
    function recolor(data, edits) {
      if (!edits?.length) return
      const mapping = new Map()
      for (const [from, to] of edits) {
        for (const [key, value] of mapping)
          if (value === from) mapping.set(key, to)
        if (!mapping.has(from)) mapping.set(from, to)
      }
      for (let i = 0; i < data.length; i += 4) {
        if (!data[i + 3]) continue
        const value = mapping.get(rgbKey(data, i))
        if (value !== undefined) paint(data, i, value)
      }
    }

    function toHSV(key) {
      const r = (key >> 16) / 255,
        g = ((key >> 8) & 255) / 255,
        b = (key & 255) / 255
      const v = Math.max(r, g, b),
        delta = v - Math.min(r, g, b)
      const h = !delta
        ? 0
        : v === r
          ? (g - b) / delta
          : v === g
            ? 2 + (b - r) / delta
            : 4 + (r - g) / delta
      return [(h * 60 + 360) % 360, v ? delta / v : 0, v]
    }
    function fromHSV(h, s, v) {
      const channel = (n) => {
        const k = (n + h / 60) % 6
        return Math.round(
          255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1))),
        )
      }
      return (channel(5) << 16) | (channel(3) << 8) | channel(1)
    }

    function restore(source, axes, settings, edits) {
      const img = sample(source, axes)
      removeBackground(img, settings.bg, settings.tolerance)
      let colors = quantize(img, settings.colors)
      if (edits?.length) {
        recolor(img.data, edits)
        colors = quantize(img, 0)
      }
      const full = canvas(img.width, img.height)
      full
        .getContext('2d')
        .putImageData(new ImageData(img.data, img.width), 0, 0)
      let left = img.width,
        top = img.height,
        right = 0,
        bottom = 0
      for (let y = 0; y < img.height; y++)
        for (let x = 0; x < img.width; x++) {
          if (!img.data[(y * img.width + x) * 4 + 3]) continue
          left = Math.min(left, x)
          right = Math.max(right, x + 1)
          top = Math.min(top, y)
          bottom = Math.max(bottom, y + 1)
        }
      return {
        full,
        colors,
        pixels: img.data,
        bounds: [left, top, right - left, bottom - top],
      }
    }
    function output(result, settings) {
      const { full, bounds } = result
      const [x, y, w, h] = settings.trim
        ? bounds
        : [0, 0, full.width, full.height]
      const scale = settings.scale
      const c = canvas(w * scale, h * scale),
        ctx = c.getContext('2d')
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(full, x, y, w, h, 0, 0, c.width, c.height)
      return new Promise((resolve, reject) =>
        c.toBlob((blob) =>
          blob ? resolve(blob) : reject(Error('PNG 编码失败')),
        ),
      )
    }
    // ZIP, store method. PNG data is already compressed.
    function zip(files) {
      const payload = [],
        directory = []
      let offset = 0,
        size = 0
      function record(...fields) {
        const bytes = []
        for (const [value, n] of fields)
          for (let i = 0; i < n; i++) bytes.push((value >>> (8 * i)) & 255)
        return new Uint8Array(bytes)
      }
      for (const [name, data] of files) {
        const path = new TextEncoder().encode(name)
        let crc = -1
        for (const byte of data) {
          crc ^= byte
          for (let i = 0; i < 8; i++)
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
        }
        const common = [
          [20, 2],
          [2048, 2],
          [0, 4],
          [33, 2],
          [~crc, 4],
          [data.length, 4],
          [data.length, 4],
          [path.length, 2],
          [0, 2],
        ]
        const local = record([0x04034b50, 4], ...common)
        const entry = record(
          [0x02014b50, 4],
          [20, 2],
          ...common,
          [0, 4],
          [0, 2],
          [0, 4],
          [offset, 4],
        )
        directory.push(entry, path)
        payload.push(local, path, data)
        size += entry.length + path.length
        offset += local.length + path.length + data.length
      }
      return new Blob(
        [
          ...payload,
          ...directory,
          record(
            [0x06054b50, 4],
            [0, 4],
            [files.length, 2],
            [files.length, 2],
            [size, 4],
            [offset, 4],
            [0, 2],
          ),
        ],
        { type: 'application/zip' },
      )
    }
    const css = `
      :host{all:initial}
      *{box-sizing:border-box}
      dialog{color-scheme:dark;--line:#34393a;--muted:#a4aeab;--lime:#bbf681;--ink:#191d1d;
        background:var(--ink);color:#edf1ec;font:13px/1.5 system-ui,sans-serif; border:1px solid #484e4d;
        width:min(1120px,96vw);height:min(760px,94vh);max-width:none;max-height:none;
        border-radius:17px;padding:0;box-shadow:0 25px 95px #0007;overflow:auto;margin:auto}
      dialog::backdrop{background:#070a0eba;backdrop-filter:blur(5px)}
      main{display:grid;grid-template:62px minmax(0,1fr) / minmax(0,1fr) 292px;height:100%;min-height:520px}
      header,nav,footer,.row,.tools,.brand,.tabs{display:flex;align-items:center;gap:9px}
      header,nav,footer,.row{justify-content:space-between}
      header{grid-column:1/-1;padding:0 21px;border-bottom:1px solid var(--line)}
      strong{font-size:16px;letter-spacing:.6px}
      small,label,.quiet{color:var(--muted);font-size:12px}
      .brand small,.mono,output{font:11px ui-monospace,monospace;letter-spacing:.5px}
      .brand small{border-left:1px solid #424949;padding-left:13px;margin-left:4px}
      button,input,select{color:inherit;font:inherit;background:#292e2f;border:1px solid #3b4141;border-radius:7px;padding:6px 10px;min-width:0}
      button,select,input[type=checkbox]{cursor:pointer}
      button:hover:not(:disabled){background:#394141}
      button:disabled{opacity:.45;cursor:default}
      button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--lime)}
      .flat,.tabs button{background:none;border-color:transparent;color:#b9c3bd}
      .flat{font-size:18px;line-height:1}
      .tabs{background:#101413;gap:2px;border-radius:9px;padding:3px}
      .tabs button{padding:4px 12px;font-size:12px}
      button[aria-pressed=true]{background:#39413d;color:var(--lime)}
      .tabs button[aria-pressed=true]{background:#343c38;color:white;box-shadow:0 1px 4px #0004}
      section{display:grid;grid-template-rows:54px minmax(0,1fr) 42px auto;min-width:0}
      nav,footer{padding:0 16px}
      #stage{overflow:auto;background:#282d2e;position:relative;border-block:1px solid var(--line)}
      #stage.light{background:#e3e6e5}
      #stage.dark{background:#101212}
      #stage.check{background:repeating-conic-gradient(#2b3031 0 25%,#242829 0 50%) 0 0 / 24px 24px}
      #stage.drag{outline:2px dashed var(--lime);outline-offset:-6px}
      #view{position:relative;margin:auto;flex:none}
      #center{display:flex;min-width:100%;min-height:100%;width:max-content;height:max-content}
      canvas,#grid,#split{position:absolute;inset:0;width:100%;height:100%;image-rendering:pixelated}
      #grid{pointer-events:none;opacity:.32;background-image:linear-gradient(#a5b6b4 1px,transparent 1px),linear-gradient(90deg,#a5b6b4 1px,transparent 1px)}
      #split{width:2px;background:var(--lime);pointer-events:none}
      #split:before{content:'↔';position:absolute;top:50%;left:1px;transform:translate(-50%,-50%);padding:3px 7px;border-radius:20px;background:inherit;color:#141914;font-weight:bold}
      #fileInfo,#sizes{display:flex;align-items:center;gap:10px;white-space:nowrap;min-width:0}
      #sizes{flex:none;font-size:12px;font-variant-numeric:tabular-nums}
      #effective{color:var(--lime);font-weight:600}
      @container(max-width:590px){
        main section{grid-template-rows:54px minmax(0,1fr) 58px auto}
        footer{flex-direction:column;justify-content:center;gap:3px}
        #fileInfo,#sizes{width:100%;justify-content:space-between;gap:4px}
      }
      @container(max-width:435px){main section{grid-template-rows:84px minmax(0,1fr) 58px auto}}
      @container(max-width:305px){#sizes{font-size:11px;letter-spacing:-.3px}}
      #meta{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
      #tip{position:absolute;bottom:16px;left:50%;transform:translateX(-50%);white-space:nowrap;background:#181c1de8;color:#d1dbd6;border-radius:20px;padding:6px 14px;font-size:12px;pointer-events:none}
      #files{display:flex;gap:6px;padding:10px 15px;overflow:auto;border-top:1px solid var(--line)}
      #files button{flex:none;max-width:165px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      [hidden]{display:none!important}
      aside{border-left:1px solid var(--line);display:flex;flex-direction:column;overflow:auto;background:#1e2223}
      article{padding:17px 19px;border-bottom:1px solid var(--line);display:grid;gap:13px}
      b{font-weight:600;font-size:14px}
      .num{color:var(--lime);font:11px monospace;margin-right:8px}
      input[type=number]{width:81px;font:13px monospace;padding:7px 6px}
      input[type=checkbox],input[type=range]{accent-color:var(--lime);vertical-align:middle}
      select{width:144px}
      #palette{display:grid;grid-template-columns:repeat(12,1fr);gap:3px;max-height:68px;overflow:auto}
      #palette button{border:none;padding:0;aspect-ratio:1;border-radius:3px;box-shadow:inset 0 0 0 1px #ffffff16}
      #palette button:is(:hover,:focus-visible){outline:2px solid #55ffeb;outline-offset:-2px}
      #view.highlight #src{display:none}
      #view.highlight #dst[hidden],#view.highlight #dst{display:block!important;clip-path:none!important}
      #view.highlight #split{display:none}
      #history button{font-size:12px;color:var(--lime);padding:0 2px;background:none;border:0}
      #editor{position:fixed;inset:auto;margin:0;width:244px;padding:13px;background:#222829;border:1px solid #525c59;border-radius:12px;color:white;box-shadow:0 10px 32px #0008;font:13px system-ui}
      #plane{position:relative;height:124px;border-radius:6px;cursor:crosshair;touch-action:none;background-image:linear-gradient(transparent,black),linear-gradient(90deg,#fff,transparent)}
      #point{position:absolute;border:2px solid white;border-radius:50%;width:12px;height:12px;box-shadow:0 0 0 1px #0008;transform:translate(-50%,-50%);pointer-events:none}
      #hue{width:100%;margin:14px 0;height:12px;padding:0;border:0;border-radius:8px;appearance:none;background:linear-gradient(90deg,red,#ff0,lime,cyan,blue,magenta,red)}
      #hue::-webkit-slider-thumb{appearance:none;width:8px;height:18px;border:2px solid white;border-radius:4px;box-shadow:0 0 0 1px #0006}
      #editor i{width:28px;height:28px;border-radius:5px}
      #hex{width:102px;font:14px monospace}
      #applyColor{color:#13200f;background:var(--lime)}
      #quality{color:var(--lime);font-size:12px}
      #quality.warn,#error{color:#ffbf82}
      #save{padding:15px 19px;display:grid;gap:10px;margin-top:auto}
      #save button{padding:10px;font-weight:600}
      #export{background:var(--lime);color:#13200f;border:0}
      #export:hover{background:#d6ffab}
      #reset{color:var(--lime);padding:0;border:0;background:none;font-size:12px}
      #error:empty{display:none}
      dialog{container-type:inline-size}
      :host(.pane){display:block;height:100%;min-width:0}
      dialog.docked{position:relative;inset:auto;width:100%;height:100%;border:0;border-radius:0}
      @container(max-width:820px){main{grid-template-columns:minmax(0,1fr) 255px}article{padding:14px 12px}.brand small{display:none}nav{padding:0 6px}.tabs button{padding:4px 7px}.tools{gap:4px}.tools button{padding:6px}}
      @container(max-width:680px){main{display:block}header{height:56px}section{height:55vh;min-height:340px}aside{overflow:visible}.tools button{font-size:11px}nav{flex-wrap:wrap}#palette{grid-template-columns:repeat(16,1fr)}article{padding:12px 16px;gap:9px}section{height:clamp(360px,48vh,560px)}#save{padding:12px 16px}}
      @container(min-width:510px) and (max-width:680px){
        aside{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
        article{padding:12px;align-content:start;gap:10px}
        article:nth-child(odd){border-right:1px solid var(--line)}
        #save{margin:0;align-content:center}#palette{grid-template-columns:repeat(12,1fr)}
        section{height:clamp(360px,51vh,600px)}
      }
      #close{font-size:18px}
      @container(max-width:435px){section{grid-template-rows:84px minmax(0,1fr) 36px auto}nav{flex-direction:column;justify-content:center;gap:5px}.tabs{width:100%}.tabs button{flex:1}header{padding:0 10px}.brand{gap:5px}strong{font-size:14px}.tools{gap:7px}footer{padding:0 8px}}
      @container(max-width:310px){.brand svg{display:none}article{padding:10px}input[type=number]{width:64px}select,input[type=range]{width:110px}.tools{gap:3px}}
    `
    const markup = `
    <dialog aria-label="像素还原"><main>
      <header><div class="brand"><svg width="24" height="24" viewBox="0 0 32 32"><path fill="#bdf87c" d="M4 5h9v9H4zm0 13h9v9H4zm13 0h9v9h-9zm3-15h4v4h4v4h-4v4h-4v-4h-4V7h4z"/></svg><strong>像素还原</strong><small>PIXEL RESTORE</small></div>
        <div class="tools"><input hidden type="file" id="pick" multiple accept="image/png,image/jpeg,image/webp"><button id="add" title="选择一批新图片，替换当前列表">＋ 导入图片</button><button id="close" aria-label="关闭" class="flat">×</button></div></header>
      <section>
        <nav><div class="tabs"><button data-mode="src">原图</button><button data-mode="mix">对比</button><button data-mode="out" aria-pressed="true">还原</button></div>
          <div class="tools"><button id="lines" title="每格显示至少 3 像素时可见">网格</button><button id="back" title="切换画布底色">◐</button><button id="less" aria-label="缩小">−</button><button id="zoom" title="适应窗口">适应</button><button id="more" aria-label="放大">＋</button></div></nav>
        <div id="stage" class="check"><div id="center"><div id="view"><canvas id="dst"></canvas><canvas id="src"></canvas><div id="grid" hidden></div><div id="split" hidden></div></div></div><div id="tip">拖入图片，或点击右上角导入</div></div>
        <footer>
          <div id="fileInfo" class="quiet"><span id="meta"></span><span id="original"></span></div>
          <div id="sizes"><span id="dims"></span><span id="effective" title="去掉四周全透明行列后的宽 × 高，按 1× 计算"></span><span class="quiet" id="colorCount"></span></div>
        </footer>
        <div id="files" hidden></div>
      </section>
      <aside>
        <article><div class="row"><b><span class="num">01</span>像素网格</b><button id="reset">重新检测</button></div>
          <div id="quality"></div>
          <div class="row"><label>列 <input type="number" id="cols" min="1" max="512"></label><label>行 <input type="number" id="rows" min="1" max="512"></label></div>
          <div class="row"><label>X <input type="number" id="ox" step=".1"></label><label>Y <input type="number" id="oy" step=".1"></label></div>
          <small>偏移量以原图像素为单位</small></article>
        <article><div class="row"><b><span class="num">02</span>色彩与背景</b><span id="history" hidden><button id="undoColor">撤销</button> <button id="clearColor">还原全部</button></span></div>
          <div class="row"><label for="colors">色数上限</label><select id="colors"><option value="8">8 色</option><option value="16">16 色</option><option value="24" selected>24 色</option><option value="32">32 色</option><option value="64">64 色</option><option value="0">保留采样色</option></select></div>
          <div id="palette"></div>
          <div class="row"><label for="bg">背景处理</label><select id="bg"><option value="auto">自动去纯色底</option><option value="edge">仅去相连背景</option><option value="white">去除所有白色</option><option value="keep">保留背景</option></select></div>
          <div class="row"><label for="tol">容差</label><input type="range" id="tol" min="0" max="100" value="18"><output id="val">18</output></div>
        </article>
        <article><div class="row"><b><span class="num">03</span>导出 PNG</b><label><input type="checkbox" id="trim"> 裁去透明边</label></div>
          <div class="row"><label for="scale">整数缩放</label><select id="scale"><option value="1">1× 原尺寸</option><option value="2">2×</option><option value="4">4×</option><option value="8">8×</option><option value="12">12×</option><option value="16">16×</option></select></div>
        </article>
        <div id="save"><div role="alert" id="error"></div><button id="export">导出 PNG</button><button id="batch" hidden>全部导出 ZIP</button></div>
      </aside>
    </main>
    <div id="editor" popover="auto" aria-label="替换颜色">
      <div id="plane"><span id="point"></span></div>
      <input id="hue" type="range" min="0" max="360" step="0.1" aria-label="色相">
      <div class="row"><i id="oldColor"></i>→<i id="newColor"></i><input id="hex" maxlength="7" aria-label="十六进制颜色" spellcheck="false"></div>
      <div class="row" style="margin-top:12px"><button id="cancelColor">取消</button><button id="applyColor">应用换色</button></div>
    </div></dialog>`

    function demo() {
      const c = canvas(480, 480),
        ctx = c.getContext('2d')
      ctx.fillStyle = '#fbf6e9'
      ctx.fillRect(0, 0, 480, 480)
      const rows = [
        '...##.......##...',
        '...#o#.....#o#...',
        '...#po#####op#...',
        '...#pooososop#...',
        '..#oooososoooo#..',
        '..#o##ooooo##o#..',
        '..#o#w#ooo#w#o#..',
        '..#o###www###o#..',
        '..#ppww#v#wwpp#..',
        '...#wwwwwwwww#...',
        '....#########..##',
        '....#gggyggg#.#o#',
        '...#ooowwwooo##s#',
        '...#sowwwwwoos#o#',
        '...#oo#www#oooos#',
        '...#ss#www#oso##.',
        '...#ww#####ww#...',
        '....##.....##....',
      ]
      const ink = {
        '#': '#34263b',
        o: '#ff9845',
        s: '#bd512b',
        p: '#f47376',
        w: '#ffdfa0',
        v: '#f28559',
        g: '#28927f',
        y: '#ffcf35',
      }
      rows.forEach((row, y) =>
        [...row].forEach((v, x) => {
          if (ink[v]) {
            ctx.fillStyle = ink[v]
            ctx.fillRect((x + 5) * 16, (y + 6) * 16, 16, 16)
          }
        }),
      )
      return c
    }

    // Harness counts dragenter/dragleave at document level. Own both
    // halves of a file drag, including entry, or its drop overlay stays up.
    function bindFileDrop(dialog, stage, load) {
      for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
        dialog.addEventListener(type, (e) => {
          const transfer = e.dataTransfer
          if (!transfer?.types.includes('Files')) return
          e.stopPropagation()
          e.preventDefault()
          if (type === 'dragover') transfer.dropEffect = 'copy'
          stage.classList.toggle('drag', type === 'dragover')
          if (type === 'drop') load(transfer.files)
        })
      }
    }

    function openStudio(mount) {
      const host = document.createElement('div'),
        root = host.attachShadow({ mode: 'open' })
      root.innerHTML = '<style>' + css + '</style>' + markup
      if (mount) host.className = 'pane'
      const target = mount || document.body
      target.append(host)
      const $ = (id) => root.getElementById(id),
        dialog = root.querySelector('dialog')
      const state = {
        items: [{ name: '示例 · 橘猫', demo: true }],
        current: 0,
        mode: 'out',
        fraction: 0.5,
        zoom: 0,
      }
      let source,
        result,
        token = 0,
        busy = false,
        drag = false
      const current = () => state.items[state.current]
      const settings = () => ({
        bg: $('bg').value,
        tolerance: +$('tol').value,
        colors: +$('colors').value,
        scale: +$('scale').value,
        trim: $('trim').checked,
      })
      const error = (e) => {
        $('error').textContent = e?.message || String(e || '')
      }
      function layout() {
        if (!source) return
        const stage = $('stage'),
          view = $('view'),
          [a, b] = current().axes
        const fit = Math.min(
          (stage.clientWidth - 16) / a.count,
          (stage.clientHeight - 16) / b.count,
        )
        const z = state.zoom || Math.max(0.1, Math.floor(fit) || fit)
        view.style.width = a.count * z + 'px'
        view.style.height = b.count * z + 'px'
        $('zoom').textContent = state.zoom ? z + '×' : '适应'
        $('grid').style.backgroundSize = z + 'px ' + z + 'px'
        $('grid').hidden =
          $('lines').getAttribute('aria-pressed') !== 'true' || z < 3
        const mix = state.mode === 'mix'
        $('split').hidden = !mix
        $('split').style.left = state.fraction * 100 + '%'
        $('src').style.clipPath = mix
          ? 'inset(0 ' + (100 - state.fraction * 100) + '% 0 0)'
          : ''
        $('dst').style.clipPath = mix
          ? 'inset(0 0 0 ' + state.fraction * 100 + '%)'
          : ''
        $('src').hidden = state.mode === 'out'
        $('dst').hidden = state.mode === 'src'
        view.style.cursor = mix ? 'ew-resize' : 'default'
        // Align the source to the fitted lattice when there is a phase offset.
        for (const [axis, n, pos, len] of [
          [a, source.width, 'left', 'width'],
          [b, source.height, 'top', 'height'],
        ]) {
          const span = (axis.step || n / axis.count) * axis.count
          $('src').style[pos] = (-axis.offset / span) * 100 + '%'
          $('src').style[len] = (n / span) * 100 + '%'
        }
        if (mix)
          $('src').style.clipPath =
            'inset(0 ' +
            (100 -
              ((state.fraction * a.count * (a.step || source.width / a.count) +
                a.offset) /
                source.width) *
                100) +
            '% 0 0)'
        view.style.overflow = 'hidden'
      }
      const editor = $('editor')
      let editing = null,
        hue,
        saturation,
        brightness
      // Never write hover or draft pixels into the export canvas.
      function preview(key, replacement) {
        if (!result) return
        const ctx = $('dst').getContext('2d')
        const { pixels, full } = result
        if (key === undefined) {
          ctx.putImageData(new ImageData(pixels, full.width), 0, 0)
          return
        }
        const copy = pixels.slice()
        for (let i = 0; i < copy.length; i += 4) {
          if (!copy[i + 3]) continue
          if (rgbKey(copy, i) === key) paint(copy, i, replacement ?? 0x55ffeb)
          else if (replacement === undefined) copy[i + 3] = 72
        }
        ctx.putImageData(new ImageData(copy, full.width), 0, 0)
      }
      function syncColor(key) {
        $('hue').value = hue
        $('plane').style.backgroundColor = 'hsl(' + hue + ' 100% 50%)'
        $('point').style.left = saturation * 100 + '%'
        $('point').style.top = (1 - brightness) * 100 + '%'
        $('newColor').style.background = hex(key)
        $('hex').value = hex(key)
        $('applyColor').disabled = false
        preview(editing, key)
      }
      function edit(key, node) {
        if (state.mode !== 'out')
          root.querySelector('[data-mode="out"]').click()
        editing = key
        ;[hue, saturation, brightness] = toHSV(key)
        $('oldColor').style.background = hex(key)
        syncColor(key)
        editor.showPopover()
        const rect = node.getBoundingClientRect()
        const area = dialog.getBoundingClientRect()
        const width = editor.offsetWidth,
          height = editor.offsetHeight
        editor.style.left =
          clamp(
            rect.left - width / 2,
            Math.max(6, area.left + 6),
            Math.min(innerWidth, area.right) - width - 6,
          ) + 'px'
        const stage = $('stage').getBoundingClientRect()
        const top =
          rect.bottom + height + 10 < innerHeight
            ? rect.bottom + 8
            : rect.top - height - 8
        editor.style.top =
          clamp(Math.max(top, stage.bottom + 6), 6, innerHeight - height - 6) +
          'px'
        $('hex').select()
      }
      editor.onbeforetoggle = (e) => {
        if (e.newState === 'closed') {
          editing = null
          preview()
        }
      }
      editor.onkeydown = (e) => {
        if (e.key === 'Escape' || e.key === 'Enter') {
          e.preventDefault()
          e.stopPropagation()
          if (e.key === 'Escape') editor.hidePopover()
          else $('applyColor').click()
        }
      }
      $('cancelColor').onclick = () => editor.hidePopover()
      $('applyColor').onclick = () => {
        const key = Number.parseInt($('hex').value.trim().replace('#', ''), 16)
        if (key !== editing) (current().edits ??= []).push([editing, key])
        editor.hidePopover()
        draw()
      }
      $('undoColor').onclick = () => {
        current().edits.pop()
        draw()
      }
      $('clearColor').onclick = () => {
        current().edits = []
        draw()
      }
      $('hex').oninput = (e) => {
        const value = e.target.value.trim()
        $('applyColor').disabled = !/^#?[0-9a-f]{6}$/i.test(value)
        if ($('applyColor').disabled) return
        const key = Number.parseInt(value.replace('#', ''), 16)
        ;[hue, saturation, brightness] = toHSV(key)
        syncColor(key)
      }
      $('hue').oninput = (e) => {
        hue = +e.target.value
        syncColor(fromHSV(hue, saturation, brightness))
      }
      function choose(e) {
        const r = $('plane').getBoundingClientRect()
        saturation = clamp((e.clientX - r.left) / r.width, 0, 1)
        brightness = 1 - clamp((e.clientY - r.top) / r.height, 0, 1)
        syncColor(fromHSV(hue, saturation, brightness))
      }
      $('plane').onpointerdown = (e) => {
        $('plane').setPointerCapture(e.pointerId)
        choose(e)
      }
      $('plane').onpointermove = (e) => {
        if ($('plane').hasPointerCapture(e.pointerId)) choose(e)
      }

      function swatches() {
        const scroll = $('palette').scrollTop
        $('palette').replaceChildren()
        $('history').hidden = !current().edits?.length
        for (const color of result.colors.slice(0, 96)) {
          const key = rgbKey(color)
          const node = document.createElement('button')
          node.type = 'button'
          node.title = hex(key) + ' · 点击换色'
          node.setAttribute('aria-label', '替换颜色 ' + hex(key))
          node.style.background = hex(key)
          node.onpointerenter = node.onfocus = () => {
            if (editing === null) {
              $('view').classList.add('highlight')
              preview(key)
            }
          }
          node.onpointerleave = node.onblur = () => {
            $('view').classList.remove('highlight')
            if (editing === null) preview()
          }
          node.onclick = () => {
            $('view').classList.remove('highlight')
            edit(key, node)
          }
          $('palette').append(node)
        }
        $('palette').scrollTop = scroll
      }
      function draw() {
        editor.hidePopover()
        $('view').classList.remove('highlight')
        if (!source) return
        const item = current(),
          [a, b] = item.axes,
          s = settings()
        const confidence = Math.min(a.confidence, b.confidence)
        const pitchX = a.step || source.width / a.count
        const pitchY = b.step || source.height / b.count
        const uneven = Math.abs(pitchX / pitchY - 1) > 0.05
        $('quality').className =
          uneven || (!item.manual && confidence < 0.65) ? 'warn' : ''
        $('quality').textContent = item.manual
          ? '手动校准'
          : confidence < 0.65
            ? '网格不明确，请核对行列数'
            : uneven
              ? '横纵格距不同，请核对比例'
              : '●  网格吻合度 ' +
                Math.round(confidence * 100) +
                '%  ·  ' +
                pitchX.toFixed(2) +
                ' × ' +
                pitchY.toFixed(2) +
                ' px'
        if (uneven)
          $('quality').textContent +=
            ' · ' + pitchX.toFixed(2) + ' × ' + pitchY.toFixed(2) + ' px'
        $('val').textContent = s.tolerance
        $('tol').disabled = s.bg === 'keep'
        $('sizes').hidden = true
        try {
          result = restore(source, item.axes, s, item.edits)
          const dst = $('dst')
          dst.width = a.count
          dst.height = b.count
          dst.getContext('2d').drawImage(result.full, 0, 0)
          swatches()
          $('palette').title =
            result.colors.length +
            ' 色' +
            (result.colors.length > 96 ? '（仅展示前 96 色）' : '')
          const [w, h] = s.trim ? result.bounds.slice(2) : [a.count, b.count]
          const dims = w * s.scale + ' × ' + h * s.scale
          const [, , contentWidth, contentHeight] = result.bounds
          $('dims').textContent = '画布 ' + a.count + ' × ' + b.count
          $('effective').textContent =
            '有效 ' + contentWidth + ' × ' + contentHeight
          $('colorCount').textContent = result.colors.length + ' 色'
          $('sizes').hidden = false
          $('export').textContent = '导出 PNG   ·   ' + dims
          error('')
        } catch (e) {
          result = null
          $('palette').replaceChildren()
          $('dst').width = 1
          error(e)
        }
        $('export').disabled = !result
        layout()
      }
      async function decode(item) {
        const image = item.demo ? demo() : await createImageBitmap(item.file)
        try {
          const { width: w, height: h } = image
          if (w * h > 16777216 || Math.max(w, h) > 8192)
            throw Error('原图上限为 1600 万像素，单边不超过 8192')
          const ctx = canvas(w, h).getContext('2d')
          ctx.drawImage(image, 0, 0)
          const data = ctx.getImageData(0, 0, w, h)
          if (!item.axes) item.axes = detect(data)
          return data
        } finally {
          image.close?.()
        }
      }
      async function select(index) {
        editor.hidePopover()
        $('history').hidden = true
        const version = ++token
        state.current = index
        state.zoom = 0
        const item = current()
        $('view').classList.remove('highlight')
        source = result = null
        $('palette').replaceChildren()
        $('sizes').hidden = true
        $('original').textContent = $('quality').textContent = ''
        $('export').disabled = true
        $('src').width = $('dst').width = 1
        $('meta').textContent = '正在读取…'
        $('tip').hidden = !item.demo
        $('files').hidden = $('batch').hidden = state.items.length < 2
        $('files').replaceChildren(
          ...state.items.map((file, i) => {
            const btn = document.createElement('button')
            btn.textContent = file.name
            btn.title = file.name
            btn.setAttribute('aria-pressed', i === index)
            btn.onclick = () => select(i)
            return btn
          }),
        )
        const strip = $('files')
        const active = strip.children[index]
        strip.scrollLeft =
          active.offsetLeft -
          strip.offsetLeft -
          (strip.clientWidth - active.clientWidth) / 2
        try {
          const data = await decode(item)
          if (version !== token) return
          source = data
          const [a, b] = item.axes
          $('cols').value = a.count
          $('rows').value = b.count
          $('ox').value = +a.offset.toFixed(1)
          $('oy').value = +b.offset.toFixed(1)
          $('meta').textContent = item.name
          $('original').textContent =
            '原图 ' + source.width + ' × ' + source.height
          $('src').width = data.width
          $('src').height = data.height
          $('src').getContext('2d').putImageData(data, 0, 0)
          draw()
        } catch (e) {
          if (version === token) {
            error(e)
            $('meta').textContent = item.name + ' 读取失败'
          }
        }
      }
      function load(files) {
        if (busy) return
        const items = Array.from(files).filter((f) =>
          /image\/(png|jpeg|webp)$/i.test(f.type),
        )
        if (!items.length || items.length > 100)
          return error('请选择 1 到 100 张 PNG、JPG 或 WebP 图片')
        state.items = items.map((file) => ({ name: file.name, file }))
        select(0)
      }
      function download(blob, name) {
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        link.download = name
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 30000)
      }
      const filename = (item) =>
        item.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]/g, '_') +
        '-pixel.png'
      $('export').onclick = async () => {
        const name = filename(current())
        try {
          download(await output(result, settings()), name)
        } catch (e) {
          error(e)
        }
      }
      $('batch').onclick = async () => {
        const files = [],
          s = settings(),
          fail = []
        busy = true
        root.querySelector('main').inert = true
        try {
          for (const [i, item] of state.items.entries()) {
            if (!host.isConnected) return
            $('batch').textContent =
              '正在处理 ' + (i + 1) + ' / ' + state.items.length
            try {
              const data = await decode(item)
              const blob = await output(
                restore(data, item.axes, s, item.edits),
                s,
              )
              files.push([
                i + 1 + '-' + filename(item),
                new Uint8Array(await blob.arrayBuffer()),
              ])
            } catch {
              fail.push(item.name)
            }
          }
          if (host.isConnected && files.length)
            download(zip(files), 'pixel-restore.zip')
          error(fail.length ? '未导出 ' + fail.join('、') : '')
        } catch (e) {
          error(e)
        } finally {
          busy = false
          root.querySelector('main').inert = false
          $('batch').textContent = '全部导出 ZIP'
        }
      }
      $('add').onclick = () => $('pick').click()
      $('pick').onchange = (e) => {
        load(e.target.files)
        e.target.value = ''
      }
      bindFileDrop(dialog, $('stage'), load)
      $('reset').onclick = () => {
        current().axes = null
        current().manual = false
        select(state.current)
      }
      for (const [id, i, isCount] of [
        ['cols', 0, true],
        ['rows', 1, true],
        ['ox', 0, false],
        ['oy', 1, false],
      ]) {
        $(id).onchange = () => {
          if (!source) return
          const axis = current().axes[i],
            size = i ? source.height : source.width
          if (isCount) {
            axis.count = clamp(Math.round(+$(id).value), 1, Math.min(size, 512))
            axis.step = size / axis.count
            $(id).value = axis.count
          } else axis.offset = +$(id).value
          const bound = (axis.step || size / axis.count) / 2
          axis.offset = clamp(axis.offset, -bound, bound)
          $(i ? 'oy' : 'ox').value = +axis.offset.toFixed(1)
          current().manual = true
          draw()
        }
      }
      for (const id of ['tol', 'bg', 'colors', 'scale', 'trim'])
        $(id).onchange = draw
      $('tol').oninput = () => ($('val').textContent = $('tol').value)
      for (const btn of root.querySelectorAll('[data-mode]'))
        btn.onclick = () => {
          for (const other of root.querySelectorAll('[data-mode]'))
            other.setAttribute('aria-pressed', other === btn)
          state.mode = btn.dataset.mode
          layout()
        }
      function slide(e) {
        const rect = $('view').getBoundingClientRect()
        state.fraction = clamp((e.clientX - rect.left) / rect.width, 0, 1)
        layout()
      }
      $('view').onpointerdown = (e) => {
        if (state.mode !== 'mix') return
        drag = true
        $('view').setPointerCapture(e.pointerId)
        slide(e)
      }
      $('view').onpointermove = (e) => {
        if (drag) slide(e)
      }
      $('view').onlostpointercapture = () => (drag = false)
      $('lines').onclick = () => {
        $('lines').setAttribute(
          'aria-pressed',
          $('lines').getAttribute('aria-pressed') !== 'true',
        )
        layout()
      }
      $('back').onclick = () => {
        const el = $('stage')
        el.className =
          { check: 'light', light: 'dark', dark: 'check' }[el.className] ||
          'check'
      }
      function zoom(delta) {
        if (!source) return
        const el = $('stage'),
          view = $('view')
        const x =
          (el.scrollLeft + el.clientWidth / 2 - view.offsetLeft) /
          view.offsetWidth
        const y =
          (el.scrollTop + el.clientHeight / 2 - view.offsetTop) /
          view.offsetHeight
        state.zoom = delta
          ? clamp(
              Math.round(view.offsetWidth / current().axes[0].count) + delta,
              1,
              128,
            )
          : 0
        layout()
        el.scrollTo(
          x * view.offsetWidth - el.clientWidth / 2,
          y * view.offsetHeight - el.clientHeight / 2,
        )
      }
      $('less').onclick = () => zoom(-1)
      $('more').onclick = () => zoom(1)
      $('zoom').onclick = () => zoom(0)
      const observer = new ResizeObserver(layout)
      observer.observe($('stage'))
      function dispose() {
        token++
        observer.disconnect()
        host.remove()
      }
      if (mount) {
        // Move the same dialog to the top layer so expanded and docked
        // views share the file list and per-image calibration.
        function display(docked) {
          if (dialog.open) dialog.close()
          dialog.classList.toggle('docked', docked)
          const label = docked ? '展开工作台' : '返回右侧栏'
          $('close').textContent = docked ? '⛶' : '×'
          $('close').title = label
          $('close').setAttribute('aria-label', label)
          if (docked) dialog.show()
          else dialog.showModal()
        }
        $('close').onclick = () => display(!dialog.classList.contains('docked'))
        dialog.oncancel = (e) => {
          e.preventDefault()
          display(true)
        }
        display(true)
      } else {
        $('close').onclick = () => dialog.close()
        dialog.onclose = dispose
        dialog.showModal()
      }
      select(0)
      return dispose
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        const kind = 'dsh-pixel-restore'
        const title = () => '像素还原'
        const h = React.createElement
        const icon = () =>
          h(
            'svg',
            {
              width: 16,
              height: 16,
              viewBox: '0 0 32 32',
              fill: 'currentColor',
              'aria-hidden': true,
            },
            h('path', {
              d: 'M4 5h9v9H4zm0 13h9v9H4zm13 0h9v9h-9zm3-15h4v4h4v4h-4v4h-4v-4h-4V7h4z',
            }),
          )
        function PixelPane() {
          const ref = React.useRef(null)
          React.useEffect(() => openStudio(ref.current), [])
          return h('div', {
            ref,
            style: {
              width: '100%',
              height: '100%',
              minHeight: 0,
              minWidth: 0,
              overflow: 'hidden',
            },
          })
        }
        ctx.inject(['sidebarRightTabs'], (scope) => {
          scope.effect(
            () =>
              scope.sidebarRightTabs.register({
                id: kind,
                kind,
                title,
                icon,
                priority: 'builtin',
                guide: [
                  {
                    order: 55,
                    title,
                    icon,
                    description: () => '检测像素网格，批量还原并导出 PNG',
                  },
                ],
              }),
            kind + ': right sidebar',
          )
          const slot = 'sidebar.right.pane.tab'
          scope.slots.inject(slot, () =>
            scope.slots.register(
              { name: slot, key: kind, inject: (sessionId) => ({ sessionId }) },
              PixelPane,
            ),
          )
          scope.slots.inject(slot + '.title', () =>
            scope.slots.register({ name: slot + '.title', key: kind }, () =>
              h('span', null, title()),
            ),
          )
        })
      },
      _internals: {
        recolor,
        toHSV,
        fromHSV,
        bindFileDrop,
        detect,
        sample,
        removeBackground,
        quantize,
        zip,
        openStudio,
      },
    }
  },
})
