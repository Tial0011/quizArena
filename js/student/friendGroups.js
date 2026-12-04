import { registerBackHandler } from "./navigation.js";
import { renderStudentDashboard } from "./dashboard.js";
import {
  createFriendGroup,
  requestToJoinGroup,
  getMyGroups,
  getPendingRequests,
  acceptJoinRequest,
  rejectJoinRequest,
  listenToMyJoinRequests,
  removeMyJoinRequest,
  getGroupLeaderboard,
  getGlobalChallengeLeaderboard,
  findGlobalRank,
} from "./friendGroupService.js";
import { callNetlifyFunction } from "../firebase/netlifyFunctions.js";
import {
  GROUP_MESSAGE_MAX_LENGTH,
  listenToGroupMessages,
  sendGroupMessage,
} from "./friendGroupChatService.js";
import {
  callGroupBrainstorm,
  listenToGroupBrainstorms,
} from "./friendGroupBrainstormService.js";

let currentUserData = {};
let challengeRankedCache = []; // requested group members and their exact Global Challenge ranks
const groupChatSubscriptions = new Map();
const groupBrainstormSubscriptions = new Map();
const groupBrainstormLoading = new Map();
const groupBrainstormTimers = new Map();
const groupBrainstormTimeoutRequests = new Map();
let groupChatCleanupObserver = null;
let joinRequestUnsubscribe = null;

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char]);
}

export async function renderFriendGroups(userData = {}) {
  history.pushState(
    {
      page: "friendGroups",
    },
    "",
    "",
  );
  await renderFriendGroupsPage(userData);
}

async function renderFriendGroupsPage(userData) {
  stopAllGroupChatListeners();
  stopJoinRequestNotifications();
  currentUserData = userData;
  const hasPurchasedQuizzes = (userData.purchasedQuizzes || []).length > 0;
  const showPreviousWeekWinners = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Lagos",
    weekday: "short",
  }).format(new Date()) === "Mon";

  registerBackHandler(() => {
    stopAllGroupChatListeners();
    stopJoinRequestNotifications();
    renderStudentDashboard(currentUserData);
  });

  const app = document.getElementById("app");

  app.innerHTML = `
    <div class="dashboard friend-groups-page">

      <header class="friend-groups-hero">
        <div class="friend-groups-hero-copy">
          <span class="friend-groups-eyebrow">Study together · Compete together</span>
          <h1>Friend Groups</h1>
          <p>Build your squad, share quizzes, and climb the weekly challenge together.</p>
        </div>
        <div class="friend-groups-hero-mark" aria-hidden="true">
          <span>3–5</span>
          <small>people<br />per squad</small>
        </div>
      </header>

      <div class="friend-group-info-card">
        <div class="friend-group-info-copy">
          <span class="info-title">Your path to the prize</span>
          <p>Have <strong>3 or more members</strong>, then complete a purchased quiz this week. The top three students share ₦3,000 in prizes. Rankings refresh every six hours.</p>
        </div>
        <div class="friend-group-onboarding-actions">
          <span class="friend-group-quiz-prompt">
            ${hasPurchasedQuizzes
              ? "Your next step: bring your squad together and take a quiz."
              : "Build your squad first, then choose a quiz to enter this week's challenge."}
          </span>
          <button type="button" id="friendGroupInviteCta" class="btn-primary friend-group-quiz-cta">
            ${hasPurchasedQuizzes ? "Build your squad" : "Create or join a group"}
          </button>
          ${!hasPurchasedQuizzes ? `<button type="button" id="friendGroupQuizCta" class="btn-secondary friend-group-quiz-cta" disabled aria-disabled="true">Browse quizzes</button>` : ""}
        </div>
      </div>

      <div class="global-challenge-section">
        <div class="challenge-section-heading">
          <div>
            <span class="friend-groups-section-kicker">This week's competition</span>
            <h2>Global Challenge</h2>
            <p class="challenge-subtitle" id="challengeSubtitle">Groups of 3+ only.</p>
          </div>
          <span class="challenge-badge">₦1,500 · ₦1,000 · ₦500</span>
        </div>
        <p class="challenge-refresh-note"><span aria-hidden="true">↻</span> Rankings refresh every 6 hours.</p>

        <div id="challengeBanner"></div>

        <div id="challengeLeaderboardList" aria-live="polite" aria-busy="true">
          <div class="challenge-loading" role="status">
            <span class="challenge-spinner" aria-hidden="true"></span>
            <span>Loading this week’s leaderboard…</span>
          </div>
        </div>

      </div>

      ${showPreviousWeekWinners ? `
        <section class="previous-winners-card" aria-labelledby="previousWinnersTitle">
          <div class="previous-winners-heading">
            <div>
              <span class="friend-groups-section-kicker">Last week's results</span>
              <h2 id="previousWinnersTitle">Challenge winners</h2>
            </div>
            <span class="previous-winners-prize-total">₦3,000 in prizes</span>
          </div>
          <div id="previousWeekWinners" aria-live="polite" aria-busy="true">
            <div class="challenge-loading" role="status">
              <span class="challenge-spinner" aria-hidden="true"></span>
              <span>Loading last week's winners…</span>
            </div>
          </div>
        </section>
      ` : ""}

      <section class="friend-group-action-section" id="friendGroupActions">
        <div class="friend-groups-section-heading">
          <div>
            <span class="friend-groups-section-kicker">Get your team together</span>
            <h2>Create a group or join one</h2>
          </div>
          <p>Groups can have up to 5 people. You can own 1 group and join up to 3.</p>
        </div>

        <div class="friend-group-forms">
          <div class="friend-group-form-card" id="createGroupCard">
            <span class="friend-group-form-icon" aria-hidden="true">✦</span>
            <div class="friend-group-form-copy">
              <h3>Start a new squad</h3>
              <p>Choose a name. You can invite friends as soon as it’s created.</p>
            </div>
            <label class="friend-group-input-label" for="createGroupName">Group name</label>
            <input id="createGroupName" type="text" placeholder="e.g. Team Alpha" maxlength="40" />
            <button id="createGroupBtn" class="btn-primary">Create group <span aria-hidden="true">→</span></button>
          </div>

          <div class="friend-group-form-card friend-group-join-card">
            <span class="friend-group-form-icon" aria-hidden="true">↗</span>
            <div class="friend-group-form-copy">
              <h3>Join a friend's squad</h3>
              <p>Enter the 6-character invite code they shared with you.</p>
            </div>
            <label class="friend-group-input-label" for="joinGroupCode">Invite code</label>
            <input id="joinGroupCode" type="text" placeholder="e.g. A7K2PQ" maxlength="6" autocomplete="off" />
            <button id="joinGroupBtn" class="btn-secondary">Request to join <span aria-hidden="true">→</span></button>
            <p id="joinGroupStatus" class="friend-group-join-status" role="status" aria-live="polite"></p>
          </div>
        </div>
      </section>

      <section id="joinRequestNotifications" class="friend-group-join-notifications" hidden aria-labelledby="joinRequestNotificationsTitle">
        <div class="friend-groups-section-heading">
          <div>
            <span class="friend-groups-section-kicker">Request updates</span>
            <h2 id="joinRequestNotificationsTitle">Joining a squad</h2>
          </div>
        </div>
        <div id="joinRequestNotificationsList" class="friend-group-join-notifications-list" aria-live="polite"></div>
      </section>

      <section class="friend-group-your-squads">
        <div class="friend-groups-section-heading friend-groups-squads-heading">
          <div>
            <span class="friend-groups-section-kicker">Your teams</span>
            <h2>Your squads <span id="myGroupsCount" class="friend-groups-count"></span></h2>
          </div>
          <p>Share your invite code so friends can find you.</p>
        </div>
        <div id="myGroupsList" class="my-groups-list">
          <p>Loading your groups...</p>
        </div>
        <p id="groupMemberActionStatus" class="friend-group-member-action-status" role="status" aria-live="polite"></p>
      </section>

    </div>
  `;

  document
    .getElementById("createGroupBtn")
    .addEventListener("click", handleCreateGroup);
  document
    .getElementById("joinGroupBtn")
    .addEventListener("click", handleJoinGroup);
  document.getElementById("friendGroupInviteCta").addEventListener("click", () => {
    document.getElementById("friendGroupActions")?.scrollIntoView({ behavior: "smooth", block: "start" });
    window.setTimeout(() => {
      const createInput = document.getElementById("createGroupName");
      const joinInput = document.getElementById("joinGroupCode");
      (createInput && !createInput.closest("[hidden]") ? createInput : joinInput)?.focus();
    }, 350);
  });
  document.getElementById("friendGroupQuizCta")?.addEventListener("click", async () => {
    if (hasPurchasedQuizzes) {
      const { renderMyQuizzes } = await import("./myQuizzes.js");
      renderMyQuizzes(currentUserData);
      return;
    }
    const { renderMarketplace } = await import("./marketplace.js");
    renderMarketplace(currentUserData);
  });
  attachGroupMemberEvents();
  startJoinRequestNotifications();

  // Load groups first so only top 15 and group member profiles are fetched
  // for the Global Challenge display.
  let groups;
  try {
    groups = await loadMyGroups();
  } catch (error) {
    console.error("Could not load friend groups:", error);
    const container = document.getElementById("myGroupsList");
    if (container) container.innerHTML = `<div class="empty-state">Could not load your groups. Please try again.</div>`;
    const challenge = document.getElementById("challengeLeaderboardList");
    if (challenge) {
      challenge.setAttribute("aria-busy", "false");
      challenge.innerHTML = `<div class="empty-state">Could not load the leaderboard. Please try again.</div>`;
    }
    return;
  }

  try {
    await loadChallengeLeaderboard(groups);
  } catch (error) {
    console.error("Could not load Global Challenge leaderboard:", error);
    const container = document.getElementById("challengeLeaderboardList");
    if (container) {
      container.setAttribute("aria-busy", "false");
      container.innerHTML = `<div class="empty-state">Leaderboard unavailable right now. Please try again.</div>`;
    }
  }
  const groupDetailsPromise = Promise.all(groups.map((group) => loadGroupDetails(group)));
  if (showPreviousWeekWinners) {
    await Promise.all([loadPreviousWeekWinners(), groupDetailsPromise]);
  } else {
    await groupDetailsPromise;
  }
}

