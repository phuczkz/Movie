import axios from "axios";
import { createRequestTracker, isRequestCanceled } from "@/api/client";
import { filterAdultMovies, isAdultMovie, isForbiddenGenre } from '@/utils/filter';
import { normalizeImageUrl } from '@/utils/image-helper';
import {
  getSecondaryLatest,
  getSecondarySeries,
  getSecondarySingle,
  getSecondaryDangChieu,
  getSecondaryHoatHinh,
  getSecondaryByCategory,
  getSecondaryByCountry,
  getSecondaryByYear,
  searchSecondaryApi,
  trackSecondaryController,
  cancelAllSecondaryRequests,
} from "./supplementalApi";

// Helpers to escape and decode HTML entities for search queries and display names
const decodeHtmlEntities = (str = "") => {
  if (!str) return "";
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&apos;/g, "'");
};

const normalizeCompareText = (text = "") =>
  (text || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .trim()
    .replace(/\s+/g, " ");

const apiBase = import.meta.env.VITE_KKPHIM_API;
const imageCdn = (import.meta.env.VITE_KKPHIM_IMAGE_CDN || "").replace(
  /\/$/,
  ""
);
const placeholder = "https://placehold.co/600x900/0f172a/94a3b8?text=No+Image";

// ── Request cancellation system (mirrors client.js) ──
const kkphimTracker = createRequestTracker();

const kkphim = axios.create({
  baseURL: apiBase,
  timeout: 8000,
});

// Auto-attach epoch-tagged AbortController and normalize image paths
kkphimTracker.attachInterceptors(
  kkphim,
  (error) =>
    error?.response?.data?.msg ||
    error?.response?.data?.message ||
    error.message ||
    "KKphim request failed"
);

kkphim.interceptors.response.use((response) => {
  // Patch image paths for KKPhim Format 2 API which omits the date folder in poster_url
  const data = response.data;
  if (data?.data?.items && data?.data?.seoOnPage?.og_image) {
    const items = data.data.items;
    const ogImages = Array.isArray(data.data.seoOnPage.og_image) ? data.data.seoOnPage.og_image : [];
    const cdn = data.data.APP_DOMAIN_CDN_IMAGE || "https://img.phimapi.com";

    items.forEach((item) => {
      if (!item.poster_url) return;

      // Special case: KKphim list API returns danviet.vn without i.ex-cdn.com
      if (item.poster_url.includes("danviet.vn/files/") && !item.poster_url.includes("i.ex-cdn.com")) {
        const after = item.poster_url.substring(item.poster_url.indexOf("danviet.vn/files/"));
        item.poster_url = `https://i.ex-cdn.com/${after}`;
        return;
      }

      // Check if poster is already a full external URL or domain (e.g. danviet.vn/...)
      if (item.poster_url.startsWith("http://") || item.poster_url.startsWith("https://")) {
        // already full URL
      } else if (/^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}\//.test(item.poster_url)) {
        item.poster_url = `https://${item.poster_url}`;
      } else {
        const p_file = item.poster_url.split('/').pop();
        const t_file = (item.thumb_url || '').split('/').pop();

        const p_full = ogImages.find(img => typeof img === "string" && img.endsWith('/' + p_file));
        if (p_full) {
          if (p_full.includes("danviet.vn/files/") && !p_full.includes("i.ex-cdn.com")) {
            const after = p_full.substring(p_full.indexOf("danviet.vn/files/"));
            item.poster_url = `https://i.ex-cdn.com/${after}`;
          } else if (p_full.startsWith("http://") || p_full.startsWith("https://")) {
            item.poster_url = p_full;
          } else if (/^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}\//.test(p_full)) {
            item.poster_url = `https://${p_full}`;
          } else {
            item.poster_url = `${cdn}/${p_full.replace(/^\//, '')}`;
          }

          // Only overwrite thumb if thumb doesn't already have its own folder
          if (t_file && item.thumb_url && !item.thumb_url.includes('/') && !p_full.includes('.')) {
            const folder = p_full.substring(0, p_full.lastIndexOf('/'));
            item.thumb_url = `${cdn}/${folder}/${t_file}`;
          }
        }
      }

      if (item.thumb_url && /^([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}\//.test(item.thumb_url)) {
        item.thumb_url = `https://${item.thumb_url}`;
      }
    });
  }

  return response;
});

