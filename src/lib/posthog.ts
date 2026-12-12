import type { PostHog } from 'posthog-js';

export const DEFAULT_PATHPORT_POSTHOG_KEY =
  'phc_yvo4wTxVZ8rkgGKcqyVkkW4nTQtsZwGC3xoF9a8hhkuY';

export interface PathPortBaseAnalyticsProperties {
  product: 'pathport';
  product_family: 'pathport';
  platform: 'web';
  platform_category: 'web';
  surface: 'marketing';
  app_version: string;
  environment: 'production' | 'preview' | 'development';
}

export type AllowedEventName =
  | 'lead_modal_opened'
  | 'lead_form_started'
  | 'lead_form_submitted'
  | 'cta_clicked'
  | 'product_outbound_clicked'
  | 'renewal_calculator_used';

export const ALLOWED_EVENT_PROPERTIES: Record<AllowedEventName, readonly string[]> = {
  lead_modal_opened: ['intent', 'source', 'primary_state', 'source_page'],
  lead_form_started: ['intent', 'source_page'],
  lead_form_submitted: ['intent', 'organization_scale', 'primary_state', 'source_page'],
  cta_clicked: ['cta_id', 'cta_location', 'destination_host', 'destination_type', 'source_page'],
  product_outbound_clicked: ['destination_product', 'cta_location', 'destination_host', 'source_page'],
  renewal_calculator_used: ['mode', 'selection', 'source_page'],
};

const BEFORE_SEND_SCRUB_KEYS = new Set([
  '$search',
  'query',
  'email',
  'name',
  'first_name',
  'last_name',
  'firstname',
  'lastname',
  'phone',
  'message',
  'company',
  'organization_name',
  'organizationname',
  'job_title',
  'jobtitle',
  'turnstile_token',
  'password',
  'secret',
  'topic',
]);

const ALLOWED_POSTHOG_SYSTEM_EVENTS = new Set([
  '$pageview',
  '$pageleave',
  '$autocapture',
  '$rageclick',
  '$dead_click',
  '$dead_swipe',
  '$web_vitals',
  '$exception',
  '$feature_flag_called',
  '$feature_enrollment_update',
  'survey shown',
  'survey sent',
  'survey dismissed',
  'survey abandoned',
]);

const UTM_VALUE_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;
const SAFE_ID_REGEX = /^[a-zA-Z0-9._:/ -]{1,80}$/;
const CROSS_DOMAIN_ID_REGEX = /^[a-zA-Z0-9._:-]{6,128}$/;
const UTM_STORAGE_KEY = 'pathport_utm_attribution_v1';

const VERITAS_ECOSYSTEM_PROPERTIES: Array<{
  suffix: string;
  property: string;
  stitch: boolean;
}> = [
  { suffix: 'getpathport.com', property: 'pathport', stitch: false },
  { suffix: 'writewithquill.com', property: 'quill', stitch: true },
  { suffix: 'narctrack.io', property: 'narctrack', stitch: true },
  { suffix: 'scormlayer.com', property: 'scormlayer', stitch: true },
  { suffix: 'kylepatkins.com', property: 'founder_site', stitch: false },
  { suffix: 'kyle.veritastech.io', property: 'founder_site', stitch: false },
  { suffix: 'docs.veritastech.io', property: 'veritas_docs', stitch: false },
  { suffix: 'veritastech.io', property: 'veritas_internal', stitch: true },
];

const URL_PROPERTY_KEYS = new Set([
  '$current_url',
  '$referrer',
  '$initial_current_url',
  '$initial_referrer',
  '$session_entry_url',
  '$session_entry_referrer',
]);

const PATHNAME_PROPERTY_KEYS = new Set([
  '$pathname',
  '$initial_pathname',
  '$prev_pageview_pathname',
  '$session_entry_pathname',
]);

const env =
  (import.meta as ImportMeta & { env?: Record<string, string | boolean | undefined> }).env ?? {};

let posthogInstance: PostHog | null = null;
let initPromise: Promise<PostHog | null> | null = null;
let lastTrackedPath = '';
const pendingEvents: Array<{ event: AllowedEventName; properties: Record<string, unknown> }> = [];

function resolveEnv(name: string): string | undefined {
  const pub = env[`PUBLIC_${name}`];
  if (typeof pub === 'string') return pub;
  const vite = env[`VITE_${name}`];
  if (typeof vite === 'string') return vite;
  return undefined;
}

