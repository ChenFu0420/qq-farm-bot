import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'

export interface MapleItemDto {
  id: number
  count: number
  name: string
  image: string
  rarity: number
  desc: string
}

export interface MapleShopOwnerDto {
  gid: string
  name: string
  avatar: string
  level: number
}

export interface MapleShopDto {
  targetGid: string
  isSelf: boolean
  basePrice: number
  boostValue: number
  finalPrice: number
  tierIndex: number
  tierName: string
  remainQuota: number
  canSell: boolean
  owner: MapleShopOwnerDto | null
}

export interface MapleGoodDto {
  id: number
  name: string
  item: MapleItemDto
  rewards: MapleItemDto[]
  price: number
  limitType: number
  limitTimes: number
  usedCount: number
  purchasedDaily: number
  purchasedTotal: number
  remaining: number | null
  openDay: number
  unlocked: boolean
  soldOut: boolean
  affordable: boolean
  exchangeable: boolean
}

export interface MaplePurchaseLogDto {
  sellTime: number
  sellerGid: string
  sellerName: string
  sellerAvatar: string
  sellerLevel: number
  soldCount: number
  coinIncome: number
  goldIncome: number
  commissionCoin: number
  commissionGold: number
}

export interface MapleMarketState {
  groupId: string
  activityId: string
  title: string
  serverTime: number
  startTime: number
  endTime: number
  settleStartTime: number
  status: number
  active: boolean
  isSettling: boolean
  canTrade: boolean
  activityDay: number
  selfGid: string
  rules: string[]
  items: {
    crop: MapleItemDto
    cropLockedCount: number
    seed: MapleItemDto
    coin: MapleItemDto
  }
  config: {
    baseSeedCount: number
    shareRewardCount: number
    coinRateBp: number
    commissionCoinRateBp: number
    basePriceTiers: Array<{ min: number, max: number, weight: number }>
    finalPriceTiers: Array<{ min: number, max: number, name: string }>
  }
  daily: {
    seedClaimed: boolean
    canClaimSeed: boolean
    shared: boolean
    canShare: boolean
  }
  commission: {
    pendingCount: number
    pendingCoin: number
    pendingGold: number
    canClaim: boolean
  }
  settlement: {
    settledCount: number
    settledCoin: number
    settledGold: number
  }
  redDots: {
    seedUnclaimed: boolean
    shareUnclaimed: boolean
    exchangeable: boolean
    commissionClaimable: boolean
  }
  shop: MapleShopDto | null
  goods: MapleGoodDto[]
  purchaseLogs: MaplePurchaseLogDto[] | null
}

export type MapleAction
  = | 'claimSeed'
    | 'share'
    | 'claimCommission'
    | 'sell'
    | 'exchange'
    | 'inspectShop'
    | 'scanFriendShops'
    | 'getPurchaseLogs'

/** 以薯换福状态仓库：账号切换时重置请求序列，防止跨账号回包串写。 */
export const useMapleMarketStore = defineStore('mapleMarket', () => {
  const account = useAccountStore()
  const toast = useToastStore()
  const state = ref<MapleMarketState | null>(null)
  const friendShops = ref<MapleShopDto[]>([])
  const scannedCount = ref(0)
  const purchaseLogs = ref<MaplePurchaseLogDto[]>([])
  const logsLoaded = ref(false)
  const busy = ref(false)
  const scanning = ref(false)
  const error = ref('')
  let sequence = 0

  watch(() => account.currentAccountId, () => {
    sequence++
    state.value = null
    friendShops.value = []
    scannedCount.value = 0
    purchaseLogs.value = []
    logsLoaded.value = false
    busy.value = false
    scanning.value = false
    error.value = ''
  }, { flush: 'sync' })

  async function load(options: { viewShopGid?: string | number, includeLogs?: boolean } = {}) {
    const id = String(account.currentAccountId || '')
    if (!id || busy.value)
      return false
    const version = ++sequence
    busy.value = true
    error.value = ''
    try {
      const params: Record<string, string> = {}
      if (options.viewShopGid !== undefined && String(options.viewShopGid).trim())
        params.viewShopGid = String(options.viewShopGid).trim()
      if (options.includeLogs)
        params.includeLogs = 'true'
      const response = await api.get('/api/activities/maple-market', {
        params,
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (version !== sequence)
        return false
      if (!response.data?.ok)
        throw new Error(response.data?.error || '读取以薯换福活动失败')
      const data = response.data.data as MapleMarketState
      state.value = data
      if (Array.isArray(data.purchaseLogs)) {
        purchaseLogs.value = data.purchaseLogs
        logsLoaded.value = true
      }
      return true
    }
    catch (cause: any) {
      if (version === sequence)
        error.value = cause?.message || '读取以薯换福活动失败，请刷新重试'
      return false
    }
    finally {
      if (version === sequence)
        busy.value = false
    }
  }

  async function operate(action: MapleAction, input: Record<string, unknown> = {}) {
    const id = String(account.currentAccountId || '')
    if (!id || busy.value || scanning.value)
      return false
    const version = ++sequence
    if (action === 'scanFriendShops')
      scanning.value = true
    else
      busy.value = true
    error.value = ''
    try {
      const response = await api.post(`/api/activities/maple-market/${action}`, input, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (version !== sequence)
        return false
      if (!response.data?.ok)
        throw new Error(response.data?.error || '操作失败')
      const result = response.data.data || {}
      if (action === 'inspectShop') {
        if (state.value && result.shop)
          state.value = { ...state.value, shop: result.shop }
        else if (result.activity)
          state.value = result.activity as MapleMarketState
        return true
      }
      if (result.activity) {
        state.value = result.activity as MapleMarketState
        if (Array.isArray(result.activity.purchaseLogs)) {
          purchaseLogs.value = result.activity.purchaseLogs
          logsLoaded.value = true
        }
      }
      if (action === 'scanFriendShops') {
        friendShops.value = Array.isArray(result.shops) ? result.shops : []
        scannedCount.value = Number(result.scannedCount) || 0
        toast.success(friendShops.value.length ? `已获取 ${friendShops.value.length} 家好友铺子报价` : '暂未扫描到已开放铺子的好友')
        return true
      }
      if (action === 'getPurchaseLogs') {
        purchaseLogs.value = Array.isArray(result.logs) ? result.logs : []
        logsLoaded.value = true
        if (state.value && result.commission)
          state.value.commission = result.commission
        return true
      }

      const rewardText = (result.rewards || [])
        .map((item: MapleItemDto) => `${item.name} ×${item.count}`)
        .join('、')
      if (action === 'share') {
        const boost = Number(result.shareResult?.boostAdded) || 0
        const finalPrice = Number(result.shareResult?.finalPrice) || 0
        const suffix = boost > 0 ? `（收购价 +${boost}，现价 ${finalPrice}）` : ''
        toast.success(`${rewardText || '已完成今日分享'}${suffix}`)
      }
      else if (action === 'sell') {
        const sold = Number(result.sellResult?.soldCount) || 0
        toast.success(rewardText ? `售出蜜薯 ×${sold}，获得 ${rewardText}` : '售卖成功')
      }
      else {
        toast.success(rewardText || '操作成功')
      }
      return true
    }
    catch (cause: any) {
      if (version === sequence)
        error.value = cause?.message || '操作失败，请刷新重试'
      return false
    }
    finally {
      if (version === sequence) {
        busy.value = false
        scanning.value = false
      }
    }
  }

  return {
    state,
    friendShops,
    scannedCount,
    purchaseLogs,
    logsLoaded,
    busy,
    scanning,
    error,
    load,
    operate,
  }
})
