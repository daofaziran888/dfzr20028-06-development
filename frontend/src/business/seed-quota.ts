/**
 * 苗木繁育·采种限额台账。
 *
 * 按「母树编号 + 季度」分开核算采种上限：
 * - 现场采种签收联按签收编号幂等入账，同一批重送不重复扣额；
 * - 超过已核定上限的种子只能待核，不能改成可播种库存；
 * - 领种判定把「已实际采收 / 可以领走的额度 / 留给档案核对的差额」分别交给苗床；
 * - 候领不占额度，实际领取以采种扣额联（领用编号）为准，另一张申领单不能重复用掉已签发数量。
 *
 * 台账每次操作直接读写 localStorage，手机重开后数据仍在，可按扣额联继续领取。
 */

const STORAGE_KEY = 'ancient-tree-patrol:seed-quota'

/** 采种许可：按母树 + 季度核定，更正留痕。 */
export interface SeedPermit {
  treeCode: string
  season: string
  limit: number
  history: { limit: number; reason: string; changedAt: string }[]
}

/** 现场采种签收联：按签收编号幂等，重送不重复扣额。 */
export interface CollectionReceipt {
  receiptNo: string
  treeCode: string
  season: string
  quantity: number
  collector: string
  /** 计入扣额的实际采收数量 */
  accepted: number
  /** 超过已核定上限、只能待核的数量（不得转入可播种库存） */
  pendingReview: number
  /** 手机在线回执是否已回（档案是否已核对） */
  acknowledged: boolean
  /** 签收联送抵次数（重送会累加，但只入账一次） */
  submissions: number
  firstAt: string
  lastAt: string
}

/** 领种申请：候领不占额度。 */
export interface SeedRequisition {
  applicationNo: string
  treeCode: string
  season: string
  bedName: string
  requested: number
  createdAt: string
}

/** 采种扣额联：实际领取时签发，领用编号可回查。 */
export interface IssueSlip {
  issueNo: string
  applicationNo: string
  treeCode: string
  season: string
  bedName: string
  quantity: number
  issuedAt: string
}

interface SeedQuotaStore {
  permits: SeedPermit[]
  receipts: CollectionReceipt[]
  requisitions: SeedRequisition[]
  issues: IssueSlip[]
}

function emptyStore(): SeedQuotaStore {
  return { permits: [], receipts: [], requisitions: [], issues: [] }
}

function loadStore(): SeedQuotaStore {
  if (typeof window === 'undefined' || !window.localStorage) return emptyStore()
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) return emptyStore()
  try {
    return { ...emptyStore(), ...(JSON.parse(raw) as SeedQuotaStore) }
  } catch {
    return emptyStore()
  }
}

function saveStore(store: SeedQuotaStore): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
  }
}

/** 清空采种限额台账（回到初始状态时使用）。 */
export function resetSeedQuota(): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(STORAGE_KEY)
  }
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

/** 树木档案视角的限额快照：已用限额、实际剩额与后续操作。 */
export interface TreeQuotaSnapshot {
  treeCode: string
  season: string
  /** 已核定采种上限 */
  limit: number
  /** 已实际采收（计入扣额） */
  collected: number
  /** 已签发领用（扣额联合计） */
  issued: number
  /** 已用限额 = 已实际采收 + 已签发领用 */
  used: number
  /** 实际剩额：可以领走的额度 */
  available: number
  /** 留给档案核对的差额：回执未回的采收数量 */
  unverified: number
  /** 超限待核数量：不得转入可播种库存 */
  pendingReview: number
  /** 候领总量（未占额度） */
  held: number
  receipts: CollectionReceipt[]
  requisitions: SeedRequisition[]
  issues: IssueSlip[]
  /** 后续操作提示 */
  followups: string[]
}