export function resolveAnalyticsEnvironment(
  hostname?: string
): 'production' | 'preview' | 'development' {
  const host = (
    hostname || (typeof window !== 'undefined' ? window.location.hostname : '')
  ).toLowerCase();
  if (host === 'getpathport.com' || host === 'www.getpathport.com') return 'production';
  if (host.endsWith('.pages.dev')) return 'preview';
  return 'development';
}

export function getBaseAnalyticsProperties(hostname?: string): PathPortBaseAnalyticsProperties {
  return {
    product: 'pathport',
    product_family: 'pathport',
    platform: 'web',
    platform_category: 'web',
    surface: 'marketing',
    app_version: resolveEnv('APP_VERSION') || '1.0.0',
    environment: resolveAnalyticsEnvironment(hostname),
  };
}

export function isPrivacySignalEnabled(): boolean {
  try {
    if (typeof navigator !== 'undefined') {
      const nav = navigator as Navigator & {
        globalPrivacyControl?: boolean;
        msDoNotTrack?: string;
      };
      if (nav.globalPrivacyControl === true) return true;
      if (nav.doNotTrack === '1' || nav.doNotTrack === 'yes' || nav.msDoNotTrack === '1') {
        return true;
      }
    }
    if (typeof window !== 'undefined') {
      const win = window as Window & { doNotTrack?: string };
      if (win.doNotTrack === '1') return true;
    }
  } catch {
    // Ignore access errors
  }
  return false;
}

export function sanitizePathname(input: string | null | undefined): string {
  if (!input || typeof input !== 'string') return '/';
  let path = input.trim();
  try {
    if (path.startsWith('http://') || path.startsWith('https://')) {
      path = new URL(path).pathname;
    }
  } catch {
    // Treat as raw path
  }
  path = path.split('?')[0]?.split('#')[0] || '/';
  if (!path.startsWith('/')) path = `/${path}`;
  const cleanedSegments = path
    .split('/')
    .map((seg) => (seg.includes('@') || seg.length > 80 ? '[redacted]' : seg));
  const normalized = cleanedSegments.join('/').replace(/\/{2,}/g, '/');
  return (normalized || '/').slice(0, 160);
}

export function sanitizeAnalyticsUrl(input: string | null | undefined): string | undefined {
  if (!input || typeof input !== 'string') return undefined;
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  if (trimmed === '$direct') return '$direct';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    return `${parsed.origin}${sanitizePathname(parsed.pathname)}`;
  } catch {
    return undefined;
  }
}

export function sanitizeUtmValue(input: string | null | undefined): string | undefined {
  if (!input || typeof input !== 'string') return undefined;
  const trimmed = input.trim();
  return UTM_VALUE_REGEX.test(trimmed) ? trimmed : undefined;
}

export function parseCrossDomainHash(
  hash?: string | null
): { distinctID: string; sessionID?: string } | null {
  if (!hash || typeof hash !== 'string') return null;
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!trimmed.includes('ph_cid=')) return null;
  try {
    const params = new URLSearchParams(trimmed);
    const cid = params.get('ph_cid')?.trim() || '';
    if (!CROSS_DOMAIN_ID_REGEX.test(cid)) return null;
    const sid = params.get('ph_sid')?.trim() || '';
    return {
      distinctID: cid,
      ...(CROSS_DOMAIN_ID_REGEX.test(sid) ? { sessionID: sid } : {}),
    };
  } catch {
    return null;
  }
}

export function stripCrossDomainHash(hash?: string | null): string {
  if (!hash || typeof hash !== 'string') return '';
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!trimmed.includes('ph_cid=') && !trimmed.includes('ph_sid=')) return hash;
  const remaining = trimmed
    .split('&')
    .filter((part) => part && !part.startsWith('ph_cid=') && !part.startsWith('ph_sid='));
  return remaining.length > 0 ? `#${remaining.join('&')}` : '';
}

export function matchVeritasEcosystemHost(
  hostname: string
): { property: string; stitch: boolean } | null {
  const lower = hostname.trim().toLowerCase();
  if (!lower) return null;
  for (const entry of VERITAS_ECOSYSTEM_PROPERTIES) {
    if (lower === entry.suffix || lower.endsWith(`.${entry.suffix}`)) {
      return { property: entry.property, stitch: entry.stitch };
    }
  }
  return null;
}

