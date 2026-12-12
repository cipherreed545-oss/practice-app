// The reading service's parts, without the database or any model: settings, the answer parser,
// page preparation, cost, and the Bedrock reader against a stand-in client. Made-up data only.
import { readFileSync } from 'node:fs';
import { ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { bedrockReader, type ConverseClient } from '../src/ai/bedrock.ts';
import { ReaderError } from '../src/ai/reader.ts';
import { AnswerError, buildPrompt, costOf, MAX_IMAGE_SIDE, preparePage, readAnswer, SYSTEM_PROMPT } from '../src/ai/scanReading.ts';
import { loadAiSettings } from '../src/config.ts';

const schema = JSON.parse(readFileSync(new URL('../../generated/versions/2.0/visit_schema.json', import.meta.url), 'utf8'));

describe('AI settings', () => {
  it('are off by default everywhere', () => {
    for (const env of ['local', 'test', 'staging', 'production']) expect(loadAiSettings({}, env).reader).toBe('off');
  });

  it('allow the fake reader only locally and in tests', () => {
    expect(loadAiSettings({ AI_SCAN_READER: 'fake' }, 'local').reader).toBe('fake');
    expect(() => loadAiSettings({ AI_SCAN_READER: 'fake' }, 'staging')).toThrow(/only allowed/);
    expect(() => loadAiSettings({ AI_SCAN_READER: 'fake', NODE_ENV: 'production' }, 'local')).toThrow(/only allowed/);
    expect(() => loadAiSettings({ AI_SCAN_READER: 'openai' }, 'local')).toThrow(/off, fake or bedrock/);
  });

  it('keep Bedrock in Mumbai, with a Claude model in that region itself', () => {
    const ok = loadAiSettings({ AI_SCAN_READER: 'bedrock', AI_BEDROCK_MODEL_ID: 'anthropic.claude-dummy-model-v1:0' }, 'production');
    expect(ok).toMatchObject({ reader: 'bedrock', region: 'ap-south-1', modelId: 'anthropic.claude-dummy-model-v1:0', maxPages: 6, dailyLimitPerPractice: 200 });
    expect(() => loadAiSettings({ AI_SCAN_READER: 'bedrock' }, 'production')).toThrow(/AI_BEDROCK_MODEL_ID must be set/);
    expect(() => loadAiSettings({ AI_SCAN_READER: 'bedrock', AI_BEDROCK_MODEL_ID: 'anthropic.claude-x', AI_BEDROCK_REGION: 'us-east-1' }, 'production'))
      .toThrow(/ap-south-1/);
    for (const id of ['global.anthropic.claude-x', 'apac.anthropic.claude-x', 'us.anthropic.claude-x', 'eu.anthropic.claude-x', 'us-gov.anthropic.claude-x']) {
      expect(() => loadAiSettings({ AI_SCAN_READER: 'bedrock', AI_BEDROCK_MODEL_ID: id }, 'production')).toThrow(/never a profile that can leave India/);
    }
    // The India profile stays between Mumbai and Hyderabad.
    expect(loadAiSettings({ AI_SCAN_READER: 'bedrock', AI_BEDROCK_MODEL_ID: 'in.anthropic.claude-dummy-model-v1:0' }, 'production').modelId)
      .toBe('in.anthropic.claude-dummy-model-v1:0');
    expect(() => loadAiSettings({ AI_SCAN_READER: 'bedrock', AI_BEDROCK_MODEL_ID: 'in.meta.llama-x' }, 'production')).toThrow(/Anthropic Claude/);
    expect(() => loadAiSettings({ AI_SCAN_READER: 'bedrock', AI_BEDROCK_MODEL_ID: 'meta.llama-x' }, 'production')).toThrow(/Anthropic Claude/);
  });

  it('take page limits and prices', () => {
    const s = loadAiSettings({ AI_MAX_PAGES: '10', AI_DAILY_LIMIT: '50', AI_PRICE_INPUT_PER_MTOK_USD: '3', AI_PRICE_OUTPUT_PER_MTOK_USD: '15' }, 'test');
    expect(s).toMatchObject({ maxPages: 10, dailyLimitPerPractice: 50, priceInputPerMTok: 3, priceOutputPerMTok: 15 });
    expect(() => loadAiSettings({ AI_MAX_PAGES: '21' }, 'test')).toThrow();
    expect(() => loadAiSettings({ AI_MAX_PAGES: '0' }, 'test')).toThrow();
    expect(() => loadAiSettings({ AI_PRICE_INPUT_PER_MTOK_USD: '-1' }, 'test')).toThrow();
  });
});

describe('the prompt', () => {
  it('asks for the form\'s sections only, never visit fields or diagnosis codes, and names nobody', () => {
    const prompt = buildPrompt(schema, 'first_visit');
    const sections = JSON.parse(prompt.split('\n').at(-1)!);
    expect(Object.keys(sections)).toEqual(expect.arrayContaining(['complaints', 'lifestyle', 'assessment', 'prescription']));
    for (const field of ['patient_id', 'visit_date', 'visit_type', 'schema_version']) expect(sections[field]).toBeUndefined();
    expect(prompt).not.toContain('diagnosis_codes');
    expect(buildPrompt(schema, 'follow_up')).toMatch(/follow-up has no background/);
    expect(SYSTEM_PROMPT).toMatch(/\[name\]/);
  });
});

describe('reading the answer', () => {
  const identity = { fullName: 'Dummy Ramabai Kulkarni', phone: '9876543210' };

  it('takes JSON, with or without a code fence, and refuses anything else', () => {
    expect(readAnswer('{"data":{}}', schema, 'first_visit', null).data).toEqual({});
    expect(readAnswer('Here it is:\n```json\n{"data":{"complaints":{"notes":"Made-up"}}}\n```', schema, 'first_visit', null).data)
      .toEqual({ complaints: { notes: 'Made-up' } });
    for (const bad of ['no form here', '[1,2]', '"text"', '']) {
      expect(() => readAnswer(bad, schema, 'first_visit', null)).toThrow(AnswerError);
    }
  });

  it('drops what does not fit the form and counts it', () => {
    const r = readAnswer(JSON.stringify({ data: {
      complaints: { items: [{ complaint: 'Acidity', score: 11, trend: 'sideways' }, { score: 3 }], made_up: 1 },
      nonsense_section: { a: 1 },
    } }), schema, 'first_visit', null);
    expect(r.data.complaints).toEqual({ items: [{ complaint: 'Acidity' }, { score: 3 }] });
    expect(r.data.nonsense_section).toBeUndefined();
    expect(r.dropped).toBe(4);
  });

  it('keeps a valid date only, and trims the source text', () => {
    expect(readAnswer('{"visit_date":"2023-02-30x","source_text":"  Made-up  "}', schema, 'follow_up', null))
      .toMatchObject({ visitDate: null, sourceText: 'Made-up' });
    expect(readAnswer('{"visit_date":"2023-02-03"}', schema, 'follow_up', null).visitDate).toBe('2023-02-03');
  });

  it('replaces the recorded name and phone everywhere and counts each', () => {
    const r = readAnswer(JSON.stringify({ source_text: 'Ramabai, call 98765 43210', data: { complaints: { notes: 'Kulkarni family history' } } }),
      schema, 'follow_up', identity);
    expect(r.sourceText).toBe('[name], call [phone]');
    expect(r.data.complaints).toEqual({ notes: '[name] family history' });
    expect(r.redacted).toBe(2);
    expect(readAnswer(JSON.stringify({ source_text: 'Ramabai' }), schema, 'follow_up', null).sourceText).toBe('Ramabai');
  });
});

describe('pages and cost', () => {
  it('makes an upright, smaller JPEG without metadata', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="3000"><rect width="100%" height="100%" fill="#eee"/></svg>';
    const stored = await sharp(Buffer.from(svg)).withExif({ IFD0: { Artist: 'Dummy' } }).png().toBuffer();
    const page = await preparePage(stored, 90);
    const meta = await sharp(page.data).metadata();
    expect(page.format).toBe('jpeg');
    expect(meta).toMatchObject({ format: 'jpeg', width: MAX_IMAGE_SIDE, height: Math.round(2000 * MAX_IMAGE_SIDE / 3000) });
    expect(meta.exif).toBeUndefined();
  });

  it('works out the cost only when tokens and prices are known', () => {
    expect(costOf(2500, 1000, { input: 3, output: 15 })).toBeCloseTo(0.0225, 6);
    expect(costOf(null, 1000, { input: 3, output: 15 })).toBeNull();
    expect(costOf(2500, 1000, {})).toBeNull();
  });
});

