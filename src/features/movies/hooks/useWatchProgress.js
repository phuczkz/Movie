import { useCallback, useRef } from "react";
import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  serverTimestamp,
  getCountFromServer,
  query,
  collection,
  orderBy,
  limit,
  getDocs,
  writeBatch,
} from "firebase/firestore";
import { db } from '@/firebase.config.js';
import { useAuth } from '@/features/auth/context/AuthContext.jsx';

export const MIN_SECONDS_TO_SAVE = 10;
export const MIN_SECONDS_CONTINUE_WATCHING = 30;
const SAVE_DEBOUNCE_MS = 15_000;
const MAX_HISTORY_DOCS = 50;
const CLEANUP_BATCH_SIZE = 20;
const CLEANUP_COOLDOWN_MS = 10 * 60 * 1000;

const lastCleanupByUid = new Map();

const buildProgressPayload = (slug, data) => ({
  slug,
  episodeSlug: data.episodeSlug || null,
  episodeName: data.episodeName || null,
  episodeNumber: Number.isFinite(Number(data.episodeNumber))
    ? Number(data.episodeNumber)
    : null,
  server: data.server || null,
  currentTime: Math.floor(data.currentTime),
  duration: Math.floor(Number.isFinite(Number(data.duration)) ? Number(data.duration) : 0),
  movieName: data.movieName || null,
  seasonNumber: data.seasonNumber !== undefined ? data.seasonNumber : null,
  posterUrl: data.posterUrl || null,
  updatedAt: serverTimestamp(),
});

const cleanupOldProgressIfNeeded = async (uid) => {
  const now = Date.now();
  const lastRun = lastCleanupByUid.get(uid) || 0;
  if (now - lastRun < CLEANUP_COOLDOWN_MS) return;
  lastCleanupByUid.set(uid, now);

  const coll = collection(db, "users", uid, "WatchProgress");
  const snapshotCount = await getCountFromServer(coll);
  if (snapshotCount.data().count <= MAX_HISTORY_DOCS) return;

  const q = query(coll, orderBy("updatedAt", "asc"), limit(CLEANUP_BATCH_SIZE));
  const oldDocs = await getDocs(q);
  if (oldDocs.empty) return;

  const batch = writeBatch(db);
  oldDocs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
};

export const useWatchProgress = () => {
  const { user } = useAuth();
  const uid = user?.uid || null;
  const lastSaveRef = useRef(0);

  const writeProgress = useCallback(
    async (slug, data) => {
      if (!uid || !db || !slug) return false;
      if (!data || !Number.isFinite(data.currentTime) || data.currentTime < MIN_SECONDS_TO_SAVE) {
        return false;
      }

      const ref = doc(db, "users", uid, "WatchProgress", slug);
      await setDoc(ref, buildProgressPayload(slug, data), { merge: true });
      return true;
    },
    [uid]
  );

  const saveProgress = useCallback(
    async (slug, data) => {
      if (!uid || !db || !slug) return;
      if (!data || !Number.isFinite(data.currentTime) || data.currentTime < MIN_SECONDS_TO_SAVE) {
        return;
      }

      const now = Date.now();
      if (now - lastSaveRef.current < SAVE_DEBOUNCE_MS) return;
      lastSaveRef.current = now;

      try {
        await writeProgress(slug, data);
      } catch (err) {
        // Silently fail — progress saving is not critical
        console.warn("[WatchProgress] save failed:", err.message);
      }
    },
    [uid, writeProgress]
  );

  const forceSave = useCallback(
    async (slug, data, options = {}) => {
      if (!uid || !db || !slug) return;
      if (!data || !Number.isFinite(data.currentTime) || data.currentTime < MIN_SECONDS_TO_SAVE) {
        return;
      }

      lastSaveRef.current = Date.now();
      try {
        const saved = await writeProgress(slug, data);
        if (saved && !options.skipCleanup) {
          await cleanupOldProgressIfNeeded(uid);
        }
      } catch (err) {
        console.warn("[WatchProgress] force save failed:", err.message);
      }
    },
    [uid, writeProgress]
  );

  const loadProgress = useCallback(
    async (slug) => {
      if (!uid || !db || !slug) return null;

      try {
        const ref = doc(db, "users", uid, "WatchProgress", slug);
        const snapshot = await getDoc(ref);
        if (!snapshot.exists()) return null;
        return snapshot.data();
      } catch (err) {
        console.warn("[WatchProgress] load failed:", err.message);
        return null;
      }
    },
    [uid]
  );

  const clearProgress = useCallback(
    async (slug) => {
      if (!uid || !db || !slug) return;
      try {
        const ref = doc(db, "users", uid, "WatchProgress", slug);
        await deleteDoc(ref);
      } catch (err) {
        console.warn("[WatchProgress] clear failed:", err.message);
      }
    },
    [uid]
  );

  return { saveProgress, forceSave, loadProgress, clearProgress };
};

export default useWatchProgress;
