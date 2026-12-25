/**
 * @fileoverview Portal and character branding configuration contracts consumed by apps/portal-web.
 */

// ---------------------------------------------------------------------------
// Portal & Character Branding Contracts
// ---------------------------------------------------------------------------

/** Visual color palette defining character branding on the web portal */
export interface PortalThemeColors {
  primary: string;
  primaryLight: string;
  primaryGlow: string;
  secondary: string;
  accent: string;
  background: string;
  backgroundCard: string;
  textPrimary: string;
  textSecondary: string;
}

/** External social media profiles and channels for the character */
export interface CharacterSocialLinks {
  xUrl: string;
  xHandle: string;
  youtubeUrl?: string;
  pixivUrl?: string;
  /** Official PixAI LoRA model URL for community fan-art generation. */
  pixaiUrl?: string;
  githubUrl?: string;
  kofiUrl?: string;
}

/** Asset paths referenced by the public portal templates */
export interface PortalAssetPaths {
  faviconSvg: string;
  faviconPng: string;
  ogpBanner: string;
  cutoutImage: string;
  portraitImage?: string;
  logoSvg: string;
}

/** Supporter section configuration */
export interface PortalSupportSectionConfig {
  enabled: boolean;
  title: string;
  description: string;
}

/**
 * Authoritative character and portal brand configuration.
 * Consumed by apps/portal-web to render the character-agnostic website.
 */
export interface PortalBrandConfig {
  characterId: string;
  characterName: string;
  characterEnglishName: string;
  displayName: string;
  englishName: string;
  headline: string;
  subheadline: string;
  description: string;
  organizationName: string;
  /** Real-world commercial seller/operator display name matching payment processor records (distinct from fictional `organizationName`). */
  legalOperatorName: string;
  organizationUrl: string;
  developerLabel: string;
  canonicalUrl: string;
  defaultHashtag: string;
  theme: PortalThemeColors;
  social: CharacterSocialLinks;
  assets: PortalAssetPaths;
  support: PortalSupportSectionConfig;
}

