// Prints layer counts from the registry — a quick sanity check that all links are integrated.
import { loadRegistry, type Layer } from '../src/registry.js'

const all = loadRegistry()
const byLayer = new Map<Layer, number>()
for (const t of all) byLayer.set(t.layer, (byLayer.get(t.layer) ?? 0) + 1)

console.log(`total technologies: ${all.length}`)
for (const [layer, n] of [...byLayer].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${layer.padEnd(10)} ${n}`)
}
const s = all.filter((t) => t.serverless === 'S').length
console.log(`serverless-critical [S]: ${s}`)