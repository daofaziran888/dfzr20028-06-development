import { $, list, action, notify } from "./client.js";
import * as quota from "./quota.js";
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("field-notebook-v1", 1);
  request.onupgradeneeded = () =>
    request.result.createObjectStore("observations", { keyPath: "id" });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
async function records() {
  const db = await database;
  return new Promise((resolve, reject) => {
    const request = db
      .transaction("observations")
      .objectStore("observations")
      .getAll();
    request.onsuccess = () =>
      resolve(
        request.result.sort((a, b) => b.created.localeCompare(a.created)),
      );
    request.onerror = () => reject(request.error);
  });
}
async function store(row) {
  const db = await database;
  await new Promise((resolve, reject) => {
    const tx = db.transaction("observations", "readwrite");
    tx.objectStore("observations").put(row);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error("本机存储不可用"));
  });
}
const draftKey = "field-notebook-draft";
let draft = { id: crypto.randomUUID(), point: null };
try {
  Object.assign(draft, JSON.parse(localStorage.getItem(draftKey) || "{}"));
} catch {
  notify("未能恢复上次草稿", true);
}
$("site").value = draft.site || "";
$("note").value = draft.note || "";
function coordinates(point) {
  return point
    ? `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}（±${Math.round(point.accuracy)} 米）`
    : "尚未定位";
}
$("location").textContent = coordinates(draft.point);
function saveDraft() {
  draft.site = $("site").value;
  draft.note = $("note").value;
  try {
    localStorage.setItem(draftKey, JSON.stringify(draft));
  } catch {
    notify("草稿写入失败，请检查本机可用空间", true);
  }
}
$("form").addEventListener("input", saveDraft);
window.addEventListener("pagehide", saveDraft);
action($("locate"), "click", async () => {
  if (!navigator.geolocation)
    throw new Error("此设备无法定位，可以手工填写点位");
  const activeDraft = draft;
  const pos = await new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      timeout: 10000,
      enableHighAccuracy: true,
    }),
  );
  if (activeDraft !== draft) return;
  draft.point = {
    lat: pos.coords.latitude,
    lon: pos.coords.longitude,
    accuracy: pos.coords.accuracy,
  };
  $("location").textContent = coordinates(draft.point);
  saveDraft();
  notify("定位已加入草稿");
});
async function refresh() {
  list(
    await records(),
    (el, row) => {
      const title = document.createElement("strong"),
        text = document.createElement("p"),
        meta = document.createElement("small");
      title.textContent = row.site;
      text.textContent = row.note;
      meta.textContent = `${new Date(row.created).toLocaleString()} · ${coordinates(row.point)}`;
      el.append(title, text, meta);
    },
    "本机尚无观察记录。",
  );
}
action($("form"), "submit", async () => {
  saveDraft();
  if (!draft.site.trim() || !draft.note.trim())
    throw new Error("请填写点位和笔记");
  await store({ ...draft, created: new Date().toISOString() });
  draft = { id: crypto.randomUUID(), point: null };
  $("form").reset();
  $("location").textContent = coordinates(null);
  saveDraft();
  await refresh();
  notify("已保存在这台设备");
});
action($("export"), "click", async () => {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(await records(), null, 2)], {
      type: "application/json",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = "field-notebook.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});
refresh().catch((e) => notify(e.message, true));

// ---- 采种限额与领种判定（台账存 localStorage，手机重开后仍在）----
function base() {
  const treeCode = $("q-tree").value.trim();
  const season = $("q-season").value.trim();
  if (!treeCode || !season) throw new Error("请先填写母树编号和季度");
  return { treeCode, season };
}
function showQuota(lines) {
  const nodes = lines.map((line) => {
    const p = document.createElement("p");
    p.textContent = line;
    return p;
  });
  const article = document.createElement("article");
  article.append(...nodes);
  $("quota-result").replaceChildren(article);
}
function showSnapshot(snap) {
  showQuota([
    `母树 ${snap.treeCode} · ${snap.season} · 核定上限 ${snap.limit} 粒`,
    `已实际采收 ${snap.collected} 粒（留档核对 ${snap.unverified} 粒）· 已签发领用 ${snap.issued} 粒 · 已用限额 ${snap.used} 粒`,
    `可以领走的额度 ${snap.available} 粒 · 候领 ${snap.held} 粒 · 超限待核 ${snap.pendingReview} 粒`,
    ...snap.followups.map((f) => `后续：${f}`),
  ]);
}
action($("q-limit-form"), "submit", async () => {
  const { treeCode, season } = base();
  notify(quota.setLimit(treeCode, season, Number.parseInt($("q-limit").value, 10)));
  showSnapshot(quota.snapshot(treeCode, season));
});
action($("q-receipt-form"), "submit", async () => {
  const { treeCode, season } = base();
  const message = quota.sendReceipt({
    receiptNo: $("q-receipt").value.trim(),
    treeCode,
    season,
    quantity: Number.parseInt($("q-qty").value, 10),
    collector: $("q-collector").value.trim(),
    acknowledged: $("q-ack").checked,
  });
  notify(message);
  showSnapshot(quota.snapshot(treeCode, season));
});
action($("q-req-form"), "submit", async () => {
  const { treeCode, season } = base();
  const det = quota.determine({
    applicationNo: $("q-app").value.trim(),
    treeCode,
    season,
    bedName: $("q-bed").value.trim(),
    requested: Number.parseInt($("q-req").value, 10),
  });
  showQuota([
    `申请 ${det.applicationNo}（${det.bedName}，${det.requested} 粒）· 已扣 ${det.issuedSoFar} 粒 · 还缺 ${det.deficit} 粒`,
    `已实际采收 ${det.collected} 粒 · 可以领走的额度 ${det.available} 粒 · 留给档案核对的差额 ${det.unverified} 粒`,
    det.message,
  ]);
  notify(det.message);
});
action($("q-issue"), "click", async () => {
  const message = quota.issue($("q-app").value.trim(), "partial");
  notify(message);
  try {
    const { treeCode, season } = base();
    showSnapshot(quota.snapshot(treeCode, season));
  } catch {
    /* 未填母树编号时只显示领取结果 */
  }
});
action($("q-issue-whole"), "click", async () => {
  const message = quota.issue($("q-app").value.trim(), "whole");
  notify(message);
  try {
    const { treeCode, season } = base();
    showSnapshot(quota.snapshot(treeCode, season));
  } catch {
    /* 未填母树编号时只显示领取结果 */
  }
});
action($("q-snapshot"), "click", async () => {
  const { treeCode, season } = base();
  showSnapshot(quota.snapshot(treeCode, season));
});
action($("q-status"), "click", async () => {
  const status = quota.requisitionStatus($("q-app").value.trim());
  showQuota([
    `申请 ${status.applicationNo}（${status.bedName}，${status.requested} 粒）`,
    `已扣 ${status.issued} 粒 · 领用编号：${status.issueNos.join("、") || "暂无"} · 原申请还缺 ${status.deficit} 粒`,
  ]);
  notify(status.message);
});
if ("serviceWorker" in navigator)
  navigator.serviceWorker
    .register("./sw.js")
    .catch(() => notify("离线启动未就绪，请联网重开一次", true));