async function loadPreviousWeekWinners() {
  const container = document.getElementById("previousWeekWinners");
  if (!container) return;

  try {
    const response = await callNetlifyFunction("previous-week-winners");
    if (!container.isConnected) return;
    container.setAttribute("aria-busy", "false");
    const week = response.data;
    if (!week?.winners?.length) {
      container.innerHTML = `<p class="previous-winners-empty">Last week's results are not available yet. Please check back shortly.</p>`;
      return;
    }

    const dateRange = week.weekStart && week.weekEnd
      ? `${new Date(week.weekStart).toLocaleDateString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short" })} – ${new Date(week.weekEnd).toLocaleDateString("en-NG", { timeZone: "Africa/Lagos", day: "numeric", month: "short" })}`
      : week.weekKey;
    const medals = ["🥇", "🥈", "🥉"];
    container.innerHTML = `
      <p class="previous-winners-date">${escapeHtml(dateRange || "")}</p>
      <div class="previous-winners-list">
        ${week.winners.map((winner, index) => {
          const place = Number(winner.place || index + 1);
          const suffix = place === 1 ? "st" : place === 2 ? "nd" : place === 3 ? "rd" : "th";
          return `
            <div class="previous-winner-row">
              <span class="previous-winner-medal" aria-hidden="true">${medals[index] || "🏅"}</span>
              <span class="previous-winner-name">${escapeHtml(winner.name || "Student")}<small>${place}${suffix} place</small></span>
              <strong class="previous-winner-prize">₦${Number(winner.prizeNaira || 0).toLocaleString("en-NG")}</strong>
            </div>`;
        }).join("")}
      </div>`;
  } catch (error) {
    console.error("Could not load previous week's winners:", error);
    if (!container.isConnected) return;
    container.setAttribute("aria-busy", "false");
    container.innerHTML = `<p class="previous-winners-empty">Last week's winners could not be loaded. Please try again later.</p>`;
  }
}

/**
 * Loads the Global Challenge (this week, any quiz, group-gated).
 * Populates the merged leader/your-rank banner and the top-list.
 */
async function loadChallengeLeaderboard(groups = []) {
  const rankUserIds = new Set([currentUserData.id]);
  groups.forEach((group) =>
    (group.memberIds || []).forEach((uid) => rankUserIds.add(uid)),
  );
  const { top, rankedMembers, weekLabel, updatedAt } = await getGlobalChallengeLeaderboard(
    15,
    [...rankUserIds],
  );

  challengeRankedCache = rankedMembers;

  const myEntry = rankedMembers.find((member) => member.uid === currentUserData.id);
  const myRank = findGlobalRank(rankedMembers, currentUserData.id);

  const subtitle = document.getElementById("challengeSubtitle");
  if (subtitle) {
    subtitle.textContent = `Showing top 15 · group member ranks appear in each group · top three win prizes · resets Monday. This week: ${weekLabel}.`;
  }

  if (subtitle) {
    const refreshed = updatedAt
      ? new Date(updatedAt).toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit" })
      : null;
    subtitle.textContent = `Top 15 · weekly prizes for the top three · resets Monday · ${weekLabel}${refreshed ? ` · updated ${refreshed}` : " · refreshes every 6 hours"}`;
  }

  renderChallengeBanner(top[0] || null, myEntry, myRank);

  const container = document.getElementById("challengeLeaderboardList");
  if (!container) return;

  container.setAttribute("aria-busy", "false");
  container.innerHTML = renderLeaderboardList(top);
}

/**
 * Single compact card replacing what used to be two separate
 * cards (a "leader" banner and a "your rank" card) — leader on
 * the left, your own standing on the right, prize tag on the end.
 */
function renderChallengeBanner(topEntry, myEntry, myRank) {
  const el = document.getElementById("challengeBanner");
  if (!el) return;

  const leaderHtml = topEntry
    ? `
      <div class="challenge-banner-half">
        <span class="challenge-banner-label">🥇 Leading</span>
        <strong>${escapeHtml(topEntry.name || "Student")}</strong>
        <span class="challenge-banner-meta">${topEntry.score} points · ${topEntry.attemptCount} purchased attempt${topEntry.attemptCount === 1 ? "" : "s"} · ${topEntry.varietyCount} quiz${topEntry.varietyCount === 1 ? "" : "zes"}</span>
      </div>
    `
    : `
      <div class="challenge-banner-half">
        <span class="challenge-banner-label">🥇 Leading</span>
        <strong>No one yet</strong>
        <span class="challenge-banner-meta">Be the first this week</span>
      </div>
    `;

  const meHtml = myEntry
    ? `
      <div class="challenge-banner-half">
        <span class="challenge-banner-label">📍 You</span>
        <strong>#${myRank} · ${myEntry.score} points</strong>
        <span class="challenge-banner-meta">${myEntry.attemptCount} purchased attempt${myEntry.attemptCount === 1 ? "" : "s"} · ${myEntry.varietyCount} quiz${myEntry.varietyCount === 1 ? "" : "zes"}</span>
      </div>
    `
    : `
      <div class="challenge-banner-half">
        <span class="challenge-banner-label">📍 You</span>
        <strong>Not ranked</strong>
        <span class="challenge-banner-meta">Join a group of 3+ and attempt a quiz</span>
      </div>
    `;

  el.innerHTML = `
    <div class="challenge-banner">
      ${leaderHtml}
      <div class="challenge-banner-divider"></div>
      ${meHtml}
        <div class="challenge-banner-prize" aria-label="Weekly prizes">
          <span class="challenge-prize-row"><span aria-hidden="true">🥇</span><span class="challenge-prize-place">1st place</span><strong>₦1,500</strong></span>
          <span class="challenge-prize-row"><span aria-hidden="true">🥈</span><span class="challenge-prize-place">2nd place</span><strong>₦1,000</strong></span>
          <span class="challenge-prize-row"><span aria-hidden="true">🥉</span><span class="challenge-prize-place">3rd place</span><strong>₦500</strong></span>
        </div>
    </div>
  `;
}

function renderLeaderboardList(topMembers) {
  if (topMembers.length === 0) {
    return `<div class="empty-state">No qualifying attempts yet this week — be the first!</div>`;
  }

  const medals = ["🥇", "🥈", "🥉"];
  const prizes = ["₦1,500", "₦1,000", "₦500"];

  return `
    <div class="leaderboard-list">
      ${topMembers
        .map((member, index) => {
          const isMe = member.uid === currentUserData.id;

          return `
           <div class="leaderboard-row
    ${isMe ? "leaderboard-row-me" : ""}
    ${index === 0 ? "first-place" : ""}
    ${index === 1 ? "second-place" : ""}
    ${index === 2 ? "third-place" : ""}">
              <span class="leaderboard-rank" aria-label="Rank ${index + 1}">${medals[index] || `#${index + 1}`}</span>
              <span class="leaderboard-name">
                ${escapeHtml(member.name || "Student")}${isMe ? " (You)" : ""}
                ${member.varietyCount > 1 ? `<span class="challenge-rank-badge">${member.varietyCount} quizzes</span>` : ""}
              </span>
              <span class="leaderboard-score">${member.score} pts</span>
              ${index < prizes.length
                ? `<span class="leaderboard-prize">${prizes[index]}</span>`
                : `<span class="leaderboard-prize leaderboard-prize-empty" aria-hidden="true"></span>`}
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}

