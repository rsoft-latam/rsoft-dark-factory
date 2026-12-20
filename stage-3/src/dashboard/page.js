// The operations dashboard. Reads GET /summary and GET /exposures with the ops token and shows
// them. The token is kept in this module only: never in an address, never in storage.

const ROWS = 50;
/** The whole fleet is gone through in pages of 500, at most this many, one after another. */
const PAGES = 20;
const PAGE = 500;
/** What to fix first starts with a few rows. */
const URGENT_ROWS = 5;
const PATIENCE_MS = 15_000;

const byId = (id) => document.getElementById(id);
const byTestId = (id) => document.querySelector(`[data-testid="${id}"]`);

const tokenField = byId("token");
const ecosystemField = byId("ecosystem");
const fleet = byId("fleet");
const rows = byId("exposures");
const ecosystems = [...ecosystemField.options].map((option) => option.value).filter((name) => name !== "");

/** The token of the last opening, and null while the fleet is closed. */
let openToken = null;
/** What the page shows: the ecosystem it was read for, and when. */
let shown = null;
/** The reading under way. A newer one takes its place, so a late answer is never shown. */
let reading = null;
let readingToken = null;

// ---- reading -----------------------------------------------------------------------------

class NotOps extends Error {}

/** A GET with the token. Throws `NotOps` when the service refuses the token. */
async function read(path, token, signal) {
  let headers;
  try {
    headers = new Headers({ Authorization: `Bearer ${token}` });
  } catch {
    throw new NotOps("unknown"); // characters that no header, and so no token, can carry
  }
  const response = await fetch(path, { headers, signal, cache: "no-store", credentials: "omit" });
  if (response.status === 401) throw new NotOps("unknown");
  if (response.status === 403) throw new NotOps("other");
  if (!response.ok) throw new Error(`the service answered ${response.status}`);
  return response.json();
}

async function readFleet(token, { opening = false, choosing = false } = {}) {
  reading?.abort();
  const mine = new AbortController();
  reading = mine;
  readingToken = token;
  const ecosystem = ecosystemField.value;
  const signal = AbortSignal.any([mine.signal, AbortSignal.timeout(PATIENCE_MS)]);
  if (opening) {
    close();
    byId("welcome").hidden = true;
  }
  if (shown && shown.ecosystem !== ecosystem) showRows([], 0); // never rows of another choice
  showBusy(true);
  try {
    const query = new URLSearchParams({ limit: String(ROWS) });
    if (ecosystem !== "") query.set("ecosystem", ecosystem);
    const [summary, page] = await Promise.all([
      read("/summary", token, signal),
      read(`/exposures?${query}`, token, signal),
    ]);
    if (reading !== mine) return;
    openToken = token;
    showFleet(summary, page, ecosystem);
    if (choosing && JSON.stringify(summary) === whole.summary) return; // the same fleet as before
    readWhole(summary, token);
  } catch (error) {
    if (reading !== mine) return;
    if (error instanceof NotOps) showRefused(error.message, token);
    else showUnreachable(ecosystem);
  } finally {
    if (reading === mine) {
      reading = null;
      showBusy(false);
    }
  }
}

/**
 * What only the whole fleet tells: how many exposures each ecosystem has, and which to fix first.
 * The list shows the beginning of the fleet only, and the summary does not tell ecosystems apart.
 */
const whole = { search: null, summary: "", counts: null, urgent: [], searched: 0, all: true, expanded: false };