export const trackKKphimController = kkphimTracker.trackController;

/**
 * Cancel pending KKphim and Secondary API requests (optionally before `beforeEpoch`).
 */
export const cancelAllKKphimRequests = (beforeEpoch) => {
  kkphimTracker.cancelAll(beforeEpoch);
  cancelAllSecondaryRequests(beforeEpoch);
};

const normalizePosterUrl = (url = "") => {
  const trimmed = (url || "").trim();
  if (!trimmed) return placeholder;
  return normalizeImageUrl(trimmed, imageCdn || "https://phimimg.com");
};

const normalizeKKphimMovie = (raw = {}) => {
  const poster_url = normalizePosterUrl(raw.poster_url || raw.thumb_url);
  const thumb_url = normalizePosterUrl(
    raw.banner || raw.backdrop_url || raw.thumb_url || raw.poster_url
  );

  return {
    slug: raw.slug || raw._id || raw.id || "unknown",
    name: decodeHtmlEntities(raw.name || raw.title || null),
    origin_name: decodeHtmlEntities(raw.origin_name || ""),
    poster_url,
    thumb_url,
    year: raw.year,
    episode_current: raw.episode_current || raw.status || "",
    episode_total: raw.episode_total || "",
    quality: raw.quality || "",
    style: raw.style || "",
    lang: raw.lang || "",
    lang_key: Array.isArray(raw.lang_key) ? raw.lang_key : [],
    last_episodes: Array.isArray(raw.last_episodes) ? raw.last_episodes : [],
    episodes: Array.isArray(raw.episodes) ? raw.episodes : [],
    time: raw.time || "",
    category: raw.category || [],
    country: raw.country || [],
    content: raw.content || "",
    type: raw.type || "",
    status: raw.status || "",
    actor: raw.actor || [],
    director: raw.director || [],
    trailer_url: raw.trailer_url || "",
    // Expose TMDB metadata (id, type, etc.) for direct asset lookup
    tmdb: raw.tmdb || null,
    origin: raw,
    _source: "kkphim",
  };
};

const uniqueBySlug = (items = []) => {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const key = item?.slug || item?._id || item?.id;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
};

const extractPagination = (data, rawItemsLength = 0, page = 1) => {
  const p = data?.data?.params?.pagination || data?.pagination || data?.data?.pagination;
  const totalPages = Number(p?.totalPages) || (rawItemsLength >= 24 ? page + 1 : page);
  const totalItems = Number(p?.totalItems) || (rawItemsLength || 0);
  const currentPage = Number(p?.currentPage) || page;
  const totalItemsPerPage = Number(p?.totalItemsPerPage) || 24;
  return {
    totalPages: Math.max(1, totalPages),
    totalItems,
    currentPage,
    totalItemsPerPage,
    hasNext: totalPages > currentPage,
  };
};

const attachPagination = (list, pagination) => {
  if (Array.isArray(list)) {
    list.pagination = pagination;
    list.totalPages = pagination.totalPages;
    list.totalItems = pagination.totalItems;
    list.currentPage = pagination.currentPage;
    list.hasNext = pagination.hasNext;
  }
  return list;
};

/**
 * Merges primary (KKphim) and secondary (NguonC) list results.
 * - Spans totalPages and totalItems across both sources.
 * - For category / list browsing: serves KKphim items on available pages.
 *   Does NOT append secondary items to the bottom of the page when KKphim already has items,
 *   preventing mismatched posters / different image styles.
 * - When KKphim has no items (e.g. page beyond KKphim range or KKphim errored/empty),
 *   seamlessly supplies from NguonC.
 * - For search (isSearch = true): combines KKphim results with unique matches from NguonC.
 */
