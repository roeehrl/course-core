import { type Json, type ModelConfig, type StructuredAssessmentProvider, type TokenUsage, type TutoringProvider } from '../src/index.js';
import { GrokProvider, type GrokModelConfig } from '../src/grok-index.js';

export const config: GrokModelConfig = { transport: 'responses', maxResponseBytes: 1000000, effort: 'low' };
export const opaqueConfig: Json = { transport: 'responses', maxResponseBytes: 1000000, effort: 'low' };
export const model: ModelConfig = { id: 'companion', providerId: 'grok-account', remoteModel: 'grok-4.7',
  providerConfig: opaqueConfig, capabilities: ['tutoring'], tools: [], enabled: true,
  limits: { maxInputCharacters: 1000, maxOutputTokens: 100 } };
export function portableTutor(provider: GrokProvider): TutoringProvider { return provider; }
export function portableAssessment(provider: GrokProvider): StructuredAssessmentProvider { return provider; }
export const googleShaped: TokenUsage = { input: 1, output: 1, total: 2, cachedInput: null, thoughts: null, toolInput: null };
