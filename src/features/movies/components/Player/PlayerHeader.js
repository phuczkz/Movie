const escapeHtml = (str) =>
  String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/**
 * Returns the HTML string for the header layer used inside ArtPlayer.
 */
export const getHeaderHtml = (title, subtitle) => {
  const safeTitle = title ? escapeHtml(title) : "";
  const safeSubtitle = subtitle ? escapeHtml(subtitle) : "";
  return `
    <div id="art-header-layer" style="
      pointer-events:none;
      background:linear-gradient(to bottom,rgba(0,0,0,0.8) 0%,rgba(0,0,0,0) 100%);
      padding:16px 20px;
      display:flex;flex-direction:column;gap:4px;
      width:100%;box-sizing:border-box;
    ">
      ${safeTitle ? `<p style="margin:0;font-size:14px;font-weight:700;color:#fff;text-shadow:0 2px 10px rgba(0,0,0,0.5);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:520px;letter-spacing:-0.01em;">${safeTitle}</p>` : ""}
      ${safeSubtitle ? `<p style="margin:0;font-size:11.5px;font-weight:500;color:rgba(255,255,255,0.7);text-shadow:0 1px 4px rgba(0,0,0,0.5);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:520px">${safeSubtitle}</p>` : ""}
    </div>`;
};
