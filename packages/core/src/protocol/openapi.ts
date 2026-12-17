/** OpenAPI 3.1 artifact，组件 schema 直接由固定控制面的 Zod 真源生成。 */
import { z } from 'zod'
import {
  deviceOperationClaimRequestSchema,
  deviceOperationClaimResponseSchema,
  deviceOperationCompleteRequestSchema,
  deviceOperationDetailSchema,
  deviceOperationIdentityRequestSchema,
  deviceOperationListRequestSchema,
  deviceOperationListResponseSchema,
  deviceOperationRenewRequestSchema,
  deviceOperationRenewResponseSchema,
  deviceOperationSummarySchema,
  feedbackDetailSchema,
  feedbackListSchema,
  feedbackRemoveResponseSchema,
  feedbackSubmitRequestSchema,
  feedbackSubmitResponseSchema,
  feedbackViewSchema,
  feedbackVoteRequestSchema,
  healthResponseSchema,
  helpJsonSchema,
  livenessResponseSchema,
  nodeInputSchema,
  oauthAuthorizeRequestSchema,
  oauthAuthorizeResponseSchema,
  readinessResponseSchema,
  registryNodeSchema,
  tbErrorBodySchema,
  toolSearchPageSchema,
  toolSearchRelevanceSchema,
  toolSearchRequestSchema,
  toolSearchSourceResultSchema,
  toolSearchSourceSchema,
  treeJsonSchema,
} from './wire'
import { workspaceDocumentSchema, workspaceMaterialSchema, workspaceMaterialTarget, workspaceToolInputs, workspaceToolResults } from './workspaceTransfer'
import { agentInputs, agentResults, projectReviewSchema, taskInputs, taskResults } from './collaborationWire'
import { workspaceLinkChangeSchema, workspaceLinksInput, workspaceLinksSchema } from './workspaceLinks'
import { nameSuggestionInputSchema, nameSuggestionSchema } from './nameSuggestionWire'
import { workspaceInputs, workspaceResults, workspaceTarget } from './workspace'
import { discoverInputSchema, discoverResultSchema } from './discoverWire'
import { pairingInputs, pairingResults } from './pairingWire'

type JsonObject = Record<string, unknown>