async function handleCreateGroup() {
  const input = document.getElementById("createGroupName");
  const name = input.value.trim();

  if (!name) {
    alert("Enter a group name.");
    return;
  }

  const btn = document.getElementById("createGroupBtn");
  btn.disabled = true;
  btn.textContent = "Creating...";

  let result;
  try {
    result = await createFriendGroup(
      currentUserData.id,
      currentUserData.name,
      name,
    );
  } catch (error) {
    console.error("Could not create friend group:", error);
    alert("Could not create the group. Please try again.");
    return;
  } finally {
    btn.disabled = false;
    btn.textContent = "Create Group";
  }

  if (!result.success) {
    alert(result.message);
    return;
  }

  input.value = "";
  const shareText = `Join my Quiz Arena friend group "${name}" with code ${result.code}. at https://quizarena.name.ng`;
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(shareText)}`;
  const invite = confirm(`Group created! Invite up to 3 friends with this code: ${result.code}\n\nPress OK to share the invite on WhatsApp, or Cancel to copy the code.`);
  if (invite) {
    window.open(whatsappUrl, "_blank", "noopener,noreferrer");
  } else if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(result.code);
      alert("Group code copied. Share it with up to 3 friends.");
    } catch {
      alert(`Share this group code with up to 3 friends: ${result.code}`);
    }
  } else {
    alert(`Share this group code with up to 3 friends: ${result.code}`);
  }
  await loadMyGroups();
}

async function handleJoinGroup() {
  const input = document.getElementById("joinGroupCode");
  const status = document.getElementById("joinGroupStatus");
  const code = input.value.trim();

  if (status) status.textContent = "";
  if (!code) {
    alert("Enter a group code.");
    return;
  }

  const btn = document.getElementById("joinGroupBtn");
  btn.disabled = true;
  btn.textContent = "Joining...";

  let result;
  try {
    result = await requestToJoinGroup(
      code,
      currentUserData.id,
      currentUserData.email,
      currentUserData.name,
    );
  } catch (error) {
    console.error("Could not request group membership:", error);
    alert("Could not send the join request. Please try again.");
    return;
  } finally {
    btn.disabled = false;
    btn.textContent = "Join Group";
  }

  if (!result.success) {
    alert(result.message);
    return;
  }

  input.value = "";
  if (status) {
    status.textContent = `Request to join "${result.groupName}" sent. Waiting for approval; updates will appear below.`;
  }
}

function startJoinRequestNotifications() {
  const section = document.getElementById("joinRequestNotifications");
  const container = document.getElementById("joinRequestNotificationsList");
  if (!section || !container) return;
  const previousStatuses = new Map();
  container.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-join-request-action]");
    if (!button || !container.contains(button)) return;
    const action = button.dataset.joinRequestAction;
    button.disabled = true;
    try {
      await removeMyJoinRequest(button.dataset.requestId);
      const status = document.getElementById("joinGroupStatus");
      if (status) {
        status.textContent = action === "cancel"
          ? "Your join request was cancelled."
          : "Join request notification dismissed.";
      }
    } catch (error) {
      console.error("Could not update a join request notification:", error);
      button.disabled = false;
      const card = button.closest(".friend-group-join-notice");
      const message = card?.querySelector("[data-request-notice-status]");
      if (message) message.textContent = "Could not update this notice. Please try again.";
    }
  });

  joinRequestUnsubscribe = listenToMyJoinRequests(
    currentUserData.id,
    (requests) => {
      if (!container.isConnected) return;
      const visibleRequests = requests.filter((request) => (
        ["pending", "accepted", "rejected"].includes(request.status)
      ));
      const newlyAccepted = visibleRequests.some((request) => (
        request.status === "accepted" && previousStatuses.get(request.id) !== "accepted"
      ));
      previousStatuses.clear();
      visibleRequests.forEach((request) => previousStatuses.set(request.id, request.status));
      section.hidden = visibleRequests.length === 0;
      container.innerHTML = visibleRequests.map((request) => {
        const status = request.status;
        const message = status === "pending"
          ? `Your request to join <strong>${escapeHtml(request.groupName)}</strong> has been sent and is waiting for approval.`
          : status === "accepted"
            ? `Your request to join <strong>${escapeHtml(request.groupName)}</strong> was approved.`
            : `Your request to join <strong>${escapeHtml(request.groupName)}</strong> was not approved.`;
        const action = status === "pending" ? "cancel" : "dismiss";
        const actionLabel = status === "pending" ? "Cancel request" : "Dismiss";
        const statusLabel = status === "pending"
          ? "Waiting for approval"
          : status === "accepted"
            ? "Approved"
            : "Declined";
        return `
          <article class="friend-group-join-notice is-${status}">
            <div class="friend-group-join-notice-copy">
              <span class="friend-group-join-notice-status">${statusLabel}</span>
              <p>${message}</p>
              <p class="friend-group-join-notice-action-status" data-request-notice-status role="status"></p>
            </div>
            <button type="button" class="btn-secondary" data-join-request-action="${action}" data-request-id="${escapeHtml(request.id)}">
              ${actionLabel}
            </button>
          </article>
        `;
      }).join("");
      if (newlyAccepted) {
        loadMyGroups(true).catch((error) => {
          console.error("Could not refresh friend groups after approval:", error);
        });
      }
    },
    (error) => {
      console.error("Could not load join request notifications:", error);
      if (!container.isConnected) return;
      section.hidden = false;
      container.innerHTML = `<p class="friend-group-join-notice-error" role="status">Join request updates could not be loaded. Please try again later.</p>`;
    },
  );
}

function stopJoinRequestNotifications() {
  if (!joinRequestUnsubscribe) return;
  joinRequestUnsubscribe();
  joinRequestUnsubscribe = null;
}

async function loadMyGroups(forceRefresh = false) {
  const groups = await getMyGroups(currentUserData.id, forceRefresh);

  // Guard against the student having navigated away while this
  // was loading — same class of bug fixed elsewhere in this app.
  const container = document.getElementById("myGroupsList");
  if (!container) return groups;
  stopAllGroupChatListeners();

  // Each student can own only one group, so once they've created one
  // the "Create a Group" form has nothing left to do — remove it and
  // let the Join form use the full row.
  const ownsGroup = groups.some((g) => g.ownerId === currentUserData.id);
  const ownedGroup = groups.find((g) => g.ownerId === currentUserData.id);
  const createCard = document.getElementById("createGroupCard");
  if (createCard) createCard.hidden = ownsGroup;
  const marketplaceCta = document.getElementById("friendGroupQuizCta");
  if (marketplaceCta) {
    const largestGroup = groups.reduce(
      (largest, group) => Math.max(largest, (group.memberIds || []).length),
      0,
    );
    const ready = largestGroup >= 3;
    marketplaceCta.disabled = !ready;
    marketplaceCta.setAttribute("aria-disabled", String(!ready));
    marketplaceCta.textContent = ready
      ? "Browse quizzes"
      : groups.length
        ? `Add ${3 - largestGroup} more ${3 - largestGroup === 1 ? "person" : "people"} first`
        : "Create or join a group first";
  }
  document
    .querySelector(".friend-group-forms")
    ?.classList.toggle("single-form", ownsGroup);

  if (groups.length === 0) {
    const count = document.getElementById("myGroupsCount");
    if (count) count.textContent = "0";
    container.innerHTML = `
      <div class="friend-groups-empty">
        <span class="friend-groups-empty-icon" aria-hidden="true">✦</span>
        <div>
          <h3>Your squad starts here</h3>
          <p>Create a group and invite friends, or join a squad with an invite code.</p>
        </div>
        <button type="button" class="btn-secondary" id="emptyGroupsAction">Find your squad <span aria-hidden="true">↑</span></button>
      </div>
    `;
    document.getElementById("emptyGroupsAction")?.addEventListener("click", () => {
      document.getElementById("friendGroupActions")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return groups;
  }

  const count = document.getElementById("myGroupsCount");
  if (count) count.textContent = String(groups.length);

  container.innerHTML = groups
    .map((group) => renderGroupCardSkeleton(group))
    .join("");

  attachShareButtons(groups);
  attachGroupChatEvents(groups);
  attachGroupBrainstormEvents(groups);

  return groups;
}

async function refreshGroupCards() {
  const groups = await loadMyGroups(true);
  try {
    await loadChallengeLeaderboard(groups);
  } catch (error) {
    console.error("Could not refresh the Global Challenge leaderboard:", error);
    const challenge = document.getElementById("challengeLeaderboardList");
    if (challenge) {
      challenge.setAttribute("aria-busy", "false");
      challenge.innerHTML = `<div class="empty-state">Leaderboard unavailable right now. Please try again.</div>`;
    }
  }
  await Promise.all(groups.map((group) => loadGroupDetails(group)));
  return groups;
}

function renderGroupCardSkeleton(group) {
  const isOwner = group.ownerId === currentUserData.id;
  const memberCount = (group.memberIds || []).length;
  const qualified = memberCount >= 3;

  return `
    <article class="friend-group-card ${qualified ? "is-qualified" : ""}" data-group-id="${escapeHtml(group.id)}">
      <header class="friend-group-card-header">
        <div class="friend-group-card-identity">
          <span class="friend-group-avatar" aria-hidden="true">${escapeHtml((group.name || "G").trim().charAt(0).toUpperCase() || "G")}</span>
          <div class="friend-group-title">
            <div class="group-title-row">
              <h3>${escapeHtml(group.name || "Study squad")}</h3>
              <span class="group-status ${qualified ? "qualified" : "not-qualified"}">
                <span aria-hidden="true">${qualified ? "✓" : "＋"}</span>
                ${qualified ? "Challenge ready" : `${Math.max(0, 3 - memberCount)} more to qualify`}
              </span>
            </div>
            <p class="group-meta">${memberCount} of 5 members <span aria-hidden="true">·</span> ${isOwner ? "You’re the owner" : "Squad member"}</p>
          </div>
        </div>
        <div class="friend-group-invite">
          <span>INVITE CODE</span>
          <strong>${escapeHtml(group.code)}</strong>
          <button type="button" class="btn-copy-code" data-code="${escapeHtml(group.code)}">Copy code</button>
        </div>
      </header>

      <details class="friend-group-members">
        <summary>
          <span class="friend-group-members-icon" aria-hidden="true">♙</span>
          <span class="friend-group-members-copy">
            <strong>${isOwner ? "Manage members" : "Squad members"}</strong>
            <small>${memberCount} of 5 · ${isOwner ? "Review who’s in your squad" : "See who’s in your squad"}</small>
          </span>
          <span class="friend-group-members-chevron" aria-hidden="true">⌄</span>
        </summary>
        <div class="friend-group-members-content">
          ${isOwner ? `<p class="friend-group-members-guidance">Only remove someone if they should no longer have access to this squad.</p>` : ""}
          <ul class="friend-group-members-list" data-group-members-list="${escapeHtml(group.id)}" aria-label="Members of ${escapeHtml(group.name || "your squad")}" aria-live="polite">
            <li class="friend-group-members-loading">Loading members…</li>
          </ul>
        </div>
      </details>

      ${isOwner ? `
        <dialog class="friend-group-remove-dialog" data-remove-member-dialog data-group-id="${escapeHtml(group.id)}" aria-labelledby="remove-member-title-${escapeHtml(group.id)}">
          <div class="friend-group-remove-dialog-content">
            <span class="friend-group-remove-dialog-icon" aria-hidden="true">↗</span>
            <p class="friend-group-remove-eyebrow">Squad membership</p>
            <h3 id="remove-member-title-${escapeHtml(group.id)}">Remove this member?</h3>
            <p><strong data-remove-member-name></strong> will lose access to this group’s chat and active brainstorms. Their earlier chat messages will remain in the conversation.</p>
            <p class="friend-group-remove-dialog-note">They’ll receive a private notice and can request to rejoin later using the group code. If they’re hosting a brainstorm, another participant will take over; if nobody else has joined, that session will end.</p>
            <p class="friend-group-remove-dialog-status" data-remove-member-status role="status" aria-live="polite"></p>
            <div class="friend-group-remove-dialog-actions">
              <button type="button" class="btn-secondary" data-cancel-member-removal autofocus>Keep member</button>
              <button type="button" class="friend-group-remove-confirm" data-confirm-member-removal>Remove member</button>
            </div>
          </div>
        </dialog>
      ` : ""}

      <div class="friend-group-card-footer">
        <p>${qualified
          ? "Your squad can qualify for this week’s Global Challenge."
          : `Invite ${Math.max(0, 3 - memberCount)} more ${3 - memberCount === 1 ? "person" : "people"} to unlock the challenge.`}</p>
        <button type="button" class="btn-share-code" data-code="${escapeHtml(group.code)}" data-name="${escapeHtml(group.name)}">
          <span aria-hidden="true">↗</span> Share invite
        </button>
      </div>

      <section class="friend-group-chat" data-chat-group="${escapeHtml(group.id)}">
        <button
          type="button"
          class="friend-group-chat-toggle"
          data-chat-toggle
          aria-expanded="false"
          aria-controls="group-chat-panel-${escapeHtml(group.id)}"
        >
          <span class="friend-group-chat-toggle-icon" aria-hidden="true">✉</span>
          <span class="friend-group-chat-toggle-copy">
            <strong>Group chat</strong>
            <small>Message your squad in real time</small>
          </span>
          <span class="friend-group-chat-live"><i aria-hidden="true"></i> Realtime</span>
          <span class="friend-group-chat-chevron" aria-hidden="true">⌄</span>
        </button>
        <div
          id="group-chat-panel-${escapeHtml(group.id)}"
          class="friend-group-chat-panel"
          data-chat-panel
          hidden
        >
          <div
            class="friend-group-chat-messages"
            data-chat-messages
            role="log"
            aria-live="off"
            aria-relevant="additions"
            aria-label="${escapeHtml(group.name || "Study squad")} chat messages"
            tabindex="0"
          >
          </div>
          <p class="friend-group-chat-state" data-chat-state role="status">Open chat to connect.</p>
          <p class="friend-group-chat-live-status" data-chat-live-status role="status" aria-live="polite"></p>
          <button type="button" class="friend-group-chat-new-messages" data-chat-new-messages hidden>
            New messages ↓
          </button>
          <form class="friend-group-chat-form" data-chat-form>
            <textarea
              id="group-chat-input-${escapeHtml(group.id)}"
              name="message"
              aria-label="Write a message to ${escapeHtml(group.name || "your group")}"
              rows="2"
              maxlength="${GROUP_MESSAGE_MAX_LENGTH}"
              placeholder="Message your group…"
              required
            ></textarea>
            <div class="friend-group-chat-compose-footer">
              <span class="friend-group-chat-compose-hint">Members only see messages sent after they join.</span>
              <span class="friend-group-chat-compose-actions">
                <small data-chat-counter>0/${GROUP_MESSAGE_MAX_LENGTH}</small>
                <button type="submit" class="btn-primary">Send</button>
              </span>
            </div>
            <p class="friend-group-chat-status" data-chat-send-status role="status" aria-live="polite"></p>
          </form>
        </div>
      </section>

      <section class="friend-group-brainstorm" data-brainstorm-group="${escapeHtml(group.id)}">
        <button
          type="button"
          class="friend-group-brainstorm-toggle"
          data-brainstorm-toggle
          aria-expanded="false"
          aria-controls="group-brainstorm-panel-${escapeHtml(group.id)}"
        >
          <span class="friend-group-brainstorm-icon" aria-hidden="true">✦</span>
          <span class="friend-group-brainstorm-copy">
            <strong>Brainstorm a quiz together</strong>
            <small>Discuss questions with your squad in real time</small>
          </span>
          <span class="friend-group-brainstorm-live">Live</span>
          <span class="friend-group-chat-chevron" aria-hidden="true">⌄</span>
        </button>
        <div
          id="group-brainstorm-panel-${escapeHtml(group.id)}"
          class="friend-group-brainstorm-panel"
          data-brainstorm-panel
          hidden
        >
          <form class="friend-group-brainstorm-create" data-brainstorm-form>
            <label for="brainstorm-quiz-${escapeHtml(group.id)}">Choose a quiz</label>
            <div class="friend-group-brainstorm-create-row">
              <select id="brainstorm-quiz-${escapeHtml(group.id)}" data-brainstorm-quiz required disabled>
                <option value="">Loading your available quizzes…</option>
              </select>
              <button type="submit" class="btn-primary" data-brainstorm-create disabled>Start session</button>
            </div>
            <label class="friend-group-brainstorm-timer-label" for="brainstorm-duration-${escapeHtml(group.id)}">Time to answer each question</label>
            <select id="brainstorm-duration-${escapeHtml(group.id)}" class="friend-group-brainstorm-duration" data-brainstorm-duration disabled>
              <option value="30" selected>30 seconds</option>
              <option value="10">10 seconds</option>
            </select>
            <p>Everyone joining must own the selected paid quiz. Free GES 111 is available to every group member.</p>
            <p class="friend-group-brainstorm-status" data-brainstorm-status role="status" aria-live="polite"></p>
          </form>
          <div class="friend-group-brainstorm-sessions" data-brainstorm-sessions aria-live="polite">
            <p>Open this panel to see live brainstorm sessions.</p>
          </div>
        </div>
      </section>

      ${isOwner ? `<div id="pendingRequests-${escapeHtml(group.id)}" class="pending-requests"></div>` : ""}

      <details class="group-leaderboard-details">
        <summary>
          <span class="group-leaderboard-summary-icon" aria-hidden="true">🏆</span>
          <span class="group-leaderboard-summary-copy">
            <strong>See how your team is doing</strong>
            <small>Squad leaderboard · member rankings</small>
          </span>
          <span class="group-leaderboard-summary-action">
            View leaderboard <span class="group-leaderboard-summary-chevron" aria-hidden="true">⌄</span>
          </span>
        </summary>
        <div id="leaderboard-${escapeHtml(group.id)}" class="group-leaderboard">
          <p>Loading squad leaderboard…</p>
        </div>
      </details>
    </div>
  `;
}

function attachShareButtons(groups) {
  document.querySelectorAll(".btn-share-code").forEach((btn) => {
    btn.addEventListener("click", () => {
      const code = btn.dataset.code;
      const name = btn.dataset.name;

      const text = encodeURIComponent(
        `Join my "${name}" squad on Quiz Arena https://quizarena.name.ng and let's see who tops the Global Challenge 🔥 Use code: ${code}`,
      );

      window.open(`https://wa.me/?text=${text}`, "_blank", "noopener,noreferrer");
    });
  });
  document.querySelectorAll(".btn-copy-code").forEach((btn) => {
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.code);
        btn.textContent = "Copied!";
        window.setTimeout(() => { btn.textContent = "Copy code"; }, 1600);
      } catch (error) {
        console.error("Could not copy friend group invite code:", error);
        alert(`Copy this invite code: ${btn.dataset.code}`);
      }
    });
  });
}

