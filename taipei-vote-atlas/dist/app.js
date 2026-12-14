const $ = (id) => document.getElementById(id);
const SVG = "http://www.w3.org/2000/svg";
const map = $("map");
const frame = $("map-frame");
const search = $("search");
const searchList = $("search-results");
const detail = $("detail");
const districtSelect = $("district");
const metric = $("metric");
const tip = $("map-tip");
const formatter = new Intl.NumberFormat("zh-TW");
const percent = (value) => value.toFixed(2);
const number = (value) => formatter.format(value);
const sum = (votes) => votes.reduce((total, value) => total + value, 0);
const text = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const partyColor = { "中國國民黨": "#3374be", "民主進步黨": "#328765" };
const blues = ["#dde9f7", "#b3cfee", "#7faee1", "#4d85c5", "#2460a2"];
const greens = ["#dcefe4", "#b5ddc8", "#81c5a4", "#4aa67e", "#257a57"];
const scales = { rate: [2, 5, 10, 20], votes: [25, 75, 200, 400] };

const districtLabels = {
  "010": [121.564, 25.060], "020": [121.574, 25.031], "030": [121.545, 25.023],
  "040": [121.537, 25.068], "050": [121.519, 25.030], "060": [121.511, 25.072],
  "070": [121.496, 25.025], "080": [121.574, 24.985], "090": [121.611, 25.031],
  "100": [121.599, 25.082], "110": [121.562, 25.132], "120": [121.517, 25.149],
};

let results;
let entries = [];
let stationRequest;
let activeSearch = -1;
let searchMatches = [];
let retention = { district: "", village: "" };
let view;
let cityBounds;
let pointer;
let suppressClick = false;
const featureById = new Map();

function project([lon, lat]) {
  return [(lon - 121.44) * 3340, (25.213 - lat) * 3684];
}

function addPoint(bounds, [x, y]) {
  bounds[0] = Math.min(bounds[0], x);
  bounds[1] = Math.min(bounds[1], y);
  bounds[2] = Math.max(bounds[2], x);
  bounds[3] = Math.max(bounds[3], y);
}

function bounding(features) {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const feature of features) {
    addPoint(bounds, feature.bounds.slice(0, 2));
    addPoint(bounds, feature.bounds.slice(2, 4));
  }
  return bounds;
}

