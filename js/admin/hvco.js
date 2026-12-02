import { auth, db } from "../firebase/config.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const REPORT_DAYS = 14;
const ACCOUNT_TARGET = 26;
const BUYER_TARGET = 8;
const REVENUE_TARGET = 6000;
const REFERRAL_SOURCES = ["linkedin", "whatsapp", "tiktok", "google"];
const QUESTION_LABELS = {
  q1: "Q1 · Idiom meaning",
  q2: "Q2 · RNA type",
  q3: "Q3 · Balance the equation",
};

function dateKey(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function dateOffset(dateString, days) {
  const [year, month, day] = dateString.split("-").map(Number);
  return dateKey(new Date(Date.UTC(year, month - 1, day + days, 12)));
}

function lagosDayStart(dateString) {
  const [year, month, day] = dateString.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) - 60 * 60 * 1000);
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString("en-NG");
}

function formatNaira(value) {
  return `₦${formatNumber(value)}`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function setText(root, selector, text) {
  const element = root.querySelector(selector);
  if (element) element.textContent = text;
}

function renderMetric(label, id, note = "") {
  return `
    <article class="hvco-metric">
      <span>${label}</span>
      <strong id="${id}">—</strong>
      ${note ? `<small>${note}</small>` : ""}
    </article>
  `;
}

function renderTable(headers, rows, emptyMessage) {
  if (!rows.length) return `<p class="hvco-empty">${escapeHtml(emptyMessage)}</p>`;
  return `
    <div class="hvco-table-scroll">
      <table class="hvco-table">
        <thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead>
        <tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</tbody>
      </table>
    </div>
  `;
}

function renderLineGraph(container, labels, series, accessibleLabel) {
  const width = 1000;
  const height = 420;
  const left = 72;
  const right = 18;
  const top = 18;
  const bottom = 40;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const maximum = Math.max(1, ...series.flatMap((item) => item.values));
  const step = Math.pow(10, Math.floor(Math.log10(maximum)));
  const yMaximum = Math.ceil(maximum / step) * step;
  const svgNs = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", accessibleLabel);
  svg.classList.add("hvco-graph-svg");

  const add = (name, attributes, text = "") => {
    const element = document.createElementNS(svgNs, name);
    Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, value));
    if (text) element.textContent = text;
    svg.append(element);
    return element;
  };

  for (let tick = 0; tick <= 4; tick += 1) {
    const y = top + (plotHeight * tick) / 4;
    const value = yMaximum * (1 - tick / 4);
    add("line", {
      x1: left, y1: y, x2: width - right, y2: y, class: "hvco-graph-gridline",
    });
    add("text", {
      x: left - 10, y: y + 4, "text-anchor": "end", class: "hvco-graph-tick",
    }, formatNumber(value));
  }

  labels.forEach((label, index) => {
    const x = left + (labels.length === 1 ? plotWidth / 2 : (index / (labels.length - 1)) * plotWidth);
    add("text", {
      x, y: height - 12, "text-anchor": "middle", class: "hvco-graph-day",
    }, label);
  });

  series.forEach((item, seriesIndex) => {
    const points = item.values.map((value, index) => {
      const x = left + (labels.length === 1 ? plotWidth / 2 : (index / (labels.length - 1)) * plotWidth);
      const y = top + plotHeight * (1 - value / yMaximum);
      return { x, y, value, label: labels[index] };
    });
    add("polyline", {
      points: points.map(({ x, y }) => `${x},${y}`).join(" "),
      class: `hvco-graph-line hvco-graph-line-${seriesIndex + 1}`,
    });
    points.forEach(({ x, y, value, label }) => {
      const circle = add("circle", {
        cx: x, cy: y, r: 5, class: `hvco-graph-point hvco-graph-point-${seriesIndex + 1}`,
      });
      const title = document.createElementNS(svgNs, "title");
      title.textContent = `${label}: ${formatNumber(value)}`;
      circle.append(title);
    });
  });

  container.replaceChildren(svg);
}