function attachGroupChatEvents(groups) {
  groups.forEach((group) => {
    const groupChat = [...document.querySelectorAll(".friend-group-chat[data-chat-group]")]
      .find((element) => element.dataset.chatGroup === group.id);
    const toggle = groupChat?.querySelector("[data-chat-toggle]");
    const panel = groupChat?.querySelector("[data-chat-panel]");
    const form = groupChat?.querySelector("[data-chat-form]");
    const messages = groupChat?.querySelector("[data-chat-messages]");
    const textarea = form?.querySelector("textarea");
    const counter = form?.querySelector("[data-chat-counter]");
    const sendStatus = form?.querySelector("[data-chat-send-status]");

    if (!groupChat || !toggle || !panel || !form || !messages || !textarea || !counter || !sendStatus) {
      return;
    }

    toggle.addEventListener("click", () => {
      const opening = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(opening));
      toggle.querySelector(".friend-group-chat-toggle-copy small").textContent =
        opening ? "Chat with your squad" : "Message your squad in real time";
      toggle.querySelector(".friend-group-chat-chevron").textContent = opening ? "⌃" : "⌄";
      panel.hidden = !opening;

      if (opening) {
        startGroupChat(group, groupChat);
        textarea.focus();
      } else {
        stopGroupChatListener(group.id);
      }
    });

    textarea.addEventListener("input", () => {
      counter.textContent = `${textarea.value.length}/${GROUP_MESSAGE_MAX_LENGTH}`;
    });
    textarea.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const text = textarea.value.trim();
      if (!text) {
        textarea.focus();
        return;
      }

      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      sendStatus.textContent = "Sending…";
      try {
        await sendGroupMessage(group.id, text);
        textarea.value = "";
        counter.textContent = `0/${GROUP_MESSAGE_MAX_LENGTH}`;
        sendStatus.textContent = "Message sent.";
      } catch (error) {
        console.error(`Could not send message to friend group ${group.id}:`, error);
        sendStatus.textContent = "Message could not be sent. Check your connection and try again.";
      } finally {
        submit.disabled = false;
        if (groupChat.isConnected) textarea.focus();
      }
    });

    groupChat.querySelector("[data-chat-new-messages]")?.addEventListener("click", () => {
      messages.scrollTop = messages.scrollHeight;
      groupChat.querySelector("[data-chat-new-messages]").hidden = true;
    });
  });
}

