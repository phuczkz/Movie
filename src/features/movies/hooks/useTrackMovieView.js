import { useEffect, useRef } from "react";
import { doc, increment, setDoc, serverTimestamp, arrayUnion } from "firebase/firestore";
import { db } from "@/firebase.config.js";

/**
 * Record at most one movie view per page visit once movie metadata and auth state settle.
 */
export const useTrackMovieView = (slug, movie, user, authLoading) => {
  const trackedViewSlugRef = useRef(null);

  useEffect(() => {
    if (!slug || !db || authLoading || !movie?.name) return;
    if (trackedViewSlugRef.current === slug) return;
    trackedViewSlugRef.current = slug;

    const updateData = {
      slug,
      name: movie?.name || movie?.title || slug,
      poster: movie?.poster_url || movie?.thumb_url || "",
      views: increment(1),
      lastViewedAt: serverTimestamp(),
    };

    if (user?.uid) {
      updateData.userIds = arrayUnion(user.uid);
    }

    setDoc(doc(db, "movieViews", slug), updateData, { merge: true }).catch((err) =>
      console.warn("[ViewTracking] Error updating views:", err)
    );
  }, [slug, movie, user, authLoading]);
};
