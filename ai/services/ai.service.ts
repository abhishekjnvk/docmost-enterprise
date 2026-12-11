import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { generateText, streamText } from 'ai';
import { FastifyReply } from 'fastify';
import { Workspace } from '@docmost/db/types/entity.types';
import { AiAction, AiGenerateDto } from '../dto/ai.dto';
import { AiProviderService } from './ai-provider.service';

@Injectable()
export class AiService {
  constructor(private readonly aiProvider: AiProviderService) {}

  async generate(dto: AiGenerateDto, workspace: Workspace) {
    this.assertGenerativeEnabled(workspace);
    const { system, prompt } = this.buildPrompt(dto);
    const model = this.aiProvider.getCompletionModel();

    const result = await generateText({
      model,
      system,
      prompt,
    });

    const promptTokens = result.usage?.inputTokens ?? 0;
    const completionTokens = result.usage?.outputTokens ?? 0;

    return {
      content: result.text,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      },
    };
  }

  async generateStream(
    dto: AiGenerateDto,
    workspace: Workspace,
    reply: FastifyReply,
  ): Promise<void> {
    this.assertGenerativeEnabled(workspace);
    const { system, prompt } = this.buildPrompt(dto);

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });

    const writeSse = (payload: unknown) => {
      reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const model = this.aiProvider.getCompletionModel();
      const abortController = new AbortController();
      reply.raw.on('close', () => abortController.abort());

      const result = streamText({
        model,
        system,
        prompt,
        abortSignal: abortController.signal,
      });

      for await (const chunk of result.textStream) {
        if (chunk) {
          writeSse({ content: chunk });
        }
      }
      reply.raw.write('data: [DONE]\n\n');
    } catch (err) {
      if ((err as any)?.name !== 'AbortError') {
        const message =
          err instanceof Error ? err.message : 'AI generation failed';
        writeSse({ error: message });
      }
    } finally {
      reply.raw.end();
    }
  }

  private assertGenerativeEnabled(workspace: Workspace) {
    if ((workspace.settings as any)?.ai?.generative !== true) {
      throw new ForbiddenException(
        'Generative AI is disabled in workspace AI settings',
      );
    }
  }

  buildPrompt(dto: AiGenerateDto): { system: string; prompt: string } {
    const content = dto.content?.trim() ?? '';
    const customPrompt = dto.prompt?.trim() ?? '';

    if (!content && !customPrompt) {
      throw new BadRequestException(
        'Either content or prompt must be provided',
      );
    }

    const baseSystem =
      'You are a helpful writing assistant inside Docmost. Return clean Markdown without extra preamble or wrapping quotes.';

    switch (dto.action) {
      case AiAction.IMPROVE_WRITING:
        return {
          system: `${baseSystem} Improve clarity, flow, and readability while preserving meaning.`,
          prompt: content,
        };
      case AiAction.FIX_SPELLING_GRAMMAR:
        return {
          system: `${baseSystem} Fix spelling, grammar, and punctuation errors while keeping the original wording and tone intact.`,
          prompt: content,
        };
      case AiAction.MAKE_SHORTER:
        return {
          system: `${baseSystem} Condense the text to be concise while keeping key information.`,
          prompt: content,
        };
      case AiAction.MAKE_LONGER:
        return {
          system: `${baseSystem} Expand the text with helpful detail and elaboration while staying on topic.`,
          prompt: content,
        };
      case AiAction.SIMPLIFY:
        return {
          system: `${baseSystem} Rewrite using simpler, clearer language.`,
          prompt: content,
        };
      case AiAction.CHANGE_TONE:
        return {
          system: `${baseSystem} Rewrite the text using a ${customPrompt || 'professional'} tone.`,
          prompt: content,
        };
      case AiAction.SUMMARIZE:
        return {
          system: `${baseSystem} Provide a clear, concise summary of the text.`,
          prompt: content,
        };
      case AiAction.EXPLAIN:
        return {
          system: `${baseSystem} Explain the concepts in the text clearly and concisely.`,
          prompt: content,
        };
      case AiAction.CONTINUE_WRITING:
        return {
          system: `${baseSystem} Seamlessly continue writing from the end of the provided text.`,
          prompt: content,
        };
      case AiAction.TRANSLATE:
        return {
          system: `${baseSystem} Translate the text accurately into ${customPrompt || 'English'}.`,
          prompt: content,
        };
      case AiAction.CUSTOM:
      default:
        return {
          system: baseSystem,
          prompt: content
            ? `${customPrompt}\n\nContext:\n${content}`
            : customPrompt,
        };
    }
  }
}
