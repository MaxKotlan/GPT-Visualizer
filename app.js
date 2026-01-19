import * as THREE from "https://esm.sh/three@0.159.0";
import { OrbitControls } from "https://esm.sh/three@0.159.0/examples/jsm/controls/OrbitControls.js";

const canvas = document.getElementById("three-canvas");
const fileInput = document.getElementById("file-input");
const loadSampleButton = document.getElementById("load-sample");
const topNInput = document.getElementById("top-n");
const topNValue = document.getElementById("top-n-value");
const bucketSelect = document.getElementById("bucket");
const roleFilter = document.getElementById("role-filter");
const stats = document.getElementById("stats");
const wordList = document.getElementById("word-list");
const wordAxis = document.getElementById("word-axis");
const timeAxis = document.getElementById("time-axis");
const wordStart = document.getElementById("word-start");
const wordEnd = document.getElementById("word-end");
const timeStart = document.getElementById("time-start");
const timeEnd = document.getElementById("time-end");
const tooltip = document.getElementById("tooltip");

const state = {
  rawData: null,
  messages: [],
  histogram: null,
};

let scene;
let camera;
let renderer;
let controls;
let barGroup = null;
let barMeshes = [];
let barGeometry = null;
let floorMesh = null;
let gridHelper = null;
let highlightMesh = null;
let raycaster;
let pointer;
let hoverInstance = null;
let pinnedInstance = null;
let colorHighlightInstance = null;
let pinnedPosition = { x: 0, y: 0 };
let basePositions = [];
let baseColors = [];
let currentHeights = [];
let targetHeights = [];
let wordLabels = [];
let timeLabels = [];
let barDimensions = { width: 1, depth: 1 };
let tooltipHideTimer = null;

const scratchPosition = new THREE.Vector3();
const scratchQuaternion = new THREE.Quaternion();
const scratchScale = new THREE.Vector3();
const scratchMatrix = new THREE.Matrix4();
const TOOLTIP_HIDE_DELAY = 350;

initScene();
initUI();
animate();

function initScene() {
  scene = new THREE.Scene();
  scene.fog = null;

  const { width, height } = canvas.getBoundingClientRect();
  camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 200);
  camera.position.set(16, 14, 18);

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(width, height, false);
  if (renderer.outputColorSpace !== undefined) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
  }

  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.48;
  controls.minDistance = 8;
  controls.maxDistance = 60;

  const ambient = new THREE.AmbientLight(0xffffff, 1.0);
  const directional = new THREE.DirectionalLight(0xffffff, 1.4);
  directional.position.set(16, 24, 14);
  const fill = new THREE.PointLight(0xffd1a8, 0.6, 60);
  fill.position.set(-10, 12, -6);
  const hemi = new THREE.HemisphereLight(0xffffff, 0xead7c0, 0.5);
  scene.add(ambient, directional, fill, hemi);

  raycaster = new THREE.Raycaster();
  pointer = new THREE.Vector2();

  canvas.addEventListener("pointermove", handlePointerMove);
  canvas.addEventListener("click", handlePointerClick);
  canvas.addEventListener("pointerleave", scheduleTooltipHide);
  window.addEventListener("resize", handleResize);

  updateFloor(18, 18);
}

function initUI() {
  topNInput.addEventListener("input", () => {
    topNValue.textContent = topNInput.value;
    rebuildHistogram();
  });

  bucketSelect.addEventListener("change", rebuildHistogram);
  roleFilter.addEventListener("change", rebuildHistogram);

  fileInput.addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) {
      return;
    }
    try {
      const text = await file.text();
      state.rawData = JSON.parse(text);
      rebuildHistogram();
    } catch (error) {
      stats.textContent = "Could not parse JSON. Double-check the file.";
    }
  });

  loadSampleButton.addEventListener("click", () => {
    state.rawData = sampleData();
    rebuildHistogram();
  });

  topNValue.textContent = topNInput.value;
}

function rebuildHistogram() {
  if (!state.rawData) {
    return;
  }

  state.messages = extractMessages(state.rawData);

  if (!state.messages.length) {
    stats.textContent = "No messages found. Try a different JSON export.";
    clearBars();
    return;
  }

  const settings = {
    topN: Number(topNInput.value),
    bucket: bucketSelect.value,
    roleFilter: roleFilter.value,
  };

  state.histogram = buildHistogram(state.messages, settings);
  updateStats(state.histogram);
  updateAxisLists(state.histogram);
  updateAxisLabels(state.histogram);
  updateWordList(state.histogram);
  updateScene(state.histogram);
}

