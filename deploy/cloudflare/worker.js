export default {
  async fetch(request, env) {
    if (!env.ACTIVE_ORIGIN || !env.ORIGIN_AUTH_TOKEN) {
      return new Response('Service not configured', { status: 503 });
    }

    let origin;
    try {
      origin = new URL(env.ACTIVE_ORIGIN);
    } catch {
      return new Response('Invalid upstream configuration', { status: 503 });
    }
    if (origin.protocol !== 'https:' || !origin.hostname.endsWith('.onrender.com')) {
      return new Response('Invalid upstream configuration', { status: 503 });
    }

    const incoming = new URL(request.url);
    const target = new URL(incoming.pathname + incoming.search, origin);
    const headers = new Headers(request.headers);
    headers.delete('host');
    headers.set('X-Origin-Token', env.ORIGIN_AUTH_TOKEN);

    const init = {
      method: request.method,
      headers,
      redirect: 'manual',
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      init.body = request.body;
    }

    return fetch(new Request(target, init));
  },
};