const schemaRegistry = z.registry<{ id: string }>()
const schemas = {
  AgentCloseResult: agentResults.close,
  AgentListInput: agentInputs.list,
  AgentListResult: agentResults.list,
  AgentOpenInput: agentInputs.open,
  AgentProfile: agentResults.register,
  AgentRegisterInput: agentInputs.register,
  AgentSession: agentResults.open,
  AgentTask: taskResults.create,
  DeviceOperationClaimRequest: deviceOperationClaimRequestSchema,
  DeviceOperationClaimResponse: deviceOperationClaimResponseSchema,
  DeviceOperationCompleteRequest: deviceOperationCompleteRequestSchema,
  DeviceOperationDetail: deviceOperationDetailSchema,
  DeviceOperationIdentityRequest: deviceOperationIdentityRequestSchema,
  DeviceOperationListRequest: deviceOperationListRequestSchema,
  DeviceOperationListResponse: deviceOperationListResponseSchema,
  DeviceOperationRenewRequest: deviceOperationRenewRequestSchema,
  DeviceOperationRenewResponse: deviceOperationRenewResponseSchema,
  DeviceOperationSummary: deviceOperationSummarySchema,
  DiscoverInput: discoverInputSchema,
  DiscoverResult: discoverResultSchema,
  Error: tbErrorBodySchema,
  FeedbackDetail: feedbackDetailSchema,
  FeedbackList: feedbackListSchema,
  FeedbackRemoveResponse: feedbackRemoveResponseSchema,
  FeedbackSubmitRequest: feedbackSubmitRequestSchema,
  FeedbackSubmitResponse: feedbackSubmitResponseSchema,
  FeedbackView: feedbackViewSchema,
  FeedbackVoteRequest: feedbackVoteRequestSchema,
  Health: healthResponseSchema,
  Help: helpJsonSchema,
  Liveness: livenessResponseSchema,
  NameSuggestionInput: nameSuggestionInputSchema,
  NameSuggestion: nameSuggestionSchema,
  NodeInput: nodeInputSchema,
  OAuthAuthorizeRequest: oauthAuthorizeRequestSchema,
  OAuthAuthorizeResponse: oauthAuthorizeResponseSchema,
  DeviceInviteInput: pairingInputs.invite,
  DeviceInviteResult: pairingResults.invite,
  PairingDecisionInput: pairingInputs.approve,
  PairingDenialInput: pairingInputs.deny,
  PairingInspectInput: pairingInputs.inspect,
  PairingPollInput: pairingInputs.poll,
  PairingPollResult: pairingResults.poll,
  PairingReview: pairingResults.inspect,
  PairingStartInput: pairingInputs.start,
  PairingStartResult: pairingResults.start,
  ProjectReview: projectReviewSchema,
  Readiness: readinessResponseSchema,
  RegistryNode: registryNodeSchema,
  SearchRelevance: toolSearchRelevanceSchema,
  SearchRequest: toolSearchRequestSchema,
  SearchResponse: toolSearchPageSchema,
  SearchSource: toolSearchSourceSchema,
  SearchSourceResult: toolSearchSourceResultSchema,
  SessionProof: agentInputs.heartbeat,
  TaskClaimInput: taskInputs.claim,
  TaskCreateInput: taskInputs.create,
  TaskFinishInput: taskInputs.complete,
  TaskDeclineInput: taskInputs.decline,
  TaskIdentity: taskInputs.get,
  TaskListInput: taskInputs.list,
  TaskListResult: taskResults.list,
  TaskReviewInput: taskInputs.review,
  TaskReviewResult: taskResults.review,
  TaskWorkInput: taskInputs.work,
  TaskWorkChange: taskInputs.organize,
  TaskWorkSnapshot: taskResults.work,
  TaskWatchInput: taskInputs.watch,
  TaskWatchResult: taskResults.watch,
  Tree: treeJsonSchema,
  WorkspaceLinksInput: workspaceLinksInput,
  WorkspaceLinkChange: workspaceLinkChangeSchema,
  WorkspaceLinks: workspaceLinksSchema,
  WorkspaceSelection: workspaceToolInputs.resolve,
  WorkspaceToolInfo: workspaceToolResults.resolve,
  WorkspaceToolCall: workspaceToolInputs.call,
  WorkspaceToolOutput: workspaceToolResults.call,
  WorkspaceMaterialTarget: workspaceMaterialTarget,
  WorkspaceMaterial: workspaceMaterialSchema,
  WorkspaceDocument: workspaceDocumentSchema,
  WorkspaceGrepInput: workspaceInputs.grep,
  WorkspaceGrepResult: workspaceResults.grep,
  WorkspaceInfoInput: workspaceInputs.info,
  WorkspaceInfoResult: workspaceResults.info,
  WorkspaceListInput: workspaceInputs.list,
  WorkspaceListResult: workspaceResults.list,
  WorkspaceReadInput: workspaceInputs.read,
  WorkspaceReadResult: workspaceResults.read,
} as const

for (const [id, schema] of Object.entries(schemas)) schemaRegistry.add(schema, { id })

/**
 * Zod registry 的跨 schema `$ref` 使用 registry id；嵌入 OpenAPI components 时把它
 * 改写成标准 component ref，并移除每个 component 重复的 `$schema` 声明。
 */
function asOpenApiSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(asOpenApiSchema)
  if (value === null || typeof value !== 'object') return value
  const out: JsonObject = {}
  for (const [key, entry] of Object.entries(value)) {
    if (key === '$schema') continue
    if (key === '$ref' && typeof entry === 'string' && !entry.startsWith('#/')) {
      out[key] = `#/components/schemas/${entry}`
    } else {
      out[key] = asOpenApiSchema(entry)
    }
  }
  return out
}

const generated = z.toJSONSchema(schemaRegistry) as { schemas: Record<string, unknown> }
const componentSchemas = Object.fromEntries(
  Object.entries(generated.schemas).map(([name, schema]) => [name, asOpenApiSchema(schema)]),
)