function extractMessages(data) {
  const messages = [];

  if (Array.isArray(data)) {
    if (data.length && data[0] && data[0].mapping) {
      data.forEach((conversation) => messages.push(...readConversation(conversation)));
    } else {
      data.forEach((entry) => messages.push(...readMessageEntry(entry)));
    }
  } else if (data && typeof data === "object") {
    if (Array.isArray(data.conversations)) {
      data.conversations.forEach((conversation) =>
        messages.push(...readConversation(conversation))
      );
    } else if (data.mapping || data.messages) {
      messages.push(...readConversation(data));
    } else if (Array.isArray(data.items)) {
      data.items.forEach((entry) => messages.push(...readMessageEntry(entry)));
    }
  }

  return messages
    .map((message, index) => ({
      text: message.text,
      date: message.date,
      role: message.role,
      index,
    }))
    .filter((message) => message.text);
}

function readConversation(conversation) {
  const entries = [];

  if (Array.isArray(conversation.messages)) {
    conversation.messages.forEach((message) => entries.push(...readMessageEntry(message)));
  }

  if (conversation.mapping) {
    Object.values(conversation.mapping).forEach((node) => {
      if (!node || !node.message) {
        return;
      }
      entries.push(...readMessageEntry(node.message));
    });
  }

  return entries;
}

function readMessageEntry(message) {
  if (!message || typeof message !== "object") {
    return [];
  }

  const roleRaw = message.role || message.author?.role || message.speaker;
  const role = normalizeRole(roleRaw);
  if (role === "tool") {
    return [];
  }

  const content = normalizeContent(message.content || message.text || message.message);
  const text = content.trim();
  if (!text) {
    return [];
  }

  const date = toDate(
    message.create_time ||
      message.timestamp ||
      message.created_at ||
      message.update_time ||
      message.time
  );

  return [{ text, date, role }];
}

function normalizeContent(content) {
  if (!content) {
    return "";
  }
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content.join(" ");
  }
  if (typeof content === "object") {
    if (Array.isArray(content.parts)) {
      return content.parts.join(" ");
    }
    if (typeof content.text === "string") {
      return content.text;
    }
    if (Array.isArray(content.text)) {
      return content.text.join(" ");
    }
    if (typeof content.content === "string") {
      return content.content;
    }
  }
  return "";
}

function normalizeRole(role) {
  if (!role) {
    return "unknown";
  }
  const lower = String(role).toLowerCase();
  if (lower === "human") {
    return "user";
  }
  if (lower === "bot") {
    return "assistant";
  }
  return lower;
}

