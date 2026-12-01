import { getSignals as getSignalsFn, getSegments as getSegmentsFn, taxonomies } from '../libraries/gptUtils/gptUtils.js';
import { auctionManager } from '../src/auctionManager.js';
import { config } from '../src/config.js';
import { TARGETING_KEYS } from '../src/constants.js';
import { getHook } from '../src/hook.js';
import {
  deepAccess,
  deepSetValue,
  isAdUnitCodeMatchingSlot,
  isGptPubadsDefined,
  logInfo,
  logWarn,
  pick,
  uniques
} from '../src/utils.js';
import type { AdUnit } from '../src/adUnits.ts';

const MODULE_NAME = 'GPT Pre-Auction';
export let _currentConfig: any = {};
let hooksAdded = false;

function getAdpSlots(): Record<string, AdpSlot> {
  const adpTags = window.adpTags || {};
  return adpTags.adpSlots || {};
}

const getAdUnitPath = function (code) {
  const adpSlot = getAdpSlots()[code];
  if (!adpSlot) return null;

  const adpConfig = window.adpushup?.config || {};
  const { childPublisherId, isMcmEnabled = false } = adpConfig.mcm || {};
  const network = adpSlot.activeDFPNetwork || adpConfig.activeDFPNetwork;
  const adUnitCode = adpSlot.currentGptSlotData?.dfpAdunitCode;
  if (!network || !adUnitCode) return null;

  const child = isMcmEnabled && childPublisherId &&
    String(childPublisherId) !== String(network) ? `,${childPublisherId}` : '';
  return `/${network}${child}/${adUnitCode}`;
};

const getPlacementSuffix = (adUnit) => {
  const adpSlot = getAdpSlots()[adUnit.code] || {};
  const params = adpSlot.optionalParam || {};
  return params.adId || params.originalId || adpSlot.slotId || adUnit.code;
};

export function getSegments(fpd, sections, segtax) {
  return getSegmentsFn(fpd, sections, segtax);
}

export function getSignals(fpd) {
  return getSignalsFn(fpd);
}

export function getSignalsArrayByAuctionsIds(auctionIds, index = auctionManager.index) {
  const signals = auctionIds
    .map(auctionId => index.getAuction({ auctionId })?.getFPD()?.global)
    .map(getSignals)
    .filter(fpd => fpd);

  return signals;
}

export function getSignalsIntersection(signals) {
  const result = {};
  taxonomies.forEach((taxonomy) => {
    const allValues = signals
      .flatMap(x => x)
      .filter(x => x.taxonomy === taxonomy)
      .map(x => x.values);
    result[taxonomy] = allValues.length ? (
      allValues.reduce((commonElements, subArray) => {
        return commonElements.filter(element => subArray.includes(element));
      })
    ) : [];
    result[taxonomy] = { values: result[taxonomy] };
  });
  return result;
}

export function getAuctionsIdsFromTargeting(targeting, am = auctionManager) {
  return Object.values(targeting)
    .flatMap(x => Object.entries(x))
    .filter((entry) => entry[0] === TARGETING_KEYS.AD_ID || entry[0].startsWith(TARGETING_KEYS.AD_ID + '_'))
    .flatMap(entry => entry[1])
    .map(adId => am.findBidByAdId(adId)?.auctionId)
    .filter(id => id != null)
    .filter(uniques);
}

const assignAdserver = (adUnitMap, adUnitPaths, matchingAdUnitCode, path) => {
  if (path == null) return;
  adUnitPaths[matchingAdUnitCode] = path;
  const adserver = {
    name: 'gam',
    adslot: sanitizeSlotPath(path)
  };
  adUnitMap[matchingAdUnitCode].forEach((adUnit) => {
    deepSetValue(adUnit, 'ortb2Imp.ext.data.adserver', Object.assign({}, adUnit.ortb2Imp?.ext?.data?.adserver, adserver));
  });
};

export const appendGptSlots = adUnits => {
  const adUnitMap = adUnits.reduce((acc, adUnit) => {
    acc[adUnit.code] = acc[adUnit.code] || [];
    acc[adUnit.code].push(adUnit);
    return acc;
  }, {});
  const adUnitPaths = {};

  Object.keys(adUnitMap).forEach(code => {
    assignAdserver(adUnitMap, adUnitPaths, code, getAdUnitPath(code));
  });

  if (isGptPubadsDefined()) {
    window.googletag.pubads().getSlots().forEach((slot: googletag.Slot) => {
      const code = Object.keys(adUnitMap).find(isAdUnitCodeMatchingSlot(slot));
      if (code && !adUnitPaths[code]) {
        assignAdserver(adUnitMap, adUnitPaths, code, slot.getAdUnitPath());
      }
    });
  }
  return adUnitPaths;
};

