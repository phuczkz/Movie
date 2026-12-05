import { useCallback, useEffect, useRef, useMemo, useState, lazy, Suspense } from "react";
import {
  Link,
  useParams,
  useSearchParams,
  useNavigate,
  useLocation,
} from "react-router-dom";
import {
  Globe2,
  Info,
} from "lucide-react";
import { useWatchProgress, MIN_SECONDS_TO_SAVE } from '@/features/movies/hooks/useWatchProgress.js';
import { useAuth } from '@/features/auth/context/AuthContext.jsx';
import { useActorsWithTmdbImages } from '@/features/movies/hooks/useActorsWithTmdbImages.js';
import { useMovieOverride } from '@/features/movies/hooks/useMovieOverride.js';
import { useTrackMovieView } from '@/features/movies/hooks/useTrackMovieView.js';
import { useResolvedMovie, normalizeMovieActors } from '@/features/movies/hooks/useResolvedMovie.js';
import {
  buildWatchUrl,
  normalizeServerLabel,
  parseEpisodeNumber,
  isLastEpisode,
} from '@/utils/episodes.js';

// Sub-components
import PlayerSection from '@/features/movies/components/watch/PlayerSection.jsx';
import WatchSidebar from '@/features/movies/components/watch/WatchSidebar.jsx';
import WatchEpisodeGrid from '@/features/movies/components/watch/WatchEpisodeGrid.jsx';
import WatchMobileTabs from '@/features/movies/components/watch/WatchMobileTabs.jsx';
import ActorSection from '@/features/movies/components/detail/ActorSection.jsx';
import SeasonSelector from '@/components/SeasonSelector.jsx';
import { useSeries } from '@/features/movies/hooks/useSeries.js';
import { useWatchTogetherRoom } from '@/features/movies/hooks/use-watch-together-room.js';
import SEO from '@/components/SEO.jsx';

const Comments = lazy(() => import('@/features/movies/components/Comments.jsx'));
const WatchTogetherModal = lazy(() => import('@/features/movies/components/watch/WatchTogetherModal.jsx'));
const WatchChat = lazy(() => import('@/features/movies/components/watch/WatchChat.jsx'));

const PROVIDER_LABELS = {
  kkphim: "Nguồn 1",
  nguon2: "Nguồn 2",
  backup: "Dự phòng",
};

const normalizeProviderParam = (value) => {
  const lower = (value || "").toString().trim().toLowerCase();
  if (lower === "kkphim") return "kkphim";
  if (lower === "nguon2") return "nguon2";
  if (lower === "backup" || lower === "embed") return "backup";
  return null;
};

const buildEpisodeProviders = (episode) => {
  if (!episode) return {};
  const providers = {};

  if (episode._providers) {
    Object.entries(episode._providers).forEach(([key, val]) => {
      if (val && val.link) {
        // Nhận cả m3u8 lẫn embed vào danh sách providers
        const providerKey = normalizeProviderParam(key) || key;
        providers[providerKey] = val;
      }
    });
  }

  // Fallback: nếu chưa có nguồn m3u8 chính, thử lấy từ field trực tiếp
  const directLink = episode.link_m3u8 || episode.m3u8 || episode.linkplay || episode.link || "";
  const inferredProvider = normalizeProviderParam(episode._provider) || "kkphim";

  if (!providers[inferredProvider]?.link && directLink) {
    const isM3u8 = directLink.includes(".m3u8") || (
      !directLink.includes("iframe") &&
      !directLink.includes("embed") &&
      !directLink.includes("phimapi.com/player")
    );
    if (isM3u8) {
      providers[inferredProvider] = { link: directLink, kind: "m3u8" };
    }
  }

  // Fallback: nếu chưa có nguồn embed, thử lấy từ field link_embed trực tiếp
  if (!providers["backup"]?.link && episode.link_embed) {
    if (
      episode.link_embed.includes("embed") ||
      episode.link_embed.includes("iframe") ||
      episode.link_embed.includes("phimapi.com/player")
    ) {
      providers["backup"] = { link: episode.link_embed, kind: "embed" };
    }
  }

  return providers;
};