function ledgerOf(store: SeedQuotaStore, treeCode: string, season: string): TreeQuotaSnapshot {
  const permit = store.permits.find((p) => p.treeCode === treeCode && p.season === season)
  const receipts = store.receipts.filter((r) => r.treeCode === treeCode && r.season === season)
  const issues = store.issues.filter((i) => i.treeCode === treeCode && i.season === season)
  const requisitions = store.requisitions.filter((q) => q.treeCode === treeCode && q.season === season)
  const limit = permit?.limit ?? 0
  const collected = sum(receipts.map((r) => r.accepted))
  const unverified = sum(receipts.filter((r) => !r.acknowledged).map((r) => r.accepted))
  const pendingReview = sum(receipts.map((r) => r.pendingReview))
  const issued = sum(issues.map((i) => i.quantity))
  const used = collected + issued
  const available = Math.max(0, limit - used)
  const held = sum(
    requisitions.map((q) => {
      const done = sum(store.issues.filter((i) => i.applicationNo === q.applicationNo).map((i) => i.quantity))
      return Math.max(0, q.requested - done)
    }),
  )
  const followups: string[] = []
  if (!permit) followups.push('尚未核定采种上限，请先由档案负责人核定')
  if (unverified > 0) followups.push(`有 ${unverified} 粒采收回执未回，留给档案核对`)
  if (pendingReview > 0) followups.push(`有 ${pendingReview} 粒超限种子待核，不得转入可播种库存`)
  if (held > 0) followups.push(`有 ${held} 粒候领，核实余量后可按原申请号补领`)
  if (available > 0) followups.push(`剩余 ${available} 粒额度，可继续受理合规领种申请`)
  if (permit && available === 0) followups.push('本季额度已用完，新申请只能候领，或由档案负责人更正许可')
  return {
    treeCode, season, limit, collected, issued, used, available,
    unverified, pendingReview, held, receipts, requisitions, issues, followups,
  }
}

/** 核定或更正采种上限（档案负责人操作，更正留痕）。 */
export function setSeedLimit(
  treeCode: string,
  season: string,
  limit: number,
  reason = '档案核定',
): { ok: boolean; message: string } {
  if (!treeCode.trim() || !season.trim()) return { ok: false, message: '缺少母树编号或季度' }
  if (!Number.isInteger(limit) || limit < 0) return { ok: false, message: '采种上限必须是不小于 0 的整数' }
  const store = loadStore()
  const now = new Date().toISOString()
  const permit = store.permits.find((p) => p.treeCode === treeCode && p.season === season)
  if (permit) {
    permit.history.push({ limit, reason, changedAt: now })
    permit.limit = limit
    saveStore(store)
    return { ok: true, message: `${treeCode} ${season} 采种许可已更正为 ${limit} 粒（${reason}）` }
  }
  store.permits.push({ treeCode, season, limit, history: [{ limit, reason: '首次核定', changedAt: now }] })
  saveStore(store)
  return { ok: true, message: `${treeCode} ${season} 采种许可已核定为 ${limit} 粒` }
}

export interface ReceiptInput {
  receiptNo: string
  treeCode: string
  season: string
  quantity: number
  collector: string
  /** 手机在线回执是否随联回来；未回的采收留给档案核对 */
  acknowledged?: boolean
}

export interface ReceiptResult {
  ok: boolean
  duplicate: boolean
  accepted: number
  pendingReview: number
  message: string
}

/** 现场采种签收联入账；同一签收编号重送时按原号核对，不重复扣额。 */
export function submitCollectionReceipt(input: ReceiptInput): ReceiptResult {
  const receiptNo = input.receiptNo?.trim() ?? ''
  const treeCode = input.treeCode?.trim() ?? ''
  const season = input.season?.trim() ?? ''
  const collector = input.collector?.trim() ?? ''
  if (!receiptNo || !treeCode || !season || !collector) {
    return { ok: false, duplicate: false, accepted: 0, pendingReview: 0, message: '缺少签收编号、母树编号、季度或巡查员' }
  }
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    return { ok: false, duplicate: false, accepted: 0, pendingReview: 0, message: '采收数量必须是正整数' }
  }
  const store = loadStore()
  const now = new Date().toISOString()
  const existing = store.receipts.find((r) => r.receiptNo === receiptNo)
  if (existing) {
    if (existing.treeCode !== treeCode || existing.season !== season || existing.quantity !== input.quantity) {
      return {
        ok: false, duplicate: true, accepted: existing.accepted, pendingReview: existing.pendingReview,
        message: `签收联 ${receiptNo} 与原记录不一致，仍按原号计 ${existing.accepted} 粒，未重复扣额`,
      }
    }
    existing.submissions += 1
    existing.lastAt = now
    if (input.acknowledged) existing.acknowledged = true
    saveStore(store)
    return {
      ok: true, duplicate: true, accepted: existing.accepted, pendingReview: existing.pendingReview,
      message: `签收联 ${receiptNo} 系重送（第 ${existing.submissions} 次），仍按原号计 ${existing.accepted} 粒，未重复扣额`,
    }
  }
  const snap = ledgerOf(store, treeCode, season)
  const accepted = Math.min(input.quantity, snap.available)
  const pendingReview = input.quantity - accepted
  store.receipts.push({
    receiptNo, treeCode, season, quantity: input.quantity, collector,
    accepted, pendingReview,
    acknowledged: Boolean(input.acknowledged),
    submissions: 1, firstAt: now, lastAt: now,
  })
  saveStore(store)
  const extra = pendingReview > 0 ? `，超限 ${pendingReview} 粒只能待核，不得转入可播种库存` : ''
  return { ok: true, duplicate: false, accepted, pendingReview, message: `签收联 ${receiptNo} 已入账 ${accepted} 粒${extra}` }
}

