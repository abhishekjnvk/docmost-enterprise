import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { LOCAL_ENTERPRISE_FEATURES } from '../../licence/feature-registry';

function appendLocalFeatures(payload: any): any {
  if (
    payload &&
    typeof payload === 'object' &&
    !payload.cloud &&
    Array.isArray(payload.features)
  ) {
    const merged = Array.from(
      new Set([...payload.features, ...LOCAL_ENTERPRISE_FEATURES]),
    );
    if (merged.length !== payload.features.length) {
      return {
        ...payload,
        features: merged,
      };
    }
  }
  return payload;
}

@Injectable()
export class LocalBasesEntitlementInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (
      context.getClass()?.name !== 'WorkspaceController' ||
      context.getHandler()?.name !== 'getEntitlements'
    ) {
      return next.handle();
    }

    return next.handle().pipe(
      map((result) => {
        if (result && typeof result === 'object' && 'data' in result) {
          return {
            ...result,
            data: appendLocalFeatures(result.data),
          };
        }
        return appendLocalFeatures(result);
      }),
    );
  }
}
