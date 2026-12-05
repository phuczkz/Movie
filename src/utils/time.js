/**
 * Format duration in seconds to H:MM:SS or M:SS.
 * @param {number} secs
 * @returns {string}
 */
export const formatTime = (secs) => {
  if (!Number.isFinite(Number(secs)) || Number(secs) <= 0) return "0:00";
  const s = Math.floor(Number(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }
  return `${m}:${String(sec).padStart(2, "0")}`;
};
