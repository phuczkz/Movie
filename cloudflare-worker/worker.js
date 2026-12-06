/**
 * Cloudflare Worker — Stream Proxy cho khophim.io.vn
 *
 * Proxy video HLS (.m3u8 + .ts segments) và TMDB API.
 */

const DEFAULT_ALLOWED_ORIGINS = [
  "https://khophim.io.vn",
  "https://www.khophim.io.vn",
  "http://localhost:5173",
  "https://hlsjs.video-dev.org",
  "https://movie-dev-78f25.web.app",
];

const DEFAULT_ALLOWED_HOSTS = [
  "kkphimplayer7.com",
  "kkphimplayer261206.com",
  "opstream11.com",
  "phimapi.com",
  "phimimg.com",
  ""
];

function getListFromEnv(env, key, fallback = []) {
  const value = env?.[key];

  if (!value || typeof value !== "string") {
    return fallback;
  }

  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function buildCorsHeaders(request, env) {
  const allowedOrigins = getListFromEnv(
    env,
    "ALLOWED_ORIGINS",
    DEFAULT_ALLOWED_ORIGINS
  );

  const requestOrigin = request.headers.get("Origin");
  let allowOrigin = allowedOrigins[0] || "*";

  if (requestOrigin) {
    if (allowedOrigins.includes(requestOrigin)) {
      allowOrigin = requestOrigin;
    } else {
      // Auto-allow localhost and 127.0.0.1 with any port for local development convenience.
      try {
        const url = new URL(requestOrigin);
        if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
          allowOrigin = requestOrigin;
        }
      } catch { /* Ignore invalid origin URLs */ }
    }
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers":
      "Range, Content-Type, Accept, Origin, If-None-Match, If-Modified-Since",
    "Access-Control-Expose-Headers":
      "Content-Length, Content-Range, Content-Type, Accept-Ranges, Cache-Control, ETag, Last-Modified",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function jsonResponse(data, status, corsHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function isAllowedHost(hostname, allowedHosts) {
  if (!hostname || !Array.isArray(allowedHosts) || allowedHosts.length === 0) {
    return false;
  }

  const normalizedHostname = hostname.toLowerCase();

  return allowedHosts.some((host) => {
    const normalizedHost = host.toLowerCase();
    return (
      normalizedHostname === normalizedHost ||
      normalizedHostname.endsWith(`.${normalizedHost}`)
    );
  });
}

function isPrivateIpv4Tuple(parts) {
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function parseIpv4(host) {
  const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!match) return null;
  const parts = match.slice(1).map((n) => Number(n));
  if (parts.some((n) => n < 0 || n > 255)) return null;
  return parts;
}

function isBlockedPrivateHost(hostname) {
  if (!hostname || typeof hostname !== "string") return true;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal"
  ) {
    return true;
  }

  // Block integer / hex obfuscated IPv4 hostnames (e.g. 2130706433, 0x7f000001)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true;
  }

  const ipv4 = parseIpv4(host);
  if (ipv4) {
    return isPrivateIpv4Tuple(ipv4);
  }

  // IPv6 loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10), IPv4-mapped
  if (host.includes(":")) {
    if (host === "::" || host === "::1") return true;
    if (/^(fc|fd)[0-9a-f]{2}:/i.test(host) || /^fe[89ab][0-9a-f]:/i.test(host)) {
      return true;
    }
    if (host.startsWith("::ffff:")) {
      const mapped = host.slice("::ffff:".length);
      const mappedIpv4 = parseIpv4(mapped);
      return mappedIpv4 ? isPrivateIpv4Tuple(mappedIpv4) : true;
    }
  }

  return false;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

class RedirectValidationError extends Error {
  constructor(message, status = 403) {
    super(message);
    this.status = status;
  }
}

/**
 * Fetch a URL while manually validating every HTTP redirect hop against SSRF/whitelist rules.
 * Returns { response, finalUrl }.
 */
async function fetchWithSafeRedirects(
  initialUrl,
  buildFetchOptions,
  validateTargetUrl,
  maxRedirects = 4
) {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await fetch(currentUrl, {
      ...buildFetchOptions(currentUrl),
      redirect: "manual",
    });

    if (!REDIRECT_STATUSES.has(response.status)) {
      return { response, finalUrl: currentUrl };
    }

    const location = response.headers.get("Location");
    if (!location) {
      return { response, finalUrl: currentUrl };
    }

    try {
      await response.body?.cancel?.();
    } catch {
      /* ignore */
    }

    let nextUrl;
    try {
      nextUrl = new URL(location, currentUrl);
    } catch {
      throw new RedirectValidationError("Invalid redirect URL", 502);
    }

    if (!["http:", "https:"].includes(nextUrl.protocol)) {
      throw new RedirectValidationError("Invalid redirect protocol", 403);
    }

    const validationError = validateTargetUrl(nextUrl);
    if (validationError) {
      throw new RedirectValidationError(
        validationError.message,
        validationError.status
      );
    }

    currentUrl = nextUrl.toString();
  }

  throw new RedirectValidationError("Too many redirects", 502);
}

function buildUpstreamHeaders(request, targetUrl) {
  const headers = new Headers();

  // Forward standard client headers to keep the request as transparent and legitimate as possible.
  const passHeaders = [
    "Accept",
    "Accept-Language",
    "Range",
    "If-None-Match",
    "If-Modified-Since",
  ];

  for (const headerName of passHeaders) {
    const value = request.headers.get(headerName);
    if (value) {
      headers.set(headerName, value);
    }
  }

  // Explicitly override Referer and Origin to prevent Cloudflare Worker from forwarding the client's values automatically.
  // We set Referer to the target URL's origin to make it look like a same-site request, which is universally allowed by CDNs.
  try {
    const targetOrigin = new URL(targetUrl).origin;
    headers.set("Referer", targetOrigin + "/");
    headers.set("Origin", targetOrigin);
  } catch {
    headers.set("Referer", "");
    headers.set("Origin", "");
  }

  return headers;
}

function proxifyUrl(rawUrl, baseUrl, requestUrl) {
  let workerOrigin = "";

  try {
    const parsedRequest = new URL(requestUrl);
    // Force https for production domains to avoid Mixed Content issues on HTTPS players.
    if (parsedRequest.hostname !== "localhost" && parsedRequest.hostname !== "127.0.0.1") {
      parsedRequest.protocol = "https:";
    }
    workerOrigin = parsedRequest.origin;
  } catch {
    return rawUrl;
  }

  try {
    const absoluteUrl = new URL(rawUrl, baseUrl);

    if (!["http:", "https:"].includes(absoluteUrl.protocol)) {
      return rawUrl;
    }

    return `${workerOrigin}/?url=${encodeURIComponent(absoluteUrl.href)}`;
  } catch {
    return rawUrl;
  }
}

function rewriteM3u8(content, baseUrl, requestUrl) {
  if (!content || typeof content !== "string") {
    return content;
  }

  return content
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();

      if (!trimmed) {
        return line;
      }

      if (trimmed.startsWith("#")) {
        if (!trimmed.includes('URI="')) {
          return line;
        }

        return line.replace(/URI="([^"]+)"/g, (match, uri) => {
          try {
            const absoluteUrl = new URL(uri, baseUrl);
            if (isMediaSegment(absoluteUrl.pathname)) {
              return `URI="${absoluteUrl.href}"`;
            }
          } catch { /* Ignore malformed URIs in M3U8 headers */ }
          const proxied = proxifyUrl(uri, baseUrl, requestUrl);
          return `URI="${proxied}"`;
        });
      }

      try {
        const absoluteUrl = new URL(trimmed, baseUrl);
        if (isMediaSegment(absoluteUrl.pathname)) {
          return absoluteUrl.href;
        }
      } catch { /* Ignore lines that are not valid URLs */ }

      return proxifyUrl(trimmed, baseUrl, requestUrl);
    })
    .join("\n");
}

