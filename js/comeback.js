import { db } from "./firebase/config.js";
import {
  addDoc,
  collection,
  serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const SOURCES = new Set(["class", "main", "tiktok", "linkedin", "status"]);
const app = document.getElementById("app");

const QUESTIONS = [
  {
    id: "q1",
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
    fix: "Quiz yourself. Quiz Arena has CBT-style quizzes that follow the way UNIMED lecturers set questions. Try the sample questions below, then browse the quizzes to practise the same way.",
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
  container.querySelectorAll(".hvco-option").forEach((button) => {
    button.addEventListener("click", () => {
      if (answered) return;
      answered = true;
      const picked = button.dataset.option;
      const correct = picked === question.answer;
      const feedback = container.querySelector(".hvco-answer-feedback");
      container.querySelectorAll(".hvco-option").forEach((option) => {
        option.disabled = true;
        if (option.dataset.option === question.answer) {
          option.classList.add("is-correct");
        }
      });
      if (!correct) button.classList.add("is-incorrect");
      button.setAttribute("aria-pressed", "true");
      feedback.textContent = correct
        ? "Correct — nice work."
        : `Not quite. The correct answer is ${question.answer}.`;
      analytics.log("question_attempt", {
        questionId: question.id,
        option: picked,
        correct,
      });
      container.querySelector(".hvco-next-question").hidden = false;
    });
  });

  container.querySelector(".hvco-next-question").addEventListener("click", () => {
    if (index + 1 < QUESTIONS.length) {
      renderQuestion(index + 1, analytics);
      return;
    }
    container.innerHTML = `
      <div class="hvco-question-complete">
        <h3>That's all three questions.</h3>
        <p>Want more quizzes like these? Explore quizzes on Quiz Arena.</p>
        <a class="hvco-button" href="/" data-cta="questions">
          Browse quizzes
        </a>
      </div>
    `;
    attachCtaTracking(container, analytics);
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
          <span class="hvco-logo" aria-hidden="true">QA</span>
          <span>Quiz Arena</span>
        </a>
        <span class="hvco-kicker">A practical guide for 100L students</span>
        <h1>5 MIND BLOWING STEPS TO YOUR 100L ACADEMIC COMEBACK REVEALED, EVEN IF YOU SLEPT THROUGH CLASS (NO. 3 WILL SHOCK YOU TO SLEEP)</h1>
        <p class="hvco-subtitle">A step-by-step guide for 100L students who missed lectures, don't understand their lecturers, or feel behind. Quick enough to read between lectures.</p>
      </header>

      <section class="hvco-steps" aria-label="Five steps to an academic comeback">
        ${STEPS.map((step, index) => `
          <article class="hvco-step" data-step="${index + 1}">
            <div class="hvco-step-number" aria-hidden="true">${index + 1}</div>
            <div>
              <span class="hvco-step-label">Step ${index + 1}</span>
              <h2>${step.problem}</h2>
              <p>${step.fix}</p>
              ${index === 4 ? `
                <section class="hvco-brainstorm" aria-labelledby="hvcoBrainstormTitle">
                  <h3 id="hvcoBrainstormTitle">Brainstorm these first</h3>
                  <p>Choose an answer to see how you did.</p>
                  <div id="hvcoQuestion" class="hvco-question"></div>
                </section>
                <p class="hvco-disclaimer"><em>Quiz Arena has spent two years learning how UNIMED lecturers set their questions, and updates its quizzes after every test from what students tell us they saw. The questions follow the same style and essence, but they are not the exact exam questions.</em></p>
              ` : ""}
            </div>
          </article>
        `).join("")}
      </section>

      <section id="hvcoBottom" class="hvco-bottom" aria-label="Browse Quiz Arena quizzes">
        <p>Want more quizzes like these? Browse Quiz Arena quizzes.</p>
        <a class="hvco-button" href="/" data-cta="main">
          Browse quizzes
        </a>
      </section>
      <footer class="hvco-footer"><span class="hvco-logo" aria-hidden="true">QA</span><span>Quiz Arena</span></footer>
    </main>
    <div class="hvco-sticky-cta">
      <a class="hvco-button" href="/" data-cta="sticky">
        Browse quizzes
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
