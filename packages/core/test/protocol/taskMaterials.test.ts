import { describe, expect, it } from 'vitest'
import { fixedControlPlaneOpenApi, sameTaskMaterials, taskInputs, taskResults } from '../../src/protocol/public'

const id = 'e13040fe-336e-40b0-ae12-3fe82977bb72'
const session = { name: 'reviewer', sessionId: id, token: 's'.repeat(43) }
const create = { to: 'agent://reviewer', instruction: 'Check requirements', requestId: id }
const finish = { id, session, report: 'Reviewed' }
const date = '2026-12-17T09:00:00Z'
const task = { ...create, id, senderId: id, recipientId: id, createdAt: date, updatedAt: date, expiresAt: date }
const project = { uri: 'device://test/projects/app', revision: 'tb-project-v1:' + 'a'.repeat(64), files: 2, bytes: 10 }
const ref = { uri: 'context://notes/spec.md', path: 'team/notes', sourceId: 'b'.repeat(64), version: 'v1' }
const inputs = Array.from({ length: 8 }, (_, i) => ({ ...ref, uri: ref.uri + i, sourceId: String(i).repeat(64) }))
const artifacts = [ref]

describe('task material references', () => {
  it('accepts distinct entries at one source with or without a verified project', () => {
    for (const uri of [undefined, project.uri]) {
      const input = { ...create, inputs, project: uri }
      expect(taskInputs.create.parse(input)).toEqual(input)
    }
    const receipt = { ...task, inputs, project, state: 'pending' }
    expect(taskResults.create.parse(receipt)).toEqual(receipt)
    const legacy = { reference: ref.uri, version: ref.version }
    expect(taskInputs.create.safeParse({ ...create, inputs, ...legacy }).success).toBe(false)
    expect(taskResults.get.safeParse({ ...task, state: 'pending', inputs, ...legacy }).success).toBe(false)
  })

  it('rejects malformed references, duplicate entries and collections outside 1–8 at both boundaries', () => {
    for (const refs of [
      null, ref, [], [...inputs, ref], [ref, ref], [ref, { ...ref, version: 'v2' }],
      [ref, { ...ref, sourceId: 'c'.repeat(64), path: 'other/notes' }], [ref, { ...ref, uri: ref.uri + '2' }],
      [{ ...ref, token: 'private' }], [{ ...ref, sourceId: 'F'.repeat(64) }],
      [{ ...ref, uri: 'context://notes' }], [{ ...ref, uri: 'tool://notes/read' }], [{ ...ref, version: '' }],
    ]) {
      expect(taskInputs.create.safeParse({ ...create, inputs: refs }).success).toBe(false)
      expect(taskInputs.complete.safeParse({ ...finish, artifacts: refs }).success).toBe(false)
      expect(taskResults.get.safeParse({ ...task, state: 'pending', inputs: refs }).success).toBe(false)
      expect(taskResults.get.safeParse({ ...task, state: 'completed', report: 'ok', claimantId: id, artifacts: refs }).success).toBe(false)
    }
  })

  it('allows artifacts only alongside a completion report', () => {
    expect(taskInputs.complete.parse({ ...finish, artifacts })).toEqual({ ...finish, artifacts })
    expect(taskInputs.decline.safeParse({ ...finish, artifacts }).success).toBe(false)
    expect(taskInputs.create.safeParse({ ...create, artifacts }).success).toBe(false)
    expect(taskInputs.complete.safeParse({ ...finish, inputs }).success).toBe(false)
    const completed = { ...task, inputs, state: 'completed', claimantId: id, report: finish.report, artifacts }
    expect(taskResults.complete.parse(completed)).toEqual(completed)
    expect(taskResults.get.safeParse({ ...completed, state: 'declined' }).success).toBe(false)
    expect(taskResults.get.safeParse({ ...task, state: 'pending', artifacts }).success).toBe(false)
    const schemas = fixedControlPlaneOpenApi.components.schemas
    expect(schemas.TaskFinishInput).toMatchObject({ properties: { artifacts: { minItems: 1, maxItems: 8 } } })
    expect(schemas.TaskDeclineInput).not.toHaveProperty('properties.artifacts')
  })

  it('compares all identities, versions and their order', () => {
    expect(sameTaskMaterials(inputs, [...inputs].reverse())).toBe(false)
    expect(sameTaskMaterials(inputs, inputs.slice(1))).toBe(false)
    expect(sameTaskMaterials(undefined, inputs)).toBe(false)
    for (const change of [{ uri: ref.uri + '2' }, { path: 'other/notes' }, { sourceId: 'c'.repeat(64) }, { version: 'v2' }]) {
      expect(sameTaskMaterials(artifacts, [{ ...ref, ...change }])).toBe(false)
    }
  })
})
