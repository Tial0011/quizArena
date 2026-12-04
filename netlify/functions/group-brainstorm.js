const { createHash } = require("node:crypto");
const { authenticate, json, methodNotAllowed } = require("../lib/http");

const FREE_QUIZ_ID = "odlJoarhn2atl14EpZq6";
const MAX_QUESTIONS = 25;
const MAX_PARTICIPANTS = 5;
const SESSION_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function fail(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}

function readBody(event) {
  try {
    return JSON.parse(event.body || "{}");
  } catch {
    fail(400, "The request could not be read.");
  }
}

function validateId(value, label) {
  if (typeof value !== "string" || !value || value.includes("/") || value.length > 150) {
    fail(400, `A valid ${label} is required.`);
  }
  return value;
}

function answerDocumentId(questionIndex, uid) {
  const uidHash = createHash("sha256").update(uid).digest("hex");
  return `${questionIndex}_${uidHash}`;
}

function publicQuestion(question) {
  return {
    question: question.question,
    image: typeof question.image === "string" ? question.image : "",
    options: question.options,
  };
}

function shuffle(items) {
  for (let index = items.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
  }
  return items;
}

function isSessionExpired(session) {
  const createdAt = session.createdAt;
  return !createdAt
    || typeof createdAt.toMillis !== "function"
    || Date.now() - createdAt.toMillis() >= SESSION_MAX_AGE_MS;
}

function isQuestionExpired(session) {
  const deadline = session.questionDeadline;
  return Boolean(
    deadline
    && typeof deadline.toMillis === "function"
    && Date.now() >= deadline.toMillis(),
  );
}

async function getGroup(db, groupId, uid) {
  const groupSnapshot = await db.collection("friendGroups").doc(groupId).get();
  if (!groupSnapshot.exists) fail(404, "This friend group could not be found.");
  const group = groupSnapshot.data();
  if (!Array.isArray(group.memberIds) || !group.memberIds.includes(uid)) {
    fail(403, "Only members of this friend group can brainstorm here.");
  }
  return group;
}

async function getQuiz(db, quizId, uid) {
  if (quizId !== FREE_QUIZ_ID) {
    const purchaseSnapshot = await db.collection("purchases")
      .where("userId", "==", uid)
      .where("status", "==", "paid")
      .get();
    const ownsQuiz = purchaseSnapshot.docs.some(
      (purchase) => purchase.data().quizId === quizId,
    );
    if (!ownsQuiz) {
      fail(403, "You need to own this quiz to join its brainstorm. The free GES 111 quiz is available to everyone.");
    }
  }

  const quizSnapshot = await db.collection("quizzes").doc(quizId).get();
  if (!quizSnapshot.exists) fail(404, "This quiz could not be found.");
  const quiz = quizSnapshot.data();
  return {
    id: quizId,
    title: quiz.title || quiz.name || quiz.quizName || "Quiz",
  };
}

async function getParticipantName(db, uid, tokenName) {
  const userSnapshot = await db.collection("users").doc(uid).get();
  const profile = userSnapshot.exists ? userSnapshot.data() : {};
  return profile.displayName || profile.name || tokenName || "Student";
}

function recordSessionFinished(transaction, db, FieldValue, groupId, sessionId, group, session) {
  const groupName = typeof group.name === "string" && group.name.trim()
    ? group.name.trim().slice(0, 80)
    : "Your group";
  const quizTitle = typeof session.quizTitle === "string" && session.quizTitle.trim()
    ? session.quizTitle.trim().slice(0, 120)
    : "Quiz brainstorm";
  const message = `The ${quizTitle} brainstorm has finished in ${groupName}.`;
  const chatMessageRef = db.collection("friendGroups").doc(groupId)
    .collection("messages").doc(`brainstorm-finished-${sessionId}`);

  transaction.create(chatMessageRef, {
    senderId: "system",
    senderName: "Quiz Arena",
    text: message,
    type: "system",
    eventType: "brainstorm_finished",
    sessionId,
    createdAt: FieldValue.serverTimestamp(),
  });

  [...new Set(group.memberIds || [])].forEach((targetUserId) => {
    transaction.create(db.collection("notifications").doc(), {
      message: `${groupName} finished brainstorming ${quizTitle}. Open your group chat to see the update.`,
      createdBy: "Quiz Arena",
      targetUserId,
      createdAt: FieldValue.serverTimestamp(),
    });
  });
}

