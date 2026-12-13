import { Readable } from 'node:stream'
import type { Config } from '@netlify/functions'

// The API handlers in /api were written for Vercel's Node.js runtime, which calls
// them as `handler(req, res)` with Node-style request/response objects and routes
// requests by file name. This function reproduces that routing and calling
// convention on Netlify so the same handler files run unchanged.
import leaderboard from '../../api/leaderboard.js'
import connectGenerate from '../../api/connect/generate.js'
import connectById from '../../api/connect/[connectId].js'
import discordLogin from '../../api/discord/login.js'
import discordCallback from '../../api/discord/callback.js'
import discordMe from '../../api/discord/me.js'
import ytPost from '../../api/yt/post/[channelId].js'

type NodeStyleHandler = (req: any, res: any) => unknown

// Order matters: static segments win over dynamic ones, matching Vercel's file routing.
const routes: Array<{ pattern: RegExp; handler: NodeStyleHandler }> = [
  { pattern: /^\/api\/leaderboard(?:\/[^/]+)?\/?$/, handler: leaderboard },
  { pattern: /^\/api\/connect\/generate\/?$/, handler: connectGenerate },
  { pattern: /^\/api\/connect\/[^/]+\/?$/, handler: connectById },
  { pattern: /^\/api\/discord\/login\/?$/, handler: discordLogin },
  { pattern: /^\/api\/discord\/callback\/?$/, handler: discordCallback },
  { pattern: /^\/api\/discord\/me\/?$/, handler: discordMe },
  { pattern: /^\/api\/yt\/post\/[^/]+\/?$/, handler: ytPost },
]

function parseCookieHeader(header: string | null) {
  const cookies: Record<string, string> = {}
  for (const pair of (header || '').split(';')) {
    const index = pair.indexOf('=')
    if (index === -1) continue
    const key = pair.slice(0, index).trim()
    const value = pair.slice(index + 1).trim()
    if (!key) continue
    try {
      cookies[key] = decodeURIComponent(value)
    } catch {
      cookies[key] = value
    }
  }
  return cookies
}

function parseBody(raw: Buffer, contentType: string) {
  const text = raw.toString('utf8')
  if (!text.trim()) return undefined
  if (contentType.includes('application/json')) {
    try {
      return JSON.parse(text)
    } catch {
      // Leave unparsed so handlers that read the stream report "Invalid JSON body".
      return undefined
    }
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text))
  }
  return text
}

async function toNodeRequest(request: Request, url: URL) {
  const raw = request.method === 'GET' || request.method === 'HEAD'
    ? Buffer.alloc(0)
    : Buffer.from(await request.arrayBuffer())

  const req: any = Readable.from(raw.length ? [raw] : [])
  const headers: Record<string, string> = {}
  request.headers.forEach((value, key) => {
    headers[key] = value
  })

  const query: Record<string, string | string[]> = {}
  for (const key of new Set(url.searchParams.keys())) {
    const values = url.searchParams.getAll(key)
    query[key] = values.length > 1 ? values : values[0]
  }

  req.method = request.method
  req.url = `${url.pathname}${url.search}`
  req.headers = headers
  req.query = query
  req.cookies = parseCookieHeader(request.headers.get('cookie'))
  req.body = parseBody(raw, headers['content-type'] || '')
  return req
}

function createNodeResponse() {
  const headers = new Map<string, string | string[]>()
  const chunks: Buffer[] = []
  const toBuffer = (chunk: unknown) =>
    Buffer.isBuffer(chunk) ? chunk : Buffer.from(typeof chunk === 'string' ? chunk : String(chunk))

  const res: any = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    setHeader(name: string, value: string | number | string[]) {
      headers.set(name.toLowerCase(), Array.isArray(value) ? value.map(String) : String(value))
      return res
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase())
    },
    removeHeader(name: string) {
      headers.delete(name.toLowerCase())
    },
    writeHead(statusCode: number, extraHeaders?: Record<string, string | number | string[]>) {
      res.statusCode = statusCode
      if (extraHeaders) {
        for (const [name, value] of Object.entries(extraHeaders)) res.setHeader(name, value)
      }
      res.headersSent = true
      return res
    },
    status(statusCode: number) {
      res.statusCode = statusCode
      return res
    },
    write(chunk: unknown) {
      if (chunk != null) chunks.push(toBuffer(chunk))
      return true
    },
    end(chunk?: unknown) {
      if (res.writableEnded) return res
      if (chunk != null && typeof chunk !== 'function') chunks.push(toBuffer(chunk))
      res.writableEnded = true
      return res
    },
    json(payload: unknown) {
      if (!headers.has('content-type')) res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify(payload))
    },
    send(payload: unknown) {
      if (payload != null && typeof payload === 'object' && !Buffer.isBuffer(payload)) return res.json(payload)
      return res.end(payload)
    },
    redirect(statusOrUrl: number | string, maybeUrl?: string) {
      const [statusCode, location] = typeof statusOrUrl === 'number' ? [statusOrUrl, maybeUrl] : [302, statusOrUrl]
      res.writeHead(statusCode, { Location: String(location) })
      return res.end()
    },
  }

  const toResponse = () => {
    const responseHeaders = new Headers()
    for (const [name, value] of headers) {
      for (const item of Array.isArray(value) ? value : [value]) responseHeaders.append(name, item)
    }
    const status = res.statusCode
    const noBody = status === 204 || status === 304 || (status >= 300 && status < 400 && chunks.length === 0)
    return new Response(noBody ? null : Buffer.concat(chunks), { status, headers: responseHeaders })
  }

  return { res, toResponse }
}

export default async (request: Request) => {
  const url = new URL(request.url)
  const route = routes.find(({ pattern }) => pattern.test(url.pathname))

  if (!route) {
    return Response.json({ error: 'Not found' }, { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } })
  }

  const req = await toNodeRequest(request, url)
  const { res, toResponse } = createNodeResponse()

  try {
    await route.handler(req, res)
    // Every handler awaits its work before ending the response; close it if one didn't.
    if (!res.writableEnded) res.end()
  } catch (error: any) {
    if (!res.writableEnded) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: error?.message || 'Internal server error' }))
    }
  }

  return toResponse()
}

export const config: Config = {
  path: '/api/*',
}
