#!/usr/bin/env node
// A loopback Ollama fixture for the optional scheduler smoke test. It knows
// only the synthetic watches and never reads the store or calls Station.
import { createServer } from 'node:http';

const model = 'drops-smoke';
const port = Number(process.env.DROPS_SMOKE_PORT ?? 44619);
const server = createServer(async (req, res) => {
  function send(value, status = 200) {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  }

  if (req.url === '/api/version') return send({ version: '0.0.0-scripted' });
  if (req.url === '/api/tags') return send({ models: [{ name: model, model, details: { family: 'scripted' } }] });
  if (req.url === '/api/show') return send({ capabilities: ['completion', 'tools'], details: { family: 'scripted' } });
  if (req.url === '/v1/models') return send({ object: 'list', data: [{ id: model, object: 'model', owned_by: 'scripted' }] });
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return send({ error: 'Unknown route' }, 404);

  try {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 2_000_000) return send({ error: 'Request too large' }, 413);
    }
    const body = JSON.parse(raw);
    const last = body.messages.at(-1);
    // The pane hands reviews to an interactive, streaming Station chat.
    // Exercise both read tools for a synthetic watch without contacting a store.
    if (body.stream) {
      const input = body.messages.findLast(m => m.role === 'user');
      const watch = /Review watch ([a-z0-9-]+) with drops_get and drops_plan/.exec(JSON.stringify(input?.content))?.[1];
      const replies = body.messages.slice(body.messages.lastIndexOf(input) + 1).filter(m => m.role === 'tool');
      const suffix = ['_dropsGet', '_dropsPlan'][replies.length];
      const name = watch && suffix && body.tools?.find(t => t.function?.name.endsWith(suffix))?.function.name;
      const delta = name ? {
        role: 'assistant', tool_calls: [{
          index: 0, id: 'review_' + replies.length, type: 'function',
          function: { name, arguments: JSON.stringify({ id: watch }) },
        }],
      } : {
        role: 'assistant',
        content: watch && replies.length === 2
          ? 'Scripted review received two tool replies for ' + watch + '.'
          : 'Scripted chat received the Drops request.',
      };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      function chunk(delta, finish_reason) {
        const payload = { id: 'drops-smoke', object: 'chat.completion.chunk', created: 1, model,
          choices: [{ index: 0, delta, finish_reason }] };
        res.write('data: ' + JSON.stringify(payload) + '\n\n');
      }
      chunk(delta, null);
      chunk({}, name ? 'tool_calls' : 'stop');
      return res.end('data: [DONE]\n\n');
    }
    const probe = /probe_[a-f0-9]{32}/.exec(JSON.stringify(last.content))?.[0];
    const id = probe ?? /\(id (smoke-(?:restock|reminder)-[a-f0-9]{6})\)/.exec(JSON.stringify(last.content))?.[1];
    const check = body.tools?.find((t) => t.function?.name.endsWith('_dropsCheck'));
    const call = last.role === 'user' && id && check;
    const result = last.role === 'tool' ? 'Scripted check complete.' : 'This fixture only runs the Drops smoke test.';
    const message = call ? {
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: 'stock_check', type: 'function',
        function: {
          name: check.function.name,
          arguments: JSON.stringify(probe ? { id:probe } : { id, page: { productJson: JSON.stringify({ variants: [{ id: 4402, available: true }] }) } }),
        },
      }],
    } : { role: 'assistant', content: result };
    send({
      id: 'drops-smoke-test', object: 'chat.completion', created: 1, model,
      choices: [{ index: 0, message, finish_reason: call ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  } catch {
    send({ error: 'Invalid model request' }, 400);
  }
});
server.listen(port, '127.0.0.1', () => console.log(`Drops scheduler fixture on port ${port}, model ${model}`));
