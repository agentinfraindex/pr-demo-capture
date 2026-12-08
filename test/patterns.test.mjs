import test from 'node:test'
import assert from 'node:assert/strict'
import { compileRules, findMatches, scrub } from '../src/redact.mjs'

// Each input is fabricated for this test.
const samples = {
  openai: 'sk-test-only-example123',
  anthropic: 'sk-ant-fake-example123',
  github: ['ghp_', 'gho_', 'github_pat_'].map(prefix => prefix + 'FAKEexample12345'),
  aws: 'AKIA' + 'X'.repeat(16),
  slack: ['a', 'b', 'p', 'r'].map(letter => 'xox' + letter + '-000-fake-test'),
  stripe: ['sk_live_', 'pk_live_', 'rk_live_'].map(prefix => prefix + 'fake123456'),
  google: 'AIza' + 'FakeOnly'.repeat(5),
  jwt: 'eyJtestHeader.eyJtestPayload.testSignature',
  bearer: 'Bearer fake.sample',
  email: 'example@example.invalid',
  'private-ip': ['10.1.2.3', '172.16.0.1', '172.31.2.3', '192.168.0.1', '127.0.0.1'],
  'long-token': ['abcd'.repeat(8), 'Ab3/'.repeat(8)],
  assignment: [
    'API_KEY=abc12345xyz', 'token: "s3cr3t"', 'password=Hunter2!x', 'secrets: "public"',
    "DB_PASSWORD='test value'", 'api-key=abcDefgh', 'API keys: 12345678', 'passwd=ABCDEFGh',
    ...[...'_-+/=.'].map(symbol => 'SERVICE_SECRET=abc' + symbol + 'defg')
  ]
}
const rules = compileRules()
for (const [name, values] of Object.entries(samples)) {
  test('detects ' + name, () => {
    for (const text of [values].flat()) {
      assert.deepEqual(findMatches(text, rules), [{ name, start: 0, end: text.length }])
    }
  })
}
test('normal prose, UI labels, public IPs and short references stay visible', () => {
  assert.deepEqual(findMatches('Review the password settings. Release notes for change 7abcdf · 8.8.8.8 / 172.32.0.1', rules), [])
})
test('assignment leaves prose and values below the length thresholds visible', () => {
  for (const text of [
    'Sandbox secrets: how each sandbox delivers credentials', 'Token: Abc', 'password: required',
    'token: Required', 'token: REQUIRED', 'token: required later2', 'token: abc1234',
    'token: "s3cr3"', "token: 'abc12'", 'password: "unclosed123'
  ]) assert.deepEqual(findMatches(text, rules), [], text)
})
test('merges overlaps and scrubs custom matches', () => {
  const custom = compileRules([{ name: 'ticket', regex: 'DEMO-[0-9]+' }])
  assert.equal(scrub('token: ' + samples.openai + ' for DEMO-12', custom), '[redacted] for [redacted]')
})