function toDate(value) {
  if (!value) {
    return null;
  }
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed);
    }
    const asNumber = Number(value);
    if (!Number.isNaN(asNumber)) {
      value = asNumber;
    } else {
      return null;
    }
  }
  if (typeof value === "number") {
    const normalized = value < 1e12 ? value * 1000 : value;
    const date = new Date(normalized);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function buildHistogram(messages, settings) {
  const filteredMessages =
    settings.roleFilter === "all"
      ? messages
      : messages.filter((message) => message.role === settings.roleFilter);

  const perBucket = new Map();
  const bucketTotals = new Map();
  const totals = new Map();
  const buckets = new Map();

  const useFallback = filteredMessages.every((message) => !message.date);
  const fallbackSize = 20;

  filteredMessages.forEach((message, index) => {
    const bucketInfo = getBucketInfo(message, index, settings.bucket, useFallback, fallbackSize);
    if (!bucketInfo) {
      return;
    }

    const { key, order } = bucketInfo;
    if (!buckets.has(key)) {
      buckets.set(key, order);
    }

    let bucketCounts = perBucket.get(key);
    if (!bucketCounts) {
      bucketCounts = new Map();
      perBucket.set(key, bucketCounts);
    }

    const tokens = tokenize(message.text, settings);
    tokens.forEach((token) => {
      bucketCounts.set(token, (bucketCounts.get(token) || 0) + 1);
      totals.set(token, (totals.get(token) || 0) + 1);
    });
    bucketTotals.set(key, (bucketTotals.get(key) || 0) + tokens.length);
  });

  const sortedBuckets = Array.from(buckets.entries())
    .sort((a, b) => a[1] - b[1])
    .map((entry) => entry[0]);

  const topWords = Array.from(totals.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, settings.topN);

  const words = topWords.map((entry) => entry[0]);
  const wordTotals = topWords.map((entry) => ({ word: entry[0], count: entry[1] }));

  const matrix = [];
  const bucketTotalsSorted = [];
  let maxValue = 1;
  let totalWordCount = 0;

  sortedBuckets.forEach((bucketKey) => {
    const bucketCounts = perBucket.get(bucketKey) || new Map();
    const row = words.map((word) => {
      const value = bucketCounts.get(word) || 0;
      if (value > maxValue) {
        maxValue = value;
      }
      totalWordCount += value;
      return value;
    });
    matrix.push(row);
    bucketTotalsSorted.push(bucketTotals.get(bucketKey) || 0);
  });

  let maxShare = 0;
  matrix.forEach((row, rowIndex) => {
    const bucketTotal = bucketTotalsSorted[rowIndex] || 0;
    row.forEach((value) => {
      const ratio = bucketTotal > 0 ? value / bucketTotal : 0;
      if (ratio > maxShare) {
        maxShare = ratio;
      }
    });
  });

  return {
    words,
    times: sortedBuckets,
    matrix,
    maxValue,
    maxShare,
    wordTotals,
    bucketTotals: bucketTotalsSorted,
    totalMessages: filteredMessages.length,
    totalWordCount,
    useFallback,
    roleFilter: settings.roleFilter,
  };
}

function getBucketInfo(message, index, bucketType, useFallback, fallbackSize) {
  if (useFallback) {
    const bucketIndex = Math.floor(index / fallbackSize);
    return { key: `Chunk ${bucketIndex + 1}`, order: bucketIndex };
  }

  if (!message.date) {
    return null;
  }

  const date = new Date(message.date);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  if (bucketType === "day") {
    return { key: toIsoDate(date), order: date.getTime() };
  }

  if (bucketType === "week") {
    const weekStart = getWeekStart(date);
    return { key: toIsoDate(weekStart), order: weekStart.getTime() };
  }

  const monthKey = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
  return { key: monthKey, order: Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) };
}

function getWeekStart(date) {
  const day = date.getUTCDay();
  const diff = (day + 6) % 7;
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  start.setUTCDate(start.getUTCDate() - diff);
  return start;
}

function toIsoDate(date) {
  return date.toISOString().slice(0, 10);
}

function tokenize(text, settings) {
  const matches = text.toLowerCase().match(/[a-z0-9']+/g);
  if (!matches) {
    return [];
  }

  return matches
    .map((token) => token.replace(/^'+|'+$/g, ""))
    .filter((token) => token.length > 0);
}

function updateScene(histogram) {
  clearBars();

  if (!histogram.words.length || !histogram.times.length) {
    stats.textContent = "Not enough data to build the skyline.";
    return;
  }

  const columns = histogram.words.length;
  const rows = histogram.times.length;

  const maxSpan = 24;
  const spacingTime = Math.max(0.7, Math.min(1.6, maxSpan / rows));
  const spacingWord = Math.max(0.7, Math.min(1.6, maxSpan / columns));
  barDimensions = { width: spacingTime * 0.7, depth: spacingWord * 0.7 };

  wordLabels = histogram.words;
  timeLabels = histogram.times;
  const bucketTotals = histogram.bucketTotals || [];
  const maxShare = histogram.maxShare || 0;

  const count = columns * rows;
  barGeometry = new THREE.BoxGeometry(1, 1, 1);
  const materialTemplate = new THREE.MeshBasicMaterial({ color: 0xffffff });
  barGroup = new THREE.Group();
  barMeshes = new Array(count);

  basePositions = new Array(count);
  baseColors = new Array(count);
  currentHeights = new Array(count).fill(0.02);
  targetHeights = new Array(count).fill(0.02);

  const maxHeight = 12;
  const coolColor = new THREE.Color(0x4fd1c5);
  const warmColor = new THREE.Color(0xff8f3d);

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const instanceId = row * columns + column;
      const value = histogram.matrix[row][column];
      const height = value === 0 ? 0.01 : Math.max(0.2, (value / histogram.maxValue) * maxHeight);

      const x = (row - (rows - 1) / 2) * spacingTime;
      const z = (column - (columns - 1) / 2) * spacingWord;

      basePositions[instanceId] = new THREE.Vector3(x, 0, z);
      targetHeights[instanceId] = height;

      const bucketTotal = bucketTotals[row] || 0;
      const ratio = bucketTotal > 0 ? value / bucketTotal : 0;
      const scaled =
        maxShare > 0 ? Math.log1p(ratio * 100) / Math.log1p(maxShare * 100) : 0;
      const color = coolColor.clone().lerp(warmColor, scaled);
      baseColors[instanceId] = color.clone();

      const material = materialTemplate.clone();
      material.color.copy(color);
      const mesh = new THREE.Mesh(barGeometry, material);
      mesh.userData = { instanceId, row, column };
      barMeshes[instanceId] = mesh;
      updateInstanceMatrix(instanceId, currentHeights[instanceId]);
      barGroup.add(mesh);
    }
  }

  scene.add(barGroup);

  const width = rows * spacingTime + 6;
  const depth = columns * spacingWord + 6;
  updateFloor(width, depth);

  resetCamera(width, depth);

  hoverInstance = null;
  pinnedInstance = null;
  tooltip.classList.add("hidden");
}