const mergeListResults = (kkResult = [], secResult = [], page = 1, isSearch = false) => {
  const kkPagination = kkResult.pagination || {
    totalPages: kkResult.totalPages || (kkResult.length ? 1 : 0),
    totalItems: kkResult.totalItems || kkResult.length,
    currentPage: page,
  };
  const secPagination = secResult.pagination || {
    totalPages: secResult.totalPages || (secResult.length ? 1 : 0),
    totalItems: secResult.totalItems || secResult.length,
    currentPage: page,
  };

  const totalPages = Math.max(
    Number(kkPagination.totalPages) || 0,
    Number(secPagination.totalPages) || 0,
    1
  );
  const totalItems = Math.max(
    Number(kkPagination.totalItems) || 0,
    Number(secPagination.totalItems) || 0,
    kkResult.length + secResult.length
  );

  const pagination = {
    totalPages,
    totalItems,
    currentPage: page,
    totalItemsPerPage: 24,
    hasNext: totalPages > page,
  };

  // Case 1: KKphim has no items for this page (e.g. page beyond KKphim range or KKphim errored/empty)
  if (!kkResult.length) {
    return attachPagination(secResult, pagination);
  }

  // Case 2: Secondary source has no items
  if (!secResult.length) {
    return attachPagination(kkResult, pagination);
  }

  // For category/list browsing: When KKphim (primary) already has items,
  // do NOT append secondary items to the bottom of the page.
  // This ensures 100% consistent 24 posters from KKphim without weird/different images at the bottom.
  if (!isSearch) {
    return attachPagination(kkResult, pagination);
  }

  // Case 3 (Only for search): Combine KKphim results with unique matches from secondary source
  const seenSlugs = new Set();
  const seenNames = new Set();
  for (const it of kkResult) {
    if (it.slug) seenSlugs.add(it.slug.toLowerCase().trim());
    if (it.name) seenNames.add(normalizeCompareText(it.name));
  }

  const supplemental = [];
  for (const it of secResult) {
    const s = (it.slug || "").toLowerCase().trim();
    const n = normalizeCompareText(it.name || "");
    if (s && !seenSlugs.has(s) && n && !seenNames.has(n)) {
      seenSlugs.add(s);
      seenNames.add(n);
      supplemental.push(it);
    }
  }

  const combinedItems = [...kkResult, ...supplemental];
  return attachPagination(combinedItems, pagination);
};

/**
 * Run KKphim and Secondary list fetchers in parallel without letting a throttled
 * secondary API stall the UI once KKphim already responded with items.
 */
const runWithSecondaryGrace = async (
  kkPromise,
  createSecPromise,
  { page = 1, isSearch = false, graceMs = 500, signal: externalSignal } = {}
) => {
  const secController = new AbortController();
  const untrackSec = trackSecondaryController(secController);
  const onExternalAbort = () => secController.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      secController.abort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const secPromise = createSecPromise(secController.signal).catch(() => []);

  let secSettled = false;
  let secValue = [];
  const secTracked = secPromise.then((res) => {
    secSettled = true;
    secValue = Array.isArray(res) ? res : [];
    return secValue;
  });

  let kkList = [];
  try {
    const res = await kkPromise;
    kkList = Array.isArray(res) ? res : [];
  } catch (err) {
    if (isRequestCanceled(err)) {
      secController.abort();
      untrackSec();
      throw err;
    }
    kkList = [];
  }

  if (!secSettled) {
    if (kkList.length > 0) {
      let timerId = null;
      try {
        await Promise.race([
          secTracked,
          new Promise((resolve) => {
            timerId = setTimeout(resolve, graceMs);
          }),
        ]);
      } finally {
        if (timerId) clearTimeout(timerId);
      }
      if (!secSettled) {
        secController.abort();
      }
    } else {
      await secTracked;
    }
  }

  if (externalSignal) {
    externalSignal.removeEventListener("abort", onExternalAbort);
  }
  untrackSec();
  return mergeListResults(kkList, secValue, page, isSearch);
};