async function getDayOne(config) {
  if (config.day1Override) return config.day1Override;
  if (config.firstPageViewDate) return config.firstPageViewDate;
  const firstView = await getDocs(query(
    collection(db, "hvco_events"),
    where("eventType", "==", "page_view"),
    orderBy("createdAt", "asc"),
    limit(1),
  ));
  const createdAt = firstView.docs[0]?.data().createdAt?.toDate?.();
  return createdAt ? dateKey(createdAt) : null;
}

function getStageData(stats) {
  const funnel = stats.funnel || {};
  return [
    ["Visitors", Number(stats.uniqueVisitors || 0)],
    ["Reached Step 1", Number(funnel.step1 || 0)],
    ["Reached Step 2", Number(funnel.step2 || 0)],
    ["Reached Step 3", Number(funnel.step3 || 0)],
    ["Reached Step 4", Number(funnel.step4 || 0)],
    ["Reached Step 5", Number(funnel.step5 || 0)],
    ["Reached bottom", Number(funnel.bottom || 0)],
    ["Clicked a CTA", Number(funnel.ctaVisitors || 0)],
  ];
}

function fillFunnel(root, stats) {
  const stages = getStageData(stats);
  const firstCount = stages[0][1];
  root.querySelector("#hvcoFunnel").innerHTML = stages.map(([label, count], index) => {
    const priorCount = index === 0 ? firstCount : stages[index - 1][1];
    const drop = index === 0 ? 0 : Math.max(0, priorCount - count);
    const dropPercent = priorCount > 0 && index > 0
      ? `${Math.round((drop / priorCount) * 100)}%`
      : "—";
    const conversion = firstCount > 0 ? `${Math.round((count / firstCount) * 100)}%` : "—";
    return `
      <div class="hvco-funnel-stage">
        <span>${escapeHtml(label)}</span>
        <strong>${formatNumber(count)}</strong>
        <small>${conversion} of visitors${index ? ` · ${dropPercent} drop-off` : ""}</small>
      </div>
    `;
  }).join("");
}

function fillSources(root, stats) {
  const sources = stats.sources || {};
  const sourceNames = ["class", "main", "tiktok", "linkedin", "status", "direct"];
  const rows = sourceNames.map((source) => {
    const record = sources[source] || {};
    const sourceLabel = source === "main"
      ? "WhatsApp"
      : source === "direct"
        ? "Direct / no src"
        : source;
    return [
      escapeHtml(sourceLabel),
      formatNumber(record.visitors),
      formatNumber(record.pageViews),
      formatNumber(record.ctaClicks),
      `${Number(record.visitors ? (record.ctaClicks || 0) / record.visitors * 100 : 0).toFixed(1)}%`,
    ];
  });
  root.querySelector("#hvcoSourceTable").innerHTML = renderTable(
    ["Source", "Visitors", "Page views", "CTA clicks", "Clicks / visitors"],
    rows,
    "No source activity for this day yet.",
  );
}

function fillGroups(root, stats) {
  const groups = Object.values(stats.groups || {})
    .sort((a, b) => Number(b.visitors || 0) - Number(a.visitors || 0)
      || Number(b.ctaClicks || 0) - Number(a.ctaClicks || 0));
  const rows = groups.map((group, index) => [
    String(index + 1),
    escapeHtml(group.name || "Unnamed group"),
    formatNumber(group.visitors),
    formatNumber(group.ctaClicks),
  ]);
  root.querySelector("#hvcoGroupTable").innerHTML = renderTable(
    ["Rank", "Class group", "Visitors", "CTA clicks"],
    rows,
    "No class-group visits have been recorded for this day.",
  );
}

function fillQuestions(root, stats) {
  const questionStats = stats.questions || {};
  const rows = Object.entries(QUESTION_LABELS).map(([id, label]) => {
    const question = questionStats[id] || {};
    const attempts = Number(question.attempts || 0);
    const options = question.options || {};
    const distribution = ["A", "B", "C", "D"]
      .map((option) => `${option}: ${formatNumber(options[option] || 0)}`)
      .join(" · ");
    const correctShare = attempts > 0
      ? `${((Number(question.correct || 0) / attempts) * 100).toFixed(1)}%`
      : "—";
    return [escapeHtml(label), formatNumber(attempts), distribution, correctShare];
  });
  root.querySelector("#hvcoQuestionTable").innerHTML = renderTable(
    ["Sample question", "Attempts", "Option distribution", "Got it right"],
    rows,
    "No question attempts recorded for this day yet.",
  );
}