function clearBars() {
  if (barGroup) {
    barGroup.traverse((child) => {
      if (child.isMesh && child.material) {
        child.material.dispose();
      }
    });
    scene.remove(barGroup);
    barGroup = null;
  }
  if (barGeometry) {
    barGeometry.dispose();
    barGeometry = null;
  }
  barMeshes = [];
  if (highlightMesh) {
    highlightMesh.geometry.dispose();
    highlightMesh.material.dispose();
    scene.remove(highlightMesh);
    highlightMesh = null;
  }
  colorHighlightInstance = null;
}

function updateFloor(width, depth) {
  if (floorMesh) {
    floorMesh.geometry.dispose();
    floorMesh.material.dispose();
    scene.remove(floorMesh);
  }
  if (gridHelper) {
    scene.remove(gridHelper);
  }

  const geometry = new THREE.PlaneGeometry(width, depth);
  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.85,
    metalness: 0.05,
    transparent: true,
    opacity: 0.6,
  });
  floorMesh = new THREE.Mesh(geometry, material);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.y = 0;
  scene.add(floorMesh);

  const gridSize = Math.max(width, depth);
  const divisions = Math.max(10, Math.floor(gridSize / 1.2));
  gridHelper = new THREE.GridHelper(gridSize, divisions, 0xc7c1b5, 0xd8d2c5);
  gridHelper.position.y = 0.01;
  scene.add(gridHelper);
}

function resetCamera(width, depth) {
  const distance = Math.max(width, depth) * 0.8;
  camera.position.set(distance, distance * 0.7, distance);
  controls.target.set(0, 2.5, 0);
  controls.update();
}

function updateInstanceMatrix(instanceId, height) {
  const base = basePositions[instanceId];
  const mesh = barMeshes[instanceId];
  if (!base || !mesh) {
    return;
  }

  scratchPosition.set(base.x, height / 2, base.z);
  scratchQuaternion.set(0, 0, 0, 1);
  scratchScale.set(barDimensions.width, height, barDimensions.depth);
  scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
  mesh.position.copy(scratchPosition);
  mesh.scale.set(scratchScale.x, scratchScale.y, scratchScale.z);
}

function updateWordList(histogram) {
  if (!histogram.wordTotals.length) {
    wordList.textContent = "No words to display.";
    return;
  }

  wordList.innerHTML = histogram.wordTotals
    .map(
      (item) =>
        `<div class="word-chip"><span>${item.word}</span><span>${item.count}</span></div>`
    )
    .join("");
}

function updateAxisLists(histogram) {
  if (!histogram.words.length || !histogram.times.length) {
    wordAxis.textContent = "No axis data yet.";
    timeAxis.textContent = "No axis data yet.";
    return;
  }

  wordAxis.innerHTML = histogram.wordTotals
    .map(
      (item, index) =>
        `<div class="axis-item"><span class="axis-index">${index + 1}</span><span>${item.word}</span><span class="axis-count">${item.count}</span></div>`
    )
    .join("");

  timeAxis.innerHTML = histogram.times
    .map(
      (label, index) =>
        `<div class="axis-item"><span class="axis-index">${index + 1}</span><span>${label}</span><span class="axis-count"></span></div>`
    )
    .join("");
}

