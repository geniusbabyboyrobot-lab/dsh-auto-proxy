import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { apply } from './index.js'

let registered
const disposers = []
const ctx = {
  effect(fn) {
    const dispose = fn()
    if (typeof dispose === 'function') disposers.push(dispose)
    return dispose
  },
  skills: {
    register(skill) {
      registered = skill
      return () => {}
    },
  },
}

apply(ctx)
assert.ok(registered, 'apply() must register a skill')
assert.equal(registered.name, 'auto-proxy')
assert.ok(registered.description.length > 20, 'skill needs a routing description')
assert.equal(registered.invocation.modelInvocable, true)
assert.equal(registered.invocation.userInvocable, true)
assert.ok(registered.content.includes('proxy-guard.mjs'), 'skill body must name the helper')
assert.ok(!registered.content.startsWith('---'), 'frontmatter must be stripped from body')
assert.equal(registered.resourceBase.kind, 'directory')
const skillDir = registered.resourceBase.path
for (const file of ['proxy-guard.mjs', 'config.json']) {
  assert.ok(existsSync(path.join(skillDir, file)), `${file} must exist beside the skill body`)
}
const config = JSON.parse(readFileSync(path.join(skillDir, 'config.json'), 'utf8'))
assert.ok(Array.isArray(config.proxyCandidates) && config.proxyCandidates.length > 0)
assert.ok(config.targets && config.targets.github)
for (const dispose of disposers) dispose()
console.log(`plugin registration check OK: skill=${registered.name} bodyChars=${registered.content.length}`)