async function getQuestion(db, questionId) {
  const questionSnapshot = await db.collection("questions").doc(questionId).get();
  if (!questionSnapshot.exists) fail(404, "A quiz question could not be loaded.");
  const question = questionSnapshot.data();
  if (
    typeof question.question !== "string"
    || !Array.isArray(question.options)
    || question.options.length < 2
    || !Number.isInteger(question.answer)
    || question.answer < 0
    || question.answer >= question.options.length
  ) {
    fail(422, "A quiz question is not ready for a brainstorm session.");
  }
  return question;
}

async function getOwnedQuizzes(db, uid) {
  const purchases = await db.collection("purchases")
    .where("userId", "==", uid)
    .where("status", "==", "paid")
    .get();
  const quizIds = [...new Set(purchases.docs
    .map((purchase) => purchase.data().quizId)
    .filter((quizId) => typeof quizId === "string" && quizId && quizId !== FREE_QUIZ_ID))];
  const quizSnapshots = await Promise.all(quizIds.map((quizId) => (
    db.collection("quizzes").doc(quizId).get()
  )));
  const quizzes = quizSnapshots
    .filter((snapshot) => snapshot.exists)
    .map((snapshot) => ({
      id: snapshot.id,
      title: snapshot.data().title || snapshot.data().name || snapshot.data().quizName || "Quiz",
    }))
    .sort((left, right) => left.title.localeCompare(right.title));
  quizzes.unshift({ id: FREE_QUIZ_ID, title: "GES 111 (Free)" });
  return quizzes;
}

