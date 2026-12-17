import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url))
const SKILL_DIR = path.join(PACKAGE_DIR, 'skill')

export const name = 'dsh-auto-proxy'
export const inject = ['skills']

function readSkill() {
  const raw = readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  let content = raw.trim()
  let description = 'Tests direct connectivity, starts a local proxy client when needed, and applies proxy environment variables to the current command only.'
  if (match) {
    content = raw.slice(match[0].length).trim()
    const found = /^description:\s*(.+)$/m.exec(match[1])
    if (found) {
      const value = found[1].trim()
      description = value.replace(/^(['"])([\s\S]*)\1$/, '$2')
    }
  }
  return { description, content }
}

export function apply(ctx) {
  const skill = readSkill()
  ctx.effect(() => ctx.skills.register({
    name: 'auto-proxy',
    description: skill.description,
    whenToUse: '当外网请求变慢或超时、需要更新插件或下载依赖，或用户要求自动判断并启用代理时。',
    source: 'bundled',
    resourceBase: { kind: 'directory', path: SKILL_DIR },
    invocation: { modelInvocable: true, userInvocable: true },
    content: skill.content,
  }))
}
