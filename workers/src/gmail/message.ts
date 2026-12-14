import { isMailSubject } from '../mailCommand/parseMailCommand.ts'
import { FetchFailure, record } from './response.ts'

function decode(data: unknown): string {
  if (typeof data !== 'string' || !data) throw new FetchFailure('mime')
  if (data.length > 16384) throw new FetchFailure('body_size')
  try {
    if (!/^[\w-]+={0,2}$/.test(data)) throw new Error()
    const base = data.replace(/-/g, '+').replace(/_/g, '/')
    const binary = atob(base)
    const canonical = btoa(binary)
    if (base !== canonical && base !== canonical.replace(/=+$/, '')) throw new Error()
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0))
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new FetchFailure('decode')
  }
}

function headers(value: unknown) {
  if (!Array.isArray(value)) throw new FetchFailure('structure')
  return value.map(item => {
    const { name, value } = record(item)
    if (typeof name !== 'string' || !/^[!-9;-~]+$/.test(name) || typeof value !== 'string') {
      throw new FetchFailure('structure')
    }
    return { name: name.toLowerCase(), value }
  })
}

export function extractMail(input: unknown, id: string) {
  const message = record(input)
  if (message.id !== id || 'error' in message) throw new FetchFailure('structure')
  const root = record(message.payload)
  const subjects = headers(root.headers).filter(h => h.name === 'subject')
  if (subjects.length !== 1 || !isMailSubject(subjects[0].value)) return null

  let count = 0
  let body: string | undefined
  function visit(input: unknown, depth: number) {
    if (++count > 32 || depth > 6) throw new FetchFailure('mime')
    const part = record(input)
    const content = record(part.body)
    const fields = headers(part.headers === undefined ? [] : part.headers)
    const types = fields.filter(h => h.name === 'content-type')
    const mime = typeof part.mimeType === 'string' ? part.mimeType.toLowerCase() : ''
    if ((part.filename !== undefined && part.filename !== '') || 'attachmentId' in content ||
        fields.some(h => h.name === 'content-disposition' && !/^inline$/i.test(h.value.trim())) ||
        types.length > 1 || types.some(h => h.value.split(';')[0].trim().toLowerCase() !== mime ||
          /\b(?:file)?name\s*[*=]/i.test(h.value))) throw new FetchFailure('mime')

    if (mime === 'multipart/alternative' || mime === 'multipart/mixed') {
      if (!Array.isArray(part.parts) || !part.parts.length ||
          (content.data !== undefined && content.data !== '')) throw new FetchFailure('mime')
      for (const child of part.parts) visit(child, depth + 1)
      return
    }
    if ('parts' in part) throw new FetchFailure('mime')
    if (mime === 'text/html') return
    if (mime !== 'text/plain' || body !== undefined ||
        types.some(h => !/^text\/plain(?:\s*;\s*charset\s*=\s*(?:"utf-8"|utf-8))?$/i.test(h.value.trim()))) {
      throw new FetchFailure('mime')
    }
    body = decode(content.data)
    if (body.length > 4096) throw new FetchFailure('body_size')
    if (!body.trim()) throw new FetchFailure('mime')
  }
  visit(root, 1)
  if (body === undefined) throw new FetchFailure('mime')
  return { subject: subjects[0].value, body }
}
