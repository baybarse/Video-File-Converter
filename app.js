// ClipForge — Full Video Toolkit
// Load ffmpeg from same-origin /vendor (CDN workers fail under browser security rules).
import { FFmpeg } from "/vendor/ffmpeg/index.js";
import { fetchFile, toBlobURL } from "/vendor/util/index.js";

// ─── Tool metadata ──────────────────────────────────────────────────────────
const TOOLS = {
  gif:       { label: "Convert to GIF",       desc: "Convert a video clip into a looping GIF.",                       outputType: "image", ext: ".gif",  mime: "image/gif"  },
  resize:    { label: "Resize Video",          desc: "Scale video dimensions — keep or change aspect ratio.",          outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  crop:      { label: "Crop Video",            desc: "Trim the visible frame by width, height, and offsets.",          outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  rotate:    { label: "Rotate Video",          desc: "Rotate 90°, 180°, or 270° in a single pass.",                   outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  flip:      { label: "Flip Video",            desc: "Mirror video horizontally, vertically, or both.",                outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  reverse:   { label: "Reverse Video",         desc: "Play the clip backwards — great for effects and intros.",        outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  cut:       { label: "Cut Video",             desc: "Extract a segment with start time and duration.",                outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  speed:     { label: "Change Speed",          desc: "Speed up or slow down video (and audio).",                       outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  merge:     { label: "Merge Videos",          desc: "Concatenate multiple videos into one continuous file.",           outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  compress:  { label: "Compress Video",        desc: "Reduce file size with quality and preset controls.",             outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  audio:     { label: "Extract Audio",         desc: "Rip the audio track from a video file.",                         outputType: "audio", ext: ".mp3",  mime: "audio/mpeg" },
  mute:      { label: "Mute Video",            desc: "Remove the audio track while keeping video intact.",             outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  watermark: { label: "Add Watermark",         desc: "Overlay custom text on your video.",                             outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
  thumbnail: { label: "Extract Thumbnail",     desc: "Capture a single frame as a PNG or JPEG image.",                 outputType: "image", ext: ".png",  mime: "image/png"  },
  convert:   { label: "Convert Format",        desc: "Re-encode video to a different container format.",               outputType: "video", ext: ".mp4",  mime: "video/mp4"  },
};

// ─── DOM references ─────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);

const els = {
  toolTabs:      $("toolTabs"),
  toolDesc:      $("toolDesc"),
  dropZone:      $("dropZone"),
  fileInput:     $("fileInput"),
  mergeInput:    $("mergeInput"),
  pickBtn:       $("pickBtn"),
  changeFileBtn: $("changeFileBtn"),
  uploadIdle:    $("uploadIdle"),
  uploadReady:   $("uploadReady"),
  uploadTitle:   $("uploadTitle"),
  uploadHint:    $("uploadHint"),
  sourcePreview: $("sourcePreview"),
  fileName:      $("fileName"),
  fileStats:     $("fileStats"),
  mergeList:     $("mergeList"),
  convertBtn:    $("convertBtn"),
  runLabel:      $("runLabel"),
  status:        $("status"),
  progressWrap:  $("progressWrap"),
  progressBar:   $("progressBar"),
  outputEmpty:   $("outputEmpty"),
  outputReady:   $("outputReady"),
  gifPreview:    $("gifPreview"),
  videoPreview:  $("videoPreview"),
  audioPreview:  $("audioPreview"),
  imgPreview:    $("imgPreview"),
  previewFrame:  $("previewFrame"),
  outputSize:    $("outputSize"),
  outputDims:    $("outputDims"),
  outputExtra:   $("outputExtra"),
  downloadBtn:   $("downloadBtn"),
  // CRF slider labels
  compressCrf:   $("compressCrf"),
  compressCrfLabel: $("compressCrfLabel"),
  watermarkOpacity: $("watermarkOpacity"),
  watermarkOpacityLabel: $("watermarkOpacityLabel"),
};

// ─── State ──────────────────────────────────────────────────────────────────
let currentTool = "gif";
/** @type {File | null} */
let selectedFile = null;
/** @type {File[]} */
let mergeFiles = [];
/** @type {string | null} */
let objectUrl = null;
/** @type {string | null} */
let outputUrl = null;

const ffmpeg = new FFmpeg();
let ffmpegReady = false;
let converting = false;
let handlersBound = false;

// ─── Helpers ────────────────────────────────────────────────────────────────
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDuration(sec) {
  if (!Number.isFinite(sec)) return "—";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function setStatus(message, type = "") {
  els.status.textContent = message;
  els.status.classList.remove("error", "success");
  if (type) els.status.classList.add(type);
}

function setProgress(ratio) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  els.progressBar.style.width = `${pct}%`;
  if (ratio > 0 && ratio < 1) {
    els.progressWrap.classList.remove("hidden");
  }
  if (ratio <= 0) {
    els.progressWrap.classList.add("hidden");
  }
}

function extFromName(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || "");
  return m ? `.${m[1].toLowerCase()}` : ".mp4";
}

function qualityFlags(quality) {
  switch (quality) {
    case "high":
      return { stats: "full", dither: "sierra2_4a", colors: 256 };
    case "low":
      return { stats: "diff", dither: "bayer:bayer_scale=5", colors: 128 };
    default:
      return { stats: "diff", dither: "floyd_steinberg", colors: 192 };
  }
}

// Convert hex color to ffmpeg-friendly format
function hexToFFmpegColor(hex, opacity) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const a = Math.round(opacity * 255);
  // ffmpeg uses format like 0xRRGGBBAA
  return `0x${hex.slice(1)}${a.toString(16).padStart(2, "0")}`;
}

// ─── Tab switching ──────────────────────────────────────────────────────────
function switchTool(tool) {
  if (!TOOLS[tool]) return;
  currentTool = tool;

  // Update tabs
  els.toolTabs.querySelectorAll(".tab").forEach((t) => {
    const isActive = t.dataset.tool === tool;
    t.classList.toggle("active", isActive);
    t.setAttribute("aria-selected", String(isActive));
  });

  // Update panels
  document.querySelectorAll(".tool-panel").forEach((p) => {
    p.classList.toggle("hidden", p.dataset.panel !== tool);
  });

  // Update description and button label
  els.toolDesc.textContent = TOOLS[tool].desc;
  els.runLabel.textContent = TOOLS[tool].label;

  // Merge requires multi-file upload
  if (tool === "merge") {
    els.uploadTitle.textContent = "Upload videos";
    els.uploadHint.textContent = "Select 2+ video files to merge";
  } else {
    els.uploadTitle.textContent = "Upload video";
    els.uploadHint.textContent = "Drag & drop or click to choose";
  }

  // Show/hide merge list
  els.mergeList.classList.toggle("hidden", tool !== "merge" || mergeFiles.length === 0);

  // Re-enable convert button if file loaded
  if (tool === "merge") {
    els.convertBtn.disabled = mergeFiles.length < 2;
  } else {
    els.convertBtn.disabled = !selectedFile;
  }
}

// Tab click handlers
els.toolTabs.addEventListener("click", (e) => {
  const tab = e.target.closest(".tab");
  if (!tab) return;
  switchTool(tab.dataset.tool);
});

// Read hash on load
function initToolFromHash() {
  const hash = location.hash.replace("#", "");
  if (TOOLS[hash]) {
    switchTool(hash);
  }
}

// ─── Interactive controls ───────────────────────────────────────────────────
// CRF slider label
if (els.compressCrf) {
  els.compressCrf.addEventListener("input", () => {
    const v = els.compressCrf.value;
    els.compressCrfLabel.textContent = `CRF ${v} — ${v < 25 ? "larger file, higher quality ←" : "smaller file, lower quality →"}`;
  });
}

// Watermark opacity label
if (els.watermarkOpacity) {
  els.watermarkOpacity.addEventListener("input", () => {
    els.watermarkOpacityLabel.textContent = `${Math.round(els.watermarkOpacity.value * 100)}%`;
  });
}

// ─── File handling ──────────────────────────────────────────────────────────
function pickFile() {
  if (currentTool === "merge") {
    els.mergeInput.click();
  } else {
    els.fileInput.click();
  }
}

/** @param {File} file */
function loadFile(file) {
  if (!file.type.startsWith("video/") && !/\.(mp4|webm|mov|avi|mkv|m4v|ogv)$/i.test(file.name)) {
    setStatus("Please select a valid video file.", "error");
    return;
  }

  selectedFile = file;

  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(file);

  els.sourcePreview.src = objectUrl;
  els.fileName.textContent = file.name;
  els.fileStats.textContent = formatBytes(file.size);

  els.uploadIdle.classList.add("hidden");
  els.uploadReady.classList.remove("hidden");
  if (currentTool !== "merge") {
    els.convertBtn.disabled = false;
  }
  setStatus("Video loaded. Adjust parameters and press the button.");

  els.sourcePreview.onloadedmetadata = () => {
    const d = els.sourcePreview.duration;
    els.fileStats.textContent = `${formatBytes(file.size)} · ${formatDuration(d)} · ${els.sourcePreview.videoWidth}×${els.sourcePreview.videoHeight}`;
  };
}

/** @param {FileList} files */
function loadMergeFiles(files) {
  mergeFiles = Array.from(files).filter(
    (f) => f.type.startsWith("video/") || /\.(mp4|webm|mov|avi|mkv|m4v|ogv)$/i.test(f.name)
  );
  if (mergeFiles.length < 2) {
    setStatus("Please select at least 2 video files to merge.", "error");
    return;
  }

  // Show first file in preview
  loadFile(mergeFiles[0]);

  // Build merge list
  els.mergeList.innerHTML = "";
  els.mergeList.classList.remove("hidden");
  mergeFiles.forEach((f, i) => {
    const div = document.createElement("div");
    div.className = "merge-item";
    div.innerHTML = `<span class="merge-index">${i + 1}</span> <span class="merge-name">${f.name}</span> <span class="merge-size">${formatBytes(f.size)}</span>`;
    els.mergeList.appendChild(div);
  });

  els.convertBtn.disabled = false;
  setStatus(`${mergeFiles.length} videos selected for merging.`);
}

// ─── ffmpeg init ────────────────────────────────────────────────────────────
async function ensureFFmpeg() {
  if (ffmpegReady) return;

  setStatus("Loading converter (may take a moment on first use)…");
  setProgress(0.05);

  const coreBase = `${window.location.origin}/vendor/core`;

  if (!handlersBound) {
    ffmpeg.on("log", ({ message }) => {
      if (message && /error|fail/i.test(message)) {
        console.warn("[ffmpeg]", message);
      }
    });

    ffmpeg.on("progress", ({ progress }) => {
      const p = Math.min(0.95, 0.15 + Math.max(0, progress) * 0.8);
      setProgress(p);
      setStatus(`Processing… ${Math.round(p * 100)}%`);
    });
    handlersBound = true;
  }

  const coreURL = await toBlobURL(`${coreBase}/ffmpeg-core.js`, "text/javascript");
  const wasmURL = await toBlobURL(`${coreBase}/ffmpeg-core.wasm`, "application/wasm");

  await ffmpeg.load({
    coreURL,
    wasmURL,
    classWorkerURL: `${window.location.origin}/vendor/ffmpeg/worker.js`,
  });

  ffmpegReady = true;
  setProgress(0.1);
}

// ─── Clean previous output ──────────────────────────────────────────────────
function cleanOutput() {
  els.gifPreview.classList.add("hidden");
  els.videoPreview.classList.add("hidden");
  els.audioPreview.classList.add("hidden");
  els.imgPreview.classList.add("hidden");
  els.videoPreview.pause();
  els.audioPreview.pause();
  if (outputUrl) URL.revokeObjectURL(outputUrl);
  outputUrl = null;
}

// ─── Show output ────────────────────────────────────────────────────────────
function showOutput(blob, fileName, extraInfo = "") {
  cleanOutput();
  outputUrl = URL.createObjectURL(blob);

  const tool = TOOLS[currentTool];

  if (tool.outputType === "image" && currentTool === "gif") {
    els.gifPreview.src = outputUrl;
    els.gifPreview.classList.remove("hidden");
  } else if (tool.outputType === "image") {
    els.imgPreview.src = outputUrl;
    els.imgPreview.classList.remove("hidden");
  } else if (tool.outputType === "audio") {
    els.audioPreview.src = outputUrl;
    els.audioPreview.classList.remove("hidden");
  } else {
    els.videoPreview.src = outputUrl;
    els.videoPreview.classList.remove("hidden");
  }

  els.downloadBtn.href = outputUrl;
  els.downloadBtn.download = fileName;

  els.outputEmpty.classList.add("hidden");
  els.outputReady.classList.remove("hidden");

  els.outputSize.textContent = formatBytes(blob.size);
  els.outputDims.textContent = extraInfo || tool.outputType;
  els.outputExtra.textContent = currentTool.toUpperCase();
}

// ─── Tool implementations ───────────────────────────────────────────────────

async function processGif(inputName) {
  const start = Math.max(0, Number($("gifStart").value) || 0);
  let duration = Number($("gifDuration").value);
  if (!Number.isFinite(duration) || duration < 0) duration = 3;
  const fps = Math.min(30, Math.max(1, Math.round(Number($("gifFps").value) || 12)));
  const width = Math.min(1280, Math.max(32, Math.round(Number($("gifWidth").value) || 480)));
  const quality = $("gifQuality").value || "medium";
  const loop = $("gifLoop").checked;
  const q = qualityFlags(quality);

  const outName = "output.gif";

  // Clean previous
  for (const name of ["palette.png", outName]) {
    try { await ffmpeg.deleteFile(name); } catch { /* ok */ }
  }

  setStatus("Generating palette…");
  const timeArgs = ["-ss", String(start)];
  const durationArgs = duration > 0 ? ["-t", String(duration)] : [];
  const vfPalette = `fps=${fps},scale=${width}:-1:flags=lanczos,palettegen=max_colors=${q.colors}:stats_mode=${q.stats}`;
  await ffmpeg.exec([...timeArgs, ...durationArgs, "-i", inputName, "-vf", vfPalette, "-y", "palette.png"]);

  setProgress(0.45);
  setStatus("Creating GIF…");
  const vfUse = `fps=${fps},scale=${width}:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=${q.dither}`;
  const loopArgs = loop ? ["-loop", "0"] : ["-loop", "-1"];
  await ffmpeg.exec([...timeArgs, ...durationArgs, "-i", inputName, "-i", "palette.png", "-filter_complex", vfUse, ...loopArgs, "-y", outName]);

  const out = await ffmpeg.readFile(outName);
  const bytes = out instanceof Uint8Array ? out : new Uint8Array(out);
  const blob = new Blob([bytes], { type: "image/gif" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}.gif`, `${fps} fps · ${width}px`);
}

async function processResize(inputName) {
  const w = Math.max(16, Math.round(Number($("resizeWidth").value) || 1280));
  const h = Math.max(16, Math.round(Number($("resizeHeight").value) || 720));
  const keepRatio = $("resizeKeepRatio").checked;
  const outName = "output.mp4";

  const scale = keepRatio ? `scale=${w}:-2` : `scale=${w}:${h}`;
  await ffmpeg.exec(["-i", inputName, "-vf", scale, "-c:a", "copy", "-y", outName]);

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}_resized.mp4`, `${w}${keepRatio ? "×auto" : `×${h}`}`);
}

async function processCrop(inputName) {
  const cw = Math.max(2, Math.round(Number($("cropW").value) || 640));
  const ch = Math.max(2, Math.round(Number($("cropH").value) || 360));
  const cx = Math.max(0, Math.round(Number($("cropX").value) || 0));
  const cy = Math.max(0, Math.round(Number($("cropY").value) || 0));
  const outName = "output.mp4";

  await ffmpeg.exec(["-i", inputName, "-vf", `crop=${cw}:${ch}:${cx}:${cy}`, "-c:a", "copy", "-y", outName]);

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}_cropped.mp4`, `${cw}×${ch}`);
}

async function processRotate(inputName) {
  const angle = $("rotateAngle").value;
  const outName = "output.mp4";
  let vf;

  if (angle === "90") vf = "transpose=1";
  else if (angle === "270") vf = "transpose=2";
  else vf = "transpose=2,transpose=2"; // 180°

  await ffmpeg.exec(["-i", inputName, "-vf", vf, "-c:a", "copy", "-y", outName]);

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}_rotated.mp4`, `${angle}°`);
}

async function processFlip(inputName) {
  const dir = $("flipDirection").value;
  const outName = "output.mp4";
  let vf;

  if (dir === "horizontal") vf = "hflip";
  else if (dir === "vertical") vf = "vflip";
  else vf = "hflip,vflip";

  await ffmpeg.exec(["-i", inputName, "-vf", vf, "-c:a", "copy", "-y", outName]);

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}_flipped.mp4`, dir);
}

async function processReverse(inputName) {
  const outName = "output.mp4";
  // Reverse video; try reversing audio too, but some inputs may not have audio
  try {
    await ffmpeg.exec(["-i", inputName, "-vf", "reverse", "-af", "areverse", "-y", outName]);
  } catch {
    // Fallback: reverse video only (no audio)
    await ffmpeg.exec(["-i", inputName, "-vf", "reverse", "-an", "-y", outName]);
  }

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}_reversed.mp4`, "Reversed");
}

async function processCut(inputName) {
  const start = Math.max(0, Number($("cutStart").value) || 0);
  const duration = Math.max(0.1, Number($("cutDuration").value) || 5);
  const accurate = $("cutAccurate").checked;
  const outName = "output.mp4";

  if (accurate) {
    // Re-encode for frame-accurate cuts
    await ffmpeg.exec(["-ss", String(start), "-i", inputName, "-t", String(duration), "-y", outName]);
  } else {
    // Stream copy (fast but may have keyframe issues)
    await ffmpeg.exec(["-ss", String(start), "-i", inputName, "-t", String(duration), "-c", "copy", "-y", outName]);
  }

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}_cut.mp4`, `${start}s + ${duration}s`);
}

async function processSpeed(inputName) {
  const factor = Math.max(0.25, Math.min(4, Number($("speedFactor").value) || 1.5));
  const adjustAudio = $("speedAudio").checked;
  const outName = "output.mp4";

  const pts = (1 / factor).toFixed(4);
  const videoFilter = `setpts=${pts}*PTS`;

  if (adjustAudio) {
    // atempo only supports 0.5–2.0 range, chain for extremes
    let atempoFilters = [];
    let remaining = factor;
    while (remaining > 2.0) {
      atempoFilters.push("atempo=2.0");
      remaining /= 2.0;
    }
    while (remaining < 0.5) {
      atempoFilters.push("atempo=0.5");
      remaining /= 0.5;
    }
    atempoFilters.push(`atempo=${remaining.toFixed(4)}`);
    const audioFilter = atempoFilters.join(",");

    try {
      await ffmpeg.exec(["-i", inputName, "-filter:v", videoFilter, "-filter:a", audioFilter, "-y", outName]);
    } catch {
      // Fallback without audio
      await ffmpeg.exec(["-i", inputName, "-filter:v", videoFilter, "-an", "-y", outName]);
    }
  } else {
    await ffmpeg.exec(["-i", inputName, "-filter:v", videoFilter, "-an", "-y", outName]);
  }

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}_${factor}x.mp4`, `${factor}× speed`);
}

async function processMerge() {
  if (mergeFiles.length < 2) return;
  const reencode = $("mergeReencode").checked;
  const outName = "output.mp4";

  setStatus("Writing files to memory…");
  const inputNames = [];
  for (let i = 0; i < mergeFiles.length; i++) {
    const name = `merge_${i}${extFromName(mergeFiles[i].name)}`;
    inputNames.push(name);
    const data = await fetchFile(mergeFiles[i]);
    await ffmpeg.writeFile(name, data);
    setProgress(0.1 + (i / mergeFiles.length) * 0.2);
  }

  if (reencode) {
    // Re-encode all to common format then concat
    const tsNames = [];
    for (let i = 0; i < inputNames.length; i++) {
      const tsName = `merge_${i}.ts`;
      tsNames.push(tsName);
      setStatus(`Re-encoding clip ${i + 1}/${inputNames.length}…`);
      await ffmpeg.exec(["-i", inputNames[i], "-c:v", "libx264", "-c:a", "aac", "-bsf:v", "h264_mp4toannexb", "-f", "mpegts", "-y", tsName]);
      setProgress(0.3 + (i / inputNames.length) * 0.4);
    }
    const concatStr = `concat:${tsNames.join("|")}`;
    setStatus("Merging clips…");
    await ffmpeg.exec(["-i", concatStr, "-c", "copy", "-bsf:a", "aac_adtstoasc", "-y", outName]);
  } else {
    // Fast concat using concat demuxer
    const listContent = inputNames.map((n) => `file '${n}'`).join("\n");
    await ffmpeg.writeFile("filelist.txt", new TextEncoder().encode(listContent));
    setStatus("Merging clips…");
    await ffmpeg.exec(["-f", "concat", "-safe", "0", "-i", "filelist.txt", "-c", "copy", "-y", outName]);
  }

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  showOutput(blob, "merged.mp4", `${mergeFiles.length} clips`);

  // Cleanup
  for (const n of inputNames) {
    try { await ffmpeg.deleteFile(n); } catch { /* ok */ }
  }
}

async function processCompress(inputName) {
  const crf = Number($("compressCrf").value) || 28;
  const preset = $("compressPreset").value || "medium";
  const maxW = Number($("compressMaxW").value) || 0;
  const outName = "output.mp4";

  const args = ["-i", inputName, "-c:v", "libx264", "-crf", String(crf), "-preset", preset, "-c:a", "aac"];
  if (maxW > 0) {
    args.push("-vf", `scale='min(${maxW},iw)':-2`);
  }
  args.push("-y", outName);

  await ffmpeg.exec(args);

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  const savedPct = selectedFile.size > 0 ? Math.round((1 - blob.size / selectedFile.size) * 100) : 0;
  showOutput(blob, `${base}_compressed.mp4`, `CRF ${crf} · ${savedPct > 0 ? savedPct + "% smaller" : "processed"}`);
}

async function processAudio(inputName) {
  const format = $("audioFormat").value || "mp3";
  const bitrate = $("audioBitrate").value || "192k";

  let outName, codec, mime;
  switch (format) {
    case "wav":
      outName = "output.wav"; codec = "pcm_s16le"; mime = "audio/wav"; break;
    case "aac":
      outName = "output.m4a"; codec = "aac"; mime = "audio/mp4"; break;
    case "opus":
      outName = "output.ogg"; codec = "libopus"; mime = "audio/ogg"; break;
    default:
      outName = "output.mp3"; codec = "libmp3lame"; mime = "audio/mpeg"; break;
  }

  const args = ["-i", inputName, "-vn"];
  if (format === "wav") {
    args.push("-acodec", codec);
  } else {
    args.push("-acodec", codec, "-b:a", bitrate);
  }
  args.push("-y", outName);

  await ffmpeg.exec(args);

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: mime });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}.${format === "aac" ? "m4a" : format === "opus" ? "ogg" : format}`, `${format.toUpperCase()} · ${format === "wav" ? "lossless" : bitrate}`);
}

async function processMute(inputName) {
  const outName = "output.mp4";
  await ffmpeg.exec(["-i", inputName, "-an", "-c:v", "copy", "-y", outName]);

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}_muted.mp4`, "Audio removed");
}