function fillCampaignCards(root, campaignDays, dayIndex) {
  const day = campaignDays[dayIndex] || {
    accounts: 0, buyers: 0, revenue: 0, referrals: {},
  };
  const metrics = [
    ["New accounts", day.accounts, ACCOUNT_TARGET, "accounts"],
    ["New paying users", day.buyers, BUYER_TARGET, "buyers"],
    ["Verified revenue", day.revenue, REVENUE_TARGET, "revenue"],
  ];
  root.querySelector("#hvcoCampaignMetrics").innerHTML = metrics.map(([label, value, target, type]) => {
    const progress = target > 0 ? Math.min(100, (value / target) * 100) : 0;
    const formattedValue = type === "revenue" ? formatNaira(value) : formatNumber(value);
    const formattedTarget = type === "revenue" ? formatNaira(target) : formatNumber(target);
    return `
      <article class="hvco-pace-card">
        <span>${label} · Day ${dayIndex + 1}</span>
        <strong>${formattedValue}</strong>
        <small>Target: ${formattedTarget} per day</small>
        <div class="hvco-progress-track" aria-label="${progress.toFixed(0)} percent of target">
          <span style="width:${progress}%"></span>
        </div>
        <small>${progress.toFixed(0)}% of daily target</small>
      </article>
    `;
  }).join("");

  const referralRows = [...REFERRAL_SOURCES, "other"].map((source) => [
    escapeHtml(source === "other" ? "Other / not recorded" : source),
    formatNumber(day.referrals[source] || 0),
  ]);
  root.querySelector("#hvcoReferralTable").innerHTML = renderTable(
    ["How did you hear about us?", "New accounts"],
    referralRows,
    "No account sign-ups recorded for this day.",
  );

  root.querySelector("#hvcoCampaignTable").innerHTML = renderTable(
    ["Day", "New accounts / 26", "New paying users / 8", "Revenue / ₦6,000"],
    campaignDays.map((row, index) => [
      `Day ${index + 1}`,
      `${formatNumber(row.accounts)} / ${ACCOUNT_TARGET}`,
      `${formatNumber(row.buyers)} / ${BUYER_TARGET}`,
      `${formatNaira(row.revenue)} / ${formatNaira(REVENUE_TARGET)}`,
    ]),
    "Campaign data will appear once Day 1 is set.",
  );
}

function fillManualForm(root, manualCounts, dayIndex) {
  const selected = manualCounts[dayIndex] || {};
  root.querySelector("#hvcoMainGroupCount").value = selected.mainGroupMembers ?? "";
  root.querySelector("#hvcoBrainstormGroupCount").value =
    selected.brainstormingGroupMembers ?? "";
}

function fillDailyGraph(root, statsByDay) {
  const labels = statsByDay.map((_, index) => `D${index + 1}`);
  renderLineGraph(
    root.querySelector("#hvcoVisitorsGraph"),
    labels,
    [
      { name: "Unique visitors", values: statsByDay.map((stats) => Number(stats.uniqueVisitors || 0)) },
      { name: "CTA clicks", values: statsByDay.map((stats) => Number(stats.ctaClicks || 0)) },
    ],
    "Daily unique visitors and CTA clicks from Day 1 to Day 14",
  );
  const legend = root.querySelector("#hvcoVisitorsLegend");
  legend.innerHTML = `
    <span><i class="hvco-legend-dot"></i> Unique visitors</span>
    <span><i class="hvco-legend-dot hvco-legend-dot-secondary"></i> CTA clicks</span>
  `;
}

