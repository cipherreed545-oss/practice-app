// The one place the API hands page images to an AI model (CLAUDE.md rule 14: server side only).
// A reader takes de-identified page images and instructions, and returns the model's text answer.
// Which reader runs is set by AI_SCAN_READER (config.ts): off (the default), fake (local and tests
// only, never calls anything) or bedrock (Claude on Amazon Bedrock in Mumbai, bedrock.ts).
// Everything around the call (who may run it, consent, which pages, logging) is in routes/scanReading.ts.

export type ReaderName = 'fake' | 'bedrock';

export interface PageImage {
  /** Upright, resized image without metadata. Never an identity page or page 1. */
  data: Buffer;
  format: 'jpeg' | 'png' | 'webp';
}

export interface ReadRequest {
  system: string;
  prompt: string;
  pages: PageImage[];
  /** Stops waiting for the model after this long. */
  signal?: AbortSignal;
}

export interface ReadResult {
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface ScanReader {
  name: ReaderName;
  model: string;
  read(request: ReadRequest): Promise<ReadResult>;
}

/** The reader could not give an answer. The message is ours and fixed: it is logged and shown. */
export class ReaderError extends Error {}

/** What the fake reader answers for local development: a plausible follow-up, clearly marked as made up. */
export const FAKE_ANSWER = {
  visit_date: null,
  source_text: 'MADE-UP PAGE. Follow-up. Acidity less, 4/10. Sleep better. Rx: Avipattikar churna 3 g twice daily after food, 15 days.',
  data: {
    complaints: { items: [{ complaint: 'Acidity (made-up reading)', score: 4, trend: 'improved' }] },
    prescription: { items: [{ medicine: 'Avipattikar churna', form: 'churna', dose: '3 g', frequency: 'twice_daily', timing: 'after_food', days: 15 }] },
  },
};

/**
 * A reader that never leaves the process. Tests pass their own answer (or an error); local
 * development gets FAKE_ANSWER. It reports made-up token counts so cost logging can be checked.
 */
export function fakeReader(answer: (request: ReadRequest) => unknown | Promise<unknown> = () => FAKE_ANSWER, model = 'fake-reader-1'): ScanReader {
  return {
    name: 'fake',
    model,
    async read(request) {
      const result = await answer(request);
      const text = typeof result === 'string' ? result : JSON.stringify(result);
      return { text, inputTokens: 1000 * request.pages.length + 500, outputTokens: Math.ceil(text.length / 4) };
    },
  };
}