async function processWatermark(inputName) {
  const text = $("watermarkText").value || "ClipForge";
  const pos = $("watermarkPos").value || "bottom-right";
  const fontSize = Math.max(8, Math.min(120, Number($("watermarkSize").value) || 24));
  const color = $("watermarkColor").value || "#ffffff";
  const opacity = Number($("watermarkOpacity").value) || 0.7;
  const outName = "output.mp4";

  const ffColor = hexToFFmpegColor(color, opacity);

  let x, y;
  switch (pos) {
    case "top-left":     x = "10"; y = "10"; break;
    case "top-right":    x = "w-tw-10"; y = "10"; break;
    case "bottom-left":  x = "10"; y = "h-th-10"; break;
    case "center":       x = "(w-tw)/2"; y = "(h-th)/2"; break;
    default:             x = "w-tw-10"; y = "h-th-10"; break; // bottom-right
  }

  // Escape special characters for ffmpeg drawtext
  const safeText = text.replace(/'/g, "'\\''").replace(/:/g, "\\:");

  const drawtext = `drawtext=text='${safeText}':fontsize=${fontSize}:fontcolor=${ffColor}:x=${x}:y=${y}`;
  await ffmpeg.exec(["-i", inputName, "-vf", drawtext, "-c:a", "copy", "-y", outName]);

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}_watermarked.mp4`, `"${text}" · ${pos}`);
}

async function processThumbnail(inputName) {
  const time = Math.max(0, Number($("thumbTime").value) || 1);
  const format = $("thumbFormat").value || "png";
  const outName = `output.${format}`;
  const mime = format === "jpg" ? "image/jpeg" : "image/png";

  await ffmpeg.exec(["-ss", String(time), "-i", inputName, "-vframes", "1", "-y", outName]);

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: mime });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}_thumb.${format}`, `Frame @ ${time}s`);
}