const sanitizeSlotPath = (path) => {
  const gptConfig = config.getConfig('gptPreAuction') || {};

  if (gptConfig.mcmEnabled) {
    return path.replace(/(^\/\d*),\d*\//, '$1/');
  }

  return path;
};

const defaultPreAuction = (adUnit, adServerAdSlot, adUnitPath) => {
  const targetPath = adUnitPath || adServerAdSlot;
  if (!targetPath) return;

  const adpCount = Object.keys(getAdpSlots())
    .filter(code => getAdUnitPath(code) === targetPath).length;
  const gptCount = isGptPubadsDefined()
    ? window.googletag.pubads().getSlots()
      .filter((slot: googletag.Slot) => slot.getAdUnitPath() === targetPath).length
    : 0;
  const count = Math.max(adpCount, gptCount);
  if (!count) return;

  return count === 1 ? adServerAdSlot : `${adServerAdSlot}#${getPlacementSuffix(adUnit)}`;
};

export const makeBidRequestsHook = (fn, adUnits, ...args) => {
  const adUnitPaths = appendGptSlots(adUnits);
  const { useDefaultPreAuction, customPreAuction } = _currentConfig;
  adUnits.forEach(adUnit => {
    // init the ortb2Imp if not done yet
    adUnit.ortb2Imp = adUnit.ortb2Imp || {};
    adUnit.ortb2Imp.ext = adUnit.ortb2Imp.ext || {};
    adUnit.ortb2Imp.ext.data = adUnit.ortb2Imp.ext.data || {};
    const context = adUnit.ortb2Imp.ext;

    const adserverSlot = deepAccess(context, 'data.adserver.adslot');

    // @todo: check if should have precedence over customPreAuction and defaultPreAuction
    if (context.gpid) return;

    let result;
    if (customPreAuction) {
      result = customPreAuction(adUnit, adserverSlot, adUnitPaths?.[adUnit.code]);
    } else if (useDefaultPreAuction) {
      result = defaultPreAuction(adUnit, adserverSlot, adUnitPaths?.[adUnit.code]);
    } else {
      logWarn('Neither customPreAuction, defaultPreAuction and gpid were specified');
    }
    if (result) {
      context.gpid = result;
    }
  });
  return fn.call(this, adUnits, ...args);
};

const setPpsConfigFromTargetingSet = (next, targetingSet) => {
  // set gpt config
  const auctionsIds = getAuctionsIdsFromTargeting(targetingSet);
  const signals = getSignalsIntersection(getSignalsArrayByAuctionsIds(auctionsIds));
  window.googletag.setConfig && window.googletag.setConfig({ pps: { taxonomies: signals } });
  next(targetingSet);
};

type GPTPreAuctionConfig = {
  /**
   * allows turning off of module. Default value is true
   */
  enabled?: boolean;
  /**
   * If true, use default behavior for determining GPID. Defaults to false.
   */
  useDefaultPreAuction?: boolean;
  /**
   * @param adUnit An ad unit object
   * @param adServerAdSlot The value of that ad unit's `ortb2Imp.ext.data.adserver.adslot`
   * @param gptAdUnitPath GPT ad unit path for the slot matching the PBJS ad unit
   * @returns GPID for the ad unit
   */
  customPreAuction?: (adUnit: AdUnit, adServerAdSlot: string, gptAdUnitPath: string) => string;
  /**
   * Removes extra network IDs when Multiple Customer Management is active. Default is false.
   */
  mcmEnabled?: boolean;
};

declare module '../src/config' {
  interface Config {
    gptPreAuction?: GPTPreAuctionConfig;
  }
}

const handleSetGptConfig = moduleConfig => {
  _currentConfig = pick(moduleConfig, [
    'enabled', enabled => enabled !== false,
    'customPreAuction', customPreAuction => typeof customPreAuction === 'function' && customPreAuction,
    'useDefaultPreAuction', useDefaultPreAuction => useDefaultPreAuction ?? true,
  ]);

  if (_currentConfig.enabled) {
    if (!hooksAdded) {
      getHook('makeBidRequests').before(makeBidRequestsHook);
      getHook('targetingDone').after(setPpsConfigFromTargetingSet);
      hooksAdded = true;
    }
  } else {
    logInfo(`${MODULE_NAME}: Turning off module`);
    _currentConfig = {};
    getHook('makeBidRequests').getHooks({ hook: makeBidRequestsHook }).remove();
    getHook('targetingDone').getHooks({ hook: setPpsConfigFromTargetingSet }).remove();
    hooksAdded = false;
  }
};

config.getConfig('gptPreAuction', config => handleSetGptConfig(config.gptPreAuction));
handleSetGptConfig({});