function attachGroupBrainstormEvents(groups) {
  groups.forEach((group) => {
    const root = [...document.querySelectorAll("[data-brainstorm-group]")]
      .find((element) => element.dataset.brainstormGroup === group.id);
    const toggle = root?.querySelector("[data-brainstorm-toggle]");
    const panel = root?.querySelector("[data-brainstorm-panel]");
    const form = root?.querySelector("[data-brainstorm-form]");
    const quizSelect = root?.querySelector("[data-brainstorm-quiz]");
    const durationSelect = root?.querySelector("[data-brainstorm-duration]");
    const createButton = root?.querySelector("[data-brainstorm-create]");
    const status = root?.querySelector("[data-brainstorm-status]");
    const sessions = root?.querySelector("[data-brainstorm-sessions]");
    if (!root || !toggle || !panel || !form || !quizSelect || !durationSelect ||
      !createButton || !status || !sessions) {
      return;
    }

    toggle.addEventListener("click", () => {
      const opening = toggle.getAttribute("aria-expanded") !== "true";
      toggle.setAttribute("aria-expanded", String(opening));
      toggle.querySelector(".friend-group-chat-chevron").textContent = opening ? "⌃" : "⌄";
      panel.hidden = !opening;
      if (opening) {
        openGroupBrainstorm(group, root);
      } else {
        groupBrainstormLoading.delete(group.id);
        stopGroupBrainstormTimer(group.id);
        stopGroupBrainstormListener(group.id);
      }
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!quizSelect.value) {
        status.textContent = "Choose a quiz to start brainstorming.";
        return;
      }
      createButton.disabled = true;
      status.textContent = "Starting your brainstorm…";
      try {
        await callGroupBrainstorm("create", {
          groupId: group.id,
          quizId: quizSelect.value,
          durationSeconds: Number(durationSelect.value),
        });
        status.textContent = "Your live brainstorm is ready. Your friends can join below.";
      } catch (error) {
        status.textContent = error.message || "The brainstorm could not be started. Try again.";
      } finally {
        createButton.disabled = false;
      }
    });

    sessions.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-brainstorm-action]");
      if (!button || !sessions.contains(button)) return;
      const action = button.dataset.brainstormAction;
      const payload = {
        groupId: group.id,
        sessionId: button.dataset.sessionId,
      };
      if (action === "answer") payload.optionIndex = Number(button.dataset.optionIndex);
      button.disabled = true;
      status.textContent = action === "answer" ? "Submitting your answer…" : "Updating the brainstorm…";
      try {
        await callGroupBrainstorm(action, payload);
        if (action === "answer") {
          const answerCount = button
            .closest(".friend-group-brainstorm-session")
            ?.querySelector("[data-answer-count]");
          if (answerCount && answerCount.dataset.selfAnswered !== "true") {
            const nextCount = Math.min(
              Number(answerCount.dataset.participantCount),
              Number(answerCount.dataset.answeredCount) + 1,
            );
            answerCount.dataset.answeredCount = String(nextCount);
            answerCount.dataset.selfAnswered = "true";
            answerCount.textContent = `${nextCount}/${answerCount.dataset.participantCount} answered · You’re counted`;
          }
        }
        status.textContent = action === "answer"
          ? "Answer submitted. Wait for the host to reveal it."
          : "";
      } catch (error) {
        status.textContent = error.message || "That action could not be completed. Try again.";
        button.disabled = false;
      }
    });
  });
}

