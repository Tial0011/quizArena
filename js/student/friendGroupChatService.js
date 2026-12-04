import { auth, db } from "../firebase/config.js";
import { callNetlifyFunction } from "../firebase/netlifyFunctions.js";
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const RECENT_MESSAGE_LIMIT = 50;
export const GROUP_MESSAGE_MAX_LENGTH = 1000;

export function listenToGroupMessages(groupId, onMessages, onError) {
  let unsubscribe = () => {};
  let cancelled = false;

  const startListener = async () => {
    const userId = auth.currentUser?.uid;
    if (!userId) throw new Error("Sign in again to open this group chat.");
    const response = await callNetlifyFunction("group-brainstorm", {
      action: "prepare-chat-history",
      groupId,
    });
    if (cancelled) return;
    const membershipId = response?.data?.chatMembershipId;
    if (typeof membershipId !== "string" || !membershipId) {
      throw new Error("Your group chat membership could not be loaded.");
    }

    const messagesQuery = query(
      collection(
        db,
        "friendGroups",
        groupId,
        "memberChats",
        userId,
        "sessions",
        membershipId,
        "messages",
      ),
      orderBy("createdAt", "desc"),
      limit(RECENT_MESSAGE_LIMIT),
    );
    unsubscribe = onSnapshot(
      messagesQuery,
      (snapshot) => {
        const messages = snapshot.docs
          .map((messageDoc) => ({
            id: messageDoc.id,
            ...messageDoc.data({ serverTimestamps: "estimate" }),
          }))
          .reverse();
        onMessages(messages);
      },
      (error) => {
        if (!cancelled) onError(error);
      },
    );
  };

  startListener().catch((error) => {
    if (!cancelled) onError(error);
  });

  return () => {
    cancelled = true;
    unsubscribe();
  };
}

export async function sendGroupMessage(groupId, text) {
  if (typeof text !== "string") {
    throw new Error("Message text must be a string.");
  }
  const cleanText = text.trim();
  if (!groupId || !cleanText) {
    throw new Error("A group and a non-empty message are required.");
  }
  if (cleanText.length > GROUP_MESSAGE_MAX_LENGTH) {
    throw new Error(`Messages must be ${GROUP_MESSAGE_MAX_LENGTH} characters or fewer.`);
  }

  return callNetlifyFunction("group-brainstorm", {
    action: "send-chat-message",
    groupId,
    text: cleanText,
  });
}
