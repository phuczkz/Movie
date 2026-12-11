import { useState, useRef, useMemo, useCallback, useEffect } from "react";
import { getMoviePosterFallbackGroups, isSlowVodUrl } from "@/utils/image-helper.js";

const DEFAULT_FALLBACK = "https://placehold.co/600x900/0f172a/94a3b8?text=loading";

// Global cache các URL đã tải thành công trong session (giới hạn kích thước)
const MAX_LOADED_CACHE = 2000;
const globalLoadedImageCache = new Set();

const markImageLoaded = (url) => {
  if (!url) return;
  if (!globalLoadedImageCache.has(url) && globalLoadedImageCache.size >= MAX_LOADED_CACHE) {
    let pruned = 0;
    for (const key of globalLoadedImageCache) {
      globalLoadedImageCache.delete(key);
      pruned += 1;
      if (pruned >= 200) break;
    }
  }
  globalLoadedImageCache.add(url);
};

// Global concurrency limiter cho Image probe để tránh bão request làm nghẽn connection pool
const MAX_CONCURRENT_PROBES = 10;
let activeProbeCount = 0;
const probeQueue = [];

const pumpProbeQueue = () => {
  while (activeProbeCount < MAX_CONCURRENT_PROBES && probeQueue.length > 0) {
    const task = probeQueue.shift();
    if (task && !task.cancelled) {
      activeProbeCount += 1;
      task.start();
    }
  }
};

/**
 * Custom hook to manage movie image fallback URL chains with smart timeout.
 * Automatically cycles through direct CDN, worker proxy, and alternate extensions.
 * Implements a concurrency-limited probe with client-side timeout (2.2s for slow vod, 3.5s otherwise)
 * to prevent hanging HTTP connections and browser connection pool starvation.
 *
 * @param {Object} movie - Movie data object containing poster_url, thumb_url, etc.
 * @param {number} [width=360] - Optimization target width
 * @param {number} [quality=80] - Optimization quality (1-100)
 * @param {string} [fallbackUrl=DEFAULT_FALLBACK] - Final fallback placeholder URL
 * @param {Function} [onLoadedOrFailed] - Callback when image finishes loading or exhausts all retries
 * @param {"poster"|"thumb"} [preferred="poster"] - "poster" | "thumb"
 * @param {Object} [options]
 * @param {boolean} [options.enabled=true] - Defer background probe/timeout until visible
 * @param {boolean} [options.priority=false] - Prioritize probe at front of queue
 * @returns {{ posterSrc: string, handlePosterError: Function, handlePosterLoad: Function, isLoaded: boolean, posterFallbackChain: string[] }}
 */
