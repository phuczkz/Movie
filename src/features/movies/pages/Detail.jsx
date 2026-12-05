import { Calendar } from "lucide-react";
import { useMemo, useState, useEffect, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { useSavedMovie } from '@/features/movies/hooks/useSavedMovie.js';
import { useMoviesList } from '@/features/movies/hooks/useMoviesList.js';
import { useKKphimByCountry } from '@/features/movies/hooks/useKKphimMovies.js';
import { useWatchProgress, MIN_SECONDS_TO_SAVE } from '@/features/movies/hooks/useWatchProgress.js';
import { useActorsWithTmdbImages } from '@/features/movies/hooks/useActorsWithTmdbImages.js';
import { useMovieOverride } from '@/features/movies/hooks/useMovieOverride.js';
import { useTrackMovieView } from '@/features/movies/hooks/useTrackMovieView.js';
import { useResolvedMovie, normalizeMovieActors } from '@/features/movies/hooks/useResolvedMovie.js';
import { useAuth } from '@/features/auth/context/AuthContext.jsx';
import {
  buildWatchUrl,
  getLatestEpisodeNumber,
  normalizeServerLabel,
  parseEpisodeNumber,
} from '@/utils/episodes.js';
import { getTmdbEpisodes } from '@/features/movies/api/movies.js';
import { useSeries } from '@/features/movies/hooks/useSeries.js';
import { getHiRes } from '@/features/movies/components/detail/detailUtils.js';
import DetailHero from '@/features/movies/components/detail/DetailHero.jsx';
import DetailMobileContent from '@/features/movies/components/detail/DetailMobileContent.jsx';
import DetailDesktopContent from '@/features/movies/components/detail/DetailDesktopContent.jsx';
import DetailResumeModal from '@/features/movies/components/detail/DetailResumeModal.jsx';
import SEO from '@/components/SEO.jsx';
import { useMovieBackdrops } from '@/features/movies/hooks/useMovieLogo.js';

const Detail = () => {
  const { slug } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, loading: authLoading } = useAuth();
  const { loadProgress, clearProgress } = useWatchProgress();

  // Thừa hưởng dữ liệu cơ bản từ card (poster, name) nếu có, để tránh "Chưa có tên"
  const passedMovie = location.state?.movie;
  const passedPoster = location.state?.posterSrc;
  const passedThumb = location.state?.thumbSrc;

  const [resumeData, setResumeData] = useState(null);
  const [showResumeModal, setShowResumeModal] = useState(false);

  const movieOverride = useMovieOverride(slug);
  const {
    data,
    baseMovie,
    baseEpisodes,
    isTmdb,
    loadingAlts,
    altDetail,
    isLoading,
  } = useResolvedMovie(slug);

  const { groups, currentSeason } = useSeries(data?.movie);

  const movieToQuery = data?.movie || passedMovie;
  const { backdropMap } = useMovieBackdrops(movieToQuery ? [movieToQuery] : []);
  const activeTmdbBackdrop = movieToQuery ? backdropMap.get(movieToQuery.slug) : null;

  const tmdbScheduleId = isTmdb ? baseMovie?.origin?.id : baseMovie?.tmdb?.id;
  const tmdbScheduleMediaType = isTmdb
    ? baseMovie?.origin_type
    : baseMovie?.tmdb?.mediaType;
  const tmdbScheduleSeasons = isTmdb
    ? baseMovie?.seasons
    : baseMovie?.tmdb?.seasons;
  const canUseTmdbSchedule = Boolean(
    tmdbScheduleId && tmdbScheduleMediaType === "tv"
  );

  // Fetch all TMDB episodes for air-date logic — cached by React Query
  const { data: tmdbFullEpisodes = [] } = useQuery({
    queryKey: ["tmdbEpisodes", tmdbScheduleId, tmdbScheduleSeasons],
    queryFn: () => getTmdbEpisodes(tmdbScheduleId, "tv", tmdbScheduleSeasons || []),
    enabled: canUseTmdbSchedule,
    staleTime: 1000 * 60 * 30,   // 30 min — air schedules rarely change
    gcTime: 1000 * 60 * 60,      // keep in memory 1 h
    select: (eps) => (Array.isArray(eps) ? eps : []),
  });

  // Load watch progress for the modal
  useEffect(() => {
    if (!user || !slug) return;
    let cancelled = false;
    loadProgress(slug).then((progress) => {
      if (cancelled || !progress) return;
      if (progress.currentTime > MIN_SECONDS_TO_SAVE) {
        setResumeData(progress);
        setShowResumeModal(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [user, slug, loadProgress]);

  const handleResume = useCallback(() => {
    if (!resumeData) return;
    navigate(
      buildWatchUrl(slug, {
        episodeSlug: resumeData.episodeSlug,
        server: resumeData.server,
      }),
      { state: { initialTime: resumeData.currentTime } }
    );
  }, [resumeData, slug, navigate]);

  const handleStartFromBeginning = useCallback(() => {
    clearProgress(slug);
    setShowResumeModal(false);
  }, [slug, clearProgress]);

  const {
    isSaved,
    loading: saving,
    error,
    toggleSave,
  } = useSavedMovie(baseMovie);

  const episodes = useMemo(() => {
    const altEpisodes = altDetail?.episodes || [];
    if (isTmdb && altEpisodes.length) return altEpisodes;
    return baseEpisodes;
  }, [altDetail?.episodes, baseEpisodes, isTmdb]);

  const movie = useMemo(() => {
    const detailMovie = altDetail?.movie || baseMovie;
    // Nếu API đã trả về và có tên hợp lệ, dùng nó. Nếu không, dùng passedMovie từ trang chủ.
    if (detailMovie?.name && detailMovie.name !== "unknown") return detailMovie;
    return passedMovie || detailMovie || null;
  }, [altDetail?.movie, baseMovie, passedMovie]);

  const categorySlugs = useMemo(
    () => (movie?.category || []).flatMap((c) => (c.slug ? [c.slug] : [])),
    [movie?.category]
  );
  const countrySlug = movie?.country?.[0]?.slug;

  const [deferLoad, setDeferLoad] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDeferLoad(true), 1000);
    return () => clearTimeout(timer);
  }, []);

  useTrackMovieView(slug, movie, user, authLoading);

  const { data: cat1Pool = [] } = useMoviesList("latest", categorySlugs[0], {
    enabled: deferLoad && !!categorySlugs[0],
  });
  const { data: cat2Pool = [] } = useMoviesList("latest", categorySlugs[1], {
    enabled: deferLoad && !!categorySlugs[1],
  });
  const { data: countryPool = [] } = useKKphimByCountry(countrySlug, {
    enabled: deferLoad && !!countrySlug,
  });

  const relatedMovies = useMemo(() => {
    const combined = [];
    const max = 24;
    const len = Math.max(cat1Pool.length, cat2Pool.length, countryPool.length);

    for (let i = 0; i < len; i++) {
      if (cat1Pool[i]) combined.push(cat1Pool[i]);
      if (countryPool[i]) combined.push(countryPool[i]);
      if (cat2Pool[i]) combined.push(cat2Pool[i]);
      if (combined.length >= max) break;
    }

    const seen = new Set();
    seen.add(movie?.slug);
    return combined
      .filter((m) => {
        if (!m || !m.slug || seen.has(m.slug)) return false;
        seen.add(m.slug);
        return true;
      })
      .slice(0, 16);
  }, [cat1Pool, cat2Pool, countryPool, movie?.slug]);

  const serverGroups = useMemo(() => {
    if (!episodes?.length) return {};
    return episodes.reduce((acc, ep) => {
      if (!ep) return acc;
      const label = normalizeServerLabel(ep.server_name);
      acc[label] = acc[label] || [];
      acc[label].push(ep);
      return acc;
    }, {});
  }, [episodes]);

  const isMovie = useMemo(() => {
    if (!episodes?.length) return false;
    const nums = new Set(
      episodes.flatMap((ep) => {
        const n = parseEpisodeNumber(ep.name || ep.slug);
        return n !== null ? [n] : [];
      })
    );
    return nums.size <= 1;
  }, [episodes]);

  const hasVietsub = !!serverGroups.Vietsub?.length;
  const hasLongTieng = !!serverGroups["Lồng Tiếng"]?.length;
  const hasThuyetMinh = !!serverGroups["Thuyết Minh"]?.length;

  // Build a de-duplicated, capped list of language tags (max 3).
  // Tags come from ALL merged episodes (both primary & secondary sources).
  const visibleTags = useMemo(() => {
    const allTagLabels = ["Vietsub", "Thuyết Minh", "Lồng Tiếng"];
    const available = allTagLabels.filter((tag) => !!serverGroups[tag]?.length);
    const knownSet = new Set(allTagLabels);
    const extra = Object.keys(serverGroups)
      .filter((label) => !knownSet.has(label) && serverGroups[label]?.length)
      .slice(0, Math.max(0, 3 - available.length));
    return [...available, ...extra].slice(0, 3);
  }, [serverGroups]);

  const preferredServer = useMemo(() => {
    if (hasVietsub) return "Vietsub";
    if (hasLongTieng) return "Lồng Tiếng";
    if (hasThuyetMinh) return "Thuyết Minh";
    return Object.keys(serverGroups)[0] || null;
  }, [hasLongTieng, hasThuyetMinh, hasVietsub, serverGroups]);

  const [userSelectedServer, setUserSelectedServer] = useState(null);
  const [mobileSection, setMobileSection] = useState("episodes");

  const selectedServer = useMemo(() => {
    if (userSelectedServer && serverGroups[userSelectedServer])
      return userSelectedServer;
    return preferredServer;
  }, [preferredServer, serverGroups, userSelectedServer]);

  const selectedEpisodes = useMemo(() => {
    if (selectedServer && serverGroups[selectedServer])
      return serverGroups[selectedServer];
    return episodes;
  }, [episodes, selectedServer, serverGroups]);

  const actors = useMemo(
    () => normalizeMovieActors(movie, baseMovie),
    [movie, baseMovie]
  );

  const { data: actorsWithImages = actors } = useActorsWithTmdbImages(actors, {
    enabled: deferLoad,
  });

  const isActuallyLoading =
    (isLoading && !passedMovie) ||
    (isTmdb && loadingAlts && !altDetail?.movie && !passedMovie);

  const isTrailer = useMemo(() => {
    if (movieOverride?.mode === "trailer") return true;
    if (movieOverride?.mode === "full") return false;

    // 1. Navigation state from MovieCard (user clicked "Xem Trailer" or trailer card)
    if (location.state?.isTrailer === true) return true;

    // 2. Keyword detection across all metadata sources
    const checkTrailerText = (text) => {
      if (!text) return false;
      const lower = String(text).toLowerCase();
      return (
        lower.includes("trailer") ||
        lower.includes("teaser") ||
        lower.includes("preview") ||
        lower.includes("sap-chieu") ||
        lower.includes("sắp chiếu")
      );
    };

    if (
      checkTrailerText(movie?.episode_current) ||
      checkTrailerText(movie?.status) ||
      checkTrailerText(passedMovie?.episode_current) ||
      checkTrailerText(passedMovie?.status) ||
      checkTrailerText(baseMovie?.episode_current) ||
      checkTrailerText(baseMovie?.status)
    ) {
      return true;
    }

    // 3. Filter valid episodes (ignoring empty placeholder items)
    const validEpisodes = (episodes || []).filter(
      (ep) =>
        Boolean(ep?.name && String(ep.name).trim()) ||
        Boolean(ep?.slug && String(ep.slug).trim()) ||
        Boolean(ep?.link_m3u8 && String(ep.link_m3u8).trim()) ||
        Boolean(ep?.link_embed && String(ep.link_embed).trim())
    );

    if (!validEpisodes.length) {
      return !isActuallyLoading;
    }

    // 4. If all fetched episodes are trailer / teaser / preview / bts
    const allEpisodesAreTrailers = validEpisodes.every((ep) => {
      const str = `${ep?.name || ""} ${ep?.slug || ""} ${ep?.filename || ""}`.toLowerCase();
      return (
        str.includes("trailer") ||
        str.includes("teaser") ||
        str.includes("preview") ||
        str.includes("bts")
      );
    });
    if (allEpisodesAreTrailers) return true;

    return false;
  }, [
    movieOverride?.mode,
    location.state?.isTrailer,
    movie?.status,
    movie?.episode_current,
    passedMovie?.status,
    passedMovie?.episode_current,
    baseMovie?.status,
    baseMovie?.episode_current,
    episodes,
    isActuallyLoading,
  ]);

  // While loading, we show the page frame (Layout is already around it)
  // but without the "noisy" blocky blocks.
  if (isActuallyLoading)
    return (
      <div className="relative min-h-[80vh] flex flex-col items-center justify-center -mt-20">
        <div className="absolute inset-0 bg-slate-950/20 backdrop-blur-[2px] z-0" />
        <div className="relative z-10 flex flex-col items-center gap-6">
          <div className="loader-orbit loader-orbit-lg"></div>
          {/* Loading text removed for minimalist feel */}
        </div>
      </div>
    );

  const latestSelectedEpisodeNumber = selectedEpisodes.reduce((max, ep) => {
    const n = parseEpisodeNumber(ep?.name || ep?.slug);
    return n !== null && n !== undefined ? Math.max(max, n) : max;
  }, -1);

  const latestCatalogEpisodeNumber = getLatestEpisodeNumber(movie, episodes);
  const latestEpisodeNumber =
    latestSelectedEpisodeNumber >= 0
      ? latestSelectedEpisodeNumber
      : latestCatalogEpisodeNumber;


  const epTotal = parseEpisodeNumber(movie?.episode_total);
  const statusText = (
    movie?.status ||
    movie?.episode_current ||
    ""
  ).toLowerCase();
  const hasMissingEpisodesInSelectedServer =
    epTotal &&
    latestSelectedEpisodeNumber >= 0 &&
    latestSelectedEpisodeNumber < epTotal;
  const isCompleted =
    !hasMissingEpisodesInSelectedServer &&
    (/hoan tat|hoàn tất|hoan thanh|trọn bộ|tron bo|full|completed/.test(
      statusText
    ) ||
      (latestEpisodeNumber >= 0 && epTotal && latestEpisodeNumber >= epTotal));

  const nextEpisodeText =
    movie?.next_episode_time ||
    movie?.nextEpisodeTime ||
    movie?.schedule ||
    movie?.air_time ||
    movie?.release_time ||
    movie?.upcoming_time ||
    movie?.time ||
    movie?.origin?.time;

  const nextEpisodeNumber =
    latestEpisodeNumber >= 0 ? latestEpisodeNumber + 1 : null;

  const getLocalIsoDate = (date = new Date()) => {
    const yyyy = date.getFullYear();
    const MM = String(date.getMonth() + 1).padStart(2, "0");
    const dd = String(date.getDate()).padStart(2, "0");
    return `${yyyy}-${MM}-${dd}`;
  };

  const parseNextTime = (value) => {
    if (!value) return null;
    const raw = String(value).trim();
    const lower = raw.toLowerCase();

    // Ignore durations like "43 phút/tập"; only show when it looks like a schedule
    if (/phu?t|phút|min|minute/.test(lower)) return null;

    // Try native Date first (handles ISO or RFC formats)
    const parsedNative = Date.parse(raw);
    if (!Number.isNaN(parsedNative)) {
      const d = new Date(parsedNative);
      const hh = `${d.getHours()}`.padStart(2, "0");
      const mm = `${d.getMinutes()}`.padStart(2, "0");
      const dd = `${d.getDate()}`.padStart(2, "0");
      const MM = `${d.getMonth() + 1}`.padStart(2, "0");
      const yyyy = d.getFullYear();
      return { label: `${hh}h${mm} ngày ${dd}/${MM}/${yyyy}`, date: d };
    }

    // Try pattern: YYYY-MM-DD or YYYY/MM/DD with optional HH:mm(:ss)
    const isoMatch = raw.match(
      /(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[^\d]+(\d{1,2})[:h](\d{2}))?/
    );
    if (isoMatch) {
      const [, yyyy, MM, dd, hh, mm] = isoMatch;
      const day = dd.padStart(2, "0");
      const month = MM.padStart(2, "0");
      const date = new Date(
        Number(yyyy),
        Number(MM) - 1,
        Number(dd),
        hh ? Number(hh) : 0,
        mm ? Number(mm) : 0,
        0,
        0
      );
      if (hh && mm) {
        const hour = hh.padStart(2, "0");
        return {
          label: `${hour}h${mm} ngày ${day}/${month}/${yyyy}`,
          date,
        };
      }
      return { label: `Ngày ${day}/${month}/${yyyy}`, date };
    }

    // Try pattern: HH:mm DD/MM/YYYY or variants with separators
    const regex =
      /(?:(\d{1,2})[:h](\d{2}))?[^\d]*(\d{1,2})\/(\d{1,2})\/(\d{2,4})/;
    const match = raw.match(regex);
    if (match) {
      const [, hh, mm, dd, MM, yyyy] = match;
      const hour = hh ? hh.padStart(2, "0") : null;
      const minute = mm ? mm.padStart(2, "0") : null;
      const day = dd.padStart(2, "0");
      const month = MM.padStart(2, "0");
      const year = `${yyyy}`.length === 2 ? `20${yyyy}` : yyyy;
      const date = new Date(
        Number(year),
        Number(MM) - 1,
        Number(dd),
        hour ? Number(hour) : 0,
        minute ? Number(minute) : 0,
        0,
        0
      );
      if (hour && minute)
        return {
          label: `${hour}h${minute} ngày ${day}/${month}/${year}`,
          date,
        };
      return { label: `Ngày ${day}/${month}/${year}`, date };
    }

    // Fallback: show raw text
    return { label: raw, date: null };
  };

  const nextTimeInfo = parseNextTime(nextEpisodeText);
  const formattedNextTime = nextTimeInfo?.label || null;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const isNextTimeInFuture = nextTimeInfo?.date
    ? nextTimeInfo.date.getTime() >= startOfToday.getTime()
    : false;

  const upcomingTmdbMessage = (() => {
    if (isCompleted) return null;
    if (!canUseTmdbSchedule || !tmdbFullEpisodes.length) return null;

    const tmdbEpisodes = tmdbFullEpisodes.flatMap((ep) => {
      if (ep?.air_date && Number.isFinite(Number(ep?.episode_number))) {
        return [{
          ...ep,
          episode_number: Number(ep.episode_number),
          air_date: String(ep.air_date),
        }];
      }
      return [];
    });

    if (!tmdbEpisodes.length) return null;

    // Pick the next airing date from today (local time) onward.
    const todayIso = getLocalIsoDate();
    const upcoming = tmdbEpisodes.filter((ep) => ep.air_date >= todayIso);
    if (!upcoming.length) return null;

    const nextAirDate = upcoming.reduce(
      (min, ep) => (ep.air_date < min ? ep.air_date : min),
      upcoming[0].air_date
    );
    const matchingEpisodes = upcoming.filter(
      (ep) => ep.air_date === nextAirDate
    );
    const [y, m, d] = nextAirDate.split("-");
    const formattedDate = `${d}/${m}/${y}`;

    const epNums = Array.from(
      new Set(matchingEpisodes.map((ep) => ep.episode_number))
    ).sort((a, b) => a - b);
    if (!epNums.length) return null;

    const epLabel =
      epNums.length > 2 ? `${epNums[0]}, ${epNums[1]}, ...` : epNums.join(", ");

    return `Tập ${epLabel} sẽ phát vào ngày ${formattedDate}.`;
  })();

  const fallbackUpcomingText =
    !isCompleted && formattedNextTime && isNextTimeInFuture && nextEpisodeNumber
      ? `Tập ${nextEpisodeNumber} sẽ phát hành vào ${formattedNextTime}.`
      : null;

  const upcomingNotice = upcomingTmdbMessage
    ? {
      icon: <Calendar className="size-4" />,
      text: upcomingTmdbMessage,
    }
    : fallbackUpcomingText
      ? {
        icon: <Calendar className="size-4" />,
        text: fallbackUpcomingText,
      }
      : null;

  const heroImage = getHiRes(
    activeTmdbBackdrop ||
    passedMovie?.thumb_url ||
    passedMovie?.backdrop_url ||
    movie?.backdrop_url ||
    movie?.banner ||
    movie?.thumb_url ||
    passedMovie?.poster_url ||
    movie?.poster_url
  );

  return (
    <div className="relative">
      <SEO
        title={movie?.name || movie?.title || passedMovie?.name || 'Đang tải...'}
        description={movie?.content ? movie.content.replace(/<[^>]*>?/gm, '').substring(0, 160) : undefined}
        image={heroImage}
        type="video.movie"
      />
      <div className="relative z-10 flex flex-col gap-y-8 lg:gap-y-12 pb-16">
        <DetailHero
          movie={movie}
          passedMovie={passedMovie}
          passedPoster={passedPoster}
          passedThumb={passedThumb}
          heroImage={heroImage}
          slug={slug}
          isMovie={isMovie}
          isTrailer={isTrailer}
          latestEpisodeNumber={latestEpisodeNumber}
          epTotal={epTotal}
          movieOverride={movieOverride}
          episodes={episodes}
          selectedServer={selectedServer}
          navigate={navigate}
          isSaved={isSaved}
          saving={saving}
          error={error}
          toggleSave={toggleSave}
          mobileSection={mobileSection}
          setMobileSection={setMobileSection}
          visibleTags={visibleTags}
        />

        <DetailMobileContent
          mobileSection={mobileSection}
          movie={movie}
          episodes={episodes}
          selectedEpisodes={selectedEpisodes}
          serverGroups={serverGroups}
          selectedServer={selectedServer}
          setUserSelectedServer={setUserSelectedServer}
          isMovie={isMovie}
          isCompleted={isCompleted}
          epTotal={epTotal}
          upcomingNotice={upcomingNotice}
          movieOverride={movieOverride}
          isTrailer={isTrailer}
          isTmdb={isTmdb}
          actorsWithImages={actorsWithImages}
          relatedMovies={relatedMovies}
          groups={groups}
          currentSeason={currentSeason}
          hasVietsub={hasVietsub}
          hasLongTieng={hasLongTieng}
          hasThuyetMinh={hasThuyetMinh}
          visibleTags={visibleTags}
        />

        <DetailDesktopContent
          movie={movie}
          episodes={episodes}
          selectedEpisodes={selectedEpisodes}
          serverGroups={serverGroups}
          selectedServer={selectedServer}
          setUserSelectedServer={setUserSelectedServer}
          isMovie={isMovie}
          isCompleted={isCompleted}
          epTotal={epTotal}
          upcomingNotice={upcomingNotice}
          movieOverride={movieOverride}
          isTrailer={isTrailer}
          isTmdb={isTmdb}
          actorsWithImages={actorsWithImages}
          relatedMovies={relatedMovies}
          groups={groups}
          currentSeason={currentSeason}
          hasVietsub={hasVietsub}
          hasLongTieng={hasLongTieng}
          hasThuyetMinh={hasThuyetMinh}
          visibleTags={visibleTags}
        />
      </div>

      <DetailResumeModal
        show={showResumeModal}
        resumeData={resumeData}
        movie={movie}
        onResume={handleResume}
        onStartFromBeginning={handleStartFromBeginning}
      />
    </div>
  );
};

export default Detail;
