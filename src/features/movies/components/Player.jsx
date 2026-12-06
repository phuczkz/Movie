import React, { useCallback, useEffect, useMemo, useRef } from "react";
import Artplayer from "artplayer";
import { useHlsHandler } from "@/features/movies/hooks/useHlsHandler";
import { usePlayerHotkeys } from "./Player/usePlayerHotkeys";
import { getHeaderHtml } from "./Player/PlayerHeader";
import PlayerStyle from "./Player/PlayerStyle";
import { getOptimizedPlayerPoster } from "@/utils/image-helper.js";
import { createHlsCustomType } from "./Player/player-hls-adapter.js";

// ─────────────────────────────────────────────
// Main Player Component
// ─────────────────────────────────────────────
const Player = ({
  source,
  poster,
  title,
  subtitle,
  actionSlot,
  onNextEpisode,
  hasNextEpisode = true,
  onTimeUpdate,
  initialTime = 0,
  onPlaybackIssue,
  currentSeason,
  nextSeason,
  isLastEpisodeOfSeason,
  episodeSlug,
  onToggleTheater,
  theaterMode,
  onReady,
}) => {
  const artRef = useRef(null); // DOM mount point for ArtPlayer
  const artInstanceRef = useRef(null); // ArtPlayer instance
  const hlsInstanceRef = useRef(null); // hls.js instance
  const mountedRef = useRef(false); // Guard against StrictMode double-mount
  const nextEpBtnElRef = useRef(null); // DOM ref for next-episode control button

  const onPlaybackIssueRef = useRef(onPlaybackIssue);
  const onTimeUpdateRef = useRef(onTimeUpdate);
  const onNextEpisodeRef = useRef(onNextEpisode);
  const hasNextEpisodeRef = useRef(hasNextEpisode);
  const onToggleTheaterRef = useRef(onToggleTheater);
  const nextSeasonRef = useRef(nextSeason);
  const isLastEpisodeOfSeasonRef = useRef(isLastEpisodeOfSeason);
  const playbackIssueReportedRef = useRef(false);

  useEffect(() => {
    nextSeasonRef.current = nextSeason;
  }, [nextSeason]);
  useEffect(() => {
    isLastEpisodeOfSeasonRef.current = isLastEpisodeOfSeason;
  }, [isLastEpisodeOfSeason]);

  const lastPositionRef = useRef(
    typeof initialTime === "number" && Number.isFinite(initialTime)
      ? initialTime
      : 0
  );
  // pendingSeekRef: giá trị != 0 chỉ khi cần seek một lần sau khi source load xong.
  // Sau khi seek xong sẽ được clear về 0 để không can thiệp vào các timeupdate sau này.
  const pendingSeekRef = useRef(
    typeof initialTime === "number" && initialTime > 0 ? initialTime : 0
  );

  useEffect(() => {
    onPlaybackIssueRef.current = onPlaybackIssue;
  }, [onPlaybackIssue]);
  useEffect(() => {
    onTimeUpdateRef.current = onTimeUpdate;
  }, [onTimeUpdate]);
  useEffect(() => {
    onNextEpisodeRef.current = onNextEpisode;
  }, [onNextEpisode]);
  useEffect(() => {
    hasNextEpisodeRef.current = hasNextEpisode;
  }, [hasNextEpisode]);
  useEffect(() => {
    onToggleTheaterRef.current = onToggleTheater;
  }, [onToggleTheater]);

  const effectiveSource = useMemo(() => {
    if (!source) return source;

    // Cập nhật tên miền phát video V7 của KKphim (cả link M3U8 lẫn URL video bên trong link nhúng),
    // giữ nguyên player.phimapi.com, giao thức, đường dẫn và các tham số khác.
    let normalized = source.replace(
      /v7\.kkphimplayer7\.com/gi,
      "v7.kkphimplayer261206.com"
    );

    // Phát trực tiếp từ CDN của nguồn phim.
    // Tất cả CDN hiện tại đều hỗ trợ CORS (*) nên trình duyệt có thể kết nối trực tiếp.
    // Không đi qua proxy vì có thể bị chặn IP datacenter (403/404).
    //
    // Chỉ cần chuẩn hóa http -> https để tránh lỗi Mixed Content trên production HTTPS.
    if (normalized.startsWith("http://")) {
      const isLocalhost =
        normalized.includes("localhost") || normalized.includes("127.0.0.1");
      if (!isLocalhost) {
        return normalized.replace("http://", "https://");
      }
    }

    return normalized;
  }, [source]);

  const canUseIframe = useMemo(
    () =>
      source &&
      (source.includes("iframe") ||
        source.includes("embed") ||
        source.includes("phimapi.com/player")),
    [source]
  );

  const isHls = useMemo(() => {
    if (!source) return false;
    try {
      const pathname = new URL(source, "https://dummy").pathname;
      return pathname.endsWith(".m3u8");
    } catch {
      return source.includes(".m3u8");
    }
  }, [source]);

  const { Hls, hlsConfig } = useHlsHandler(effectiveSource, isHls);

  const hlsConfigRef = useRef(hlsConfig);
  hlsConfigRef.current = hlsConfig;

  // Optimized poster URL — bypasses wsrv.nl for Vietnamese CDNs (fast direct load)
  const posterUrl = useMemo(() => getOptimizedPlayerPoster(poster), [poster]);

  // Report playback issue (at most once per source)
  const reportPlaybackIssue = useCallback((reason) => {
    if (!mountedRef.current) return;
    if (!onPlaybackIssueRef.current || playbackIssueReportedRef.current) return;
    playbackIssueReportedRef.current = true;
    onPlaybackIssueRef.current(reason || "playback-issue");
  }, []);

  // Use Custom Hook for Hotkeys
  usePlayerHotkeys(artInstanceRef);

  // ─── Initialize ArtPlayer ───
  useEffect(() => {
    if (canUseIframe || !artRef.current) return;
    if (isHls && !Hls) return;
    if (mountedRef.current) return;
    mountedRef.current = true;

    playbackIssueReportedRef.current = false;

    const isMobile =
      /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      window.innerWidth <= 768;
    const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    // ── Build HLS customType (delegated to adapter module) ──
    let customType;
    if (isHls && Hls && Hls.isSupported()) {
      customType = createHlsCustomType({
        Hls,
        hlsConfigRef,
        hlsInstanceRef,
        pendingSeekRef,
        artInstanceRef,
        mountedRef,
        reportPlaybackIssue,
      });
    }

    const headerHtml = getHeaderHtml(title, subtitle);

    const option = {
      container: artRef.current,
      url: effectiveSource || "",
      poster: posterUrl || "", // Gán poster trực tiếp trong Artplayer option
      type: isHls ? "m3u8" : undefined,
      volume: 1,
      autoplay: false,
      pip: !isIos, // Disable ArtPlayer built-in PIP on iOS; we add a custom native PIP button instead
      fullscreen: true,
      fullscreenWeb: false,
      playbackRate: true,
      setting: true,
      hotkey: false,
      theme: "#10b981",
      lang: "vi",
      muted: false,
      autoSize: false,
      aspectRatio: false,
      lock: false,
      fastForward: isMobile,
      autoPlayback: false,
      autoCursor: true,
      autoHide: 3000,
      airplay: false,
      playsInline: true,
      clickPause: true,
      settings: [],
      controls: [
        {
          position: "left",
          index: 9,
          html: `<div class="custom-10s-btn" style="display:flex;align-items:center;justify-content:center;position:relative;"><svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="fill:transparent!important;"><path style="fill:transparent!important;" d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path style="fill:transparent!important;" d="M3 3v5h5"/></svg><span style="position:absolute;font-size:9px;font-weight:700;top:50%;left:50%;transform:translate(-50%,-50%);margin-top:1px;">10</span></div>`,
          tooltip: "Lùi 10 giây",
          click() {
            if (typeof this.smartSeekByOffset === "function") {
              this.smartSeekByOffset(-10);
            } else {
              this.backward = 10;
              this.emit("notice", "Lùi 10 giây");
            }
          },
        },
        {
          position: "left",
          index: 12,
          html: `<div class="custom-10s-btn" style="display:flex;align-items:center;justify-content:center;position:relative;"><svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="fill:transparent!important;"><path style="fill:transparent!important;" d="M21 12a9 9 0 1 1-9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path style="fill:transparent!important;" d="M21 3v5h-5"/></svg><span style="position:absolute;font-size:9px;font-weight:700;top:50%;left:50%;transform:translate(-50%,-50%);margin-top:1px;">10</span></div>`,
          tooltip: "Tiến 10 giây",
          click() {
            if (typeof this.smartSeekByOffset === "function") {
              this.smartSeekByOffset(10);
            } else {
              this.forward = 10;
              this.emit("notice", "Tiến 10 giây");
            }
          },
        },
        // Theater mode button (desktop only)
        ...(onToggleTheater && !isMobile
          ? [
            {
              position: "right",
              name: "theater-mode",
              index: 15,
              html: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="15" x="2" y="3" rx="2"/><polyline points="8 21 12 17 16 21"/></svg>`,
              tooltip: theaterMode
                ? "Thoát chế độ rạp phim"
                : "Chế độ rạp phim",
              click: () => {
                if (onToggleTheaterRef.current) onToggleTheaterRef.current();
              },
            },
          ]
          : []),
        // Next Episode button (visibility managed dynamically)
        {
          position: "right",
          name: "next-episode",
          index: 20,
          html: `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/></svg>`,
          tooltip: "Tập tiếp theo",
          click: () => {
            if (
              onNextEpisodeRef.current &&
              (hasNextEpisodeRef.current ||
                (isLastEpisodeOfSeasonRef.current && nextSeasonRef.current))
            ) {
              onNextEpisodeRef.current();
            }
          },
        },
      ],
      layers: [
        {
          name: "header",
          html: headerHtml,
          style: {
            position: "absolute",
            top: "0",
            left: "0",
            right: "0",
            pointerEvents: "none",
          },
        },
        // Floating Next Episode button (shows above control bar)
        {
          name: "next-episode-overlay",
          html: `
            <div id="art-next-ep-layer" style="
              display: none;
              position: absolute;
              bottom: 80px;
              right: 24px;
              background: rgba(255, 255, 255, 0.08);
              backdrop-filter: blur(20px);
              -webkit-backdrop-filter: blur(20px);
              border: 1px solid rgba(255, 255, 255, 0.15);
              border-radius: 12px;
              padding: 14px 24px;
              color: #ffffff;
              font-size: 14px;
              font-weight: 700;
              cursor: pointer;
              align-items: center;
              gap: 12px;
              transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
              box-shadow: 0 24px 48px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.05);
              pointer-events: auto;
              user-select: none;
              max-width: 320px;
            ">
              <span style="letter-spacing: 0.02em; line-height: 1.4;">
                Tập tiếp theo
              </span>
            </div>`,
          click: () => {
            if (
              onNextEpisodeRef.current &&
              (hasNextEpisodeRef.current ||
                (isLastEpisodeOfSeasonRef.current && nextSeasonRef.current))
            ) {
              onNextEpisodeRef.current();
            }
          },
          style: {
            position: "absolute",
            top: "0",
            left: "0",
            right: "0",
            bottom: "0",
            pointerEvents: "none",
          },
        },
      ],
      customType: customType || undefined,
    };

    if (!customType) delete option.customType;
    if (!option.type) delete option.type;
    if (!option.poster) delete option.poster;

    try {
      artInstanceRef.current = new Artplayer(option);
      // Lưu posterUrl trên instance để adapter có thể truy cập khi cần switchUrl trong fatal error recovery
      artInstanceRef.current._hlsPosterUrl = posterUrl || "";
    } catch (err) {
      console.error("[Player] ArtPlayer init error:", err);
      mountedRef.current = false;
      return;
    }

    // Debounced seek — accumulates rapid clicks into one seek, lets hls.js handle the rest
    let seekTimer = null;
    let accumulatedSeekOffset = 0;
    let baseSeekStartTime = null;

    artInstanceRef.current.smartSeekByOffset = (offsetSeconds) => {
      const art = artInstanceRef.current;
      if (!art || !art.video) return;

      const video = art.video;

      if (baseSeekStartTime === null) {
        baseSeekStartTime = video.currentTime || 0;
      }

      accumulatedSeekOffset += offsetSeconds;
      const absOffset = Math.abs(accumulatedSeekOffset);
      const directionStr = accumulatedSeekOffset < 0 ? "Lùi" : "Tiến";
      art.emit("notice", `${directionStr} ${absOffset} giây`);

      if (seekTimer) clearTimeout(seekTimer);

      seekTimer = setTimeout(() => {
        const finalOffset = accumulatedSeekOffset;
        const startPos =
          baseSeekStartTime !== null
            ? baseSeekStartTime
            : video.currentTime || 0;

        accumulatedSeekOffset = 0;
        baseSeekStartTime = null;
        seekTimer = null;

        if (!art || !art.video || finalOffset === 0) return;

        const duration = video.duration || 0;
        let targetTime = Math.max(0, startPos + finalOffset);
        if (duration > 0) targetTime = Math.min(targetTime, duration - 0.5);

        // Just set currentTime — hls.js automatically detects the seek
        // via the browser's 'seeking' event and loads the correct fragment.
        // No manual stopLoad/startLoad needed.
        try {
          video.currentTime = targetTime;
        } catch (e) {
          console.warn("[Player] Seek error:", e);
        }
      }, 350);
    };

    artInstanceRef.current.on("ready", () => {
      if (onReady) onReady(artInstanceRef.current);

      nextEpBtnElRef.current =
        artInstanceRef.current.template?.$player?.querySelector?.(
          "#art-next-ep-layer"
        ) || null;
      if (nextEpBtnElRef.current) {
        const isHoverDevice = window.matchMedia("(hover: hover)").matches;
        if (isHoverDevice) {
          nextEpBtnElRef.current.onmouseenter = () => {
            Object.assign(nextEpBtnElRef.current.style, {
              background: "rgba(255, 255, 255, 0.18)",
              borderColor: "rgba(255, 255, 255, 0.3)",
              transform: "translateY(-4px)",
              boxShadow: "0 25px 50px rgba(0, 0, 0, 0.5)",
            });
          };
          nextEpBtnElRef.current.onmouseleave = () => {
            Object.assign(nextEpBtnElRef.current.style, {
              background: "rgba(255, 255, 255, 0.08)",
              borderColor: "rgba(255, 255, 255, 0.15)",
              transform: "translateY(0)",
              boxShadow: "0 20px 40px rgba(0, 0, 0, 0.4)",
            });
          };
        }
      }

      // Update next episode control visibility immediately on ready
      const nextEpControl =
        artInstanceRef.current.template?.$player?.querySelector(
          ".art-control-next-episode"
        );
      if (nextEpControl) {
        const shouldShow =
          !!onNextEpisodeRef.current &&
          (hasNextEpisodeRef.current ||
            (isLastEpisodeOfSeasonRef.current && nextSeasonRef.current));
        nextEpControl.style.display = shouldShow ? "flex" : "none";
      }
    });

    // Cơ chế Watchdog cực mạnh để ép seek bằng mọi giá (trị dứt điểm mọi bug reset 0:00)
    let forceSeekInterval = null;
    // Guard: ngăn onSeeked gọi startLoad khi seeked được fire bởi chính applyForceSeek.
    // Nếu thiếu guard này → forceSeek → seeked → startLoad → restart pipeline → chậm segment.

    const applyForceSeek = () => {
      const seekTarget = pendingSeekRef.current;
      if (seekTarget > 0 && artInstanceRef.current?.video) {
        const video = artInstanceRef.current.video;
        // Nếu trình duyệt đang thực hiện seek, KHÔNG can thiệp tiếp để tránh hủy các request tải segment (.ts)
        if (video.seeking) {
          return;
        }
        if (video.currentTime < 5 && seekTarget > 10) {
          try {
            if (typeof artInstanceRef.current.seek === "function") {
              artInstanceRef.current.seek(seekTarget);
            } else {
              video.currentTime = seekTarget;
            }
          } catch (e) {
            console.warn("Seek error", e);
          }
        } else if (video.currentTime >= seekTarget - 2) {
          // Đã seek thành công
          pendingSeekRef.current = 0;
          if (forceSeekInterval) {
            clearInterval(forceSeekInterval);
            forceSeekInterval = null;
          }
        }
      } else if (forceSeekInterval && seekTarget <= 0) {
        clearInterval(forceSeekInterval);
        forceSeekInterval = null;
      }
    };

    artInstanceRef.current.on("video:loadedmetadata", () => {
      applyForceSeek();
      // Khởi động watchdog theo dõi trong 5 giây đầu
      if (pendingSeekRef.current > 0 && !forceSeekInterval) {
        forceSeekInterval = setInterval(applyForceSeek, 500);
        setTimeout(() => {
          if (forceSeekInterval) {
            clearInterval(forceSeekInterval);
            forceSeekInterval = null;
          }
        }, 5000); // Tự hủy sau 5s để không gây lag
      }
    });

    artInstanceRef.current.on("video:playing", () => {
      applyForceSeek();
    });

    artInstanceRef.current.on("video:timeupdate", () => {
      const art = artInstanceRef.current;
      if (!art || !art.video) return;
      const t = art.video.currentTime || 0;
      const d = art.video.duration || 0;
      lastPositionRef.current = t;
      if (onTimeUpdateRef.current) onTimeUpdateRef.current(t, d);
      const btn = nextEpBtnElRef.current;
      if (btn && d > 0) {
        const hasNext =
          hasNextEpisodeRef.current ||
          (isLastEpisodeOfSeasonRef.current && nextSeasonRef.current);
        if (hasNext) {
          const remainingTime = d - t;
          const shouldShow = remainingTime <= 190 || t / d >= 0.9;
          btn.style.display = shouldShow ? "inline-flex" : "none";
        } else {
          btn.style.display = "none";
        }
      }
    });

    artInstanceRef.current.on("video:ended", () => {
      const hasNext =
        hasNextEpisodeRef.current ||
        (isLastEpisodeOfSeasonRef.current && nextSeasonRef.current);
      if (nextEpBtnElRef.current && hasNext) {
        nextEpBtnElRef.current.style.display = "inline-flex";
      }
      if (hasNext && onNextEpisodeRef.current) {
        onNextEpisodeRef.current();
      }
    });

    artInstanceRef.current.on("video:play", () =>
      artInstanceRef.current.emit("notice", "Đang phát")
    );
    artInstanceRef.current.on("video:pause", () =>
      artInstanceRef.current.emit("notice", "Đã tạm dừng")
    );
    artInstanceRef.current.on("video:error", () =>
      reportPlaybackIssue("video-error")
    );

    return () => {
      mountedRef.current = false;
      // Clear A/V desync watchdog & post-seek handlers
      const videoEl = artInstanceRef.current?.video;
      if (videoEl?._desyncWatchdog) {
        clearInterval(videoEl._desyncWatchdog);
        videoEl._desyncWatchdog = null;
      }
      if (videoEl?._seekCleanup) {
        videoEl._seekCleanup();
        videoEl._seekCleanup = null;
      }
      if (hlsInstanceRef.current) {
        hlsInstanceRef.current.destroy();
        hlsInstanceRef.current = null;
      }
      if (onReady) onReady(null);
      if (artInstanceRef.current) {
        artInstanceRef.current.destroy(false);
        artInstanceRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Hls, isHls, canUseIframe]);

  const currentEpSlugRef = useRef(episodeSlug);

  useEffect(() => {
    playbackIssueReportedRef.current = false;
    const currentVidTime = artInstanceRef.current?.video?.currentTime;

    if (episodeSlug === currentEpSlugRef.current && currentVidTime > 0) {
      // Đang xem giữa chừng, CHỈ chuyển server/nguồn (cùng tập): giữ vị trí hiện tại
      lastPositionRef.current = currentVidTime;
      pendingSeekRef.current = currentVidTime; // seek lại sau khi source mới load
    } else {
      // Lần đầu load hoặc CHUYỂN TẬP MỚI: sử dụng initialTime mới (hoặc về 0)
      const resumeTime =
        typeof initialTime === "number" &&
          Number.isFinite(initialTime) &&
          initialTime > 0
          ? initialTime
          : 0;
      pendingSeekRef.current = resumeTime;
      lastPositionRef.current = resumeTime;
      currentEpSlugRef.current = episodeSlug; // cập nhật tập hiện tại
    }
  }, [source, initialTime, episodeSlug]);

  // Seamless source/poster switching
  useEffect(() => {
    if (artInstanceRef.current && effectiveSource && !canUseIframe) {
      // Avoid redundant switches if the URL is the same
      if (artInstanceRef.current.url === effectiveSource) return;

      const art = artInstanceRef.current;
      // Reset setting panel về menu gốc (2 option) khi chuyển tập
      // Dùng art.setting.render() không tham số để ép hiển thị lại root menu
      if (art.setting) {
        art.setting.show = false;
        try {
          art.setting.render();
        } catch {
          /* ignore */
        }
      }

      art.switchUrl(effectiveSource, posterUrl);
    }
  }, [effectiveSource, posterUrl, canUseIframe]);

  // Update dynamic UI elements (header, next episode overlay, tooltips, control visibility)
  useEffect(() => {
    const art = artInstanceRef.current;
    if (!art) return;

    // 1. Update Header
    const headerEl = art.template?.$player?.querySelector("#art-header-layer");
    if (headerEl) {
      headerEl.outerHTML = getHeaderHtml(title, subtitle);
    }

    // 2. Update Next Episode Overlay Text
    if (nextEpBtnElRef.current) {
      const span = nextEpBtnElRef.current.querySelector("span");
      if (span) {
        if (isLastEpisodeOfSeason && nextSeason) {
          span.replaceChildren();
          const subDiv = document.createElement("div");
          subDiv.style.cssText =
            "font-size: 11px; opacity: 0.7; margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.1em;";
          subDiv.textContent = `Hết Phần ${currentSeason || ""}`;
          const boldEl = document.createElement("b");
          boldEl.textContent = `Phần ${nextSeason.season} (Tập 1)`;
          span.append(subDiv, "Chuyển sang ", boldEl);
        } else {
          span.textContent = "Tập tiếp theo";
        }
      }

      // If there is no next episode, hide the floating overlay immediately
      const hasNext = hasNextEpisode || (isLastEpisodeOfSeason && nextSeason);
      if (!hasNext) {
        nextEpBtnElRef.current.style.display = "none";
      }
    }

    // 3. Update Control Tooltips
    if (art.controls["next-episode"]) {
      art.controls.update({
        name: "next-episode",
        tooltip:
          isLastEpisodeOfSeason && nextSeason
            ? `Chuyển sang Phần ${nextSeason.season}`
            : "Tập tiếp theo",
      });
    }

    // 4. Update Next Episode Control Visibility
    const nextEpControl = art.template?.$player?.querySelector(
      ".art-control-next-episode"
    );
    if (nextEpControl) {
      const shouldShow =
        !!onNextEpisode &&
        (hasNextEpisode || (isLastEpisodeOfSeason && nextSeason));
      nextEpControl.style.display = shouldShow ? "flex" : "none";
    }

    if (art.controls["theater-mode"]) {
      art.controls.update({
        name: "theater-mode",
        tooltip: theaterMode ? "Thoát chế độ rạp phim" : "Chế độ rạp phim",
      });
    }
  }, [
    title,
    subtitle,
    isLastEpisodeOfSeason,
    nextSeason,
    currentSeason,
    theaterMode,
    hasNextEpisode,
    onNextEpisode,
  ]);

  const containerClass = `relative w-full overflow-hidden bg-black shadow-2xl transition-all duration-500 z-10 rounded-xl sm:rounded-2xl border border-white/10`;

  if (canUseIframe) {
    return (
      <div className={containerClass} style={{ aspectRatio: "16 / 9" }}>
        <iframe
          title="player"
          src={effectiveSource}
          className="h-full w-full"
          allowFullScreen
          sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-forms"
        />
      </div>
    );
  }

  return (
    <div className={containerClass} style={{ aspectRatio: "16 / 9" }}>
      {/* ArtPlayer mount target — must have explicit height */}
      <div
        ref={artRef}
        style={{ width: "100%", height: "100%", display: "block" }}
      />

      {/* Action slot (e.g. admin buttons) */}
      {actionSlot && (
        <div
          className="absolute top-3 right-3 z-40 pointer-events-auto"
          data-control
        >
          {actionSlot}
        </div>
      )}

      {/* Responsive control bar optimization */}
      <style>
        {`
          /* Darken poster */
          .art-poster {
            filter: brightness(0.4) contrast(1.1) !important;
          }

          /* Mouse cursor fixes: ensure cursor is visible when moving or controls are shown */
          .art-video-player {
            cursor: default !important;
          }
          .art-video-player .art-mask,
          .art-video-player .art-video {
            cursor: default !important;
          }
          /* Hide cursor only when ArtPlayer adds the hide class after inactivity */
          .art-video-player.art-hide-cursor,
          .art-video-player.art-hide-cursor * {
            cursor: none !important;
          }
          /* Ensure controls still show the pointer */
          .art-control, .art-control *, .art-setting, .art-setting * {
            cursor: pointer !important;
          }

          /* Force font family on all player elements */
          .art-video-player, 
          .art-video-player *, 
          .art-control, 
          .art-layer, 
          .art-setting, 
          .art-info, 
          .art-contextmenu {
            font-family: 'Manrope', 'Satoshi', system-ui, -apple-system, sans-serif !important;
            -webkit-font-smoothing: antialiased;
          }

          /* Tablet and Mobile Adjustments (Desktop remains default) */
          @media (max-width: 768px) {
            /* Overall adjustments to prevent pushing out of frame */
            .art-bottom {
              white-space: nowrap !important;
              width: 100% !important;
              box-sizing: border-box !important;
              overflow: hidden !important;
              padding-right: 12px !important;
              padding-left: 12px !important;
              padding-bottom: 4px !important;
            }
            .art-controls-left, .art-controls-right {
              display: flex !important;
              align-items: center !important;
              flex-shrink: 1 !important;
              min-width: 0 !important;
            }
            /* Force all controls to not have fixed large widths/margins naturally */
            .art-bottom .art-control {
              min-width: 0 !important;
              margin: 0 !important;
              padding: 0 4px !important;
            }
            .art-bottom .custom-10s-btn {
              margin: 0 6px !important;
            }
            .art-bottom .art-control svg {
              width: 18px !important;
              height: 18px !important;
            }
            .art-bottom .custom-10s-btn svg {
              width: 18px !important;
              height: 18px !important;
            }
            .art-bottom .custom-10s-btn span {
              font-size: 8px !important;
            }
            .art-bottom .art-control-time {
              font-size: 10px !important;
              padding: 0 4px !important;
            }
          }

          /* Mobile L */
          @media (max-width: 480px) {
            .art-bottom .art-control {
              padding: 0 2px !important;
            }
            .art-bottom .custom-10s-btn {
              margin: 0 4px !important;
            }
            .art-bottom .art-control svg {
              width: 16px !important;
              height: 16px !important;
            }
            .art-bottom .custom-10s-btn svg {
              width: 16px !important;
              height: 16px !important;
            }
            .art-bottom .custom-10s-btn span {
              font-size: 7.5px !important;
            }
            .art-bottom .art-control-time {
              font-size: 9px !important;
              padding: 0 2px !important;
              letter-spacing: -0.5px !important;
            }
            .art-bottom {
              padding-right: 10px !important;
              padding-left: 10px !important;
              padding-bottom: 3px !important;
            }
          }

          /* Mobile S */
          @media (max-width: 360px) {
            .art-bottom .art-control {
              padding: 0 1px !important;
            }
            .art-bottom .custom-10s-btn {
              margin: 0 2px !important;
            }
            .art-bottom .art-control svg {
              width: 14px !important;
              height: 14px !important;
            }
            .art-bottom .custom-10s-btn svg {
              width: 14px !important;
              height: 14px !important;
            }
            .art-bottom .custom-10s-btn span {
              font-size: 6px !important;
            }
            .art-bottom .art-control-time {
              font-size: 8px !important;
              letter-spacing: -1px !important;
              padding: 0 1px !important;
            }
            .art-bottom {
              padding-right: 6px !important;
              padding-left: 6px !important;
            }
          }

          /* Header Layer show/hide logic */
          .art-layer-header {
            opacity: 0 !important;
            visibility: hidden !important;
            transition: all 0.4s cubic-bezier(0.4, 0, 0.2, 1) !important;
            transform: translateY(-10px) !important;
          }
          .art-video-player.art-control-show .art-layer-header {
            opacity: 1 !important;
            visibility: visible !important;
            transform: translateY(0) !important;
          }

          /* Hover effect for floating button */
          #art-next-ep-layer:hover {
            /* Handled in JS for background, shadow handled here */
            box-shadow: 0 30px 60px rgba(0, 0, 0, 0.6) !important;
          }

          /* Adjust position for mobile */
          @media (max-width: 768px) {
            #art-next-ep-layer {
              bottom: 65px !important;
              right: 16px !important;
              padding: 10px 16px !important;
              font-size: 11px !important;
              border-radius: 8px !important;
              font-weight: 900 !important;
            }
          }
        `}
      </style>
    </div>
  );
};

export default Player;