async function openGroupBrainstorm(group, root) {
  const select = root.querySelector("[data-brainstorm-quiz]");
  const createButton = root.querySelector("[data-brainstorm-create]");
  const status = root.querySelector("[data-brainstorm-status]");
  const sessions = root.querySelector("[data-brainstorm-sessions]");
  if (groupBrainstormSubscriptions.has(group.id) || groupBrainstormLoading.has(group.id)) return;
  const requestToken = {};
  groupBrainstormLoading.set(group.id, requestToken);

  select.disabled = true;
  createButton.disabled = true;
  select.innerHTML = `<option value="">Loading your available quizzes…</option>`;
  status.textContent = "";
  sessions.innerHTML = `<p>Connecting to live sessions…</p>`;
  try {
    const result = await callGroupBrainstorm("list", { groupId: group.id });
    if (
      groupBrainstormLoading.get(group.id) !== requestToken
      || !root.isConnected
      || root.querySelector("[data-brainstorm-panel]").hidden
    ) return;
    select.innerHTML = result.quizzes.map((quiz) => (
      `<option value="${escapeHtml(quiz.id)}">${escapeHtml(quiz.title)}</option>`
    )).join("");
    select.disabled = result.quizzes.length === 0;
    root.querySelector("[data-brainstorm-duration]").disabled = result.quizzes.length === 0;
    createButton.disabled = result.quizzes.length === 0;
    const unsubscribe = listenToGroupBrainstorms(
      group.id,
      (items) => {
        if (!root.isConnected) {
          stopGroupBrainstormListener(group.id);
          return;
        }
        sessions.innerHTML = items.length
          ? items.map((session) => renderBrainstormSession(group, session)).join("")
          : `<div class="friend-group-brainstorm-empty">
              <strong>No live brainstorm yet</strong>
              <span>Start one above and invite your group to join.</span>
            </div>`;
      },
      (error) => {
        console.error(`Brainstorm listener failed for friend group ${group.id}:`, error);
        if (sessions.isConnected) {
          sessions.innerHTML = `<p class="friend-group-brainstorm-error">Live sessions could not load. Check your connection and group membership.</p>`;
        }
      },
    );
    groupBrainstormSubscriptions.set(group.id, { unsubscribe, root });
    startGroupBrainstormTimer(group.id, root);
    observeGroupChatLifecycle();
  } catch (error) {
    console.error(`Could not load brainstorm options for friend group ${group.id}:`, error);
    if (groupBrainstormLoading.get(group.id) !== requestToken || !root.isConnected) return;
    select.innerHTML = `<option value="">Quizzes could not be loaded</option>`;
    status.textContent = error.message || "Available quizzes could not be loaded. Please try again.";
  } finally {
    if (groupBrainstormLoading.get(group.id) === requestToken) {
      groupBrainstormLoading.delete(group.id);
    }
  }
}

function renderBrainstormSession(group, session) {
  const participants = Array.isArray(session.participants) ? session.participants : [];
  const memberIds = Array.isArray(session.memberIds) ? session.memberIds : [];
  const answeredIds = new Set(
    (Array.isArray(session.answeredBy) ? session.answeredBy : [])
      .filter((uid) => memberIds.includes(uid)),
  );
  const answeredCount = answeredIds.size;
  const participantCount = memberIds.length || participants.length;
  const isHost = session.hostId === currentUserData.id;
  const hasJoined = memberIds.includes(currentUserData.id);
  const sessionId = escapeHtml(session.id);
  const names = participants.map((participant) => escapeHtml(
    participant.uid === currentUserData.id ? "You" : participant.name || "Student",
  ));
  const participantSummary = `${participantCount}/5 joined${names.length ? ` · ${names.join(", ")}` : ""}`;
  if (session.status !== "active") {
    return `
      <article class="friend-group-brainstorm-session is-finished">
        <div><strong>${escapeHtml(session.quizTitle || "Quiz brainstorm")}</strong><span>Brainstorm finished</span></div>
      </article>
    `;
  }

  const joinAction = !hasJoined
    ? `<button type="button" class="btn-primary" data-brainstorm-action="join" data-session-id="${sessionId}">Join brainstorm</button>
       <p>To join a paid quiz session, you must own this quiz. Free GES 111 is open to everyone.</p>`
    : "";
  const question = session.currentQuestion || {};
  const questionReady = typeof question.question === "string" && Array.isArray(question.options);
  const deadlineMillis = session.questionDeadline?.toMillis?.();
  const answered = answeredIds.has(currentUserData.id);
  const displayAnsweredCount = session.revealed && Number.isInteger(question.answeredCount)
    ? question.answeredCount
    : answeredCount;
  const displayParticipantCount = session.revealed && Number.isInteger(question.participantCount)
    ? question.participantCount
    : participantCount;
  const questionHtml = !hasJoined
    ? ""
    : !questionReady
      ? `<p class="friend-group-brainstorm-waiting">Loading the current question…</p>`
    : `
      <div class="friend-group-brainstorm-question">
        <div class="friend-group-brainstorm-question-meta">
          Question ${Number(session.currentQuestionIndex || 0) + 1} of ${Number(session.questionCount || 0)}
          <span
            data-answer-count
            data-answered-count="${answeredCount}"
            data-participant-count="${participantCount}"
            data-self-answered="${answered}"
          >${displayAnsweredCount}/${displayParticipantCount} answered${answered ? " · You’re counted" : ""}</span>
        </div>
        ${!session.revealed && Number.isFinite(deadlineMillis)
          ? `          <div class="friend-group-brainstorm-countdown" data-brainstorm-countdown data-session-id="${sessionId}" data-question-index="${Number(session.currentQuestionIndex || 0)}" data-deadline="${deadlineMillis}" role="timer" aria-label="Time left to answer">
              <span>Time left to answer</span>
              <strong>--s</strong>
            </div>`
          : ""}
        ${typeof question.image === "string"
          && (question.image.startsWith("https://") || question.image.startsWith("http://"))
          ? `<img src="${escapeHtml(question.image)}" alt="" loading="lazy" />`
          : ""}
        <h4>${escapeHtml(question.question || "Question unavailable")}</h4>
        ${session.revealed
          ? `<div class="friend-group-brainstorm-options">
              ${(question.options || []).map((option, index) => `
                <div class="friend-group-brainstorm-option ${index === session.correctOption ? "is-correct" : ""}">
                  <span>${String.fromCharCode(65 + index)}. ${escapeHtml(option)}</span>
                  <small>${Number((session.answerCounts || [])[index] || 0)} answer${Number((session.answerCounts || [])[index] === 1) ? "" : "s"}</small>
                </div>
              `).join("")}
            </div>
            <p class="friend-group-brainstorm-reveal">${Number(session.correctCount || 0)} of ${displayAnsweredCount} answered correctly.</p>`
          : answered
            ? `<p class="friend-group-brainstorm-waiting">Your answer is in. Discuss it with your group while you wait for the host to reveal the answer.</p>`
            : `<div class="friend-group-brainstorm-options">
                ${(question.options || []).map((option, index) => `
                  <button type="button" data-brainstorm-action="answer" data-session-id="${sessionId}" data-option-index="${index}">
                    <span>${String.fromCharCode(65 + index)}.</span> ${escapeHtml(option)}
                  </button>
                `).join("")}
              </div>`
        }
      </div>
    `;
  const hostControls = isHost && hasJoined && questionReady
    ? `<div class="friend-group-brainstorm-controls">
        ${session.revealed
          ? `<button type="button" class="btn-primary" data-brainstorm-action="next" data-session-id="${sessionId}">
              ${Number(session.currentQuestionIndex || 0) + 1 >= Number(session.questionCount || 0) ? "Finish session" : "Next question"}
            </button>`
          : `<div class="friend-group-brainstorm-reveal-control">
              <button type="button" class="btn-secondary" data-brainstorm-action="reveal" data-session-id="${sessionId}" ${answered ? "" : "disabled"}>
                Reveal answer
              </button>
              ${answered ? "" : `<small>Submit your answer too so you’re included in the count.</small>`}
            </div>`
        }
        <button type="button" class="btn-secondary" data-brainstorm-action="end" data-session-id="${sessionId}">End session</button>
      </div>`
    : "";
  const leaveButton = hasJoined && !isHost
    ? `<button type="button" class="btn-secondary" data-brainstorm-action="leave" data-session-id="${sessionId}">Leave session</button>`
    : "";
  return `
    <article class="friend-group-brainstorm-session">
      <header class="friend-group-brainstorm-session-header">
        <div>
          <span class="friend-group-brainstorm-live"><i aria-hidden="true"></i> LIVE</span>
          <h3>${escapeHtml(session.quizTitle || "Quiz brainstorm")}</h3>
          <p>Hosted by ${escapeHtml(session.hostName || "a group member")} · ${escapeHtml(participantSummary)}</p>
        </div>
      </header>
      ${joinAction}
      ${questionHtml}
      ${hostControls}
      ${leaveButton}
    </article>
  `;
}

