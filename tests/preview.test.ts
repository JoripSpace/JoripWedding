import test from 'node:test'
import assert from 'node:assert/strict'
import app from '../cms/extensions/preview.ts'
import { memoryD1 } from './support/sqlite.ts'
import { midnight } from '../cms/extensions/preview-config.ts'
import { ASSETS } from '../frontend/generated.ts'

const solve = (question: string) => String(question.match(/\d+/g)!.map(Number).reduce((a, b) => a + b, 0))

test('체험판: 참석 여부·방명록 접수, 읽기 전용 관리자, 자정 삭제', async () => {
  const { db, sqlite, close } = memoryD1(true)
  const env = { DB: db, SESSION_HASH_SALT: crypto.randomUUID(), DATA_ENCRYPTION_KEY: crypto.randomUUID() }
  const ctx = { waitUntil() {} }
  const origin = 'https://example.test'
  let cookie = ''
  const call = (path: string, body?: unknown) => app.request(origin + path, { method: body ? 'POST' : 'GET', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' }, env, ctx)
  const count = (sql: string) => (sqlite.prepare(sql).get() as { n: number }).n
  try {
    const login = await call('/admin', {})
    assert.equal(login.status, 303)
    cookie = login.headers.get('set-cookie')!.split(';')[0]
    assert.equal((sqlite.prepare('SELECT role FROM admin_accounts').get() as { role: string }).role, 'viewer')
    assert.equal((await call('/api/admin/modules')).status, 404)
    // 공개 페이지가 쓰는 사진·음악·스크립트는 체험판에서도 모두 열려야 한다
    for (const path of Object.keys(ASSETS)) assert.equal((await call(path)).status, 200, path)

    const { data } = await (await call('/api/cms/v1/forms/rsvp')).json()
    assert.ok(data.fields.every((field: { type: string }) => field.type === 'select'))
    const r = await call('/api/cms/v1/forms/rsvp/submissions', { version: data.version, consent: true, values: Object.fromEntries(data.fields.map((f: { key: string; options: string[] }) => [f.key, f.options[0]])) })
    assert.equal(r.status, 201)
    const { id } = await r.json()
    assert.equal((await call('/admin/forms/submissions/' + id)).status, 200)

    const captcha = await (await call('/api/boards/guestbook/captcha')).json()
    const g = await call('/boards/guestbook/write', { title: '하객', guest_name: '하객', body: '축하합니다', excerpt: '축하합니다', password: crypto.randomUUID(), captcha_token: captcha.token, captcha_answer: solve(captcha.question) })
    assert.equal(g.status, 200)
    assert.equal((await call('/boards/accounts/write', { title: '계좌', guest_name: 'x', body: '바꿔치기', password: crypto.randomUUID() })).status, 404)

    for (const key of ['wedding', 'gallery', 'accounts', 'guestbook']) {
      assert.equal((await call('/api/cms/v1/boards/' + key + '/posts')).status, 200, key)
      assert.equal((await call('/admin/boards/' + key)).status, 200, key)
    }

    sqlite.exec('UPDATE form_submissions SET created_at=1')
    sqlite.exec("UPDATE posts SET created_at=1 WHERE board='guestbook' AND guest_password_hash IS NOT NULL")
    const reset = await app.request('https://joripspace-cron.internal/jobs/cleanup', { method: 'POST' }, env, ctx)
    assert.equal(reset.status, 200)
    assert.equal(count('SELECT count(*) n FROM form_submissions'), 0)
    assert.equal(count("SELECT count(*) n FROM posts WHERE board='guestbook'"), 2)
    assert.equal(midnight(Date.parse('2026-12-14T15:00:00Z')), Date.parse('2026-12-14T15:00:00Z'))
  } finally { close() }
})