function updateAxisLabels(histogram) {
  if (!histogram.words.length || !histogram.times.length) {
    wordStart.textContent = "Rank 1";
    wordEnd.textContent = "Rank N";
    timeStart.textContent = "Oldest";
    timeEnd.textContent = "Newest";
    return;
  }

  wordStart.textContent = `Back: #1 ${histogram.words[0]}`;
  wordEnd.textContent = `Front: #${histogram.words.length} ${histogram.words.at(-1)}`;
  timeStart.textContent = `Oldest: ${histogram.times[0]}`;
  timeEnd.textContent = `Newest: ${histogram.times.at(-1)}`;
}

function updateStats(histogram) {
  const bucketLabel = histogram.useFallback
    ? "Using message order (no timestamps found)."
    : `Buckets: ${histogram.times.length}`;
  const roleLabel =
    histogram.roleFilter === "all"
      ? "Roles: all"
      : `Roles: ${histogram.roleFilter}`;

  stats.textContent = `Messages: ${histogram.totalMessages} | Total words: ${histogram.totalWordCount} | ${roleLabel} | ${bucketLabel}`;
}

function animate() {
  requestAnimationFrame(animate);
  controls.update();

  if (barGroup) {
    for (let i = 0; i < currentHeights.length; i += 1) {
      const target = targetHeights[i];
      const current = currentHeights[i];
      const next = current + (target - current) * 0.08;
      if (Math.abs(next - current) > 0.001) {
        currentHeights[i] = next;
        updateInstanceMatrix(i, next);
      }
    }
    updateHighlight();
  }

  renderer.render(scene, camera);
}

function updateHighlight() {
  const activeInstance = pinnedInstance ?? hoverInstance;
  if (activeInstance === null || !barGroup) {
    if (highlightMesh) {
      highlightMesh.visible = false;
    }
    return;
  }

  const height = currentHeights[activeInstance] || 0.01;
  if (!highlightMesh) {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshBasicMaterial({ color: 0x1c8e8e, wireframe: true });
    highlightMesh = new THREE.Mesh(geometry, material);
    scene.add(highlightMesh);
  }

  const base = basePositions[activeInstance];
  highlightMesh.position.set(base.x, height / 2, base.z);
  highlightMesh.scale.set(barDimensions.width * 1.08, height * 1.05, barDimensions.depth * 1.08);
  highlightMesh.visible = true;
}

function handlePointerMove(event) {
  if (!barGroup || pinnedInstance !== null) {
    return;
  }

  const rect = canvas.getBoundingClientRect();
  pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

  raycaster.setFromCamera(pointer, camera);
  const intersects = raycaster.intersectObject(barGroup, true);

  if (intersects.length) {
    const hit = intersects[0].object;
    const instanceId = hit.userData?.instanceId;
    if (instanceId === undefined) {
      return;
    }
    if (tooltipHideTimer) {
      clearTimeout(tooltipHideTimer);
      tooltipHideTimer = null;
    }
    hoverInstance = instanceId;
    setColorHighlight(hoverInstance);
    showTooltip(instanceId, event.clientX - rect.left, event.clientY - rect.top);
  } else {
    scheduleTooltipHide();
  }
}

function handlePointerClick(event) {
  if (!barGroup) {
    return;
  }

  const rect = canvas.getBoundingClientRect();
  const hitId = hoverInstance;

  if (hitId !== null) {
    if (pinnedInstance === hitId) {
      pinnedInstance = null;
      tooltip.classList.add("hidden");
      setColorHighlight(hitId);
      return;
    }
    pinnedInstance = hitId;
    pinnedPosition = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    showTooltip(hitId, pinnedPosition.x, pinnedPosition.y, true);
    setColorHighlight(pinnedInstance);
    return;
  }

  if (pinnedInstance !== null) {
    pinnedInstance = null;
    tooltip.classList.add("hidden");
    clearHover();
  }
}

function clearHover() {
  hoverInstance = null;
  tooltip.classList.add("hidden");
  if (pinnedInstance === null) {
    setColorHighlight(null);
  }
}

