import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { SYSTEM_PROMPT, forPrompt } from '../shared/insights.js';
import { HttpError } from '../shared/validate.js';

const Analysis = z.object({
  summary: z.string().describe('Two or three sentences on the month overall.'),
  observations: z.array(z.object({
    tone: z.enum(['good', 'warning', 'critical', 'info']),
    title: z.string().describe('At most eight words.'),
    detail: z.string().describe('One or two sentences that quote the relevant figures.'),
  })),
  suggestions: z.array(z.object({
    title: z.string().describe('At most eight words, starting with a verb.'),
    detail: z.string().describe('One or two sentences on what to do and why.'),
    monthly_saving: z.number().describe('Realistic monthly saving in the main currency unit, or 0 if it cannot be estimated.'),
  })),
});

export async function analyseWithClaude(snapshot, currency, client) {
  let response;
  try {
    client ??= new Anthropic({ timeout: 120_000, maxRetries: 1 });
    response = await client.beta.messages.parse({
      model: process.env.CLAUDE_MODEL || 'claude-opus-5-6',
      max_tokens: 16000,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify(forPrompt(snapshot, currency)) }],
      output_config: { effort: 'medium', format: betaZodOutputFormat(Analysis) },
      // If a safety check declines the request, the API retries it on another model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  } catch (error) {
    throw explain(error);
  }
  if (response.stop_reason !== 'end_turn' || !response.parsed_output) {
    console.error(`AI insights: no usable output (${response.stop_reason})`);
    throw new HttpError(502, 'Claude did not return a usable analysis. Try again.');
  }
  return response.parsed_output;
}

function explain(error) {
  console.error('AI insights failed:', error.message);
  const noCredentials = error instanceof Anthropic.AuthenticationError
    || /could not resolve authentication/i.test(error.message);
  if (noCredentials) {
    return new HttpError(503, 'AI analysis is not set up on this site yet. The site owner can find the steps in the README.');
  }
  if (error instanceof Anthropic.PermissionDeniedError || error instanceof Anthropic.NotFoundError) {
    return new HttpError(502, 'Your Claude account cannot use the selected model. Check CLAUDE_MODEL.');
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new HttpError(503, 'Claude is receiving too many requests. Wait a minute and try again.');
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new HttpError(502, 'Could not reach Claude. Check your internet connection and try again.');
  }
  return new HttpError(502, 'The AI analysis failed. The server log has the details.');
}
