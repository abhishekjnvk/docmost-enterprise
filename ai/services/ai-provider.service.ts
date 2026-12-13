import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createOpenAI } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createOllama } from 'ai-sdk-ollama';
import type { EmbeddingModel, LanguageModel } from 'ai';
import { EnvironmentService } from '../../../integrations/environment/environment.service';

/*
 * Output sizes of the preset embedding models. Only a custom model needs
 * AI_EMBEDDING_DIMENSION; the value also fixes the size of the pgvector index.
 */
const EMBEDDING_PRESET_DIMENSIONS: Record<string, number> = {
  'text-embedding-3-small': 1536,
  'text-embedding-3-large': 3072,
  'text-embedding-ada-002': 1536,
  'text-embedding-004': 768,
  'gemini-embedding-001': 3072,
  'nomic-embed-text': 768,
  'mxbai-embed-large': 1024,
  'bge-m3': 1024,
  'snowflake-arctic-embed:335m': 1024,
};

/** Models that reject a `dimensions` parameter keep their fixed size. */
const EMBEDDING_FIXED_SIZE_MODELS = new Set([
  'text-embedding-ada-002',
  'nomic-embed-text',
  'mxbai-embed-large',
  'bge-m3',
  'snowflake-arctic-embed:335m',
]);

@Injectable()
export class AiProviderService {
  constructor(private readonly environmentService: EnvironmentService) {}

  isConfigured(): boolean {
    const driver = this.environmentService.getAiDriver()?.toLowerCase();
    const model =
      this.environmentService.getAiChatModel() ||
      this.environmentService.getAiCompletionModel();
    return Boolean(driver && model);
  }

  getCompletionModelName(): string {
    return this.environmentService.getAiCompletionModel() || '';
  }

  getChatModelName(): string {
    return (
      this.environmentService.getAiChatModel() ||
      this.environmentService.getAiCompletionModel() ||
      ''
    );
  }

  getEmbeddingModelName(): string {
    return this.environmentService.getAiEmbeddingModel() || '';
  }

  getCompletionModel(): LanguageModel {
    const modelId = this.getCompletionModelName();
    return this.buildLanguageModel(modelId);
  }

  getChatModel(): LanguageModel {
    const modelId = this.getChatModelName();
    return this.buildLanguageModel(modelId);
  }

  /** Output size of the embedding model, in dimensions. */
  getEmbeddingDimension(): number | undefined {
    const configured = this.environmentService.getAiEmbeddingDimension();
    if (Number.isInteger(configured) && configured > 0) {
      return configured;
    }
    return EMBEDDING_PRESET_DIMENSIONS[this.getEmbeddingModelName()];
  }

  /**
   * Whether the embedding API accepts a `dimensions` parameter (Matryoshka
   * representation learning). Unset falls back to the model preset, and to
   * true for unknown models.
   */
  shouldSendEmbeddingDimension(): boolean {
    const configured = this.environmentService.getAiEmbeddingSupportsMrl();
    if (configured !== undefined) {
      return configured;
    }
    return !EMBEDDING_FIXED_SIZE_MODELS.has(this.getEmbeddingModelName());
  }

  /** Extra `embedMany` options that pin the embedding output size. */
  getEmbeddingRequestOptions(): Record<string, unknown> {
    const dimension = this.getEmbeddingDimension();
    if (!dimension || !this.shouldSendEmbeddingDimension()) {
      return {};
    }

    const driver = this.environmentService.getAiDriver()?.toLowerCase();
    if (driver === 'gemini') {
      return { providerOptions: { google: { outputDimensionality: dimension } } };
    }
    if (driver === 'ollama') {
      return { providerOptions: { ollama: { dimensions: dimension } } };
    }
    if (driver === 'openai' || driver === 'openai-compatible') {
      return { providerOptions: { openai: { dimensions: dimension } } };
    }
    return {};
  }

  getEmbeddingModel(): EmbeddingModel | null {
    const driver = this.environmentService.getAiDriver()?.toLowerCase();
    const modelId = this.getEmbeddingModelName();
    if (!driver || !modelId) {
      return null;
    }
    const provider = this.createProvider(driver);
    return provider.textEmbeddingModel(modelId);
  }

  private buildLanguageModel(modelId: string): LanguageModel {
    const driver = this.environmentService.getAiDriver()?.toLowerCase();
    if (!driver || !modelId) {
      throw new ServiceUnavailableException(
        'AI provider is not configured. Set AI_DRIVER, AI_COMPLETION_MODEL, and provider credentials in .env.',
      );
    }
    const provider = this.createProvider(driver);
    return provider.languageModel(modelId);
  }

  private createProvider(driver: string) {
    switch (driver) {
      case 'openai': {
        const apiKey = this.environmentService.getOpenAiApiKey();
        const baseURL = this.environmentService.getOpenAiApiUrl();
        if (!apiKey) {
          throw new ServiceUnavailableException(
            'OPENAI_API_KEY is required for AI_DRIVER=openai',
          );
        }
        return createOpenAI({
          apiKey,
          ...(baseURL ? { baseURL } : {}),
        });
      }
      case 'openai-compatible': {
        const apiKey = this.environmentService.getOpenAiApiKey();
        const baseURL = this.environmentService.getOpenAiApiUrl();
        if (!apiKey || !baseURL) {
          throw new ServiceUnavailableException(
            'OPENAI_API_KEY and OPENAI_API_URL are required for AI_DRIVER=openai-compatible',
          );
        }
        return createOpenAICompatible({
          name: 'openai-compatible',
          apiKey,
          baseURL,
        });
      }
      case 'gemini': {
        const apiKey = this.environmentService.getGeminiApiKey();
        if (!apiKey) {
          throw new ServiceUnavailableException(
            'GEMINI_API_KEY is required for AI_DRIVER=gemini',
          );
        }
        return createGoogleGenerativeAI({ apiKey });
      }
      case 'ollama': {
        const baseURL = this.environmentService.getOllamaApiUrl();
        return createOllama({
          baseURL: baseURL || 'http://localhost:11434',
        });
      }
      default:
        throw new ServiceUnavailableException(
          `Unsupported AI_DRIVER "${driver}". Expected openai, openai-compatible, gemini, or ollama.`,
        );
    }
  }
}