const SECONDARY_LIST_MAP = {
  "/danh-sach/phim-moi-cap-nhat": getSecondaryLatest,
  "/danh-sach/phim-bo": getSecondarySeries,
  "/danh-sach/phim-le": getSecondarySingle,
  "/danh-sach/phim-chieu-rap": getSecondaryDangChieu,
  "/danh-sach/hoat-hinh": getSecondaryHoatHinh,
};

const fetchList = async (path, page = 1, extraParams = {}) => {
  if (extraParams.category && isForbiddenGenre(extraParams.category)) {
    return [];
  }
  const config = { params: { page, ...extraParams } };
  const secFetcher = SECONDARY_LIST_MAP[path];

  if (secFetcher) {
    const kkPromise = kkphim.get(path, config).then((res) => {
      const items = res?.data?.data?.items || res?.data?.items || [];
      const pagination = extractPagination(res.data, items.length, page);
      const filtered = filterAdultMovies(uniqueBySlug(items).map(normalizeKKphimMovie));
      return attachPagination(filtered, pagination);
    });

    return runWithSecondaryGrace(
      kkPromise,
      (signal) => secFetcher(page, extraParams, { signal }),
      { page, isSearch: false, graceMs: 500 }
    );
  }

  const { data } = await kkphim.get(path, config);
  const items = data?.data?.items || data?.items || [];
  const pagination = extractPagination(data, items.length, page);
  const filtered = filterAdultMovies(uniqueBySlug(items).map(normalizeKKphimMovie));
  return attachPagination(filtered, pagination);
};

export const getKKphimLatest = (page = 1, extraParams = {}) =>
  fetchList("/danh-sach/phim-moi-cap-nhat", page, extraParams);
export const getKKphimSeries = (page = 1, extraParams = {}) =>
  fetchList("/danh-sach/phim-bo", page, extraParams);
export const getKKphimSingle = (page = 1, extraParams = {}) =>
  fetchList("/danh-sach/phim-le", page, extraParams);
export const getKKphimChieuRap = (page = 1, extraParams = {}) =>
  fetchList("/danh-sach/phim-chieu-rap", page, extraParams);
export const getKKphimHoatHinh = (page = 1, extraParams = {}) =>
  fetchList("/danh-sach/hoat-hinh", page, extraParams);

export const getKKphimDetail = async (slug, options = {}) => {
  const { data } = await kkphim.get(`/phim/${slug}`, {
    signal: options.signal,
  });
  const movieData = data?.data?.item || data?.item || data?.movie || data;
  const movie = normalizeKKphimMovie(movieData);

  if (isAdultMovie(movie)) {
    return { movie: null, episodes: [] };
  }

  const episodesData = movieData?.episodes || data?.episodes || [];
  const episodes = Array.isArray(episodesData)
    ? episodesData.flatMap((server) => {
        const serverName = server?.server_name || server?.name || "";
        const list = server?.server_data || server || [];
        return Array.isArray(list)
          ? list
              .filter((ep) => {
                if (!ep || typeof ep !== "object") return false;
                const hasName = Boolean(ep.name && String(ep.name).trim());
                const hasSlug = Boolean(ep.slug && String(ep.slug).trim());
                const hasLink = Boolean(
                  (ep.link_m3u8 && String(ep.link_m3u8).trim()) ||
                  (ep.link_embed && String(ep.link_embed).trim()) ||
                  (ep.linkplay && String(ep.linkplay).trim())
                );
                return hasName || hasSlug || hasLink;
              })
              .map((ep, idx) => ({
                ...ep,
                server_name: serverName,
                _serverIndex: idx,
              }))
          : [];
      })
    : [];

  return {
    movie,
    episodes: episodes.map((ep, idx) => ({
      name: ep.name || `Tập ${idx + 1}`,
      slug: ep.slug || `ep-${idx + 1}`,
      server_name: ep.server_name || "",
      link_m3u8: ep.link_m3u8 || ep.linkplay || "",
      link_embed: ep.link_embed || "",
      _provider: "kkphim",
    })),
  };
};