function copySelectedUpstreamHeaders(upstream, corsHeaders) {
  const headers = new Headers(corsHeaders);

  const contentType = upstream.headers.get("Content-Type");
  const contentLength = upstream.headers.get("Content-Length");
  const contentRange = upstream.headers.get("Content-Range");
  const acceptRanges = upstream.headers.get("Accept-Ranges");
  const etag = upstream.headers.get("ETag");
  const lastModified = upstream.headers.get("Last-Modified");
  const contentDisposition = upstream.headers.get("Content-Disposition");

  if (contentType) headers.set("Content-Type", contentType);
  if (contentLength) headers.set("Content-Length", contentLength);
  if (contentRange) headers.set("Content-Range", contentRange);
  if (acceptRanges) headers.set("Accept-Ranges", acceptRanges);
  if (etag) headers.set("ETag", etag);
  if (lastModified) headers.set("Last-Modified", lastModified);
  if (contentDisposition) {
    headers.set("Content-Disposition", contentDisposition);
  }

  return headers;
}

function isMediaSegment(pathname) {
  const path = pathname.toLowerCase();

  return (
    path.endsWith(".ts") ||
    path.endsWith(".m4s") ||
    path.endsWith(".mp4") ||
    path.endsWith(".aac") ||
    path.endsWith(".mp3") ||
    path.endsWith(".vtt") ||
    path.endsWith(".srt")
  );
}

