export {};

/**
 * Types for the AdPushup globals that custom Prebid modules read.
 * These are published by the AdPushup bundle at runtime, not by Prebid itself.
 */
declare global {
  interface AdpSlot {
    activeDFPNetwork?: string;
    slotId?: string;
    getActiveDfpNetwork?: () => string | undefined;
    getDfpAdunitCode?: () => string | undefined;
    containerId?: string;
    getContainerId?: () => string;
    optionalParam?: {
      adId?: string;
      originalId?: string;
    };
  }

  interface AdpTags {
    adpSlots?: Record<string, AdpSlot>;
  }

  interface AdpushupConfig {
    activeDFPNetwork?: string;
    mcm?: {
      childPublisherId?: string | number;
      isMcmEnabled?: boolean;
    };
  }

  interface Window {
    adpTags?: AdpTags;
    adpushup?: {
      adpTags?: AdpTags;
      config?: AdpushupConfig;
    };
  }
}