export const searchKKphim = async (keyword, page = 1, limit = 24, options = {}) => {
  const cleanKeyword = (keyword || "").toString().trim();
  if (!cleanKeyword) return attachPagination([], extractPagination(null, 0, page));

  const kkPromise = kkphim
    .get("/tim-kiem", {
      params: { keyword: cleanKeyword, page, limit },
      ...(options.signal ? { signal: options.signal } : {}),
    })
    .then((res) => {
      const items = res?.data?.data?.items || res?.data?.items || [];
      const pagination = extractPagination(res.data, items.length, page);
      const filtered = filterAdultMovies(items.map(normalizeKKphimMovie));
      return attachPagination(filtered, pagination);
    });

  return runWithSecondaryGrace(
    kkPromise,
    (signal) => searchSecondaryApi(cleanKeyword, page, { signal }),
    { page, isSearch: true, graceMs: 2500, signal: options.signal }
  );
};

export const getKKphimByYear = async (year, page = 1) => {
  const kkPromise = Promise.all([
    kkphim
      .get("/danh-sach/phim-le", { params: { year, page } })
      .catch(() => ({ data: null })),
    kkphim
      .get("/danh-sach/phim-bo", { params: { year, page } })
      .catch(() => ({ data: null })),
  ]).then(([le, bo]) => {
    const items = [
      ...(le?.data?.data?.items || le?.data?.items || []),
      ...(bo?.data?.data?.items || bo?.data?.items || []),
    ];
    const leTotalPages = Number(le?.data?.data?.params?.pagination?.totalPages) || 0;
    const boTotalPages = Number(bo?.data?.data?.params?.pagination?.totalPages) || 0;
    const totalPages = Math.max(1, leTotalPages, boTotalPages);
    const totalItems =
      (Number(le?.data?.data?.params?.pagination?.totalItems) || 0) +
      (Number(bo?.data?.data?.params?.pagination?.totalItems) || 0);
    const filtered = filterAdultMovies(uniqueBySlug(items).map(normalizeKKphimMovie));
    return attachPagination(filtered, {
      totalPages,
      totalItems,
      currentPage: page,
      totalItemsPerPage: 24,
      hasNext: totalPages > page,
    });
  });

  return runWithSecondaryGrace(
    kkPromise,
    (signal) => getSecondaryByYear(year, page, { signal }),
    { page, isSearch: false, graceMs: 500 }
  );
};

const KNOWN_COUNTRIES = new Set([
  "anh", "ba-lan", "brazil", "bo-dao-nha", "canada", "chau-phi", "ha-lan",
  "han-quoc", "hong-kong", "indonesia", "malaysia", "mexico", "na-uy",
  "nam-phi", "nga", "nhat-ban", "philippines", "phap", "quoc-gia-khac",
  "thai-lan", "tho-nhi-ky", "thuy-si", "thuy-dien", "trung-quoc",
  "tay-ban-nha", "uae", "ukraina", "viet-nam", "au-my", "uc", "y",
  "dan-mach", "dai-loan", "duc", "a-rap-xe-ut", "an-do", "my"
]);

const KNOWN_CATEGORIES = new Set([
  "bi-an", "chien-tranh", "chinh-kich", "co-trang", "gia-dinh", "hai-huoc",
  "hanh-dong", "hinh-su", "hoc-duong", "khoa-hoc", "kinh-di", "kinh-dien",
  "lich-su", "mien-tay", "phim-ngan", "phieu-luu", "than-thoai", "the-thao",
  "tre-em", "tai-lieu", "tam-ly", "tinh-cam", "vien-tuong", "vo-thuat",
  "am-nhac", "hoat-hinh", "phim-bo", "phim-le", "phim-chieu-rap", "phim-moi"
]);