describe('the Bedrock reader (stand-in client, no AWS)', () => {
  const settings = { region: 'ap-south-1', modelId: 'anthropic.claude-dummy-model-v1:0' };
  const page = { data: Buffer.from('made-up image'), format: 'jpeg' as const };
  const request = { system: 'System words', prompt: 'Prompt words', pages: [page, page] };

  function client(answer: () => unknown): ConverseClient & { commands: ConverseCommand[] } {
    const commands: ConverseCommand[] = [];
    return {
      commands,
      async send(command) {
        commands.push(command);
        return answer() as never;
      },
    };
  }

  it('sends the pages and prompt to the configured model, and returns text and tokens', async () => {
    const c = client(() => ({ stopReason: 'end_turn', output: { message: { role: 'assistant', content: [{ text: '{"data"' }, { text: ':{}}' }] } },
      usage: { inputTokens: 3000, outputTokens: 20, totalTokens: 3020 } }));
    const reader = bedrockReader(settings, c);
    expect(reader).toMatchObject({ name: 'bedrock', model: settings.modelId });
    expect(await reader.read(request)).toEqual({ text: '{"data":{}}', inputTokens: 3000, outputTokens: 20 });
    const input = c.commands[0]!.input;
    expect(input.modelId).toBe(settings.modelId);
    expect(input.system).toEqual([{ text: 'System words' }]);
    expect(input.messages![0]!.content).toEqual([
      { image: { format: 'jpeg', source: { bytes: page.data } } }, { image: { format: 'jpeg', source: { bytes: page.data } } }, { text: 'Prompt words' },
    ]);
    expect(input.inferenceConfig).toMatchObject({ temperature: 0 });
  });

  it('turns every failure into our own words, never the service\'s', async () => {
    const cases: [() => unknown, RegExp][] = [
      [() => { throw Object.assign(new Error('echo of the request'), { name: 'AbortError' }); }, /took too long/],
      [() => { throw Object.assign(new Error('echo'), { name: 'ThrottlingException' }); }, /busy/],
      [() => { throw Object.assign(new Error('echo'), { name: 'AccessDeniedException' }); }, /refused access/],
      [() => { throw new Error('echo of the request'); }, /did not answer/],
      [() => ({ stopReason: 'max_tokens', output: { message: { content: [{ text: '{' }] } } }), /too long/],
      [() => ({ stopReason: 'end_turn', output: { message: { content: [] } } }), /empty answer/],
    ];
    for (const [answer, message] of cases) {
      const err = await bedrockReader(settings, client(answer)).read(request).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ReaderError);
      expect((err as Error).message).toMatch(message);
      expect((err as Error).message).not.toMatch(/echo/);
    }
  });
});
