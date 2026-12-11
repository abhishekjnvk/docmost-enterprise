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

function getEnabledLocalFeatures(): LocalFeature[] {
  const enabled: LocalFeature[] = [];
  if (process.env.LOCAL_BASES_ENABLED === 'true') {
    enabled.push(Feature.BASES);
  }
  if (process.env.LOCAL_BASE_TIMELINE_ENABLED === 'true') {
    enabled.push(Feature.BASE_TIMELINE);
  }
  if (process.env.LOCAL_API_KEYS_ENABLED === 'true') {
    enabled.push(Feature.API_KEYS);
  }
  if (process.env.LOCAL_PAGE_VERIFICATION_ENABLED === 'true') {
    enabled.push(Feature.PAGE_VERIFICATION);
  }
  if (process.env.LOCAL_AI_ENABLED === 'true') {
    enabled.push(Feature.AI, Feature.AI_CONTROLS);
  }
  if (process.env.LOCAL_MCP_ENABLED === 'true') {
    enabled.push(Feature.MCP, Feature.MCP_CONTROLS);
  }
  if (process.env.LOCAL_ANNOUNCEMENTS_ENABLED === 'true') {
    enabled.push(Feature.ANNOUNCEMENTS);
  }
  if (process.env.LOCAL_PERSONAL_SPACES_ENABLED === 'true') {
    enabled.push(Feature.PERSONAL_SPACES);
  }
  if (process.env.LOCAL_TEMPLATES_ENABLED === 'true') {
    enabled.push(Feature.TEMPLATES);
  }
  if (process.env.LOCAL_SHARING_CONTROLS_ENABLED === 'true') {
    enabled.push(Feature.SHARING_CONTROLS);
  }
  if (process.env.LOCAL_PAGE_PERMISSIONS_ENABLED === 'true') {
    enabled.push(Feature.PAGE_PERMISSIONS);
  }
  if (process.env.LOCAL_ATTACHMENT_INDEXING_ENABLED === 'true') {
    enabled.push(Feature.ATTACHMENT_INDEXING);
  }
  if (process.env.LOCAL_PDF_IMPORT_ENABLED === 'true') {
    enabled.push(Feature.PDF_IMPORT);
  }
  if (process.env.LOCAL_DOCX_IMPORT_ENABLED === 'true') {
    enabled.push(Feature.DOCX_IMPORT);
  }
  if (process.env.LOCAL_SSO_ENABLED === 'true') {
    enabled.push(Feature.SSO_CUSTOM, Feature.SSO_GOOGLE);
  }
  if (process.env.LOCAL_MFA_ENABLED === 'true') {
    enabled.push(Feature.MFA);
  }
  if (process.env.LOCAL_SCIM_ENABLED === 'true') {
    enabled.push(Feature.SCIM);
  }
  if (process.env.LOCAL_OAUTH_ENABLED === 'true') {
    enabled.push(Feature.OAUTH);
  }
  if (process.env.LOCAL_ACCESS_OVERVIEW_ENABLED === 'true') {
    enabled.push(Feature.ACCESS_OVERVIEW);
  }
  if (process.env.LOCAL_AUDIT_LOGS_ENABLED === 'true') {
    enabled.push(Feature.AUDIT_LOGS);
  }
  if (process.env.LOCAL_SIEM_ENABLED === 'true') {
    enabled.push(Feature.SIEM);
  }
  if (process.env.LOCAL_SECURITY_SETTINGS_ENABLED === 'true') {
    enabled.push(Feature.SECURITY_SETTINGS);
  }
  if (process.env.LOCAL_RETENTION_ENABLED === 'true') {
    enabled.push(Feature.RETENTION);
  }
  if (process.env.LOCAL_EXPORT_CONTROLS_ENABLED === 'true') {
    enabled.push(Feature.EXPORT_CONTROLS);
  }
  if (process.env.LOCAL_VIEWER_COMMENTS_ENABLED === 'true') {
    enabled.push(Feature.VIEWER_COMMENTS);
  }
  if (process.env.LOCAL_CONFLUENCE_IMPORT_ENABLED === 'true') {
    enabled.push(Feature.CONFLUENCE_IMPORT);
  }
  if (process.env.LOCAL_PDF_EXPORT_ENABLED === 'true') {
    enabled.push(Feature.PDF_EXPORT);
  }
  if (process.env.LOCAL_DOCX_EXPORT_ENABLED === 'true') {
    enabled.push(Feature.DOCX_EXPORT);
  }
  if (process.env.LOCAL_PUBLIC_SPACE_APPEARANCE_ENABLED === 'true') {
    enabled.push(Feature.PUBLIC_SPACE_APPEARANCE);
  }
  return enabled;
}

function appendLocalFeatures(payload: any, enabled: LocalFeature[]): any {
  if (
    enabled.length > 0 &&
    payload &&
    typeof payload === 'object' &&
    !payload.cloud &&
    Array.isArray(payload.features)
  ) {
    const merged = Array.from(new Set([...payload.features, ...enabled]));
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
    const enabled = getEnabledLocalFeatures();
    if (
      enabled.length === 0 ||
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
            data: appendLocalFeatures(result.data, enabled),
          };
        }
        return appendLocalFeatures(result, enabled);
      }),
    );
  }
}
