import { describe, it, expect, beforeEach } from 'vitest'
import { saveRows, allRows, listRows, resetRows } from '@/data/local-store'
import { createEntry, runAction, listEntries, loadOverview } from '@/api/local-service'
import {
  analyzeGrowth,
  batchAnalyzeGrowth,
  checkPestControl,
  scanUncontrolledPests,
  getRouteCoverage,
  validateBudget,
  checkDonationExpiry,
  analyzeExpertFlow,
  generateDashboard,
  getGrowthTimeline,
  getExportTimeline,
  saveOfflineDraft,
  syncDrafts,
  pendingDraftCount,
  setSeedLimit,
  submitCollectionReceipt,
  applyForSeeds,
  issueSeeds,
  requisitionStatus,
  receiptStatus,
  quotaSnapshot,
  resetSeedQuota,
} from '@/business'

describe('localStorage persistence', () => {
  it('should persist and retrieve data', () => {
    const rows = listRows('tree')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0]).toHaveProperty('树种')
  })

  it('should handle create and action workflow', () => {
    const result = createEntry('tree', {
      '树种': '测试树',
      '树龄': '100',
      '树高': '10m',
      '胸径': '50cm',
      '冠幅': '5m',
      '位置坐标': '0,0',
      '管护单位': '测试单位',
    })
    expect(result.ok).toBe(true)
  })

  it('should reject create with missing fields', () => {
    const result = createEntry('tree', { '树种': '' })
    expect(result.ok).toBe(false)
    expect(result.message).toContain('缺少必填字段')
  })

  it('should run action transitions', () => {
    // 先创建一条记录
    const createResult = createEntry('tree', {
      '树种': '榕树',
      '树龄': '200',
      '树高': '15m',
      '胸径': '80cm',
      '冠幅': '10m',
      '位置坐标': '1,1',
      '管护单位': '测试',
    })
    expect(createResult.ok).toBe(true)

    const rows = listRows('tree')
    const lastRow = rows[rows.length - 1]
    expect(lastRow.status).toBe('草稿')

    const actionResult = runAction('tree', Number(lastRow.id), '提交确认')
    expect(actionResult.ok).toBe(true)
  })
})

describe('growth monitoring alerts', () => {
  it('should analyze growth data', () => {
    const result = analyzeGrowth('TREE-001')
    expect(result).toHaveProperty('treeCode')
    expect(result).toHaveProperty('severity')
    expect(result).toHaveProperty('warnings')
  })

  it('should batch analyze all growth data', () => {
    const results = batchAnalyzeGrowth()
    expect(Array.isArray(results)).toBe(true)
  })
})

describe('pest-control linkage', () => {
  it('should check pest control status', () => {
    const result = checkPestControl(1)
    expect(result).toHaveProperty('hasControl')
    expect(result).toHaveProperty('pestId', 1)
  })

  it('should scan uncontrolled pests', () => {
    const results = scanUncontrolledPests()
    expect(Array.isArray(results)).toBe(true)
  })
})

describe('route coverage', () => {
  it('should get route tree coverage', () => {
    const result = getRouteCoverage(1)
    expect(result).toHaveProperty('treeCount')
    expect(result).toHaveProperty('treeDetails')
  })
})

describe('restore budget validation', () => {
  it('should validate restore budget', () => {
    const result = validateBudget(1)
    expect(result).toHaveProperty('isValid')
    expect(result).toHaveProperty('budget')
  })
})

describe('donation expiry', () => {
  it('should check donation expiry dates', () => {
    const results = checkDonationExpiry()
    expect(Array.isArray(results)).toBe(true)
    if (results.length > 0) {
      expect(results[0]).toHaveProperty('daysRemaining')
      expect(results[0]).toHaveProperty('status')
    }
  })
})

describe('expert flow analysis', () => {
  it('should analyze expert diagnosis flow', () => {
    const result = analyzeExpertFlow(1)
    expect(result).toHaveProperty('flowComplete')
    expect(result).toHaveProperty('missingSteps')
  })
})

describe('dashboard generation', () => {
  it('should generate dashboard data', () => {
    const result = generateDashboard()
    expect(result).toHaveProperty('overview')
    expect(result).toHaveProperty('alerts')
    expect(result.overview.totalTrees).toBeGreaterThan(0)
  })
})

describe('timeline', () => {
  it('should generate growth timeline', () => {
    const timeline = getGrowthTimeline('TREE-001')
    expect(Array.isArray(timeline)).toBe(true)
  })

  it('should generate export timeline', () => {
    const timeline = getExportTimeline()
    expect(Array.isArray(timeline)).toBe(true)
  })
})

