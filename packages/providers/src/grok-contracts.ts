import { z } from 'zod';
import { positive, transportSettingsSchema, type ModelConfig } from './contracts.js';
import { ensure } from './errors.js';
import { parse } from './validation.js';

/** Responses API model identifiers such as `grok-4.7`; never a path or URL. */
const remoteModel = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/);
export const grokModelConfigSchema = z.strictObject({
  transport: z.literal('responses'),
  maxResponseBytes: positive.max(32 * 1024 * 1024),
  /** Sent as `reasoning.effort` when set. Absent leaves the model's default. */
  effort: z.enum(['low', 'medium', 'high', 'xhigh']).optional(),
  /** Server web search for the research capability. */
  webSearch: z.strictObject({
    maxUses: z.number().int().min(1).max(20),
  }).optional(),
});
export const grokTransportSettingsSchema = transportSettingsSchema;
export type GrokModelConfig = z.infer<typeof grokModelConfigSchema>;
export type GrokResolvedModel = Omit<ModelConfig, 'providerConfig'> & { providerConfig: GrokModelConfig };

/** Native protocol validation belongs here, never in the portable registry. This adapter
 * serves text roles only; image and video generation are refused. */
export function requireGrokModel(model: ModelConfig): GrokResolvedModel {
  parse(remoteModel, model.remoteModel, 'INVALID_CONFIG');
  const config = parse(grokModelConfigSchema, model.providerConfig, 'INVALID_CONFIG');
  ensure(model.capabilities.every(c => c === 'tutoring' || c === 'structured_assessment' || c === 'research'), 'INVALID_CONFIG');
  ensure(model.tools.every(tool => tool === 'web_search') && model.capabilities.includes('research') === model.tools.includes('web_search')
    && model.capabilities.includes('research') === (config.webSearch !== undefined), 'INVALID_CONFIG');
  ensure(model.limits.maxOutputTokens !== undefined, 'INVALID_CONFIG');
  return { ...model, providerConfig: config };
}