export function decorateCrossDomainUrl(
  rawHref: string,
  options: {
    ctaLocation?: string;
    sourcePage?: string;
    distinctId?: string;
    sessionId?: string;
    currentHostname?: string;
  } = {}
): string {
  if (!rawHref || typeof rawHref !== 'string') return rawHref;
  try {
    const url = new URL(rawHref);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return rawHref;
    const targetHost = url.hostname.toLowerCase();
    const currentHost = (options.currentHostname || '').toLowerCase();
    if (currentHost && targetHost === currentHost) return rawHref;
    // Same-root .getpathport.com links share the cross-subdomain cookie automatically
    if (targetHost === 'getpathport.com' || targetHost.endsWith('.getpathport.com')) {
      return rawHref;
    }

    const ecosystem = matchVeritasEcosystemHost(targetHost);
    if (!ecosystem) return rawHref;

    if (!url.searchParams.has('utm_source')) {
      url.searchParams.set('utm_source', 'pathport');
    }
    if (!url.searchParams.has('utm_medium')) {
      url.searchParams.set('utm_medium', 'product_site');
    }
    if (!url.searchParams.has('utm_campaign')) {
      url.searchParams.set('utm_campaign', 'cross_property_journey');
    }
    const contentSlug = sanitizeUtmValue(
      (options.ctaLocation || options.sourcePage || 'site').replace(/[^a-zA-Z0-9._-]/g, '_')
    );
    if (contentSlug && !url.searchParams.has('utm_content')) {
      url.searchParams.set('utm_content', contentSlug);
    }

    if (ecosystem.stitch && options.distinctId && CROSS_DOMAIN_ID_REGEX.test(options.distinctId)) {
      const existingHash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
      const hashParams = new URLSearchParams(existingHash.includes('=') ? existingHash : '');
      hashParams.set('ph_cid', options.distinctId);
      if (options.sessionId && CROSS_DOMAIN_ID_REGEX.test(options.sessionId)) {
        hashParams.set('ph_sid', options.sessionId);
      }
      url.hash = hashParams.toString();
    }

    return url.toString();
  } catch {
    return rawHref;
  }
}

function getAttributionSuperProps(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const params = new URLSearchParams(window.location.search);
    const candidate: Record<string, string> = {};
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) {
      const clean = sanitizeUtmValue(params.get(key));
      if (clean) candidate[key] = clean;
    }
    const rawExisting = window.sessionStorage?.getItem(UTM_STORAGE_KEY);
    const existing = rawExisting ? (JSON.parse(rawExisting) as Record<string, unknown>) : {};
    const merged: Record<string, string> = {};
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) {
      const prev = typeof existing[key] === 'string' ? sanitizeUtmValue(existing[key]) : undefined;
      if (prev) merged[key] = prev;
      if (candidate[key]) merged[key] = candidate[key];
    }
    const cleanRef = sanitizeAnalyticsUrl(document.referrer);
    if (cleanRef) {
      merged.referrer = cleanRef;
    } else if (typeof existing.referrer === 'string') {
      const prevRef = sanitizeAnalyticsUrl(existing.referrer);
      if (prevRef) merged.referrer = prevRef;
    }
    window.sessionStorage?.setItem(UTM_STORAGE_KEY, JSON.stringify(merged));
    return merged;
  } catch {
    return {};
  }
}

export function isAllowedEventName(event: string): event is AllowedEventName {
  return Object.prototype.hasOwnProperty.call(ALLOWED_EVENT_PROPERTIES, event);
}

export function sanitizeEventPayload(
  event: string,
  properties?: Record<string, unknown>
): Record<string, unknown> | null {
  if (!isAllowedEventName(event)) return null;
  const allowlist = ALLOWED_EVENT_PROPERTIES[event];
  const safe: Record<string, unknown> = {};

  if (!properties) return safe;

  for (const key of allowlist) {
    if (BEFORE_SEND_SCRUB_KEYS.has(key.toLowerCase())) continue;
    const rawVal = properties[key];
    if (rawVal === undefined || rawVal === null) continue;

    if (key === 'source_page' && typeof rawVal === 'string') {
      safe[key] = sanitizePathname(rawVal);
    } else if (typeof rawVal === 'string') {
      const trimmed = rawVal.trim();
      if (SAFE_ID_REGEX.test(trimmed) && !trimmed.includes('@')) {
        safe[key] = trimmed;
      }
    }
  }

  return safe;
}

export interface PostHogEventLike {
  event: string;
  properties?: Record<string, unknown>;
  $set?: Record<string, unknown>;
  $set_once?: Record<string, unknown>;
}

