import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AGENT_NPX, AGENT_PACKAGE, AGENT_PACKAGE_NAME, AGENT_PACKAGE_VERSION } from './agent-package'

const root = join(__dirname, '..', '..', '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

describe('the pinned agent package', () => {
  it("is the SDK's own version", () => {
    expect(AGENT_PACKAGE_VERSION).toBe(JSON.parse(read('packages/sdk/package.json')).version)
    expect(AGENT_PACKAGE).toBe(`@veiled-markets/solana@${AGENT_PACKAGE_VERSION}`)
    expect(AGENT_NPX).toBe(`npx -y -p ${AGENT_PACKAGE} veiled-agent`)
  })

  it('every npx and global install line in the docs carries that version', () => {
    for (const p of ['app/public/skill.md', 'README.md', 'docs/solana/submission/JUDGE_QA.md']) {
      const lines = read(p).split('\n').filter((l) => /(npx|npm install -g)[^`]*@veiled-markets\/solana/.test(l))
      expect(lines.length, p).toBeGreaterThan(0)
      for (const l of lines) expect(l, p).toContain(AGENT_PACKAGE)
      expect(read(p).includes(`${AGENT_PACKAGE_NAME} veiled-agent`), p).toBe(false)
    }
  })
})