async function processConvert(inputName) {
  const format = $("convertFormat").value || "mp4";
  const crf = Number($("convertCrf").value) || 23;
  const outName = `output.${format}`;

  let args = ["-i", inputName];

  switch (format) {
    case "webm":
      args.push("-c:v", "libvpx-vp9", "-crf", String(crf), "-b:v", "0", "-c:a", "libopus");
      break;
    case "ogv":
      args.push("-c:v", "libtheora", "-q:v", String(Math.max(0, Math.min(10, Math.round((51 - crf) / 5)))), "-c:a", "libvorbis");
      break;
    case "avi":
      args.push("-c:v", "libx264", "-crf", String(crf), "-c:a", "aac");
      break;
    case "mov":
      args.push("-c:v", "libx264", "-crf", String(crf), "-c:a", "aac");
      break;
    case "mkv":
      args.push("-c:v", "libx264", "-crf", String(crf), "-c:a", "aac");
      break;
    default: // mp4
      args.push("-c:v", "libx264", "-crf", String(crf), "-c:a", "aac");
      break;
  }

  args.push("-y", outName);
  await ffmpeg.exec(args);

  const mimeMap = {
    mp4: "video/mp4", webm: "video/webm", avi: "video/x-msvideo",
    mov: "video/quicktime", mkv: "video/x-matroska", ogv: "video/ogg",
  };

  const out = await ffmpeg.readFile(outName);
  const blob = new Blob([out instanceof Uint8Array ? out : new Uint8Array(out)], { type: mimeMap[format] || "video/mp4" });
  const base = selectedFile.name.replace(/\.[^.]+$/, "") || "video";
  showOutput(blob, `${base}.${format}`, format.toUpperCase());
}

