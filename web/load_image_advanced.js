import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

/* -------------------------------------------------------
   CSS Styles
------------------------------------------------------- */

const LIA_NODES = {};

(function injectLiaCSS() {
  if (document.getElementById("lia-style")) return;

  const style = document.createElement("style");
  style.id = "lia-style";
  style.textContent = `
    .lia-highlight-active {
      background: rgba(14, 163, 237, 0.25);
    }
    .lia-highlight-passive {
      background: rgba(254, 255, 255, 0.25);
    }
    .lia-selected { /* no visual style */ }

  `;
  document.head.appendChild(style);
})();


/* -------------------------------------------------------
   Natural sort everywhere (folders, files, arrows)
------------------------------------------------------- */
function naturalSort(a, b) {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

let LIA_ROOT = document.getElementById("lia-root");
if (!LIA_ROOT) {
  LIA_ROOT = document.createElement("div");
  LIA_ROOT.id = "lia-root";
  LIA_ROOT.style.position = "fixed";
  LIA_ROOT.style.left = "0";
  LIA_ROOT.style.top = "0";
  LIA_ROOT.style.width = "100%";
  LIA_ROOT.style.height = "100%";
  LIA_ROOT.style.pointerEvents = "none"; // so it doesn't block anything
  document.body.appendChild(LIA_ROOT);
}

/* -------------------------------------------------------
   Helpers for folder + path logic
------------------------------------------------------- */
function currentFolder(node) {
  const path = node.widgets?.find(w => w.name === "selected_path")?.value || "";
  const parts = path.split("/");
  parts.pop(); // remove filename
  return parts.join("/") || "";
}

async function loadFolderFileList(node) {
  const folder = currentFolder(node);
  let data;

  if (folder) {
    const res = await api.fetchApi(`/lia/files?folder=${encodeURIComponent(folder)}`);
    if (!res.ok) return [];
    data = await res.json();
    return (data.files || []).sort(naturalSort);
  }

  const res = await api.fetchApi("/lia/folders_root");
  if (!res.ok) return [];
  data = await res.json();
  return (data.root_files || []).sort(naturalSort);
}

async function cycleFolderImage(node, direction) {
  if (!node._liaImageWidget) return;

  const current = node._liaImageWidget.value;
  const folder = currentFolder(node);
  let files = node._liaImageWidget.options?.values || [];

  if (!files.length || !files.includes(current)) {
    files = await loadFolderFileList(node);
    if (!files.length) return;
    node._liaImageWidget.options.values = files;
  }

  const idx = files.indexOf(current);
  if (idx === -1) return;

  const next = (idx + direction + files.length) % files.length;
  const filename = files[next];

  node._liaImageWidget.value = folder ? `${folder}/${filename}` : filename;
  setFileName(node, folder ? `${folder}/${filename}` : filename);
  node.showPreviewImage(folder, filename);
  node.setDirtyCanvas(true);
}

async function uploadImageFile(file, subfolder = "") {
  const form = new FormData();
  form.append("image", file);
  form.append("subfolder", subfolder);   // tell backend where to put it

  const res = await api.fetchApi("/lia/upload", {
    method: "POST",
    body: form
  });

  if (!res.ok) return null;
  return await res.json();
}

function splitPath(path) {
  const parts = path.split("/");
  const filename = parts.pop();
  const folder = parts.join("/") || "";
  return { folder, filename };
}

function getImagesPath(node) {
  const image = node.images?.[0];
  if (!image) return "";
  return image.subfolder ? `${image.subfolder}/${image.filename}` : image.filename;
}

function installClipspaceWatcher() {
  const graph = app.graph;
  if (!graph || graph._liaClipspaceWatcher) return;
  graph._liaClipspaceWatcher = true;

  const original = graph.setDirtyCanvas;
  graph.setDirtyCanvas = function (...args) {
    for (const node of Object.values(LIA_NODES)) {
      if (!node.graph) continue;
      const imagePath = getImagesPath(node);
      if (!imagePath.startsWith("clipspace")) continue;
      const selectedPath = node.widgets?.find(w => w.name === "selected_path")?.value;
      if (selectedPath !== imagePath) {
        applyPathToNode(node, imagePath);
      }
    }
    return original.apply(this, args);
  };
}

async function ensurePastedFolder() {
  const res = await api.fetchApi("/lia/folders_root");
  if (!res.ok) return;

  const data = await res.json();
  const folders = data.folders || [];

  if (!folders.includes("Pasted")) {
    await api.fetchApi("/lia/create_folder", {
      method: "POST",
      body: JSON.stringify({ folder: "Pasted" })
    });
  }
}

async function getNextPastedFilename() {
  const res = await api.fetchApi("/lia/files?folder=Pasted");
  if (!res.ok) return "PastedImage-001.png";

  const data = await res.json();
  const files = data.files || [];

  let n = 1;
  while (files.includes(`PastedImage-${String(n).padStart(3, "0")}.png`)) {
    n++;
  }

  return `PastedImage-${String(n).padStart(3, "0")}.png`;
}

function applyPathToNode(node, fullPath) {
  const { folder, filename } = splitPath(fullPath);

  // Hidden backend widget + Comfy image metadata
  setFileName(node, fullPath);

  // Combo widget
  if (node._liaImageWidget) {
    node._liaImageWidget.value = fullPath;
    node._liaImageWidget.options.values = [filename];
  }

  // Visible preview
  node.showPreviewImage(folder, filename);

  node.setDirtyCanvas(true);
}

/* -------------------------------------------------------
   UI helpers for panes
------------------------------------------------------- */
function createPane(titleText) {
  const pane = document.createElement("div");
  pane.style.display = "inline-block";
  pane.style.verticalAlign = "top";
  pane.style.whiteSpace = "nowrap";
  pane.style.borderRight = "1px solid #444";
  pane.style.padding = "4px 6px";
  pane.style.background = "#1a1a1a";

  const title = document.createElement("div");
  title.textContent = titleText;
  title.style.fontSize = "11px";
  title.style.marginBottom = "4px";
  title.style.color = "#ccc";

  const list = document.createElement("div");
  list.style.fontSize = "11px";
  list.style.maxHeight = "300px";
  list.style.overflowY = "auto";

  pane.appendChild(title);
  pane.appendChild(list);

  return { pane, list };
}

function createDropdownPreviewPane() {
  const wrap = document.createElement("div");
  wrap.style.display = "inline-block";
  wrap.style.verticalAlign = "top";
  wrap.style.whiteSpace = "nowrap";
  wrap.style.padding = "4px 6px";
  wrap.style.background = "#111";

  const title = document.createElement("div");
  title.textContent = "Preview";
  title.style.fontSize = "11px";
  title.style.marginBottom = "4px";
  title.style.color = "#ccc";

  const img = document.createElement("img");
  img.style.maxWidth = "256px";
  img.style.maxHeight = "256px";
  img.style.objectFit = "contain";
  img.style.display = "block";

  const dims = document.createElement("div");
  dims.style.fontSize = "10px";
  dims.style.color = "#aaa";
  dims.style.marginTop = "4px";
  dims.style.display = "block";
  dims.style.textAlign = "center";
  dims.style.margin = "4px auto 0 auto";
  dims.textContent = ""; // initially empty

  wrap.appendChild(title);
  wrap.appendChild(img);
  wrap.appendChild(dims);

  return { wrap, img, dims };
}

function highlightSelection(list, el, isActive) {
  [...list.children].forEach(c => {
    c.classList.remove("lia-highlight-active");
    c.classList.remove("lia-highlight-passive");
  });

  if (isActive) {
    el.classList.add("lia-highlight-active");
  } else {
    el.classList.add("lia-highlight-passive");
  }
}


function attachOutsideClickCloser(dropdown, closeFn) {
  const handler = (e) => {
    if (!dropdown.contains(e.target)) {
      closeFn();
      window.removeEventListener("pointerdown", handler, true);
    }
  };
  window.addEventListener("pointerdown", handler, true);
}

function clampDropdown(dropdown) {
  const rect = dropdown.getBoundingClientRect();
  let x = rect.left;
  let y = rect.top;

  const vw = window.innerWidth;
  const vh = window.innerHeight;

  if (rect.right > vw) x -= (rect.right - vw) + 4;
  if (rect.bottom > vh) y -= (rect.bottom - vh) + 4;

  dropdown.style.left = `${x}px`;
  dropdown.style.top = `${y}px`;
}

function observeSizeAndClamp(dropdown) {
  let lastHeight = dropdown.offsetHeight;
  let lastWidth = dropdown.offsetWidth;

  const observer = new MutationObserver(() => {
    const newH = dropdown.offsetHeight;
    const newW = dropdown.offsetWidth;

    // Only clamp when size actually changes
    if (newH !== lastHeight || newW !== lastWidth) {
      lastHeight = newH;
      lastWidth = newW;
      clampDropdown(dropdown);
    }
  });

  observer.observe(dropdown, {
    childList: true,
    subtree: true,
    attributes: true
  });

  // Stop observing when dropdown is removed
  const cleanup = () => observer.disconnect();
  dropdown.addEventListener("DOMNodeRemoved", cleanup);
}

function setFileName(node, filename) {
  node.widgets.find(w => w.name === "selected_path").value = filename;
  node.onImageChanged(filename);
  app.graph.setDirtyCanvas(true, true);
}

function hideBuiltinPreview(node) {
  const previewWidget = node.widgets?.find(w => w.name === "$$canvas-image-preview");
  if (!previewWidget) return;

  // Keep the widget alive so ComfyUI can still treat the node as having a preview.
  // Only suppress its visible footprint.
  previewWidget.hidden = true;

  if (!previewWidget._liaOriginalComputeSize) {
    previewWidget._liaOriginalComputeSize = previewWidget.computeSize;
  }

  if (!previewWidget._liaOriginalDrawWidget) {
    previewWidget._liaOriginalDrawWidget = previewWidget.drawWidget;
  }

  previewWidget.computeSize = () => [0, 0];
  previewWidget.drawWidget = function () { };
}

/* -------------------------------------------------------
   Upload button logic
------------------------------------------------------- */
async function reportUploadError(res) {
  let message = `Upload failed (${res.status})`;
  try {
    const data = await res.json();
    if (data?.error) message = data.error;
  } catch (e) {
    // keep the status message
  }
  console.error(message);
  app.extensionManager?.toast?.error?.(message);
}

async function openUploadDialog(node) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.style.display = "none";

  input.onchange = async () => {
    if (!input.files || !input.files[0]) return;
    const file = input.files[0];

    // Build form data using the same field names as paste
    const formData = new FormData();
    formData.append("image", file, file.name);
    formData.append("filename", file.name);
    formData.append("subfolder", "");

    try {
      const res = await api.fetchApi("/lia/upload", {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        await reportUploadError(res);
        return;
      }

      const info = await res.json();
      const { folder, filename } = info;

      // Update node state
      setFileName(node, folder ? `${folder}/${filename}` : filename);

      // Update persistent preview
      node.showPreviewImage(folder, filename);

      // Update widget
      node._liaImageWidget.options.values = [filename];
      node._liaImageWidget.value = folder ? `${folder}/${filename}` : filename;

      // Force widget to update its visible text
      if (node._liaImageWidget.callback) {
        node._liaImageWidget.callback(folder ? `${folder}/${filename}` : filename);
      }

      node.setDirtyCanvas(true);

    } catch (e) {
      console.error("Upload error", e);
    }
  };

  document.body.appendChild(input);
  input.click();
  setTimeout(() => input.remove(), 0);
}

function openUploadDialogToFolder(nodeId, folderPath) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.style.display = "none";

  input.onchange = async () => {
    if (!input.files || !input.files[0]) return;
    const file = input.files[0];

    const formData = new FormData();
    formData.append("image", file, file.name);
    formData.append("filename", file.name);
    formData.append("subfolder", folderPath);

    try {
      const res = await api.fetchApi("/lia/upload", {
        method: "POST",
        body: formData,
      });

      if (!res.ok) {
        await reportUploadError(res);
        return;
      }

      const json = await res.json();
      const finalName = json.filename || file.name;

      applyUploadedImageToNode(nodeId, folderPath, finalName);

    } catch (e) {
      console.error("Upload error", e);
    }
  };

  document.body.appendChild(input);
  input.click();
  setTimeout(() => input.remove(), 0);
}