async function readWhole(summary, token) {
  whole.search?.abort();
  const mine = new AbortController();
  Object.assign(whole, { search: mine, summary: JSON.stringify(summary), expanded: false });
  const counts = Object.fromEntries(ecosystems.map((name) => [name, { open: 0, exploited: 0, overdue: 0 }]));
  const urgent = [];
  let searched = 0;
  let more = summary.open_exposures > 0;
  try {
    for (let page = 0, after = null; more && page < PAGES; page++) {
      const query = new URLSearchParams({ limit: String(PAGE) });
      if (after !== null) query.set("after", after);
      const signal = AbortSignal.any([mine.signal, AbortSignal.timeout(PATIENCE_MS)]);
      const { exposures, has_more } = await read(`/exposures?${query}`, token, signal);
      if (whole.search !== mine) return;
      for (const one of exposures) {
        const count = counts[one.ecosystem];
        count.open += 1;
        count.exploited += Number(one.exploited);
        count.overdue += Number(one.overdue);
        if (one.exploited || one.overdue) urgent.push(one);
      }
      searched += exposures.length;
      more = has_more;
      const last = exposures.at(-1);
      after = last && `${last.deployment_id}/${last.advisory_id}`;
    }
    // Exploited before overdue, then the earliest fix-by day.
    urgent.sort((a, b) => Number(b.exploited) - Number(a.exploited) || a.fix_by - b.fix_by);
    Object.assign(whole, { counts, urgent, searched, all: !more, day: summary.day });
    showWhole();
  } catch (error) {
    if (whole.search !== mine) return;
    if (error instanceof NotOps) return showRefused(error.message, token);
    Object.assign(whole, { summary: "", counts: null, urgent: [] }); // not the counts of an older reading
    showWhole();
    byId("counts-note").textContent = "Could not be counted. Refresh to try again.";
  }
}

// ---- showing -----------------------------------------------------------------------------

/** Puts everything that was read out of the page, not only out of sight. */
function close() {
  openToken = null;
  shown = null;
  fleet.hidden = true;
  document.body.classList.remove("is-open");
  rows.replaceChildren();
  whole.search?.abort();
  Object.assign(whole, { search: null, summary: "", counts: null, urgent: [] });
  showWhole();
  for (const name of ["day", "open-exposures", "overdue", "exploited-open", "risk"]) {
    byTestId(`summary-${name}`).textContent = "";
  }
  showMessage("token-error", "");
  showMessage("unreachable", "");
}

function showMessage(id, text) {
  byId(id).textContent = text;
  byId(id).hidden = text === "";
  if (id === "token-error") tokenField.setAttribute("aria-invalid", String(text !== ""));
}

function showBusy(busy) {
  document.body.setAttribute("aria-busy", String(busy));
  byId("loading").hidden = !busy || shown !== null;
  const when = shown && `Read at ${shown.at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}.`;
  byId("progress").textContent = busy ? "Reading the fleet…" : (when ?? "");
}

function showRefused(why, token) {
  const wasOpen = openToken !== null;
  close();
  let text = "This is not the ops token. The service does not know it: check that all of it was copied.";
  if (token.trim() === "") text = "Enter the ops token to open the fleet.";
  else if (why === "other") text = "This is not the ops token. It belongs to a team, the feed or the scanner, and the dashboard opens with the ops token only.";
  else if (wasOpen) text = "The ops token no longer works, so the fleet was closed. Enter the new token and open the fleet again.";
  showMessage("token-error", text);
  tokenField.focus();
}

function showUnreachable(ecosystem) {
  const kept = shown !== null && shown.ecosystem === ecosystem;
  if (shown !== null && !kept) {
    byId("empty").hidden = true;
    byId("list-note").textContent = "could not be read for this ecosystem";
    shown = { ...shown, ecosystem: null };
  }
  showMessage("unreachable", shown === null
    ? "The service did not answer, so the fleet could not be read. Try again in a moment."
    : "The service did not answer. The numbers below are from the last reading and may be old. Refresh to try again.");
}

function showFleet(summary, page, ecosystem) {
  shown = { ecosystem, at: new Date() };
  showMessage("token-error", "");
  showMessage("unreachable", "");

  byTestId("summary-day").textContent = String(summary.day);
  byTestId("summary-open-exposures").textContent = String(summary.open_exposures);
  byTestId("summary-overdue").textContent = String(summary.overdue);
  byTestId("summary-exploited-open").textContent = String(summary.exploited_open);
  byTestId("summary-risk").textContent = String(summary.risk);
  byId("figure-exploited").classList.toggle("is-zero", summary.exploited_open === 0);
  byId("figure-overdue").classList.toggle("is-zero", summary.overdue === 0);
  byId("verdict").textContent = verdict(summary);

  showRows(page.exposures, summary.day);
  byId("list-note").textContent = note(page, summary, ecosystem);
  byId("empty").hidden = page.exposures.length > 0;
  if (page.exposures.length === 0) showEmpty(summary, ecosystem);
  fleet.hidden = false;
  document.body.classList.add("is-open");
}