function fillManualGraph(root, manualByDay) {
  renderLineGraph(
    root.querySelector("#hvcoManualGraph"),
    manualByDay.map((_, index) => `D${index + 1}`),
    [
      { name: "Main group", values: manualByDay.map((counts) => Number(counts.mainGroupMembers || 0)) },
      { name: "Brainstorming group", values: manualByDay.map((counts) => Number(counts.brainstormingGroupMembers || 0)) },
    ],
    "Manual daily member counts for the main and brainstorming WhatsApp groups",
  );
  root.querySelector("#hvcoManualLegend").innerHTML = `
    <span><i class="hvco-legend-dot"></i> Main group</span>
    <span><i class="hvco-legend-dot hvco-legend-dot-secondary"></i> Brainstorming group</span>
  `;
}

function renderPage(root) {
  root.innerHTML = `
    <div class="hvco-admin">
      <header class="hvco-admin-heading">
        <div>
          <span class="hvco-admin-kicker">Campaign analytics</span>
          <h1>HVCO · Academic Comeback</h1>
          <p>Anonymous landing-page engagement, quiz responses and campaign pace.</p>
        </div>
        <button id="hvcoRefresh" class="admin-refresh-btn" type="button">↻ Refresh data</button>
      </header>

      <section class="admin-card hvco-admin-card">
        <div class="hvco-controls">
          <label>
            Day 1 start-date override
            <input id="hvcoDay1Override" type="date">
          </label>
          <button id="hvcoSaveDay1" class="admin-refresh-btn" type="button">Save Day 1</button>
          <label>
            Filter by day
            <select id="hvcoDayFilter" disabled></select>
          </label>
        </div>
        <p id="hvcoStatus" class="hvco-status" role="status">Finding the first page-view day…</p>
      </section>

      <section class="admin-card hvco-admin-card">
        <h2 id="hvcoSelectedDayTitle">Day — overview</h2>
        <div class="hvco-metrics">
          ${renderMetric("Unique visitors", "hvcoUniqueVisitors")}
          ${renderMetric("Page views", "hvcoPageViews")}
          ${renderMetric("CTA clicks", "hvcoCtaClicks")}
          ${renderMetric("CTA click rate", "hvcoCtaRate", "Total clicks ÷ unique visitors")}
          ${renderMetric("Average time on page", "hvcoAverageTime")}
          ${renderMetric("Average scroll depth", "hvcoAverageScroll")}
        </div>
      </section>

      <section class="admin-card hvco-admin-card">
        <h2>Visitor funnel · <span id="hvcoFunnelDay">Day —</span></h2>
        <div id="hvcoFunnel" class="hvco-funnel"></div>
      </section>

      <section class="admin-card hvco-admin-card">
        <h2>Visitors and CTA clicks by day</h2>
        <p>Day 1 through Day 14. X-axis labels use campaign day numbers, not calendar dates.</p>
        <p class="hvco-mobile-hint">Swipe the graph sideways on phones to inspect all days.</p>
        <div id="hvcoVisitorsGraph" class="hvco-graph"></div>
        <div id="hvcoVisitorsLegend" class="hvco-legend"></div>
      </section>

      <div class="hvco-two-column">
        <section class="admin-card hvco-admin-card">
          <h2>Traffic source · <span class="hvco-selected-day-label">Day —</span></h2>
          <div id="hvcoSourceTable"></div>
        </section>
        <section class="admin-card hvco-admin-card">
          <h2>Class groups · <span class="hvco-selected-day-label">Day —</span></h2>
          <div id="hvcoGroupTable"></div>
        </section>
      </div>

      <section class="admin-card hvco-admin-card">
        <h2>Sample-question responses · <span class="hvco-selected-day-label">Day —</span></h2>
        <div id="hvcoQuestionTable"></div>
      </section>

      <section class="admin-card hvco-admin-card">
        <div class="hvco-section-heading">
          <div>
            <h2>Campaign pace · <span class="hvco-selected-day-label">Day —</span></h2>
            <p>Verified account and payment records compared with daily targets.</p>
          </div>
        </div>
        <div id="hvcoCampaignMetrics" class="hvco-pace-grid"></div>
        <div class="hvco-two-column hvco-campaign-detail">
          <div>
            <h3>New accounts by sign-up referral</h3>
            <div id="hvcoReferralTable"></div>
          </div>
          <div>
            <h3>Day-by-day target check</h3>
            <div id="hvcoCampaignTable"></div>
          </div>
        </div>
      </section>

      <section class="admin-card hvco-admin-card">
        <div class="hvco-section-heading">
          <div>
            <h2>WhatsApp group member counts</h2>
            <p>Manual daily entries, because WhatsApp does not provide a group-member API here.</p>
          </div>
        </div>
        <form id="hvcoManualForm" class="hvco-manual-form">
          <label>Main group members<input id="hvcoMainGroupCount" type="number" min="0" max="1000000" step="1" required></label>
          <label>Brainstorming group members<input id="hvcoBrainstormGroupCount" type="number" min="0" max="1000000" step="1" required></label>
          <button class="admin-refresh-btn" type="submit">Save counts for <span id="hvcoManualDay">Day —</span></button>
        </form>
        <p class="hvco-mobile-hint">Swipe the graph sideways on phones to inspect all days.</p>
        <div id="hvcoManualGraph" class="hvco-graph"></div>
        <div id="hvcoManualLegend" class="hvco-legend"></div>
      </section>
    </div>
  `;
}

