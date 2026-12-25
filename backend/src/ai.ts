import { GoogleGenAI } from '@google/genai';
import { log } from './log.js';

/** Asks a model for JSON matching a schema. Throws when it can't. */
export type GenerateJson = (request: {
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  timeoutMs: number;
}) => Promise<unknown>;

export interface Model {
  name: string;
  json: GenerateJson;
}

const MIN_PAUSE_MS = 60_000;
const MAX_PAUSE_MS = 30 * 60_000;

export function gemini(apiKey: string, model: string): Model {
  const ai = new GoogleGenAI({ apiKey });
  let pausedUntil = 0;
  let pause = MIN_PAUSE_MS;

  return {
    name: model,
    async json({ system, prompt, schema, timeoutMs }) {
      if (Date.now() < pausedUntil) throw new Error(`${model} is paused after a quota error`);
      try {
        const interaction = await ai.interactions.create(
          {
            model,
            system_instruction: system,
            input: prompt,
            store: false,
            response_format: { type: 'text', mime_type: 'application/json', schema },
            generation_config: { max_output_tokens: 2048, thinking_level: 'low' },
          },
          { timeout: timeoutMs, maxRetries: 0 },
        );
        const parsed: unknown = JSON.parse(interaction.output_text ?? '');
        pause = MIN_PAUSE_MS;
        return parsed;
      } catch (err) {
        if ((err as { status?: number }).status === 429) {
          // Out of quota: stop asking for a while, longer each time.
          pausedUntil = Date.now() + pause;
          log.warn('Gemini quota reached', { model, pausedForMs: pause });
          pause = Math.min(pause * 2, MAX_PAUSE_MS);
        }
        throw err;
      }
    },
  };
}

const numbersIn = (text: string) => new Set(text.match(/\d+(?:\.\d+)?/g) ?? []);

/** True when every number in the text also appears in the source. */
export function onlyKnownNumbers(text: string, source: string): boolean {
  const known = numbersIn(source);
  return [...numbersIn(text)].every((n) => known.has(n) || known.has(String(Number(n))));
}