describe('offline draft sync', () => {
  it('should save and sync offline drafts', () => {
    const draft = saveOfflineDraft('tree', {
      '树种': '离线测试',
      '树龄': '300',
      '树高': '20m',
    })
    expect(draft).toHaveProperty('id')
    expect(draft.synced).toBe(false)
    expect(pendingDraftCount()).toBeGreaterThan(0)
  })

  it('should sync drafts', () => {
    const result = syncDrafts()
    expect(result).toHaveProperty('synced')
    expect(result).toHaveProperty('failed')
  })
})

describe('overview', () => {
  it('should load overview data', () => {
    const result = loadOverview()
    expect(result).toHaveProperty('cards')
    expect(result).toHaveProperty('modules')
    expect(result.cards.length).toBeGreaterThan(0)
  })
})

describe('seed quota by mother tree (采种限额)', () => {
  const SEASON = '2026-冬'

  beforeEach(() => {
    resetSeedQuota()
  })

  // 场景主线：M8 原许可 30，巡查员已取 18（回执未回），许可更正为 22，苗床乙申请 10 粒
  function seedM8() {
    expect(setSeedLimit('M8', SEASON, 30).ok).toBe(true)
    const first = submitCollectionReceipt({
      receiptNo: 'RC-M8-001', treeCode: 'M8', season: SEASON,
      quantity: 18, collector: '王建国', acknowledged: false,
    })
    expect(first.ok).toBe(true)
    expect(first.accepted).toBe(18)
    expect(setSeedLimit('M8', SEASON, 22, '档案负责人更正').ok).toBe(true)
  }

  it('领种判定把已采收、可领额度、留档核对差额分别交给苗床', () => {
    seedM8()
    const det = applyForSeeds({
      applicationNo: 'REQ-M8-001', treeCode: 'M8', season: SEASON,
      bedName: '苗床乙', requested: 10,
    })
    expect(det.ok).toBe(true)
    expect(det.collected).toBe(18) // 已实际采收
    expect(det.available).toBe(4) // 可以领走的额度 = 22 - 18
    expect(det.unverified).toBe(18) // 留给档案核对的差额（回执未回）
    expect(det.issuableNow).toBe(4) // 先领合规部分
    expect(det.deficit).toBe(10)
    expect(det.heldReceipt).toBe(true) // 其余 6 粒只能给候领回执
  })

  it('重开手机后按扣额联实际领取，档案可查已扣数量、领用编号与缺口', () => {
    seedM8()
    applyForSeeds({
      applicationNo: 'REQ-M8-001', treeCode: 'M8', season: SEASON,
      bedName: '苗床乙', requested: 10,
    })
    // 台账直接落在 localStorage，手机重开后仍在，按原申请号领取即可
    const issued = issueSeeds('REQ-M8-001')
    expect(issued.ok).toBe(true)
    expect(issued.issued).toBe(4)
    expect(issued.issueNo).toBe('ISS-M8-001')
    expect(issued.deficit).toBe(6)

    const status = requisitionStatus('REQ-M8-001')
    expect(status.issued).toBe(4) // 已经扣下的数量
    expect(status.issueNos).toEqual(['ISS-M8-001']) // 对应的领用编号
    expect(status.deficit).toBe(6) // 原申请还缺多少

    const snap = quotaSnapshot('M8', SEASON)
    expect(snap.used).toBe(22)
    expect(snap.available).toBe(0)
  })

  it('另一张申领单不能重复用掉已经签发的 4 粒', () => {
    seedM8()
    applyForSeeds({
      applicationNo: 'REQ-M8-001', treeCode: 'M8', season: SEASON,
      bedName: '苗床乙', requested: 10,
    })
    issueSeeds('REQ-M8-001')
    const other = applyForSeeds({
      applicationNo: 'REQ-M8-002', treeCode: 'M8', season: SEASON,
      bedName: '苗床丙', requested: 4,
    })
    expect(other.issuableNow).toBe(0)
    const issued = issueSeeds('REQ-M8-002')
    expect(issued.issued).toBe(0)
    expect(issued.held).toBe(true)
  })

  it('原申请整笔候领时不占额度，另一笔合规请求仍可领那 4 粒', () => {
    seedM8()
    applyForSeeds({
      applicationNo: 'REQ-M8-001', treeCode: 'M8', season: SEASON,
      bedName: '苗床乙', requested: 10,
    })
    const held = issueSeeds('REQ-M8-001', 'whole') // 给不齐整笔，只开候领回执
    expect(held.issued).toBe(0)
    expect(held.held).toBe(true)

    const other = applyForSeeds({
      applicationNo: 'REQ-M8-002', treeCode: 'M8', season: SEASON,
      bedName: '苗床丙', requested: 4,
    })
    expect(other.issuableNow).toBe(4) // 候领未占额度
    expect(issueSeeds('REQ-M8-002').issued).toBe(4)

    // 按原号重新办理：额度已用完，原申请仍候领
    const again = applyForSeeds({
      applicationNo: 'REQ-M8-001', treeCode: 'M8', season: SEASON,
      bedName: '苗床乙', requested: 10,
    })
    expect(again.issuableNow).toBe(0)
    expect(again.deficit).toBe(10)
  })

  it('签收联重送两次不重复扣额，仍按原号回查实际采收，且不挪用他树余量', () => {
    seedM8()
    for (let i = 0; i < 2; i++) {
      const resend = submitCollectionReceipt({
        receiptNo: 'RC-M8-001', treeCode: 'M8', season: SEASON,
        quantity: 18, collector: '王建国', acknowledged: true,
      })
      expect(resend.ok).toBe(true)
      expect(resend.duplicate).toBe(true)
      expect(resend.accepted).toBe(18)
    }
    const status = receiptStatus('RC-M8-001')
    expect(status.accepted).toBe(18) // 按原号回查实际采收
    expect(status.submissions).toBe(3)

    const snap = quotaSnapshot('M8', SEASON)
    expect(snap.collected).toBe(18) // 没有变成 36 或 54
    expect(snap.unverified).toBe(0) // 回执已回，留档核对差额清零

    // 另一棵母树的余量不能拿来填 M8
    setSeedLimit('M9', SEASON, 50)
    expect(quotaSnapshot('M8', SEASON).available).toBe(4)
    expect(quotaSnapshot('M9', SEASON).available).toBe(50)
  })

  it('超过已核定上限的种子只能待核，不能改成可播种库存', () => {
    setSeedLimit('M7', SEASON, 10)
    const result = submitCollectionReceipt({
      receiptNo: 'RC-M7-001', treeCode: 'M7', season: SEASON,
      quantity: 14, collector: '李明辉', acknowledged: true,
    })
    expect(result.accepted).toBe(10)
    expect(result.pendingReview).toBe(4)

    const snap = quotaSnapshot('M7', SEASON)
    expect(snap.pendingReview).toBe(4)
    expect(snap.available).toBe(0)

    // 待核的 4 粒领不出来
    const det = applyForSeeds({
      applicationNo: 'REQ-M7-001', treeCode: 'M7', season: SEASON,
      bedName: '苗床甲', requested: 4,
    })
    expect(det.issuableNow).toBe(0)
    expect(issueSeeds('REQ-M7-001').issued).toBe(0)
  })

  it('完成乙的实际领用后，树木档案显示已用限额，另一苗床只能按实际剩额申请', () => {
    seedM8()
    applyForSeeds({
      applicationNo: 'REQ-M8-001', treeCode: 'M8', season: SEASON,
      bedName: '苗床乙', requested: 10,
    })
    issueSeeds('REQ-M8-001')

    const snap = quotaSnapshot('M8', SEASON)
    expect(snap.limit).toBe(22)
    expect(snap.collected).toBe(18)
    expect(snap.issued).toBe(4)
    expect(snap.used).toBe(22)
    expect(snap.available).toBe(0)
    expect(snap.held).toBe(6) // 乙还缺 6 粒候领
    expect(snap.followups.length).toBeGreaterThan(0)

    const late = applyForSeeds({
      applicationNo: 'REQ-M8-003', treeCode: 'M8', season: SEASON,
      bedName: '苗床丙', requested: 2,
    })
    expect(late.issuableNow).toBe(0) // 只能按实际剩额（0）申请
    expect(late.heldReceipt).toBe(true)
  })

  it('更正许可后可按原申请号补领缺口', () => {
    seedM8()
    applyForSeeds({
      applicationNo: 'REQ-M8-001', treeCode: 'M8', season: SEASON,
      bedName: '苗床乙', requested: 10,
    })
    issueSeeds('REQ-M8-001')
    expect(requisitionStatus('REQ-M8-001').deficit).toBe(6)

    setSeedLimit('M8', SEASON, 28, '档案负责人再次更正')
    const topUp = issueSeeds('REQ-M8-001')
    expect(topUp.issued).toBe(6)
    expect(topUp.deficit).toBe(0)

    const status = requisitionStatus('REQ-M8-001')
    expect(status.issued).toBe(10)
    expect(status.issueNos).toHaveLength(2)
    expect(quotaSnapshot('M8', SEASON).used).toBe(28)
  })

  it('未核定上限的母树采收全部待核；签收联与原记录不一致时拒收', () => {
    const noPermit = submitCollectionReceipt({
      receiptNo: 'RC-M5-001', treeCode: 'M5', season: SEASON,
      quantity: 8, collector: '王建国', acknowledged: true,
    })
    expect(noPermit.accepted).toBe(0)
    expect(noPermit.pendingReview).toBe(8)

    setSeedLimit('M5', SEASON, 20)
    const conflict = submitCollectionReceipt({
      receiptNo: 'RC-M5-001', treeCode: 'M5', season: SEASON,
      quantity: 9, collector: '王建国', acknowledged: true,
    })
    expect(conflict.ok).toBe(false) // 同号不同量，按原号保留，不重复扣额
    expect(receiptStatus('RC-M5-001').accepted).toBe(0)
  })
})