async function loadCampaignData(day1Date) {
  const endDate = dateOffset(day1Date, REPORT_DAYS);
  const start = lagosDayStart(day1Date);
  const end = lagosDayStart(endDate);
  const usersQuery = query(
    collection(db, "users"),
    where("createdAt", ">=", Timestamp.fromDate(start)),
    where("createdAt", "<", Timestamp.fromDate(end)),
  );
  const transactionsQuery = query(
    collection(db, "flutterwaveTransactions"),
    where("processedAt", ">=", Timestamp.fromDate(start)),
    where("processedAt", "<", Timestamp.fromDate(end)),
  );

  const [usersSnapshot, transactionsSnapshot] = await Promise.all([
    getDocs(usersQuery),
    getDocs(transactionsQuery),
  ]);

  const days = Array.from({ length: REPORT_DAYS }, () => ({
    accounts: 0,
    buyers: 0,
    revenue: 0,
    referrals: {},
  }));
  usersSnapshot.docs.forEach((userDoc) => {
    const data = userDoc.data();
    if (data.role !== "student" || !data.createdAt?.toDate) return;
    const index = Math.floor((lagosDayStart(dateKey(data.createdAt.toDate())) - start) / DAY_MS);
    if (index < 0 || index >= REPORT_DAYS) return;
    const day = days[index];
    day.accounts += 1;
    const referral = REFERRAL_SOURCES.includes(data.referralSource)
      ? data.referralSource
      : "other";
    day.referrals[referral] = (day.referrals[referral] || 0) + 1;
  });

  const dayByKey = new Map(days.map((day, index) => [dateOffset(day1Date, index), day]));
  const payerUidsMissingMarker = new Set();
  transactionsSnapshot.docs.forEach((transactionDoc) => {
    const data = transactionDoc.data();
    if (!data.processedAt?.toDate) return;
    const day = dayByKey.get(dateKey(data.processedAt.toDate()));
    if (!day) return;
    day.revenue += Number(data.amount || 0);
    if (data.isFirstPurchase === true) {
      day.buyers += 1;
    } else if (data.isFirstPurchase === undefined && data.userId) {
      payerUidsMissingMarker.add(data.userId);
    }
  });

  if (payerUidsMissingMarker.size) {
    const legacyTransactions = await Promise.all([...payerUidsMissingMarker].map(async (userId) => {
      const snapshot = await getDocs(query(
        collection(db, "flutterwaveTransactions"),
        where("userId", "==", userId),
      ));
      const first = snapshot.docs
        .map((transactionDoc) => transactionDoc.data())
        .filter((data) => data.processedAt?.toDate)
        .sort((a, b) => a.processedAt.toMillis() - b.processedAt.toMillis())[0];
      return first ? { userId, first } : null;
    }));

    legacyTransactions.filter(Boolean).forEach(({ first }) => {
      const day = dayByKey.get(dateKey(first.processedAt.toDate()));
      if (day) day.buyers += 1;
    });
  }

  return days;
}