async function createSession({
  db, FieldValue, Timestamp, uid, tokenName, groupId, quizId, durationSeconds,
}) {
  const quiz = await getQuiz(db, quizId, uid);
  const questionSnapshot = await db.collection("questions")
    .where("quizId", "==", quizId)
    .get();
  const availableQuestions = shuffle(questionSnapshot.docs
    .filter((questionDoc) => {
      const question = questionDoc.data();
      return typeof question.question === "string"
        && Array.isArray(question.options)
        && question.options.length >= 2
        && Number.isInteger(question.answer)
        && question.answer >= 0
        && question.answer < question.options.length;
    })
    .map((questionDoc) => questionDoc.id))
    .slice(0, MAX_QUESTIONS);
  if (!availableQuestions.length) fail(422, "This quiz has no questions ready for brainstorming.");

  const name = await getParticipantName(db, uid, tokenName);
  const firstQuestion = await getQuestion(db, availableQuestions[0]);
  const sessionRef = db.collection("friendGroups")
    .doc(groupId)
    .collection("brainstormSessions")
    .doc();
  const liveQuestionRef = sessionRef.collection("live").doc("current");
  const privateRef = sessionRef.collection("private").doc("quiz");
  const groupRef = db.collection("friendGroups").doc(groupId);
  await db.runTransaction(async (transaction) => {
    const groupSnapshot = await transaction.get(groupRef);
    if (
      !groupSnapshot.exists
      || !Array.isArray(groupSnapshot.data().memberIds)
      || !groupSnapshot.data().memberIds.includes(uid)
    ) {
      fail(403, "Only members of this friend group can brainstorm here.");
    }
    const activeId = groupSnapshot.data().activeBrainstormSessionId;
    let activeRef = null;
    let activeSnapshot = null;
    if (activeId) {
      activeRef = groupRef.collection("brainstormSessions").doc(activeId);
      activeSnapshot = await transaction.get(activeRef);
    }
    if (activeSnapshot?.exists && activeSnapshot.data().status === "active") {
      if (!isSessionExpired(activeSnapshot.data())) {
        fail(409, "This group already has an active brainstorm. Join it to continue.");
      }
      transaction.update(activeRef, {
        status: "finished",
        finishedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      recordSessionFinished(
        transaction,
        db,
        FieldValue,
        groupId,
        activeId,
        groupSnapshot.data(),
        activeSnapshot.data(),
      );
    }
    transaction.create(sessionRef, {
      groupId,
      quizId,
      quizTitle: quiz.title,
      hostId: uid,
      hostName: name,
      memberIds: [uid],
      participants: [{ uid, name }],
      questionCount: availableQuestions.length,
      currentQuestionIndex: 0,
      durationSeconds,
      questionDeadline: Timestamp.fromMillis(Date.now() + durationSeconds * 1000),
      answeredBy: [],
      status: "active",
      revealed: false,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.create(liveQuestionRef, publicQuestion(firstQuestion));
    transaction.create(privateRef, { questionIds: availableQuestions });
    transaction.update(groupRef, { activeBrainstormSessionId: sessionRef.id });
  });
  return { sessionId: sessionRef.id };
}

async function joinSession({ db, FieldValue, uid, tokenName, groupId, sessionId }) {
  const groupRef = db.collection("friendGroups").doc(groupId);
  const sessionRef = db.collection("friendGroups").doc(groupId)
    .collection("brainstormSessions").doc(sessionId);
  const name = await getParticipantName(db, uid, tokenName);
  let expired = false;
  await db.runTransaction(async (transaction) => {
    const groupSnapshot = await transaction.get(groupRef);
    if (
      !groupSnapshot.exists
      || !Array.isArray(groupSnapshot.data().memberIds)
      || !groupSnapshot.data().memberIds.includes(uid)
    ) {
      fail(403, "Only members of this friend group can brainstorm here.");
    }
    const sessionSnapshot = await transaction.get(sessionRef);
    if (!sessionSnapshot.exists) fail(404, "This brainstorm session could not be found.");
    const session = sessionSnapshot.data();
    if (session.status !== "active") fail(409, "This brainstorm session has ended.");
    if (!Array.isArray(session.memberIds)) fail(422, "This brainstorm session is not ready.");
    if (isSessionExpired(session)) {
      transaction.update(sessionRef, {
        status: "finished",
        finishedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (groupSnapshot.data().activeBrainstormSessionId === sessionId) {
        transaction.update(groupRef, { activeBrainstormSessionId: FieldValue.delete() });
      }
      recordSessionFinished(
        transaction,
        db,
        FieldValue,
        groupId,
        sessionId,
        groupSnapshot.data(),
        session,
      );
      expired = true;
      return;
    }
    if (session.memberIds.includes(uid)) return;
    if (session.memberIds.length >= MAX_PARTICIPANTS) {
      fail(409, "This brainstorm has reached its participant limit.");
    }
    await getQuiz(db, session.quizId, uid);
    transaction.update(sessionRef, {
      memberIds: FieldValue.arrayUnion(uid),
      participants: FieldValue.arrayUnion({ uid, name }),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  if (expired) fail(409, "This brainstorm has expired. Start a new session to continue.");
  return { sessionId };
}

async function submitAnswer({ db, FieldValue, uid, groupId, sessionId, optionIndex }) {
  if (!Number.isInteger(optionIndex) || optionIndex < 0) {
    fail(400, "Choose one of the available answers.");
  }
  const sessionRef = db.collection("friendGroups").doc(groupId)
    .collection("brainstormSessions").doc(sessionId);
  await db.runTransaction(async (transaction) => {
    const sessionSnapshot = await transaction.get(sessionRef);
    if (!sessionSnapshot.exists) fail(404, "This brainstorm session could not be found.");
    const session = sessionSnapshot.data();
    if (session.status !== "active" || session.revealed) {
      fail(409, "Answers are closed for this question.");
    }
    if (
      !session.questionDeadline
      || typeof session.questionDeadline.toMillis !== "function"
      || isQuestionExpired(session)
    ) {
      fail(409, "Time is up. Wait for the answer to be revealed.");
    }
    if (!Array.isArray(session.memberIds) || !session.memberIds.includes(uid)) {
      fail(403, "Join this brainstorm before answering.");
    }
    const liveQuestionSnapshot = await transaction.get(
      sessionRef.collection("live").doc("current"),
    );
    if (!liveQuestionSnapshot.exists) fail(422, "This brainstorm question is not ready.");
    const question = liveQuestionSnapshot.data();
    if (!question || optionIndex >= question.options.length) {
      fail(400, "Choose one of the available answers.");
    }
    const answerRef = sessionRef.collection("answers")
      .doc(answerDocumentId(session.currentQuestionIndex, uid));
    const answerSnapshot = await transaction.get(answerRef);
    if (answerSnapshot.exists) fail(409, "You have already answered this question.");

    transaction.create(answerRef, {
      userId: uid,
      questionIndex: session.currentQuestionIndex,
      optionIndex,
      createdAt: FieldValue.serverTimestamp(),
    });
    transaction.update(sessionRef, {
      answeredBy: FieldValue.arrayUnion(uid),
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  return { submitted: true };
}

async function revealAnswer({ db, FieldValue, uid, groupId, sessionId, timeoutReveal = false }) {
  const sessionRef = db.collection("friendGroups").doc(groupId)
    .collection("brainstormSessions").doc(sessionId);
  const initialSnapshot = await sessionRef.get();
  if (!initialSnapshot.exists) fail(404, "This brainstorm session could not be found.");
  const initialSession = initialSnapshot.data();
  if (
    timeoutReveal
      ? !initialSession.memberIds?.includes(uid)
      : initialSession.hostId !== uid
  ) {
    fail(403, timeoutReveal
      ? "Join this brainstorm before revealing the answer."
      : "Only the session host can reveal the answer.");
  }
  if (initialSession.status !== "active") {
    fail(409, "This question is not ready to be revealed.");
  }
  if (initialSession.revealed) return { revealed: true };
  if (!timeoutReveal && !initialSession.answeredBy?.includes(uid)) {
    fail(409, "Submit your answer before revealing so it is included in the count.");
  }
  if (timeoutReveal && !isQuestionExpired(initialSession)) {
    fail(409, "The timer is still running.");
  }

  const privateSnapshot = await sessionRef.collection("private").doc("quiz").get();
  if (!privateSnapshot.exists) fail(422, "This brainstorm session is not ready.");
  const questionId = privateSnapshot.data().questionIds[initialSession.currentQuestionIndex];
  if (!questionId) fail(422, "This brainstorm session is not ready.");
  const question = await getQuestion(db, questionId);
  const answersSnapshot = await sessionRef.collection("answers")
    .where("questionIndex", "==", initialSession.currentQuestionIndex)
    .get();
  const answerUserIds = answersSnapshot.docs
    .map((answerDoc) => answerDoc.data().userId)
    .sort();
  const answerCounts = Array(question.options.length).fill(0);
  let correctCount = 0;
  answersSnapshot.docs.forEach((answerDoc) => {
    const answer = answerDoc.data();
    if (answer.optionIndex >= 0 && answer.optionIndex < answerCounts.length) {
      answerCounts[answer.optionIndex] += 1;
      if (answer.optionIndex === question.answer) correctCount += 1;
    }
  });

  await db.runTransaction(async (transaction) => {
    const currentSnapshot = await transaction.get(sessionRef);
    if (!currentSnapshot.exists) fail(404, "This brainstorm session could not be found.");
    const currentSession = currentSnapshot.data();
    const canReveal = timeoutReveal
      ? currentSession.memberIds?.includes(uid)
      : currentSession.hostId === uid;
    if (!canReveal) fail(403, "You are no longer allowed to reveal this answer.");
    if (!timeoutReveal && !currentSession.answeredBy?.includes(uid)) {
      fail(409, "Submit your answer before revealing so it is included in the count.");
    }
    if (
      currentSession.status !== "active"
      || currentSession.revealed
      || currentSession.currentQuestionIndex !== initialSession.currentQuestionIndex
      || JSON.stringify([...(currentSession.answeredBy || [])].sort()) !== JSON.stringify(answerUserIds)
      || (timeoutReveal && !isQuestionExpired(currentSession))
    ) {
      fail(409, "This question has already changed.");
    }
    transaction.update(sessionRef, {
      revealed: true,
      updatedAt: FieldValue.serverTimestamp(),
    });
    transaction.update(
      sessionRef.collection("live").doc("current"),
      {
        correctOption: question.answer,
        answerCounts,
        correctCount,
        answeredCount: answerUserIds.length,
        participantCount: currentSession.memberIds.length,
      },
    );
  });
  return { revealed: true };
}

async function advanceSession({ db, FieldValue, Timestamp, uid, groupId, sessionId }) {
  const sessionRef = db.collection("friendGroups").doc(groupId)
    .collection("brainstormSessions").doc(sessionId);
  const initialSnapshot = await sessionRef.get();
  if (!initialSnapshot.exists) fail(404, "This brainstorm session could not be found.");
  const initialSession = initialSnapshot.data();
  if (initialSession.hostId !== uid) fail(403, "Only the session host can advance the brainstorm.");
  if (initialSession.status !== "active" || !initialSession.revealed) {
    fail(409, "Reveal the current answer before moving on.");
  }

  const privateSnapshot = await sessionRef.collection("private").doc("quiz").get();
  if (!privateSnapshot.exists || !Array.isArray(privateSnapshot.data().questionIds)) {
    fail(422, "This brainstorm session is not ready.");
  }
  const questionIds = privateSnapshot.data().questionIds;
  const nextIndex = initialSession.currentQuestionIndex + 1;
  const nextQuestion = nextIndex < questionIds.length
    ? await getQuestion(db, questionIds[nextIndex])
    : null;
  const durationSeconds = [10, 30].includes(initialSession.durationSeconds)
    ? initialSession.durationSeconds
    : 30;
  await db.runTransaction(async (transaction) => {
    const currentSnapshot = await transaction.get(sessionRef);
    if (!currentSnapshot.exists) fail(404, "This brainstorm session could not be found.");
    const currentSession = currentSnapshot.data();
    if (
      currentSession.hostId !== uid
      || currentSession.status !== "active"
      || !currentSession.revealed
      || currentSession.currentQuestionIndex !== initialSession.currentQuestionIndex
    ) {
      fail(409, "This brainstorm session has already changed.");
    }
    if (!nextQuestion) {
      const groupRef = db.collection("friendGroups").doc(groupId);
      const groupSnapshot = await transaction.get(groupRef);
      transaction.update(sessionRef, {
        status: "finished",
        finishedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      if (groupSnapshot.exists && groupSnapshot.data().activeBrainstormSessionId === sessionId) {
        transaction.update(groupRef, { activeBrainstormSessionId: FieldValue.delete() });
      }
      if (groupSnapshot.exists) {
        recordSessionFinished(
          transaction,
          db,
          FieldValue,
          groupId,
          sessionId,
          groupSnapshot.data(),
          currentSession,
        );
      }
      return;
    }
    transaction.set(sessionRef.collection("live").doc("current"), publicQuestion(nextQuestion));
    transaction.update(sessionRef, {
      currentQuestionIndex: nextIndex,
      questionDeadline: Timestamp.fromMillis(Date.now() + durationSeconds * 1000),
      answeredBy: [],
      revealed: false,
      updatedAt: FieldValue.serverTimestamp(),
    });
  });
  return { finished: !nextQuestion };
}

async function endSession({ db, FieldValue, uid, groupId, sessionId }) {
  const sessionRef = db.collection("friendGroups").doc(groupId)
    .collection("brainstormSessions").doc(sessionId);
  const groupRef = db.collection("friendGroups").doc(groupId);
  let alreadyFinished = false;
  await db.runTransaction(async (transaction) => {
    const sessionSnapshot = await transaction.get(sessionRef);
    if (!sessionSnapshot.exists) fail(404, "This brainstorm session could not be found.");
    const session = sessionSnapshot.data();
    if (session.hostId !== uid) fail(403, "Only the session host can end the brainstorm.");
    if (session.status === "finished") {
      alreadyFinished = true;
      return;
    }
    if (session.status !== "active") fail(409, "This brainstorm session is not active.");
    const groupSnapshot = await transaction.get(groupRef);
    if (!groupSnapshot.exists) fail(404, "This friend group could not be found.");
    transaction.update(sessionRef, {
      status: "finished",
      finishedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (groupSnapshot.data().activeBrainstormSessionId === sessionId) {
      transaction.update(groupRef, { activeBrainstormSessionId: FieldValue.delete() });
    }
    recordSessionFinished(
      transaction,
      db,
      FieldValue,
      groupId,
      sessionId,
      groupSnapshot.data(),
      session,
    );
  });
  return { finished: true, alreadyFinished };
}

async function removeGroupMember({ db, FieldValue, uid, groupId, memberId }) {
  const groupRef = db.collection("friendGroups").doc(groupId);
  let outcome = { removed: false, alreadyRemoved: false };

  await db.runTransaction(async (transaction) => {
    const groupSnapshot = await transaction.get(groupRef);
    if (!groupSnapshot.exists) fail(404, "This friend group could not be found.");
    const group = groupSnapshot.data();
    if (group.ownerId !== uid) fail(403, "Only the group owner can remove members.");
    if (memberId === uid || memberId === group.ownerId) {
      fail(409, "The group owner cannot be removed.");
    }

    const memberIds = Array.isArray(group.memberIds) ? group.memberIds : [];
    if (!memberIds.includes(memberId)) {
      outcome = { removed: false, alreadyRemoved: true };
      return;
    }
    const remainingGroupIds = memberIds.filter((id) => id !== memberId);
    const groupUpdates = { memberIds: remainingGroupIds };
    const activeSessionId = group.activeBrainstormSessionId;
    let activeSessionRef = null;
    let activeSession = null;
    let answerRef = null;
    let answerExists = false;

    if (activeSessionId) {
      activeSessionRef = groupRef.collection("brainstormSessions").doc(activeSessionId);
      const sessionSnapshot = await transaction.get(activeSessionRef);
      if (sessionSnapshot.exists) {
        activeSession = sessionSnapshot.data();
        if (activeSession.status === "active") {
          const sessionMemberIds = Array.isArray(activeSession.memberIds)
            ? activeSession.memberIds
            : [];
          const isSessionMember = sessionMemberIds.includes(memberId);
          if (isSessionMember && !activeSession.revealed) {
            answerRef = activeSessionRef.collection("answers")
              .doc(answerDocumentId(activeSession.currentQuestionIndex, memberId));
            const answerSnapshot = await transaction.get(answerRef);
            answerExists = answerSnapshot.exists;
          }
        } else {
          groupUpdates.activeBrainstormSessionId = FieldValue.delete();
        }
      } else {
        groupUpdates.activeBrainstormSessionId = FieldValue.delete();
      }
    }

    if (activeSession?.status === "active") {
      const participants = Array.isArray(activeSession.participants)
        ? activeSession.participants
        : [];
      const sessionMemberIds = Array.isArray(activeSession.memberIds)
        ? activeSession.memberIds
        : [];
      const remainingSessionIds = sessionMemberIds.filter(
        (id) => id !== memberId && remainingGroupIds.includes(id),
      );
      const updates = {
        memberIds: sessionMemberIds.filter((id) => id !== memberId),
        participants: participants.filter((participant) => participant?.uid !== memberId),
        answeredBy: (Array.isArray(activeSession.answeredBy) ? activeSession.answeredBy : [])
          .filter((id) => id !== memberId),
        updatedAt: FieldValue.serverTimestamp(),
      };

      if (answerExists) transaction.delete(answerRef);

      if (activeSession.hostId === memberId) {
        if (remainingSessionIds.length > 0) {
          const nextHostId = remainingSessionIds[0];
          const nextHost = participants.find((participant) => participant?.uid === nextHostId);
          updates.hostId = nextHostId;
          updates.hostName = nextHost?.name || "Group member";
        } else {
          updates.status = "finished";
          updates.finishedAt = FieldValue.serverTimestamp();
          groupUpdates.activeBrainstormSessionId = FieldValue.delete();
          recordSessionFinished(
            transaction,
            db,
            FieldValue,
            groupId,
            activeSessionId,
            { ...group, memberIds: remainingGroupIds },
            activeSession,
          );
        }
      }

      transaction.update(activeSessionRef, updates);
    }

    transaction.create(db.collection("notifications").doc(), {
      message: `You were removed from “${group.name || "this friend group"}” by the group owner. Your previous chat messages remain, and you can request to rejoin using the group code.`,
      createdBy: "Quiz Arena",
      targetUserId: memberId,
      createdAt: FieldValue.serverTimestamp(),
    });
    transaction.update(groupRef, groupUpdates);
    outcome = { removed: true, alreadyRemoved: false };
  });

  return outcome;
}

async function leaveSession({ db, FieldValue, uid, groupId, sessionId }) {
  const sessionRef = db.collection("friendGroups").doc(groupId)
    .collection("brainstormSessions").doc(sessionId);
  await db.runTransaction(async (transaction) => {
    const sessionSnapshot = await transaction.get(sessionRef);
    if (!sessionSnapshot.exists) fail(404, "This brainstorm session could not be found.");
    const session = sessionSnapshot.data();
    if (session.status !== "active") fail(409, "This brainstorm session has ended.");
    if (session.hostId === uid) fail(409, "The host must end the session instead of leaving it.");
    if (!Array.isArray(session.memberIds) || !session.memberIds.includes(uid)) {
      fail(409, "You have not joined this brainstorm.");
    }

    const answerRef = sessionRef.collection("answers")
      .doc(answerDocumentId(session.currentQuestionIndex, uid));
    const answerSnapshot = await transaction.get(answerRef);
    const participant = (session.participants || []).find((item) => item.uid === uid);
    transaction.update(sessionRef, {
      memberIds: FieldValue.arrayRemove(uid),
      participants: participant
        ? FieldValue.arrayRemove(participant)
        : session.participants,
      answeredBy: FieldValue.arrayRemove(uid),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (answerSnapshot.exists) transaction.delete(answerRef);
  });
  return { left: true };
}

exports.handler = async (event) => {
  const methodResponse = methodNotAllowed(event);
  if (methodResponse) return methodResponse;

  const authentication = await authenticate(event);
  if (authentication.error) return authentication.error;
  try {
    const { db, FieldValue, Timestamp } = authentication.admin;
    const { uid, name } = authentication.user;
    const body = readBody(event);
    const groupId = validateId(body.groupId, "friend group");
    await getGroup(db, groupId, uid);

    if (body.action === "list") {
      return json(200, { data: { quizzes: await getOwnedQuizzes(db, uid) } });
    }

    const sessionId = ["create", "remove-member"].includes(body.action)
      ? null
      : validateId(body.sessionId, "brainstorm session");
    let result;
    switch (body.action) {
      case "remove-member":
        result = await removeGroupMember({
          db,
          FieldValue,
          uid,
          groupId,
          memberId: validateId(body.memberId, "group member"),
        });
        break;
      case "create":
        if (![10, 30].includes(body.durationSeconds)) {
          fail(400, "Choose a 10- or 30-second answer timer.");
        }
        result = await createSession({
          db,
          FieldValue,
          Timestamp,
          uid,
          tokenName: name,
          groupId,
          quizId: validateId(body.quizId, "quiz"),
          durationSeconds: body.durationSeconds,
        });
        break;
      case "join":
        result = await joinSession({ db, FieldValue, uid, tokenName: name, groupId, sessionId });
        break;
      case "answer":
        result = await submitAnswer({
          db, FieldValue, uid, groupId, sessionId, optionIndex: body.optionIndex,
        });
        break;
      case "reveal":
        result = await revealAnswer({ db, FieldValue, uid, groupId, sessionId });
        break;
      case "timeout-reveal":
        result = await revealAnswer({
          db, FieldValue, uid, groupId, sessionId, timeoutReveal: true,
        });
        break;
      case "next":
        result = await advanceSession({ db, FieldValue, Timestamp, uid, groupId, sessionId });
        break;
      case "end":
        result = await endSession({ db, FieldValue, uid, groupId, sessionId });
        break;
      case "leave":
        result = await leaveSession({ db, FieldValue, uid, groupId, sessionId });
        break;
      default:
        fail(400, "Unknown brainstorm action.");
    }
    return json(200, { data: result });
  } catch (error) {
    if (error.statusCode) return json(error.statusCode, { message: error.message });
    console.error("Friend group brainstorm request failed:", error);
    return json(500, { message: "The brainstorm service is temporarily unavailable. Please try again." });
  }
};