function scheduleTooltipHide() {
  if (pinnedInstance !== null) {
    return;
  }
  if (tooltipHideTimer) {
    clearTimeout(tooltipHideTimer);
  }
  tooltipHideTimer = setTimeout(() => {
    if (pinnedInstance !== null) {
      return;
    }
    if (hoverInstance !== null) {
      setColorHighlight(null);
    }
    hoverInstance = null;
    tooltip.classList.add("hidden");
    tooltipHideTimer = null;
  }, TOOLTIP_HIDE_DELAY);
}

function setColorHighlight(instanceId) {
  if (!barGroup) {
    return;
  }

  if (instanceId === null) {
    if (colorHighlightInstance !== null) {
      restoreColor(colorHighlightInstance);
    }
    colorHighlightInstance = null;
    return;
  }

  if (colorHighlightInstance !== null && colorHighlightInstance !== instanceId) {
    restoreColor(colorHighlightInstance);
  }

  const mesh = barMeshes[instanceId];
  if (!mesh) {
    return;
  }

  const color = new THREE.Color(0xfff0c7);
  mesh.material.color.copy(color);
  colorHighlightInstance = instanceId;
}

function restoreColor(instanceId) {
  if (!barGroup || !baseColors[instanceId]) {
    return;
  }

  const mesh = barMeshes[instanceId];
  if (!mesh) {
    return;
  }

  const color = baseColors[instanceId];
  mesh.material.color.copy(color);
}

function showTooltip(instanceId, x, y, pinned = false) {
  if (instanceId === null || !barGroup) {
    return;
  }

  const columns = wordLabels.length;
  const row = Math.floor(instanceId / columns);
  const column = instanceId % columns;
  const word = wordLabels[column];
  const time = timeLabels[row];
  const value = state.histogram.matrix[row]?.[column] ?? 0;
  const bucketTotal = state.histogram.bucketTotals?.[row] ?? 0;
  const ratio = bucketTotal > 0 ? value / bucketTotal : 0;
  const percent = (ratio * 100).toFixed(1);
  const wordRank = column + 1;
  const timeIndex = row + 1;
  const totalWords = wordLabels.length;
  const totalTimes = timeLabels.length;

  tooltip.innerHTML = `
    <strong>${word}</strong><br />
    <span>Popularity across all time: #${wordRank} (${totalWords} words total)</span><br />
    <span>This bar's time period: ${time} (${timeIndex}/${totalTimes})</span><br />
    <span>Times this word appears in this period: ${value}</span><br />
    <span>Dominance in time slice: ${percent}%</span>
  `;

  tooltip.style.left = `${Math.min(x + 18, canvas.clientWidth - 220)}px`;
  tooltip.style.top = `${Math.min(y + 18, canvas.clientHeight - 120)}px`;
  tooltip.classList.remove("hidden");

  if (pinned) {
    tooltip.innerHTML += "<br /><em>Pinned</em>";
  }
}

function handleResize() {
  const { width, height } = canvas.getBoundingClientRect();
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
}

function sampleData() {
  const now = Date.now();
  return [
    {
      create_time: (now - 1000 * 60 * 60 * 24 * 30) / 1000,
      content: "planning a product launch, refining the pitch, and defining success metrics",
    },
    {
      create_time: (now - 1000 * 60 * 60 * 24 * 25) / 1000,
      content: "reviewing user feedback and mapping insights to roadmap themes",
    },
    {
      create_time: (now - 1000 * 60 * 60 * 24 * 21) / 1000,
      content: "designing the dashboard layout with a stronger narrative",
    },
    {
      create_time: (now - 1000 * 60 * 60 * 24 * 18) / 1000,
      content: "testing onboarding copy and verifying analytics events",
    },
    {
      create_time: (now - 1000 * 60 * 60 * 24 * 15) / 1000,
      content: "comparing retention cohorts and running qualitative interviews",
    },
    {
      create_time: (now - 1000 * 60 * 60 * 24 * 10) / 1000,
      content: "optimizing the release checklist and drafting a launch email",
    },
    {
      create_time: (now - 1000 * 60 * 60 * 24 * 6) / 1000,
      content: "monitoring support tickets and creating a bug bash plan",
    },
    {
      create_time: (now - 1000 * 60 * 60 * 24 * 2) / 1000,
      content: "measuring adoption after launch and preparing next steps",
    },
  ];
}
