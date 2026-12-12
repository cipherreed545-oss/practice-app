// Claude on Amazon Bedrock, through the Converse interface, in the Mumbai region only.
// Written and tested against a stand-in client; NOT RUN against AWS until the accounts exist and the
// founder switches it on (see HANDOFF, step 5). Credentials come from the API's ECS task role, which
// will need bedrock:InvokeModel on this one model in ap-south-1.
import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandInput, type ConverseCommandOutput } from '@aws-sdk/client-bedrock-runtime';
import type { AiSettings } from '../config.ts';
import { ReaderError, type ScanReader } from './reader.ts';

/** The part of the AWS client this reader uses, so tests can stand in for it. */
export interface ConverseClient {
  send(command: ConverseCommand, options?: { abortSignal?: AbortSignal }): Promise<ConverseCommandOutput>;
}

const MAX_OUTPUT_TOKENS = 8000;

export function bedrockReader(settings: Pick<AiSettings, 'region' | 'modelId'>, client?: ConverseClient): ScanReader {
  const aws: ConverseClient = client ?? new BedrockRuntimeClient({ region: settings.region });
  const model = settings.modelId!;
  return {
    name: 'bedrock',
    model,
    async read(request) {
      const input: ConverseCommandInput = {
        modelId: model,
        system: [{ text: request.system }],
        messages: [{
          role: 'user',
          content: [
            ...request.pages.map((p) => ({ image: { format: p.format, source: { bytes: p.data } } })),
            { text: request.prompt },
          ],
        }],
        inferenceConfig: { maxTokens: MAX_OUTPUT_TOKENS, temperature: 0 },
      };
      let out: ConverseCommandOutput;
      try {
        out = await aws.send(new ConverseCommand(input), { abortSignal: request.signal });
      } catch (err) {
        // AWS error messages can echo the request; keep only our own words.
        const name = (err as { name?: string }).name ?? '';
        if (name === 'AbortError') throw new ReaderError('The reading service took too long to answer.');
        if (name === 'ThrottlingException' || name === 'ServiceQuotaExceededException') throw new ReaderError('The reading service is busy. Try again in a minute.');
        if (name === 'AccessDeniedException') throw new ReaderError('The reading service refused access. Check the API role and the model settings.');
        throw new ReaderError('The reading service did not answer.');
      }
      if (out.stopReason === 'max_tokens') throw new ReaderError('The answer was too long. Read fewer pages at a time.');
      const text = (out.output?.message?.content ?? []).map((c) => ('text' in c && c.text) || '').join('');
      if (!text) throw new ReaderError('The reading service gave an empty answer.');
      return { text, inputTokens: out.usage?.inputTokens ?? null, outputTokens: out.usage?.outputTokens ?? null };
    },
  };
}