async function loadAllDays(day1Date) {
  const dates = Array.from(
    { length: REPORT_DAYS },
    (_, index) => dateOffset(day1Date, index),
  );
  const [statsDocs, manualDocs] = await Promise.all([
    Promise.all(dates.map((date) => getDoc(doc(db, "hvco_stats", date)))),
    Promise.all(dates.map((date) => getDoc(doc(db, "hvco_manual_counts", date)))),
  ]);
  return {
    dates,
    stats: statsDocs.map((snapshot) => snapshot.exists() ? snapshot.data() : {}),
    manual: manualDocs.map((snapshot) => snapshot.exists() ? snapshot.data() : {}),
  };
}

export async function renderHvcoDashboard(content) {
  renderPage(content);
  const selectedDay = content.querySelector("#hvcoDayFilter");
  const status = content.querySelector("#hvcoStatus");
  let day1Date = null;
  let statsByDay = [];
  let manualByDay = [];
  let campaignByDay = [];
  let loadId = 0;
  let analyticsLoaded = false;
  let campaignLoaded = false;

  const populateDayFilter = () => {
    selectedDay.innerHTML = Array.from({ length: REPORT_DAYS }, (_, index) =>
      `<option value="${index + 1}">Day ${index + 1}</option>`,
    ).join("");
    selectedDay.disabled = !day1Date;
    if (!day1Date) return;
    const elapsedDays = Math.floor(
      (lagosDayStart(dateKey(new Date())) - lagosDayStart(day1Date)) / DAY_MS,
    );
    selectedDay.value = String(Math.max(1, Math.min(REPORT_DAYS, elapsedDays + 1)));
  };

  const refresh = async (force = false) => {
    if (!day1Date) return;
    const currentLoad = ++loadId;
    status.textContent = "Loading campaign analytics…";
    try {
      const [allDays, campaign] = await Promise.all([
        force || !analyticsLoaded
          ? loadAllDays(day1Date)
          : Promise.resolve({ stats: statsByDay, manual: manualByDay }),
        force || !campaignLoaded
          ? loadCampaignData(day1Date)
          : Promise.resolve(campaignByDay),
      ]);
      if (currentLoad !== loadId || !content.isConnected) return;
      statsByDay = allDays.stats;
      manualByDay = allDays.manual;
      campaignByDay = campaign;
      analyticsLoaded = true;
      campaignLoaded = true;
      const dayIndex = Number(selectedDay.value) - 1;
      const stats = statsByDay[dayIndex] || {};
      const visitors = Number(stats.uniqueVisitors || 0);
      const clicks = Number(stats.ctaClicks || 0);
      const pageViews = Number(stats.pageViews || 0);
      setText(content, "#hvcoSelectedDayTitle", `Day ${dayIndex + 1} overview`);
      content.querySelectorAll(".hvco-selected-day-label").forEach((label) => {
        label.textContent = `Day ${dayIndex + 1}`;
      });
      setText(content, "#hvcoFunnelDay", `Day ${dayIndex + 1}`);
      setText(content, "#hvcoUniqueVisitors", formatNumber(visitors));
      setText(content, "#hvcoPageViews", formatNumber(pageViews));
      setText(content, "#hvcoCtaClicks", formatNumber(clicks));
      setText(content, "#hvcoCtaRate", `${visitors ? ((clicks / visitors) * 100).toFixed(1) : "0.0"}%`);
      setText(content, "#hvcoAverageTime", stats.timeOnPageEvents
        ? `${(Number(stats.timeOnPageSeconds || 0) / Number(stats.timeOnPageEvents)).toFixed(1)} sec`
        : "0 sec");
      setText(content, "#hvcoAverageScroll", pageViews
        ? `${(Number(stats.scrollDepthTotal || 0) / pageViews).toFixed(1)}%`
        : "0%");

      fillFunnel(content, stats);
      fillSources(content, stats);
      fillGroups(content, stats);
      fillQuestions(content, stats);
      fillDailyGraph(content, statsByDay);
      fillManualGraph(content, manualByDay);
      fillCampaignCards(content, campaignByDay, dayIndex);
      fillManualForm(content, manualByDay, dayIndex);
      setText(content, "#hvcoManualDay", `Day ${dayIndex + 1}`);
      status.textContent = `Showing Day ${dayIndex + 1} of 14. Override Day 1 above if needed.`;
    } catch (error) {
      console.error("Could not load HVCO campaign analytics:", error);
      status.textContent = "Analytics could not be loaded. Check access and try refreshing.";
    }
  };

  try {
    const configSnapshot = await getDoc(doc(db, "hvco_config", "settings"));
    const config = configSnapshot.exists() ? configSnapshot.data() : {};
    let dayOneDetectionFailed = false;
    try {
      day1Date = await getDayOne(config);
    } catch (error) {
      dayOneDetectionFailed = true;
      console.error("Could not detect the first HVCO page-view date:", error);
    }
    const dateInput = content.querySelector("#hvcoDay1Override");
    dateInput.value = config.day1Override || day1Date || "";
    populateDayFilter();
    selectedDay.addEventListener("change", () => refresh());
    content.querySelector("#hvcoRefresh").addEventListener("click", () => refresh(true));

    content.querySelector("#hvcoSaveDay1").addEventListener("click", async () => {
      const override = dateInput.value;
      if (override && !/^\d{4}-\d{2}-\d{2}$/.test(override)) {
        status.textContent = "Enter a valid Day 1 date.";
        return;
      }
      try {
        await setDoc(doc(db, "hvco_config", "settings"), {
          day1Override: override || null,
          updatedAt: serverTimestamp(),
          updatedBy: auth.currentUser.uid,
        }, { merge: true });
        day1Date = override || await getDayOne({
          firstPageViewDate: config.firstPageViewDate,
        });
        if (!day1Date) {
          populateDayFilter();
          status.textContent = "No page views yet. Set a Day 1 override to prepare the dashboard.";
          return;
        }
        analyticsLoaded = false;
        campaignLoaded = false;
        populateDayFilter();
        selectedDay.value = "1";
        await refresh(true);
      } catch (error) {
        console.error("Could not save the HVCO Day 1 override:", error);
        status.textContent = "Could not save the Day 1 override.";
      }
    });

    content.querySelector("#hvcoManualForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!day1Date) {
        status.textContent = "Set a Day 1 date before saving group counts.";
        return;
      }
      const dayIndex = Number(selectedDay.value) - 1;
      const date = dateOffset(day1Date, dayIndex);
      const mainGroupMembers = Number(content.querySelector("#hvcoMainGroupCount").value);
      const brainstormingGroupMembers = Number(
        content.querySelector("#hvcoBrainstormGroupCount").value,
      );
      if (
        !Number.isInteger(mainGroupMembers) || mainGroupMembers < 0 ||
        !Number.isInteger(brainstormingGroupMembers) || brainstormingGroupMembers < 0
      ) {
        status.textContent = "Enter whole, non-negative WhatsApp member counts.";
        return;
      }
      try {
        await setDoc(doc(db, "hvco_manual_counts", date), {
          mainGroupMembers,
          brainstormingGroupMembers,
          updatedAt: serverTimestamp(),
          updatedBy: auth.currentUser.uid,
        });
        manualByDay[dayIndex] = { mainGroupMembers, brainstormingGroupMembers };
        analyticsLoaded = true;
        status.textContent = `WhatsApp member counts saved for Day ${dayIndex + 1}.`;
        await refresh();
      } catch (error) {
        console.error("Could not save HVCO WhatsApp counts:", error);
        status.textContent = "Could not save WhatsApp counts.";
      }
    });
    if (!day1Date) {
      status.textContent = dayOneDetectionFailed
        ? "Could not detect Day 1 automatically. Set a Day 1 override below; also verify the Firestore indexes and admin access are deployed."
        : "No page views yet. Set a Day 1 override to prepare the dashboard.";
      return;
    }
    await refresh(true);
  } catch (error) {
    console.error("Could not initialize HVCO analytics:", error);
    const errorCode = typeof error?.code === "string" ? ` (${error.code})` : "";
    status.textContent = `HVCO setup failed${errorCode}. Check admin access and deployed Firestore rules.`;
  }
}
