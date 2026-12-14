// Run in the installed desktop Electron runtime with --expose-internals.
// Resolve dependencies through Harness, without starting plugins or a chat.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = resolve(process.execPath, '../../Resources/app.asar/dsh')
const sdk = join(root, 'node_modules/@deepseek-ai')
const boot = await import(pathToFileURL(join(sdk, 'dsh-app-boot/lib/index.js')))
const { Context } = await import(
  pathToFileURL(join(sdk, 'cordis/lib/index.js'))
)
const installAnchor = join(root, 'package.json')
const dir = process.argv[2] || join(homedir(), '.dsh/profiles/desktop')
const profile = boot.loadProfileDirectory('dsh', dir, installAnchor, {
  userLayer: false,
})
const resolution = await boot.createRuntimeResolution({
  profile,
  installAnchor,
})
console.log(
  'DSH',
  boot.getDshRuntimeVersion(),
  profile.layers.length,
  'bundles',
)
for (const skip of profile.skippedBundles) {
  console.error(skip.packageName, skip.reason)
  process.exitCode = 1
}
const ctx = new Context()
const repo = fileURLToPath(new URL('../', import.meta.url))
try {
  new boot.PluginPackages(ctx, { resolution })
  for (const name of [
    'dsh-android-mirror-pane',
    'dsh-plugin-usage-cost',
    'dsh-prompt-bank',
    'quick-explain',
    'dsh-pixel-restore',
  ]) {
    const local = JSON.parse(readFileSync(join(repo, name, 'package.json')))
    const layer = profile.layers.find(
      (layer) => layer.packageName === local.name,
    )
    if (!layer) {
      console.warn(name, '未启用')
      continue
    }
    const read = (file) => readFileSync(join(layer.packageDir, file))
    const installed = JSON.parse(read('package.json'))
    for (const file of [
      'package.json',
      local.exports['.'],
      local.exports['./client'],
      local.dsh.bundle.patch,
    ]) {
      if (!read(file).equals(readFileSync(join(repo, name, file)))) {
        console.error(name, file, '安装副本与源码不一致')
        process.exitCode = 1
      }
    }
    const host = await import(
      pathToFileURL(join(layer.packageDir, installed.exports['.']))
    )
    if (typeof host.apply !== 'function') throw Error(name + ' 缺少 apply')
    console.log(name, installed.version, '入口导入成功')
  }
} finally {
  await ctx.fiber.dispose()
}