function applyUploadedImageToNode(nodeId, folderPath, filename) {
  const node = LIA_NODES[nodeId];
  if (!node) {
    console.error("LIA: node not found in registry", nodeId);
    return;
  }

  const fullPath = folderPath ? `${folderPath}/${filename}` : filename;

  // Update dropdown preview (only works if dropdown is open)
  if (node._liaPreview) {
    node._liaPreview.updateDropdownPreview(folderPath, filename);
    node._liaPreview.updatePersistentPreview(folderPath, filename);
  }

  // Update widget
  if (node._liaImageWidget) {
    node._liaImageWidget.value = folderPath ? `${folderPath}/${filename}` : filename;
  }

  // Update selected path
  setFileName(node, fullPath);

  node.setDirtyCanvas(true);
}

function showFileContextMenu(nodeId, fullPath, x, y) {
  const menu = document.createElement("div");
  menu.className = "lia-context-menu";
  menu.style.position = "absolute";
  menu.style.left = x + "px";
  menu.style.top = y + "px";
  menu.style.zIndex = 999999;
  menu.style.background = "#222";
  menu.style.border = "1px solid #444";
  menu.style.padding = "4px 0";
  menu.style.borderRadius = "4px";
  menu.style.minWidth = "160px";

  const item = document.createElement("div");
  item.textContent = "Upload to this folder…";
  item.style.padding = "6px 12px";
  item.style.cursor = "pointer";

  item.onmouseenter = () => (item.style.background = "#333");
  item.onmouseleave = () => (item.style.background = "transparent");

  item.onclick = () => {
    menu.remove();
    const folderOnly = fullPath.substring(0, fullPath.lastIndexOf("/"));
    openUploadDialogToFolder(nodeId, folderOnly);
  };

  menu.appendChild(item);
  document.body.appendChild(menu);

  const close = () => menu.remove();
  setTimeout(() => {
    document.addEventListener("click", close, { once: true });
  }, 0);
}


function showFolderContextMenu(nodeId, folderPath, x, y) {
  const menu = document.createElement("div");
  menu.className = "lia-context-menu";
  menu.style.position = "absolute";
  menu.style.left = x + "px";
  menu.style.top = y + "px";
  menu.style.zIndex = 999999;
  menu.style.background = "#222";
  menu.style.border = "1px solid #444";
  menu.style.padding = "4px 0";
  menu.style.borderRadius = "4px";
  menu.style.minWidth = "160px";

  const item = document.createElement("div");
  item.textContent = "Upload to this folder…";
  item.style.padding = "6px 12px";
  item.style.cursor = "pointer";
  item.style.whiteSpace = "nowrap";

  item.onmouseenter = () => (item.style.background = "#333");
  item.onmouseleave = () => (item.style.background = "transparent");

  item.onclick = () => {
    menu.remove();
    openUploadDialogToFolder(nodeId, folderPath);
  };

  menu.appendChild(item);
  document.body.appendChild(menu);

  const close = () => menu.remove();
  setTimeout(() => {
    document.addEventListener("click", close, { once: true });
  }, 0);
}