function startGroupBrainstormTimer(groupId, root) {
  if (groupBrainstormTimers.has(groupId)) return;
  const tick = () => {
    if (!root.isConnected || root.querySelector("[data-brainstorm-panel]").hidden) {
      stopGroupBrainstormTimer(groupId);
      return;
    }

    let requests = groupBrainstormTimeoutRequests.get(groupId);
    if (!requests) {
      requests = new Set();
      groupBrainstormTimeoutRequests.set(groupId, requests);
    }
    root.querySelectorAll("[data-brainstorm-countdown]").forEach((timer) => {
      const deadline = Number(timer.dataset.deadline);
      const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      timer.querySelector("strong").textContent = `${remaining}s`;
      timer.classList.toggle("is-urgent", remaining <= 5);
      if (remaining > 0) return;

      const sessionId = timer.dataset.sessionId;
      const questionIndex = timer.dataset.questionIndex;
      const requestKey = `${sessionId}:${questionIndex}`;
      root.querySelectorAll('[data-brainstorm-action="answer"]').forEach((button) => {
        if (button.dataset.sessionId === sessionId) button.disabled = true;
      });
      root.querySelectorAll('[data-brainstorm-action="reveal"]').forEach((button) => {
        if (button.dataset.sessionId === sessionId) button.disabled = true;
      });
      if (requests.has(requestKey)) return;
      requests.add(requestKey);

      const status = root.querySelector("[data-brainstorm-status]");
      status.textContent = "Time is up. Revealing the answer…";
      callGroupBrainstorm("timeout-reveal", { groupId, sessionId }).then(() => {
        status.textContent = "Time is up. The answer has been revealed.";
      }).catch((error) => {
        const retryDelay = error.message === "The timer is still running." ? 1000 : 5000;
        window.setTimeout(() => requests.delete(requestKey), retryDelay);
        status.textContent = error.message === "The timer is still running."
          ? "Time is up. Revealing the answer…"
          : error.message || "The answer reveal could not be completed yet.";
      });
    });
  };
  const intervalId = window.setInterval(tick, 1000);
  groupBrainstormTimers.set(groupId, intervalId);
  tick();
}

function stopGroupBrainstormTimer(groupId) {
  const intervalId = groupBrainstormTimers.get(groupId);
  if (intervalId) window.clearInterval(intervalId);
  groupBrainstormTimers.delete(groupId);
  groupBrainstormTimeoutRequests.delete(groupId);
}

function startGroupChat(group, chat) {
  if (groupChatSubscriptions.has(group.id)) return;
  const messagesContainer = chat.querySelector("[data-chat-messages]");
  const state = chat.querySelector("[data-chat-state]");
  const liveStatus = chat.querySelector("[data-chat-live-status]");
  const newMessagesButton = chat.querySelector("[data-chat-new-messages]");
  let hasInitialSnapshot = false;
  let previousMessageIds = new Set();
  state.hidden = false;
  state.textContent = "Connecting to group chat…";

  const unsubscribe = listenToGroupMessages(
    group.id,
    (messages) => {
      if (!chat.isConnected) {
        stopGroupChatListener(group.id);
        return;
      }

      const wasNearBottom = messagesContainer.scrollHeight - messagesContainer.scrollTop -
        messagesContainer.clientHeight < 48;
      const newMessages = hasInitialSnapshot
        ? messages.filter((message) => !previousMessageIds.has(message.id))
        : [];
      const newIncoming = newMessages.filter(
        (message) => message.senderId !== currentUserData.id,
      );
      previousMessageIds = new Set(messages.map((message) => message.id));

      if (messages.length === 0) {
        messagesContainer.innerHTML = `
          <div class="friend-group-chat-empty">
            <span aria-hidden="true">✦</span>
            <strong>No messages since you joined</strong>
            <p>Earlier group messages stay with the members who were there at the time. Start a fresh conversation here.</p>
          </div>
        `;
      } else {
        messagesContainer.innerHTML = messages.map((message) => {
          if (message.type === "system") {
            const timestamp = message.createdAt?.toDate?.();
            const time = timestamp
              ? timestamp.toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit" })
              : "Just now";
            return `
              <article class="friend-group-chat-system-event" role="note">
                <span class="friend-group-chat-system-icon" aria-hidden="true">✦</span>
                <div>
                  <strong>${escapeHtml(
                    message.eventType === "brainstorm_finished"
                      ? "Brainstorm complete"
                      : message.eventType === "brainstorm_started"
                        ? "Brainstorm started"
                        : "Group update",
                  )}</strong>
                  <p>${escapeHtml(message.text).replace(/\n/g, "<br>")}</p>
                  <time>${escapeHtml(time)}</time>
                </div>
              </article>
            `;
          }
          const ownMessage = message.senderId === currentUserData.id;
          const timestamp = message.createdAt?.toDate?.();
          const time = timestamp
            ? timestamp.toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit" })
            : "Sending";
          return `
            <article class="friend-group-chat-message ${ownMessage ? "is-own-message" : ""}">
              <span class="friend-group-chat-message-author">${escapeHtml(ownMessage ? "You" : message.senderName || "Student")}</span>
              <p>${escapeHtml(message.text).replace(/\n/g, "<br>")}</p>
              <time>${escapeHtml(time)}</time>
            </article>
          `;
        }).join("");
      }

      if (!hasInitialSnapshot || wasNearBottom ||
        newMessages.some((message) => message.senderId === currentUserData.id)) {
        messagesContainer.scrollTop = messagesContainer.scrollHeight;
        newMessagesButton.hidden = true;
      } else if (newIncoming.length) {
        newMessagesButton.hidden = false;
      }
      if (newIncoming.length && liveStatus) {
        const latest = newIncoming[newIncoming.length - 1];
        liveStatus.textContent = latest.eventType === "brainstorm_finished"
          ? "Your group brainstorm just finished. The update is in the chat."
          : latest.eventType === "brainstorm_started"
            ? "A new group brainstorm has started. The details are in the chat."
          : `New message from ${latest.senderName || "a group member"}.`;
      }
      if (!hasInitialSnapshot) {
        state.hidden = true;
        hasInitialSnapshot = true;
      }
    },
    (error) => {
      console.error(`Friend group chat listener failed for ${group.id}:`, error);
      if (state?.isConnected) {
        state.hidden = false;
        state.textContent = "Chat couldn't load. Check your connection and group membership.";
      }
    },
  );

  groupChatSubscriptions.set(group.id, { unsubscribe, chat });
  observeGroupChatLifecycle();
}

function observeGroupChatLifecycle() {
  if (groupChatCleanupObserver) return;
  const app = document.getElementById("app");
  if (!app) return;
  groupChatCleanupObserver = new MutationObserver(() => {
    for (const [groupId, subscription] of groupChatSubscriptions) {
      if (!subscription.chat.isConnected) stopGroupChatListener(groupId);
    }
    for (const [groupId, subscription] of groupBrainstormSubscriptions) {
      if (!subscription.root.isConnected) {
        stopGroupBrainstormTimer(groupId);
        stopGroupBrainstormListener(groupId);
      }
    }
    if (groupChatSubscriptions.size === 0 && groupBrainstormSubscriptions.size === 0) {
      groupChatCleanupObserver.disconnect();
      groupChatCleanupObserver = null;
    }
  });
  groupChatCleanupObserver.observe(app, { childList: true, subtree: true });
}

function stopGroupChatListener(groupId) {
  const subscription = groupChatSubscriptions.get(groupId);
  if (!subscription) return;
  subscription.unsubscribe();
  groupChatSubscriptions.delete(groupId);
  if (groupChatSubscriptions.size === 0 && groupBrainstormSubscriptions.size === 0 && groupChatCleanupObserver) {
    groupChatCleanupObserver.disconnect();
    groupChatCleanupObserver = null;
  }
}

function stopGroupBrainstormListener(groupId) {
  const subscription = groupBrainstormSubscriptions.get(groupId);
  if (!subscription) return;
  subscription.unsubscribe();
  groupBrainstormSubscriptions.delete(groupId);
  if (groupChatSubscriptions.size === 0 && groupBrainstormSubscriptions.size === 0 && groupChatCleanupObserver) {
    groupChatCleanupObserver.disconnect();
    groupChatCleanupObserver = null;
  }
}

function stopAllGroupChatListeners() {
  for (const groupId of groupChatSubscriptions.keys()) {
    stopGroupChatListener(groupId);
  }
  for (const groupId of groupBrainstormSubscriptions.keys()) {
    stopGroupBrainstormTimer(groupId);
    stopGroupBrainstormListener(groupId);
  }
  groupBrainstormLoading.clear();
}

async function loadGroupDetails(group) {
  const isOwner = group.ownerId === currentUserData.id;
  const pendingRequestsPromise = isOwner
    ? (async () => {
      try {
        const requests = await getPendingRequests(group.id);
        const requestsContainer = document.getElementById(`pendingRequests-${group.id}`);
        if (requestsContainer) {
          requestsContainer.innerHTML = renderPendingRequests(group.id, requests);
          attachRequestActionEvents(group.id);
        }
      } catch (error) {
        console.error(`Could not load pending requests for group ${group.id}:`, error);
        const requestsContainer = document.getElementById(`pendingRequests-${group.id}`);
        if (requestsContainer) {
          requestsContainer.innerHTML = `<p class="pending-requests-error">Pending requests could not be loaded.</p>`;
        }
      }
    })()
    : Promise.resolve();

  const leaderboardPromise = (async () => {
    try {
      const leaderboard = await getGroupLeaderboard(group, challengeRankedCache);
      const leaderboardContainer = document.getElementById(`leaderboard-${group.id}`);
      if (leaderboardContainer) leaderboardContainer.innerHTML = renderLeaderboard(leaderboard);
      renderGroupMembers(group, leaderboard);
    } catch (error) {
      console.error(`Could not load squad leaderboard for group ${group.id}:`, error);
      const leaderboardContainer = document.getElementById(`leaderboard-${group.id}`);
      if (leaderboardContainer) {
        leaderboardContainer.innerHTML = `<div class="empty-state">Could not load this squad leaderboard. Please try again.</div>`;
      }
      renderGroupMembers(group, []);
    }
  })();

  await Promise.all([pendingRequestsPromise, leaderboardPromise]);
}

