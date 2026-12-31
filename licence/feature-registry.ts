import { Feature, FeatureKey } from '../../common/features';

/**
 * Features that are always enabled for self-hosted (non-cloud) workspaces in
 * this local enterprise build.
 *
 * This list is the single source of truth for two consumers that must agree:
 * - `LocalBasesEntitlementInterceptor`, which reports these features to the
 *   client through the workspace entitlements endpoint.
 * - `LicenseService`, which answers the core `hasFeature()` gates.
 *
 * Keep both in sync by only editing this list.
 */
export const LOCAL_ENTERPRISE_FEATURES: FeatureKey[] = [
  Feature.BASES,
  Feature.BASE_TIMELINE,
  Feature.API_KEYS,
  Feature.PAGE_VERIFICATION,
  Feature.PAGE_PROPERTIES,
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
  Feature.INTEGRATIONS,
  Feature.INTEGRATIONS_ADVANCED,
  Feature.ACCESS_OVERVIEW,
  Feature.ANALYTICS,
  Feature.WORKSPACE_ANALYTICS,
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

const LOCAL_ENTERPRISE_FEATURE_SET: ReadonlySet<string> = new Set(
  LOCAL_ENTERPRISE_FEATURES,
);

export function hasLocalEnterpriseFeature(feature: string): boolean {
  return LOCAL_ENTERPRISE_FEATURE_SET.has(feature);
}

export function getLocalEnterpriseFeatures(): string[] {
  return [...LOCAL_ENTERPRISE_FEATURES];
}

/**
 * Docmost Cloud only offers the plans and features it has apps for. This build
 * ships every enterprise module, so plan tiers do not restrict features here.
 */
export function getFeaturesForCloudPlan(_plan?: string | null): Set<string> {
  return new Set(Object.values(Feature));
}