/**
 * Whitelist of image source domains allowed through the /img/ proxy.
 * Requests for domains not in this list will be rejected.
 */
const IMAGE_ALLOWED_HOSTS = [
  "phimimg.com",
  "image.tmdb.org",
  "images.unsplash.com",
];

/**
 * Handle /img/ route — Image proxy with Cloudflare edge caching.
 *
 * Fetches images directly from allowed source domains, sets long-lived
 * cache headers, and stores them in Cloudflare's edge cache.
 *
 * Query params:
 *   - url (required): The source image URL to proxy.
 *
 * Cache strategy:
 *   - Cache-Control: public, max-age=31536000, immutable (1 year)
 *   - Cloudflare edge cache via caches.default API
 *   - Cache miss: fetch from origin (~200-400ms)
 *   - Cache hit: served from nearest Cloudflare PoP (~10-50ms)
 */
async function handleImage(request, env, ctx, corsHeaders) {
  const url = new URL(request.url);
  const targetUrl = url.searchParams.get("url");

  if (!targetUrl) {
    return jsonResponse(
      { error: "Missing ?url= parameter" },
      400,
      corsHeaders
    );
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(targetUrl);
    if (!["http:", "https:"].includes(parsedTarget.protocol)) {
      throw new Error("Invalid protocol");
    }
  } catch {
    return jsonResponse(
      { error: "Invalid image URL" },
      400,
      corsHeaders
    );
  }

  const validateImageTarget = (parsed) => {
    if (isBlockedPrivateHost(parsed.hostname)) {
      return { message: "Blocked private host", status: 403 };
    }
    if (!isAllowedHost(parsed.hostname, IMAGE_ALLOWED_HOSTS)) {
      return { message: "Image host not allowed", status: 403 };
    }
    return null;
  };

  const initialValidationError = validateImageTarget(parsedTarget);
  if (initialValidationError) {
    return jsonResponse(
      { error: initialValidationError.message },
      initialValidationError.status,
      corsHeaders
    );
  }

  // Check Cloudflare edge cache first (only for GET without Range)
  const cache = caches.default;
  const cacheKey = new Request(request.url, { method: "GET" });

  if (request.method === "GET") {
    const cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) {
      const headers = new Headers(cachedResponse.headers);
      Object.entries(corsHeaders).forEach(([key, value]) => {
        headers.set(key, value);
      });
      return new Response(cachedResponse.body, {
        status: cachedResponse.status,
        statusText: cachedResponse.statusText,
        headers,
      });
    }
  }

  // Cache miss — fetch from origin
  try {
    // Timeout upstream fetch after 4 seconds to prevent hanging on throttled origins
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), 4000);

    const onClientAbort = () => timeoutController.abort();
    if (request.signal) {
      request.signal.addEventListener("abort", onClientAbort);
    }

    let upstream;
    try {
      const result = await fetchWithSafeRedirects(
        targetUrl,
        (hopUrl) => {
          const upstreamHeaders = buildUpstreamHeaders(request, hopUrl);
          // Accept any image format from origin
          upstreamHeaders.set("Accept", "image/webp,image/avif,image/*,*/*");
          return {
            method: "GET",
            headers: upstreamHeaders,
            signal: timeoutController.signal,
            cf: {
              cacheEverything: true,
              cacheTtl: 2592000, // Cache for 30 days on Cloudflare edge
            },
          };
        },
        validateImageTarget
      );
      upstream = result.response;
    } finally {
      clearTimeout(timer);
      if (request.signal) {
        request.signal.removeEventListener("abort", onClientAbort);
      }
    }

    if (!upstream.ok) {
      return jsonResponse(
        { error: `Image origin returned ${upstream.status}` },
        upstream.status,
        corsHeaders
      );
    }

    // Validate response is actually an image
    const contentType = upstream.headers.get("Content-Type") || "";
    if (!contentType.startsWith("image/")) {
      return jsonResponse(
        { error: "Origin did not return an image" },
        502,
        corsHeaders
      );
    }

    // Build response with long-lived cache headers
    const responseHeaders = new Headers(corsHeaders);
    responseHeaders.set("Content-Type", contentType);

    const contentLength = upstream.headers.get("Content-Length");
    if (contentLength) {
      responseHeaders.set("Content-Length", contentLength);
    }

    const etag = upstream.headers.get("ETag");
    if (etag) {
      responseHeaders.set("ETag", etag);
    }

    const lastModified = upstream.headers.get("Last-Modified");
    if (lastModified) {
      responseHeaders.set("Last-Modified", lastModified);
    }

    // Cache for 1 year — images are immutable content-addressed assets
    responseHeaders.set(
      "Cache-Control",
      "public, max-age=31536000, immutable"
    );

    const response = new Response(upstream.body, {
      status: 200,
      headers: responseHeaders,
    });

    // Store in Cloudflare edge cache asynchronously
    if (request.method === "GET") {
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
    }

    return response;
  } catch (err) {
    const status = err instanceof RedirectValidationError ? err.status : 502;
    return jsonResponse(
      {
        error: "Image proxy error",
        message: err instanceof Error ? err.message : "Unknown error",
      },
      status,
      corsHeaders
    );
  }
}