/* -------------------------------------------------------
   Main extension
------------------------------------------------------- */
app.registerExtension({
  name: "Vaelpak.LoadImageAdvanced",

  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== "LoadImageAdvanced") return;

    const origOnNodeCreated = nodeType.prototype.onNodeCreated;
    const origOnAdded = nodeType.prototype.onAdded;
    const origOnRemoved = nodeType.prototype.onRemoved;

    nodeType.prototype.onRemoved = function () {
      delete LIA_NODES[this.id];
      if (origOnRemoved) origOnRemoved.apply(this, arguments);
    };

    // -------------------------------------------------------
    // Toggle visibility of the signed pad/crop widgets
    // -------------------------------------------------------
    const origOnPropertyChanged = nodeType.prototype.onPropertyChanged;
    nodeType.prototype.onPropertyChanged = function (name, value) {
      if (origOnPropertyChanged) {
        origOnPropertyChanged.apply(this, arguments);
      }

      if (name === "enable_pad_crop") {
        const w = this.widgets.find(w => w.name === "enable_pad_crop");
        if (w && w.value !== value) {
          w.value = value;
        }

        const props = ["left", "right", "top", "bottom", "pad_color"];
        for (const p of props) {
          const pw = this.widgets.find(w => w.name === p);
          if (pw) pw.hidden = !value;
        }
        app.graph.setDirtyCanvas(true, true);
      }
    };


    nodeType.prototype.onImageChanged = function (newPath) {
      const pathObj = splitPath(newPath);
      this.images[0] = { filename: pathObj.filename, subfolder: pathObj.folder, type: "input" };
    }


    /* -------------------------------------------------------
       onNodeCreated — preview + hide selected_path
    ------------------------------------------------------- */
    nodeType.prototype.onNodeCreated = function () {
      if (origOnNodeCreated) origOnNodeCreated.apply(this, arguments);

      const node = this;
      LIA_NODES[node.id] = node;
      installClipspaceWatcher();

      hideBuiltinPreview(node);
      setTimeout(() => hideBuiltinPreview(node), 0);

      this.images = this.images || [{ filename: "", subfolder: "", type: "input" }];

      // Hide selected_path widget  
      let selectedPathWidget = null;
      node.widgets?.forEach((w) => {
        if (w.name === "selected_path") selectedPathWidget = w;
      });
      if (selectedPathWidget) {
        selectedPathWidget.computeSize = () => [0, -4];
        selectedPathWidget.hidden = true;
      }

      // Only patch once
      if (!node._liaPatchedDraw) {
        node._liaPatchedDraw = true;

        const origDrawBackground = node.onDrawBackground;
        node.onDrawBackground = function (ctx) {
          // Keep imgs for ComfyUI features like Mask Editor,
          // but hide them during the stock background draw so the
          // built-in preview is not rendered.
          const savedImgs = this.imgs;
          this.imgs = [];

          try {
            if (origDrawBackground) {
              origDrawBackground.call(this, ctx);
            }
          } finally {
            this.imgs = savedImgs;
          }

          const img = this._liaPreviewCanvas || this._originalImage;
          if (!img) return;

          const uploadWidget = this.widgets.find(w => w.name === "Upload");
          if (!uploadWidget) return;

          const previewY = uploadWidget.y + uploadWidget.computedHeight;
          const previewH = this.size[1] - previewY;
          const previewW = this.size[0];

          ctx.fillStyle = "#222";
          ctx.fillRect(0, previewY, previewW, previewH);

          const scale = Math.min(
            (previewW - 20) / img.width,
            (previewH - 10) / img.height
          );

          const drawW = img.width * scale;
          const drawH = img.height * scale;

          const x = 10 + (previewW - 20 - drawW) / 2;
          const y = previewY + 5 + (previewH - 10 - drawH) / 2;

          ctx.drawImage(img, x, y, drawW, drawH);
          ctx.fillStyle = "#aaa";
          ctx.font = "12px sans-serif";
          ctx.fillText(
            `${img.width} × ${img.height} (${Math.round((img.width * img.height) / 1000000 * 100) / 100}Mp)`,
            x,
            y + drawH + 14
          );
        };

      }

      node._liaTriggerPreview = function () {

        let base = node._originalImage || (node.imgs && node.imgs[0]);
        if (!base) return;

        if (!node._originalImage) {
          node._originalImage = base;
        }

        node.applyCropPadPreview(node, base);
        app.graph.setDirtyCanvas(true, true);
      };

      function attachLivePreviewHandlers(node) {
        const watched = new Set([
          "enable_pad_crop", "left", "right", "top", "bottom", "pad_color"
        ]);

        for (const w of node.widgets) {
          if (!watched.has(w.name)) continue;

          // Patch widget.callback
          if (w.callback && !w._liaPatchedCallback) {
            const orig = w.callback;
            w.callback = function () {
              orig.apply(this, arguments);
              node._liaTriggerPreview();
            };
            w._liaPatchedCallback = true;
          }

          // Patch widget.options.callback (ComfyUI internal)
          if (w.options && w.options.callback && !w._liaPatchedOptionsCallback) {
            const orig = w.options.callback;
            w.options.callback = function () {
              orig.apply(this, arguments);
              node._liaTriggerPreview();
            };
            w._liaPatchedOptionsCallback = true;
          }
        }
      }

      attachLivePreviewHandlers(node);

      // Hide the signed pad/crop widgets until the toggle is enabled.
      const padCropProps = ["left", "right", "top", "bottom", "pad_color"];
      for (const p of padCropProps) {
        const w = node.widgets.find(w => w.name === p);
        if (w) w.hidden = true;
      }

      app.graph.setDirtyCanvas(true, true);

      // -------------------------------------------------------
      // Initialize properties
      // -------------------------------------------------------
      node.properties = node.properties || {};

      node.properties.enable_pad_crop = node.properties.enable_pad_crop ?? false;

      // -------------------------------------------------------
      // ADD CALLBACKS FOR BACKEND-DEFINED TOGGLE WIDGETS
      // (loop-proof bidirectional sync)
      // -------------------------------------------------------
      node.widgets?.forEach(w => {
        if (w.name === "enable_pad_crop") {
          w.callback = function (value) {

            // widget → JS property (loop-proof)
            if (node.properties.enable_pad_crop !== value) {
              node.properties.enable_pad_crop = value;
            }

            // visibility logic
            padCropProps.forEach(p => {
              const pw = node.widgets.find(w => w.name === p);
              if (pw) pw.hidden = !value;
            });

            app.graph.setDirtyCanvas(true, true);
          };
        }

        if (w.type === "toggle") {
          if (w.callback) {
            const orig = w.callback;
            w.callback = function (v) {
              node._liaTriggerPreview();
              return orig.apply(this, arguments);
            };
          }
        }
      });
      // -------------------------------------------------------
      // END CALLBACK INSERTION
      // -------------------------------------------------------

      // Paste handler specific to THIS node instance
      node._pasteHandler = async (e) => {
        if (!node.selected) return;

        const items = e.clipboardData?.items;
        if (!items) return;

        const fileItem = [...items].find(
          it => it.kind === "file" && it.type.startsWith("image/")
        );
        if (!fileItem) return;

        const file = fileItem.getAsFile();
        if (!file) return;

        // Ensure Pasted folder exists
        await ensurePastedFolder();

        // Generate unique filename inside Pasted/
        const uniqueName = await getNextPastedFilename();

        const renamedFile = new File([file], uniqueName, { type: file.type });

        // Upload into Pasted/
        const info = await uploadImageFile(renamedFile, "Pasted");
        if (!info) return;

        const { folder, filename } = info;

        // Update node state

        node.showPreviewImage(folder, filename);
        setFileName(node, `${folder}/${filename}`);

        node._liaImageWidget.options.values = [filename];
        node._liaImageWidget.value = `${folder}/${filename}`;
        node.setDirtyCanvas(true);
      };

      // When this node becomes selected → activate paste listener
      node.onSelected = function () {
        document.addEventListener("paste", node._pasteHandler);
      };

      // When this node becomes deselected → deactivate paste listener
      node.onDeselected = function () {
        document.removeEventListener("paste", node._pasteHandler);
      };

      // Preview system
      node.imgs = [];
      node._pendingImages = [];

      // showPreviewImage override
      node.showPreviewImage = function (folder, file) {
        this._pendingImages.forEach(img => {
          img.onload = null;
          img.onerror = null;
          img.src = "";
        });
        this._pendingImages = [];

        if (!file) {
          this.imgs = [];
          this._originalImage = null;
          this._liaPreviewCanvas = null;
          app.graph.setDirtyCanvas(true);
          return;
        }

        const img = new Image();
        this._pendingImages.push(img);

        img.onload = () => {
          if (!this._pendingImages.includes(img)) return;

          this._originalImage = img;
          this.imgs = [img];   // do not allow built-in preview to render

          if (this.applyCropPadPreview) {
            this.applyCropPadPreview(this, this._originalImage);
          } else {
            this._liaPreviewCanvas = null;
          }

          app.graph.setDirtyCanvas(true, true);

          setTimeout(() => {
            const idx = this._pendingImages.indexOf(img);
            if (idx > -1) this._pendingImages.splice(idx, 1);
          }, 350);
        };

        const url = api.apiURL(
          `/view?filename=${encodeURIComponent(file)}&type=input&subfolder=${encodeURIComponent(folder || "")}${app.getPreviewFormatParam()}${app.getRandParam()}`
        );
        img.src = url;
      };

    };



    /* -------------------------------------------------------
       onAdded — create widget + override behavior
    ------------------------------------------------------- */
    nodeType.prototype.onAdded = function () {
      if (origOnAdded) origOnAdded.apply(this, arguments);

      const node = this;

      hideBuiltinPreview(node);
      setTimeout(() => hideBuiltinPreview(node), 0);

      // ---------------------------------------------
      // Helper: apply crop/pad to the preview canvas | 
      // ---------------------------------------------
      function applyCropPadPreview(nodeRef, img) {
        const getNum = (name) => {
          const w = nodeRef.widgets.find(w => w.name === name);
          return w ? Number(w.value) || 0 : 0;
        };

        const getBool = (name) => {
          const w = nodeRef.widgets.find(w => w.name === name);
          return w ? Boolean(w.value) : false;
        };

        const enablePadCrop = getBool("enable_pad_crop");

        if (!enablePadCrop) {
          const canvas = document.createElement("canvas");
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0);
          nodeRef._liaPreviewCanvas = canvas;
          app.graph.setDirtyCanvas(true, true);
          return;
        }

        const left = getNum("left");
        const right = getNum("right");
        const top = getNum("top");
        const bottom = getNum("bottom");

        const cropLeft = Math.max(0, -left);
        const cropRight = Math.max(0, -right);
        const cropTop = Math.max(0, -top);
        const cropBottom = Math.max(0, -bottom);

        const padLeft = Math.max(0, left);
        const padRight = Math.max(0, right);
        const padTop = Math.max(0, top);
        const padBottom = Math.max(0, bottom);

        const cropW = img.width - cropLeft - cropRight;
        const cropH = img.height - cropTop - cropBottom;

        if (
          (cropLeft || cropRight || cropTop || cropBottom) &&
          (cropW <= 0 || cropH <= 0)
        ) {
          console.warn("[PREVIEW] Invalid crop region", {
            left, right, top, bottom, imgW: img.width, imgH: img.height,
          });
          return;
        }

        const outW = cropW + padLeft + padRight;
        const outH = cropH + padTop + padBottom;

        const canvas = document.createElement("canvas");
        canvas.width = outW;
        canvas.height = outH;

        const ctx = canvas.getContext("2d");

        if (padLeft || padRight || padTop || padBottom) {
          const padColorWidget = nodeRef.widgets.find(w => w.name === "pad_color");
          ctx.fillStyle = padColorWidget ? padColorWidget.value : "#808080";
          ctx.fillRect(0, 0, outW, outH);
        }

        ctx.drawImage(
          img,
          cropLeft,
          cropTop,
          cropW,
          cropH,
          padLeft,
          padTop,
          cropW,
          cropH
        );

        nodeRef._liaPreviewCanvas = canvas;
        app.graph.setDirtyCanvas(true, true);
      }

      node.applyCropPadPreview = applyCropPadPreview;

      const orig = node.showPreviewImage;

      LIA_NODES[node.id] = node;

      // Create widget
      const w = node.addWidget(
        "combo",
        "Image",
        "",
        (value) => {
          if (value) {
            const valueParts = String(value).split("/");
            const filename = valueParts.pop();
            const folder = valueParts.length ? valueParts.join("/") : currentFolder(node);
            node.showPreviewImage(folder, filename);
            setFileName(node, folder ? `${folder}/${filename}` : filename);
            node.setDirtyCanvas(true);
          }
        },
        {
          values: []
        }
      );

      node._liaImageWidget = w;

      // const prevWidget = node.addWidget("button", "Prev", "prev", () => {
      //     cycleFolderImage(node, -1);
      // });
      // prevWidget.serialize = false;
      // prevWidget.computeSize = () => [90, 28];

      // const nextWidget = node.addWidget("button", "Next", "next", () => {
      //     cycleFolderImage(node, 1);
      // });
      // nextWidget.serialize = false;
      // nextWidget.computeSize = () => [90, 28];

      const uploadWidget = node.addWidget("button", "Upload", "upload", () => {
        openUploadDialog(node);
      });
      uploadWidget.serialize = false;
      uploadWidget.computeSize = () => [100, 28];

      /* -------------------------------------------------------
         SUPPRESS DEFAULT DROPDOWN — open pane instead
      ------------------------------------------------------- */
      w.onClick = function (info) {
        const e = info?.e;
        if (!e) {
          openDropdown(node, null);
          return false;
        }

        const canvas = app.canvas;
        const ds = canvas.ds;
        const rect = canvas.canvas.getBoundingClientRect();

        const canvasX = (e.clientX - rect.left) / ds.scale - ds.offset[0];
        const localX = canvasX - node.pos[0];

        const ARROW_ZONE = 32;

        // Left arrow
        if (localX < ARROW_ZONE) {
          this.onDecrement?.();
          return false;
        }

        // Right arrow
        if (localX > (node.size[0] - ARROW_ZONE)) {
          this.onIncrement?.();
          return false;
        }

        // Middle
        openDropdown(node, e);
        return false;
      };
      /* -------------------------------------------------------
         ARROWS — restore normal behavior
      ------------------------------------------------------- */
      w.onIncrement = function () {
        const list = this.options?.values;
        if (!list || list.length < 2) return true;

        const folder = currentFolder(node);
        const currentName = String(this.value ?? "").split("/").pop();
        let idx = list.indexOf(this.value);
        if (idx === -1) idx = list.indexOf(currentName);

        const next = idx === -1 ? 0 : (idx + 1) % list.length;
        const nextName = String(list[next]).split("/").pop();
        const nextPath = folder ? `${folder}/${nextName}` : nextName;

        this.value = nextPath;
        setFileName(node, nextPath);
        node.showPreviewImage(folder, nextName);
        node.setDirtyCanvas(true);

        return true;
      };

      w.onDecrement = function () {
        const list = this.options?.values;
        if (!list || list.length < 2) return true;

        const folder = currentFolder(node);
        const currentName = String(this.value ?? "").split("/").pop();
        let idx = list.indexOf(this.value);
        if (idx === -1) idx = list.indexOf(currentName);

        const prev = idx === -1 ? list.length - 1 : (idx - 1 + list.length) % list.length;
        const prevName = String(list[prev]).split("/").pop();
        const prevPath = folder ? `${folder}/${prevName}` : prevName;

        this.value = prevPath;
        setFileName(node, prevPath);
        node.showPreviewImage(folder, prevName);
        node.setDirtyCanvas(true);

        return true;
      };

      /* -------------------------------------------------------
         Restore preview AFTER ComfyUI restores widget values
      ------------------------------------------------------- */
      setTimeout(() => {
        const pathWidget = node.widgets.find(w => w.name === "selected_path");
        const path = pathWidget?.value;

        if (!path) {

          return;
        }

        const parts = path.split("/");
        const file = parts.pop();
        const folder = parts.join("/") || "";

        // Keep the full selected path in the combo widget value
        w.value = path;

        // Ensure the current value exists immediately
        if (!w.options.values || !w.options.values.includes(path)) {
          w.options.values = [file];
        }

        node.showPreviewImage(folder, file);
        this.onImageChanged(path);

        loadFolderFileList(node).then((files) => {
          if (!files.length) return;

          // For normal folder navigation, arrow/dropdown lists should still be filenames only.
          // But preserve the widget's actual current value as the full path.
          node._liaImageWidget.options.values = files;
          node._liaImageWidget.value = path;
        });
      }, 0);
    };
  },
});


