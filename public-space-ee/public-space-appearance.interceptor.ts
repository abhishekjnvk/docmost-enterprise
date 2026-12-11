import {
  BadRequestException,
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { Observable, from, switchMap } from 'rxjs';
import { map, mergeMap } from 'rxjs/operators';
import { PublicSpaceRepo } from '@docmost/db/repos/public-space/public-space.repo';
import { SpaceRepo } from '@docmost/db/repos/space/space.repo';
import { Feature } from '../../common/features';
import SpaceAbilityFactory from '../../core/casl/abilities/space-ability.factory';
import {
  SpaceCaslAction,
  SpaceCaslSubject,
} from '../../core/casl/interfaces/space-ability.type';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

@Injectable()
export class PublicSpaceAppearanceInterceptor implements NestInterceptor {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly publicSpaceRepo: PublicSpaceRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly spaceAbility: SpaceAbilityFactory,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (
      process.env.LOCAL_PUBLIC_SPACE_APPEARANCE_ENABLED !== 'true' ||
      context.getClass()?.name !== 'PublicSpaceController'
    ) {
      return next.handle();
    }

    const handlerName = context.getHandler()?.name;
    const req = context.switchToHttp().getRequest();
    const workspace = req?.raw?.workspace ?? req?.user?.workspace;
    const authUser = req?.user?.user;
    const body = req?.body;

    if (handlerName === 'publish') {
      return this.handlePublish(body, authUser, workspace, next);
    }

    if (
      handlerName === 'getInfo' ||
      handlerName === 'getDirectory' ||
      handlerName === 'getTree' ||
      handlerName === 'getPageInfo'
    ) {
      return next.handle().pipe(
        mergeMap(async (result) => {
          const payload =
            result && typeof result === 'object' && 'data' in result
              ? result.data
              : result;

          if (!payload || typeof payload !== 'object') {
            return result;
          }

          const features = Array.isArray(payload.features)
            ? Array.from(
                new Set([...payload.features, Feature.PUBLIC_SPACE_APPEARANCE]),
              )
            : [Feature.PUBLIC_SPACE_APPEARANCE];

          let appearance = payload.appearance;
          if (!appearance && body?.spaceSlug && workspace?.id && handlerName !== 'getDirectory') {
            const space = await this.spaceRepo.findBySlug(
              body.spaceSlug,
              workspace.id,
            );
            if (space) {
              const pub = await this.publicSpaceRepo.findBySpaceId(space.id);
              const savedAppearance = (pub?.settings as any)?.appearance;
              if (savedAppearance) {
                appearance = savedAppearance;
              }
            }
          }

          const updated = {
            ...payload,
            features,
            ...(appearance ? { appearance } : {}),
          };

          if (result && typeof result === 'object' && 'data' in result) {
            return { ...result, data: updated };
          }
          return updated;
        }),
      );
    }

    return next.handle();
  }

  private handlePublish(
    body: any,
    authUser: any,
    workspace: any,
    next: CallHandler,
  ): Observable<any> {
    if (!body || typeof body !== 'object' || body.appearance === undefined) {
      return next.handle();
    }

    const appearance = body.appearance;
    if (appearance !== null && typeof appearance !== 'object') {
      throw new BadRequestException('Invalid appearance payload');
    }
    if (appearance) {
      for (const key of ['primaryColorLight', 'primaryColorDark'] as const) {
        const val = appearance[key];
        if (val !== undefined && val !== null && !HEX_COLOR_RE.test(val)) {
          throw new BadRequestException(
            `${key} must be a 6-digit hex color (e.g. #2563EB)`,
          );
        }
      }
    }

    if (!authUser || !workspace?.id || !body.spaceId) {
      return next.handle();
    }

    return from(
      (async () => {
        const ability = await this.spaceAbility.createForUser(
          authUser,
          body.spaceId,
        );
        if (ability.cannot(SpaceCaslAction.Manage, SpaceCaslSubject.Settings)) {
          throw new ForbiddenException();
        }
        delete body.appearance;
      })(),
    ).pipe(
      switchMap(() => next.handle()),
      mergeMap(async (result) => {
        const prev = await this.publicSpaceRepo.findBySpaceId(body.spaceId);
        if (!prev) {
          return result;
        }
        const prevSettings = (prev.settings as Record<string, any>) ?? {};
        const nextAppearance: Record<string, string> = {
          ...(prevSettings.appearance ?? {}),
        };
        if (appearance) {
          for (const key of ['primaryColorLight', 'primaryColorDark'] as const) {
            const val = appearance[key];
            if (val === null) delete nextAppearance[key];
            else if (val !== undefined) nextAppearance[key] = val;
          }
        }
        const nextSettings = {
          ...prevSettings,
          appearance: nextAppearance,
        };

        const updated = await this.db
          .updateTable('publicSpaces')
          .set({
            settings: nextSettings,
            updatedAt: new Date(),
          })
          .where('id', '=', prev.id)
          .returningAll()
          .executeTakeFirst();

        if (result && typeof result === 'object' && 'data' in result) {
          return { ...result, data: updated ?? result.data };
        }
        return updated ?? result;
      }),
    );
  }
}
