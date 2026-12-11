import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createOpenAI } from '@ai-sdk/openai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createOllama } from 'ai-sdk-ollama';
import type { EmbeddingModel, LanguageModel } from 'ai';
import { EnvironmentService } from '../../../integrations/environment/environment.service';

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