export interface RequisitionInput {
  applicationNo: string
  treeCode: string
  season: string
  bedName: string
  requested: number
}

/** 领种判定结果：三个数分别交给苗床。 */
export interface Determination {
  ok: boolean
  applicationNo: string
  treeCode: string
  season: string
  bedName: string
  requested: number
  /** 已按扣额联扣下的数量 */
  issuedSoFar: number
  /** 原申请还缺多少 */
  deficit: number
  /** 已实际采收的数量 */
  collected: number
  /** 可以领走的额度 */
  available: number
  /** 留给档案核对的差额 */
  unverified: number
  /** 本次可领（先领合规部分） */
  issuableNow: number
  /** 是否只能给候领回执（候领不占额度，可按原号重新办理） */
  heldReceipt: boolean
  message: string
}

/** 领种判定；同一申请编号重复提交即按原号重新办理，不产生第二笔申请。 */
export function applyForSeeds(input: RequisitionInput): Determination {
  const applicationNo = input.applicationNo?.trim() ?? ''
  const treeCode = input.treeCode?.trim() ?? ''
  const season = input.season?.trim() ?? ''
  const bedName = input.bedName?.trim() ?? ''
  const fail = (message: string): Determination => ({
    ok: false, applicationNo, treeCode, season, bedName, requested: 0,
    issuedSoFar: 0, deficit: 0, collected: 0, available: 0, unverified: 0,
    issuableNow: 0, heldReceipt: false, message,
  })
  if (!applicationNo || !treeCode || !season || !bedName) return fail('缺少申请编号、母树编号、季度或苗床')
  if (!Number.isInteger(input.requested) || input.requested <= 0) return fail('申请数量必须是正整数')
  const store = loadStore()
  let req = store.requisitions.find((q) => q.applicationNo === applicationNo)
  if (!req) {
    req = { applicationNo, treeCode, season, bedName, requested: input.requested, createdAt: new Date().toISOString() }
    store.requisitions.push(req)
    saveStore(store)
  }
  const snap = ledgerOf(store, req.treeCode, req.season)
  const issuedSoFar = sum(store.issues.filter((i) => i.applicationNo === req.applicationNo).map((i) => i.quantity))
  const deficit = Math.max(0, req.requested - issuedSoFar)
  const issuableNow = Math.min(deficit, snap.available)
  const heldReceipt = issuableNow < deficit
  let message: string
  if (deficit === 0) {
    message = `申请 ${req.applicationNo} 已领讫 ${issuedSoFar} 粒，无需再领`
  } else if (issuableNow === deficit) {
    message = `申请 ${req.applicationNo} 的 ${deficit} 粒可全部领取`
  } else if (issuableNow > 0) {
    message = `可先领合规部分 ${issuableNow} 粒，其余 ${deficit - issuableNow} 粒候领（不占额度），核实余量后按原号 ${req.applicationNo} 补领`
  } else {
    message = `当前无可领额度，整笔 ${deficit} 粒开候领回执（不占额度），核实余量后按原号 ${req.applicationNo} 重新办理`
  }
  return {
    ok: true,
    applicationNo: req.applicationNo,
    treeCode: req.treeCode,
    season: req.season,
    bedName: req.bedName,
    requested: req.requested,
    issuedSoFar,
    deficit,
    collected: snap.collected,
    available: snap.available,
    unverified: snap.unverified,
    issuableNow,
    heldReceipt,
    message,
  }
}

export interface IssueResult {
  ok: boolean
  issued: number
  issueNo?: string
  deficit: number
  held: boolean
  message: string
}

/**
 * 在苗床实际领取：按采种扣额联扣减额度并签发领用编号。
 * mode 为 'whole' 时给不齐整笔就不发，只开候领回执；'partial' 时先领合规部分。
 */
