import { auth, db } from "../firebase/config.js";
import { callNetlifyFunction } from "../firebase/netlifyFunctions.js";
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

export function listenToGroupBrainstorms(groupId, onSessions, onError) {
  const sessionCache = new Map();
  const questionListeners = new Map();
  const emit = () => onSessions([...sessionCache.values()]);
  const sessionsQuery = query(
    collection(db, "friendGroups", groupId, "brainstormSessions"),
    orderBy("updatedAt", "desc"),
    limit(5),
  );
  const unsubscribe = onSnapshot(
    sessionsQuery,
    (snapshot) => {
      const sessions = snapshot.docs.map((sessionDoc) => ({
        id: sessionDoc.id,
        ...sessionDoc.data({ serverTimestamps: "estimate" }),
      }));
      const currentIds = new Set(sessions.map((session) => session.id));
      for (const [sessionId, unsubscribe] of questionListeners) {
        const session = sessions.find((item) => item.id === sessionId);
        if (
          !currentIds.has(sessionId)
          || session.status !== "active"
          || !session.memberIds?.includes(auth.currentUser?.uid)
        ) {
          unsubscribe();
          questionListeners.delete(sessionId);
        }
      }

      sessions.forEach((session) => {
        const previous = sessionCache.get(session.id);
        const isParticipant = session.memberIds?.includes(auth.currentUser?.uid);
        sessionCache.set(session.id, {
          ...session,
          ...(isParticipant
            && previous?.currentQuestion
            ? { currentQuestion: previous.currentQuestion }
            : {}),
        });
        if (
          session.status === "active"
          && session.memberIds?.includes(auth.currentUser?.uid)
          && !questionListeners.has(session.id)
        ) {
          const questionRef = doc(
            db,
            "friendGroups",
            groupId,
            "brainstormSessions",
            session.id,
            "live",
            "current",
          );
          const unsubscribe = onSnapshot(
            questionRef,
            (questionSnapshot) => {
              const cachedSession = sessionCache.get(session.id);
              if (!cachedSession || !questionSnapshot.exists()) return;
              sessionCache.set(session.id, {
                ...cachedSession,
                currentQuestion: questionSnapshot.data(),
              });
              emit();
            },
            onError,
          );
          questionListeners.set(session.id, unsubscribe);
        }
      });
      for (const sessionId of sessionCache.keys()) {
        if (!currentIds.has(sessionId)) sessionCache.delete(sessionId);
      }
      emit();
    },
    onError,
  );
  return () => {
    unsubscribe();
    questionListeners.forEach((stop) => stop());
    questionListeners.clear();
  };
}

export async function callGroupBrainstorm(action, payload = {}) {
  const response = await callNetlifyFunction("group-brainstorm", { action, ...payload });
  return response.data;
}
