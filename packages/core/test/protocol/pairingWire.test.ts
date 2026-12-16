import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  fixedControlPlaneOpenApi, PAIRING_CODE_ALPHABET, type PairingDecisionInput, pairingInputs,
  type PairingInspectInput, type PairingPollInput, type PairingPollResult, pairingResults,
  type PairingReview, type PairingStartInput, type PairingStartResult, samePairingAccess,
} from '../../src/protocol/public'

const requestId = 'ad34284a-93eb-4778-99c3-f4cee13e0208'
const userCode = 'M7KF-W2QP'
const deviceCode = 'x'.repeat(43)
const deviceId = 'mac-02'

describe('device pairing wire', () => {
  it('accepts only explicit, bounded and displayable device grants', () => {
    const access = { runAs: 'root' as const, shell: { allow: ['*'] }, fs: { roots: ['/srv/代码'], readOnly: true } }
    expect(pairingInputs.start.parse({ deviceId, access })).toEqual({ deviceId, access })
    expect(pairingInputs.approve.parse({ userCode, requestId, access })).toMatchObject({ access })
    expect(pairingInputs.deny.safeParse({ userCode, requestId, access }).success).toBe(false)
    expect(samePairingAccess(access, { fs: access.fs, shell: access.shell, runAs: 'root' })).toBe(true)
    expect(samePairingAccess(access, { ...access, runAs: 'user' })).toBe(false)
    expect(samePairingAccess(access, undefined)).toBe(false)
    for (const invalid of [
      {}, { runAs: 'root' }, { shell: access.shell }, { ...access, runAs: 'admin' },
      { ...access, fs: { roots: ['/srv'] } }, { ...access, nodes: [] },
      ...[[], ['*', 'ls'], ['id', 'id'], ['git status'], ['a\nb'], ['a\u202E'], ['x'.repeat(129)]]
        .map(allow => ({ ...access, shell: { allow } })),
      ...[[], ['/'], ['.'], ['/srv/../etc'], ['/a/./b'], ['/srv/a', '/home/a'], ['/a\u001B'], ['/x\u202E'], ['/srv//dir']]
        .map(roots => ({ ...access, fs: { roots, readOnly: false } })),
    ]) {
      expect(pairingInputs.start.safeParse({ deviceId, access: invalid }).success).toBe(false)
    }
  })

  it('keeps portable SDK types in sync with both sides of the wire', () => {
    expectTypeOf(pairingInputs.start.parse).returns.toEqualTypeOf<PairingStartInput>()
    expectTypeOf(pairingInputs.poll.parse).returns.toEqualTypeOf<PairingPollInput>()
    expectTypeOf(pairingInputs.inspect.parse).returns.toEqualTypeOf<PairingInspectInput>()
    expectTypeOf(pairingInputs.approve.parse).returns.toEqualTypeOf<PairingDecisionInput>()
    expectTypeOf(pairingResults.start.parse).returns.toEqualTypeOf<PairingStartResult>()
    expectTypeOf(pairingResults.poll.parse).returns.toEqualTypeOf<PairingPollResult>()
    expectTypeOf(pairingResults.inspect.parse).returns.toEqualTypeOf<PairingReview>()
  })

  it('bounds the device ID and optional lease, without accepting privilege or identity overrides', () => {
    expect(pairingInputs.start.parse({ deviceId })).toEqual({ deviceId })
    for (const ttlSeconds of [60, 86_400]) {
      expect(pairingInputs.start.parse({ deviceId, ttlSeconds })).toEqual({ deviceId, ttlSeconds })
    }
    for (const ttlSeconds of [0, 59, 60.5, 86_401, '60', null]) {
      expect(pairingInputs.start.safeParse({ deviceId, ttlSeconds }).success).toBe(false)
    }
    for (const id of ['Mac', '', '.mac', 'a/b', 'x'.repeat(64)]) {
      expect(pairingInputs.start.safeParse({ deviceId: id }).success).toBe(false)
    }
    expect(pairingInputs.start.safeParse({ deviceId, scopes: [] }).success).toBe(false)
    expect(pairingInputs.approve.safeParse({ deviceId, userCode, requestId }).success).toBe(false)
  })

  it('normalizes typed codes, pins decisions to an inspected request and keeps codes separate', () => {
    expect(new Set(PAIRING_CODE_ALPHABET).size).toBe(32)
    for (const code of [userCode, 'M7KFW2QP', 'm7kfw2qp', 'm7kf-W2Qp']) {
      expect(pairingInputs.inspect.parse({ userCode: code })).toEqual({ userCode })
      for (const schema of [pairingInputs.approve, pairingInputs.deny]) {
        expect(schema.parse({ userCode: code, requestId })).toEqual({ userCode, requestId })
        expect(schema.safeParse({ userCode: code }).success).toBe(false)
      }
    }
    for (const code of [deviceCode, 'abcd-IO01', 'ABC-D2345', 'M7KF--W2QP']) {
      expect(pairingInputs.inspect.safeParse({ userCode: code }).success).toBe(false)
    }
    expect(pairingInputs.poll.parse({ deviceCode })).toEqual({ deviceCode })
    for (const code of [userCode, deviceCode.slice(1), deviceCode + 'x', ' '.repeat(43)]) {
      expect(pairingInputs.poll.safeParse({ deviceCode: code }).success).toBe(false)
    }
  })

  it('allows the issued state alone to carry the secret and requires a valid timestamp when set', () => {
    const issued = { status: 'issued', deviceId, keyId: requestId, secret: 'test_key' }
    expect(pairingResults.poll.parse(issued)).toEqual(issued)
    expect(pairingResults.poll.safeParse({ ...issued, expiresAt: 'never' }).success).toBe(false)
    expect(pairingResults.poll.safeParse({ ...issued, secret: '' }).success).toBe(false)
    expect(pairingResults.poll.safeParse({ status: 'pending' }).success).toBe(false)
    for (const status of ['denied', 'expired', 'consumed']) {
      expect(pairingResults.poll.parse({ ...issued, status })).toEqual({ status })
    }
  })

  it('publishes the pairing POST operations with the correct authentication split and component references', () => {
    for (const action of ['start', 'poll', 'invite', 'inspect', 'approve', 'deny'] as const) {
      const { post } = fixedControlPlaneOpenApi.paths[`/~device/pair/${action}`]
      expect(post.security).toEqual(['start', 'poll'].includes(action) ? [] : [{ bearerAuth: [] }])
      expect(post.requestBody.required).toBe(true)
      for (const [ref] of JSON.stringify(post).matchAll(/#\/components\/schemas\/\w+/g)) {
        expect(fixedControlPlaneOpenApi.components.schemas).toHaveProperty(ref.split('/').at(-1)!)
      }
    }
  })
})