export function issueSeeds(applicationNo: string, mode: 'partial' | 'whole' = 'partial'): IssueResult {
  const store = loadStore()
  const req = store.requisitions.find((q) => q.applicationNo === applicationNo.trim())
  if (!req) {
    return { ok: false, issued: 0, deficit: 0, held: false, message: `没有找到领种申请 ${applicationNo}` }
  }
  const snap = ledgerOf(store, req.treeCode, req.season)
  const issuedSoFar = sum(store.issues.filter((i) => i.applicationNo === req.applicationNo).map((i) => i.quantity))
  const deficit = req.requested - issuedSoFar
  if (deficit <= 0) {
    return { ok: false, issued: 0, deficit: 0, held: false, message: `申请 ${req.applicationNo} 已领讫，不能重复领取` }
  }
  const grant = Math.min(deficit, snap.available)
  if (mode === 'whole' && grant < deficit) {
    return {
      ok: true, issued: 0, deficit, held: true,
      message: `整笔 ${deficit} 粒暂时给不齐，已开候领回执（未占额度），核实余量后按原号 ${req.applicationNo} 重新办理`,
    }
  }
  if (grant <= 0) {
    return {
      ok: true, issued: 0, deficit, held: true,
      message: `${req.treeCode} 本季已无实际剩额，${deficit} 粒候领，可按原号 ${req.applicationNo} 重新办理`,
    }
  }
  const issueNo = `ISS-${req.treeCode}-${String(store.issues.length + 1).padStart(3, '0')}`
  store.issues.push({
    issueNo,
    applicationNo: req.applicationNo,
    treeCode: req.treeCode,
    season: req.season,
    bedName: req.bedName,
    quantity: grant,
    issuedAt: new Date().toISOString(),
  })
  saveStore(store)
  const left = deficit - grant
  return {
    ok: true, issued: grant, issueNo, deficit: left, held: left > 0,
    message: left > 0
      ? `已按扣额联 ${issueNo} 领取 ${grant} 粒，原申请还缺 ${left} 粒，候领补领`
      : `已按扣额联 ${issueNo} 领取 ${grant} 粒，申请 ${req.applicationNo} 已领讫`,
  }
}

/** 按申请号回查：已扣下的数量、对应的领用编号、原申请还缺多少。 */
export function requisitionStatus(applicationNo: string): {
  ok: boolean
  applicationNo: string
  treeCode?: string
  bedName?: string
  requested?: number
  issued?: number
  issueNos?: string[]
  deficit?: number
  message: string
} {
  const store = loadStore()
  const req = store.requisitions.find((q) => q.applicationNo === applicationNo.trim())
  if (!req) return { ok: false, applicationNo, message: `没有找到领种申请 ${applicationNo}` }
  const slips = store.issues.filter((i) => i.applicationNo === req.applicationNo)
  const issued = sum(slips.map((i) => i.quantity))
  const issueNos = slips.map((i) => i.issueNo)
  const deficit = Math.max(0, req.requested - issued)
  const nos = issueNos.length ? issueNos.join('、') : '暂无'
  return {
    ok: true,
    applicationNo: req.applicationNo,
    treeCode: req.treeCode,
    bedName: req.bedName,
    requested: req.requested,
    issued,
    issueNos,
    deficit,
    message: `申请 ${req.applicationNo} 已扣 ${issued} 粒（领用编号：${nos}），原申请还缺 ${deficit} 粒`,
  }
}

/** 按签收编号回查实际采收：重送多少次都按原号入账一次。 */
export function receiptStatus(receiptNo: string): {
  ok: boolean
  receiptNo: string
  treeCode?: string
  accepted?: number
  pendingReview?: number
  acknowledged?: boolean
  submissions?: number
  message: string
} {
  const store = loadStore()
  const receipt = store.receipts.find((r) => r.receiptNo === receiptNo.trim())
  if (!receipt) return { ok: false, receiptNo, message: `没有找到签收联 ${receiptNo}` }
  return {
    ok: true,
    receiptNo: receipt.receiptNo,
    treeCode: receipt.treeCode,
    accepted: receipt.accepted,
    pendingReview: receipt.pendingReview,
    acknowledged: receipt.acknowledged,
    submissions: receipt.submissions,
    message: `签收联 ${receipt.receiptNo} 实际采收 ${receipt.accepted} 粒计入 ${receipt.treeCode} 扣额（送抵 ${receipt.submissions} 次，只入账一次）`,
  }
}

/** 树木档案视角：查看某母树本季已用限额与后续操作。 */
export function quotaSnapshot(treeCode: string, season: string): TreeQuotaSnapshot {
  return ledgerOf(loadStore(), treeCode.trim(), season.trim())
}
