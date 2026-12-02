import { db } from "./firebase/config.js";
import {
  addDoc,
  collection,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const SOURCES = new Set(["class", "main", "tiktok", "linkedin", "status"]);
const BRAINSTORMING_GROUP_LINK =
  "https://chat.whatsapp.com/DQqce94HICpF0IbTjnBAC1?s=cl&p=a&iam=2";
const app = document.getElementById("app");

const QUESTIONS = [
  {
    id: "q1",
    timeLimitSeconds: 7,
    prompt: 'The idiom "to be in hot water" means:',
    options: [
      ["A", "to be taking a bath"],
      ["B", "to be feeling cold"],
      ["C", "to be very angry"],
      ["D", "to be in trouble"],
    ],
    answer: "D",
  },
  {
    id: "q2",
    timeLimitSeconds: 10,
    prompt: "Which of these is not a type of RNA that participates in cellular activities?",
    options: [
      ["A", "rRNA"],
      ["B", "dRNA"],
      ["C", "mRNA"],
      ["D", "tRNA"],
    ],
    answer: "B",
  },
  {
    id: "q3",
    timeLimitSeconds: 20,
    prompt: "Balance the equation:",
    equation:
      "K₄Fe(CN)₆ + H₂SO₄ + H₂O → K₂SO₄ + FeSO₄ + (NH₄)₂SO₄ + CO",
    options: [
      ["A", "K₄Fe(CN)₆ + 6H₂SO₄ + 6H₂O → 2K₂SO₄ + FeSO₄ + 3(NH₄)₂SO₄ + 3CO"],
      ["B", "K₄Fe(CN)₆ + 6H₂SO₄ + 6H₂O → 2K₂SO₄ + FeSO₄ + 3(NH₄)₂SO₄ + 6CO"],
      ["C", "K₄Fe(CN)₆ + 6H₂SO₄ + 6H₂O → 2K₂SO₄ + FeSO₄ + 2(NH₄)₂SO₄ + 6CO"],
      ["D", "K₄Fe(CN)₆ + 3H₂SO₄ + 6H₂O → 2K₂SO₄ + FeSO₄ + 3(NH₄)₂SO₄ + 6CO"],
    ],
    answer: "B",
  },
];

const STEPS = [
  {
    problem: "I slept in class and I don't know what I missed.",
    fix: "Ask your friends and write down every topic from the classes you slept through or didn't follow. A short list turns a vague worry into a clear job.",
  },
  {
    problem: "The lecturer won't go back to it.",
    fix: "Don't wait for the lecturer. Get the missing content from a course mate's notes, the slides, or a short video on the topic.",
  },
  {
    problem: "I don't understand the lecturer, and the lecture was boring.",
    fix: "Read the topic in simpler words by asking ChatGPT to explain your slides or notes in simpler steps. Then explain it out loud to a friend in your own words. If you can't explain it, you haven't got it yet.",
  },
  {
    problem: "I'm tired, I keep scrolling on TikTok and checking my WhatsApp for messages, and I have no time.",
    fix: "Use the small gaps you already have, before the first lecture, between lectures and before night class. Swap 10 minutes of scrolling for 10 focused minutes.",
  },
  {
    problem: "I don't know how my lecturer will ask questions, and it makes my reading feel aimless.",
    fix: "Quiz yourself. Quiz Arena has a free brainstorming group where students share and work through CBT-style practice questions. Try the sample questions below, then join the group to practise with other students.",
  },
];

function getAttribution() {
  const params = new URLSearchParams(window.location.search);
  const requestedSource = params.get("src")?.trim().toLowerCase() || "";
  const source = SOURCES.has(requestedSource) ? requestedSource : "direct";
  const groupName = (params.get("g") || "").trim().slice(0, 80);
  return { source, groupName };
}

function getAnonymousSessionId() {
  try {
    const key = "qa-hvco-session";
    let sessionId = localStorage.getItem(key);
    if (!sessionId) {
      sessionId = generateId();
      localStorage.setItem(key, sessionId);
    }
    return sessionId;
  } catch (error) {
    console.warn("Anonymous analytics storage is unavailable:", error);
    return generateId();
  }
}

function generateId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  if (globalThis.crypto?.getRandomValues) {
    return [...globalThis.crypto.getRandomValues(new Uint8Array(16))]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function createAnalytics() {
  const { source, groupName } = getAttribution();
  const sessionId = getAnonymousSessionId();
  const pageViewId = generateId();
  const seenEvents = new Set();
  const startedAt = Date.now();
  let timeSent = false;

  const log = (eventType, details = {}) => {
    if (seenEvents.has(eventType) && details.oncePerPage) return;
    if (details.oncePerPage) seenEvents.add(eventType);
    const { oncePerPage, ...payload } = details;
    const event = {
      eventType,
      sessionId,
      pageViewId,
      src: source,
      g: groupName,
      createdAt: serverTimestamp(),
      ...payload,
    };
    addDoc(collection(db, "hvco_events"), event).catch((error) => {
      console.warn(`HVCO event "${eventType}" could not be recorded:`, error);
    });
  };

  const sendTime = () => {
    if (timeSent) return;
    timeSent = true;
    log("time_on_page", {
      seconds: Math.max(0, Math.round((Date.now() - startedAt) / 1000)),
      oncePerPage: true,
    });
  };

  return {
    log,
    sendTime,
  };
}

function renderQuestion(index, analytics) {
  const container = document.getElementById("hvcoQuestion");
  if (!container) return;
  const question = QUESTIONS[index];
  const options = question.options
    .map(
      ([letter, text]) => `
        <button class="hvco-option" type="button" data-option="${letter}" aria-pressed="false">
          <span class="hvco-option-letter">${letter}</span>
          <span>${text}</span>
        </button>
      `,
    )
    .join("");

  container.innerHTML = `
    <div class="hvco-question-timer" role="timer" aria-label="Time remaining">
      <div class="hvco-question-timer-heading">
        <span>Time remaining</span>
        <strong class="hvco-question-timer-value">${question.timeLimitSeconds}s</strong>
      </div>
      <div class="hvco-question-timer-track" role="progressbar"
        aria-label="Question time remaining" aria-valuemin="0"
        aria-valuemax="${question.timeLimitSeconds}"
        aria-valuenow="${question.timeLimitSeconds}">
        <span></span>
      </div>
    </div>
    <div class="hvco-question-progress">Question ${index + 1} of ${QUESTIONS.length}</div>
    <h3>${question.prompt}</h3>
    ${question.equation ? `<p class="hvco-equation">${question.equation}</p>` : ""}
    <div class="hvco-options">${options}</div>
    <p class="hvco-answer-feedback" aria-live="polite"></p>
    <button class="hvco-next-question" type="button" hidden>
      ${index === QUESTIONS.length - 1 ? "Finish questions" : "Next question"}
    </button>
  `;

  let answered = false;
  const timer = container.querySelector(".hvco-question-timer");
  const timerValue = timer.querySelector(".hvco-question-timer-value");
  const timerTrack = timer.querySelector(".hvco-question-timer-track");
  const timerFill = timerTrack.querySelector("span");
  const timerDeadline = Date.now() + question.timeLimitSeconds * 1000;
  let secondsRemaining = question.timeLimitSeconds;

  const finishQuestion = (pickedOption = null) => {
    if (answered) return;
    answered = true;
    clearInterval(timerInterval);

    container.querySelectorAll(".hvco-option").forEach((option) => {
      option.disabled = true;
      if (option.dataset.option === question.answer) {
        option.classList.add("is-correct");
      }
    });

    const feedback = container.querySelector(".hvco-answer-feedback");
    if (pickedOption) {
      const correct = pickedOption === question.answer;
      const pickedButton = container.querySelector(`[data-option="${pickedOption}"]`);
      if (!correct) pickedButton.classList.add("is-incorrect");
      pickedButton.setAttribute("aria-pressed", "true");
      feedback.textContent = correct
        ? "Correct — nice work."
        : `Not quite. The correct answer is ${question.answer}.`;
      analytics.log("question_attempt", {
        questionId: question.id,
        option: pickedOption,
        correct,
      });
    } else {
      feedback.textContent = `Time's up. The correct answer is ${question.answer}.`;
    }

    timer.classList.add("is-complete");
    container.querySelector(".hvco-next-question").hidden = false;
  };

  const updateTimer = () => {
    const nextSeconds = Math.max(
      0,
      Math.ceil((timerDeadline - Date.now()) / 1000),
    );
    if (nextSeconds !== secondsRemaining) {
      secondsRemaining = nextSeconds;
      timerValue.textContent = `${nextSeconds}s`;
      timerTrack.setAttribute("aria-valuenow", String(nextSeconds));
      timerFill.style.width = `${(nextSeconds / question.timeLimitSeconds) * 100}%`;
      timer.classList.toggle("is-low", nextSeconds <= 3 && nextSeconds > 0);
    }
    if (nextSeconds === 0) finishQuestion();
  };
  const timerInterval = setInterval(updateTimer, 200);

  container.querySelectorAll(".hvco-option").forEach((button) => {
    button.addEventListener("click", () => {
      finishQuestion(button.dataset.option);
    });
  });

  container.querySelector(".hvco-next-question").addEventListener("click", () => {
    if (index + 1 < QUESTIONS.length) {
      renderQuestion(index + 1, analytics);
      return;
    }
    const brainstorm = container.closest(".hvco-brainstorm");
    if (!brainstorm) return;
    brainstorm.innerHTML = `
      <div class="hvco-completion" role="status">
        <span class="hvco-completion-label">Progress made · 3 of 3</span>
        <h3>You've put active recall into practice.</h3>
        <blockquote>
          “Before you leave, write down one topic you missed. Find the notes, give it ten focused minutes, then test yourself on what you remember.”
        </blockquote>
        <p>Small, specific steps are how you put your academic comeback in motion.</p>
        <a class="hvco-button" href="${BRAINSTORMING_GROUP_LINK}" target="_blank" rel="noopener noreferrer" data-cta="questions">
          Join the brainstorming group
        </a>
      </div>
    `;
    attachCtaTracking(brainstorm, analytics);
  });
}

function attachCtaTracking(root, analytics) {
  root.querySelectorAll("[data-cta]").forEach((button) => {
    button.addEventListener("click", () => {
      analytics.log("cta_click", { ctaId: button.dataset.cta });
    });
  });
}

function setupScrollTracking(analytics) {
  const milestones = new Set();
  const recordScrollDepth = () => {
    const scrollable = document.documentElement.scrollHeight - window.innerHeight;
    const depth = scrollable <= 0
      ? 100
      : Math.min(100, Math.floor((window.scrollY / scrollable) * 100));
    for (const threshold of [25, 50, 75, 100]) {
      if (depth >= threshold && !milestones.has(threshold)) {
        milestones.add(threshold);
        analytics.log("scroll_depth", { depth: threshold });
      }
    }
  };

  window.addEventListener("scroll", recordScrollDepth, { passive: true });
  window.addEventListener("resize", recordScrollDepth, { passive: true });

  const stepObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const step = Number(entry.target.dataset.step);
        analytics.log("step_reached", { step });
        stepObserver.unobserve(entry.target);
      });
    },
    { threshold: 0.3 },
  );
  document.querySelectorAll("[data-step]").forEach((step) => stepObserver.observe(step));

  const bottom = document.getElementById("hvcoBottom");
  if (bottom) {
    const bottomObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          analytics.log("bottom_reached", { oncePerPage: true });
          bottomObserver.disconnect();
        }
      },
      { threshold: 0.25 },
    );
    bottomObserver.observe(bottom);
  }

  recordScrollDepth();
}