const sortEpisodes = (list = []) =>
  list
    .map((ep, idx) => ({ ep, idx, num: parseEpisodeNumber(ep?.name || ep?.slug) }))
    .sort((a, b) => {
      const aHasNum = a.num !== null && a.num !== undefined;
      const bHasNum = b.num !== null && b.num !== undefined;
      if (aHasNum && bHasNum) return a.num - b.num;
      if (aHasNum) return -1;
      if (bHasNum) return 1;
      return a.idx - b.idx;
    })
    .map(({ ep }) => ep);

const Watch = () => {
  const { slug } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const playerRef = useRef(null);
  const { user, userProfile, loading: authLoading } = useAuth();
  const { saveProgress, forceSave } = useWatchProgress();

  const [params, setParams] = useSearchParams();

  // Freeze initialTime per-episode: đọc từ location.state một lần duy nhất khi tập (episode) thay đổi.
  // Tránh việc setParams (cập nhật URL) làm mất location.state và reset initialTime về 0,
  // nhưng đồng thời đảm bảo chuyển sang tập mới thì initialTime = 0 chứ không kế thừa tập cũ.
  const currentEpisodeSlug = params.get("episode") || "default";
  const initialTime = useMemo(() => {
    return (typeof location.state?.initialTime === "number" && location.state.initialTime > 0)
      ? location.state.initialTime
      : 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, currentEpisodeSlug]);

  const progressRef = useRef({ currentTime: 0, duration: 0 });
  const failedProvidersRef = useRef(new Set());
  const [deferLoad, setDeferLoad] = useState(false);
  const [mobileTab, setMobileTab] = useState("episodes");

  // Prevent duplicate rendering on mobile by tracking desktop state
  const [isDesktop, setIsDesktop] = useState(
    typeof window !== "undefined" ? window.innerWidth >= 1280 : true
  );

  useEffect(() => {
    const handleResize = () => setIsDesktop(window.innerWidth >= 1280);
    window.addEventListener("resize", handleResize, { passive: true });
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDeferLoad(true), 1000);
    return () => clearTimeout(timer);
  }, []);

  const metaRef = useRef({
    slug: null,
    name: null,
    episodeNumber: null,
    server: null,
    movieName: null,
    posterUrl: null,
  });

  const movieOverride = useMovieOverride(slug);

  const roomId = params.get("room") || null;
  const setRoomId = useCallback(
    (newId) => {
      const nextParams = new URLSearchParams(params);
      if (newId) {
        nextParams.set("room", newId);
      } else {
        nextParams.delete("room");
      }
      setParams(nextParams, { replace: true });
    },
    [params, setParams]
  );

  const [isWatchTogetherModalOpen, setIsWatchTogetherModalOpen] = useState(false);
  const [player, setPlayer] = useState(null);

  const selectedEpisode = params.get("episode");
  const selectedServerParam = params.get("server");
  const selectedProviderParam = normalizeProviderParam(params.get("provider"));

  const [autoProviderState, setAutoProviderState] = useState({
    key: "",
    provider: null,
    notice: "",
  });

  const {
    data,
    baseMovie,
    baseEpisodes,
    isTmdb,
    needsAltSearch,
    loadingAlts,
    bestAltMatch,
    altSlug,
    altDetail,
    loadingAltDetail,
    isLoading,
  } = useResolvedMovie(slug);

  const { groups, currentSeason, nextSeason, isSeries } = useSeries(data?.movie);

  const movie = !isTmdb || !loadingAlts || bestAltMatch ? bestAltMatch || baseMovie : null;
  const episodes = altDetail?.episodes?.length ? altDetail.episodes : baseEpisodes;

  // Comprehensive loading state to prevent flickering during TMDB alternative search
  const isReallyLoading =
    isLoading ||
    (needsAltSearch && loadingAlts) ||
    (altSlug && altSlug !== slug && loadingAltDetail);
  const isNoMovie = !isLoading && !baseMovie && !loadingAlts;

  const serverGroups = useMemo(() => {
    const result = {};
    (Array.isArray(episodes) ? episodes : []).forEach((ep) => {
      if (!ep) return;
      const label = normalizeServerLabel(ep.server_name);
      result[label] = result[label] || [];
      result[label].push(ep);
    });
    return result;
  }, [episodes]);

  const preferredServer = serverGroups.Vietsub?.length
    ? "Vietsub"
    : serverGroups["Thuyết Minh"]?.length
      ? "Thuyết Minh"
      : serverGroups["Lồng Tiếng"]?.length
        ? "Lồng Tiếng"
        : Object.keys(serverGroups)[0];
  const displayEpisodes = useMemo(
    () => serverGroups[preferredServer] || episodes,
    [serverGroups, preferredServer, episodes]
  );
  const requestedServer = normalizeServerLabel(selectedServerParam);
  const activeServer =
    requestedServer && serverGroups[requestedServer]?.length
      ? requestedServer
      : preferredServer;
  const episodesForServer = useMemo(
    () => sortEpisodes(serverGroups[activeServer] || []),
    [serverGroups, activeServer]
  );

  const activeEpisode =
    episodesForServer.find((ep) => ep.slug === selectedEpisode) ||
    episodesForServer[0] ||
    null;
  const playbackScopeKey = `${slug || ""}__${activeServer || ""}__${activeEpisode?.slug || ""}`;

  const autoProviderOverride =
    autoProviderState.key === playbackScopeKey ? autoProviderState.provider : null;
  const autoProviderNotice =
    autoProviderState.key === playbackScopeKey ? autoProviderState.notice : "";
  const episodeProviders = useMemo(
    () => buildEpisodeProviders(activeEpisode),
    [activeEpisode]
  );

  // Auto-dismiss failover toast after 3s without synchronous setState inside useEffect
  useEffect(() => {
    if (!autoProviderNotice) return;
    const timer = setTimeout(() => {
      setAutoProviderState((prev) =>
        prev.key === playbackScopeKey && prev.notice ? { ...prev, notice: "" } : prev
      );
    }, 3000);
    return () => clearTimeout(timer);
  }, [autoProviderNotice, playbackScopeKey]);

  const prevScopeKeyRef = useRef(playbackScopeKey);
  const prevProviderRef = useRef(selectedProviderParam);
  useEffect(() => {
    if (
      playbackScopeKey !== prevScopeKeyRef.current ||
      selectedProviderParam !== prevProviderRef.current
    ) {
      prevScopeKeyRef.current = playbackScopeKey;
      prevProviderRef.current = selectedProviderParam;
      failedProvidersRef.current.clear();
    }
  }, [playbackScopeKey, selectedProviderParam]);

  // Providers có link m3u8 thực sự (không tính embed) — dùng cho auto-failover giữa các nguồn m3u8
  const m3u8Providers = Object.entries(episodeProviders).flatMap(([k, v]) =>
    v?.link && v?.kind !== "embed" ? [k] : []
  );
  // Tất cả providers kể cả embed — hiển thị trên UI cho người dùng
  const availableProviders = Object.entries(episodeProviders).flatMap(([k, v]) =>
    v?.link ? [k] : []
  );
  // preferredProvider ưu tiên theo _preferredProvider của tập, nếu không có thì lấy m3u8 đầu tiên hoặc provider đầu tiên có sẵn
  const preferredProvider =
    (activeEpisode?._preferredProvider && episodeProviders[activeEpisode._preferredProvider]?.link
      ? normalizeProviderParam(activeEpisode._preferredProvider)
      : null) ||
    m3u8Providers[0] ||
    availableProviders[0] ||
    null;
  const activeProvider =
    (selectedProviderParam && episodeProviders[selectedProviderParam]?.link
      ? selectedProviderParam
      : null) ||
    (autoProviderOverride && episodeProviders[autoProviderOverride]?.link
      ? autoProviderOverride
      : null) ||
    preferredProvider;
  const activeProviderLabel = PROVIDER_LABELS[activeProvider] || "Mặc định";

  const activeProviderRef = useRef(activeProvider);
  useEffect(() => {
    activeProviderRef.current = activeProvider;
  }, [activeProvider]);

  // Nếu provider hiện tại là nguồn embed, trả về link embed để PlayerSection dùng iframe.
  // Nếu là m3u8, phát trực tiếp qua ArtPlayer + HLS.js.
  const activeProviderData = activeProvider ? episodeProviders[activeProvider] : null;
  const activeSource = activeProviderData?.link
    ? activeProviderData.link
    : activeEpisode?.link_m3u8 &&
        !activeEpisode.link_m3u8.includes("iframe") &&
        !activeEpisode.link_m3u8.includes("embed")
      ? activeEpisode.link_m3u8
      : "";

  const currentIndex = activeEpisode
    ? episodesForServer.findIndex((ep) => ep.slug === activeEpisode.slug)
    : -1;
  const nextEpisode =
    currentIndex >= 0 ? episodesForServer[currentIndex + 1] || null : null;

  const handleProviderChange = useCallback(
    (provider) => {
      const nextParams = new URLSearchParams(params);
      if (provider === "auto") {
        nextParams.delete("provider");
      } else {
        nextParams.set("provider", provider);
      }
      setAutoProviderState({ key: playbackScopeKey, provider: null, notice: "" });
      failedProvidersRef.current.clear();
      setParams(nextParams, { replace: true });
    },
    [params, playbackScopeKey, setParams]
  );

  const handlePlaybackIssue = useCallback(() => {
    const currentProvider = activeProviderRef.current;
    if (!currentProvider) return;

    // Mark the current provider as failed using ref so rapid calls don't re-fail the same provider
    failedProvidersRef.current.add(currentProvider);

    const fallbackProvider = availableProviders.find(
      (p) =>
        p !== currentProvider &&
        !failedProvidersRef.current.has(p) &&
        episodeProviders[p]?.link
    );

    if (fallbackProvider) {
      activeProviderRef.current = fallbackProvider;
      if (params.has("provider")) {
        const nextParams = new URLSearchParams(params);
        nextParams.delete("provider");
        setParams(nextParams, { replace: true });
      }
    }

    setAutoProviderState((prev) => {
      if (fallbackProvider) {
        const fallbackLabel = PROVIDER_LABELS[fallbackProvider] || fallbackProvider;
        return {
          key: playbackScopeKey,
          provider: fallbackProvider,
          notice: `Nguồn phát gặp sự cố. Đã tự động chuyển sang ${fallbackLabel}.`,
        };
      }

      return {
        key: playbackScopeKey,
        provider: prev.key === playbackScopeKey ? prev.provider : null,
        notice: "Server lưu trữ video đang gặp vấn đề hoặc quá tải. Vui lòng quay lại sau.",
      };
    });
  }, [availableProviders, episodeProviders, playbackScopeKey, params, setParams]);

  const handleServerChange = useCallback(
    (serverLabel) => {
      const targetLabel = normalizeServerLabel(serverLabel);
      if (!targetLabel || targetLabel === activeServer) return;
      const candidates = sortEpisodes(serverGroups[targetLabel] || []);
      if (!candidates.length) return;
      const nextSlug = (
        candidates.find((ep) => ep.slug === params.get("episode")) || candidates[0]
      ).slug;
      const nextParams = new URLSearchParams(params);
      nextParams.set("server", targetLabel);
      nextParams.set("episode", nextSlug);
      setParams(nextParams, { replace: true });
    },
    [activeServer, serverGroups, params, setParams]
  );

  const isFirstEpisodeMountRef = useRef(true);
  useEffect(() => {
    if (isFirstEpisodeMountRef.current) {
      isFirstEpisodeMountRef.current = false;
      return;
    }
    if (selectedEpisode && playerRef.current) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [selectedEpisode]);

  // Delegate all Watch Together Firebase logic to dedicated hook
  const { roomData, isHost, isMember } = useWatchTogetherRoom({
    roomId,
    setRoomId,
    user,
    userProfile,
    player,
    slug,
    activeEpisode,
    activeServer,
    activeProvider,
    params,
    setParams,
    navigate,
  });

  const [sidebarTab, setSidebarTab] = useState("info");
  const [unreadCount, setUnreadCount] = useState(0);

  // Switch to watch_together tab once when a room is joined/created
  const prevRoomIdRef = useRef(roomId);
  useEffect(() => {
    if (roomId && !prevRoomIdRef.current) {
      setMobileTab("watch_together");
      setSidebarTab("watch_together");
    }
    prevRoomIdRef.current = roomId;
  }, [roomId]);

  const onTimeUpdate = useCallback(
    (currentTime, duration) => {
      progressRef.current = { currentTime, duration };
      if (!user || !slug || !activeEpisode) return;
      saveProgress(slug, {
        episodeSlug: activeEpisode.slug || activeEpisode.name,
        episodeName: activeEpisode.name,
        episodeNumber: parseEpisodeNumber(activeEpisode.name || activeEpisode.slug),
        server: activeServer || null,
        currentTime,
        duration,
        movieName: movie?.name,
        seasonNumber: currentSeason,
        posterUrl: movie?.poster_url || movie?.thumb_url || movie?.backdrop_url,
      });
    },
    [user, slug, activeEpisode, activeServer, saveProgress, movie, currentSeason]
  );

  useEffect(() => {
    if (activeEpisode) {
      metaRef.current = {
        slug: activeEpisode.slug || activeEpisode.name,
        name: activeEpisode.name,
        episodeNumber: parseEpisodeNumber(activeEpisode.name || activeEpisode.slug),
        server: activeServer || null,
        movieName: movie?.name,
        posterUrl: movie?.poster_url || movie?.thumb_url || movie?.backdrop_url,
      };
    }
  }, [activeEpisode, activeServer, movie]);

  const flushWatchProgress = useCallback(
    (skipCleanup = false) => {
      if (!user || !slug) return;
      const { currentTime, duration } = progressRef.current;
      const m = metaRef.current;
      if (currentTime >= MIN_SECONDS_TO_SAVE) {
        forceSave(
          slug,
          { ...m, episodeSlug: m.slug, episodeName: m.name, currentTime, duration },
          { skipCleanup }
        );
      }
    },
    [user, slug, forceSave]
  );

  useEffect(() => {
    const handlePageHide = () => flushWatchProgress(true);
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushWatchProgress(true);
      }
    };

    window.addEventListener("pagehide", handlePageHide);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      flushWatchProgress(false);
    };
  }, [flushWatchProgress]);

  useEffect(() => {
    if (!episodesForServer.length) return;
    const nextParams = new URLSearchParams(params);
    let changed = false;
    if (activeServer && params.get("server") !== activeServer) {
      nextParams.set("server", activeServer);
      changed = true;
    }
    if (!episodesForServer.some((ep) => ep.slug === params.get("episode"))) {
      nextParams.set("episode", episodesForServer[0].slug);
      changed = true;
    }
    if (changed) setParams(nextParams, { replace: true });
  }, [episodesForServer, activeServer, params, setParams]);

  useTrackMovieView(slug, movie, user, authLoading);

  const actors = useMemo(
    () => normalizeMovieActors(movie, baseMovie),
    [movie, baseMovie]
  );

  const { data: actorsWithImages = actors } = useActorsWithTmdbImages(actors, {
    enabled: (!isDesktop && mobileTab === "actors") || (isDesktop && sidebarTab === "info"),
  });

  // 1. Initial Loading State
  if (isReallyLoading || (!deferLoad && !movie)) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,rgba(16,185,129,0.03),transparent_50%)]" />
        <div className="relative z-10 flex flex-col items-center gap-6">
          <div className="loader-orbit loader-orbit-lg"></div>
        </div>
      </div>
    );
  }

  // 2. Not Found State
  if (isNoMovie || (!movie && !isReallyLoading)) {
    return (
      <div className="min-h-[80vh] flex flex-col items-center justify-center gap-6 text-center px-6">
        <div className="size-20 rounded-3xl bg-slate-900 border border-white/5 flex items-center justify-center shadow-2xl">
          <Globe2 className="size-10 text-slate-500" />
        </div>
        <div className="space-y-2">
          <h2 className="text-2xl font-bold text-white">Không tìm thấy phim</h2>
          <p className="text-slate-400 max-w-md mx-auto">
            Vui lòng kiểm tra lại đường dẫn hoặc quay lại trang chủ để tìm kiếm những bộ phim khác.
          </p>
        </div>
        <Link
          to="/"
          className="px-8 py-3 bg-emerald-500 hover:bg-emerald-600 text-white rounded-2xl font-bold transition-all shadow-lg shadow-emerald-500/20"
        >
          Quay lại trang chủ
        </Link>
      </div>
    );
  }

  // 3. No Sources State (After all fallbacks failed)
  if (!episodes.length && !isReallyLoading) {
    return (
      <div className="min-h-[70vh] flex flex-col items-center justify-center gap-6 text-center px-6">
        <div className="size-20 rounded-3xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center shadow-2xl">
          <Info className="size-10 text-amber-500" />
        </div>
        <div className="space-y-3">
          <p className="text-white font-bold text-xl">
            {isTmdb ? "Dữ liệu nguồn phim đang gặp sự cố" : "Phim này chưa có nguồn phát"}
          </p>
          <div className="pt-4">
            <Link
              to={`/movie/${slug}`}
              state={{ movie }}
              className="inline-flex items-center gap-2 text-emerald-400 hover:text-emerald-300 font-bold group transition-all"
            >
              <Info className="size-5 group-hover:scale-110 transition-transform" />
              Quay lại trang chi tiết
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const countryText = (movie?.country || []).map((c) => c.name || c).join(", ");
  const categoriesText = (movie?.category || []).map((c) => c.name || c).join(", ");

  return (
    <div className="space-y-8 pb-12">
      <SEO
        title={`${movie?.name || movie?.title || "Đang tải..."}${activeEpisode?.name ? ` - ${activeEpisode.name}` : ""}`}
        description={
          movie?.content
            ? movie.content.replace(/<[^>]*>?/gm, "").substring(0, 160)
            : undefined
        }
        image={movie?.poster_url || movie?.thumb_url || movie?.backdrop_url}
        type="video.other"
      />
      {isMember && (
        <style>{`
          .art-progress,
          .art-control-play,
          .art-video {
            pointer-events: none !important;
            opacity: 0.95;
          }
          .art-controls-right {
            pointer-events: auto !important;
          }
        `}</style>
      )}

      {/* Toast Notification */}
      {autoProviderNotice && (
        <div className="fixed top-24 right-4 z-50 animate-in slide-in-from-right-8 fade-in duration-300">
          <div className="bg-amber-500/90 text-slate-950 font-bold px-4 py-2.5 rounded-xl shadow-lg border border-amber-400/20 text-sm max-w-[300px] backdrop-blur-md">
            {autoProviderNotice}
          </div>
        </div>
      )}

      {/* Main Content Layout */}
      <div className="grid gap-8 items-start transition-all duration-500 xl:grid-cols-[1fr,380px] 2xl:grid-cols-[1fr,420px]">
        {/* Left Column: Player & Main Content */}
        <div className="w-full space-y-8 min-w-0">
          <PlayerSection
            playerRef={playerRef}
            movieOverride={movieOverride}
            activeSource={activeSource}
            movie={movie}
            activeEpisode={activeEpisode}
            episodes={displayEpisodes}
            activeServer={activeServer}
            activeProviderLabel={activeProviderLabel}
            onNextEpisode={
              nextEpisode
                ? () =>
                    navigate(
                      buildWatchUrl(slug, {
                        episodeSlug: nextEpisode.slug,
                        server: activeServer,
                        provider: selectedProviderParam,
                      })
                    )
                : isLastEpisode(activeEpisode, movie) && nextSeason
                  ? () => navigate(buildWatchUrl(nextSeason.slug, { episodeSlug: "1" }))
                  : null
            }
            onTimeUpdate={onTimeUpdate}
            initialTime={initialTime}
            onPlaybackIssue={handlePlaybackIssue}
            nextSeason={nextSeason}
            isLastEpisodeOfSeason={isLastEpisode(activeEpisode, movie)}
            onReady={setPlayer}
            player={player}
          />

          <div className="flex xl:hidden items-center justify-between w-full">
            <WatchMobileTabs
              activeTab={mobileTab}
              onTabChange={setMobileTab}
              hasRoom={Boolean(roomId)}
              unreadCount={unreadCount}
            />
          </div>

          {/* Desktop: always show all sections below player */}
          {isDesktop && (
            <div className="hidden xl:block space-y-[14px]">
              {isSeries && (
                <div className="pb-4">
                  <SeasonSelector groups={groups} currentSeason={currentSeason} />
                </div>
              )}
              <WatchEpisodeGrid
                serverGroups={serverGroups}
                activeServer={activeServer}
                handleServerChange={handleServerChange}
                episodesForServer={episodesForServer}
                activeEpisode={activeEpisode}
                slug={slug}
                activeProvider={activeProvider}
                handleProviderChange={handleProviderChange}
                availableProviders={availableProviders}
              />
              {movie?.slug && (
                <Suspense fallback={<div className="text-slate-400 text-sm">Đang tải bình luận...</div>}>
                  <Comments movieSlug={movie.slug} movieName={movie.name} />
                </Suspense>
              )}
            </div>
          )}

          {/* Mobile/Tablet: tab-based content */}
          {!isDesktop && (
            <div className="xl:hidden space-y-[14px]">
              {mobileTab === "episodes" && (
                <>
                  {isSeries && (
                    <div className="pb-4">
                      <SeasonSelector groups={groups} currentSeason={currentSeason} />
                    </div>
                  )}
                  <WatchEpisodeGrid
                    serverGroups={serverGroups}
                    activeServer={activeServer}
                    handleServerChange={handleServerChange}
                    episodesForServer={episodesForServer}
                    activeEpisode={activeEpisode}
                    slug={slug}
                    activeProvider={activeProvider}
                    handleProviderChange={handleProviderChange}
                    availableProviders={availableProviders}
                  />
                  {movie?.slug && (
                    <Suspense fallback={<div className="text-slate-400 text-sm">Đang tải bình luận...</div>}>
                      <Comments movieSlug={movie.slug} movieName={movie.name} />
                    </Suspense>
                  )}
                </>
              )}

              {mobileTab === "info" && (
                <div className="flex flex-col gap-6">
                  <WatchSidebar
                    movie={movie}
                    episodes={displayEpisodes}
                    countryText={countryText}
                    categoriesText={categoriesText}
                  />
                  <div className="border-t border-white/10 pt-4 mt-2">
                    <ActorSection actorsWithImages={actorsWithImages} isMobile={true} />
                  </div>
                </div>
              )}

              <div className={mobileTab === "watch_together" ? "block" : "hidden"}>
                <Suspense fallback={<div className="text-slate-400 text-sm p-4">Đang tải...</div>}>
                  {roomId ? (
                    <div className="relative">
                      <WatchChat
                        roomId={roomId}
                        roomHostId={roomData?.hostUid}
                        onInfoClick={isHost ? () => setIsWatchTogetherModalOpen(true) : undefined}
                        isActive={mobileTab === "watch_together"}
                        onUnreadChange={setUnreadCount}
                      />
                    </div>
                  ) : (
                    <WatchTogetherModal
                      isOpen={true}
                      onClose={() => setMobileTab("episodes")}
                      roomId={roomId}
                      setRoomId={setRoomId}
                      isHost={isHost}
                      movie={movie}
                      activeEpisode={activeEpisode}
                      activeServer={activeServer}
                      activeProvider={activeProvider}
                      inline={true}
                    />
                  )}
                </Suspense>
              </div>
            </div>
          )}
        </div>

        {/* Right Column: Desktop Sidebar */}
        {isDesktop && (
          <div className="hidden xl:flex flex-col gap-6 h-full min-h-0 overflow-hidden">
            <div className="flex gap-6 border-b border-white/10 pb-1 px-2 pt-2">
              <button
                type="button"
                onClick={() => setSidebarTab("info")}
                className={`pb-2.5 text-xs font-bold uppercase tracking-wider transition-all border-b-2 ${
                  sidebarTab === "info"
                    ? "border-emerald-500 text-emerald-400"
                    : "border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                Thông tin phim
              </button>
              <button
                type="button"
                onClick={() => setSidebarTab("watch_together")}
                className={`relative pb-2.5 text-xs font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 border-b-2 ${
                  sidebarTab === "watch_together"
                    ? "border-emerald-500 text-emerald-400"
                    : "border-transparent text-slate-400 hover:text-slate-200"
                } ${sidebarTab !== "watch_together" && roomId ? "text-emerald-400" : ""}`}
              >
                Xem chung
                {roomId && (
                  <span className="size-1.5 rounded-full bg-emerald-500 animate-pulse" />
                )}
                {roomId && unreadCount > 0 && sidebarTab !== "watch_together" && (
                  <span className="absolute -top-1.5 -right-2 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-[9px] font-bold text-white shadow-sm ring-2 ring-slate-950">
                    {unreadCount > 9 ? "9+" : unreadCount}
                  </span>
                )}
              </button>
            </div>

            {sidebarTab === "info" && (
              <div className="flex flex-col gap-6 overflow-y-auto custom-scrollbar flex-1 min-h-0 pr-2 pb-6">
                <WatchSidebar
                  movie={movie}
                  episodes={displayEpisodes}
                  countryText={countryText}
                  categoriesText={categoriesText}
                />
                <ActorSection actorsWithImages={actorsWithImages} variant="sidebar" />
              </div>
            )}

            <div className={`flex flex-col flex-1 min-h-0 ${sidebarTab === "watch_together" ? "block" : "hidden"}`}>
              <Suspense fallback={<div className="text-slate-400 text-sm p-4">Đang tải...</div>}>
                {roomId ? (
                  <div className="relative h-[500px]">
                    <WatchChat
                      roomId={roomId}
                      roomHostId={roomData?.hostUid}
                      onInfoClick={isHost ? () => setIsWatchTogetherModalOpen(true) : undefined}
                      isActive={sidebarTab === "watch_together"}
                      onUnreadChange={setUnreadCount}
                    />
                  </div>
                ) : (
                  <WatchTogetherModal
                    isOpen={true}
                    onClose={() => setSidebarTab("info")}
                    roomId={roomId}
                    setRoomId={setRoomId}
                    isHost={isHost}
                    movie={movie}
                    activeEpisode={activeEpisode}
                    activeServer={activeServer}
                    activeProvider={activeProvider}
                    inline={true}
                  />
                )}
              </Suspense>
            </div>
          </div>
        )}
      </div>

      <Suspense fallback={null}>
        <WatchTogetherModal
          isOpen={isWatchTogetherModalOpen}
          onClose={() => setIsWatchTogetherModalOpen(false)}
          roomId={roomId}
          setRoomId={setRoomId}
          isHost={isHost}
          movie={movie}
          activeEpisode={activeEpisode}
          activeServer={activeServer}
          activeProvider={activeProvider}
        />
      </Suspense>
    </div>
  );
};

export default Watch;