const jsonContent = (schema: string): JsonObject => ({
  'application/json': { schema: { $ref: `#/components/schemas/${schema}` } },
})
const jsonResponse = (description: string, schema: string): JsonObject => ({
  description,
  content: jsonContent(schema),
})
const errorResponses: JsonObject = {
  400: jsonResponse('Invalid request', 'Error'),
  401: jsonResponse('Unauthenticated', 'Error'),
  403: jsonResponse('Permission denied', 'Error'),
  404: jsonResponse('Not found or not visible', 'Error'),
  409: jsonResponse('Conflict', 'Error'),
  429: jsonResponse('Rate limited', 'Error'),
  500: jsonResponse('Internal error', 'Error'),
  503: jsonResponse('Unavailable', 'Error'),
}
const bearerSecurity = [{ bearerAuth: [] }]
const collaborationPost = (operationId: string, input: keyof typeof schemas, output: keyof typeof schemas, description: string) => ({
  post: {
    operationId,
    security: bearerSecurity,
    requestBody: { required: true, content: jsonContent(input) },
    responses: { 200: jsonResponse(description, output), ...errorResponses },
  },
})
const pathParameter = {
  in: 'path',
  name: 'path',
  required: true,
  description: 'Slash-delimited Tool Bridge tree path; each segment is URL encoded.',
  schema: { type: 'string' },
}
const workspacePost = (action: 'Info' | 'Read' | 'List' | 'Grep', description: string) => ({
  post: {
    operationId: 'workspace' + action,
    security: bearerSecurity,
    parameters: Object.entries(workspaceTarget.shape).map(([name, field]) => ({
      in: 'path', name, required: true, schema: asOpenApiSchema(z.toJSONSchema(field)),
    })),
    requestBody: { required: true, content: jsonContent(`Workspace${action}Input`) },
    responses: { 200: jsonResponse(description, `Workspace${action}Result`), ...errorResponses },
  },
})

/**
 * 固定控制面的可发布 OpenAPI 3.1 artifact。动态 HTBP invoke 只记录 transport 形态：
 * commandPath 是完整路径，body 是裸 arguments，响应按 Accept 协商，不能由静态生成器
 * 为每个运行时工具穷举。
 */
