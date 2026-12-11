import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { Feature } from '../../../common/features';

type LocalFeature = (typeof Feature)[keyof typeof Feature];

const ENABLED_LOCAL_FEATURES: LocalFeature[] = [
  Feature.BASES,
  Feature.BASE_TIMELINE,
  Feature.API_KEYS,
  Feature.PAGE_VERIFICATION,
  Feature.AI,
  Feature.AI_CONTROLS,
  Feature.MCP,
  Feature.MCP_CONTROLS,
  Feature.ANNOUNCEMENTS,
  Feature.PERSONAL_SPACES,
  Feature.TEMPLATES,
  Feature.SHARING_CONTROLS,
  Feature.PAGE_PERMISSIONS,
  Feature.ATTACHMENT_INDEXING,
  Feature.PDF_IMPORT,
  Feature.DOCX_IMPORT,
  Feature.SSO_CUSTOM,
  Feature.SSO_GOOGLE,
  Feature.MFA,
  Feature.SCIM,
  Feature.OAUTH,
  Feature.ACCESS_OVERVIEW,
  Feature.AUDIT_LOGS,
  Feature.SIEM,
  Feature.SECURITY_SETTINGS,
  Feature.RETENTION,
  Feature.EXPORT_CONTROLS,
  Feature.VIEWER_COMMENTS,
  Feature.CONFLUENCE_IMPORT,
  Feature.PDF_EXPORT,
  Feature.DOCX_EXPORT,
  Feature.PUBLIC_SPACE_APPEARANCE,
];

function appendLocalFeatures(payload: any): any {
  if (
    payload &&
    typeof payload === 'object' &&
    !payload.cloud &&
    Array.isArray(payload.features)
  ) {
    const merged = Array.from(
      new Set([...payload.features, ...ENABLED_LOCAL_FEATURES]),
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