export interface SanitizePostHogContext {
  origin: string;
  pathname: string;
  referrer?: string | null;
  attributionSuperProps: Record<string, unknown>;
}

function scrubPiiKeysFromRecord(record: Record<string, unknown>): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (BEFORE_SEND_SCRUB_KEYS.has(key.toLowerCase())) continue;
    cleaned[key] = value;
  }
  return cleaned;
}

export function sanitizePostHogEvent<T extends PostHogEventLike>(
  event: T | null | undefined,
  context: SanitizePostHogContext
): T | null {
  if (!event) return null;
  if (event.event === '$snapshot') return event;

  const props: Record<string, unknown> = { ...(event.properties || {}) };
  for (const key of Object.keys(props)) {
    if (BEFORE_SEND_SCRUB_KEYS.has(key.toLowerCase())) {
      delete props[key];
    }
  }
  delete props.$raw_current_url;

  const pathNow = sanitizePathname(context.pathname);
  props.$current_url = `${context.origin}${pathNow}`;
  props.$pathname = pathNow;

  const refNow = sanitizeAnalyticsUrl(context.referrer);
  if (refNow) {
    props.$referrer = refNow;
  } else {
    delete props.$referrer;
  }

  for (const urlKey of URL_PROPERTY_KEYS) {
    if (urlKey === '$current_url' || urlKey === '$referrer') continue;
    const val = props[urlKey];
    if (typeof val === 'string') {
      const clean = sanitizeAnalyticsUrl(val);
      if (clean) props[urlKey] = clean;
      else delete props[urlKey];
    }
  }

  for (const pathKey of PATHNAME_PROPERTY_KEYS) {
    if (pathKey === '$pathname') continue;
    if (typeof props[pathKey] === 'string') {
      props[pathKey] = sanitizePathname(props[pathKey]);
    }
  }

  if (event.event === '$$heatmap') {
    const rawHeatmapData = props.$heatmap_data;
    if (rawHeatmapData && typeof rawHeatmapData === 'object' && !Array.isArray(rawHeatmapData)) {
      const sanitizedHeatmapData: Record<string, unknown[]> = {};
      for (const [rawUrl, points] of Object.entries(
        rawHeatmapData as Record<string, unknown>
      )) {
        if (!Array.isArray(points)) continue;
        const cleanUrl = sanitizeAnalyticsUrl(rawUrl) || `${context.origin}${pathNow}`;
        if (!sanitizedHeatmapData[cleanUrl]) {
          sanitizedHeatmapData[cleanUrl] = [];
        }
        sanitizedHeatmapData[cleanUrl].push(...points);
      }
      props.$heatmap_data = sanitizedHeatmapData;
    }
    event.properties = props;
    return event;
  }

  if (ALLOWED_POSTHOG_SYSTEM_EVENTS.has(event.event)) {
    event.properties = { ...props, ...context.attributionSuperProps };

    // Preserve top-level event.$set (used by PostHog surveys), scrubbing only PII keys
    if (event.$set && typeof event.$set === 'object') {
      const cleanedSet = scrubPiiKeysFromRecord(event.$set);
      if (Object.keys(cleanedSet).length > 0) {
        event.$set = cleanedSet;
      } else {
        delete event.$set;
      }
    }
    if (event.$set_once && typeof event.$set_once === 'object') {
      const cleanedSetOnce = scrubPiiKeysFromRecord(event.$set_once);
      if (Object.keys(cleanedSetOnce).length > 0) {
        event.$set_once = cleanedSetOnce;
      } else {
        delete event.$set_once;
      }
    }

    return event;
  }

  const safeProps = sanitizeEventPayload(event.event, props);
  if (!safeProps) return null;

  const preservedSystemProps: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (
      key === 'token' ||
      key === 'distinct_id' ||
      (key.startsWith('$') && key !== '$set' && key !== '$set_once')
    ) {
      preservedSystemProps[key] = value;
    }
  }

  event.properties = {
    ...preservedSystemProps,
    ...context.attributionSuperProps,
    ...safeProps,
    $current_url: props.$current_url,
    $pathname: pathNow,
  };
  return event;
}