export const isValidCountrySlug = (slug) => {
  if (!slug || typeof slug !== "string") return false;
  return KNOWN_COUNTRIES.has(slug.toLowerCase().trim());
};

export const isValidCategorySlug = (slug) => {
  if (!slug || typeof slug !== "string") return false;
  return KNOWN_CATEGORIES.has(slug.toLowerCase().trim());
};

export const getKKphimByCategory = async (slug, page = 1, extraParams = {}) => {
  if (
    !slug ||
    !isValidCategorySlug(slug) ||
    isForbiddenGenre(slug) ||
    (extraParams.category && isForbiddenGenre(extraParams.category))
  ) {
    return [];
  }
  try {
    const kkPromise = kkphim
      .get(`/the-loai/${slug}`, {
        params: { page, ...extraParams },
      })
      .then((res) => {
        const items = res?.data?.data?.items || res?.data?.items || [];
        const pagination = extractPagination(res.data, items.length, page);
        const filtered = filterAdultMovies(uniqueBySlug(items).map(normalizeKKphimMovie));
        return attachPagination(filtered, pagination);
      });

    return await runWithSecondaryGrace(
      kkPromise,
      (signal) => getSecondaryByCategory(slug, page, extraParams, { signal }),
      { page, isSearch: false, graceMs: 500 }
    );
  } catch (error) {
    if (error?.response?.status === 404) return [];
    throw error;
  }
};

export const getKKphimByCountry = async (slug, page = 1, extraParams = {}) => {
  if (
    !slug ||
    !isValidCountrySlug(slug) ||
    (extraParams.category && isForbiddenGenre(extraParams.category))
  ) {
    return [];
  }
  try {
    const kkPromise = kkphim
      .get(`/quoc-gia/${slug}`, {
        params: { page, ...extraParams },
      })
      .then((res) => {
        const items = res?.data?.data?.items || res?.data?.items || [];
        const pagination = extractPagination(res.data, items.length, page);
        const filtered = filterAdultMovies(uniqueBySlug(items).map(normalizeKKphimMovie));
        return attachPagination(filtered, pagination);
      });

    return await runWithSecondaryGrace(
      kkPromise,
      (signal) => getSecondaryByCountry(slug, page, extraParams, { signal }),
      { page, isSearch: false, graceMs: 500 }
    );
  } catch (error) {
    if (error?.response?.status === 404) return [];
    throw error;
  }
};

const getApiOrigin = () =>
  (import.meta.env.VITE_KKPHIM_API_BASE || "https://phimapi.com").replace(/\/$/, "");

export const getKKphimGenres = async () => {
  try {
    const { data } = await kkphim.get("/the-loai", { baseURL: getApiOrigin() });
    const items = data?.data?.items || data?.items || [];
    items.forEach((item) => {
      if (item?.slug) KNOWN_CATEGORIES.add(item.slug.toLowerCase().trim());
    });
    return items.filter((item) => !isForbiddenGenre(item));
  } catch (error) {
    if (!isRequestCanceled(error)) {
      console.error("getKKphimGenres failed:", error);
    }
    return [];
  }
};

export const getKKphimCountries = async () => {
  try {
    const { data } = await kkphim.get("/quoc-gia", { baseURL: getApiOrigin() });
    const items = data?.data?.items || data?.items || [];
    items.forEach((item) => {
      if (item?.slug) KNOWN_COUNTRIES.add(item.slug.toLowerCase().trim());
    });
    return items;
  } catch (error) {
    if (!isRequestCanceled(error)) {
      console.error("getKKphimCountries failed:", error);
    }
    return [];
  }
};

export const getKKphimYears = async () => {
  try {
    const { data } = await kkphim.get("/nam-phat-hanh", { baseURL: getApiOrigin() });
    const items = data?.data?.items || data?.items || [];
    return items.map((item) => String(item.year || item)).filter(Boolean);
  } catch (error) {
    if (!isRequestCanceled(error)) {
      console.error("getKKphimYears failed:", error);
    }
    return [];
  }
};

export default kkphim;