async function handleTmdb(request, env, corsHeaders) {
  const url = new URL(request.url);
  const tmdbPath = url.pathname.replace(/^\/tmdb\/?/, "");

  if (!tmdbPath || tmdbPath.includes("..") || /^https?:/i.test(tmdbPath)) {
    return jsonResponse(
      { error: "Invalid TMDB path" },
      400,
      corsHeaders
    );
  }

  const TMDB_KEY = env?.TMDB_API_KEY;

  if (!TMDB_KEY) {
    return jsonResponse(
      { error: "TMDB_API_KEY not configured on worker" },
      500,
      corsHeaders
    );
  }

  const tmdbUrl = new URL(`https://api.themoviedb.org/3/${tmdbPath}`);
  if (
    tmdbUrl.origin !== "https://api.themoviedb.org" ||
    !tmdbUrl.pathname.startsWith("/3/")
  ) {
    return jsonResponse(
      { error: "Invalid TMDB path" },
      400,
      corsHeaders
    );
  }

  url.searchParams.forEach((value, key) => {
    if (key !== "api_key") {
      tmdbUrl.searchParams.set(key, value);
    }
  });

  tmdbUrl.searchParams.set("api_key", TMDB_KEY);

  try {
    const tmdbRes = await fetch(tmdbUrl.toString(), {
      method: request.method,
      headers: {
        Accept: "application/json",
      },
      redirect: "manual",
      signal: request.signal, // Hủy tải từ TMDB nếu client hủy
      cf: {
        cacheEverything: true,
        cacheTtl: 14400 // Cache 4 hours
      }
    });

    const headers = new Headers(corsHeaders);
    headers.set("Content-Type", "application/json; charset=utf-8");
    headers.set("Cache-Control", "public, max-age=14400");

    if (request.method === "HEAD") {
      return new Response(null, {
        status: tmdbRes.status,
        headers,
      });
    }

    return new Response(tmdbRes.body, {
      status: tmdbRes.status,
      headers,
    });
  } catch {
    return jsonResponse(
      { error: "TMDB proxy failed" },
      502,
      corsHeaders
    );
  }
}

