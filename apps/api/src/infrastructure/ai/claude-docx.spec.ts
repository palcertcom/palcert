import { createHash } from 'node:crypto';
import { approvedTemplate, correctDocx, DocxCleanupError, DocxTransferError } from './claude-docx';

const config = { apiKey: 'unit-test', model: 'test-model', maxOutputTokens: 500 };
const input = Buffer.from('synthetic');
const output = Buffer.from([80, 75, 3, 4, 1, 2]);
const url = 'https://api.anthropic.com/v1';
const proposal = { targets: [{ ruleCode: 'SIZE', kind: 'NUMBER', value: '12' }] };
const signal = new AbortController().signal;

function provider(
  opts: {
    template?: boolean;
    extra?: boolean;
    stop?: string;
    failDelete?: boolean;
    badDownload?: boolean;
    abort?: AbortController;
    noExpiry?: boolean;
  } = {},
) {
  const deleted: string[] = [];
  const calls: string[] = [];
  const transport: typeof fetch = async (target, init) => {
    const path = String(target).slice(url.length);
    expect(String(target)).toBe(url + path);
    expect(init?.redirect).toBe('error');
    calls.push(path);
    if (init?.method === 'DELETE') {
      expect(init.signal?.aborted).toBe(false);
      deleted.push(path);
      return new Response(null, { status: opts.failDelete ? 503 : 204 });
    }
    if (path === '/files') {
      const form = init?.body as FormData;
      expect(form.get('expires_in_seconds')).toBe('3600');
      const file = form.get('file') as File;
      if (opts.template && file.name === 'approved-template.docx') {
        expect(Buffer.from(await file.arrayBuffer())).toEqual(output);
        return Response.json({
          id: 'file_template',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
        });
      }
      expect(file.name).toBe('input.docx');
      expect(Buffer.from(await file.arrayBuffer())).toEqual(input);
      return Response.json({
        id: 'file_in',
        expires_at: opts.noExpiry ? null : new Date(Date.now() + 3600000).toISOString(),
      });
    }
    if (path === '/messages') {
      const payload = JSON.parse(String(init?.body));
      expect(payload.messages[0].content).toEqual([
        { type: 'container_upload', file_id: 'file_in' },
        ...(opts.template ? [{ type: 'container_upload', file_id: 'file_template' }] : []),
        { type: 'text', text: 'rules' },
      ]);
      expect(payload.container.skills[0].skill_id).toBe('docx');
      expect(payload.tools).toEqual([{ type: 'code_execution_20250825', name: 'code_execution' }]);
      if (opts.abort) {
        opts.abort.abort();
        throw new Error('sensitive text');
      }
      return Response.json({
        model: 'test-model',
        usage: { input_tokens: 21, output_tokens: 10 },
        stop_reason: opts.stop ?? 'end_turn',
        content: [
          { type: 'text', text: 'file_other' },
          {
            type: 'bash_code_execution_tool_result',
            content: {
              type: 'bash_code_execution_result',
              content: [
                { type: 'bash_code_execution_output', file_id: 'file_out' },
                ...(opts.extra
                  ? [{ type: 'bash_code_execution_output', file_id: 'file_extra' }]
                  : []),
              ],
            },
          },
          { type: 'text', text: JSON.stringify(proposal) },
        ],
      });
    }
    expect(path).toBe('/files/file_out/content');
    return new Response(new Uint8Array(output), {
      headers: opts.badDownload ? { 'content-length': '999999999' } : {},
    });
  };
  return { transport, calls, deleted };
}

describe('Claude Word transport', () => {
  it('binds an optional public template to the standard and verifies its bytes before sending', async () => {
    const digest = createHash('sha256').update(output).digest('hex');
    const binding = 'version:hash:' + digest;
    const source = { standardVersionId: 'version', standardContentHash: 'hash' };
    const read = jest.fn(async () => output);
    expect(
      await approvedTemplate(binding, { ...source, standardContentHash: 'other' }, read),
    ).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    await expect(approvedTemplate(binding, source, async () => input)).rejects.toThrow(
      DocxTransferError,
    );
    const template = await approvedTemplate(binding, source, read);
    const fake = provider({ template: true });
    await correctDocx({ ...config, template }, input, 'rules', signal, fake.transport);
    expect(fake.deleted).toEqual(['/files/file_in', '/files/file_template', '/files/file_out']);
  });
  it('sends the full file, takes only server tool output, and deletes both files', async () => {
    const fake = provider();
    const result = await correctDocx(config, input, 'rules', signal, fake.transport);
    expect(result.output).toEqual(proposal);
    expect(result.candidate).toEqual(output);
    expect(result.usage.inputTokens).toBe(21);
    expect(fake.deleted).toEqual(['/files/file_in', '/files/file_out']);
  });
  it.each([{ stop: 'pause_turn' }, { extra: true }, { badDownload: true }])(
    'cleans up rejected outputs %p',
    async (opts) => {
      const fake = provider(opts);
      await expect(correctDocx(config, input, 'rules', signal, fake.transport)).rejects.toThrow(
        DocxTransferError,
      );
      expect(fake.deleted).toEqual([
        '/files/file_in',
        '/files/file_out',
        ...('extra' in opts ? ['/files/file_extra'] : []),
      ]);
    },
  );
  it('uses an independent cleanup deadline after an abort', async () => {
    const abort = new AbortController();
    const fake = provider({ abort });
    await expect(correctDocx(config, input, 'rules', abort.signal, fake.transport)).rejects.toThrow(
      'Full document transfer failed',
    );
    expect(fake.deleted).toEqual(['/files/file_in']);
  });
  it('refuses a missing expiry, and refuses a proxy before sending any bytes', async () => {
    const fake = provider({ noExpiry: true });
    await expect(
      correctDocx(
        { ...config, baseUrl: 'https://example.invalid' },
        input,
        'rules',
        signal,
        fake.transport,
      ),
    ).rejects.toThrow(DocxTransferError);
    expect(fake.calls).toEqual([]);
    await expect(correctDocx(config, input, 'rules', signal, fake.transport)).rejects.toThrow(
      DocxTransferError,
    );
    expect(fake.calls).toEqual(['/files', '/files/file_in']);
  });
  it('never delivers after failed removal', async () => {
    const fake = provider({ failDelete: true });
    await expect(correctDocx(config, input, 'rules', signal, fake.transport)).rejects.toThrow(
      DocxCleanupError,
    );
    expect(fake.deleted).toHaveLength(4);
  });
});