export function renderComebackPage() {
  if (!app) return;
  document.documentElement.setAttribute("data-theme", "light");
  document.title = "5 Steps to Your Academic Comeback | Quiz Arena";
  document.querySelector('meta[name="description"]')?.setAttribute(
    "content",
    "A quick, practical guide to help UNIMED 100L students catch up, understand difficult topics and practise CBT questions.",
  );
  document.querySelector('link[rel="canonical"]')?.setAttribute(
    "href",
    "https://quizarena.name.ng/comeback",
  );
  document.querySelector('meta[property="og:url"]')?.setAttribute(
    "content",
    "https://quizarena.name.ng/comeback",
  );
  document.querySelector('meta[property="og:title"]')?.setAttribute(
    "content",
    "5 Steps to Your Academic Comeback | Quiz Arena",
  );
  document.querySelector('meta[property="og:description"]')?.setAttribute(
    "content",
    "A practical, quick-to-read guide for UNIMED 100L students, with three CBT-style practice questions.",
  );

  const analytics = createAnalytics();
  app.innerHTML = `
    <main class="hvco-page">
      <header class="hvco-header">
        <a class="hvco-brand" href="/" aria-label="Quiz Arena home">
          <img class="hvco-logo" src="/icons/icon-192.png" width="52" height="52" alt="" />
          <span>Quiz Arena</span>
        </a>
        <div class="hvco-hero-copy">
          <span class="hvco-kicker">A <strong>FREE</strong> practical guide for UNIMED 100L students</span>
          <h1>5 Shocking Steps to your 100L Academic Comeback<span class="hvco-hero-hook">Even if you slept through class. <strong>(Step 3 might change how you study.)</strong></span></h1>
          <p class="hvco-subtitle">A step-by-step guide for 100L students who missed lectures, don't understand their lecturers, or feel behind. Quick enough to read between lectures.</p>
          <div class="hvco-value-list" aria-label="What you'll get from this guide">
            <span><b aria-hidden="true">01</b> An effective catch-up plan</span>
            <span><b aria-hidden="true">02</b> A way to make topics that you don't understand now click</span>
            <span><b aria-hidden="true">03</b> Practice methods that checks what you know</span>
          </div>
          <p class="hvco-hero-prompt">You don't have to fix everything today. Start with one step.</p>
        </div>
      </header>

      <section class="hvco-steps" aria-label="Five steps to an academic comeback">
        ${STEPS.map((step, index) => `
          <article class="hvco-step" data-step="${index + 1}">
            <div class="hvco-step-rail">
              <div class="hvco-step-number" aria-hidden="true">${String(index + 1).padStart(2, "0")}</div>
            </div>
            <div class="hvco-step-content">
              <span class="hvco-step-label">Step ${index + 1}</span>
              <h2>${step.problem}</h2>
              <div class="hvco-step-action">
                <span>Your next move</span>
                <p>${step.fix}</p>
              </div>
              ${index === 4 ? `
                <section class="hvco-brainstorm" aria-labelledby="hvcoBrainstormTitle">
                  <h3 id="hvcoBrainstormTitle">Brainstorm these first</h3>
                  <p>Choose an answer to see how you did.</p>
                  <div id="hvcoQuestion" class="hvco-question"></div>
                </section>
                <p class="hvco-disclaimer"><em>Quiz Arena has spent two years learning how UNIMED lecturers set their questions, and updates its quizzes after every test from what students tell us they saw. These are some of the questions we'll use in our brainstorming group.</em></p>
              ` : ""}
            </div>
          </article>
        `).join("")}
      </section>

      <section id="hvcoBottom" class="hvco-bottom" aria-label="Join the brainstorming group">
        <p>Want to work through more CBT-style questions with other students? Join the free brainstorming group.</p>
        <a class="hvco-button" href="${BRAINSTORMING_GROUP_LINK}" target="_blank" rel="noopener noreferrer" data-cta="main">
          Join the brainstorming group
        </a>
      </section>
      <footer class="hvco-footer"><span>Quiz Arena</span></footer>
    </main>
    <div class="hvco-sticky-cta">
      <a class="hvco-button" href="${BRAINSTORMING_GROUP_LINK}" target="_blank" rel="noopener noreferrer" data-cta="sticky">
        Join the brainstorming group
      </a>
    </div>
  `;

  document.getElementById("bootLoader")?.remove();
  analytics.log("page_view");
  renderQuestion(0, analytics);
  attachCtaTracking(app, analytics);
  setupScrollTracking(analytics);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") analytics.sendTime();
  });
  window.addEventListener("pagehide", analytics.sendTime);
}