/** The counts of each ecosystem and what to fix first, both for the chosen ecosystem. */
function showWhole() {
  const { counts, searched, all } = whole;
  byId("counts").replaceChildren(...ecosystems.map((name) => tile(name, counts?.[name])));
  byId("counts-note").textContent = counts === null ? "Counting…"
    : all ? "" : `Partial: counted in the first ${searched} exposures, by deployment`;
  showUrgent();
}

/** An ecosystem with its counts. Pressing it chooses the ecosystem, pressing it again all of them. */
function tile(name, count) {
  const chosen = ecosystemField.value === name;
  const line = (state, number) => element("span", { class: `state ${number > 0 ? `state-${state}` : "state-open"}` },
    element("span", { class: `mark mark-${state}`, "aria-hidden": "true" }), `${number} ${state}`);
  const button = element("button", { type: "button", class: "tile", "aria-pressed": String(chosen), "data-ecosystem": name },
    element("span", { class: "tile-name code" }, name), " ",
    element("span", { class: "tile-open" }, count ? `${count.open} open` : "…"), " ",
    ...(count ? [line("exploited", count.exploited), " ", line("overdue", count.overdue)] : []));
  button.addEventListener("click", () => choose(chosen ? "" : name));
  return button;
}

function showUrgent() {
  const { counts, urgent, searched, all, expanded, day } = whole;
  byId("urgent").hidden = urgent.length === 0;
  const ecosystem = ecosystemField.value;
  const found = ecosystem === "" ? urgent : urgent.filter((one) => one.ecosystem === ecosystem);
  const few = expanded ? found : found.slice(0, URGENT_ROWS);
  byId("urgent-rows").replaceChildren(...few.map((exposure) => row(exposure, day, false)));
  byId("urgent-table").hidden = found.length === 0;
  const where = ecosystem === "" ? "" : ` in ${ecosystem}`;
  const scope = all || counts === null ? "" : `, among the first ${searched} exposures`;
  byId("urgent-note").textContent = found.length === 0 ? `None${where} is exploited or overdue${scope}`
    : `${few.length === found.length ? "All" : `${few.length} of`} ${found.length} exploited or overdue${where}, exploited first${scope}`;
  const button = byId("urgent-more");
  button.hidden = found.length <= URGENT_ROWS;
  button.textContent = expanded ? `Show only ${URGENT_ROWS}` : `Show all ${found.length}`;
  button.setAttribute("aria-expanded", String(expanded));
}

function verdict({ open_exposures, exploited_open, overdue }) {
  if (open_exposures === 0) return "Nothing is open";
  if (exploited_open > 0) return "Fix the exploited exposures first";
  if (overdue > 0) return "Some exposures are past their fix-by day";
  return "Nothing is exploited or overdue";
}

/** How much of the list is in view. */
function note({ exposures, has_more }, summary, ecosystem) {
  const count = exposures.length;
  if (count === 0) return "";
  const where = ecosystem === "" ? "" : ` in ${ecosystem}`;
  if (!has_more) return count === 1 ? `The only one${where}` : `All ${count}${where}, by deployment`;
  if (ecosystem !== "") return `The first ${count}${where}, by deployment. There are more.`;
  return `The first ${count} of ${summary.open_exposures}, by deployment. Choose an ecosystem to narrow the list.`;
}

function showEmpty(summary, ecosystem) {
  const elsewhere = ecosystem !== "" && summary.open_exposures > 0;
  byId("empty-title").textContent = ecosystem === "" ? "No open exposures" : `No open exposures in ${ecosystem}`;
  byId("empty-note").textContent = elsewhere
    ? `Other ecosystems have ${summary.open_exposures}.`
    : `As of day ${summary.day}, no deployment is known to run a version that an advisory covers.`;
  byId("show-all").hidden = !elsewhere;
}

