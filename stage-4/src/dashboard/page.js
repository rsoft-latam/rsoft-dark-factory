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
/** What the page shows: the ecosystem and the day it was read for, and when. */
let shown = null;
/** The day wanted by the latest reading, null for the present, and whether as it was known then. */
let wantedDay = null;
let wantedThen = false;
/** The reading under way. A newer one takes its place, so a late answer is never shown. */
let reading = null;
let readingToken = null;

// ---- reading -----------------------------------------------------------------------------

class NotOps extends Error {}
class NotReadable extends Error {}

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
  if (response.status === 422) throw new NotReadable(path);
  if (!response.ok) throw new Error(`the service answered ${response.status}`);
  return response.json();
}

/** The address of a reading: for the present, or for the end of an earlier day as it is known now
 * or, with `then`, as it was known at the end of that day. */
function address(path, parameters, day, then) {
  const query = new URLSearchParams(parameters);
  if (day !== null) query.set("as_of", String(day));
  if (day !== null && then) query.set("known", String(day));
  return query.size === 0 ? path : `${path}?${query}`;
}

/** Reads the fleet. What is on the page stays until all of it can be replaced. */
async function readFleet(token, { opening = false, choosing = false, day = wantedDay, then = wantedThen } = {}) {
  reading?.abort();
  const mine = new AbortController();
  reading = mine;
  readingToken = token;
  const ecosystem = ecosystemField.value;
  if (opening) day = null;
  if (day === null) then = false;
  wantedDay = day;
  wantedThen = then;
  const signal = AbortSignal.any([mine.signal, AbortSignal.timeout(PATIENCE_MS)]);
  if (opening) {
    close();
    byId("welcome").hidden = true;
  }
  if (shown && shown.ecosystem !== ecosystem) showRows([], 0); // never rows of another choice
  showBusy(true);
  try {
    const parameters = { limit: String(ROWS), ...(ecosystem === "" ? {} : { ecosystem }) };
    const [summary, page, present] = await Promise.all([
      read(address("/summary", {}, day, then), token, signal),
      read(address("/exposures", parameters, day, then), token, signal),
      day === null ? null : read("/summary", token, signal),
    ]);
    if (reading !== mine) return;
    openToken = token;
    showFleet(summary, page, ecosystem, present === null ? summary.day : present.day);
    if (choosing && whole.day === shown.day && whole.then === shown.then && JSON.stringify(summary) === whole.summary) return; // the same fleet as before
    readWhole(summary, token);
  } catch (error) {
    if (reading !== mine) return;
    if (error instanceof NotOps) return showRefused(error.message, token);
    wantedDay = shown?.day ?? null;
    wantedThen = shown?.then ?? false;
    showKnown();
    if (error instanceof NotReadable && day !== null && shown !== null) return showNoSuchDay(day, then);
    showUnreachable(ecosystem);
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
const whole = { search: null, summary: "", day: null, then: false, counts: null, urgent: [], accepted: [], searched: 0, all: true, expanded: false };

async function readWhole(summary, token) {
  whole.search?.abort();
  const mine = new AbortController();
  const { day, then } = shown;
  if (day !== whole.day || then !== whole.then) { // the counts of another day are not a start
    Object.assign(whole, { counts: null, urgent: [], accepted: [] });
  }
  Object.assign(whole, { search: mine, summary: JSON.stringify(summary), day, then, fleetDay: summary.day, expanded: false });
  if (whole.counts === null) showWhole();
  const counts = Object.fromEntries(ecosystems.map((name) => [name, { open: 0, exploited: 0, overdue: 0, accepted: 0 }]));
  const urgent = [];
  const accepted = [];
  let searched = 0;
  let more = summary.open_exposures > 0;
  try {
    for (let page = 0, after = null; more && page < PAGES; page++) {
      const parameters = { limit: String(PAGE), ...(after === null ? {} : { after }) };
      const signal = AbortSignal.any([mine.signal, AbortSignal.timeout(PATIENCE_MS)]);
      const { exposures, has_more } = await read(address("/exposures", parameters, day, then), token, signal);
      if (whole.search !== mine) return;
      for (const one of exposures) {
        const count = counts[one.ecosystem];
        count.open += 1;
        count.exploited += Number(one.exploited);
        count.overdue += Number(one.overdue);
        count.accepted += Number(one.accepted_until !== null);
        if (one.accepted_until !== null) accepted.push(...(one.exploited ? [one] : [])); // its team has decided
        else if (one.exploited || one.overdue) urgent.push(one);
      }
      searched += exposures.length;
      more = has_more;
      const last = exposures.at(-1);
      after = last && `${last.deployment_id}/${last.advisory_id}`;
    }
    // Exploited before overdue, then the earliest fix-by day.
    urgent.sort((a, b) => Number(b.exploited) - Number(a.exploited) || a.fix_by - b.fix_by);
    Object.assign(whole, { counts, urgent, accepted, searched, all: !more });
    showWhole();
  } catch (error) {
    if (whole.search !== mine) return;
    if (error instanceof NotOps) return showRefused(error.message, token);
    Object.assign(whole, { summary: "", counts: null, urgent: [], accepted: [] }); // not the counts of an older reading
    showWhole();
    byId("counts-note").textContent = "Could not be counted. Refresh to try again.";
  }
}

// ---- showing -----------------------------------------------------------------------------

/** Puts everything that was read out of the page, not only out of sight. */
function close() {
  openToken = null;
  shown = null;
  wantedDay = null;
  fleet.hidden = true;
  showDay(null);
  closeDayForm();
  document.body.classList.remove("is-open");
  rows.replaceChildren();
  whole.search?.abort();
  Object.assign(whole, { search: null, summary: "", counts: null, urgent: [], accepted: [] });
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

/** Everything of the fleet at once: one day never mixes with another. */
function showFleet(summary, page, ecosystem, presentDay) {
  const day = summary.day < presentDay && wantedDay !== null ? wantedDay : null;
  wantedDay = day;
  wantedThen &&= day !== null;
  if (shown === null || shown.day !== day) closeDayForm();
  shown = { ecosystem, day, then: wantedThen, presentDay, at: new Date() };
  showDay(day);
  showMessage("token-error", "");
  showMessage("unreachable", "");

  byTestId("summary-day").textContent = String(summary.day);
  byTestId("summary-open-exposures").textContent = String(summary.open_exposures);
  byTestId("summary-overdue").textContent = String(summary.overdue);
  byTestId("summary-exploited-open").textContent = String(summary.exploited_open);
  byTestId("summary-risk").textContent = String(summary.risk);
  byId("figure-exploited").classList.toggle("is-zero", summary.exploited_open === 0);
  byId("figure-overdue").classList.toggle("is-zero", summary.overdue === 0);
  showVerdict(summary);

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
    ...(count ? [line("exploited", count.exploited), " ", line("overdue", count.overdue)] : []),
    ...(count?.accepted > 0 ? [" ", element("span", { class: "state state-open" },
      element("span", { class: "mark mark-accepted", "aria-hidden": "true" }), `${count.accepted} accepted`)] : []));
  button.addEventListener("click", () => choose(chosen ? "" : name));
  return button;
}

function showUrgent() {
  const { counts, urgent, accepted, searched, all, expanded, fleetDay } = whole;
  byId("urgent").hidden = counts === null || urgent.length + accepted.length === 0;
  if (counts !== null && all) showVerdict({ ...JSON.parse(whole.summary), accepted: accepted.length });
  const ecosystem = ecosystemField.value;
  const found = ecosystem === "" ? urgent : urgent.filter((one) => one.ecosystem === ecosystem);
  const few = expanded ? found : found.slice(0, URGENT_ROWS);
  byId("urgent-rows").replaceChildren(...few.map((exposure) => row(exposure, fleetDay, false)));
  byId("urgent-table").hidden = found.length === 0;
  const where = ecosystem === "" ? "" : ` in ${ecosystem}`;
  const scope = all || counts === null ? "" : `, among the first ${searched} exposures`;
  byId("urgent-note").textContent = found.length === 0 ? `None${where} is exploited or overdue${scope}`
    : found.length === 1 ? `The only one exploited or overdue${where}${scope}`
    : `${few.length === found.length ? "All" : `${few.length} of`} ${found.length} exploited or overdue${where}, exploited first${scope}`;
  const left = accepted.filter((one) => ecosystem === "" || one.ecosystem === ecosystem).length;
  if (left > 0) byId("urgent-note").textContent += `. Left out: ${left} exploited with the risk accepted`;
  const button = byId("urgent-more");
  button.hidden = found.length <= URGENT_ROWS;
  button.textContent = expanded ? `Show only ${URGENT_ROWS}` : `Show all ${found.length}`;
  button.setAttribute("aria-expanded", String(expanded));
}

/** What matters most. `accepted` counts the exploited ones with the risk accepted, once known. */
function showVerdict(summary) {
  byId("verdict").textContent = (shown?.day ?? null) === null ? verdict(summary) : verdictThen(summary);
}

function verdict({ open_exposures, exploited_open, overdue, accepted = 0 }) {
  if (open_exposures === 0) return "Nothing is open";
  if (accepted > 0 && accepted === exploited_open) {
    return overdue > 0 ? "Some exposures are past their fix-by day" : "The risk of all that is exploited is accepted for now";
  }
  if (exploited_open > 0) return "Fix the exploited exposures first";
  if (overdue > 0) return "Some exposures are past their fix-by day";
  return "Nothing is exploited or overdue";
}

function verdictThen({ open_exposures, exploited_open, overdue, accepted = 0 }) {
  if (open_exposures === 0) return "Nothing was open";
  if (accepted > 0 && accepted === exploited_open) {
    return overdue > 0 ? "Some exposures were past their fix-by day" : "The risk of all that was exploited was accepted";
  }
  if (exploited_open > 0) return "Exploited exposures were open";
  if (overdue > 0) return "Some exposures were past their fix-by day";
  return "Nothing was exploited or overdue";
}

/** Marks the page as showing an earlier day, or, with null, as showing the present. */
function showDay(day) {
  document.body.classList.toggle("is-past", day !== null);
  byId("past").hidden = day === null;
  byId("past-tools").hidden = day === null;
  showKnown();
  byId("look-back").hidden = day !== null || shown === null || shown.presentDay === 0;
  byId("exploited-note").textContent = day === null ? "open, and attackers already use them" : "open, and attackers already used them";
  byId("day-label").textContent = day === null ? "Fleet day" : "Earlier day shown";
  byId("urgent-title").textContent = day === null ? "Fix these first" : "Exploited or overdue then";
  byId("list-title").textContent = day === null ? "Open exposures" : "Open exposures then";
  document.title = day === null ? "Exposure: the fleet today" : `Day ${day}, the past. Exposure`;
  if (day === null) return;
  const ago = shown.presentDay - day;
  byId("past-day").textContent = `The past: end of day ${day}`;
  const distance = `${ago === 1 ? "1 day" : `${ago} days`} before the present, day ${shown.presentDay}`;
  byId("past-distance").textContent = `${distance}. ${shown.then
    ? "As it was known that day, without what was reported later." : "As we know it now, with what was reported later."}`;
  byId("day-before").disabled = day === 0;
  byId("jump").value = String(day);
  byId("jump").max = String(shown.presentDay);
  showDayError("jump", "");
}

/** Puts the choice of what to show of a past day on what the page shows. */
function showKnown() {
  byId(shown?.then ? "known-then" : "known-now").checked = true;
}

function closeDayForm() {
  byId("day-form").hidden = true;
  byId("look-back").setAttribute("aria-expanded", "false");
  showDayError("day", "");
}

/** Beside `field`, which is "day" in the present and "jump" in the past. */
function showDayError(field, text) {
  byId(`${field}-error`).textContent = text;
  byId(`${field}-error`).hidden = text === "";
  byId(field).setAttribute("aria-invalid", String(text !== ""));
}

/** The service has no record of that day: its history may start later. The page stays as it is. */
function showNoSuchDay(day, then) {
  showDayError(shown.day === null ? "day" : "jump", then
    ? `What was known on day ${day} cannot be read. This service may have taken over from an older one later.`
    : `Day ${day} cannot be read. The history of this service may start later.`);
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
  const line = element("tr", { class: `row row-${state}${exposure.accepted_until === null ? "" : " row-accepted"}`, role: "row", ...named("") });
  line.append(
    cell("state", "", element("span", { class: `state state-${state}` },
      element("span", { class: `mark mark-${state}`, "aria-hidden": "true" }),
      element("span", named("-state"), state))),
    cell("deployment code", "Deployment", exposure.deployment_id),
    cell("package code", "", element("span", named("-package"),
      `${exposure.ecosystem} ${exposure.package}`), ...broughtInBy(exposure)),
    cell("version code", "Runs version", element("span", named("-version"), exposure.version)),
    cell("advisory code", "Advisory", exposure.advisory_id),
    cell("due", "Fix by day", due(exposure, day, named("-due"))),
  );
  return line;
}

/** The top-level packages that bring the vulnerable one in. Nothing when it is one itself. */
function broughtInBy({ package: name, via }) {
  const few = 3;
  if (via.length === 1 && via[0] === name) return [];
  if (via.length === 0) return [element("span", { class: "via" }, "no top-level package brings it in")];
  if (via.length <= few + 1) return [element("span", { class: "via" }, `brought in by ${via.join(", ")}`)];
  return [element("span", { class: "via" }, `brought in by ${via.slice(0, few).join(", ")}`,
    element("details", {}, element("summary", {}, `and ${via.length - few} more`), element("span", {}, via.slice(few).join(", "))))];
}

/** The fix-by day, how far it is from the fleet's day, and how much of the time is used. */
function due({ fix_by, opened_day, overdue, accepted_until }, day, name) {
  const left = fix_by - day;
  const days = (count) => (count === 1 ? "1 day" : `${count} days`);
  const text = left > 0 ? `${days(left)} left` : left === 0 ? "today" : `${days(-left)} late`;
  const rail = element("span", { class: "due-rail", "aria-hidden": "true" });
  rail.style.setProperty("--used", String(Math.min(1, Math.max(0, (day - opened_day) / (fix_by - opened_day)))));
  return element("span", { class: overdue ? "due due-late" : "due" },
    element("span", { class: "due-day", ...name }, String(fix_by)),
    element("span", { class: "due-left" }, text),
    rail,
    ...(accepted_until === null ? [] : [element("span", { class: "due-accepted" },
      element("span", { class: "mark mark-accepted", "aria-hidden": "true" }), `risk accepted until day ${accepted_until}`)]));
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

byId("look-back").addEventListener("click", () => {
  const open = byId("day-form").hidden;
  closeDayForm();
  byId("day-form").hidden = !open;
  byId("look-back").setAttribute("aria-expanded", String(open));
  if (!open) return;
  byId("day").max = String(shown.presentDay);
  byId("day").value = String(Math.max(0, shown.presentDay - 1));
  byId("day").select();
  byId("day").focus();
});

/** The form in the present and the one in the past ask for a day in the same way. */
for (const [form, field, next] of [["day-form", "day", "present"], ["jump-form", "jump", "jump"]]) {
  byId(form).addEventListener("submit", (event) => {
    event.preventDefault();
    const text = byId(field).value.trim();
    if (!/^[0-9]{1,15}$/.test(text) || Number(text) > shown.presentDay) {
      showDayError(field, `Enter a day from 0 to ${shown.presentDay}.`);
      byId(field).focus();
      return;
    }
    showDayError(field, "");
    readDay(Number(text), next);
  });
}

for (const id of ["known-now", "known-then"]) {
  byId(id).addEventListener("change", async () => {
    showDayError("jump", "");
    await readFleet(openToken, { then: byId("known-then").checked });
    if (shown !== null) byId(shown.then ? "known-then" : "known-now").focus();
  });
}

/** Shows another day; the keyboard goes on where the way back is. */
async function readDay(day, next) {
  await readFleet(openToken, { day: day === shown.presentDay ? null : day });
  if (shown === null) return;
  if (shown.day === null && byId("day-error").hidden) closeDayForm();
  byId(shown.day === null ? "look-back" : byId(next).disabled ? "present" : next).focus();
}

byId("day-before").addEventListener("click", () => readDay(shown.day - 1, "day-before"));
byId("day-after").addEventListener("click", () => readDay(shown.day + 1, "day-after"));
byId("present").addEventListener("click", () => readDay(shown.presentDay, "present"));

byId("show-all").addEventListener("click", () => choose(""));

byId("urgent-more").addEventListener("click", () => {
  whole.expanded = !whole.expanded;
  showUrgent();
});

byId("show-token").addEventListener("change", (event) => {
  tokenField.classList.toggle("masked", !event.target.checked);
});
