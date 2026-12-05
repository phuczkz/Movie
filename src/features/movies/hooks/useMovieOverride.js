import { useEffect, useState } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { db } from "@/firebase.config.js";

const DEFAULT_OVERRIDE = { mode: "full" };

/**
 * Listen to admin movieOverrides/{slug} in Firestore (e.g. trailer-only override).
 */
export const useMovieOverride = (slug) => {
  const [overrideState, setOverrideState] = useState({
    slug: null,
    data: null,
  });

  useEffect(() => {
    if (!db || !slug) return;
    return onSnapshot(
      doc(db, "movieOverrides", slug),
      (snap) => {
        setOverrideState({
          slug,
          data: snap.exists() ? snap.data() : DEFAULT_OVERRIDE,
        });
      },
      (err) => {
        console.warn("MovieOverride error:", err);
        setOverrideState({ slug, data: DEFAULT_OVERRIDE });
      }
    );
  }, [slug]);

  return slug && overrideState.slug === slug ? overrideState.data : null;
};
