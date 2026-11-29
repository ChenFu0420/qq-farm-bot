import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import api from '@/api'
import { useAccountStore } from '@/stores/account'
import { useToastStore } from '@/stores/toast'

export interface RecallItemDto {
  id: number
  count: number
  name: string
  image: string
  rarity: number
  desc: string
}

export interface RecallPlayerDto {
  gid: string
  name: string
  avatar: string
  level: number
}

export interface RecallableFriendDto {
  player: RecallPlayerDto
  offlineDays: number
  lastLoginTime: number
}

export interface RecalledFriendDto {
  player: RecallPlayerDto
  recallTime: number
}

export interface FriendRecallState {
  groupId: string
  activityId: string
  title: string
  icon: string
  serverTime: number
  startTime: number
  endTime: number
  active: boolean
  rules: string[]
  buffRules: string[]
  recall: {
    totalSuccess: number
    maxTotal: number
    limitReached: boolean
    progress: number
    progressTarget: number
    pendingCount: number
    pendingItems: RecallItemDto[]
    assistReward: RecallItemDto | null
    dailyInviteCount: number
    dailyInviteLimit: number
    dailyDropCount: number
    dailyDropLimit: number
    canClaim: boolean
  }
  returner: {
    isReturner: boolean
    returnLoginTime: number
    buffExpireTime: number
    buffActive: boolean
    buffValueBp: number
    buffPercent: number
    buffList: Array<{ id: string, name: string, desc: string }>
    recalledBy: RecallPlayerDto | null
    pendingCount: number
    rewards: RecallItemDto[]
    canClaim: boolean
  }
  recallableFriends: RecallableFriendDto[]
  recalledFriends: RecalledFriendDto[]
}

export type FriendRecallAction = 'claimRecallReward' | 'claimReturnGift'

/** 故友重逢状态仓库：切换账号时自动丢弃旧账号回包。 */
export const useFriendRecallStore = defineStore('friendRecall', () => {
  const account = useAccountStore()
  const toast = useToastStore()
  const state = ref<FriendRecallState | null>(null)
  const busy = ref(false)
  const error = ref('')
  let sequence = 0

  watch(() => account.currentAccountId, () => {
    sequence++
    state.value = null
    busy.value = false
    error.value = ''
  }, { flush: 'sync' })

  async function request(action?: FriendRecallAction) {
    const id = String(account.currentAccountId || '')
    if (!id || busy.value)
      return false
    const version = ++sequence
    busy.value = true
    error.value = ''
    try {
      const url = `/api/activities/friend-recall${action ? `/${action}` : ''}`
      const options = { headers: { 'x-account-id': id }, skipErrorToast: true } as any
      const response = action ? await api.post(url, {}, options) : await api.get(url, options)
      if (version !== sequence)
        return false
      if (!response.data?.ok)
        throw new Error(response.data?.error || '故友重逢请求失败')
      const result = response.data.data
      state.value = action ? result.activity : result
      if (action) {
        const text = (result.rewards || [])
          .map((reward: RecallItemDto) => `${reward.name} ×${reward.count}`)
          .join('、')
        toast.success(text || '奖励已领取')
      }
      return true
    }
    catch (cause: any) {
      if (version === sequence)
        error.value = cause?.message || '读取故友重逢数据失败，请刷新重试'
      return false
    }
    finally {
      if (version === sequence)
        busy.value = false
    }
  }

  return { state, busy, error, request }
})