// ─── Main convert dispatcher ────────────────────────────────────────────────
async function convert() {
  if (converting) return;
  if (currentTool === "merge") {
    if (mergeFiles.length < 2) return;
  } else {
    if (!selectedFile) return;
  }

  converting = true;
  els.convertBtn.disabled = true;
  els.progressWrap.classList.remove("hidden");
  setProgress(0.02);
  setStatus("Preparing…");

  try {
    await ensureFFmpeg();

    // Write input file (not for merge — it handles its own files)
    let inputName = "";
    if (currentTool !== "merge") {
      inputName = "input" + extFromName(selectedFile.name);
      const data = await fetchFile(selectedFile);
      try { await ffmpeg.deleteFile(inputName); } catch { /* ok */ }
      await ffmpeg.writeFile(inputName, data);
      setProgress(0.12);
    }

    // Dispatch to tool
    switch (currentTool) {
      case "gif":       await processGif(inputName); break;
      case "resize":    await processResize(inputName); break;
      case "crop":      await processCrop(inputName); break;
      case "rotate":    await processRotate(inputName); break;
      case "flip":      await processFlip(inputName); break;
      case "reverse":   await processReverse(inputName); break;
      case "cut":       await processCut(inputName); break;
      case "speed":     await processSpeed(inputName); break;
      case "merge":     await processMerge(); break;
      case "compress":  await processCompress(inputName); break;
      case "audio":     await processAudio(inputName); break;
      case "mute":      await processMute(inputName); break;
      case "watermark": await processWatermark(inputName); break;
      case "thumbnail": await processThumbnail(inputName); break;
      case "convert":   await processConvert(inputName); break;
      default:
        setStatus("Unknown tool selected.", "error");
        return;
    }

    setProgress(1);
    setStatus("Done! Check the output preview below.", "success");
    setTimeout(() => setProgress(0), 800);
  } catch (err) {
    console.error(err);
    setStatus(
      `Error: ${err?.message || "Processing failed. Try a different video or settings."}`,
      "error"
    );
    setProgress(0);
  } finally {
    converting = false;
    if (currentTool === "merge") {
      els.convertBtn.disabled = mergeFiles.length < 2;
    } else {
      els.convertBtn.disabled = !selectedFile;
    }
  }
}