export const fixedControlPlaneOpenApi = {
  openapi: '3.1.0',
  info: {
    title: 'Tool Bridge fixed control plane',
    version: '1.0.0',
  },
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer' },
    },
    schemas: componentSchemas,
  },
  paths: {
    '/healthz': {
      get: {
        operationId: 'getHealth',
        security: [],
        responses: { 200: jsonResponse('Deployment health', 'Health') },
      },
    },
    '/livez': {
      get: {
        operationId: 'getLiveness',
        security: [],
        responses: { 200: jsonResponse('Process liveness', 'Liveness') },
      },
    },
    '/readyz': {
      get: {
        operationId: 'getReadiness',
        security: [],
        responses: {
          200: jsonResponse('Ready', 'Readiness'),
          503: jsonResponse('Not ready', 'Readiness'),
        },
      },
    },
    '/~help': {
      get: {
        operationId: 'getRootHelp',
        security: bearerSecurity,
        parameters: [{
          in: 'query',
          name: 'schemas',
          schema: { type: 'string', enum: ['1'] },
        }],
        responses: { 200: jsonResponse('Root HTBP help', 'Help'), ...errorResponses },
      },
    },
    '/{path}/~help': {
      get: {
        'operationId': 'getHelp',
        'security': bearerSecurity,
        'parameters': [pathParameter, {
          in: 'query',
          name: 'schemas',
          schema: { type: 'string', enum: ['1'] },
        }],
        'responses': { 200: jsonResponse('HTBP help', 'Help'), ...errorResponses },
        'x-tool-bridge-greedy-path': true,
      },
    },
    '/~tree': {
      get: {
        operationId: 'getRootTree',
        security: bearerSecurity,
        parameters: [{ in: 'query', name: 'depth', schema: { type: 'integer', minimum: 1, maximum: 8 } }],
        responses: { 200: jsonResponse('Root tree', 'Tree'), ...errorResponses },
      },
    },
    '/{path}/~tree': {
      get: {
        'operationId': 'getTree',
        'security': bearerSecurity,
        'parameters': [pathParameter, {
          in: 'query',
          name: 'depth',
          schema: { type: 'integer', minimum: 1, maximum: 8 },
        }],
        'responses': { 200: jsonResponse('Subtree', 'Tree'), ...errorResponses },
        'x-tool-bridge-greedy-path': true,
      },
    },
    '/~agents/register': collaborationPost('registerAgent', 'AgentRegisterInput', 'AgentProfile', 'Registered agent profile'),
    '/~agents/list': collaborationPost('listAgents', 'AgentListInput', 'AgentListResult', 'Visible agents and public session addresses'),
    '/~agents/open': collaborationPost('openAgentSession', 'AgentOpenInput', 'AgentSession', 'Private session proof and expiry'),
    '/~agents/heartbeat': collaborationPost('renewAgentSession', 'SessionProof', 'AgentSession', 'Renewed private session'),
    '/~agents/close': collaborationPost('closeAgentSession', 'SessionProof', 'AgentCloseResult', 'Closed agent session'),
    '/~tasks/create': collaborationPost('createTask', 'TaskCreateInput', 'AgentTask', 'New or previously accepted task for this request ID'),
    '/~tasks/work': collaborationPost('getWorkSnapshot', 'TaskWorkInput', 'TaskWorkSnapshot', 'Private follow-up for tasks sent by this login. Missing permissions hide old entries.'),
    '/~tasks/organize': collaborationPost('organizeWork', 'TaskWorkChange', 'TaskWorkSnapshot', 'Track, review or untrack sent tasks. clearUnavailable only forgets hidden follow-ups after checking all visible IDs. Requires the latest revision and leaves worker reports unchanged.'),
    '/~tasks/list': collaborationPost('listTasks', 'TaskListInput', 'TaskListResult', 'Inbox or sent tasks'),
    '/~tasks/watch': collaborationPost('watchTasks', 'TaskWatchInput', 'TaskWatchResult', 'Pending task IDs and inbox snapshot cursor. Does not claim tasks.'),
    '/~tasks/get': collaborationPost('getTask', 'TaskIdentity', 'AgentTask', 'Current task'),
    '/~tasks/cancel': collaborationPost('cancelTask', 'TaskIdentity', 'AgentTask', 'Cancelled pending task'),
    '/~tasks/claim': collaborationPost('claimTask', 'TaskClaimInput', 'AgentTask', 'Task claimed by this session'),
    '/~tasks/review': collaborationPost('reviewTask', 'TaskReviewInput', 'TaskReviewResult', 'Check or read the claimed task’s project at its verified revision'),
    '/~workspace/links/list': collaborationPost('listWorkspaceLinks', 'WorkspaceLinksInput', 'WorkspaceLinks', 'Private material links across this login'),
    '/~workspace/links/change': collaborationPost('changeWorkspaceLink', 'WorkspaceLinkChange', 'WorkspaceLinks', 'Record an explicit change after validating the current revision'),
    '/~workspace/tools/resolve': collaborationPost('resolveWorkspaceTool', 'WorkspaceSelection', 'WorkspaceToolInfo', 'Inspect an exact read-only tool at its current source'),
    '/~workspace/tools/call': collaborationPost('callWorkspaceTool', 'WorkspaceToolCall', 'WorkspaceToolOutput', 'Run the selected read-only command after rechecking its source'),
    '/~workspace/materials/resolve': collaborationPost('resolveWorkspaceMaterial', 'WorkspaceMaterialTarget', 'WorkspaceMaterial', 'Resolve an exact Context entry to a source and version'),
    '/~workspace/materials/open': collaborationPost('openWorkspaceMaterial', 'WorkspaceMaterial', 'WorkspaceDocument', 'Read the inline text if the source and current version still match'),
    '/~workspace/device/{deviceId}/projects/{name}/info': workspacePost('Info', 'Inspect the approved project binding for this recipient'),
    '/~workspace/device/{deviceId}/projects/{name}/list': workspacePost('List', 'List a live directory. Continue with its listingVersion and nextOffset.'),
    '/~workspace/device/{deviceId}/projects/{name}/read': workspacePost('Read', 'Read a file or one-based line range. An absent offset indicates the whole file.'),
    '/~workspace/device/{deviceId}/projects/{name}/grep': workspacePost('Grep', 'Search the live project. Continue using nextOffset with the same query.'),
    '/~tasks/complete': collaborationPost('completeTask', 'TaskFinishInput', 'AgentTask', 'Completed task with report'),
    '/~tasks/decline': collaborationPost('declineTask', 'TaskDeclineInput', 'AgentTask', 'Declined task with reason'),
    '/~assistant/name': {
      post: {
        operationId: 'suggestName',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('NameSuggestionInput') },
        responses: { 200: jsonResponse('Resource name preview', 'NameSuggestion'), ...errorResponses },
      },
    },
    '/~discover': {
      post: {
        operationId: 'discover',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('DiscoverInput') },
        responses: { 200: jsonResponse('Visible resource matches', 'DiscoverResult'), ...errorResponses },
      },
    },
    '/~search': {
      post: {
        operationId: 'searchTools',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('SearchRequest') },
        responses: { 200: jsonResponse('Visible tool page', 'SearchResponse'), ...errorResponses },
      },
    },
    '/{path}/~authorize': {
      post: {
        'operationId': 'startOAuthAuthorization',
        'security': bearerSecurity,
        'parameters': [pathParameter],
        'requestBody': { required: false, content: jsonContent('OAuthAuthorizeRequest') },
        'responses': {
          200: jsonResponse('Authorization status or redirect', 'OAuthAuthorizeResponse'),
          ...errorResponses,
        },
        'x-tool-bridge-greedy-path': true,
      },
    },
    '/{path}/~register': {
      post: {
        'operationId': 'registerNode',
        'security': bearerSecurity,
        'parameters': [pathParameter],
        'requestBody': { required: true, content: jsonContent('NodeInput') },
        'responses': {
          200: jsonResponse('Registered node', 'RegistryNode'),
          ...errorResponses,
        },
        'x-tool-bridge-greedy-path': true,
      },
    },
    '/{path}/~feedback': {
      get: {
        'operationId': 'listFeedback',
        'security': bearerSecurity,
        'parameters': [pathParameter, {
          in: 'query',
          name: 'hidden',
          schema: { type: 'string', enum: ['1'] },
        }],
        'responses': { 200: jsonResponse('Feedback list', 'FeedbackList'), ...errorResponses },
        'x-tool-bridge-greedy-path': true,
      },
      post: {
        'operationId': 'submitFeedback',
        'security': bearerSecurity,
        'parameters': [pathParameter],
        'requestBody': { required: true, content: jsonContent('FeedbackSubmitRequest') },
        'responses': {
          200: jsonResponse('Submitted feedback', 'FeedbackSubmitResponse'),
          ...errorResponses,
        },
        'x-tool-bridge-greedy-path': true,
      },
    },
    '/{path}/~feedback/{id}': {
      get: {
        'operationId': 'getFeedback',
        'security': bearerSecurity,
        'parameters': [pathParameter, { in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        'responses': { 200: jsonResponse('Feedback detail', 'FeedbackDetail'), ...errorResponses },
        'x-tool-bridge-greedy-path': true,
      },
      post: {
        'operationId': 'voteFeedback',
        'security': bearerSecurity,
        'parameters': [pathParameter, { in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        'requestBody': { required: true, content: jsonContent('FeedbackVoteRequest') },
        'responses': { 200: jsonResponse('Updated feedback', 'FeedbackView'), ...errorResponses },
        'x-tool-bridge-greedy-path': true,
      },
      delete: {
        'operationId': 'removeFeedback',
        'security': bearerSecurity,
        'parameters': [pathParameter, { in: 'path', name: 'id', required: true, schema: { type: 'string' } }],
        'responses': {
          200: jsonResponse('Feedback removed', 'FeedbackRemoveResponse'),
          ...errorResponses,
        },
        'x-tool-bridge-greedy-path': true,
      },
    },
    '/~device/pair/invite': {
      post: {
        operationId: 'pairInvite',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('DeviceInviteInput') },
        responses: { 200: jsonResponse('Pre-approved single-use device invitation', 'DeviceInviteResult'), ...errorResponses },
      },
    },
    '/~device/pair/start': {
      post: {
        operationId: 'pairStart',
        security: [],
        requestBody: { required: true, content: jsonContent('PairingStartInput') },
        responses: { 200: jsonResponse('Device pairing request with a private polling code', 'PairingStartResult'), ...errorResponses },
      },
    },
    '/~device/pair/poll': {
      post: {
        operationId: 'pairPoll',
        security: [],
        requestBody: { required: true, content: jsonContent('PairingPollInput') },
        responses: { 200: jsonResponse('Pairing state or a one-time device credential', 'PairingPollResult'), ...errorResponses },
      },
    },
    '/~device/pair/inspect': {
      post: {
        operationId: 'pairInspect',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('PairingInspectInput') },
        responses: { 200: jsonResponse('Device registration request to review', 'PairingReview'), ...errorResponses },
      },
    },
    '/~device/pair/approve': {
      post: {
        operationId: 'pairApprove',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('PairingDecisionInput') },
        responses: { 200: jsonResponse('Approved device registration request', 'PairingReview'), ...errorResponses },
      },
    },
    '/~device/pair/deny': {
      post: {
        operationId: 'pairDeny',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('PairingDenialInput') },
        responses: { 200: jsonResponse('Denied device registration request', 'PairingReview'), ...errorResponses },
      },
    },
    '/~device/operations/get': {
      post: {
        operationId: 'getDeviceOperation',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('DeviceOperationIdentityRequest') },
        responses: { 200: jsonResponse('Device operation detail', 'DeviceOperationDetail'), ...errorResponses },
      },
    },
    '/~device/operations/list': {
      post: {
        operationId: 'listDeviceOperations',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('DeviceOperationListRequest') },
        responses: { 200: jsonResponse('Visible device operation page', 'DeviceOperationListResponse'), ...errorResponses },
      },
    },
    '/~device/operations/cancel': {
      post: {
        operationId: 'cancelDeviceOperation',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('DeviceOperationIdentityRequest') },
        responses: { 200: jsonResponse('Cancelled or cancellation-requested operation', 'DeviceOperationDetail'), ...errorResponses },
      },
    },
    '/~device/mailbox/claim': {
      post: {
        operationId: 'claimDeviceOperation',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('DeviceOperationClaimRequest') },
        responses: { 200: jsonResponse('Claimed operation or next scan cursor', 'DeviceOperationClaimResponse'), ...errorResponses },
      },
    },
    '/~device/mailbox/renew': {
      post: {
        operationId: 'renewDeviceOperation',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('DeviceOperationRenewRequest') },
        responses: { 200: jsonResponse('Renewed operation lease', 'DeviceOperationRenewResponse'), ...errorResponses },
      },
    },
    '/~device/mailbox/complete': {
      post: {
        operationId: 'completeDeviceOperation',
        security: bearerSecurity,
        requestBody: { required: true, content: jsonContent('DeviceOperationCompleteRequest') },
        responses: { 200: jsonResponse('Terminal device operation', 'DeviceOperationDetail'), ...errorResponses },
      },
    },
    '/{commandPath}': {
      post: {
        'operationId': 'invoke',
        'security': bearerSecurity,
        'parameters': [
          {
            in: 'path',
            name: 'commandPath',
            required: true,
            schema: { type: 'string' },
            description: 'Complete HTBP command path, including the command/tool leaf.',
          },
          {
            in: 'query',
            name: 'ttlSeconds',
            schema: { type: 'integer', minimum: 1 },
            description: 'Mailbox operation TTL; used only when ~delivery can enqueue.',
          },
          {
            in: 'header',
            name: 'x-tb-idempotency-key',
            schema: { type: 'string', minLength: 1, maxLength: 255 },
            description: 'Mailbox retry key; used only when ~delivery can enqueue.',
          },
        ],
        'requestBody': {
          required: true,
          description: 'Raw command arguments plus the reserved optional ~delivery control.',
          content: { 'application/json': { schema: {} } },
        },
        'responses': {
          200: {
            description: 'Raw JSON or Markdown according to Accept.',
            content: {
              'application/json': { schema: {} },
              'text/markdown': { schema: { type: 'string' } },
            },
          },
          202: jsonResponse('Durably accepted device operation', 'DeviceOperationDetail'),
          ...errorResponses,
        },
        'x-tool-bridge-greedy-path': true,
      },
    },
  },
} as const

export type FixedControlPlaneOpenApi = typeof fixedControlPlaneOpenApi