export async function initPostHog(): Promise<PostHog | null> {
  if (posthogInstance) return posthogInstance;
  if (initPromise) return initPromise;
  if (typeof window === 'undefined' || isPrivacySignalEnabled()) return null;

  const enabledFlag = resolveEnv('POSTHOG_ENABLED');
  if (enabledFlag !== undefined && enabledFlag.toLowerCase() === 'false') {
    return null;
  }

  const configuredKey = resolveEnv('POSTHOG_KEY');
  const apiKey = (configuredKey !== undefined ? configuredKey : DEFAULT_PATHPORT_POSTHOG_KEY).trim();
  if (!apiKey) return null;

  const hostNow = window.location.hostname.toLowerCase();
  const isLocalHost = hostNow === 'localhost' || hostNow === '127.0.0.1';
  const isPreviewHost = hostNow.endsWith('.pages.dev');
  const configuredHost = resolveEnv('POSTHOG_HOST')?.trim();
  const apiHost =
    configuredHost || (isLocalHost ? 'https://us.i.posthog.com' : '/ingest');

  initPromise = (async () => {
    try {
      const crossDomainBootstrap = parseCrossDomainHash(window.location.hash);
      if (crossDomainBootstrap) {
        try {
          const scrubbedHash = stripCrossDomainHash(window.location.hash);
          window.history.replaceState(
            window.history.state,
            '',
            `${window.location.pathname}${window.location.search}${scrubbedHash}`
          );
        } catch {
          // Ignore history errors
        }
      }

      const { default: posthog } = await import('posthog-js');
      const attributionSuperProps: Record<string, unknown> = {
        ...getBaseAnalyticsProperties(hostNow),
        ...getAttributionSuperProps(),
      };

      posthog.init(apiKey, {
        api_host: apiHost,
        ui_host: 'https://us.posthog.com',
        persistence: 'localStorage+cookie',
        cross_subdomain_cookie: !isLocalHost && !isPreviewHost,
        person_profiles: 'identified_only',
        capture_pageview: false,
        capture_pageleave: true,
        autocapture: {
          capture_copied_text: false,
          capture_value_css_selector_allowlist: [],
        },
        rageclick: true,
        capture_dead_clicks: true,
        capture_heatmaps: true,
        capture_performance: {
          web_vitals: true,
        },
        capture_exceptions: true,
        disable_session_recording: false,
        session_recording: {
          maskAllInputs: true,
          recordHeaders: false,
          recordBody: false,
        },
        disable_surveys: false,
        disable_web_experiments: false,
        ...(crossDomainBootstrap ? { bootstrap: crossDomainBootstrap } : {}),
        before_send: (event) =>
          sanitizePostHogEvent(event, {
            origin: window.location.origin,
            pathname: window.location.pathname,
            referrer: document.referrer,
            attributionSuperProps,
          }),
      });

      posthog.register(attributionSuperProps);
      posthogInstance = posthog;

      while (pendingEvents.length > 0) {
        const queued = pendingEvents.shift();
        if (queued) {
          posthog.capture(queued.event, {
            ...attributionSuperProps,
            ...queued.properties,
          });
        }
      }

      return posthog;
    } catch {
      return null;
    }
  })();

  return initPromise;
}

export async function trackPageView(pathname?: string): Promise<void> {
  const ph = posthogInstance ?? (await initPostHog());
  if (!ph || typeof window === 'undefined') return;
  try {
    const cleanPath = sanitizePathname(pathname ?? window.location.pathname);
    if (cleanPath === lastTrackedPath) return;
    lastTrackedPath = cleanPath;

    const cleanReferrer = sanitizeAnalyticsUrl(document.referrer);
    ph.capture('$pageview', {
      $pathname: cleanPath,
      $current_url: `${window.location.origin}${cleanPath}`,
      ...(cleanReferrer ? { $referrer: cleanReferrer } : {}),
      ...getBaseAnalyticsProperties(window.location.hostname),
    });
  } catch {
    // Fail silently
  }
}

export function captureEvent(
  event: AllowedEventName,
  properties?: Record<string, unknown>
): void {
  if (typeof window === 'undefined' || isPrivacySignalEnabled()) return;
  try {
    const sanitized = sanitizeEventPayload(event, properties);
    if (!sanitized) return;
    const payload = {
      ...getBaseAnalyticsProperties(window.location.hostname),
      ...sanitized,
    };
    if (posthogInstance) {
      posthogInstance.capture(event, payload);
    } else {
      pendingEvents.push({ event, properties: payload });
      void initPostHog();
    }
  } catch {
    // Non-blocking telemetry
  }
}

export function getPostHogDistinctId(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return posthogInstance?.get_distinct_id?.();
  } catch {
    return undefined;
  }
}