// ─── Events ─────────────────────────────────────────────────────────────────
els.pickBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  pickFile();
});

els.changeFileBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  pickFile();
});

els.dropZone.addEventListener("click", (e) => {
  if (e.target.closest("video, button, a, input, select, label, audio")) return;
  if (!selectedFile && currentTool !== "merge") pickFile();
  if (currentTool === "merge" && mergeFiles.length === 0) pickFile();
});

els.fileInput.addEventListener("change", () => {
  const file = els.fileInput.files?.[0];
  if (file) loadFile(file);
});

els.mergeInput.addEventListener("change", () => {
  const files = els.mergeInput.files;
  if (files && files.length > 0) loadMergeFiles(files);
});

["dragenter", "dragover"].forEach((type) => {
  els.dropZone.addEventListener(type, (e) => {
    e.preventDefault();
    e.stopPropagation();
    els.dropZone.classList.add("dragover");
  });
});

["dragleave", "drop"].forEach((type) => {
  els.dropZone.addEventListener(type, (e) => {
    e.preventDefault();
    e.stopPropagation();
    els.dropZone.classList.remove("dragover");
  });
});

els.dropZone.addEventListener("drop", (e) => {
  const files = e.dataTransfer?.files;
  if (!files || files.length === 0) return;

  if (currentTool === "merge") {
    loadMergeFiles(files);
  } else {
    loadFile(files[0]);
  }
});

els.convertBtn.addEventListener("click", convert);

window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

// Init
initToolFromHash();