function showRows(exposures, day) {
  rows.replaceChildren(...exposures.map((exposure) => row(exposure, day)));
  byId("table").classList.toggle("has-rows", exposures.length > 0);
  byId("table-head").hidden = exposures.length === 0;
}

/** A row of either table. Only the rows of the list carry the ids a reader of the page looks for. */
function row(exposure, day, listed = true) {
  const id = `exposure-${exposure.deployment_id}/${exposure.advisory_id}`;
  const state = exposure.exploited ? "exploited" : exposure.overdue ? "overdue" : "open";
  const named = (part) => (listed ? { "data-testid": `${id}${part}` } : {});
  const line = element("tr", { class: `row row-${state}`, role: "row", ...named("") });
  line.append(
    cell("state", "", element("span", { class: `state state-${state}` },
      element("span", { class: `mark mark-${state}`, "aria-hidden": "true" }),
      element("span", named("-state"), state))),
    cell("deployment code", "Deployment", exposure.deployment_id),
    cell("package code", "", element("span", named("-package"),
      `${exposure.ecosystem} ${exposure.package}`)),
    cell("version code", "Runs version", element("span", named("-version"), exposure.version)),
    cell("advisory code", "Advisory", exposure.advisory_id),
    cell("due", "Fix by day", due(exposure, day, named("-due"))),
  );
  return line;
}

/** The fix-by day, how far it is from the fleet's day, and how much of the time is used. */
function due({ fix_by, opened_day, overdue }, day, name) {
  const left = fix_by - day;
  const days = (count) => (count === 1 ? "1 day" : `${count} days`);
  const text = left > 0 ? `${days(left)} left` : left === 0 ? "today" : `${days(-left)} late`;
  const rail = element("span", { class: "due-rail", "aria-hidden": "true" });
  rail.style.setProperty("--used", String(Math.min(1, Math.max(0, (day - opened_day) / (fix_by - opened_day)))));
  return element("span", { class: overdue ? "due due-late" : "due" },
    element("span", { class: "due-day", ...name }, String(fix_by)),
    element("span", { class: "due-left" }, text),
    rail);
}

function cell(kind, label, ...content) {
  const attributes = { class: `cell-${kind}`, role: "cell" };
  if (label !== "") attributes["data-label"] = label;
  return element("td", attributes, ...content);
}

function element(name, attributes, ...content) {
  const made = document.createElement(name);
  for (const [key, value] of Object.entries(attributes)) made.setAttribute(key, value);
  made.append(...content);
  return made;
}

// ---- what the person does ----------------------------------------------------------------

byId("open-form").addEventListener("submit", (event) => {
  event.preventDefault();
  readFleet(tokenField.value, { opening: true });
});

byId("refresh").addEventListener("click", () => {
  if (openToken !== null) readFleet(openToken);
  else readFleet(tokenField.value, { opening: true });
});

ecosystemField.addEventListener("change", () => {
  if (openToken !== null) readChosen();
  else if (reading !== null) readFleet(readingToken, { opening: true }); // chosen while opening
});

function readChosen() {
  whole.expanded = false;
  showWhole();
  readFleet(openToken, { choosing: true });
}

/** Chooses an ecosystem for the person, who stays where they were. */
function choose(ecosystem) {
  const from = document.activeElement?.dataset.ecosystem;
  ecosystemField.value = ecosystem;
  readChosen();
  if (from) document.querySelector(`[data-ecosystem="${from}"]`).focus();
  else ecosystemField.focus();
}

byId("show-all").addEventListener("click", () => choose(""));

byId("urgent-more").addEventListener("click", () => {
  whole.expanded = !whole.expanded;
  showUrgent();
});

byId("show-token").addEventListener("change", (event) => {
  tokenField.classList.toggle("masked", !event.target.checked);
});
