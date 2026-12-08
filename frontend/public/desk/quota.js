/**
 * 采种限额台账（手机端）：与 src/business/seed-quota.ts 同一套规则。
 * 按「母树编号 + 季度」分开核算；签收联按编号幂等，重送不重复扣额；
 * 超限只能待核；候领不占额度；实际领取以扣额联（领用编号）为准。
 * 台账存在 localStorage，手机重开后仍在。
 */
const STORAGE_KEY = "ancient-tree-patrol:seed-quota";

const empty = () => ({ permits: [], receipts: [], requisitions: [], issues: [] });

function load() {
  try {
    return { ...empty(), ...JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") };
  } catch {
    return empty();
  }
}

function save(store) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

const sum = (list) => list.reduce((total, value) => total + value, 0);

function ledger(store, treeCode, season) {
  const permit = store.permits.find((p) => p.treeCode === treeCode && p.season === season);
  const receipts = store.receipts.filter((r) => r.treeCode === treeCode && r.season === season);
  const issues = store.issues.filter((i) => i.treeCode === treeCode && i.season === season);
  const requisitions = store.requisitions.filter((q) => q.treeCode === treeCode && q.season === season);
  const limit = permit ? permit.limit : 0;
  const collected = sum(receipts.map((r) => r.accepted));
  const unverified = sum(receipts.filter((r) => !r.acknowledged).map((r) => r.accepted));
  const pendingReview = sum(receipts.map((r) => r.pendingReview));
  const issued = sum(issues.map((i) => i.quantity));
  const used = collected + issued;
  const available = Math.max(0, limit - used);
  const held = sum(
    requisitions.map((q) =>
      Math.max(0, q.requested - sum(store.issues.filter((i) => i.applicationNo === q.applicationNo).map((i) => i.quantity))),
    ),
  );
  const followups = [];
  if (!permit) followups.push("尚未核定采种上限，请先由档案负责人核定");
  if (unverified > 0) followups.push(`有 ${unverified} 粒采收回执未回，留给档案核对`);
  if (pendingReview > 0) followups.push(`有 ${pendingReview} 粒超限种子待核，不得转入可播种库存`);
  if (held > 0) followups.push(`有 ${held} 粒候领，核实余量后可按原申请号补领`);
  if (available > 0) followups.push(`剩余 ${available} 粒额度，可继续受理合规领种申请`);
  if (permit && available === 0) followups.push("本季额度已用完，新申请只能候领，或由档案负责人更正许可");
  return { treeCode, season, limit, collected, issued, used, available, unverified, pendingReview, held, receipts, requisitions, issues, followups };
}

/** 核定或更正采种上限（更正留痕）。 */
export function setLimit(treeCode, season, limit, reason = "档案核定") {
  if (!treeCode || !season) throw new Error("缺少母树编号或季度");
  if (!Number.isInteger(limit) || limit < 0) throw new Error("采种上限必须是不小于 0 的整数");
  const store = load();
  const now = new Date().toISOString();
  const permit = store.permits.find((p) => p.treeCode === treeCode && p.season === season);
  if (permit) {
    permit.history.push({ limit, reason, changedAt: now });
    permit.limit = limit;
    save(store);
    return `${treeCode} ${season} 采种许可已更正为 ${limit} 粒`;
  }
  store.permits.push({ treeCode, season, limit, history: [{ limit, reason: "首次核定", changedAt: now }] });
  save(store);
  return `${treeCode} ${season} 采种许可已核定为 ${limit} 粒`;
}

/** 现场采种签收联入账；同一签收编号重送时按原号核对，不重复扣额。 */
export function sendReceipt({ receiptNo, treeCode, season, quantity, collector, acknowledged }) {
  if (!receiptNo || !treeCode || !season || !collector) throw new Error("缺少签收编号、母树编号、季度或巡查员");
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("采收数量必须是正整数");
  const store = load();
  const now = new Date().toISOString();
  const existing = store.receipts.find((r) => r.receiptNo === receiptNo);
  if (existing) {
    if (existing.treeCode !== treeCode || existing.season !== season || existing.quantity !== quantity) {
      throw new Error(`签收联 ${receiptNo} 与原记录不一致，仍按原号计 ${existing.accepted} 粒，未重复扣额`);
    }
    existing.submissions += 1;
    existing.lastAt = now;
    if (acknowledged) existing.acknowledged = true;
    save(store);
    return `签收联 ${receiptNo} 系重送（第 ${existing.submissions} 次），仍按原号计 ${existing.accepted} 粒，未重复扣额`;
  }
  const snap = ledger(store, treeCode, season);
  const accepted = Math.min(quantity, snap.available);
  const pendingReview = quantity - accepted;
  store.receipts.push({
    receiptNo, treeCode, season, quantity, collector, accepted, pendingReview,
    acknowledged: Boolean(acknowledged), submissions: 1, firstAt: now, lastAt: now,
  });
  save(store);
  const extra = pendingReview > 0 ? `，超限 ${pendingReview} 粒只能待核，不得转入可播种库存` : "";
  return `签收联 ${receiptNo} 已入账 ${accepted} 粒${extra}`;
}

/** 领种判定：已实际采收 / 可以领走的额度 / 留给档案核对的差额分别交给苗床。 */
export function determine({ applicationNo, treeCode, season, bedName, requested }) {
  if (!applicationNo || !treeCode || !season || !bedName) throw new Error("缺少申请编号、母树编号、季度或苗床");
  if (!Number.isInteger(requested) || requested <= 0) throw new Error("申请数量必须是正整数");
  const store = load();
  let req = store.requisitions.find((q) => q.applicationNo === applicationNo);
  if (!req) {
    req = { applicationNo, treeCode, season, bedName, requested, createdAt: new Date().toISOString() };
    store.requisitions.push(req);
    save(store);
  }
  const snap = ledger(store, req.treeCode, req.season);
  const issuedSoFar = sum(store.issues.filter((i) => i.applicationNo === req.applicationNo).map((i) => i.quantity));
  const deficit = Math.max(0, req.requested - issuedSoFar);
  const issuableNow = Math.min(deficit, snap.available);
  let message;
  if (deficit === 0) message = `申请 ${req.applicationNo} 已领讫 ${issuedSoFar} 粒，无需再领`;
  else if (issuableNow === deficit) message = `申请 ${req.applicationNo} 的 ${deficit} 粒可全部领取`;
  else if (issuableNow > 0) message = `可先领合规部分 ${issuableNow} 粒，其余 ${deficit - issuableNow} 粒候领（不占额度），核实余量后按原号 ${req.applicationNo} 补领`;
  else message = `当前无可领额度，整笔 ${deficit} 粒开候领回执（不占额度），核实余量后按原号 ${req.applicationNo} 重新办理`;
  return {
    applicationNo: req.applicationNo, treeCode: req.treeCode, season: req.season, bedName: req.bedName,
    requested: req.requested, issuedSoFar, deficit,
    collected: snap.collected, available: snap.available, unverified: snap.unverified,
    issuableNow, heldReceipt: issuableNow < deficit, message,
  };
}

/** 在苗床实际领取：按扣额联扣减额度并签发领用编号。whole 给不齐整笔就不发。 */
export function issue(applicationNo, mode = "partial") {
  const store = load();
  const req = store.requisitions.find((q) => q.applicationNo === applicationNo);
  if (!req) throw new Error(`没有找到领种申请 ${applicationNo}`);
  const snap = ledger(store, req.treeCode, req.season);
  const issuedSoFar = sum(store.issues.filter((i) => i.applicationNo === req.applicationNo).map((i) => i.quantity));
  const deficit = req.requested - issuedSoFar;
  if (deficit <= 0) throw new Error(`申请 ${req.applicationNo} 已领讫，不能重复领取`);
  const grant = Math.min(deficit, snap.available);
  if (mode === "whole" && grant < deficit) {
    return `整笔 ${deficit} 粒暂时给不齐，已开候领回执（未占额度），核实余量后按原号 ${req.applicationNo} 重新办理`;
  }
  if (grant <= 0) {
    return `${req.treeCode} 本季已无实际剩额，${deficit} 粒候领，可按原号 ${req.applicationNo} 重新办理`;
  }
  const issueNo = `ISS-${req.treeCode}-${String(store.issues.length + 1).padStart(3, "0")}`;
  store.issues.push({
    issueNo, applicationNo: req.applicationNo, treeCode: req.treeCode, season: req.season,
    bedName: req.bedName, quantity: grant, issuedAt: new Date().toISOString(),
  });
  save(store);
  const left = deficit - grant;
  return left > 0
    ? `已按扣额联 ${issueNo} 领取 ${grant} 粒，原申请还缺 ${left} 粒，候领补领`
    : `已按扣额联 ${issueNo} 领取 ${grant} 粒，申请 ${req.applicationNo} 已领讫`;
}

/** 按申请号回查：已扣下的数量、领用编号、原申请还缺多少。 */
export function requisitionStatus(applicationNo) {
  const store = load();
  const req = store.requisitions.find((q) => q.applicationNo === applicationNo);
  if (!req) throw new Error(`没有找到领种申请 ${applicationNo}`);
  const slips = store.issues.filter((i) => i.applicationNo === req.applicationNo);
  const issued = sum(slips.map((i) => i.quantity));
  const issueNos = slips.map((i) => i.issueNo);
  const deficit = Math.max(0, req.requested - issued);
  return {
    ...req, issued, issueNos, deficit,
    message: `申请 ${req.applicationNo} 已扣 ${issued} 粒（领用编号：${issueNos.join("、") || "暂无"}），原申请还缺 ${deficit} 粒`,
  };
}

/** 树木档案视角：某母树本季已用限额与后续操作。 */
export function snapshot(treeCode, season) {
  if (!treeCode || !season) throw new Error("缺少母树编号或季度");
  return ledger(load(), treeCode, season);
}
