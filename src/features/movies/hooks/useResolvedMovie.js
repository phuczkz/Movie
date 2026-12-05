import { useMemo } from "react";
import { useMovieDetail } from "@/features/movies/hooks/useMovieDetail.js";
import { useSearchMovies } from "@/features/movies/hooks/useSearchMovies.js";

/**
 * Resolve primary movie detail plus automatic catalog fallback when the slug is a TMDB-only entry.
 */
export const useResolvedMovie = (slug) => {
  const { data, isLoading } = useMovieDetail(slug);
  const { movie: baseMovie, episodes: baseEpisodes = [] } = data || {};
  const isTmdb = Boolean(baseMovie?.slug?.startsWith("tmdb-"));

  const needsAltSearch = isTmdb && (!baseEpisodes || baseEpisodes.length < 1);
  const { data: altResults = [], isLoading: loadingAlts } = useSearchMovies(
    needsAltSearch ? baseMovie?.name : ""
  );

  const bestAltMatch = useMemo(() => {
    if (!isTmdb || loadingAlts) return null;
    const normalized = (text) => (text || "").toLowerCase().trim();
    const namesToMatch = [baseMovie?.name, baseMovie?.origin_name].flatMap((n) =>
      n ? [normalized(n)] : []
    );
    const targetYear = baseMovie?.year;

    return (
      altResults.find((m) => {
        const nameHit =
          namesToMatch.includes(normalized(m.name)) ||
          namesToMatch.includes(normalized(m.origin_name));
        const yearHit =
          targetYear && m.year ? String(m.year) === String(targetYear) : true;
        return nameHit && yearHit;
      }) || null
    );
  }, [
    altResults,
    baseMovie?.name,
    baseMovie?.origin_name,
    baseMovie?.year,
    isTmdb,
    loadingAlts,
  ]);

  const altSlug =
    bestAltMatch && bestAltMatch.slug !== slug ? bestAltMatch.slug : null;
  const { data: altDetail, isLoading: loadingAltDetail } = useMovieDetail(altSlug);

  return {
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
  };
};

/**
 * Normalize and deduplicate actor entries across primary and TMDB metadata shapes.
 */
export const normalizeMovieActors = (movie, baseMovie) => {
  const baseActors = baseMovie?.slug?.startsWith("tmdb-")
    ? baseMovie?.actor
    : null;

  const pools = [
    baseActors,
    movie?.actor,
    movie?.actors,
    movie?.cast,
    movie?.origin?.actor,
    movie?.origin?.actors,
    movie?.origin?.cast,
  ];

  const collect = pools.flatMap((item) => {
    if (!item) return [];
    if (Array.isArray(item)) return item;
    if (typeof item === "string") return item.split(/[,/|]/);
    return [];
  });

  const normalized = collect.flatMap((entry) => {
    if (!entry) return [];
    let parsed = null;
    if (typeof entry === "string") {
      parsed = { id: null, name: entry.trim(), image: null };
    } else if (typeof entry === "object") {
      parsed = {
        id: entry.id || entry.tmdb_id || entry.person_id || null,
        name: String(
          entry.name || entry.full_name || entry.title || ""
        ).trim(),
        image:
          entry.avatar ||
          entry.image ||
          entry.profile_path ||
          entry.photo ||
          entry.thumbnail ||
          null,
      };
    }
    return parsed && parsed.name ? [parsed] : [];
  });

  const seen = new Set();
  return normalized.filter((item) => {
    if (seen.has(item.name)) return false;
    seen.add(item.name);
    return true;
  });
};