export const usePosterFallback = (
  movie,
  width = 360,
  quality = 80,
  fallbackUrl = DEFAULT_FALLBACK,
  onLoadedOrFailed,
  preferred = "poster",
  options = {}
) => {
  const { enabled = true, priority = false } = options;

  const { chain: posterFallbackChain, primaryCount } = useMemo(() => {
    return getMoviePosterFallbackGroups(movie, width, quality, preferred);
  }, [movie, width, quality, preferred]);

  const [prevChain, setPrevChain] = useState(posterFallbackChain);
  const [retryIndex, setRetryIndex] = useState(0);
  const [loadedUrl, setLoadedUrl] = useState(null);
  const timerRef = useRef(null);
  const activeCleanupRef = useRef(null);
  const onLoadedOrFailedRef = useRef(onLoadedOrFailed);

  useEffect(() => {
    onLoadedOrFailedRef.current = onLoadedOrFailed;
  }, [onLoadedOrFailed]);

  // Khi movie hoặc chain thay đổi, reset lại index và loadedUrl trong render
  if (prevChain !== posterFallbackChain) {
    setPrevChain(posterFallbackChain);
    setRetryIndex(0);
    setLoadedUrl(null);
  }

  const currentSrc =
    retryIndex < posterFallbackChain.length
      ? posterFallbackChain[retryIndex]
      : fallbackUrl;

  const isLoaded = Boolean(
    !currentSrc ||
    currentSrc === fallbackUrl ||
    globalLoadedImageCache.has(currentSrc) ||
    loadedUrl === currentSrc
  );

  const advanceToNext = useCallback((failedSrc) => {
    if (activeCleanupRef.current) {
      const cleanup = activeCleanupRef.current;
      activeCleanupRef.current = null;
      cleanup();
    }
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setRetryIndex((prev) => {
      // Đảm bảo không bị nhảy cóc (double-increment) khi cả thẻ <img> DOM và probe nền cùng báo lỗi cho một URL
      if (failedSrc && posterFallbackChain[prev] !== failedSrc) {
        return prev;
      }
      const nextIdx = prev + 1;
      if (nextIdx >= posterFallbackChain.length && typeof onLoadedOrFailedRef.current === "function") {
        onLoadedOrFailedRef.current();
      }
      return nextIdx;
    });
  }, [posterFallbackChain]);

  const handlePosterError = useCallback(() => {
    advanceToNext(currentSrc);
  }, [advanceToNext, currentSrc]);

  const handlePosterLoad = useCallback(() => {
    if (activeCleanupRef.current) {
      const cleanup = activeCleanupRef.current;
      activeCleanupRef.current = null;
      cleanup();
    }
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (currentSrc && currentSrc !== fallbackUrl) {
      markImageLoaded(currentSrc);
    }
    setLoadedUrl(currentSrc);
    if (typeof onLoadedOrFailedRef.current === "function") {
      onLoadedOrFailedRef.current();
    }
  }, [currentSrc, fallbackUrl]);

  const isLastPrimaryBeforeSecondary =
    primaryCount > 0 &&
    retryIndex === primaryCount - 1 &&
    posterFallbackChain.length > primaryCount;
  // Tránh timeout quá sớm trên Mobile làm nhảy từ ảnh dọc (poster) sang ảnh ngang (thumb).
  // Chỉ chuyển sang secondary nhanh nếu thực sự lỗi (onerror), còn timeout sẽ chờ lâu hơn ở ứng viên primary cuối.
  const timeoutMs = isLastPrimaryBeforeSecondary
    ? (isSlowVodUrl(currentSrc) ? 10000 : 12000)
    : (isSlowVodUrl(currentSrc) ? 3500 : 5000);

  // Bộ đếm Timeout cho từng candidate URL (chỉ kích hoạt khi enabled & theo hàng đợi giới hạn đồng thời)
  useEffect(() => {
    if (!enabled || !currentSrc || currentSrc === fallbackUrl) return;

    if (globalLoadedImageCache.has(currentSrc)) {
      return;
    }

    let isCancelled = false;
    let effectDisposed = false;
    let started = false;
    let released = false;
    let probe = null;
    let task = null;

    const releaseSlot = () => {
      if (started && !released) {
        released = true;
        activeProbeCount = Math.max(0, activeProbeCount - 1);
        pumpProbeQueue();
      }
    };

    const cleanupTask = () => {
      isCancelled = true;
      if (task) task.cancelled = true;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (probe) {
        probe.onload = null;
        probe.onerror = null;
        probe.src = "";
        probe = null;
      }
      releaseSlot();
    };

    task = {
      cancelled: false,
      start: () => {
        if (isCancelled) return;
        started = true;

        if (globalLoadedImageCache.has(currentSrc)) {
          releaseSlot();
          if (!effectDisposed) setLoadedUrl(currentSrc);
          return;
        }

        probe = new Image();

        probe.onload = () => {
          if (isCancelled) return;
          markImageLoaded(currentSrc);
          cleanupTask();
          if (!effectDisposed) setLoadedUrl(currentSrc);
        };

        probe.onerror = () => {
          if (isCancelled) return;
          cleanupTask();
          advanceToNext(currentSrc);
        };

        timerRef.current = setTimeout(() => {
          if (isCancelled) return;
          cleanupTask();
          advanceToNext(currentSrc);
        }, timeoutMs);

        probe.src = currentSrc;

        if (probe.complete && probe.naturalWidth > 0) {
          markImageLoaded(currentSrc);
          cleanupTask();
          queueMicrotask(() => {
            if (!effectDisposed) setLoadedUrl(currentSrc);
          });
        }
      },
    };

    activeCleanupRef.current = cleanupTask;

    if (priority) {
      probeQueue.unshift(task);
    } else {
      probeQueue.push(task);
    }
    pumpProbeQueue();

    return () => {
      effectDisposed = true;
      if (activeCleanupRef.current === cleanupTask) {
        activeCleanupRef.current = null;
      }
      cleanupTask();
    };
  }, [enabled, priority, currentSrc, advanceToNext, fallbackUrl, timeoutMs]);

  return {
    posterSrc: currentSrc,
    handlePosterError,
    handlePosterLoad,
    isLoaded,
    posterFallbackChain,
  };
};

export default usePosterFallback;
