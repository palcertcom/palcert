// This acceptance probe has no live mode and never imports operator credentials.
import { correctDocx } from '../apps/api/src/infrastructure/ai/claude-docx.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { source, proposal, context, targets } = JSON.parse(readFileSync(0, 'utf8'));
const deleted = [];
async function simulated(url, init) {
  const path = new URL(url).pathname;
  if (init.method === 'DELETE') {
    deleted.push(path);
    return new Response(null, { status: 204 });
  }
  if (path === '/v1/files') {
    assert.equal(Buffer.from(await init.body.get('file').arrayBuffer()).toString('base64'), source);
    return Response.json({
      id: 'file_source',
      expires_at: new Date(Date.now() + 3600000).toISOString(),
    });
  }
  if (path === '/v1/messages') {
    const payload = JSON.parse(init.body);
    assert.equal(payload.messages[0].content[0].file_id, 'file_source');
    assert.deepEqual(JSON.parse(payload.messages[0].content[1].text), { context });
    return Response.json({
      model: 'local-double',
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
      content: [
        {
          type: 'bash_code_execution_tool_result',
          content: { content: [{ type: 'bash_code_execution_output', file_id: 'file_proposal' }] },
        },
        { type: 'text', text: JSON.stringify({ targets }) },
      ],
    });
  }
  assert.equal(path, '/v1/files/file_proposal/content');
  return new Response(Buffer.from(proposal, 'base64'));
}
const result = await correctDocx(
  { apiKey: 'local-double', model: 'local-double', maxOutputTokens: 512 },
  Buffer.from(source, 'base64'),
  JSON.stringify({ context }),
  AbortSignal.timeout(10000),
  simulated,
);
assert.deepEqual(deleted.sort(), ['/v1/files/file_proposal', '/v1/files/file_source']);
process.stdout.write(
  JSON.stringify({
    candidate: result.candidate.toString('base64'),
    targets: result.output.targets,
  }),
);