/* -------------------------------------------------------
   Pane dropdown logic
------------------------------------------------------- */
function openDropdown(node, event) {
  if (!event || typeof event.clientX !== "number") {
    const rect = app.canvas.canvas.getBoundingClientRect();
    const ds = app.canvas.ds;
    event = {
      clientX: rect.left + (node.pos[0] + ds.offset[0]) * ds.scale,
      clientY: rect.top + (node.pos[1] + ds.offset[1]) * ds.scale,
    };
  }

  if (node._liaDropdown) {
    node._liaDropdown.remove();
    node._liaDropdown = null;
  }

  const dropdown = document.createElement("div");
  dropdown.style.position = "fixed";   // MUST be fixed before append
  dropdown.style.pointerEvents = "auto"; // so it can be clicked
  dropdown.style.zIndex = "9999";
  dropdown.style.background = "#1a1a1a";
  dropdown.style.border = "1px solid #555";
  dropdown.style.padding = "4px";
  dropdown.style.boxShadow = "0 2px 8px rgba(0,0,0,0.6)";
  dropdown.style.whiteSpace = "nowrap";

  let userInteracted = false;
  dropdown.addEventListener(
    "pointerdown",
    (e) => {
      userInteracted = true;
      e.stopPropagation();
    },
    true
  );
  dropdown.addEventListener(
    "wheel",
    () => { userInteracted = true; },
    { capture: true, passive: true }
  );

  const container = document.createElement("div");
  container.style.display = "inline-block";

  const pane1 = createPane("Folder / Root");
  const pane2 = createPane("Subfolder");
  const pane3 = createPane("Files");
  const previewPane = createDropdownPreviewPane();

  pane2.pane.style.display = "none";
  pane3.pane.style.display = "none";

  container.appendChild(pane1.pane);
  container.appendChild(pane2.pane);
  container.appendChild(pane3.pane);
  container.appendChild(previewPane.wrap);

  dropdown.appendChild(container);

  LIA_ROOT.appendChild(dropdown);

  // initial placement
  dropdown.style.left = `${event.clientX}px`;
  dropdown.style.top = `${event.clientY}px`;

  node._liaDropdown = dropdown;

  /* -------------------------------------------------------
     Keyboard navigation
  ------------------------------------------------------- */
  dropdown.tabIndex = 0;
  dropdown.focus();

  const kb = {
    pane: 1,
    index: -1
  };

  function getPaneList(paneNum) {
    return paneNum === 1 ? pane1.list :
      paneNum === 2 ? pane2.list :
        pane3.list;
  }

  function getPaneItems(paneNum) {
    return [...getPaneList(paneNum).children].filter(el =>
      el.style.cursor === "pointer"
    );
  }

  function highlightInPane(paneNum, index, expandFolders = false) {
    const list = getPaneList(paneNum);
    const items = getPaneItems(paneNum);
    if (!items.length) return;

    if (index < 0) index = 0;
    if (index >= items.length) index = items.length - 1;

    kb.index = index;

    const el = items[index];
    highlightSelection(list, el, true);   // active highlight
    el.scrollIntoView({ block: "nearest" });

    // update preview based on pane + item ---
    const name = el.textContent;

    if (paneNum === 1) {
      // pane1 has folders + root files; use _allItems to know which is which
      if (pane1._allItems) {
        const meta = pane1._allItems.find(i => i.name === name);
        if (meta && meta.type === "file") {
          // Root file selection hides the folder panes and shows the preview.
          el.click();
        } else {
          // folder → no preview
          updateDropdownPreview("", "");
        }
      }
    } else if (paneNum === 3) {
      // pane3 = files in current folder
      let relFolder = "";
      if (state.selectedFolder1 && state.selectedFolder2)
        relFolder = `${state.selectedFolder1}/${state.selectedFolder2}`;
      else if (state.selectedFolder1 && !state.selectedFolder2)
        relFolder = state.selectedFolder1;

      updateDropdownPreview(relFolder, name);
    } else {
      // pane2 = folders only → no preview
      updateDropdownPreview("", "");
    }

    if (expandFolders) {
      const isFolder =
        paneNum === 2 ||
        (paneNum === 1 && pane1._allItems?.find(i => i.name === name)?.type === "folder");
      if (isFolder) el.click();
    }
  }

  function activateItem(paneNum, index) {
    const items = getPaneItems(paneNum);
    if (!items.length) return;
    if (index < 0 || index >= items.length) return;

    const el = items[index];

    // If the item has a dblclick handler, use it
    if (typeof el.ondblclick === "function") {
      el.ondblclick();
    } else {
      // Otherwise fall back to click (folder navigation)
      el.click();
    }
  }


  dropdown.addEventListener("keydown", (e) => {
    userInteracted = true;
    const items = getPaneItems(kb.pane);
    if (!items.length) return;

    // Keep the picker's keys away from ComfyUI's global shortcuts.
    e.stopPropagation();

    // Alphanumeric → route to filter
    const isAlphaNumeric = (e.key.length === 1 && /[a-zA-Z0-9]/.test(e.key));

    if (isAlphaNumeric) {
      if (kb.pane === 1) {
        pane1.filter.focus();
        pane1.filter.value += e.key;
        pane1.filter.dispatchEvent(new Event("input"));
        e.preventDefault();
        return;
      }

      if (kb.pane === 3) {
        pane3.filter.focus();
        pane3.filter.value += e.key;
        pane3.filter.dispatchEvent(new Event("input"));
        e.preventDefault();
        return;
      }
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      highlightInPane(kb.pane, kb.index + 1, true);
    }
    else if (e.key === "ArrowUp") {
      e.preventDefault();
      highlightInPane(kb.pane, kb.index - 1, true);
    }

    else if (e.key === "ArrowRight") {
      e.preventDefault();

      const items = getPaneItems(kb.pane);
      const el = items[kb.index];
      if (!el) return;

      const name = el.textContent;

      // Determine if this is a folder
      let isFolder = false;

      if (kb.pane === 1) {
        const meta = pane1._allItems?.find(i => i.name === name);
        isFolder = meta?.type === "folder";
      } else if (kb.pane === 2) {
        isFolder = true; // pane2 always contains folders
      }

      // Helper: wait for a pane to become visible and populated, then focus first item
      const focusWhenReady = (paneNum) => {
        const list = getPaneList(paneNum);
        const paneObj = paneNum === 1 ? pane1 : paneNum === 2 ? pane2 : pane3;
        const deadline = Date.now() + 2000;

        const wait = () => {
          if (node._liaDropdown !== dropdown || Date.now() > deadline) return;
          if (paneObj.pane.style.display !== "none" && list.children.length) {
            kb.pane = paneNum;
            kb.index = -1;
            highlightInPane(paneNum, 0);
            refreshHighlightModes();

          } else {
            requestAnimationFrame(wait);
          }
        };

        wait();
      };

      if (kb.pane === 1) {
        if (isFolder) {
          // Open folder first
          el.click();

          // Folder click may either:
          // - show pane2 (subfolders), or
          // - skip straight to pane3 (files)
          const deadline = Date.now() + 2000;
          const waitNext = () => {
            if (node._liaDropdown !== dropdown || Date.now() > deadline) return;
            if (pane2.pane.style.display !== "none" && pane2.list.children.length) {
              focusWhenReady(2);
            } else if (pane3.pane.style.display !== "none" && pane3.list.children.length) {
              focusWhenReady(3);
            } else {
              requestAnimationFrame(waitNext);
            }
          };
          waitNext();
        } else {
          // Not a folder → keep existing behavior: move if pane already visible
          if (pane2.pane.style.display !== "none") {
            focusWhenReady(2);
          } else if (pane3.pane.style.display !== "none") {
            focusWhenReady(3);
          }
        }
      }
      else if (kb.pane === 2) {
        // Pane2 always has folders → open, then move to pane3 when ready
        if (isFolder) {
          el.click();

          const deadline = Date.now() + 2000;
          const waitPane3 = () => {
            if (node._liaDropdown !== dropdown || Date.now() > deadline) return;
            if (pane3.pane.style.display !== "none" && pane3.list.children.length) {
              focusWhenReady(3);
            } else {
              requestAnimationFrame(waitPane3);
            }
          };
          waitPane3();
        } else {
          // Defensive: if somehow not a folder, just move if pane3 already visible
          if (pane3.pane.style.display !== "none") {
            focusWhenReady(3);
          }
        }
      }
    }

    else if (e.key === "ArrowLeft") {
      e.preventDefault();

      if (kb.pane === 3) {
        if (pane2.pane.style.display !== "none") {
          // Pane2 exists → go to pane2
          kb.pane = 2;
          kb.index = -1;
          highlightInPane(2, 0);
          refreshHighlightModes();
        } else {
          // No pane2 → jump directly to pane1
          kb.pane = 1;

          // Determine which item to highlight in pane1
          let targetName = "";

          if (state.selectedFolder1) {
            targetName = state.selectedFolder1;
          } else if (state.selectedRootFile) {
            targetName = state.selectedRootFile;
          }

          const items = getPaneItems(1);
          const idx = items.findIndex(el => el.textContent === targetName);

          kb.index = idx >= 0 ? idx : 0;
          highlightInPane(1, kb.index);
          refreshHighlightModes();
        }
      }
      else if (kb.pane === 2) {
        // Always go back to pane1
        kb.pane = 1;

        let targetName = state.selectedFolder1 || state.selectedRootFile || "";
        const items = getPaneItems(1);
        const idx = items.findIndex(el => el.textContent === targetName);

        kb.index = idx >= 0 ? idx : 0;
        highlightInPane(1, kb.index);
        refreshHighlightModes();
      }
    }


    else if (e.key === "Enter") {
      e.preventDefault();
      activateItem(kb.pane, kb.index);
    }
    else if (e.key === "Escape") {
      e.preventDefault();
      closeDropdown();
    }

    else if (e.key === "Home") {
      e.preventDefault();
      const items = getPaneItems(kb.pane);
      if (!items.length) return;
      kb.index = 0;
      highlightInPane(kb.pane, kb.index, true);
    }

    else if (e.key === "End") {
      e.preventDefault();
      const items = getPaneItems(kb.pane);
      if (!items.length) return;
      kb.index = items.length - 1;
      highlightInPane(kb.pane, kb.index, true);
    }

    else if (e.key === "PageUp") {
      e.preventDefault();
      const items = getPaneItems(kb.pane);
      if (!items.length) return;
      kb.index = Math.max(0, kb.index - 10);
      highlightInPane(kb.pane, kb.index, true);
    }

    else if (e.key === "PageDown") {
      e.preventDefault();
      const items = getPaneItems(kb.pane);
      if (!items.length) return;
      kb.index = Math.min(items.length - 1, kb.index + 10);
      highlightInPane(kb.pane, kb.index, true);
    }

  });


  const closeDropdown = () => {
    if (node._liaDropdown) {
      node._liaDropdown.remove();
      node._liaDropdown = null;
    }
  };
  attachOutsideClickCloser(dropdown, closeDropdown);

  /* State */
  const state = {
    selectedFolder1: "",
    selectedFolder2: "",
    selectedFile: "",
    selectedRootFile: "",
    selectedIsRootFile: false,
  };

  const fetchJSON = async (url) => {
    const res = await api.fetchApi(url);
    if (!res.ok) return null;
    return await res.json();
  };

  const updateDropdownPreview = (folder, file) => {
    if (!file) {
      previewPane.img.src = "";
      previewPane.dims.textContent = "";
      return;
    }

    const url = api.apiURL(
      `/view?filename=${encodeURIComponent(file)}&type=input&subfolder=${encodeURIComponent(folder || "")}${app.getPreviewFormatParam()}${app.getRandParam()}`
    );

    previewPane.img.onload = () => {
      const w = previewPane.img.naturalWidth;
      const h = previewPane.img.naturalHeight;
      previewPane.dims.textContent = `${w} × ${h} (${Math.round((w * h) / 1000000 * 100) / 100}Mp)`;
    };

    previewPane.img.onerror = () => {
      previewPane.dims.textContent = "";
    };

    previewPane.img.src = url;
  };


  const updatePersistentPreview = (folder, file) => {

    node.showPreviewImage(folder, file);
  };

  node._liaPreview = {
    updateDropdownPreview,
    updatePersistentPreview
  };

  node._liaPreviewPane = previewPane;

  /* -------------------------------------------------------
     Pane 1 — root folders + root files (with filter)
     ------------------------------------------------------- */
  const loadRoot = async () => {
    pane1.list.innerHTML = "";
    pane2.list.innerHTML = "";
    pane3.list.innerHTML = "";
    previewPane.img.src = "";
    pane2.pane.style.display = "none";
    pane3.pane.style.display = "none";

    const data = await fetchJSON("/lia/folders_root");
    if (!data) return;

    const folders = (data.folders || []).sort(naturalSort);
    const rootFiles = (data.root_files || []).sort(naturalSort);

    // Store full unfiltered list for live filtering
    pane1._allItems = [
      ...folders.map(f => ({ type: "folder", name: f })),
      ...rootFiles.map(f => ({ type: "file", name: f }))
    ];

    // If filter bar doesn't exist yet, create it
    if (!pane1.filter) {
      pane1.filter = document.createElement("input");
      pane1.filter.type = "text";
      pane1.filter.placeholder = "Filter list…";
      pane1.filter.style.width = "100%";
      pane1.filter.style.boxSizing = "border-box";
      pane1.filter.style.padding = "6px 8px";
      pane1.filter.style.marginBottom = "6px";
      pane1.filter.style.border = "1px solid #444";
      pane1.filter.style.background = "#222";
      pane1.filter.style.color = "#ddd";

      // Insert filter bar above the list
      pane1.pane.insertBefore(pane1.filter, pane1.list);

      // Live filtering
      pane1.filter.addEventListener("input", () => {
        const q = pane1.filter.value.toLowerCase();
        const filtered = pane1._allItems.filter(i =>
          i.name.toLowerCase().includes(q)
        );
        renderPane1List(filtered);
      });

      pane1.filter.addEventListener("focus", () => {
        kb.pane = 1;
        kb.index = -1;
      });
    }

    // Initial render
    renderPane1List(pane1._allItems);
  };

  /* -------------------------------------------------------
     Helper: render Pane 1 list (folders + files)
  ------------------------------------------------------- */
  function renderPane1List(items) {
    pane1.list.innerHTML = "";

    const folders = items.filter(i => i.type === "folder");
    const files = items.filter(i => i.type === "file");

    /* Folders */
    folders.forEach(({ name }) => {
      const item = document.createElement("div");
      item.textContent = name;
      item.style.padding = "2px 4px";
      item.style.cursor = "pointer";

      // RIGHT-CLICK CONTEXT MENU (correct place)
      item.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        showFolderContextMenu(node.id, name, e.clientX, e.clientY);
      };

      // LEFT-CLICK SELECT
      item.onclick = () => {
        state.selectedFolder1 = name;
        state.selectedFolder2 = "";
        state.selectedFile = "";
        state.selectedRootFile = "";
        state.selectedIsRootFile = false;

        [...pane1.list.children].forEach(c => c.classList.remove("lia-selected"));
        item.classList.add("lia-selected");

        kb.pane = 1;
        kb.index = getPaneItems(1).indexOf(item);

        highlightSelection(pane1.list, item, true);
        refreshHighlightModes();

        pane2.list.innerHTML = "";
        pane3.list.innerHTML = "";
        previewPane.img.src = "";

        pane2.pane.style.display = "inline-block";
        pane3.pane.style.display = "none";

        loadChildFolders();
      };

      pane1.list.appendChild(item);
    });


    if (folders.length && files.length) {
      const sep = document.createElement("div");
      sep.style.borderTop = "1px solid #444";
      sep.style.margin = "4px 0";
      pane1.list.appendChild(sep);
    }

    /* Root files */
    files.forEach(({ name }) => {
      const item = document.createElement("div");
      item.textContent = name;
      item.style.padding = "2px 4px";
      item.style.cursor = "pointer";

      item.onclick = () => {
        state.selectedFolder1 = "";
        state.selectedFolder2 = "";
        state.selectedFile = "";
        state.selectedRootFile = name;
        state.selectedIsRootFile = true;

        [...pane1.list.children].forEach(c => c.classList.remove("lia-selected"));
        item.classList.add("lia-selected");

        kb.pane = 1;
        kb.index = getPaneItems(1).indexOf(item);

        highlightSelection(pane1.list, item, true);
        refreshHighlightModes();

        pane2.list.innerHTML = "";
        pane3.list.innerHTML = "";
        pane2.pane.style.display = "none";
        pane3.pane.style.display = "none";

        node._liaPreview.updateDropdownPreview("", name);
      };

      item.ondblclick = async () => {
        state.selectedFolder1 = "";
        state.selectedFolder2 = "";
        state.selectedFile = "";
        state.selectedRootFile = name;
        state.selectedIsRootFile = true;

        node._liaPreview.updateDropdownPreview("", name);
        node._liaPreview.updatePersistentPreview("", name);

        const rootData = await fetchJSON("/lia/folders_root");
        const files = (rootData.root_files || []).sort(naturalSort);

        node._liaImageWidget.options.values = files;
        node._liaImageWidget.value = name;

        setFileName(node, name);
        node.setDirtyCanvas(true);

        closeDropdown();
      };

      pane1.list.appendChild(item);
    });
  }

  /* -------------------------------------------------------
     Pane 2 — subfolders
  ------------------------------------------------------- */
  const loadChildFolders = async () => {
    pane2.list.innerHTML = "";
    pane3.list.innerHTML = "";
    previewPane.img.src = "";
    pane3.pane.style.display = "none";

    if (!state.selectedFolder1) {
      pane2.pane.style.display = "none";
      return;
    }

    const parent = state.selectedFolder1;
    const data = await fetchJSON(
      `/lia/folders_child?parent=${encodeURIComponent(parent)}`
    );
    if (!data || state.selectedFolder1 !== parent) return;

    const folders = (data.folders || []).sort(naturalSort);

    if (!folders.length) {
      pane2.pane.style.display = "none";
      loadFiles();
      return;
    }

    pane2.pane.style.display = "inline-block";

    folders.forEach((name) => {
      const item = document.createElement("div");
      item.textContent = name;
      item.style.padding = "2px 4px";
      item.style.cursor = "pointer";

      // FULL folder path for Pane 2
      const fullPath = `${state.selectedFolder1}/${name}`;

      // RIGHT-CLICK CONTEXT MENU (correct place)
      item.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        showFolderContextMenu(node.id, fullPath, e.clientX, e.clientY);
      };

      // LEFT-CLICK SELECT
      item.onclick = () => {
        state.selectedFolder2 = name;
        state.selectedFile = "";
        state.selectedRootFile = "";
        state.selectedIsRootFile = false;

        // Persistent selection marker
        [...pane2.list.children].forEach(c => c.classList.remove("lia-selected"));
        item.classList.add("lia-selected");

        // Pane 2 becomes active
        kb.pane = 2;
        kb.index = getPaneItems(2).indexOf(item);
        highlightSelection(pane2.list, item, true);
        refreshHighlightModes();

        pane3.list.innerHTML = "";
        previewPane.img.src = "";

        loadFiles();
      };

      pane2.list.appendChild(item);
    });

    loadFiles();
  };


  /* -------------------------------------------------------
     Pane 3 — files (with filter)
  ------------------------------------------------------- */
  const loadFiles = async () => {
    pane3.list.innerHTML = "";
    previewPane.img.src = "";
    pane3.pane.style.display = "none";

    let relFolder = "";
    if (state.selectedFolder1 && state.selectedFolder2)
      relFolder = `${state.selectedFolder1}/${state.selectedFolder2}`;
    else if (state.selectedFolder1 && !state.selectedFolder2)
      relFolder = state.selectedFolder1;
    else return;

    const data = await fetchJSON(`/lia/files?folder=${encodeURIComponent(relFolder)}`);
    if (!data) return;

    const currentFolder = state.selectedFolder1 && state.selectedFolder2
      ? `${state.selectedFolder1}/${state.selectedFolder2}`
      : state.selectedFolder1;
    if (currentFolder !== relFolder) return;

    const files = (data.files || []).sort(naturalSort);
    if (!files.length) return;

    pane3.pane.style.display = "inline-block";

    // Store the current folder and full unfiltered list for filtering
    pane3._relFolder = relFolder;
    pane3._allFiles = files;

    // Create filter bar if it doesn't exist yet
    if (!pane3.filter) {
      pane3.filter = document.createElement("input");
      pane3.filter.type = "text";
      pane3.filter.placeholder = "Filter files…";
      pane3.filter.style.width = "100%";
      pane3.filter.style.boxSizing = "border-box";
      pane3.filter.style.padding = "6px 8px";
      pane3.filter.style.marginBottom = "6px";
      pane3.filter.style.border = "1px solid #444";
      pane3.filter.style.background = "#222";
      pane3.filter.style.color = "#ddd";

      // Insert filter above the list
      pane3.pane.insertBefore(pane3.filter, pane3.list);

      // Live filtering
      pane3.filter.addEventListener("input", () => {
        const q = pane3.filter.value.toLowerCase();
        const filtered = pane3._allFiles.filter(f =>
          f.toLowerCase().includes(q)
        );
        renderPane3List(filtered, pane3._relFolder);
      });

      pane3.filter.addEventListener("focus", () => {
        kb.pane = 3;
        kb.index = -1;
      });
    }

    // Initial render
    renderPane3List(files, relFolder);
  };

  /* -------------------------------------------------------
     Helper: render Pane 3 file list
  ------------------------------------------------------- */
  function renderPane3List(files, relFolder) {
    pane3.list.innerHTML = "";

    files.forEach((name) => {
      const item = document.createElement("div");
      item.textContent = name;
      item.style.padding = "2px 4px";
      item.style.cursor = "pointer";

      const fullPath = `${relFolder}/${name}`;

      // RIGHT-CLICK CONTEXT MENU (optional but correct)
      item.oncontextmenu = (e) => {
        e.preventDefault();
        e.stopPropagation();
        showFileContextMenu(node.id, fullPath, e.clientX, e.clientY);
      };

      // LEFT-CLICK SELECT
      item.onclick = () => {
        state.selectedFile = name;
        state.selectedRootFile = "";
        state.selectedIsRootFile = false;

        // Persistent selection marker
        [...pane3.list.children].forEach(c => c.classList.remove("lia-selected"));
        item.classList.add("lia-selected");

        // Pane 3 becomes active
        kb.pane = 3;
        kb.index = getPaneItems(3).indexOf(item);
        highlightSelection(pane3.list, item, true);
        refreshHighlightModes();

        node._liaPreview.updateDropdownPreview(relFolder, name);
      };

      // DOUBLE-CLICK = select + apply
      item.ondblclick = async () => {
        state.selectedFile = name;
        state.selectedRootFile = "";
        state.selectedIsRootFile = false;

        node._liaPreview.updateDropdownPreview(relFolder, name);
        node._liaPreview.updatePersistentPreview(relFolder, name);

        /* Populate arrow list with files in this folder */
        const data2 = await fetchJSON(`/lia/files?folder=${encodeURIComponent(relFolder)}`);
        const files2 = (data2.files || []).sort(naturalSort);

        node._liaImageWidget.options.values = files2;
        node._liaImageWidget.value = `${relFolder}/${name}`;

        setFileName(node, `${relFolder}/${name}`);
        node.setDirtyCanvas(true);

        closeDropdown();
      };

      pane3.list.appendChild(item);
    });
  }

  function refreshHighlightModes() {
    [1, 2, 3].forEach(p => {
      const items = getPaneItems(p);
      items.forEach((el, i) => {
        el.classList.remove("lia-highlight-active");
        el.classList.remove("lia-highlight-passive");

        if (p === kb.pane && i === kb.index) {
          el.classList.add("lia-highlight-active");
        } else if (el.classList.contains("lia-selected")) {
          el.classList.add("lia-highlight-passive");
        }
      });
    });
  }

  function autoSelectCurrentImage() {
    const path = node._liaImageWidget?.value;

    if (!path) return;

    const deadline = Date.now() + 2000;
    const cancelled = () => userInteracted || node._liaDropdown !== dropdown || Date.now() > deadline;

    const parts = path.split("/").filter(Boolean);
    if (parts.length === 0) return;

    const file = parts.pop();
    const folder1 = parts[0] || "";
    const folder2 = parts[1] || "";

    const trySelect = () => {
      if (cancelled()) return;
      if (!pane1._allItems || !pane1.list.children.length) {
        requestAnimationFrame(trySelect);
        return;
      }

      /* -------------------------------------------------------
         Select folder1 OR root file
      ------------------------------------------------------- */
      if (folder1) {
        const el = [...pane1.list.children].find(
          c => c.textContent === folder1
        );
        if (el) {
          el.click();
          el.scrollIntoView({ block: "nearest" });

          // Keyboard: pane1, correct index
          kb.pane = 1;
          kb.index = getPaneItems(1).indexOf(el);
          highlightSelection(pane1.list, el, true);   // ACTIVE
        }
      } else {
        // Root file case
        const el = [...pane1.list.children].find(
          c => c.textContent === file
        );
        if (el) {
          el.click();
          el.scrollIntoView({ block: "nearest" });
          updateDropdownPreview("", file);

          kb.pane = 1;
          kb.index = getPaneItems(1).indexOf(el);
          highlightSelection(pane1.list, el, true);   // ACTIVE
        }
        return;
      }

      /* -------------------------------------------------------
         Select folder2 (if exists)
      ------------------------------------------------------- */
      const waitPane2 = () => {
        if (cancelled()) return;
        if (!pane2.list.children.length && folder2) {
          requestAnimationFrame(waitPane2);
          return;
        }

        if (folder2) {
          const el2 = [...pane2.list.children].find(
            c => c.textContent === folder2
          );
          if (el2) {
            el2.click();
            el2.scrollIntoView({ block: "nearest" });

            // Keyboard: pane2, correct index
            kb.pane = 2;
            kb.index = getPaneItems(2).indexOf(el2);
            highlightSelection(pane2.list, el2, true);   // ACTIVE
          }
        }

        /* -------------------------------------------------------
           Select file in pane3
        ------------------------------------------------------- */
        const waitPane3 = () => {
          if (cancelled()) return;
          if (!pane3.list.children.length) {
            requestAnimationFrame(waitPane3);
            return;
          }

          const el3 = [...pane3.list.children].find(
            c => c.textContent === file
          );
          if (el3) {
            el3.click();
            el3.scrollIntoView({ block: "nearest" });

            // Keyboard: pane3, correct index
            kb.pane = 3;
            kb.index = getPaneItems(3).indexOf(el3);
            highlightSelection(pane3.list, el3, true);   // ACTIVE
          }
        };

        waitPane3();
      };

      waitPane2();
    };

    trySelect();
  }

  /* -------------------------------------------------------
     Init
  ------------------------------------------------------- */
  observeSizeAndClamp(dropdown);

  loadRoot();
  autoSelectCurrentImage();
}