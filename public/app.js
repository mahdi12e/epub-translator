(() => {
  const $ = id => document.getElementById(id);
  const els = {
    file: $("epubFile"), fileLabel: $("fileLabel"), fileMeta: $("fileMeta"),
    start: $("startBtn"), pause: $("pauseBtn"), cancel: $("cancelBtn"),
    status: $("status"), progress: $("progress"), progressText: $("progressText"),
    log: $("log"), download: $("downloadLink"), password: $("appPassword"),
    source: $("sourceLanguage"), target: $("targetLanguage"), drop: $("dropzone")
  };
  let selectedFile = null;
  let running = false;
  let paused = false;
  let cancelled = false;
  let activeDownloadUrl = null;

  function log(message) {
    els.log.textContent = (els.log.textContent + message + "\n").slice(-5000);
    els.log.scrollTop = els.log.scrollHeight;
  }
  function status(message) { els.status.textContent = message; }
  function progress(done, total) {
    const pct = total ? Math.round(done / total * 100) : 0;
    els.progress.value = pct;
    els.progressText.textContent = pct + "٪";
  }
  function setRunning(value) {
    running = value;
    els.start.disabled = value || !selectedFile;
    els.pause.disabled = !value;
    els.cancel.disabled = !value;
    els.file.disabled = value;
  }
  function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
  async function waitIfPaused() {
    while (paused && !cancelled) await wait(250);
    if (cancelled) throw new Error("ترجمه لغو شد.");
  }
  function normalizePath(path) {
    const parts = [];
    for (const p of path.split("/")) {
      if (!p || p === ".") continue;
      if (p === "..") parts.pop(); else parts.push(p);
    }
    return parts.join("/");
  }
  function resolveHref(baseFile, href) {
    const clean = decodeURIComponent(href.split("#")[0].split("?")[0]);
    return normalizePath(baseFile.includes("/") ? baseFile.slice(0, baseFile.lastIndexOf("/") + 1) + clean : clean);
  }
  function isTranslatable(node) {
    const text = node.nodeValue;
    if (!text || !text.trim()) return false;
    const parent = node.parentElement;
    if (!parent) return false;
    if (parent.closest("script,style,code,pre,svg,math,head")) return false;
    if (parent.closest("[translate='no'],[contenteditable='true']")) return false;
    return true;
  }
  function parseXml(text, label) {
    const doc = new DOMParser().parseFromString(text, "application/xhtml+xml");
    if ([...doc.getElementsByTagName("*")].some(el => el.localName === "parsererror")) throw new Error("ساختار XML این بخش معتبر نیست: " + label);
    return doc;
  }
  async function apiTranslate(items) {
    const response = await fetch("/api/translate", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-app-password": els.password.value
      },
      body: JSON.stringify({
        items,
        sourceLanguage: els.source.value,
        targetLanguage: els.target.value
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = typeof data.detail === "string" ? data.detail : (data.detail ? JSON.stringify(data.detail) : "");
      const parts = [data.error || "خطای سرور: " + response.status];
      if (data.status) parts.push("HTTP SandBase: " + data.status);
      if (detail) parts.push("جزئیات: " + detail.slice(0, 1000));
      throw new Error(parts.join(" | "));
    }
    if (!Array.isArray(data.translations) || data.translations.length !== items.length) {
      throw new Error("پاسخ ترجمه ناقص است.");
    }
    return data.translations;
  }
  async function loadBook(file) {
    if (!window.JSZip) throw new Error("کتابخانه پردازش EPUB بارگذاری نشده است. اتصال اینترنت را بررسی کنید.");
    const zip = await JSZip.loadAsync(file);
    const containerFile = zip.file("META-INF/container.xml");
    if (!containerFile) throw new Error("فایل container.xml در EPUB پیدا نشد.");
    const container = parseXml(await containerFile.async("text"), "container.xml");
    const rootfile = [...container.getElementsByTagName("*")].find(el => el.localName === "rootfile");
    const opfPath = rootfile?.getAttribute("full-path");
    if (!opfPath || !zip.file(opfPath)) throw new Error("فایل OPF کتاب پیدا نشد.");
    const opf = parseXml(await zip.file(opfPath).async("text"), opfPath);
    const manifest = new Map();
    [...opf.getElementsByTagName("*")].filter(item => item.localName === "item" && item.parentElement?.localName === "manifest").forEach(item => {
      manifest.set(item.getAttribute("id"), {
        href: item.getAttribute("href"),
        type: item.getAttribute("media-type"),
        properties: item.getAttribute("properties") || ""
      });
    });
    const spine = [...opf.getElementsByTagName("*")].filter(item => item.localName === "itemref" && item.parentElement?.localName === "spine")
      .map(item => manifest.get(item.getAttribute("idref")))
      .filter(item => item && /application\/(xhtml\+xml|xml)/i.test(item.type || ""));
    if (!spine.length) throw new Error("بخش‌های متنی کتاب در spine پیدا نشدند.");
    const documents = [];
    for (const item of spine) {
      const path = resolveHref(opfPath, item.href);
      const entry = zip.file(path);
      if (!entry) continue;
      const doc = parseXml(await entry.async("text"), path);
      const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) if (isTranslatable(walker.currentNode)) nodes.push(walker.currentNode);
      if (nodes.length) documents.push({ path, doc, nodes });
    }
    if (!documents.length) throw new Error("متن قابل ترجمه در کتاب پیدا نشد.");
    return { zip, documents };
  }
  async function translateBook() {
    if (running || !selectedFile) return;
    if (!els.password.value.trim()) { status("رمز دسترسی را وارد کنید."); return; }
    setRunning(true);
    paused = false;
    cancelled = false;
    els.log.textContent = "";
    els.download.hidden = true;
    progress(0, 1);
    try {
      status("در حال باز کردن EPUB...");
      log("فایل: " + selectedFile.name);
      const { zip, documents } = await loadBook(selectedFile);
      const allNodes = documents.flatMap(doc => doc.nodes.map(node => ({ doc, node, text: node.nodeValue })));
      const batchSize = 12;
      const total = allNodes.length;
      log("بخش‌های کتاب: " + documents.length + " | قطعه‌های متنی: " + total);
      let done = 0;
      for (let start = 0; start < total; start += batchSize) {
        await waitIfPaused();
        const batch = allNodes.slice(start, start + batchSize);
        const translations = await apiTranslate(batch.map(x => ({ text: x.text })));
        translations.forEach((value, i) => { batch[i].node.nodeValue = value; });
        done += batch.length;
        progress(done, total);
        status("ترجمه در حال انجام است...");
        log("ترجمه شد: " + done + " از " + total);
      }
      await waitIfPaused();
      status("در حال ساخت فایل EPUB...");
      for (const item of documents) {
        zip.file(item.path, new XMLSerializer().serializeToString(item.doc));
      }
      zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
      const blob = await zip.generateAsync({
        type: "blob",
        mimeType: "application/epub+zip",
        compression: "DEFLATE",
        compressionOptions: { level: 5 }
      });
      if (activeDownloadUrl) URL.revokeObjectURL(activeDownloadUrl);
      activeDownloadUrl = URL.createObjectURL(blob);
      const base = selectedFile.name.replace(/\.epub$/i, "");
      els.download.href = activeDownloadUrl;
      els.download.download = base + "-translated.epub";
      els.download.textContent = "دریافت " + base + "-translated.epub";
      els.download.hidden = false;
      progress(total, total);
      status("ترجمه کامل شد.");
      log("فایل خروجی آماده دانلود است. فایل اصلی تغییر نکرده است.");
    } catch (error) {
      status(cancelled ? "ترجمه لغو شد." : "خطا");
      log("خطا: " + error.message);
    } finally {
      paused = false;
      setRunning(false);
    }
  }

  els.file.addEventListener("change", () => {
    selectedFile = els.file.files?.[0] || null;
    if (selectedFile && !/\.epub$/i.test(selectedFile.name)) {
      selectedFile = null;
      els.file.value = "";
      status("فقط فایل EPUB پشتیبانی می‌شود.");
    }
    els.fileLabel.textContent = selectedFile ? selectedFile.name : "فایل EPUB را انتخاب کنید";
    els.fileMeta.hidden = !selectedFile;
    els.fileMeta.textContent = selectedFile ? (selectedFile.size / 1024 / 1024).toFixed(2) + " MB" : "";
    els.start.disabled = !selectedFile || running;
    els.download.hidden = true;
  });
  els.start.addEventListener("click", translateBook);
  els.pause.addEventListener("click", () => {
    if (!running) return;
    paused = !paused;
    els.pause.textContent = paused ? "ادامه" : "مکث";
    status(paused ? "متوقف موقت" : "ترجمه ادامه دارد...");
  });
  els.cancel.addEventListener("click", () => { cancelled = true; paused = false; });
  ["dragenter", "dragover"].forEach(name => els.drop.addEventListener(name, e => {
    e.preventDefault(); els.drop.classList.add("dragging");
  }));
  ["dragleave", "drop"].forEach(name => els.drop.addEventListener(name, e => {
    e.preventDefault(); els.drop.classList.remove("dragging");
  }));
  els.drop.addEventListener("drop", e => {
    const file = e.dataTransfer.files?.[0];
    if (file) {
      const transfer = new DataTransfer(); transfer.items.add(file);
      els.file.files = transfer.files; els.file.dispatchEvent(new Event("change"));
    }
  });
})();