function element(tag, attributes) {
  const node = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

function breakdown(votes) {
  const valid = sum(votes);
  const rows = results.candidates
    .map((candidate, i) => ({ ...candidate, votes: votes[i], rate: valid ? votes[i] * 100 / valid : 0 }))
    .sort((a, b) => b.votes - a.votes || a.number - b.number);
  return {
    rows, valid, winner: rows[0], delta: rows[0].votes - rows[1].votes,
    rate: valid ? (rows[0].votes - rows[1].votes) * 100 / valid : 0,
  };
}

function getJSON(path) {
  return fetch(path).then((response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${path}`);
    return response.json();
  });
}

function colorFor(outcome) {
  if (!outcome.delta) return "#d9dedb";
  const colors = outcome.winner.party === "中國國民黨" ? blues
    : outcome.winner.party === "民主進步黨" ? greens : null;
  if (!colors) return "#c2a887";
  const value = metric.value === "votes" ? outcome.delta : outcome.rate;
  return colors[scales[metric.value].filter((threshold) => value >= threshold).length];
}

function renderGeometry(geometry) {
  const layer = $("village-layer");
  for (const { properties: prop, geometry: shape } of geometry.features) {
    const id = prop.CPTVID;
    const village = results.villages[id];
    if (!village) throw new Error(`Missing result for ${id}`);
    const polygons = shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates;
    const bounds = [Infinity, Infinity, -Infinity, -Infinity];
    const d = polygons.flatMap((polygon) => polygon.map((ring) => "M" + ring.map((position) => {
      const point = project(position);
      addPoint(bounds, point);
      return point.map((value) => value.toFixed(2)).join(",");
    }).join("L") + "Z")).join("");
    const outcome = breakdown(village.votes);
    const path = element("path", { class: "village", d, "data-village": id, "aria-hidden": "true" });
    layer.append(path);
    featureById.set(id, { ...village, path, bounds, outcome });
  }
  if (featureById.size !== Object.keys(results.villages).length) throw new Error("Vote and boundary counts differ");
  cityBounds = bounding(featureById.values());

  const labels = $("labels-layer");
  for (const [code, district] of Object.entries(results.districts)) {
    districtSelect.add(new Option(district.name, code));
    const [x, y] = project(districtLabels[code]);
    const label = element("text", { x, y, class: "district-label", "data-district": code });
    label.textContent = district.name;
    labels.append(label);
  }
  recolor();
}

function recolor() {
  for (const { outcome, path } of featureById.values()) path.style.fill = colorFor(outcome);
  const thresholds = scales[metric.value];
  const ticks = [...thresholds].reverse().concat(0, thresholds);
  const shades = [...greens].reverse().concat(blues);
  $("legend-unit").textContent = metric.value === "rate" ? "第一名與第二名差距（百分點）" : "第一名與第二名差距（票）";
  $("legend-scale").innerHTML = shades.map((color) => `<i style="background:${color}"></i>`).join("");
  $("legend-values").innerHTML = ticks.map((tick, i) => {
    const edge = i === 0 || i === ticks.length - 1;
    return `<span>${edge ? "≥" : ""}${number(tick)}</span>`;
  }).join("");
  $("legend-scale").setAttribute("aria-label", `色階分界 ${thresholds.join("、")}，顏色愈深差距愈大`);
}

function applyView() {
  map.setAttribute("viewBox", [view.x, view.y, view.w, view.h].join(" "));
}

function fit(bounds, padding) {
  const [left, top, right, bottom] = bounds;
  const ratio = map.clientWidth / Math.max(map.clientHeight, 1) || 1.4;
  const width = Math.max(right - left + 2 * padding, (bottom - top + 2 * padding) * ratio);
  const height = width / ratio;
  view = { x: (left + right - width) / 2, y: (top + bottom - height) / 2, w: width, h: height };
  applyView();
}

function selectionView() {
  if (retention.village) {
    const bounds = featureById.get(retention.village).bounds;
    const [left, top, right, bottom] = bounds;
    fit(bounds, Math.max(38, Math.max(right - left, bottom - top) * .35));
    return;
  }
  if (retention.district) {
    const features = Array.from(featureById.values()).filter((row) => row.district === retention.district);
    fit(bounding(features), 24);
    return;
  }
  fit(cityBounds, 22);
}

function zoom(factor, atX = .5, atY = .5) {
  if (!view) return;
  const nextHeight = Math.max(38, Math.min(850, view.h * factor));
  factor = nextHeight / view.h;
  view.x += view.w * (1 - factor) * atX;
  view.y += view.h * (1 - factor) * atY;
  view.w *= factor;
  view.h = nextHeight;
  applyView();
}

function updateHighlight() {
  for (const [id, row] of featureById) {
    row.path.classList.toggle("dim", Boolean(retention.district && row.district !== retention.district));
    row.path.classList.toggle("selected", id === retention.village);
    if (id === retention.village) row.path.parentNode.append(row.path);
  }
  for (const label of $("labels-layer").children) {
    label.classList.toggle("dim", Boolean(retention.district && label.dataset.district !== retention.district));
  }
}

function select(district = "", village = "", { fitMap = true, reveal = false, store = true } = {}) {
  if (!results) return;
  if (village && !featureById.has(village)) village = "";
  if (village) district = featureById.get(village).district;
  if (district && !results.districts[district]) district = "";
  retention = { district, village };
  districtSelect.value = district;
  $("map-scope").textContent = district
    ? `${results.districts[district].name} · ${number(entries.filter((item) => item.district === district && item.village).length)} 里`
    : `台北市 · ${Object.keys(results.districts).length} 區 · ${number(featureById.size)} 里`;
  updateHighlight();
  if (fitMap) selectionView();
  if (store) {
    const query = new URLSearchParams();
    if (village) query.set("village", village);
    else if (district) query.set("district", district);
    if (metric.value === "votes") query.set("metric", "votes");
    const hash = query.size ? "#" + query.toString() : "";
    history.replaceState(null, "", location.pathname + location.search + hash);
  }
  renderDetail();
  if (reveal && matchMedia("(max-width: 740px)").matches) {
    detail.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
  }
}

function loadLink() {
  const query = new URLSearchParams(location.hash.slice(1));
  metric.value = query.get("metric") === "votes" ? "votes" : "rate";
  recolor();
  select(query.get("district") || "", query.get("village") || "", { store: false });
}

function colorStyle(party) {
  return `style="--party:${partyColor[party] || "#819187"}"`;
}

function renderSummary() {
  const { rows, rate, delta } = breakdown(results.city.votes);
  $("summary").innerHTML = rows.slice(0, 2).map((candidate) => `
    <div class="summary-item" ${colorStyle(candidate.party)}>
      <div class="summary-candidate"><span class="dot"></span>${text(candidate.name)}
        <span class="summary-party">${text(candidate.party)}${candidate.elected ? " · 當選" : ""}</span>
      </div>
      <div class="summary-value"><strong class="summary-pct">${percent(candidate.rate)}%</strong><span class="summary-votes">${number(candidate.votes)} 票</span></div>
    </div>`).join("") + `
    <div class="summary-item">
      <div class="summary-kicker"><span>全市勝負差距</span></div>
      <div class="summary-value"><strong class="summary-margin">${percent(rate)}<small>百分點</small></strong><span class="summary-votes">${number(delta)} 票</span></div>
    </div>`;
  $("summary").setAttribute("aria-busy", "false");
}

function candidateRows(candidates) {
  return candidates.map((candidate) => `
    <li class="candidate-row" ${colorStyle(candidate.party)}>
      <div class="candidate-line">
        <span class="candidate-label"><span class="dot"></span><strong>${text(candidate.name)}</strong><small title="${text(candidate.party)}">${text(candidate.party)}</small></span>
        <span class="candidate-count"><span>${number(candidate.votes)} 票</span><b>${percent(candidate.rate)}%</b></span>
      </div>
      <div class="track" aria-hidden="true"><i style="width:${candidate.rate}%"></i></div>
    </li>`).join("");
}

function placeRows(places) {
  return places.map((place) => {
    const outcome = breakdown(place.votes);
    const lead = outcome.delta ? `${outcome.winner.name} +${percent(outcome.rate)}` : "同票";
    return `<li><button type="button" data-district="${text(place.district)}" data-village="${text(place.village || "")}" ${colorStyle(outcome.delta ? outcome.winner.party : "")}>
      <span class="breakdown-name"><i class="dot"></i>${text(place.name)}</span><span>${text(lead)}</span>
    </button></li>`;
  }).join("");
}

function renderDetail() {
  const { district, village } = retention;
  const row = village ? results.villages[village] : district ? results.districts[district] : results.city;
  const result = breakdown(row.votes);
  const scope = village ? results.districts[district].name : "2026 臺北市長選舉";
  const title = row.name || "全市開票結果";
  let sectionTitle;
  let sectionContent;
  if (village) {
    sectionTitle = "投開票所明細";
    sectionContent = '<p class="loading" id="station-detail">載入投開票所…</p>';
  } else {
    sectionTitle = district ? "各里領先情形（百分點）" : "各行政區領先情形（百分點）";
    const peers = district
      ? Object.entries(results.villages).filter(([, item]) => item.district === district).map(([id, item]) => ({ ...item, village: id }))
      : Object.entries(results.districts).map(([code, item]) => ({ ...item, district: code }));
    sectionContent = `<ul class="breakdown-list">${placeRows(peers)}</ul>`;
  }

  detail.innerHTML = `
    <p class="scope-tag">${text(scope)}</p>
    <div class="detail-heading"><h2 id="detail-title">${text(title)}</h2>
      ${district ? '<button class="clear" type="button" data-clear>回全市</button>' : ""}
    </div>
    <p class="detail-metadata">${number(result.valid)} 張有效票 · ${number(row.stations)} 所投開票所</p>
    <div class="margin-note" ${colorStyle(result.delta ? result.winner.party : "")}>
      <strong>${result.delta ? `${text(result.winner.name)}領先` : "第一名同票"}</strong>
      <span>${percent(result.rate)} 百分點 · ${number(result.delta)} 票</span>
    </div>
    <ul class="candidate-list">${candidateRows(result.rows.slice(0, 2))}</ul>
    <details class="more-candidates">
      <summary>其餘 ${result.rows.length - 2} 位候選人</summary>
      <ul class="candidate-list">${candidateRows(result.rows.slice(2))}</ul>
    </details>
    <section class="detail-breakdown"><h3>${sectionTitle}</h3>${sectionContent}</section>`;
  if (village) renderStations(village);
}

async function renderStations(village) {
  stationRequest ??= getJSON("./data/stations.json").catch((error) => {
    stationRequest = undefined;
    throw error;
  });
  try {
    const stations = await stationRequest;
    const target = $("station-detail");
    if (retention.village !== village || !target) return;
    const list = stations.filter((station) => station.village === village);
    target.outerHTML = `<ul class="breakdown-list">${list.map((station) => `
      <li class="station-row"><details><summary>第 ${text(station.number)} 所 · ${text(station.name)}</summary>
        <p class="station-address">${text(station.address)} · 所轄鄰別 ${text(station.neighborhood)}</p>
        <ul class="station-votes">${results.candidates.map((candidate, i) => `<li>${text(candidate.name)} ${number(station.votes[i])} 票</li>`).join("")}</ul>
        <a class="station-link" href="${text(station.source)}" target="_blank" rel="noopener">中選會原始開票表</a>
      </details></li>`).join("")}</ul>`;
  } catch (error) {
    if (retention.village === village && $("station-detail")) {
      $("station-detail").innerHTML = '載入失敗。<button class="clear" type="button" data-retry>重新載入</button>';
    }
    console.error(error);
  }
}

function normalize(value) {
  return value.trim().normalize("NFKC").replaceAll("臺", "台").replaceAll("糖蔀", "糖廍").replace(/\s+/g, "");
}

function updateSearch() {
  const query = normalize(search.value);
  searchMatches = query ? entries.filter((row) => row.key.includes(query))
    .sort((a, b) => Number(b.name.startsWith(query)) - Number(a.name.startsWith(query))).slice(0, 10) : [];
  activeSearch = -1;
  searchList.hidden = !query;
  search.setAttribute("aria-expanded", String(Boolean(query)));
  search.removeAttribute("aria-activedescendant");
  searchList.innerHTML = searchMatches.length
    ? searchMatches.map((row, index) => `<li id="match-${index}" role="option" aria-selected="false" data-index="${index}">${text(row.label)}</li>`).join("")
    : query ? '<li role="option" aria-disabled="true">找不到符合的行政區或里</li>' : "";
}

function closeSearch() {
  searchList.hidden = true;
  search.setAttribute("aria-expanded", "false");
  search.removeAttribute("aria-activedescendant");
}

function pickSearch(index) {
  const match = searchMatches[index];
  if (!match) return;
  search.value = "";
  closeSearch();
  select(match.district, match.village);
}

search.addEventListener("input", updateSearch);
search.addEventListener("focus", updateSearch);
search.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (event.key === "Escape") {
    closeSearch();
    return;
  }
  if (!searchMatches.length || searchList.hidden) return;
  if (event.key === "Enter") {
    event.preventDefault();
    pickSearch(Math.max(0, activeSearch));
  }
  if (["ArrowDown", "ArrowUp"].includes(event.key)) {
    event.preventDefault();
    const direction = event.key === "ArrowDown" ? 1 : -1;
    activeSearch = activeSearch < 0 && direction < 0
      ? searchMatches.length - 1 : (activeSearch + direction + searchMatches.length) % searchMatches.length;
    for (const row of searchList.children) row.setAttribute("aria-selected", String(row.id === `match-${activeSearch}`));
    const active = searchList.children[activeSearch];
    search.setAttribute("aria-activedescendant", active.id);
    active.scrollIntoView({ block: "nearest" });
  }
});
searchList.addEventListener("mousedown", (event) => event.preventDefault());
searchList.addEventListener("click", (event) => {
  const option = event.target.closest("[data-index]");
  if (option) pickSearch(Number(option.dataset.index));
});
document.addEventListener("pointerdown", (event) => {
  if (!event.target.closest(".search-area")) closeSearch();
});
search.addEventListener("blur", () => closeSearch());
document.addEventListener("keydown", (event) => {
  const editable = event.target.closest?.("input, textarea, select, [contenteditable]");
  if (event.key === "/" && !editable && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    search.focus();
  }
});

districtSelect.addEventListener("change", () => select(districtSelect.value));
metric.addEventListener("change", () => {
  recolor();
  select(retention.district, retention.village, { fitMap: false });
});
detail.addEventListener("click", (event) => {
  const action = event.target.closest("button");
  if (!action) return;
  if (action.hasAttribute("data-clear")) select();
  if (action.hasAttribute("data-district")) select(action.dataset.district, action.dataset.village);
  if (action.hasAttribute("data-retry")) renderDetail();
});

function hideTip() {
  tip.hidden = true;
}

map.addEventListener("pointermove", (event) => {
  if (!view) return;
  if (pointer?.id === event.pointerId) {
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (!pointer.dragged && Math.hypot(dx, dy) < 5) return;
    if (!pointer.dragged) {
      pointer.dragged = true;
      map.setPointerCapture(event.pointerId);
      map.classList.add("dragging");
    }
    const ratio = view.w / map.clientWidth;
    view.x -= dx * ratio;
    view.y -= dy * ratio;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    applyView();
    return;
  }
  const row = featureById.get(event.target.dataset.village);
  if (!row || event.pointerType !== "mouse") {
    hideTip();
    return;
  }
  tip.innerHTML = `<strong>${text(results.districts[row.district].name)} · ${text(row.name)}</strong><span>${
    row.outcome.delta
      ? `${text(row.outcome.winner.name)}領先 ${metric.value === "votes" ? number(row.outcome.delta) + " 票" : percent(row.outcome.rate) + " 百分點"}`
      : "第一名同票"
  }</span>`;
  const rect = frame.getBoundingClientRect();
  tip.hidden = false;
  tip.style.left = Math.max(5, Math.min(rect.width - tip.offsetWidth - 5, event.clientX - rect.left + 12)) + "px";
  tip.style.top = Math.max(5, Math.min(rect.height - tip.offsetHeight - 5, event.clientY - rect.top + 13)) + "px";
});
map.addEventListener("pointerleave", hideTip);
map.addEventListener("pointerdown", (event) => {
  if (!view || event.button !== 0 || pointer) return;
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false };
  suppressClick = false;
  hideTip();
});
function finishPointer(event) {
  if (pointer?.id !== event.pointerId) return;
  suppressClick = pointer.dragged;
  pointer = null;
  map.classList.remove("dragging");
}
window.addEventListener("pointerup", finishPointer);
window.addEventListener("pointercancel", finishPointer);
map.addEventListener("click", (event) => {
  const village = event.target.dataset.village;
  if (!suppressClick && village) select("", village, { fitMap: false, reveal: true });
  suppressClick = false;
});
map.addEventListener("wheel", (event) => {
  if (!view || (!event.ctrlKey && document.activeElement !== map)) return;
  event.preventDefault();
  const rect = map.getBoundingClientRect();
  zoom(event.deltaY > 0 ? 1.12 : .89, (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
  hideTip();
}, { passive: false });
map.addEventListener("keydown", (event) => {
  if (!view) return;
  const pans = { ArrowUp: [0, -.1], ArrowDown: [0, .1], ArrowLeft: [-.1, 0], ArrowRight: [.1, 0] };
  if (pans[event.key]) {
    event.preventDefault();
    const [x, y] = pans[event.key];
    view.x += view.w * x;
    view.y += view.h * y;
    applyView();
  }
  if (["+", "=", "-"].includes(event.key)) {
    event.preventDefault();
    zoom(event.key === "-" ? 1.27 : .79);
  }
});
$("zoom-in").addEventListener("click", () => zoom(.79));
$("zoom-out").addEventListener("click", () => zoom(1.27));
$("map-reset").addEventListener("click", () => select());
window.addEventListener("hashchange", () => { if (results) loadLink(); });
new ResizeObserver(() => { if (cityBounds) selectionView(); }).observe(frame);

for (const button of document.querySelectorAll("[data-dialog]")) {
  button.addEventListener("click", () => $(button.dataset.dialog).showModal());
}

async function initialize() {
  try {
    const [geometry, data] = await Promise.all([getJSON("./data/villages.geojson"), getJSON("./data/results.json")]);
    results = data;
    entries = Object.entries(data.districts).map(([district, row]) => ({
      district, village: "", name: row.name, label: row.name, key: normalize(row.name),
    }));
    entries.push(...Object.entries(data.villages).map(([village, row]) => {
      const label = `${data.districts[row.district].name} ${row.name}`;
      return { district: row.district, village, name: row.name, label, key: normalize(label) };
    }));
    renderGeometry(geometry);
    renderSummary();
    loadLink();
    $("footer-update").textContent = `中選會資料時間 ${data.updated}（臺灣時間）`;
  } catch (error) {
    $("summary").setAttribute("aria-busy", "false");
    $("summary").replaceChildren();
    $("error").hidden = false;
    $("error").textContent = "無法載入地圖或開票資料。請重新整理頁面。";
    detail.querySelector(".loading")?.remove();
    console.error(error);
  }
}

initialize();
