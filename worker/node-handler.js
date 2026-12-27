// Bridge the existing Vercel-style handlers to the Workers Fetch API.
export async function runHandler(handler, request, env, path = new URL(request.url).pathname) {
  const url = new URL(request.url);
  const req = {
    method: request.method,
    url: path + url.search,
    headers: {
      ...Object.fromEntries(request.headers),
      'x-forwarded-proto': request.headers.get('x-forwarded-proto') || url.protocol.replace(':', ''),
    },
    query: Object.fromEntries(url.searchParams),
    env,
    body: {},
  };

  if (request.body) {
    try {
      const text = await request.text();
      req.body = text.trim() ? JSON.parse(text) : {};
      if (req.body === null || typeof req.body !== 'object') throw new Error('Expected JSON object');
    } catch {
      return Response.json({ error: 'Invalid JSON body' }, {
        status: 400,
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
    }
  }

  const headers = new Headers({ 'Cache-Control': 'no-store' });
  let status = 200;
  let response;

  function setHeader(name, value) {
    if (name.toLowerCase() === 'set-cookie') {
      for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
      return;
    }
    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }

  const res = {
    setHeader,
    writeHead(code, fields = {}) {
      status = code;
      for (const [name, value] of Object.entries(fields)) setHeader(name, value);
    },
    end(body = null) {
      response = new Response(body, { status, headers });
    },
    status(code) {
      status = code;
      return this;
    },
    json(payload) {
      headers.set('Content-Type', 'application/json; charset=utf-8');
      response = new Response(JSON.stringify(payload), { status, headers });
      return this;
    },
  };

  // Existing handlers read secrets through process.env. The
  // nodejs_compat_populate_process_env compatibility flag maps Worker bindings
  // there without mutating process.env during concurrent requests.
  await handler(req, res);

  if (!response) throw new Error('API handler did not send a response');
  return response;
}