function renderGroupMembers(group, memberProfiles) {
  const groupCard = [...document.querySelectorAll(".friend-group-card[data-group-id]")]
    .find((card) => card.dataset.groupId === group.id);
  const list = groupCard?.querySelector("[data-group-members-list]");
  if (!list) return;

  const isOwner = group.ownerId === currentUserData.id;
  const profilesById = new Map(memberProfiles.map((member) => [member.uid, member]));
  list.innerHTML = (group.memberIds || []).map((memberId) => {
    const member = profilesById.get(memberId);
    const profileName = member?.name || (memberId === group.ownerId ? group.ownerName : "");
    const name = typeof profileName === "string" && profileName.trim()
      ? profileName.trim()
      : "Group member";
    const isGroupOwner = memberId === group.ownerId;
    const role = isGroupOwner
      ? `Group owner${memberId === currentUserData.id ? " · You" : ""}`
      : memberId === currentUserData.id
        ? "You"
        : "Squad member";
    return `
      <li class="friend-group-member-row">
        <span class="friend-group-member-avatar" aria-hidden="true">${escapeHtml(name.trim().charAt(0).toUpperCase() || "•")}</span>
        <span class="friend-group-member-copy">
          <strong>${escapeHtml(name)}</strong>
          <small>${role}</small>
        </span>
        ${isOwner && !isGroupOwner
          ? `<button type="button" class="friend-group-member-remove" data-remove-member data-member-id="${escapeHtml(memberId)}" data-member-name="${escapeHtml(name)}" aria-label="Remove ${escapeHtml(name)} from ${escapeHtml(group.name || "this squad")}">Remove</button>`
          : isGroupOwner
            ? `<span class="friend-group-owner-badge">Owner</span>`
            : ""}
      </li>
    `;
  }).join("");
}

function attachGroupMemberEvents() {
  const groupList = document.getElementById("myGroupsList");
  if (!groupList) return;

  groupList.addEventListener("click", async (event) => {
    const removeButton = event.target.closest("[data-remove-member]");
    if (removeButton && groupList.contains(removeButton)) {
      const card = removeButton.closest(".friend-group-card");
      const dialog = card?.querySelector("[data-remove-member-dialog]");
      if (!dialog) return;
      if (typeof dialog.showModal !== "function") {
        const actionStatus = document.getElementById("groupMemberActionStatus");
        if (actionStatus) actionStatus.textContent = "Your browser needs an update to safely manage squad members.";
        return;
      }
      dialog.dataset.memberId = removeButton.dataset.memberId;
      dialog.dataset.memberName = removeButton.dataset.memberName;
      dialog.querySelector("[data-remove-member-name]").textContent = removeButton.dataset.memberName;
      dialog.querySelector("[data-remove-member-status]").textContent = "";
      dialog.showModal();
      return;
    }

    const cancelButton = event.target.closest("[data-cancel-member-removal]");
    if (cancelButton && groupList.contains(cancelButton)) {
      cancelButton.closest("dialog")?.close();
      return;
    }

    const confirmButton = event.target.closest("[data-confirm-member-removal]");
    if (!confirmButton || !groupList.contains(confirmButton)) return;
    const dialog = confirmButton.closest("[data-remove-member-dialog]");
    const cancel = dialog?.querySelector("[data-cancel-member-removal]");
    const status = dialog?.querySelector("[data-remove-member-status]");
    const actionStatus = document.getElementById("groupMemberActionStatus");
    if (!dialog || !cancel || !status || dialog.dataset.removing === "true") return;

    const memberId = dialog.dataset.memberId;
    const memberName = dialog.dataset.memberName || "This member";
    confirmButton.disabled = true;
    cancel.disabled = true;
    dialog.dataset.removing = "true";
    status.textContent = "Updating squad membership…";

    try {
      const result = await callGroupBrainstorm("remove-member", {
        groupId: dialog.dataset.groupId,
        memberId,
      });
      if (!dialog.isConnected) return;
      if (actionStatus) actionStatus.textContent = result.alreadyRemoved
        ? `${memberName} is already no longer in this squad.`
        : `${memberName} has been removed from this squad.`;
      dialog.close();
      try {
        await refreshGroupCards();
        const card = [...document.querySelectorAll(".friend-group-card[data-group-id]")]
          .find((groupCard) => groupCard.dataset.groupId === dialog.dataset.groupId);
        card?.querySelector(".friend-group-members summary")?.focus();
        if (actionStatus) {
          actionStatus.textContent = result.alreadyRemoved
            ? `${memberName} is already no longer in this squad.`
            : `${memberName} has been removed from this squad.`;
        }
      } catch (error) {
        console.error("Member removal succeeded, but the group list could not refresh:", error);
        if (actionStatus) actionStatus.textContent += " Refresh the page to see the latest member list.";
      }
    } catch (error) {
      console.error(`Could not remove member from group ${dialog.dataset.groupId}:`, error);
      status.textContent = error.message || "The member could not be removed. Please try again.";
      confirmButton.disabled = false;
      cancel.disabled = false;
      dialog.dataset.removing = "false";
    }
  });

  groupList.addEventListener("cancel", (event) => {
    if (event.target.matches("[data-remove-member-dialog]") && event.target.dataset.removing === "true") {
      event.preventDefault();
    }
  }, true);

  groupList.addEventListener("click", (event) => {
    if (event.target.matches("[data-remove-member-dialog]") && event.target.dataset.removing !== "true") {
      event.target.close();
    }
  });
}

function renderPendingRequests(groupId, requests) {
  if (requests.length === 0) return "";

  return `
    <div class="pending-requests-box">
      <h4>Pending Requests (${requests.length})</h4>
      ${requests
        .map(
          (req) => `
            <div class="pending-request-item">
              <div>
                <strong>${escapeHtml(req.requesterName || "Unknown")}</strong>
                <span class="pending-request-email">${escapeHtml(req.requesterEmail || "")}</span>
              </div>
              <div class="pending-request-actions">
                <button
                  class="btn-accept"
                  data-request-id="${req.id}"
                  data-requester-id="${req.requesterId}"
                  data-group-id="${groupId}"
                >
                  Accept
                </button>
                <button class="btn-reject" data-request-id="${req.id}">
                  Reject
                </button>
              </div>
            </div>
          `,
        )
        .join("")}
    </div>
  `;
}

function attachRequestActionEvents(groupId) {
  document
    .querySelectorAll(`#pendingRequests-${groupId} .btn-accept`)
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        const result = await acceptJoinRequest(
          btn.dataset.requestId,
          btn.dataset.groupId,
          btn.dataset.requesterId,
        );
        if (!result.success) {
          alert(result.message);
        }
        await loadMyGroups();
      });
    });

  document
    .querySelectorAll(`#pendingRequests-${groupId} .btn-reject`)
    .forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        await rejectJoinRequest(btn.dataset.requestId);
        await loadMyGroups();
      });
    });
}

function renderLeaderboard(members) {
  if (members.length === 0) {
    return `<div class="empty-state">No members yet.</div>`;
  }

  const medals = ["🥇", "🥈", "🥉"];

  return `
    <div class="leaderboard-list">
      ${members
        .map((member, index) => {
          const isMe = member.uid === currentUserData.id;
          const challengeRank = findGlobalRank(challengeRankedCache, member.uid);
          const challengeRankLabel = challengeRank ? `Challenge #${challengeRank}` : "Not ranked";

          return `
            <div class="leaderboard-row
    ${isMe ? "leaderboard-row-me" : ""}
    ${index === 0 ? "first-place" : ""}
    ${index === 1 ? "second-place" : ""}
    ${index === 2 ? "third-place" : ""}">
              <span class="leaderboard-rank">${medals[index] || `#${index + 1}`}</span>
              <span class="leaderboard-name">
                ${escapeHtml(member.name || "Student")}${isMe ? " (You)" : ""}
                <span class="challenge-rank-badge">${challengeRankLabel}</span>
              </span>
              <span class="leaderboard-score">
                ${member.attemptCount > 0 ? `${Number(member.score).toFixed(1)} pts` : "Not ranked"}
              </span>
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}