export default {
  async fetch(request, env, ctx) {
    const corsHeaders = buildCorsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders,
      });
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse(
        { error: "Method not allowed" },
        405,
        corsHeaders
      );
    }

    const requestUrl = new URL(request.url);

    if (requestUrl.pathname.startsWith("/tmdb")) {
      return handleTmdb(request, env, corsHeaders);
    }

    // Image proxy route — direct fetch + Cloudflare edge cache
    if (requestUrl.pathname.startsWith("/img")) {
      return handleImage(request, env, ctx, corsHeaders);
    }

    const targetUrl = requestUrl.searchParams.get("url");

    if (!targetUrl && requestUrl.pathname === "/") {
      return jsonResponse(
        {
          status: "ok",
          service: "stream-proxy",
        },
        200,
        corsHeaders
      );
    }

    if (!targetUrl) {
      return jsonResponse(
        { error: "Missing ?url= parameter" },
        400,
        corsHeaders
      );
    }

    let parsedTarget;

    try {
      parsedTarget = new URL(targetUrl);

      if (!["http:", "https:"].includes(parsedTarget.protocol)) {
        throw new Error("Invalid protocol");
      }
    } catch {
      return jsonResponse(
        { error: "Invalid URL" },
        400,
        corsHeaders
      );
    }

    const allowedHosts = getListFromEnv(
      env,
      "ALLOWED_HOSTS",
      DEFAULT_ALLOWED_HOSTS
    );

    const allowAllHosts = env?.ALLOW_ALL_HOSTS === "true";

    const validateProxyTarget = (parsed) => {
      if (isBlockedPrivateHost(parsed.hostname)) {
        return { message: "Blocked private host", status: 403 };
      }
      if (!allowAllHosts && !isAllowedHost(parsed.hostname, allowedHosts)) {
        return {
          message:
            "Host not allowed. Configure ALLOWED_HOSTS in Worker variables.",
          status: 403,
        };
      }
      return null;
    };

    const initialValidationError = validateProxyTarget(parsedTarget);
    if (initialValidationError) {
      return jsonResponse(
        { error: initialValidationError.message },
        initialValidationError.status,
        corsHeaders
      );
    }

    const hasRange = request.headers.has("Range");
    const isGet = request.method === "GET";
    const cache = caches.default;
    const cacheKey = new Request(request.url, {
      method: "GET",
    });

    if (isGet && !hasRange) {
      const cachedResponse = await cache.match(cacheKey);

      if (cachedResponse) {
        const headers = new Headers(cachedResponse.headers);

        Object.entries(corsHeaders).forEach(([key, value]) => {
          headers.set(key, value);
        });

        return new Response(cachedResponse.body, {
          status: cachedResponse.status,
          statusText: cachedResponse.statusText,
          headers,
        });
      }
    }

    try {
      const { response: upstream, finalUrl } = await fetchWithSafeRedirects(
        targetUrl,
        (hopUrl) => {
          const hopPath = new URL(hopUrl).pathname;
          return {
            method: request.method,
            headers: buildUpstreamHeaders(request, hopUrl),
            signal: request.signal, // QUAN TRỌNG: Hủy tải từ server gốc nếu người dùng tua video
            cf: isMediaSegment(hopPath)
              ? { cacheEverything: true, cacheTtl: 86400 }
              : {},
          };
        },
        validateProxyTarget
      );

      if (
        !upstream.ok &&
        upstream.status !== 206 &&
        upstream.status !== 304
      ) {
        return jsonResponse(
          { error: `Upstream returned ${upstream.status}` },
          upstream.status,
          corsHeaders
        );
      }

      const finalParsed = new URL(finalUrl);
      const pathname = finalParsed.pathname.toLowerCase();
      const contentType = upstream.headers.get("Content-Type") || "";

      const isM3u8 =
        pathname.endsWith(".m3u8") ||
        contentType.includes("mpegurl") ||
        contentType.includes("m3u8");

      if (request.method === "HEAD") {
        const headers = copySelectedUpstreamHeaders(upstream, corsHeaders);

        return new Response(null, {
          status: upstream.status,
          headers,
        });
      }

      if (isM3u8) {
        const originalText = await upstream.text();
        const rewrittenText = rewriteM3u8(
          originalText,
          finalUrl,
          request.url
        );

        const isVodPlaylist = rewrittenText.includes("#EXT-X-ENDLIST");

        const headers = new Headers(corsHeaders);
        headers.set(
          "Content-Type",
          "application/vnd.apple.mpegurl; charset=utf-8"
        );
        headers.set(
          "Cache-Control",
          isVodPlaylist ? "public, max-age=600" : "no-store"
        );

        const response = new Response(rewrittenText, {
          status: upstream.status,
          headers,
        });

        if (
          isGet &&
          !hasRange &&
          upstream.status === 200 &&
          isVodPlaylist
        ) {
          ctx.waitUntil(cache.put(cacheKey, response.clone()));
        }

        return response;
      }

      const headers = copySelectedUpstreamHeaders(upstream, corsHeaders);

      if (isMediaSegment(pathname)) {
        headers.set("Cache-Control", "public, max-age=86400");
      } else {
        headers.set("Cache-Control", "no-store");
      }

      const response = new Response(upstream.body, {
        status: upstream.status,
        headers,
      });

      if (
        isGet &&
        !hasRange &&
        upstream.status === 200 &&
        isMediaSegment(pathname)
      ) {
        ctx.waitUntil(cache.put(cacheKey, response.clone()));
      }

      return response;
    } catch (err) {
      const status = err instanceof RedirectValidationError ? err.status : 502;
      return jsonResponse(
        {
          error: "Proxy error",
          message: err instanceof Error ? err.message : "Unknown error",
        },
        status,
        corsHeaders
      );
    }
  },
};
