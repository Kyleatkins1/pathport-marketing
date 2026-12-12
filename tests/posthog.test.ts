import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decorateCrossDomainUrl,
  getBaseAnalyticsProperties,
  sanitizePostHogEvent,
  type PostHogEventLike,
} from '../src/lib/posthog.ts';

test('allows session replays, heatmaps, autocapture, web vitals, errors, flags, and surveys while scrubbing PII', () => {
  const attributionSuperProps = {
    ...getBaseAnalyticsProperties('getpathport.com'),
    utm_source: 'linkedin',
  };
  const context = {
    origin: 'https://getpathport.com',
    pathname: '/for/nurses/?email=bad@example.com&token=secret',
    referrer: 'https://veritastech.io/products?secret=1',
    attributionSuperProps,
  };

  // 1. $snapshot is returned untouched
  const snapshotEvent: PostHogEventLike = {
    event: '$snapshot',
    properties: {
      token: 'phc_test_key',
      $session_id: 'sess_456',
      $window_id: 'win_789',
      $snapshot_bytes: 128,
      $snapshot_data: [{ type: 2, data: { node: 'root' }, timestamp: 123456 }],
    },
  };
  const snapshotResult = sanitizePostHogEvent(snapshotEvent, context);
  assert.equal(snapshotResult, snapshotEvent);
  assert.equal(snapshotResult?.properties?.$snapshot_bytes, 128);

  // 2. $$heatmap normalizes URL keys, merges colliding normalized URLs, and keeps ingestion metadata
  const heatmapResult = sanitizePostHogEvent(
    {
      event: '$$heatmap',
      properties: {
        token: 'phc_test_key',
        distinct_id: 'anon_123',
        $session_id: 'sess_456',
        email: 'user@example.com',
        $heatmap_data: {
          'https://getpathport.com/mypath?email=user@example.com#hero': [
            { x: 10, y: 20, target_fixed: false, type: 'click' },
          ],
          'https://getpathport.com/mypath?token=abc': [
            { x: 30, y: 40, target_fixed: false, type: 'rageclick' },
          ],
          'https://getpathport.com/user@example.com/profile?foo=bar': [
            { x: 50, y: 60, target_fixed: false, type: 'mousemove' },
          ],
        },
      },
    },
    context
  );
  assert.ok(heatmapResult);
  assert.equal(heatmapResult.properties?.token, 'phc_test_key');
  assert.equal(heatmapResult.properties?.distinct_id, 'anon_123');
  assert.equal(heatmapResult.properties?.$session_id, 'sess_456');
  assert.equal(heatmapResult.properties?.email, undefined);
  assert.deepEqual(heatmapResult.properties?.$heatmap_data, {
    'https://getpathport.com/mypath': [
      { x: 10, y: 20, target_fixed: false, type: 'click' },
      { x: 30, y: 40, target_fixed: false, type: 'rageclick' },
    ],
    'https://getpathport.com/[redacted]/profile': [
      { x: 50, y: 60, target_fixed: false, type: 'mousemove' },
    ],
  });

  // 3. System, survey, and flag events pass through with PostHog properties & top-level $set while scrubbing PII
  const systemCases: Array<{
    event: string;
    extraProps: Record<string, unknown>;
    extraTopLevel?: Record<string, unknown>;
  }> = [
    { event: '$pageview', extraProps: {} },
    { event: '$pageleave', extraProps: { $prev_pageview_max_scroll_percentage: 0.75 } },
    { event: '$autocapture', extraProps: { $event_type: 'click', $elements: [{ tag_name: 'button' }] } },
    { event: '$rageclick', extraProps: { $elements: [{ tag_name: 'a' }] } },
    { event: '$dead_click', extraProps: { $dead_click_scroll_delay_ms: 150 } },
    { event: '$dead_swipe', extraProps: { $dead_swipe_direction: 'left', $dead_swipe_distance_px: 45 } },
    { event: '$web_vitals', extraProps: { $web_vitals_LCP_value: 1120, $web_vitals_INP_value: 48 } },
    { event: '$exception', extraProps: { $exception_list: [{ type: 'Error', value: 'Boom' }] } },
    { event: '$feature_flag_called', extraProps: { $feature_flag: 'hero-variant', $feature_flag_response: 'test' } },
    { event: '$feature_enrollment_update', extraProps: { $feature_flag: 'beta-opt-in', $feature_enrollment: true } },
    { event: 'survey shown', extraProps: { $survey_id: 'srv_1' } },
    {
      event: 'survey sent',
      extraProps: { $survey_id: 'srv_1', $survey_response: 'Helpful!' },
      extraTopLevel: { $set: { '$survey_responded/srv_1': true, email: 'leak@example.com' } },
    },
    {
      event: 'survey dismissed',
      extraProps: { $survey_id: 'srv_1' },
      extraTopLevel: { $set: { '$survey_dismissed/srv_1': true } },
    },
    { event: 'survey abandoned', extraProps: { $survey_id: 'srv_1' } },
  ];

  for (const tc of systemCases) {
    const input: PostHogEventLike = {
      event: tc.event,
      ...(tc.extraTopLevel || {}),
      properties: {
        token: 'phc_test_key',
        distinct_id: 'anon_123',
        $session_id: 'sess_456',
        email: 'user@example.com',
        phone: '555-1212',
        message: 'sensitive body',
        $search: '?secret=1',
        query: 'secret query',
        turnstile_token: 'cf-tok',
        ...tc.extraProps,
      },
    };
    const result = sanitizePostHogEvent(input, context);
    assert.ok(result, `Expected ${tc.event} to pass through`);
    assert.equal(result.properties?.token, 'phc_test_key');
    assert.equal(result.properties?.distinct_id, 'anon_123');
    assert.equal(result.properties?.$session_id, 'sess_456');
    assert.equal(result.properties?.product, 'pathport');
    assert.equal(result.properties?.utm_source, 'linkedin');
    assert.equal(result.properties?.$current_url, 'https://getpathport.com/for/nurses/');
    assert.equal(result.properties?.$pathname, '/for/nurses/');
    assert.equal(result.properties?.$referrer, 'https://veritastech.io/products');
    assert.equal(result.properties?.email, undefined);
    assert.equal(result.properties?.phone, undefined);
    assert.equal(result.properties?.message, undefined);
    assert.equal(result.properties?.$search, undefined);
    assert.equal(result.properties?.query, undefined);
    assert.equal(result.properties?.turnstile_token, undefined);

    for (const [k, v] of Object.entries(tc.extraProps)) {
      assert.deepEqual(result.properties?.[k], v);
    }
    if (tc.extraTopLevel?.$set) {
      const resultSet = result.$set as Record<string, unknown>;
      assert.equal(resultSet.email, undefined);
      for (const [k, v] of Object.entries(tc.extraTopLevel.$set as Record<string, unknown>)) {
        if (k !== 'email') {
          assert.equal(resultSet[k], v);
        }
      }
    }
  }

  // Allowed custom event keeps allowlisted metadata and drops PII
  const customResult = sanitizePostHogEvent(
    {
      event: 'lead_form_submitted',
      properties: {
        token: 'phc_test_key',
        distinct_id: 'anon_123',
        intent: 'workplace',
        organization_scale: '50-250',
        primary_state: 'GA',
        source_page: '/for/enterprise/?email=foo@bar.com',
        email: 'user@example.com',
      },
    },
    context
  );
  assert.ok(customResult);
  assert.equal(customResult.properties?.intent, 'workplace');
  assert.equal(customResult.properties?.source_page, '/for/enterprise/');
  assert.equal(customResult.properties?.email, undefined);

  const outboundResult = sanitizePostHogEvent(
    {
      event: 'product_outbound_clicked',
      properties: {
        token: 'phc_test_key',
        distinct_id: 'anon_123',
        destination_product: 'quill',
        cta_location: 'footer',
        destination_host: 'writewithquill.com',
        source_page: '/',
      },
    },
    context
  );
  assert.ok(outboundResult);
  assert.equal(outboundResult.properties?.destination_product, 'quill');

  const calcResult = sanitizePostHogEvent(
    {
      event: 'renewal_calculator_used',
      properties: {
        token: 'phc_test_key',
        distinct_id: 'anon_123',
        mode: 'state',
        selection: 'GA',
        source_page: '/tools/renewal-calculator/',
      },
    },
    context
  );
  assert.ok(calcResult);
  assert.equal(calcResult.properties?.selection, 'GA');

  const sameRoot = decorateCrossDomainUrl('https://app.getpathport.com/auth?signup=true', {
    distinctId: 'anon_123456',
    sessionId: 'sess_123456',
    currentHostname: 'getpathport.com',
  });
  assert.equal(sameRoot, 'https://app.getpathport.com/auth?signup=true');

  const crossDomain = decorateCrossDomainUrl('https://veritastech.io/', {
    ctaLocation: 'footer',
    distinctId: 'anon_123456',
    sessionId: 'sess_123456',
    currentHostname: 'getpathport.com',
  });
  assert.match(crossDomain, /utm_source=pathport/);
  assert.match(crossDomain, /#ph_cid=anon_123456&ph_sid=sess_123456/);

  // 4. Unknown custom events are dropped
  assert.equal(
    sanitizePostHogEvent(
      { event: 'unknown_custom_event', properties: { token: 'phc_test_key', distinct_id: 'anon_123' } },
      context
    ),
    null
  );
});
