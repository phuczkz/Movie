import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useSearchMovies } from '@/features/movies/hooks/useSearchMovies.js';
import { usePosterFallback } from '@/features/movies/hooks/usePosterFallback.js';

const MOBILE_WIDTH = 640;
const FALLBACK_POSTER =
  "https://placehold.co/120x180/0f172a/94a3b8?text=No+Image";

const SearchResultItem = ({ movie, onSelect }) => {
  const { posterSrc, handlePosterError, handlePosterLoad } = usePosterFallback(
    movie,
    120,
    70,
    FALLBACK_POSTER
  );

  return (
    <button
      type="button"
      onClick={() => onSelect(movie)}
      className="w-full px-4 py-3 flex items-center gap-3 text-left hover:bg-gray-700/70 transition-colors"
    >
      <img
        src={posterSrc}
        alt={movie.name}
        className="w-12 h-16 rounded-md object-cover flex-shrink-0 bg-slate-800"
        loading="lazy"
        onLoad={handlePosterLoad}
        onError={handlePosterError}
      />
      <div className="min-w-0">
        <p className="text-sm font-semibold text-white line-clamp-1">
          {movie.name}
        </p>
        <p className="text-xs text-slate-400 mt-0.5">
          {movie.year || "Đang cập nhật"}
        </p>
      </div>
    </button>
  );
};

const SearchBar = ({
  placeholder: customPlaceholder = null,
  autoFocus = false,
  className = "",
}) => {
  const navigate = useNavigate();
  const placeholder = customPlaceholder || "Tìm phim, diễn viên...";
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get("q") || "");
  const [debouncedQuery, setDebouncedQuery] = useState(() => (params.get("q") || "").trim());
  const [open, setOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(
    typeof window !== "undefined"
      ? window.matchMedia(`(max-width: ${MOBILE_WIDTH}px)`).matches
      : false
  );
  const containerRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => {
    if (autoFocus && inputRef.current) {
      inputRef.current.focus();
    }
  }, [autoFocus]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 400);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const media = window.matchMedia(`(max-width: ${MOBILE_WIDTH}px)`);
    const handleChange = () => setIsMobile(media.matches);
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, []);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", handleClickOutside);
    return () =>
      document.removeEventListener("pointerdown", handleClickOutside);
  }, []);

  const [prevUrlQ, setPrevUrlQ] = useState(() => (params.get("q") || "").trim());
  if ((params.get("q") || "").trim() !== prevUrlQ) {
    const nextQ = (params.get("q") || "").trim();
    setPrevUrlQ(nextQ);
    setQuery(params.get("q") || "");
    setDebouncedQuery(nextQ);
  }

  const { data = [], isFetching } = useSearchMovies(debouncedQuery, "movie");
  const hasQuery = Boolean(debouncedQuery);
  const limit = isMobile ? 5 : 8;
  const results = data.slice(0, limit);
  const shouldShowDropdown = open && hasQuery;

  const onSubmit = (event) => {
    event.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    navigate(`/search?q=${encodeURIComponent(trimmed)}`);
    setOpen(false);
  };

  const handleSelect = (movieObj) => {
    if (!movieObj || !movieObj.slug) return;
    navigate(`/movie/${movieObj.slug}`, {
      state: { movie: movieObj }
    });
    setOpen(false);
  };

  const viewAll = () => {
    const trimmed = query.trim();
    if (!trimmed) return;
    navigate(`/search?q=${encodeURIComponent(trimmed)}`);
    setOpen(false);
  };

  return (
    <div ref={containerRef} className={`relative w-full ${className}`}>
      <form onSubmit={onSubmit} className="relative w-full" role="search">
        <Search className="absolute left-4 top-1/2 -translate-y-1/2 size-5 text-slate-300" />
        <input
          id="search-input"
          name="q"
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setOpen(true)}
          placeholder={placeholder}
          aria-label={placeholder}
          className="w-full h-12 rounded-2xl bg-white/10 pl-12 pr-4 text-sm sm:text-base text-white placeholder:text-slate-200/70 border border-white/10 shadow-glass outline-none focus:border-white/40 focus:ring-2 focus:ring-white/30 backdrop-blur"
        />
      </form>

      {shouldShowDropdown && (
        <div className="absolute left-0 right-0 mt-2 z-30 rounded-2xl border border-white/10 bg-slate-900/90 backdrop-blur shadow-xl">
          <div className="p-3 flex items-center gap-2 text-sm text-slate-200">
            {isFetching ? (
              <span className="loader-orbit loader-orbit-xs loader-orbit-light" />
            ) : (
              <span className="size-2 rounded-full bg-emerald-400" />
            )}
            <span className="text-xs uppercase tracking-[0.12em] text-slate-400">
              {isFetching ? "Đang tìm..." : "Gợi ý nhanh"}
            </span>
          </div>

          <div className="max-h-[400px] overflow-y-auto divide-y divide-white/5">
            {results.length === 0 && !isFetching ? (
              <div className="px-4 py-3 text-sm text-slate-400">
                Không tìm thấy kết quả
              </div>
            ) : (
              results.map((movie) => (
                <SearchResultItem
                  key={movie.slug}
                  movie={movie}
                  onSelect={handleSelect}
                />
              ))
            )}
          </div>

          {hasQuery && (
            <button
              type="button"
              onClick={viewAll}
              className="w-full px-4 py-3 text-center text-sm font-semibold text-emerald-300 hover:text-emerald-200 bg-slate-800/60 rounded-b-2xl"
            >
              Xem tất cả kết quả
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default SearchBar;