export function getPostHogSessionId(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return posthogInstance?.get_session_id?.();
  } catch {
    return undefined;
  }
}

export function trackCtaClick(meta: {
  ctaId: string;
  ctaLocation?: string;
  destinationHost?: string;
  destinationType?: string;
  sourcePage?: string;
}): void {
  if (typeof window === 'undefined') return;
  captureEvent('cta_clicked', {
    cta_id: meta.ctaId,
    cta_location: meta.ctaLocation || 'page_link',
    destination_host: meta.destinationHost,
    destination_type: meta.destinationType,
    source_page: meta.sourcePage ?? window.location.pathname,
  });
}

export function trackRenewalCalculatorUsed(mode: 'state' | 'national', selection: string): void {
  if (typeof window === 'undefined') return;
  captureEvent('renewal_calculator_used', {
    mode,
    selection,
    source_page: window.location.pathname,
  });
}

export function trackLeadModalOpened(meta: {
  intent?: string;
  source?: string;
  primaryState?: string;
}): void {
  if (typeof window === 'undefined') return;
  captureEvent('lead_modal_opened', {
    intent: meta.intent,
    source: meta.source,
    primary_state: meta.primaryState,
    source_page: window.location.pathname,
  });
}

export function trackLeadFormStarted(intent: string): void {
  if (typeof window === 'undefined') return;
  captureEvent('lead_form_started', {
    intent,
    source_page: window.location.pathname,
  });
}

export function trackLeadFormSubmitted(meta: {
  intent: string;
  organizationScale?: string;
  primaryState?: string;
}): void {
  if (typeof window === 'undefined') return;
  captureEvent('lead_form_submitted', {
    intent: meta.intent,
    organization_scale: meta.organizationScale,
    primary_state: meta.primaryState,
    source_page: window.location.pathname,
  });
}

if (typeof window !== 'undefined') {
  const scheduleAnalytics =
    typeof window.requestIdleCallback === 'function'
      ? (cb: () => void) => window.requestIdleCallback(cb, { timeout: 2000 })
      : (cb: () => void) => window.setTimeout(cb, 1);

  scheduleAnalytics(() => {
    void initPostHog().then((ph) => {
      if (ph) {
        void trackPageView(window.location.pathname);
      }
    });
  });

  document.addEventListener(
    'click',
    (evt) => {
      const target = evt.target as HTMLElement | null;
      const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const rawHref = anchor.getAttribute('href') || '';
      if (!rawHref) return;
      const sourcePage = sanitizePathname(window.location.pathname);
      const ctaLocation =
        anchor.dataset.ctaLocation ||
        (anchor.closest('header, nav')
          ? 'header'
          : anchor.closest('footer')
            ? 'footer'
            : 'page_link');
      const ctaId = anchor.dataset.ctaId || 'link';

      if (rawHref.startsWith('mailto:')) {
        trackCtaClick({
          ctaId,
          ctaLocation,
          destinationType: 'email',
          sourcePage,
        });
        return;
      }

      if (!rawHref.startsWith('http')) return;
      try {
        const parsed = new URL(anchor.href);
        const destHost = parsed.hostname.toLowerCase();
        const hostNow = window.location.hostname.toLowerCase();

        if (destHost === 'app.getpathport.com' || destHost.endsWith('.getpathport.com')) {
          if (destHost !== hostNow) {
            trackCtaClick({
              ctaId: ctaId === 'link' ? 'app_handoff' : ctaId,
              ctaLocation,
              destinationHost: destHost,
              destinationType: 'app',
              sourcePage,
            });
          }
          return;
        }

        const eco = matchVeritasEcosystemHost(destHost);
        if (eco && destHost !== hostNow) {
          const decorated = decorateCrossDomainUrl(anchor.href, {
            ctaLocation,
            sourcePage,
            distinctId: getPostHogDistinctId(),
            sessionId: getPostHogSessionId(),
            currentHostname: hostNow,
          });
          if (decorated && decorated !== anchor.href) {
            anchor.href = decorated;
          }
          captureEvent('product_outbound_clicked', {
            destination_product: eco.property,
            cta_location: ctaLocation,
            destination_host: destHost,
            source_page: sourcePage,
          });
          trackCtaClick({
            ctaId,
            ctaLocation,
            destinationHost: destHost,
            destinationType: 'ecosystem_site',
            sourcePage,
          });
        }
      } catch {
        // Ignore malformed URLs
      }
    },
    true
  );
}
