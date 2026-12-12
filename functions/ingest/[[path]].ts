const POSTHOG_API_HOST = 'us.i.posthog.com';
const POSTHOG_ASSETS_HOST = 'us-assets.i.posthog.com';

export const onRequest: PagesFunction = async ({ request }) => {
  const url = new URL(request.url);
  const pathAfterIngest = url.pathname.replace(/^\/ingest/, '') || '/';
  const isAsset =
    pathAfterIngest.startsWith('/static/') || pathAfterIngest.startsWith('/array/');
  const targetHost = isAsset ? POSTHOG_ASSETS_HOST : POSTHOG_API_HOST;

  const targetUrl = new URL(`https://${targetHost}${pathAfterIngest}${url.search}`);
  if (targetUrl.hostname !== targetHost) {
    return new Response(JSON.stringify({ error: 'invalid_target' }), {
      status: 400,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  const proxyHeaders = new Headers(request.headers);
  proxyHeaders.set('Host', targetHost);
  proxyHeaders.delete('cookie');
  proxyHeaders.delete('authorization');

  const init: RequestInit = {
    method: request.method,
    headers: proxyHeaders,
    redirect: 'follow',
    signal: AbortSignal.timeout(10_000),
  };

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    init.body = request.body;
  }

  try {
    const response = await fetch(targetUrl.toString(), init);
    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete('set-cookie');
    responseHeaders.set('X-Robots-Tag', 'noindex, nofollow');

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
    return new Response(
      JSON.stringify({ error: isTimeout ? 'upstream_timeout' : 'upstream_unavailable' }),
      {
        status: isTimeout ? 504 : 502,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'X-Robots-Tag': 'noindex, nofollow',
        },
      }
    );
  }
};
