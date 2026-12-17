import { ChevronDown } from 'lucide-react'
import { useMemo, useState } from 'react'
import { type SchemaField, SchemaFields } from '@/components/SchemaFields'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { requiredKeys } from './resources'

type Json = Record<string, unknown>
function object(value: unknown): value is Json {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function typeName(field: unknown) {
  if (!object(field)) return '见契约'
  const types = Array.isArray(field.type) ? field.type : [field.type]
  return types.filter(type => typeof type === 'string').join(' / ') || '见契约'
}

// Project only simple scalars into the shared editor. Never let defaults,
// external references or widgets in an upstream schema supply hidden values.
function simpleFields(schema: Json): SchemaField[] | undefined {
  if (!object(schema.properties) || Object.keys(schema.properties).length > 12
    || ['allOf', 'anyOf', 'oneOf', '$ref', 'if', 'dependentSchemas'].some(key => key in schema)) return
  const required = requiredKeys(schema)
  const fields: SchemaField[] = []
  for (const [key, field] of Object.entries(schema.properties)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(key) || key in Object.prototype || !object(field)) return
    const { type, description } = field
    if (type !== 'string' && type !== 'number' && type !== 'integer' && type !== 'boolean') return
    const options = field.enum
    if (options !== undefined && (type !== 'string' || !Array.isArray(options) || !options.length || !options.every(v => typeof v === 'string'))) return
    fields.push({
      key, label: key + ' · ' + type, required: required.includes(key),
      ...(typeof description === 'string' ? { description } : {}),
      schema: { type, ...(Array.isArray(options) ? { enum: options } : {}) },
    })
  }
  if (fields.length && required.every(key => fields.some(field => field.key === key))) return fields
}

function formValues(fields: SchemaField[], input: string) {
  try {
    const value: unknown = JSON.parse(input)
    if (!object(value)) return
    for (const [name, raw] of Object.entries(value)) {
      const field = fields.find(item => item.key === name)
      if (!field || (field.schema?.type === 'integer' ? !Number.isInteger(raw) : typeof raw !== field.schema?.type)
        || (field.schema?.enum && !field.schema.enum.includes(raw as string))) return
    }
    return value
  } catch {
    return
  }
}

export function ToolArguments({ schema, input, onChange }: {
  input: string
  onChange: (value: string) => void
  schema: Json
}) {
  const [expanded, setExpanded] = useState(false)
  const [json, setJson] = useState(false)
  const fields = useMemo(() => simpleFields(schema), [schema])
  const values = fields && formValues(fields, input)
  const form = !json && fields && values
  const required = requiredKeys(schema)
  const properties = schema.properties
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h3 className="font-medium">查询参数</h3>
        {fields && (
          <Button
            className="h-9 rounded-md text-xs"
            disabled={!values}
            onClick={() => setJson(!json)}
            size="sm"
            variant="ghost"
          >
            {form ? 'JSON 编辑' : '表单编辑'}
          </Button>
        )}
      </div>
      {required.length > 0
        ? (
            <p className="text-xs text-muted-foreground">
              必填
              {' '}
              {required.map(key => key + '（' + typeName(object(properties) ? properties[key] : undefined) + '）').join('、')}
            </p>
          )
        : <p className="text-xs text-muted-foreground">未声明顶层必填参数。</p>}
      {form
        ? (
            <SchemaFields
              fields={fields}
              idPrefix="workspace-query"
              onChange={next => onChange(JSON.stringify(next, null, 2))}
              value={values}
            />
          )
        : (
            <>
              <Label className="text-sm" htmlFor="workspace-tool-args">参数 JSON</Label>
              <Textarea
                autoComplete="off"
                className="min-h-20 rounded-lg font-mono"
                id="workspace-tool-args"
                maxLength={65536}
                onChange={event => onChange(event.target.value)}
                spellCheck={false}
                value={input}
              />
              {fields && !values && <p className="text-xs text-muted-foreground">请先检查字段和类型，避免切换表单时丢失参数。</p>}
            </>
          )}
      <Button
        aria-expanded={expanded}
        className="h-9 rounded-md px-1 text-xs text-muted-foreground"
        onClick={() => setExpanded(!expanded)}
        size="sm"
        variant="ghost"
      >
        {expanded ? '收起输入契约' : '查看输入契约'}
        <ChevronDown className={expanded ? 'rotate-180' : ''} />
      </Button>
      {expanded && <pre className="max-h-52 overflow-y-auto rounded-md bg-muted/50 p-3 text-xs leading-5 whitespace-pre-wrap [overflow-wrap:anywhere]">{JSON.stringify(schema, null, 2)}</pre>}
      <p className="text-xs text-muted-foreground">参数将发送给该工具，请勿填入凭据。</p>
    </>
  )
}
