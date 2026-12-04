import { db } from "../firebase/config.js";
import {
  addDoc,
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const RECENT_MESSAGE_LIMIT = 50;
export const GROUP_MESSAGE_MAX_LENGTH = 1000;

export function listenToGroupMessages(groupId, onMessages, onError) {
  const messagesQuery = query(
    collection(db, "friendGroups", groupId, "messages"),
    orderBy("createdAt", "desc"),
    limit(RECENT_MESSAGE_LIMIT),
  );

  return onSnapshot(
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
    onError,
  );
}

export function sendGroupMessage(groupId, senderId, senderName, text) {
  if (typeof text !== "string") {
    throw new Error("Message text must be a string.");
  }
  const cleanText = text.trim();
  if (!groupId || !senderId || !cleanText) {
    throw new Error("A group and a non-empty message are required.");
  }
  if (typeof senderName !== "string" || !senderName || senderName.length > 120) {
    throw new Error("A valid profile name is required to send a message.");
  }
  if (cleanText.length > GROUP_MESSAGE_MAX_LENGTH) {
    throw new Error(`Messages must be ${GROUP_MESSAGE_MAX_LENGTH} characters or fewer.`);
  }

  return addDoc(collection(db, "friendGroups", groupId, "messages"), {
    senderId,
    senderName,
    text: cleanText,
    createdAt: serverTimestamp(),
  });
}
